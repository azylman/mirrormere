package provider

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const (
	defaultCastControlTitle      = "Cast Control"
	defaultCastControlWidgetID   = "cast-control"
	defaultCastControlTimeout    = 10 * time.Second
	defaultCastArtworkTimeout    = 5 * time.Second
	defaultCastWSMinBackoff      = 1 * time.Second
	defaultCastWSMaxBackoff      = 30 * time.Second
	defaultCastWSReadLimitBytes  = 4 * 1024 * 1024
	maxCastArtworkBytes          = 5 * 1024 * 1024
	maxCastStatesResponseBytes   = 16 * 1024 * 1024
	maxCastArtworkRedirectCount  = 3
	mediaPlayerDomain            = "media_player"
	mediaPlayerEntityPrefix      = "media_player."
	schemeHTTP                   = "http"
	schemeHTTPS                  = "https"
	haWSAuthRequired             = "auth_required"
	haWSAuthOK                   = "auth_ok"
	haWSAuthInvalid              = "auth_invalid"
	haWSResult                   = "result"
	haWSEventType                = "event"
	haStateChangedEventType      = "state_changed"
	haEntityPictureAttributeName = "entity_picture"
)

// Sentinel errors for Cast Control allowlist and artwork proxy operations.
var (
	ErrEntityNotAllowed = errors.New("entity_id is not allowlisted")
	ErrArtworkNotFound  = errors.New("artwork not found")
	ErrArtworkInvalid   = errors.New("artwork response invalid")
	ErrArtworkBlocked   = errors.New("artwork target blocked")
)

var (
	castControlAllowedServices = []string{
		"media_play_pause",
		"media_play",
		"media_pause",
		"media_stop",
		"media_next_track",
		"media_previous_track",
		"volume_set",
		"volume_mute",
		"volume_up",
		"volume_down",
		"turn_on",
		"turn_off",
	}
	mediaPlayerObjectIDRegex = regexp.MustCompile(`^[a-z0-9_]+$`)
)

// CastDeviceConfig describes one configured media_player device in display order.
type CastDeviceConfig struct {
	EntityID string
	Label    string
}

// CastDeviceState represents the normalized playback state of a single media_player entity.
type CastDeviceState struct {
	EntityID               string   `json:"entity_id"`
	Label                  string   `json:"label"`
	State                  string   `json:"state"`
	MediaTitle             string   `json:"media_title,omitempty"`
	MediaArtist            string   `json:"media_artist,omitempty"`
	MediaAlbum             string   `json:"media_album,omitempty"`
	AppName                string   `json:"app_name,omitempty"`
	ArtworkURL             string   `json:"artwork_url,omitempty"`
	VolumeLevel            *float64 `json:"volume_level,omitempty"`
	IsVolumeMuted          *bool    `json:"is_volume_muted,omitempty"`
	MediaDuration          *float64 `json:"media_duration,omitempty"`
	MediaPosition          *float64 `json:"media_position,omitempty"`
	MediaPositionUpdatedAt string   `json:"media_position_updated_at,omitempty"`
	SupportedFeatures      *int     `json:"supported_features,omitempty"`
}

// CastControlSnapshot is the normalized payload emitted by Fetch and Subscribe for cast-control.
type CastControlSnapshot struct {
	Title         string            `json:"title"`
	DefaultEntity string            `json:"default_entity,omitempty"`
	WSConnected   bool              `json:"ws_connected"`
	LastUpdated   string            `json:"last_updated"`
	Devices       []CastDeviceState `json:"devices"`
}

// CastControlOption configures optional dependencies on CastControlProvider.
type CastControlOption func(*CastControlProvider)

// CastControlProvider implements Provider, WidgetServiceCaller, and WidgetArtworkProvider
// for multi-device Home Assistant media_player control with real-time WebSocket updates.
type CastControlProvider struct {
	mu            sync.RWMutex
	client        *http.Client
	artworkClient *http.Client
	baseURL       string
	token         string
	widgetID      string
	title         string
	defaultEntity string
	devices       []CastDeviceConfig
	allowed       map[string]CastDeviceConfig
	states        map[string]EntityState
	rawPictures   map[string]string
	wsConnected   bool
	lastUpdated   string
	minBackoff    time.Duration
	maxBackoff    time.Duration
	nowFunc       func() time.Time
	logger        *slog.Logger
}

var (
	_ Provider              = (*CastControlProvider)(nil)
	_ WidgetServiceCaller   = (*CastControlProvider)(nil)
	_ WidgetArtworkProvider = (*CastControlProvider)(nil)
)

