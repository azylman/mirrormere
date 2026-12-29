package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/azylman/mirrormere/internal/audio"
	"github.com/azylman/mirrormere/internal/chatlog"
	"github.com/azylman/mirrormere/internal/config"
	"github.com/azylman/mirrormere/internal/display"
	"github.com/azylman/mirrormere/internal/events"
	"github.com/azylman/mirrormere/internal/provider"
	"github.com/azylman/mirrormere/internal/render"
	"github.com/azylman/mirrormere/internal/rotation"
	"github.com/azylman/mirrormere/internal/runutil"
	"github.com/azylman/mirrormere/internal/server"
	"github.com/azylman/mirrormere/internal/solar"
	"github.com/azylman/mirrormere/internal/video"
	"github.com/azylman/mirrormere/internal/voice"
	"github.com/azylman/mirrormere/internal/widget"
)

func main() {
	if run(os.Args[1:]) != nil {
		os.Exit(1)
	}
}

// run binds Run to the process signals and stdio, reporting a failure on stderr.
func run(args []string) error {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	if err := Run(ctx, args, os.Stdout, os.Stderr); err != nil && !errors.Is(err, http.ErrServerClosed) {
		_, _ = fmt.Fprintf(os.Stderr, "server error: %v\n", err)
		return err
	}
	return nil
}

const (
	defaultConfigPollInterval = 5 * time.Second
	reloadTriggerSIGHUP       = "SIGHUP"
	reloadTriggerConfigPoll   = "config poll"
)

type (
	// Option configures RunWithReady execution.
	Option    func(*runConfig)
	runConfig struct {
		addrChan           chan<- string
		hupChan            <-chan os.Signal
		onReload           func()
		configPollInterval time.Duration
	}
)

type configHashWatcher struct {
	lastHash string
}

func newConfigHashWatcher(initialYAML []byte) *configHashWatcher {
	return &configHashWatcher{lastHash: hashBytes(initialYAML)}
}

func (w *configHashWatcher) record(data []byte) {
	if w == nil || data == nil {
		return
	}
	w.lastHash = hashBytes(data)
}

func (w *configHashWatcher) check(configPath string) ([]byte, bool) {
	data, err := os.ReadFile(configPath)
	if err != nil {
		return nil, false
	}
	sum := hashBytes(data)
	if sum == w.lastHash {
		return nil, false
	}
	w.lastHash = sum
	return data, true
}

func resolveConfigPollInterval(d time.Duration) time.Duration {
	if d <= 0 {
		return defaultConfigPollInterval
	}
	return d
}

func chatLogWidgetIDs(snap *config.Snapshot) (ids []string) {
	if snap != nil && snap.Config != nil {
		for _, w := range snap.Config.Display.Widgets {
			if w.Type == "chat-log" {
				ids = append(ids, w.ID)
			}
		}
	}
	return ids
}

type chatLogPusher interface {
	PushUpdate(widgetID string, data any) (provider.WidgetPayload, error)
}

func newChatLogHook(sp render.StateSnapshotProvider, pusher func() chatLogPusher, store *chatlog.Store) func() {
	return func() { pushChatLogUpdates(sp, pusher(), store) }
}

func pushChatLogUpdates(sp render.StateSnapshotProvider, pusher chatLogPusher, store *chatlog.Store) {
	for _, id := range chatLogWidgetIDs(sp.CurrentSnapshot()) {
		if _, err := pusher.PushUpdate(id, store.View(id, "")); err != nil {
			slog.Warn("chat-log widget update failed", "widget_id", id, "error", err)
		}
	}
}

func chatLogNodeData(sp render.StateSnapshotProvider, store *chatlog.Store) func(widgetID, nodeID string) (any, bool) {
	return func(widgetID, nodeID string) (any, bool) {
		if slices.Contains(chatLogWidgetIDs(sp.CurrentSnapshot()), widgetID) {
			return store.View(widgetID, nodeID), true
		}
		return nil, false
	}
}

func householdNowFunc(sp render.StateSnapshotProvider) func() time.Time {
	return func() time.Time {
		now := time.Now()
		if sp != nil && sp.CurrentSnapshot() != nil && sp.CurrentSnapshot().Config != nil {
			return now.In(sp.CurrentSnapshot().Config.Location())
		}
		return now
	}
}

