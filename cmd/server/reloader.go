package main

import (
	"crypto/sha256"
	"encoding/hex"
	"hash"
	"io/fs"
	"log/slog"
	"os"
	"path"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/azylman/mirrormere/internal/config"
	"github.com/azylman/mirrormere/internal/domain"
	"github.com/azylman/mirrormere/internal/events"
	"github.com/azylman/mirrormere/internal/render"
	"github.com/azylman/mirrormere/internal/widget"
)

// ReloaderOption configures optional AssetReloader parameters.
type ReloaderOption func(*AssetReloader)

// WithWebDir configures the runtime web assets directory (/app/web) monitored for SIGHUP changes.
func WithWebDir(webDir string) ReloaderOption {
	return func(r *AssetReloader) { r.webDir = webDir }
}

// AssetReloader coordinates detection of custom stylesheet, widget package, and runtime web asset
// modifications, invalidating compiled template caches and broadcasting SSE reload notifications.
type AssetReloader struct {
	mu sync.Mutex

	customCSSPath string
	webDir        string
	loader        *widget.Loader
	builtinDir    string
	customDir     string
	renderEngine  *render.Engine
	configManager *config.Manager
	hub           *events.Hub
	logger        *slog.Logger

	lastCSSHash    string
	lastWebHash    string
	pkgHashes      map[string]string
	incompletePkgs map[string]string
	lastWarns      map[string]string
}

// NewAssetReloader constructs and seeds an AssetReloader instance.
func NewAssetReloader(
	customCSSPath string, loader *widget.Loader, builtinDir, customDir string,
	renderEngine *render.Engine, configManager *config.Manager, hub *events.Hub, logger *slog.Logger,
	opts ...ReloaderOption,
) *AssetReloader {
	if logger == nil {
		logger = slog.Default()
	}
	ar := &AssetReloader{
		customCSSPath:  customCSSPath,
		loader:         loader,
		builtinDir:     builtinDir,
		customDir:      customDir,
		renderEngine:   renderEngine,
		configManager:  configManager,
		hub:            hub,
		logger:         logger,
		pkgHashes:      make(map[string]string),
		incompletePkgs: make(map[string]string),
		lastWarns:      make(map[string]string),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(ar)
		}
	}
	ar.seedInitialState()
	return ar
}

func (r *AssetReloader) warnOnceLocked(key, msg string, err error, attrs ...any) {
	if r.lastWarns[key] == err.Error() {
		return
	}
	r.lastWarns[key] = err.Error()
	r.logger.Warn(msg, append(attrs, "error", err)...)
}

func (r *AssetReloader) clearWarnLocked(key string) {
	delete(r.lastWarns, key)
}

func (r *AssetReloader) readCSSHash(warnLog string) (string, bool) {
	if r.customCSSPath == "" {
		return "", false
	}
	warnKey := "css:" + r.customCSSPath
	data, err := os.ReadFile(r.customCSSPath)
	if err != nil {
		if os.IsNotExist(err) {
			r.clearWarnLocked(warnKey)
		} else {
			r.warnOnceLocked(warnKey, warnLog, err, "path", r.customCSSPath)
		}
		return "", true
	}
	r.clearWarnLocked(warnKey)
	return hashBytes(data), true
}

func (r *AssetReloader) seedInitialState() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if cssHash, ok := r.readCSSHash("failed to read custom CSS file during initial seeding"); ok {
		r.lastCSSHash = cssHash
	}
	r.lastWebHash = r.computeWebHash()
	if r.loader != nil {
		for _, widgetType := range r.discoverWidgetTypesLocked() {
			if pkg, err := r.loader.LoadPackage(widgetType); err == nil {
				r.pkgHashes[widgetType] = r.computePackageHash(pkg)
			}
		}
	}
}

// ReloadWeb re-scans runtime web assets (templates and static bundles) and broadcasts system.reload if modified.
func (r *AssetReloader) ReloadWeb() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	currentHash := r.computeWebHash()
	if currentHash == "" || currentHash == r.lastWebHash {
		return false
	}
	r.lastWebHash = currentHash
	if r.hub != nil {
		evt := events.SystemReloadEvent{
			Reason:    "web_assets",
			Timestamp: time.Now().UTC().Format(time.RFC3339),
		}
		if err := r.hub.DispatchSystemReload(evt); err != nil {
			r.logger.Error("failed to dispatch system reload on web asset change", "error", err)
		}
	}
	return true
}

