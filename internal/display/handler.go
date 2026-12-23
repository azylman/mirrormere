package display

import (
	"bytes"
	"encoding/json"
	"html/template"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/azylman/mirrormere/internal/api"
	"github.com/azylman/mirrormere/internal/config"
)

const (
	// DefaultContainerTemplatePath is the standard container path for the React display shell.
	DefaultContainerTemplatePath = "/app/web/templates/display_react.html"
	// DefaultContainerStaticDir is the standard container path for static web assets.
	DefaultContainerStaticDir = "/app/web/static"
	// LocalFallbackTemplatePath is the relative development path for the React display shell.
	LocalFallbackTemplatePath = "web/templates/display_react.html"
	// LocalFallbackStaticDir is the relative development path for static web assets.
	LocalFallbackStaticDir = "web/static"

	defaultGrid  = "6x2"
	portraitGrid = "3x6"
)

// HandlerOption configures Handler instances.
type HandlerOption func(*Handler)

func WithTimezoneProvider(provider func() string) HandlerOption {
	return func(h *Handler) { h.timezoneProvider = provider }
}

func WithHideCursorProvider(provider func() bool) HandlerOption {
	return func(h *Handler) { h.hideCursorProvider = provider }
}

func WithHideCursorForNodeProvider(provider func(nodeID string) bool) HandlerOption {
	return func(h *Handler) { h.hideCursorForNodeProvider = provider }
}

func WithPerfProvider(provider func() bool) HandlerOption {
	return func(h *Handler) { h.perfProvider = provider }
}

func WithPerfForNodeProvider(provider func(nodeID string) bool) HandlerOption {
	return func(h *Handler) { h.perfForNodeProvider = provider }
}

func WithRemoteURLProvider(provider func() string) HandlerOption {
	return func(h *Handler) { h.remoteURLProvider = provider }
}

func WithHeaderVideoProvider(p func() *HeaderVideoTemplateData) HandlerOption {
	return func(h *Handler) { h.headerVideoProvider = p }
}

func WithHeaderVideoForNodeProvider(p func(nodeID string) *HeaderVideoTemplateData) HandlerOption {
	return func(h *Handler) { h.headerVideoForNodeProvider = p }
}

func WithVoiceWaveformProvider(p func() *VoiceWaveformTemplateData) HandlerOption {
	return func(h *Handler) { h.voiceWaveformProvider = p }
}

func WithThemeProvider(provider func() string) HandlerOption {
	return func(h *Handler) { h.themeProvider = provider }
}

func WithGridProvider(provider func() string) HandlerOption {
	return func(h *Handler) { h.gridProvider = provider }
}

func WithGridForNodeProvider(provider func(nodeID string) string) HandlerOption {
	return func(h *Handler) { h.gridForNodeProvider = provider }
}

func WithPowerForNodeProvider(provider func(nodeID string) *config.DisplayPowerConfig) HandlerOption {
	return func(h *Handler) { h.powerForNodeProvider = provider }
}

func WithEmberOTAProvider(provider func() bool) HandlerOption {
	return func(h *Handler) { h.emberOTAProvider = provider }
}

// Handler serves the web display HUD shell and static web runtime assets.
type Handler struct {
	templatePath               string
	localTemplatePath          string
	staticDir                  string
	localStaticDir             string
	timezoneProvider           func() string
	hideCursorProvider         func() bool
	hideCursorForNodeProvider  func(nodeID string) bool
	perfProvider               func() bool
	perfForNodeProvider        func(nodeID string) bool
	remoteURLProvider          func() string
	headerVideoProvider        func() *HeaderVideoTemplateData
	headerVideoForNodeProvider func(nodeID string) *HeaderVideoTemplateData
	voiceWaveformProvider      func() *VoiceWaveformTemplateData
	themeProvider              func() string
	gridProvider               func() string
	gridForNodeProvider        func(nodeID string) string
	powerForNodeProvider       func(nodeID string) *config.DisplayPowerConfig
	emberOTAProvider           func() bool
}

func (h *Handler) Timezone() string {
	if h.timezoneProvider != nil {
		if tz := h.timezoneProvider(); tz != "" {
			return tz
		}
	}
	return "UTC"
}

func (h *Handler) hideCursorForNode(nodeID string) bool {
	if nodeID != "" && h.hideCursorForNodeProvider != nil {
		return h.hideCursorForNodeProvider(nodeID)
	}
	if h.hideCursorProvider != nil {
		return h.hideCursorProvider()
	}
	if h.hideCursorForNodeProvider != nil {
		return h.hideCursorForNodeProvider(nodeID)
	}
	return false
}

func (h *Handler) HideCursor() bool {
	return h.hideCursorForNode("")
}