func init() {
	registerBuiltin("cast-control", func() Provider {
		return NewCastControlProvider()
	})
}

// NewCastControlProvider constructs a CastControlProvider with isolated HTTP clients.
func NewCastControlProvider(opts ...CastControlOption) *CastControlProvider {
	transport := http.DefaultTransport
	if base, ok := http.DefaultTransport.(*http.Transport); ok {
		transport = base.Clone()
	}
	haClient := &http.Client{
		Transport:     transport,
		Timeout:       defaultCastControlTimeout,
		CheckRedirect: rejectAllRedirects,
	}
	p := &CastControlProvider{
		client:        haClient,
		artworkClient: newPublicArtworkHTTPClient(),
		allowed:       make(map[string]CastDeviceConfig),
		states:        make(map[string]EntityState),
		rawPictures:   make(map[string]string),
		minBackoff:    defaultCastWSMinBackoff,
		maxBackoff:    defaultCastWSMaxBackoff,
		nowFunc:       time.Now,
		logger:        slog.Default(),
	}
	for _, opt := range opts {
		opt(p)
	}
	return p
}

func newPublicArtworkHTTPClient() *http.Client {
	dialer := &net.Dialer{Timeout: defaultCastArtworkTimeout}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			return dialPublicOnly(ctx, dialer, net.DefaultResolver, network, addr)
		},
	}
	return &http.Client{
		Transport: transport,
		Timeout:   defaultCastArtworkTimeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			return checkExternalArtworkRedirect(req, via, net.DefaultResolver)
		},
	}
}

func rejectAllRedirects(_ *http.Request, _ []*http.Request) error {
	return http.ErrUseLastResponse
}

func dialPublicOnly(ctx context.Context, dialer *net.Dialer, resolver *net.Resolver, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid address", ErrArtworkBlocked)
	}
	ip, err := resolveAndValidatePublicIP(ctx, resolver, host)
	if err != nil {
		return nil, err
	}
	return dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
}

func checkExternalArtworkRedirect(req *http.Request, via []*http.Request, resolver *net.Resolver) error {
	if len(via) >= maxCastArtworkRedirectCount {
		return fmt.Errorf("%w: too many redirects", ErrArtworkInvalid)
	}
	if req.URL.Scheme != schemeHTTPS || req.URL.User != nil || req.URL.Hostname() == "" {
		return fmt.Errorf("%w: redirect must use credential-free https URL", ErrArtworkBlocked)
	}
	if _, err := resolveAndValidatePublicIP(req.Context(), resolver, req.URL.Hostname()); err != nil {
		return err
	}
	return nil
}

func resolveAndValidatePublicIP(ctx context.Context, resolver *net.Resolver, host string) (netip.Addr, error) {
	if parsed, err := netip.ParseAddr(host); err == nil {
		if !isPublicAddr(parsed) {
			return netip.Addr{}, fmt.Errorf("%w: non-public target address", ErrArtworkBlocked)
		}
		return parsed.Unmap(), nil
	}
	addrs, err := resolver.LookupNetIP(ctx, "ip", host)
	if err != nil || len(addrs) == 0 {
		return netip.Addr{}, fmt.Errorf("%w: host lookup failed", ErrArtworkBlocked)
	}
	for _, addr := range addrs {
		if !isPublicAddr(addr) {
			return netip.Addr{}, fmt.Errorf("%w: non-public target address", ErrArtworkBlocked)
		}
	}
	return addrs[0].Unmap(), nil
}

var (
	nonPublicIPv4Prefixes = []netip.Prefix{
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0, 0, 0, 0}), 8),          // "this" network (RFC 1122)
		netip.PrefixFrom(netip.AddrFrom4([4]byte{100, 64, 0, 0}), 10),      // CGNAT / Tailscale (RFC 6598)
		netip.PrefixFrom(netip.AddrFrom4([4]byte{192, 0, 0, 0}), 24),       // IETF protocol assignments (RFC 6890)
		netip.PrefixFrom(netip.AddrFrom4([4]byte{198, 18, 0, 0}), 15),      // benchmarking (RFC 2544)
		netip.PrefixFrom(netip.AddrFrom4([4]byte{240, 0, 0, 0}), 4),        // reserved & broadcast (RFC 1112 / RFC 919)
		netip.PrefixFrom(netip.AddrFrom4([4]byte{255, 255, 255, 255}), 32), // limited broadcast
	}
	nat64WellKnownPrefix = netip.MustParsePrefix("64:ff9b::/96")
	nat64LocalUsePrefix  = netip.MustParsePrefix("64:ff9b:1::/48")
	sixToFourPrefix      = netip.MustParsePrefix("2002::/16")
)