// ReloadCSS re-checks custom.css on disk, updating internal hash state and broadcasting style.reload if modified.
func (r *AssetReloader) ReloadCSS() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	currentHash, ok := r.readCSSHash("failed to read custom CSS file on reload")
	if !ok || currentHash == r.lastCSSHash {
		return false
	}
	r.lastCSSHash = currentHash

	evt := events.StyleReloadEvent{
		File:      filepath.Base(r.customCSSPath),
		Timestamp: time.Now().UTC().Format(time.RFC3339),
	}
	if r.hub != nil {
		if err := r.hub.DispatchStyleReload(evt); err != nil {
			r.logger.Error("failed to dispatch style reload", "error", err)
		}
	}
	return true
}

func (r *AssetReloader) evictDeletedWidgetLocked(widgetType string) bool {
	if r.renderEngine != nil {
		r.renderEngine.Invalidate(widgetType)
	}
	statusChanged := r.configManager != nil && r.configManager.ClearPackageError(widgetType)

	if _, wasIncomplete := r.incompletePkgs[widgetType]; wasIncomplete {
		delete(r.incompletePkgs, widgetType)
		statusChanged = true
	}
	delete(r.pkgHashes, widgetType)
	if r.hub != nil {
		if err := r.hub.DispatchWidgetReload(events.WidgetReloadEvent{Type: widgetType}); err != nil {
			r.logger.Error("failed to dispatch widget reload for deleted package", "type", widgetType, "error", err)
		}
	}
	return statusChanged
}

func (r *AssetReloader) recordWidgetLoadErrorLocked(widgetType string, err error) bool {
	statusChanged := false
	lastErr, hadErr := r.incompletePkgs[widgetType]
	if !hadErr || lastErr != err.Error() {
		if r.configManager != nil {
			r.configManager.SetPackageError(widgetType, err)
		}
		r.incompletePkgs[widgetType] = err.Error()
		statusChanged = true
	}
	if _, hadHash := r.pkgHashes[widgetType]; hadHash {
		delete(r.pkgHashes, widgetType)
		if r.renderEngine != nil {
			r.renderEngine.Invalidate(widgetType)
		}
	}
	return statusChanged
}

func (r *AssetReloader) updateLoadedWidgetLocked(widgetType string, pkg *domain.Package) (bool, bool) {
	statusChanged := r.configManager != nil && r.configManager.ClearPackageError(widgetType)

	if _, wasIncomplete := r.incompletePkgs[widgetType]; wasIncomplete {
		delete(r.incompletePkgs, widgetType)
		statusChanged = true
	}

	widgetsChanged := false
	newHash := r.computePackageHash(pkg)
	if oldHash, hadHash := r.pkgHashes[widgetType]; !hadHash || oldHash != newHash {
		r.pkgHashes[widgetType] = newHash
		if r.renderEngine != nil {
			r.renderEngine.Invalidate(widgetType)
		}
		if r.hub != nil {
			if err := r.hub.DispatchWidgetReload(events.WidgetReloadEvent{Type: widgetType}); err != nil {
				r.logger.Error("failed to dispatch widget reload", "type", widgetType, "error", err)
			}
		}
		widgetsChanged = true
	}
	return widgetsChanged, statusChanged
}

// ReloadWidgets re-scans widget packages, invalidating template caches and broadcasting widget.reload or system.status.
func (r *AssetReloader) ReloadWidgets() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.loader == nil {
		return false
	}

	types := r.discoverWidgetTypesLocked()
	var widgetsChanged, statusChanged bool

	for _, widgetType := range types {
		if !r.packageDirExists(widgetType) {
			if r.evictDeletedWidgetLocked(widgetType) {
				statusChanged = true
			}
			widgetsChanged = true
			continue
		}

		pkg, err := r.loader.LoadPackage(widgetType)
		if err != nil {
			if r.recordWidgetLoadErrorLocked(widgetType, err) {
				statusChanged = true
			}
			continue
		}

		wChanged, sChanged := r.updateLoadedWidgetLocked(widgetType, pkg)
		if wChanged {
			widgetsChanged = true
		}
		if sChanged {
			statusChanged = true
		}
	}

	if statusChanged && r.hub != nil && r.configManager != nil {
		if err := r.hub.DispatchStatus(r.configManager.Status()); err != nil {
			r.logger.Error("failed to dispatch status on widget reload", "error", err)
		}
	}
	return widgetsChanged || statusChanged
}