func (h *Handler) perfForNode(nodeID string) bool {
	if nodeID != "" && h.perfForNodeProvider != nil {
		return h.perfForNodeProvider(nodeID)
	}
	if h.perfProvider != nil {
		return h.perfProvider()
	}
	if h.perfForNodeProvider != nil {
		return h.perfForNodeProvider(nodeID)
	}
	return false
}

func (h *Handler) Perf() bool {
	return h.perfForNode("")
}

func (h *Handler) RemoteURL() string {
	if h.remoteURLProvider != nil {
		if url := h.remoteURLProvider(); url != "" {
			return url
		}
	}
	return ""
}

func (h *Handler) headerVideoForNode(nodeID string) *HeaderVideoTemplateData {
	if nodeID != "" && h.headerVideoForNodeProvider != nil {
		return h.headerVideoForNodeProvider(nodeID)
	}
	if h.headerVideoProvider != nil {
		return h.headerVideoProvider()
	}
	if h.headerVideoForNodeProvider != nil {
		return h.headerVideoForNodeProvider(nodeID)
	}
	return nil
}

func (h *Handler) HeaderVideo() *HeaderVideoTemplateData {
	return h.headerVideoForNode("")
}

func (h *Handler) VoiceWaveform() *VoiceWaveformTemplateData {
	if h.voiceWaveformProvider != nil {
		return h.voiceWaveformProvider()
	}
	return nil
}

func (h *Handler) Theme() string {
	if h.themeProvider != nil {
		if t := h.themeProvider(); t != "" {
			return t
		}
	}
	return "day"
}

func isValidGrid(g string) bool {
	return g == portraitGrid || g == defaultGrid
}

func (h *Handler) gridForNode(nodeID string) string {
	if nodeID != "" && h.gridForNodeProvider != nil {
		if g := h.gridForNodeProvider(nodeID); isValidGrid(g) {
			return g
		}
		return defaultGrid
	}
	if h.gridProvider != nil {
		if g := h.gridProvider(); isValidGrid(g) {
			return g
		}
	}
	if h.gridForNodeProvider != nil {
		if g := h.gridForNodeProvider(nodeID); isValidGrid(g) {
			return g
		}
	}
	return defaultGrid
}

func (h *Handler) Grid() string {
	return h.gridForNode("")
}

func (h *Handler) powerPolicyJSONForNode(nodeID string) string {
	if h.powerForNodeProvider == nil {
		return ""
	}
	policy := h.powerForNodeProvider(nodeID)
	if policy == nil {
		return ""
	}
	raw, err := json.Marshal(policy)
	if err != nil {
		return ""
	}
	return string(raw)
}

// EmberOTAEnabled reports whether same-origin EMBER OTA updates are enabled.
func (h *Handler) EmberOTAEnabled() bool {
	if h.emberOTAProvider != nil {
		return h.emberOTAProvider()
	}
	return false
}

// HeaderVideoTemplateData holds parameters for the fullscreen video TV button in the header.
type HeaderVideoTemplateData struct {
	Enabled    bool
	StreamID   string
	StreamURL  string
	ControlURL string
	Type       string
}

// VoiceWaveformTemplateData holds the voice waveform mouth parameters for the display template.
type VoiceWaveformTemplateData struct {
	Enabled   bool
	LevelsURL string
	Gain      float64
}

// DisplayTemplateData holds context parameters passed to the display_react.html template.
type DisplayTemplateData struct {
	Timezone        string
	HideCursor      bool
	RemoteURL       string
	HeaderVideo     *HeaderVideoTemplateData
	VoiceWaveform   *VoiceWaveformTemplateData
	Theme           string
	Grid            string
	NodeID          string
	PowerPolicyJSON string
	EmberOTAEnabled bool
	// Perf loads the client-side performance instrumentation (static/js/perf.js) when enabled by config or ?perf=1 (?perf=0 disables it).
	Perf bool
}

// NewHandler constructs a Handler with default filesystem paths.
func NewHandler(opts ...HandlerOption) *Handler {
	h := &Handler{
		templatePath:      DefaultContainerTemplatePath,
		localTemplatePath: LocalFallbackTemplatePath,
		staticDir:         DefaultContainerStaticDir,
		localStaticDir:    LocalFallbackStaticDir,
	}
	for _, opt := range opts {
		opt(h)
	}
	return h
}

func readFile(p string) ([]byte, bool) {
	if fi, err := os.Stat(p); err == nil && !fi.IsDir() {
		if data, err := os.ReadFile(p); err == nil {
			return data, true
		}
	}
	return nil, false
}

func (h *Handler) resolveTemplateBytes() ([]byte, bool) {
	local := h.localTemplatePath
	for _, c := range []string{h.templatePath, local, filepath.Join("..", "..", local)} {
		if data, ok := readFile(c); ok {
			return data, true
		}
	}
	return nil, false
}

