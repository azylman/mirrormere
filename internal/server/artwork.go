package server

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"

	"github.com/azylman/mirrormere/internal/api"
	"github.com/azylman/mirrormere/internal/provider"
)

// WidgetArtworkFetcher retrieves proxied artwork bytes for an allowlisted widget entity.
type WidgetArtworkFetcher interface {
	FetchWidgetArtwork(ctx context.Context, widgetID, entityID string) (contentType string, body []byte, err error)
}

// DefaultWidgetArtworkHandler serves GET /api/widgets/{widget_id}/artwork.
type DefaultWidgetArtworkHandler struct {
	fetcher WidgetArtworkFetcher
}

var _ WidgetArtworkHandler = (*DefaultWidgetArtworkHandler)(nil)

// NewDefaultWidgetArtworkHandler constructs a DefaultWidgetArtworkHandler backed by fetcher.
func NewDefaultWidgetArtworkHandler(fetcher WidgetArtworkFetcher) *DefaultWidgetArtworkHandler {
	return &DefaultWidgetArtworkHandler{fetcher: fetcher}
}

// handleWidgetArtwork handles GET /api/widgets/{widget_id}/artwork on Server.
func (s *Server) handleWidgetArtwork(w http.ResponseWriter, r *http.Request) {
	s.mu.RLock()
	h := s.widgetArtworkHandler
	s.mu.RUnlock()
	if h == nil {
		http.NotFound(w, r)
		return
	}
	h.GetWidgetArtwork(w, r, r.PathValue("widget_id"))
}

// GetWidgetArtwork validates widget_id and entity_id, fetches cached artwork via fetcher,
// and streams image bytes with nosniff and private cache headers.
func (h *DefaultWidgetArtworkHandler) GetWidgetArtwork(w http.ResponseWriter, r *http.Request, widgetID string) {
	if !api.AllowMethods(w, r, http.MethodGet, http.MethodHead) {
		return
	}
	widgetID = strings.TrimSpace(widgetID)
	if widgetID == "" || strings.Contains(widgetID, "..") || strings.Contains(widgetID, "/") {
		api.WriteError(w, http.StatusBadRequest, "invalid widget_id")
		return
	}
	entityID := strings.TrimSpace(r.URL.Query().Get("entity_id"))
	if entityID == "" {
		api.WriteError(w, http.StatusBadRequest, "entity_id is required")
		return
	}
	if h.fetcher == nil {
		api.WriteError(w, http.StatusInternalServerError, "widget artwork fetcher not configured")
		return
	}

	contentType, body, err := h.fetcher.FetchWidgetArtwork(r.Context(), widgetID, entityID)
	if err != nil {
		code, msg := mapArtworkError(err)
		api.WriteError(w, code, msg)
		return
	}

	w.Header().Set("Content-Type", contentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=60")
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		if _, err = w.Write(body); err != nil { //nolint:gosec // G705: validated image/* bytes served with X-Content-Type-Options: nosniff
			slog.Error("failed to write widget artwork response", "widget_id", widgetID, "error", err)
		}
	}
}

func mapArtworkError(err error) (int, string) {
	switch {
	case errors.Is(err, provider.ErrEntityNotAllowed):
		return http.StatusForbidden, "entity_id is not allowed"
	case errors.Is(err, provider.ErrWidgetNotFound), errors.Is(err, provider.ErrArtworkNotFound):
		return http.StatusNotFound, "artwork not found"
	case errors.Is(err, provider.ErrActionValidation):
		return http.StatusBadRequest, "invalid artwork request"
	case errors.Is(err, provider.ErrArtworkBlocked):
		return http.StatusForbidden, "artwork source blocked"
	case errors.Is(err, provider.ErrArtworkInvalid), errors.Is(err, provider.ErrUpstreamUnavailable), errors.Is(err, provider.ErrUpstreamStatus):
		return http.StatusBadGateway, "artwork unavailable"
	default:
		return http.StatusBadGateway, "artwork unavailable"
	}
}
