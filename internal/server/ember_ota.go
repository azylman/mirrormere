package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/azylman/mirrormere/internal/api"
	"github.com/azylman/mirrormere/internal/config"
	"github.com/azylman/mirrormere/internal/httpx"
)

const (
	emberOTAApkPath             = "/ember/ember.apk"
	emberAPKContentType         = "application/vnd.android.package-archive"
	defaultEmberManifestTimeout = 10 * time.Second
	defaultEmberManifestMaxSize = 64 * 1024
	defaultEmberAPKTimeout      = 120 * time.Second
	defaultEmberAPKMaxBytes     = 256 * 1024 * 1024
	maxEmberOTARedirects        = 5
)

var (
	errEmberOTADisabled = errors.New("ember ota is disabled")
	errEmberOTAUpstream = errors.New("ember ota upstream unavailable")
)

type emberUpstreamManifest struct {
	VersionCode int    `json:"version_code"`
	VersionName string `json:"version_name"`
	SHA256      string `json:"sha256"`
	APKURL      string `json:"apk_url"`
}

// EmberOTAManifestResponse is the same-origin JSON payload returned by GET /ember/latest.json.
type EmberOTAManifestResponse struct {
	VersionCode int    `json:"version_code"`
	VersionName string `json:"version_name"`
	SHA256      string `json:"sha256"`
	APKURL      string `json:"apk_url"`
}

type cachedEmberManifest struct {
	manifest    emberUpstreamManifest
	manifestURL string
	fetchedAt   time.Time
}

// EmberOTAOption configures DefaultEmberOTAHandler instances.
type EmberOTAOption func(*DefaultEmberOTAHandler)

// WithEmberOTAClients overrides the HTTP clients used to fetch the manifest and stream the APK.
func WithEmberOTAClients(manifestClient, apkClient *http.Client) EmberOTAOption {
	return func(h *DefaultEmberOTAHandler) {
		if manifestClient != nil {
			h.manifestClient = manifestClient
		}
		if apkClient != nil {
			h.apkClient = apkClient
		}
	}
}

// WithEmberOTAClock overrides the clock used for manifest cache TTL checks and write deadlines.
func WithEmberOTAClock(now func() time.Time) EmberOTAOption {
	return func(h *DefaultEmberOTAHandler) {
		if now != nil {
			h.now = now
		}
	}
}

// WithEmberOTAMaxAPKBytes overrides the maximum APK stream size in bytes.
func WithEmberOTAMaxAPKBytes(maxBytes int64) EmberOTAOption {
	return func(h *DefaultEmberOTAHandler) {
		if maxBytes > 0 {
			h.maxAPKBytes = maxBytes
		}
	}
}

// DefaultEmberOTAHandler serves GET /ember/latest.json and GET /ember/ember.apk from the same origin.
type DefaultEmberOTAHandler struct {
	cfgProvider    func() *config.EmberOTAConfig
	manifestClient *http.Client
	apkClient      *http.Client
	now            func() time.Time
	apkTimeout     time.Duration
	maxAPKBytes    int64

	mu     sync.Mutex
	cached *cachedEmberManifest
}

var _ EmberOTAHandler = (*DefaultEmberOTAHandler)(nil)

// NewDefaultEmberOTAHandler constructs a DefaultEmberOTAHandler reading config dynamically via cfgProvider.
func NewDefaultEmberOTAHandler(cfgProvider func() *config.EmberOTAConfig, opts ...EmberOTAOption) *DefaultEmberOTAHandler {
	h := &DefaultEmberOTAHandler{
		cfgProvider: cfgProvider,
		manifestClient: &http.Client{
			Transport: &http.Transport{},
			Timeout:   defaultEmberManifestTimeout,
		},
		apkClient: &http.Client{
			Transport: &http.Transport{},
			Timeout:   defaultEmberAPKTimeout,
		},
		now:         time.Now,
		apkTimeout:  defaultEmberAPKTimeout,
		maxAPKBytes: defaultEmberAPKMaxBytes,
	}
	for _, opt := range opts {
		opt(h)
	}
	return h
}

func validateEmberAPKURL(raw string) error {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed != raw {
		return fmt.Errorf("apk_url must not be empty or whitespace-padded")
	}
	u, err := url.ParseRequestURI(trimmed)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
		return fmt.Errorf("apk_url must be a valid https:// URL without userinfo")
	}
	return nil
}

func (h *DefaultEmberOTAHandler) enabledConfig() (*config.EmberOTAConfig, error) {
	if h.cfgProvider == nil {
		return nil, errEmberOTADisabled
	}
	cfg := h.cfgProvider()
	if cfg == nil || !cfg.IsEnabled() || strings.TrimSpace(cfg.ManifestURL) == "" {
		return nil, errEmberOTADisabled
	}
	return cfg, nil
}

func (h *DefaultEmberOTAHandler) fetchManifest(ctx context.Context, manifestURL string) (emberUpstreamManifest, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, manifestURL, http.NoBody)
	if err != nil {
		return emberUpstreamManifest{}, fmt.Errorf("%w: build manifest request: %w", errEmberOTAUpstream, err)
	}
	body, status, err := httpx.GetBounded(ctx, h.manifestClient, req, defaultEmberManifestMaxSize)
	if err != nil {
		return emberUpstreamManifest{}, fmt.Errorf("%w: fetch manifest: %w", errEmberOTAUpstream, err)
	}
	if status != http.StatusOK {
		return emberUpstreamManifest{}, fmt.Errorf("%w: manifest returned status %d", errEmberOTAUpstream, status)
	}
	var manifest emberUpstreamManifest
	if err := json.Unmarshal(body, &manifest); err != nil {
		return emberUpstreamManifest{}, fmt.Errorf("%w: invalid manifest json: %w", errEmberOTAUpstream, err)
	}
	if manifest.VersionCode <= 0 {
		return emberUpstreamManifest{}, fmt.Errorf("%w: manifest version_code must be positive", errEmberOTAUpstream)
	}
	if err := validateEmberAPKURL(manifest.APKURL); err != nil {
		return emberUpstreamManifest{}, fmt.Errorf("%w: %w", errEmberOTAUpstream, err)
	}
	return manifest, nil
}