func queryBoolOverride(raw, trueVal, falseVal string, fallback bool) bool {
	if raw == trueVal {
		return true
	}
	if raw == falseVal {
		return false
	}
	return fallback
}

func (h *Handler) buildTemplateData(r *http.Request) DisplayTemplateData {
	q := r.URL.Query()
	nodeID := strings.TrimSpace(q.Get("node"))
	return DisplayTemplateData{
		Timezone:        h.Timezone(),
		HideCursor:      queryBoolOverride(q.Get("hide_cursor"), "true", "false", h.hideCursorForNode(nodeID)),
		RemoteURL:       h.RemoteURL(),
		HeaderVideo:     h.headerVideoForNode(nodeID),
		VoiceWaveform:   h.VoiceWaveform(),
		Theme:           h.Theme(),
		Grid:            h.gridForNode(nodeID),
		NodeID:          nodeID,
		PowerPolicyJSON: h.powerPolicyJSONForNode(nodeID),
		EmberOTAEnabled: h.EmberOTAEnabled(),
		Perf:            queryBoolOverride(q.Get("perf"), "1", "0", h.perfForNode(nodeID)),
	}
}

// GetDisplay handles GET /display requests, serving the React shell (display_react.html) with
// household context. Query parameters other than hide_cursor and perf (including the old ?ui=)
// are ignored.
func (h *Handler) GetDisplay(w http.ResponseWriter, r *http.Request) {
	if !api.AllowMethods(w, r, http.MethodGet, http.MethodHead) {
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=0, must-revalidate")

	raw, found := h.resolveTemplateBytes()
	if !found {
		api.WriteError(w, http.StatusNotFound, "display template not found")
		return
	}

	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}

	out := raw
	if tmpl, err := template.New("display.html").Parse(string(raw)); err == nil {
		var buf bytes.Buffer
		if err := tmpl.Execute(&buf, h.buildTemplateData(r)); err == nil {
			out = buf.Bytes()
		}
	}

	if _, err := w.Write(out); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}

func staticCacheControl(clean string) string {
	slash := filepath.ToSlash(clean)
	if strings.HasPrefix(slash, "ui/fonts/") || strings.HasPrefix(slash, "ui/chunks/") {
		return "public, max-age=31536000, immutable"
	}
	return "public, max-age=0, must-revalidate"
}

func tryServeStaticFile(w http.ResponseWriter, r *http.Request, baseDir, clean string) bool {
	if baseDir == "" {
		return false
	}
	fullPath := filepath.Join(baseDir, clean)
	if rel, err := filepath.Rel(baseDir, fullPath); err == nil && !strings.HasPrefix(rel, "..") {
		if fi, err := os.Stat(fullPath); err == nil && !fi.IsDir() {
			w.Header().Set("Content-Type", detectContentType(clean))
			w.Header().Set("Cache-Control", staticCacheControl(clean))
			http.ServeFile(w, r, fullPath)
			return true
		}
	}
	return false
}

// GetStatic handles GET /static/{path...} requests with strict path traversal defenses.
func (h *Handler) GetStatic(w http.ResponseWriter, r *http.Request, assetPath string) {
	if !api.AllowMethods(w, r, http.MethodGet, http.MethodHead) {
		return
	}

	clean := filepath.Clean(assetPath)
	if assetPath == "" || strings.Contains(assetPath, "..") || strings.HasPrefix(assetPath, ".") || filepath.IsAbs(assetPath) ||
		clean == "." || strings.HasPrefix(clean, "..") || strings.HasPrefix(clean, "/") || strings.HasPrefix(clean, "\\") {
		api.WriteError(w, http.StatusBadRequest, "invalid asset path: path traversal detected")
		return
	}

	for _, baseDir := range []string{h.staticDir, h.localStaticDir, filepath.Join("..", "..", h.localStaticDir)} {
		if tryServeStaticFile(w, r, baseDir, clean) {
			return
		}
	}

	api.WriteError(w, http.StatusNotFound, "static asset not found")
}

var contentTypes = map[string]string{
	".js":    "text/javascript; charset=utf-8",
	".css":   "text/css; charset=utf-8",
	".svg":   "image/svg+xml",
	".json":  "application/json; charset=utf-8",
	".png":   "image/png",
	".jpg":   "image/jpeg",
	".jpeg":  "image/jpeg",
	".webp":  "image/webp",
	".woff2": "font/woff2",
	".html":  "text/html; charset=utf-8",
}

func detectContentType(path string) string {
	ext := strings.ToLower(filepath.Ext(path))
	if ct, ok := contentTypes[ext]; ok {
		return ct
	}
	if t := mime.TypeByExtension(ext); t != "" {
		return t
	}
	return "application/octet-stream"
}