func householdThemeFunc(sp render.StateSnapshotProvider) func() string {
	return func() string {
		return householdThemeAt(sp, time.Now())
	}
}

func householdThemeAt(sp render.StateSnapshotProvider, now time.Time) string {
	if sp == nil || sp.CurrentSnapshot() == nil || sp.CurrentSnapshot().Config == nil {
		return config.ThemeModeDay
	}
	snap := sp.CurrentSnapshot()
	if mode := snap.Config.Display.Theme.GetMode(); mode == config.ThemeModeNight || mode == config.ThemeModeDay {
		return mode
	}
	if snap.Config.Location() != nil {
		now = now.In(snap.Config.Location())
	}
	if active, ok := snap.Config.Display.Theme.IsNightAt(now); ok {
		if active {
			return config.ThemeModeNight
		}
		return config.ThemeModeDay
	}
	if loc := snap.Config.GetLocationConfig(); loc != nil && loc.Latitude != nil && loc.Longitude != nil {
		if solar.IsNight(loc.GetLatitude(), loc.GetLongitude(), now) {
			return config.ThemeModeNight
		}
	}
	return config.ThemeModeDay
}

func evaluateThemeTransition(currentTheme func() string, sp interface {
	GetTheme() string
	SetTheme(theme string)
}, hub *events.Hub, logger *slog.Logger,
) bool {
	if currentTheme == nil || sp == nil {
		return false
	}
	newTheme := currentTheme()
	if sp.GetTheme() != newTheme {
		if logger != nil {
			logger.Info("theme mode transition detected", "previous", sp.GetTheme(), "new", newTheme)
		}
		sp.SetTheme(newTheme)
		if hub != nil {
			if data, err := json.Marshal(events.ThemeUpdateData{Theme: newTheme}); err == nil {
				hub.Publish(events.EventThemeUpdate, data)
			}
		}
		return true
	}
	return false
}

func newEmberOTAConfigProvider(sp render.StateSnapshotProvider) func() *config.EmberOTAConfig {
	return func() *config.EmberOTAConfig {
		if snap := sp.CurrentSnapshot(); snap != nil && snap.Config != nil {
			return snap.Config.Display.EmberOTA
		}
		return nil
	}
}

func newEmberTWAConfigProvider(sp render.StateSnapshotProvider) func() *config.EmberTWAConfig {
	return func() *config.EmberTWAConfig {
		if snap := sp.CurrentSnapshot(); snap != nil && snap.Config != nil {
			return snap.Config.Display.EmberTWA
		}
		return nil
	}
}