func isPublicAddr(addr netip.Addr) bool {
	if !addr.IsValid() {
		return false
	}
	a := addr.Unmap()
	if a.IsLoopback() ||
		a.IsPrivate() ||
		a.IsLinkLocalUnicast() ||
		a.IsLinkLocalMulticast() ||
		a.IsMulticast() ||
		a.IsUnspecified() {
		return false
	}
	if a.Is4() {
		for _, pfx := range nonPublicIPv4Prefixes {
			if pfx.Contains(a) {
				return false
			}
		}
		return true
	}
	if nat64LocalUsePrefix.Contains(a) {
		return false
	}
	b := a.As16()
	if nat64WellKnownPrefix.Contains(a) {
		return isPublicAddr(netip.AddrFrom4([4]byte(b[12:16])))
	}
	if sixToFourPrefix.Contains(a) {
		return isPublicAddr(netip.AddrFrom4([4]byte(b[2:6])))
	}
	return true
}

// Init configures the provider's Home Assistant endpoint, token, and ordered device allowlist.
func (p *CastControlProvider) Init(_ context.Context, cfg map[string]any, opts InitOptions) error {
	p.mu.Lock()
	defer p.mu.Unlock()

	baseURL := resolveConfigField(cfg, opts, "url", "base_url")
	if baseURL == "" {
		baseURL = strings.TrimSpace(opts.Endpoint)
	}
	if baseURL == "" {
		baseURL = p.baseURL
	}
	baseURL, err := validateHABaseURL(baseURL)
	if err != nil {
		return err
	}

	token := resolveToken(cfg, opts, p.token)
	if token == "" {
		return errors.New("cast-control provider requires a valid access token (via 'token_env' or opts.Token)")
	}

	devices, allowed, err := parseCastDevices(cfg["devices"])
	if err != nil {
		return err
	}

	defaultEntity := ""
	if rawDefault, ok := cfg["default_entity"].(string); ok {
		defaultEntity = strings.TrimSpace(rawDefault)
	}
	if defaultEntity != "" {
		if _, ok := allowed[defaultEntity]; !ok {
			return fmt.Errorf("default_entity %q is not in configured devices", defaultEntity)
		}
	}

	title := defaultCastControlTitle
	if rawTitle, ok := cfg["title"].(string); ok && strings.TrimSpace(rawTitle) != "" {
		title = strings.TrimSpace(rawTitle)
	}

	widgetID := strings.TrimSpace(opts.ID)
	if widgetID == "" {
		widgetID = defaultCastControlWidgetID
	}

	p.baseURL = baseURL
	p.token = token
	p.widgetID = widgetID
	p.title = title
	p.defaultEntity = defaultEntity
	p.devices = devices
	p.allowed = allowed
	p.states = make(map[string]EntityState)
	p.rawPictures = make(map[string]string)
	p.wsConnected = false
	p.lastUpdated = ""
	return nil
}