func (h *DefaultEmberOTAHandler) getManifest(ctx context.Context, cfg *config.EmberOTAConfig) (emberUpstreamManifest, error) {
	manifestURL := strings.TrimSpace(cfg.ManifestURL)
	ttl := time.Duration(cfg.GetCheckIntervalSeconds()) * time.Second

	h.mu.Lock()
	defer h.mu.Unlock()

	now := h.now()
	if ttl > 0 && h.cached != nil && h.cached.manifestURL == manifestURL && now.Sub(h.cached.fetchedAt) < ttl {
		return h.cached.manifest, nil
	}

	manifest, err := h.fetchManifest(ctx, manifestURL)
	if err != nil {
		return emberUpstreamManifest{}, err
	}
	h.cached = &cachedEmberManifest{
		manifest:    manifest,
		manifestURL: manifestURL,
		fetchedAt:   now,
	}
	return manifest, nil
}

// GetEmberLatestJSON serves the cached upstream EMBER manifest rewritten to the same-origin APK path.
func (h *DefaultEmberOTAHandler) GetEmberLatestJSON(w http.ResponseWriter, r *http.Request) {
	if !api.AllowMethods(w, r, http.MethodGet, http.MethodHead) {
		return
	}
	cfg, err := h.enabledConfig()
	if err != nil {
		api.WriteError(w, http.StatusNotFound, "ember ota not enabled")
		return
	}
	manifest, err := h.getManifest(r.Context(), cfg)
	if err != nil {
		slog.Warn("failed to fetch EMBER OTA manifest", "error", err)
		api.WriteError(w, http.StatusBadGateway, "ember ota manifest unavailable")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == http.MethodHead {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		return
	}
	api.WriteJSON(w, http.StatusOK, EmberOTAManifestResponse{
		VersionCode: manifest.VersionCode,
		VersionName: manifest.VersionName,
		SHA256:      manifest.SHA256,
		APKURL:      emberOTAApkPath,
	})
}

func (h *DefaultEmberOTAHandler) newAPKHTTPClient() *http.Client {
	client := *h.apkClient
	priorRedirect := client.CheckRedirect
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= maxEmberOTARedirects {
			return fmt.Errorf("too many redirects fetching ember apk")
		}
		if err := validateEmberAPKURL(req.URL.String()); err != nil {
			return err
		}
		if priorRedirect != nil {
			return priorRedirect(req, via)
		}
		return nil
	}
	return &client
}

// GetEmberAPK streams the APK referenced by the configured manifest's validated HTTPS apk_url.
func (h *DefaultEmberOTAHandler) GetEmberAPK(w http.ResponseWriter, r *http.Request) {
	if !api.AllowMethods(w, r, http.MethodGet, http.MethodHead) {
		return
	}
	cfg, err := h.enabledConfig()
	if err != nil {
		api.WriteError(w, http.StatusNotFound, "ember ota not enabled")
		return
	}
	manifest, err := h.getManifest(r.Context(), cfg)
	if err != nil {
		slog.Warn("failed to resolve EMBER OTA manifest for apk download", "error", err)
		api.WriteError(w, http.StatusBadGateway, "ember ota manifest unavailable")
		return
	}
	if err = validateEmberAPKURL(manifest.APKURL); err != nil {
		api.WriteError(w, http.StatusBadGateway, "invalid ember apk url")
		return
	}

	if dlErr := http.NewResponseController(w).SetWriteDeadline(h.now().Add(h.apkTimeout)); dlErr != nil && !errors.Is(dlErr, http.ErrNotSupported) {
		slog.Warn("failed to extend EMBER OTA apk write deadline", "error", dlErr)
	}
	ctx, cancel := context.WithTimeout(r.Context(), h.apkTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, r.Method, manifest.APKURL, http.NoBody)
	if err != nil {
		api.WriteError(w, http.StatusBadGateway, "failed to build ember apk request")
		return
	}
	resp, err := h.newAPKHTTPClient().Do(req)
	if err != nil {
		slog.Warn("failed to fetch EMBER OTA apk", "error", err)
		api.WriteError(w, http.StatusBadGateway, "ember apk unavailable")
		return
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		api.WriteError(w, http.StatusBadGateway, "ember apk unavailable")
		return
	}
	if resp.ContentLength > h.maxAPKBytes {
		api.WriteError(w, http.StatusBadGateway, "ember apk exceeds size limit")
		return
	}

	w.Header().Set("Content-Type", emberAPKContentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	if resp.ContentLength >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(resp.ContentLength, 10))
	}
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	written, err := io.Copy(w, io.LimitReader(resp.Body, h.maxAPKBytes))
	if err != nil {
		slog.Warn("error streaming EMBER OTA apk", "bytes_written", written, "error", err)
		return
	}
	if written == h.maxAPKBytes {
		var probe [1]byte
		n, readErr := resp.Body.Read(probe[:])
		if n > 0 {
			slog.Warn("EMBER OTA apk stream truncated at size limit", "max_bytes", h.maxAPKBytes)
		} else if readErr != nil && !errors.Is(readErr, io.EOF) {
			slog.Warn("error probing EMBER OTA apk stream end", "error", readErr)
		}
	}
}