func buildDisplayHandler(stateProvider render.StateSnapshotProvider, currentTheme func() string) *display.Handler {
	cfg := func() *config.Config {
		if snap := stateProvider.CurrentSnapshot(); snap != nil {
			return snap.Config
		}
		return nil
	}
	nodeSnap := func(nodeID string) *config.NodeSnapshot {
		if snap := stateProvider.CurrentSnapshot(); snap != nil {
			return snap.ResolveNode(nodeID)
		}
		return nil
	}
	gridForNode := func(nodeID string) string {
		if ns := nodeSnap(nodeID); ns != nil && ns.Grid.Columns == 3 && ns.Grid.Rows == 6 {
			return "3x6"
		}
		return "6x2"
	}
	hideCursorForNode := func(nodeID string) bool {
		if ns := nodeSnap(nodeID); ns != nil {
			return ns.HideCursor
		}
		return false
	}
	perfForNode := func(nodeID string) bool {
		if ns := nodeSnap(nodeID); ns != nil {
			return ns.Perf
		}
		return false
	}
	powerForNode := func(nodeID string) *config.DisplayPowerConfig {
		if ns := nodeSnap(nodeID); ns != nil {
			return ns.Power
		}
		return nil
	}
	headerVideoForNode := func(nodeID string) *display.HeaderVideoTemplateData {
		if ns := nodeSnap(nodeID); ns != nil {
			if v := ns.Header.Video; v != nil && v.IsEnabled() {
				return &display.HeaderVideoTemplateData{
					Enabled: true, StreamID: v.GetStreamID(), StreamURL: v.StreamURL,
					ControlURL: v.ControlURL, Type: v.GetType(),
				}
			}
		}
		return nil
	}
	return display.NewHandler(
		display.WithThemeProvider(currentTheme),
		display.WithGridProvider(func() string { return gridForNode("") }),
		display.WithGridForNodeProvider(gridForNode),
		display.WithTimezoneProvider(func() string {
			if c := cfg(); c != nil && c.Timezone != "" {
				return c.Timezone
			}
			return "UTC"
		}),
		display.WithHideCursorProvider(func() bool { return hideCursorForNode("") }),
		display.WithHideCursorForNodeProvider(hideCursorForNode),
		display.WithPerfProvider(func() bool { return perfForNode("") }),
		display.WithPerfForNodeProvider(perfForNode),
		display.WithPowerForNodeProvider(powerForNode),
		display.WithEmberOTAProvider(func() bool {
			if c := cfg(); c != nil {
				return c.Display.EmberOTA.IsEnabled()
			}
			return false
		}),
		display.WithRemoteURLProvider(func() string {
			if c := cfg(); c != nil {
				return c.Display.RemoteURL
			}
			return ""
		}),
		display.WithHeaderVideoProvider(func() *display.HeaderVideoTemplateData { return headerVideoForNode("") }),
		display.WithHeaderVideoForNodeProvider(headerVideoForNode),
		display.WithVoiceWaveformProvider(func() *display.VoiceWaveformTemplateData {
			if c := cfg(); c != nil && c.Display.Voice != nil && c.Display.Voice.Waveform.IsEnabled() {
				wv := c.Display.Voice.Waveform
				return &display.VoiceWaveformTemplateData{
					Enabled: true, LevelsURL: wv.GetLevelsURL(), Gain: wv.GetGain(),
				}
			}
			return nil
		}),
	)
}

func checkBoundHostPort(cfg *config.Config, initialHost string, initialPort int, logger *slog.Logger) {
	newHost, newPort := server.DefaultHost, server.DefaultPort
	if cfg.Host != "" {
		newHost = cfg.Host
	}
	if cfg.Port != nil {
		newPort = *cfg.Port
	}
	if newHost != initialHost || newPort != initialPort {
		logger.Warn("host or port changed in configuration; server restart required for changes to take effect",
			"bound_host", initialHost, "bound_port", initialPort, "new_host", newHost, "new_port", newPort)
	}
}

func reloadConfigData(
	trigger string,
	data []byte,
	configManager *config.Manager,
	hub *events.Hub,
	stateProvider *events.InMemoryStateProvider,
	currentTheme func() string,
	initialHost string,
	initialPort int,
	voiceHub *voice.Hub,
	logger *slog.Logger,
) {
	snap, diff, err := configManager.Reload(data)
	if err != nil {
		logger.Error("failed to validate configuration on "+trigger+"; retaining LKGC", "error", err)
		dispatchStatus(hub, configManager.Status(), logger)
		return
	}
	if err := hub.DispatchConfigReload(snap, diff); err != nil {
		logger.Error("failed to dispatch reload", "error", err)
	}
	dispatchStatus(hub, configManager.Status(), logger)
	logger.Info("configuration reloaded successfully on "+trigger, "widgets", len(snap.Config.Display.Widgets))
	evaluateThemeTransition(currentTheme, stateProvider, hub, logger)

	if snap != nil && snap.Config != nil {
		voiceHub.ReloadSpeakerID(snap.Config.VoiceHub)
		checkBoundHostPort(snap.Config, initialHost, initialPort, logger)
	}
}

func reloadConfigOnSIGHUP(
	configPath string,
	configManager *config.Manager,
	hub *events.Hub,
	stateProvider *events.InMemoryStateProvider,
	currentTheme func() string,
	initialHost string,
	initialPort int,
	voiceHub *voice.Hub,
	logger *slog.Logger,
) []byte {
	if configPath == "" {
		return nil
	}
	data, err := os.ReadFile(configPath)
	if err != nil {
		logger.Error("failed to read configuration file on SIGHUP", "path", configPath, "error", err)
		configManager.SetErrorStatus(err)
		dispatchStatus(hub, configManager.Status(), logger)
		return nil
	}
	reloadConfigData(reloadTriggerSIGHUP, data, configManager, hub, stateProvider, currentTheme, initialHost, initialPort, voiceHub, logger)
	return data
}