func validateHABaseURL(raw string) (string, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	if trimmed == "" {
		return "", errors.New("cast-control provider requires a valid URL (via 'url', 'base_url', 'url_env', or opts.Endpoint)")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || (parsed.Scheme != schemeHTTP && parsed.Scheme != schemeHTTPS) || parsed.Host == "" {
		return "", errors.New("cast-control provider URL must be a valid http or https URL")
	}
	return trimmed, nil
}

func parseCastDevices(raw any) ([]CastDeviceConfig, map[string]CastDeviceConfig, error) {
	items, ok := raw.([]any)
	if !ok {
		strItems, isStrSlice := raw.([]string)
		if !isStrSlice {
			return nil, nil, errors.New("cast-control provider requires a non-empty 'devices' list")
		}
		items = make([]any, len(strItems))
		for i, s := range strItems {
			items[i] = s
		}
	}

	devices := make([]CastDeviceConfig, 0, len(items))
	allowed := make(map[string]CastDeviceConfig, len(items))
	for _, item := range items {
		dev, err := parseSingleCastDevice(item)
		if err != nil {
			return nil, nil, err
		}
		if _, exists := allowed[dev.EntityID]; exists {
			continue
		}
		devices = append(devices, dev)
		allowed[dev.EntityID] = dev
	}
	if len(devices) == 0 {
		return nil, nil, errors.New("cast-control provider requires a non-empty 'devices' list")
	}
	return devices, allowed, nil
}

func parseSingleCastDevice(item any) (CastDeviceConfig, error) {
	var entityID, label string
	switch v := item.(type) {
	case string:
		entityID = strings.TrimSpace(v)
	case map[string]any:
		if rawID, ok := v["entity_id"].(string); ok {
			entityID = strings.TrimSpace(rawID)
		}
		if rawLabel, ok := v["label"].(string); ok {
			label = strings.TrimSpace(rawLabel)
		}
	default:
		return CastDeviceConfig{}, errors.New("cast-control devices entries must be strings or objects with entity_id")
	}
	if !isValidMediaPlayerEntityID(entityID) {
		return CastDeviceConfig{}, fmt.Errorf("invalid media_player entity_id %q", entityID)
	}
	return CastDeviceConfig{EntityID: entityID, Label: label}, nil
}

func isValidMediaPlayerEntityID(entityID string) bool {
	if !strings.HasPrefix(entityID, mediaPlayerEntityPrefix) {
		return false
	}
	objectID := strings.TrimPrefix(entityID, mediaPlayerEntityPrefix)
	return mediaPlayerObjectIDRegex.MatchString(objectID)
}

// Fetch retrieves Home Assistant /api/states, filters to allowlisted devices in configured order,
// refreshes the local cache, and returns a complete CastControlSnapshot.
func (p *CastControlProvider) Fetch(ctx context.Context) (any, error) {
	p.mu.RLock()
	baseURL := p.baseURL
	token := p.token
	client := p.client
	p.mu.RUnlock()

	if baseURL == "" {
		return nil, fmt.Errorf("%w: cast-control base URL not configured", ErrUpstreamUnavailable)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/api/states", http.NoBody)
	if err != nil {
		return nil, fmt.Errorf("%w: failed to create states request", ErrUpstreamUnavailable)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: states request failed: %w", ErrUpstreamUnavailable, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, 4096))
		if readErr != nil {
			return nil, formatUpstreamStatusError("states request", resp.StatusCode, "")
		}
		return nil, formatUpstreamStatusError("states request", resp.StatusCode, string(body))
	}

	var allStates []EntityState
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxCastStatesResponseBytes)).Decode(&allStates); err != nil {
		return nil, fmt.Errorf("failed to decode states response: %w", err)
	}

	p.mu.Lock()
	nextStates := make(map[string]EntityState, len(p.allowed))
	nextPics := make(map[string]string, len(p.allowed))
	for _, st := range allStates {
		if _, ok := p.allowed[st.EntityID]; !ok {
			continue
		}
		nextStates[st.EntityID] = st
		if pic := extractValidEntityPicture(st.Attributes); pic != "" {
			nextPics[st.EntityID] = pic
		}
	}
	p.states = nextStates
	p.rawPictures = nextPics
	p.lastUpdated = p.nowFunc().UTC().Format(time.RFC3339)
	snap := p.buildSnapshotLocked()
	p.mu.Unlock()

	return snap, nil
}

// Subscribe maintains a context-aware Home Assistant WebSocket subscription to state_changed events
// and emits complete CastControlSnapshot payloads on connection, state change, and disconnect transitions.
func (p *CastControlProvider) Subscribe(ctx context.Context, eventSink chan<- WidgetPayload) error {
	p.mu.RLock()
	baseURL := p.baseURL
	token := p.token
	minBackoff := p.minBackoff
	maxBackoff := p.maxBackoff
	p.mu.RUnlock()

	wsURL, err := deriveHAWebSocketURL(baseURL)
	if err != nil {
		return err
	}

	delay := minBackoff
	wasConnected := false
	for {
		select {
		case <-ctx.Done():
			p.setWSConnected(false)
			return nil
		default:
		}

		connected, sessionErr := p.runWSSession(ctx, wsURL, token, eventSink)
		if connected {
			delay = minBackoff
			wasConnected = true
		}

		select {
		case <-ctx.Done():
			p.setWSConnected(false)
			return nil
		default:
		}

		if wasConnected {
			wasConnected = false
			snap := p.markDisconnectedAndSnapshot()
			sendCastPayload(ctx, eventSink, snap)
		}

		if sessionErr != nil && p.logger != nil {
			p.logger.Debug("cast-control websocket disconnected", "error", sessionErr)
		}

		if !waitBackoff(ctx, delay) {
			return nil
		}
		delay = min(delay*2, maxBackoff)
	}
}

