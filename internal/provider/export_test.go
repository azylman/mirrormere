package provider

import (
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"time"

	"github.com/azylman/mirrormere/internal/tasks/adapters"
)

// NewTasksProviderWithAdapter constructs a TasksProvider with an injected Adapter for testing.
func NewTasksProviderWithAdapter(adapter adapters.Adapter) *TasksProvider {
	return &TasksProvider{
		adapter: adapter,
	}
}

// WithPhotosTransport swaps the photos HTTP client's transport so tests can
// answer off-loopback redirect hops without leaving the host.
func WithPhotosTransport(rt http.RoundTripper) PhotosOption {
	return func(p *PhotosProvider) { p.client.Transport = rt }
}

// selectAlbumWindow takes the provider lock and selects the next album window.
func (p *PhotosProvider) selectAlbumWindow(scraped []PhotoItem) []PhotoItem {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.selectAlbumWindowLocked(scraped)
}

// Cache returns the coordinator's in-memory SWR cache.
func (c *ProviderCoordinator) Cache() *SWRCache {
	return c.cache
}

// Get returns the cached payload for the given widgetID, if present (test helper).
func (c *SWRCache) Get(widgetID string) (WidgetPayload, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()

	e, ok := c.entries[widgetID]
	if !ok {
		return WidgetPayload{}, false
	}
	return e.toPayload(), true
}

// NewPhotosHTMLServer serves body as text/html at the server root.
var NewPhotosHTMLServer = newPhotosHTMLServer

// WithCastControlHTTPClient injects the HTTP client used for Home Assistant REST and WebSocket calls in tests.
func WithCastControlHTTPClient(client *http.Client) CastControlOption {
	return func(p *CastControlProvider) {
		if client != nil {
			p.client = client
		}
	}
}

// WithCastControlArtworkTransport swaps the external artwork HTTP client's transport in tests.
func WithCastControlArtworkTransport(rt http.RoundTripper) CastControlOption {
	return func(p *CastControlProvider) {
		if rt != nil {
			p.artworkClient.Transport = rt
		}
	}
}

// WithCastControlBackoff configures minimum and maximum WebSocket reconnect backoff durations in tests.
func WithCastControlBackoff(minDelay, maxDelay time.Duration) CastControlOption {
	return func(p *CastControlProvider) {
		if minDelay > 0 {
			p.minBackoff = minDelay
		}
		if maxDelay > 0 {
			p.maxBackoff = maxDelay
		}
	}
}

// WithCastControlLogger injects a structured logger in tests.
func WithCastControlLogger(logger *slog.Logger) CastControlOption {
	return func(p *CastControlProvider) {
		if logger != nil {
			p.logger = logger
		}
	}
}

// WithCastControlNowFunc injects a deterministic clock in tests.
func WithCastControlNowFunc(fn func() time.Time) CastControlOption {
	return func(p *CastControlProvider) {
		if fn != nil {
			p.nowFunc = fn
		}
	}
}

// CheckExternalArtworkRedirectForTest exposes checkExternalArtworkRedirect for unit testing.
func CheckExternalArtworkRedirectForTest(req *http.Request, via []*http.Request) error {
	return checkExternalArtworkRedirect(req, via, net.DefaultResolver)
}

// DialPublicOnlyForTest exposes dialPublicOnly for SSRF unit testing.
func DialPublicOnlyForTest(req *http.Request, addr string) (net.Conn, error) {
	return dialPublicOnly(req.Context(), &net.Dialer{Timeout: defaultCastArtworkTimeout}, net.DefaultResolver, "tcp", addr)
}

// IsPublicAddrForTest exposes isPublicAddr for SSRF unit testing.
func IsPublicAddrForTest(addr netip.Addr) bool {
	return isPublicAddr(addr)
}

// SetWorkerForTest registers a worker entry directly in the coordinator for focused unit tests.
func (c *ProviderCoordinator) SetWorkerForTest(mapKey, widgetID string, p Provider) {
	done := make(chan struct{})
	close(done)
	c.mu.Lock()
	defer c.mu.Unlock()
	c.workers[mapKey] = &worker{
		widgetID:  widgetID,
		provider:  p,
		refreshCh: make(chan struct{}, 1),
		cancel:    func() {},
		done:      done,
	}
}
