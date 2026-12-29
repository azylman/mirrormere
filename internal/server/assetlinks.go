package server

import (
	"net/http"

	"github.com/azylman/mirrormere/internal/api"
	"github.com/azylman/mirrormere/internal/config"
)

const assetLinksRelationHandleAllURLs = "delegate_permission/common.handle_all_urls"

// AssetLinksHandler handles the Digital Asset Links endpoint (/.well-known/assetlinks.json).
type AssetLinksHandler interface {
	GetAssetLinks(w http.ResponseWriter, r *http.Request)
}

// AssetLinkTarget describes the Android app target in a Digital Asset Links statement.
type AssetLinkTarget struct {
	Namespace              string   `json:"namespace"`
	PackageName            string   `json:"package_name"`
	SHA256CertFingerprints []string `json:"sha256_cert_fingerprints"`
}

// AssetLinkStatement represents a single Digital Asset Links statement object.
type AssetLinkStatement struct {
	Relation []string        `json:"relation"`
	Target   AssetLinkTarget `json:"target"`
}

// DefaultAssetLinksHandler serves GET/HEAD /.well-known/assetlinks.json based on EmberTWAConfig.
type DefaultAssetLinksHandler struct {
	cfgProvider func() *config.EmberTWAConfig
}

var _ AssetLinksHandler = (*DefaultAssetLinksHandler)(nil)

// NewDefaultAssetLinksHandler constructs a DefaultAssetLinksHandler reading config dynamically via cfgProvider.
func NewDefaultAssetLinksHandler(cfgProvider func() *config.EmberTWAConfig) *DefaultAssetLinksHandler {
	return &DefaultAssetLinksHandler{cfgProvider: cfgProvider}
}

// GetAssetLinks serves the Digital Asset Links JSON array when display.ember_twa is configured.
func (h *DefaultAssetLinksHandler) GetAssetLinks(w http.ResponseWriter, r *http.Request) {
	if !api.AllowMethods(w, r, http.MethodGet, http.MethodHead) {
		return
	}
	if h.cfgProvider == nil {
		api.WriteError(w, http.StatusNotFound, "assetlinks not enabled")
		return
	}
	cfg := h.cfgProvider()
	if cfg == nil || !cfg.IsEnabled() {
		api.WriteError(w, http.StatusNotFound, "assetlinks not enabled")
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=300")
	if r.Method == http.MethodHead {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		return
	}
	api.WriteJSON(w, http.StatusOK, []AssetLinkStatement{
		{
			Relation: []string{assetLinksRelationHandleAllURLs},
			Target: AssetLinkTarget{
				Namespace:              "android_app",
				PackageName:            cfg.GetPackageName(),
				SHA256CertFingerprints: cfg.GetNormalizedFingerprints(),
			},
		},
	})
}