func deriveHAWebSocketURL(baseURL string) (string, error) {
	parsed, err := url.Parse(strings.TrimRight(strings.TrimSpace(baseURL), "/"))
	if err != nil || parsed.Host == "" {
		return "", errors.New("invalid Home Assistant base URL for websocket")
	}
	switch parsed.Scheme {
	case schemeHTTP:
		parsed.Scheme = "ws"
	case schemeHTTPS:
		parsed.Scheme = "wss"
	default:
		return "", errors.New("unsupported scheme for websocket")
	}
	parsed.Path = strings.TrimRight(parsed.Path, "/") + "/api/websocket"
	return parsed.String(), nil
}

func (p *CastControlProvider) runWSSession(ctx context.Context, wsURL, token string, eventSink chan<- WidgetPayload) (bool, error) {
	dialCtx, dialCancel := context.WithTimeout(ctx, defaultCastControlTimeout)
	defer dialCancel()

	p.mu.RLock()
	httpClient := p.client
	p.mu.RUnlock()

	conn, resp, err := websocket.Dial(dialCtx, wsURL, &websocket.DialOptions{HTTPClient: httpClient})
	if resp != nil && resp.Body != nil {
		_ = resp.Body.Close()
	}
	if err != nil {
		return false, fmt.Errorf("websocket dial failed: %w", err)
	}
	defer func() {
		if closeErr := conn.CloseNow(); closeErr != nil && p.logger != nil {
			p.logger.Debug("cast-control websocket close failed", "error", closeErr)
		}
	}()
	conn.SetReadLimit(defaultCastWSReadLimitBytes)

	if err := p.authenticateAndSubscribeWS(ctx, conn, token); err != nil {
		return false, err
	}

	p.mu.Lock()
	p.wsConnected = true
	p.lastUpdated = p.nowFunc().UTC().Format(time.RFC3339)
	snap := p.buildSnapshotLocked()
	p.mu.Unlock()
	sendCastPayload(ctx, eventSink, snap)

	return true, p.readWSEventsLoop(ctx, conn, eventSink)
}

type haWSMessage struct {
	Type        string     `json:"type"`
	ID          int        `json:"id,omitempty"`
	Success     bool       `json:"success,omitempty"`
	AccessToken string     `json:"access_token,omitempty"`
	EventType   string     `json:"event_type,omitempty"`
	Event       *haWSEvent `json:"event,omitempty"`
}

type haWSEvent struct {
	EventType string          `json:"event_type"`
	Data      haStateChangeEv `json:"data"`
}

type haStateChangeEv struct {
	EntityID string       `json:"entity_id"`
	NewState *EntityState `json:"new_state"`
}

func (*CastControlProvider) authenticateAndSubscribeWS(ctx context.Context, conn *websocket.Conn, token string) error {
	var msg haWSMessage
	if err := readWSJSON(ctx, conn, &msg); err != nil {
		return err
	}
	if msg.Type != haWSAuthRequired {
		return fmt.Errorf("unexpected websocket greeting type %q", msg.Type)
	}

	if err := writeWSJSON(ctx, conn, haWSMessage{Type: "auth", AccessToken: token}); err != nil {
		return err
	}

	msg = haWSMessage{}
	if err := readWSJSON(ctx, conn, &msg); err != nil {
		return err
	}
	if msg.Type == haWSAuthInvalid {
		return ErrUpstreamUnauthorized
	}
	if msg.Type != haWSAuthOK {
		return fmt.Errorf("unexpected websocket auth response type %q", msg.Type)
	}

	if err := writeWSJSON(ctx, conn, haWSMessage{ID: 1, Type: "subscribe_events", EventType: haStateChangedEventType}); err != nil {
		return err
	}

	msg = haWSMessage{}
	if err := readWSJSON(ctx, conn, &msg); err != nil {
		return err
	}
	if msg.Type != haWSResult || !msg.Success {
		return errors.New("websocket state_changed subscription rejected")
	}
	return nil
}