func finishReload(
	trigger string,
	assetReloader *AssetReloader,
	renderHandler *render.Handler,
	onReload func(),
	logger *slog.Logger,
) {
	if assetReloader != nil {
		cssReloaded, widgetsReloaded := assetReloader.Reload()
		webReloaded := assetReloader.ReloadWeb()
		logger.Info("asset reload on "+trigger+" complete", "css_reloaded", cssReloaded, "widgets_reloaded", widgetsReloaded, "web_reloaded", webReloaded)
		renderHandler.SetCSSPath(resolveCSSPath())
	}
	if onReload != nil {
		onReload()
	}
}

func handleSIGHUP(
	configPath string, configManager *config.Manager, hub *events.Hub,
	stateProvider *events.InMemoryStateProvider, currentTheme func() string,
	initialHost string, initialPort int, assetReloader *AssetReloader,
	renderHandler *render.Handler, voiceHub *voice.Hub, onReload func(), logger *slog.Logger,
) []byte {
	logger.Info("received SIGHUP, reloading configuration and assets", "path", configPath)
	data := reloadConfigOnSIGHUP(configPath, configManager, hub, stateProvider, currentTheme, initialHost, initialPort, voiceHub, logger)
	finishReload(reloadTriggerSIGHUP, assetReloader, renderHandler, onReload, logger)
	return data
}

func dispatchStatus(hub *events.Hub, st config.Status, logger *slog.Logger) {
	if err := hub.DispatchStatus(st); err != nil {
		logger.Error("failed to dispatch status", "error", err)
	}
}

// Run executes the server application with the supplied arguments and context.
func Run(ctx context.Context, args []string, stdout, stderr io.Writer) error {
	return RunWithReady(ctx, args, stdout, stderr, nil)
}

func parseServerCLIArgs(args []string, stderr io.Writer) (string, bool, error) {
	var configPath string
	for _, arg := range args {
		if arg == "-h" || arg == "-help" || arg == "--help" {
			_, err := fmt.Fprintln(stderr, "Usage: mirrormere [config-path]")
			return "", true, err
		}
		if strings.HasPrefix(arg, "-") {
			return "", false, fmt.Errorf("flags are not supported; configure via config file: %s", arg)
		}
		if configPath == "" {
			configPath = arg
		}
	}
	if configPath == "" {
		if configPath = os.Getenv("CONFIG_PATH"); configPath == "" {
			configPath = config.DefaultConfigPath
		}
	}
	return configPath, false, nil
}

// initialAssets bundles the widget loader, asset directories and bootstrap
// configuration resolved before the config manager starts.
type initialAssets struct {
	loader        *widget.Loader
	builtinDir    string
	customDir     string
	initialYAML   []byte
	customCSSPath string
	configPath    string
}

func loadInitialConfigAndAssets(configPath string, args []string) (initialAssets, error) {
	builtinDir := widget.DefaultBuiltinDir
	for _, c := range []string{"/app/widgets", "widgets", "../../widgets"} {
		if fi, err := os.Stat(c); err == nil && fi.IsDir() {
			builtinDir = c
			break
		}
	}
	customDir := widget.DefaultCustomDir
	if configPath != "" {
		if cDir := filepath.Join(filepath.Dir(configPath), "widgets"); cDir != "" {
			if fi, err := os.Stat(cDir); err == nil && fi.IsDir() {
				customDir = cDir
			}
		}
	}
	loader := widget.NewLoader(builtinDir, customDir)

	var initialYAML []byte
	effectiveConfigPath := configPath
	if configPath != "" {
		if data, err := os.ReadFile(configPath); err == nil {
			initialYAML = data
		} else if (len(args) > 0 && configPath == args[0]) || (os.Getenv("CONFIG_PATH") != "" && configPath == os.Getenv("CONFIG_PATH")) {
			return initialAssets{}, fmt.Errorf("failed to read configuration file %q: %w", configPath, err)
		}
	}
	if initialYAML == nil {
		initialYAML = []byte("timezone: UTC\ndisplay:\n  widgets:\n    - id: default-spacer\n      type: spacer\n      dimensions: [6, 2]\n")
		effectiveConfigPath = ""
	}
	customCSSPath := render.DefaultCustomCSSPath
	if effectiveConfigPath != "" {
		customCSSPath = filepath.Join(filepath.Dir(effectiveConfigPath), "custom.css")
	}
	return initialAssets{
		loader:        loader,
		builtinDir:    builtinDir,
		customDir:     customDir,
		initialYAML:   initialYAML,
		customCSSPath: customCSSPath,
		configPath:    effectiveConfigPath,
	}, nil
}