// Reload executes both ReloadCSS and ReloadWidgets.
func (r *AssetReloader) Reload() (cssReloaded bool, widgetsReloaded bool) {
	return r.ReloadCSS(), r.ReloadWidgets()
}

func (r *AssetReloader) packageDirExists(widgetType string) bool {
	for _, dir := range []string{r.customDir, r.builtinDir} {
		if dir != "" {
			if fi, err := os.Stat(filepath.Join(dir, widgetType)); err == nil && fi.IsDir() {
				return true
			}
		}
	}
	return false
}

func (r *AssetReloader) discoverWidgetTypesLocked() []string {
	typeSet := make(map[string]bool)
	for _, src := range []struct{ dir, label string }{{r.customDir, "custom"}, {r.builtinDir, "builtin"}} {
		if src.dir == "" {
			continue
		}
		warnKey := "widgets:" + src.dir
		entries, err := os.ReadDir(src.dir)
		switch {
		case err == nil:
			r.clearWarnLocked(warnKey)
			for _, entry := range entries {
				if entry.IsDir() && !strings.HasPrefix(entry.Name(), ".") {
					typeSet[entry.Name()] = true
				}
			}
		case os.IsNotExist(err):
			r.clearWarnLocked(warnKey)
		default:
			r.warnOnceLocked(warnKey, "failed to read "+src.label+" widgets directory", err, "dir", src.dir)
		}
	}
	for t := range r.pkgHashes {
		typeSet[t] = true
	}
	for t := range r.incompletePkgs {
		typeSet[t] = true
	}
	types := make([]string, 0, len(typeSet))
	for t := range typeSet {
		types = append(types, t)
	}
	sort.Strings(types)
	return types
}

func (r *AssetReloader) computePackageHash(pkg *domain.Package) string {
	hasher := sha256.New()
	hasher.Write([]byte(pkg.Source))
	hasher.Write([]byte{0})

	for _, f := range []struct{ path, desc string }{{pkg.ManifestPath, "manifest"}, {pkg.ViewPath, "view template"}} {
		if f.path == "" {
			continue
		}
		warnKey := "pkg:" + f.desc + ":" + f.path
		if data, err := os.ReadFile(f.path); err != nil {
			r.warnOnceLocked(warnKey, "failed to read package "+f.desc+" for hash", err, "path", f.path)
		} else {
			r.clearWarnLocked(warnKey)
			hasher.Write(data)
		}
		hasher.Write([]byte{0})
	}

	if pkg.AssetsDir != "" {
		warnKey := "pkg:assets:" + pkg.AssetsDir
		if walkErr := hashDirFiles(hasher, pkg.AssetsDir); walkErr != nil {
			r.warnOnceLocked(warnKey, "failed to walk package assets for hash", walkErr, "path", pkg.AssetsDir)
		} else {
			r.clearWarnLocked(warnKey)
		}
	}
	return hex.EncodeToString(hasher.Sum(nil))
}

func (r *AssetReloader) computeWebHash() string {
	if r.webDir == "" {
		return ""
	}
	hasher := sha256.New()
	if err := hashDirFiles(hasher, r.webDir, "ui", "test", "node_modules"); err != nil {
		return ""
	}
	return hex.EncodeToString(hasher.Sum(nil))
}

func hashDirFiles(hasher hash.Hash, rootDir string, skipTopDirs ...string) (retErr error) {
	root, err := os.OpenRoot(filepath.Clean(rootDir))
	if err != nil {
		return err
	}
	defer func() {
		if closeErr := root.Close(); closeErr != nil && retErr == nil {
			retErr = closeErr
		}
	}()
	return fs.WalkDir(root.FS(), ".", func(rel string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if rel != "." && (strings.HasPrefix(d.Name(), ".") || (path.Dir(rel) == "." && slices.Contains(skipTopDirs, d.Name()))) {
				return fs.SkipDir
			}
			return nil
		}
		hasher.Write([]byte(rel))
		if data, readErr := root.ReadFile(rel); readErr == nil {
			hasher.Write(data)
		}
		return nil
	})
}

func hashBytes(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