func (p *CastControlProvider) readWSEventsLoop(ctx context.Context, conn *websocket.Conn, eventSink chan<- WidgetPayload) error {
	for {
		var msg haWSMessage
		if err := readWSJSON(ctx, conn, &msg); err != nil {
			select {
			case <-ctx.Done():
				return nil
			default:
				return err
			}
		}
		if msg.Type != haWSEventType || msg.Event == nil || msg.Event.EventType != haStateChangedEventType {
			continue
		}
		entityID := msg.Event.Data.EntityID
		if !p.isEntityAllowed(entityID) {
			continue
		}

		p.mu.Lock()
		if msg.Event.Data.NewState == nil {
			delete(p.states, entityID)
			delete(p.rawPictures, entityID)
		} else {
			st := *msg.Event.Data.NewState
			if st.EntityID == "" {
				st.EntityID = entityID
			}
			p.states[entityID] = st
			if pic := extractValidEntityPicture(st.Attributes); pic != "" {
				p.rawPictures[entityID] = pic
			} else {
				delete(p.rawPictures, entityID)
			}
		}
		p.lastUpdated = p.nowFunc().UTC().Format(time.RFC3339)
		snap := p.buildSnapshotLocked()
		p.mu.Unlock()

		sendCastPayload(ctx, eventSink, snap)
	}
}

func readWSJSON(ctx context.Context, conn *websocket.Conn, dst any) error {
	_, data, err := conn.Read(ctx)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, dst)
}

func writeWSJSON(ctx context.Context, conn *websocket.Conn, payload any) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return conn.Write(ctx, websocket.MessageText, data)
}

func sendCastPayload(ctx context.Context, eventSink chan<- WidgetPayload, snap CastControlSnapshot) {
	if eventSink == nil {
		return
	}
	payload := WidgetPayload{
		State:     StateHealthy,
		Timestamp: snap.LastUpdated,
		Data:      snap,
	}
	select {
	case eventSink <- payload:
	case <-ctx.Done():
	}
}

func waitBackoff(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer func() {
		if !timer.Stop() {
			select {
			case <-timer.C:
			default:
			}
		}
	}()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

// Shutdown releases idle connections on the provider's dedicated HTTP clients.
func (p *CastControlProvider) Shutdown(_ context.Context) error {
	p.mu.RLock()
	haClient := p.client
	artClient := p.artworkClient
	p.mu.RUnlock()

	if haClient != nil {
		haClient.CloseIdleConnections()
	}
	if artClient != nil {
		artClient.CloseIdleConnections()
	}
	return nil
}

// CallServiceWithResponse validates and forwards an allowlisted media_player service call to Home Assistant.
func (p *CastControlProvider) CallServiceWithResponse(ctx context.Context, domain, service string, serviceData map[string]any) ([]EntityState, error) {
	domain = strings.TrimSpace(domain)
	service = strings.TrimSpace(service)
	if domain != mediaPlayerDomain {
		return nil, fmt.Errorf("%w: unsupported domain %q (must be %s)", ErrActionValidation, domain, mediaPlayerDomain)
	}
	if !slices.Contains(castControlAllowedServices, service) {
		return nil, fmt.Errorf("%w: service %q is not allowed", ErrActionValidation, service)
	}

	entityID, ok := serviceData["entity_id"].(string)
	entityID = strings.TrimSpace(entityID)
	if !ok || entityID == "" {
		return nil, fmt.Errorf("%w: entity_id is required", ErrActionValidation)
	}
	if !p.isEntityAllowed(entityID) {
		return nil, fmt.Errorf("%w: %w: %s", ErrActionValidation, ErrEntityNotAllowed, entityID)
	}

	if service == "volume_set" {
		if err := validateVolumeLevel(serviceData["volume_level"]); err != nil {
			return nil, err
		}
	}

	p.mu.RLock()
	baseURL := p.baseURL
	token := p.token
	client := p.client
	p.mu.RUnlock()

	if baseURL == "" {
		return nil, fmt.Errorf("%w: cast-control base URL not configured", ErrUpstreamUnavailable)
	}

	reqURL := fmt.Sprintf("%s/api/services/%s/%s", baseURL, url.PathEscape(mediaPlayerDomain), url.PathEscape(service))
	bodyBytes, err := json.Marshal(serviceData)
	if err != nil {
		return nil, fmt.Errorf("%w: failed to marshal service data: %w", ErrActionValidation, err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, reqURL, bytes.NewReader(bodyBytes))
	if err != nil {
		return nil, fmt.Errorf("%w: failed to create service request: %w", ErrActionValidation, err)
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: service call failed: %w", ErrUpstreamUnavailable, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		respBody, readErr := io.ReadAll(io.LimitReader(resp.Body, 4096))
		if readErr != nil {
			return nil, formatUpstreamStatusError("service call", resp.StatusCode, "")
		}
		return nil, formatUpstreamStatusError("service call", resp.StatusCode, string(respBody))
	}

	respBytes, err := io.ReadAll(io.LimitReader(resp.Body, maxCastStatesResponseBytes))
	if err != nil || len(respBytes) == 0 {
		return nil, nil
	}
	var updated []EntityState
	if err := json.Unmarshal(respBytes, &updated); err != nil {
		return nil, nil
	}
	return updated, nil
}

func validateVolumeLevel(raw any) error {
	var vol float64
	switch v := raw.(type) {
	case float64:
		vol = v
	case float32:
		vol = float64(v)
	case int:
		vol = float64(v)
	default:
		return fmt.Errorf("%w: volume_level must be a number in [0.0, 1.0]", ErrActionValidation)
	}
	if math.IsNaN(vol) || math.IsInf(vol, 0) || vol < 0.0 || vol > 1.0 {
		return fmt.Errorf("%w: volume_level must be in [0.0, 1.0]", ErrActionValidation)
	}
	return nil
}

// FetchArtwork proxies cached entity artwork bytes for an allowlisted media_player entity
// without accepting client-supplied URLs or leaking HA hostnames/tokens.
func (p *CastControlProvider) FetchArtwork(ctx context.Context, entityID string) (string, []byte, error) {
	entityID = strings.TrimSpace(entityID)
	p.mu.RLock()
	_, allowed := p.allowed[entityID]
	rawPic := p.rawPictures[entityID]
	baseURL := p.baseURL
	token := p.token
	haClient := p.client
	artClient := p.artworkClient
	p.mu.RUnlock()

	if !allowed {
		return "", nil, fmt.Errorf("%w: %s", ErrEntityNotAllowed, entityID)
	}
	if rawPic == "" {
		return "", nil, fmt.Errorf("%w: %s", ErrArtworkNotFound, entityID)
	}

	artCtx, cancel := context.WithTimeout(ctx, defaultCastArtworkTimeout)
	defer cancel()

	var (
		targetURL string
		client    *http.Client
		sendAuth  bool
	)
	switch {
	case isRelativeHAPath(rawPic):
		targetURL = baseURL + rawPic
		client = haClient
		sendAuth = token != ""
	case isValidHTTPSArtworkURL(rawPic):
		targetURL = rawPic
		client = artClient
	default:
		return "", nil, fmt.Errorf("%w: %s", ErrArtworkNotFound, entityID)
	}

	req, err := http.NewRequestWithContext(artCtx, http.MethodGet, targetURL, http.NoBody)
	if err != nil {
		return "", nil, fmt.Errorf("%w: failed to build artwork request", ErrArtworkInvalid)
	}
	if sendAuth {
		req.Header.Set("Authorization", "Bearer "+token)
	}

	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, ErrArtworkBlocked) {
			return "", nil, err
		}
		return "", nil, fmt.Errorf("%w: artwork fetch failed", ErrUpstreamUnavailable)
	}
	defer resp.Body.Close()

	return readValidatedArtworkResponse(resp)
}