func pollAssets(
	assetReloader *AssetReloader,
	renderHandler *render.Handler,
	onReload func(),
	logger *slog.Logger,
) {
	if assetReloader == nil {
		return
	}
	cssReloaded, widgetsReloaded := assetReloader.Reload()
	webReloaded := assetReloader.ReloadWeb()
	if !cssReloaded && !widgetsReloaded && !webReloaded {
		return
	}
	logger.Info("asset reload on "+reloadTriggerConfigPoll+" complete", "css_reloaded", cssReloaded, "widgets_reloaded", widgetsReloaded, "web_reloaded", webReloaded)
	renderHandler.SetCSSPath(resolveCSSPath())
	if onReload != nil {
		onReload()
	}
}

func startReloadWatchers(
	ctx context.Context,
	configPath string,
	configManager *config.Manager,
	hub *events.Hub,
	stateProvider *events.InMemoryStateProvider,
	currentTheme func() string,
	initialHost string,
	initialPort int,
	assetReloader *AssetReloader,
	renderHandler *render.Handler,
	voiceHub *voice.Hub,
	hupChan <-chan os.Signal,
	onReload func(),
	pollInterval time.Duration,
	hashWatcher *configHashWatcher,
	logger *slog.Logger,
) context.CancelFunc {
	hupCtx, hupCancel := context.WithCancel(ctx)
	var wg sync.WaitGroup
	wg.Add(2)

	themeTicker := time.NewTicker(30 * time.Second)
	go func() {
		defer wg.Done()
		defer themeTicker.Stop()
		for {
			select {
			case <-hupCtx.Done():
				return
			case <-themeTicker.C:
				evaluateThemeTransition(currentTheme, stateProvider, hub, logger)
			}
		}
	}()

	go func() {
		defer wg.Done()
		var pollTicker *time.Ticker
		var pollChan <-chan time.Time
		if configPath != "" {
			pollTicker = time.NewTicker(resolveConfigPollInterval(pollInterval))
			defer pollTicker.Stop()
			pollChan = pollTicker.C
		}
		for {
			select {
			case <-hupCtx.Done():
				return
			case sig, ok := <-hupChan:
				if !ok {
					return
				}
				if sig == syscall.SIGHUP {
					data := handleSIGHUP(configPath, configManager, hub, stateProvider, currentTheme, initialHost, initialPort, assetReloader, renderHandler, voiceHub, onReload, logger)
					hashWatcher.record(data)
				}
			case <-pollChan:
				if data, changed := hashWatcher.check(configPath); changed {
					logger.Info("configuration change detected on config poll, reloading configuration and assets", "path", configPath)
					reloadConfigData(reloadTriggerConfigPoll, data, configManager, hub, stateProvider, currentTheme, initialHost, initialPort, voiceHub, logger)
					finishReload(reloadTriggerConfigPoll, assetReloader, renderHandler, onReload, logger)
					continue
				}
				pollAssets(assetReloader, renderHandler, onReload, logger)
			}
		}
	}()

	return func() {
		hupCancel()
		wg.Wait()
	}
}

func resolveServerHostPort(snapshot *config.Snapshot) (string, int) {
	initialHost, initialPort := server.DefaultHost, server.DefaultPort
	if snapshot != nil && snapshot.Config != nil {
		if snapshot.Config.Host != "" {
			initialHost = snapshot.Config.Host
		}
		if snapshot.Config.Port != nil {
			initialPort = *snapshot.Config.Port
		}
	}
	return initialHost, initialPort
}

