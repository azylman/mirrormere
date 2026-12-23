package server

import (
	"net/http"
	"time"

	"github.com/azylman/mirrormere/internal/api"
	"github.com/azylman/mirrormere/internal/config"
	"github.com/azylman/mirrormere/internal/domain"
)

// Routes returns the configured http.Handler for in-memory testing.
func (s *Server) Routes() http.Handler { return s.mux }

// Ready returns a channel closed as soon as the server listener is bound.
func (s *Server) Ready() <-chan struct{} { return s.ready }

// Addr returns the network address the server is actively listening on.
func (s *Server) Addr() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.addr
}

// ResolveSupportedDimensionsForTest exports resolveSupportedDimensions for testing.
func (h *DefaultLayoutEditorHandler) ResolveSupportedDimensionsForTest(wType string, dim domain.Dimension, pkgs map[string]*domain.Package) [][]int {
	return h.resolveSupportedDimensions(wType, dim, pkgs)
}

// BuildResponseForTest exports buildResponse for testing.
func (h *DefaultLayoutEditorHandler) BuildResponseForTest(snap *config.Snapshot, nodeID string) api.LayoutEditorResponse {
	return h.buildResponse(snap, nodeID)
}

// SetEmberOTAClientsForTest overrides the HTTP clients used to fetch the manifest and stream the APK.
func (h *DefaultEmberOTAHandler) SetEmberOTAClientsForTest(manifestClient, apkClient *http.Client) {
	if manifestClient != nil {
		h.manifestClient = manifestClient
	}
	if apkClient != nil {
		h.apkClient = apkClient
	}
}

// SetEmberOTAClockForTest overrides the clock used for manifest cache TTL checks and write deadlines.
func (h *DefaultEmberOTAHandler) SetEmberOTAClockForTest(now func() time.Time) {
	if now != nil {
		h.now = now
	}
}

// SetEmberOTAMaxAPKBytesForTest overrides the maximum APK stream size in bytes.
func (h *DefaultEmberOTAHandler) SetEmberOTAMaxAPKBytesForTest(maxBytes int64) {
	if maxBytes > 0 {
		h.maxAPKBytes = maxBytes
	}
}