func readValidatedArtworkResponse(resp *http.Response) (string, []byte, error) {
	if resp.StatusCode == http.StatusNotFound {
		return "", nil, ErrArtworkNotFound
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", nil, fmt.Errorf("%w: upstream status %d", ErrArtworkInvalid, resp.StatusCode)
	}
	mediaType, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if err != nil || !strings.HasPrefix(mediaType, "image/") {
		return "", nil, fmt.Errorf("%w: unsupported content-type", ErrArtworkInvalid)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxCastArtworkBytes+1))
	if err != nil {
		return "", nil, fmt.Errorf("%w: failed to read artwork body", ErrArtworkInvalid)
	}
	if len(body) > maxCastArtworkBytes {
		return "", nil, fmt.Errorf("%w: artwork exceeds 5 MiB limit", ErrArtworkInvalid)
	}
	return mediaType, body, nil
}

func (p *CastControlProvider) isEntityAllowed(entityID string) bool {
	p.mu.RLock()
	_, ok := p.allowed[entityID]
	p.mu.RUnlock()
	return ok
}

func (p *CastControlProvider) setWSConnected(connected bool) {
	p.mu.Lock()
	p.wsConnected = connected
	p.mu.Unlock()
}

func (p *CastControlProvider) markDisconnectedAndSnapshot() CastControlSnapshot {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.wsConnected = false
	p.lastUpdated = p.nowFunc().UTC().Format(time.RFC3339)
	return p.buildSnapshotLocked()
}