func newProviderRegistry(configPath string) provider.Registry {
	reg := provider.NewRegistry()
	if configPath != "" {
		reg.Register("photo-carousel", func() provider.Provider {
			return provider.NewPhotosProvider(
				provider.WithPhotosCacheDir(provider.DefaultPhotosCacheDir),
				provider.WithPhotosSyncIntervals(provider.DefaultPhotosPage1Interval, provider.DefaultPhotosFullSyncInterval),
			)
		})
	}
	return reg
}

// RunWithReady executes the server and signals readyChan when the listener is active.
func RunWithReady(ctx context.Context, args []string, stdout, stderr io.Writer, readyChan chan<- struct{}, opts ...Option) error {
	var rcfg runConfig
	for _, opt := range opts {
		opt(&rcfg)
	}

	logger := slog.New(slog.NewTextHandler(stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))

	configPath, helpShown, err := parseServerCLIArgs(args, stderr)
	if helpShown || err != nil {
		return err
	}

	assets, err := loadInitialConfigAndAssets(configPath, args)
	if err != nil {
		return err
	}
	configPath = assets.configPath
	loader := assets.loader

	var mgrOpts []config.ManagerOption
	if configPath != "" {
		mgrOpts = append(mgrOpts, config.WithUseConfigOverridePath(), config.WithOverridePath(""))
	}
	configManager, err := config.NewManager(assets.initialYAML, loader, os.Getenv, logger, mgrOpts...)
	if err != nil {
		return fmt.Errorf("failed to initialize configuration manager: %w", err)
	}
	snapshot := configManager.CurrentSnapshot()
	initialHost, initialPort := resolveServerHostPort(snapshot)

	stateProvider := events.NewInMemoryStateProvider(configManager)
	currentTheme := householdThemeFunc(stateProvider)
	stateProvider.SetTheme(currentTheme())
	hub := events.NewHub(events.HubConfig{}, stateProvider, logger)
	defer hub.Close()

	var chatLogCfg *config.ChatLogConfig
	var voiceHubCfg *config.VoiceHubConfig
	if snapshot != nil && snapshot.Config != nil {
		chatLogCfg, voiceHubCfg = snapshot.Config.ChatLog, snapshot.Config.VoiceHub
	}
	chatStore := chatlog.NewStore(chatlog.WithTTL(chatLogCfg.GetTTL()), chatlog.WithMaxPerKey(chatLogCfg.GetMaxMessagesPerNode()))
	reg := newProviderRegistry(configPath)
	videoCoord := video.NewCoordinator(hub, video.WithSink(stateProvider))
	defer videoCoord.Close()

	var providerCoord *provider.ProviderCoordinator
	voiceCoord := voice.NewCoordinator(hub, stateProvider)
	defer voiceCoord.Stop()
	voiceHub := voice.NewHub(voiceHubCfg, voiceCoord,
		voice.WithNowFunc(householdNowFunc(stateProvider)),
		voice.WithChatLog(chatStore, newChatLogHook(stateProvider, func() chatLogPusher { return providerCoord }, chatStore)),
	)

	rotationCoord := rotation.NewCoordinator(rotation.Config{Broadcaster: hub, Logger: logger}, snapshot)
	defer rotationCoord.Stop()
	hub.SetRotationCoordinator(rotationCoord)

	providerCoord = provider.NewCoordinator(provider.CoordinatorConfig{
		Registry: reg, Broadcaster: hub, StateSink: stateProvider, Logger: logger, ChatLog: chatStore,
	}, snapshot)
	defer func() {
		if err = providerCoord.Shutdown(context.WithoutCancel(ctx)); err != nil {
			logger.Warn("failed to stop provider coordinator", "error", err)
		}
	}()
	hub.SetProviderCoordinator(providerCoord)

	listsHandler := server.NewDefaultListsHandler(server.WithItemCompleter(providerCoord))

	renderEngine := render.NewEngine(loader, stateProvider,
		render.WithNowFunc(householdNowFunc(stateProvider)),
		render.WithNodeDataFunc(chatLogNodeData(stateProvider, chatStore)),
	)
	renderHandler := render.NewHandler(renderEngine, loader, render.WithCSSPath(resolveCSSPath()), render.WithCustomCSSPath(assets.customCSSPath))
	assetReloader := NewAssetReloader(assets.customCSSPath, loader, assets.builtinDir, assets.customDir, renderEngine, configManager, hub, logger, WithWebDir(resolveWebDir(configPath)))

	var hupChan <-chan os.Signal
	if rcfg.hupChan != nil {
		hupChan = rcfg.hupChan
	} else {
		ch := make(chan os.Signal, 1)
		signal.Notify(ch, syscall.SIGHUP)
		hupChan = ch
		defer signal.Stop(ch)
	}

	hashWatcher := newConfigHashWatcher(assets.initialYAML)
	hupCancel := startReloadWatchers(ctx, configPath, configManager, hub, stateProvider, currentTheme, initialHost, initialPort, assetReloader, renderHandler, voiceHub, hupChan, rcfg.onReload, rcfg.configPollInterval, hashWatcher, logger)
	defer hupCancel()

	portVal := initialPort
	if portVal == 0 {
		portVal = -1
	}
	haActionHandler := server.NewDefaultWidgetActionHandler(server.WithHAActionClient(http.DefaultClient, "", ""), server.WithWidgetActionCaller(providerCoord), server.WithWidgetActionLogger(logger))

	cfg := server.Config{
		Host:                 initialHost,
		Port:                 portVal,
		AssetLinksHandler:    server.NewDefaultAssetLinksHandler(newEmberTWAConfigProvider(stateProvider)),
		AudioHandler:         server.NewDefaultAudioHandler(audio.NewCoordinator(hub, stateProvider)),
		DisplayHandler:       buildDisplayHandler(stateProvider, currentTheme),
		EmberOTAHandler:      server.NewDefaultEmberOTAHandler(newEmberOTAConfigProvider(stateProvider)),
		EventsHandler:        events.Handler(hub),
		LayoutEditorHandler:  server.NewDefaultLayoutEditorHandler(configManager, hub, loader, logger),
		ListsHandler:         listsHandler,
		PushHandler:          provider.NewPushHandler(providerCoord),
		RenderHandler:        renderHandler,
		ScreenHandler:        rotation.NewHandler(rotationCoord),
		VideoHandler:         server.NewDefaultVideoHandler(videoCoord),
		VoiceHandler:         server.NewDefaultVoiceHandler(voiceCoord, voiceHub, server.WithVoiceMetrics(voice.DefaultMetrics())),
		WidgetActionHandler:  haActionHandler,
		WidgetArtworkHandler: server.NewDefaultWidgetArtworkHandler(providerCoord),
	}
	cfg.ApplyDefaults()

	srv := server.New(cfg)
	bindAddr := fmt.Sprintf("%s:%d", cfg.Host, cfg.Port)
	var lc net.ListenConfig
	listener, err := lc.Listen(ctx, "tcp", bindAddr)
	if err != nil {
		return fmt.Errorf("failed to bind address %s: %w", bindAddr, err)
	}

	if _, err := fmt.Fprintf(stdout, "Mirrormere daemon listening on %s (v%s)\n", listener.Addr().String(), server.Version); err != nil {
		runutil.CloseListener(listener, nil)
		return err
	}

	if rcfg.addrChan != nil {
		rcfg.addrChan <- listener.Addr().String()
	}
	if readyChan != nil {
		readyChan <- struct{}{}
	}

	errChan := make(chan error, 1)
	go func() { errChan <- srv.Serve(listener) }()

	select {
	case <-ctx.Done():
		hub.Close()
		shutdownCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		return srv.Shutdown(shutdownCtx)
	case err := <-errChan:
		return err
	}
}

func resolveCSSPath() string {
	for _, c := range []string{render.DefaultCSSPath, filepath.Join("..", "..", render.DefaultCSSPath)} {
		if fi, err := os.Stat(c); err == nil && !fi.IsDir() {
			return c
		}
	}
	return render.DefaultCSSPath
}

func resolveWebDir(configPath string) string {
	var candidates []string
	if configPath != "" {
		candidates = append(candidates, filepath.Join(filepath.Dir(configPath), "web"))
	}
	candidates = append(candidates, "/app/web", "web", filepath.Join("..", "..", "web"))
	for _, c := range candidates {
		if fi, err := os.Stat(c); err == nil && fi.IsDir() {
			return c
		}
	}
	return "/app/web"
}