func (p *CastControlProvider) buildSnapshotLocked() CastControlSnapshot {
	lastUpdated := p.lastUpdated
	if lastUpdated == "" {
		lastUpdated = p.nowFunc().UTC().Format(time.RFC3339)
	}
	devices := make([]CastDeviceState, 0, len(p.devices))
	for _, devCfg := range p.devices {
		st, ok := p.states[devCfg.EntityID]
		if !ok {
			label := devCfg.Label
			if label == "" {
				label = defaultDeviceLabel(devCfg.EntityID)
			}
			devices = append(devices, CastDeviceState{
				EntityID: devCfg.EntityID,
				Label:    label,
				State:    "unavailable",
			})
			continue
		}
		rawPic := p.rawPictures[devCfg.EntityID]
		devices = append(devices, buildCastDeviceState(p.widgetID, devCfg, st, rawPic))
	}
	return CastControlSnapshot{
		Title:         p.title,
		DefaultEntity: p.defaultEntity,
		WSConnected:   p.wsConnected,
		LastUpdated:   lastUpdated,
		Devices:       devices,
	}
}

func buildCastDeviceState(widgetID string, cfg CastDeviceConfig, st EntityState, rawPic string) CastDeviceState {
	attrs := st.Attributes
	label := cfg.Label
	if label == "" {
		if friendly := attrString(attrs, "friendly_name"); friendly != "" {
			label = friendly
		} else {
			label = defaultDeviceLabel(cfg.EntityID)
		}
	}
	state := strings.TrimSpace(st.State)
	if state == "" {
		state = "unavailable"
	}
	dev := CastDeviceState{
		EntityID:               cfg.EntityID,
		Label:                  label,
		State:                  state,
		MediaTitle:             attrString(attrs, "media_title"),
		MediaArtist:            attrString(attrs, "media_artist"),
		MediaAlbum:             attrString(attrs, "media_album_name"),
		AppName:                attrString(attrs, "app_name"),
		VolumeLevel:            attrFloatPtr(attrs, "volume_level"),
		IsVolumeMuted:          attrBoolPtr(attrs, "is_volume_muted"),
		MediaDuration:          attrFloatPtr(attrs, "media_duration"),
		MediaPosition:          attrFloatPtr(attrs, "media_position"),
		MediaPositionUpdatedAt: attrString(attrs, "media_position_updated_at"),
		SupportedFeatures:      attrIntPtr(attrs, "supported_features"),
	}
	if rawPic != "" {
		dev.ArtworkURL = formatCastArtworkURL(widgetID, cfg.EntityID, rawPic)
	}
	return dev
}

func formatCastArtworkURL(widgetID, entityID, rawPic string) string {
	sum := sha256.Sum256([]byte(rawPic))
	ver := hex.EncodeToString(sum[:4])
	return fmt.Sprintf("api/widgets/%s/artwork?entity_id=%s&v=%s", url.PathEscape(widgetID), url.QueryEscape(entityID), ver)
}

func extractValidEntityPicture(attrs map[string]any) string {
	raw := attrString(attrs, haEntityPictureAttributeName)
	if isRelativeHAPath(raw) || isValidHTTPSArtworkURL(raw) {
		return raw
	}
	return ""
}

func isRelativeHAPath(raw string) bool {
	return strings.HasPrefix(raw, "/") && !strings.HasPrefix(raw, "//")
}

func isValidHTTPSArtworkURL(raw string) bool {
	if !strings.HasPrefix(raw, "https://") {
		return false
	}
	parsed, err := url.Parse(raw)
	return err == nil && parsed.Scheme == schemeHTTPS && parsed.Host != "" && parsed.User == nil
}

func defaultDeviceLabel(entityID string) string {
	trimmed := strings.TrimPrefix(entityID, mediaPlayerEntityPrefix)
	return strings.ReplaceAll(trimmed, "_", " ")
}

func attrString(attrs map[string]any, key string) string {
	if attrs == nil {
		return ""
	}
	v, ok := attrs[key].(string)
	if !ok {
		return ""
	}
	return strings.TrimSpace(v)
}

func attrFloatPtr(attrs map[string]any, key string) *float64 {
	if attrs == nil {
		return nil
	}
	switch v := attrs[key].(type) {
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return nil
		}
		return &v
	case int:
		f := float64(v)
		return &f
	default:
		return nil
	}
}

func attrBoolPtr(attrs map[string]any, key string) *bool {
	if attrs == nil {
		return nil
	}
	v, ok := attrs[key].(bool)
	if !ok {
		return nil
	}
	return &v
}

func attrIntPtr(attrs map[string]any, key string) *int {
	if attrs == nil {
		return nil
	}
	switch v := attrs[key].(type) {
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return nil
		}
		i := int(v)
		return &i
	case int:
		return &v
	default:
		return nil
	}
}
