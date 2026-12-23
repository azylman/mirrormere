package config

// DisplayVideoConfig configures which video stream priorities a display node accepts.
// Omitted fields default to true (allow) for backwards compatibility.
type DisplayVideoConfig struct {
	TemporaryStreams  *bool `yaml:"temporary_streams,omitempty"  json:"temporary_streams,omitempty"`
	PersistentStreams *bool `yaml:"persistent_streams,omitempty" json:"persistent_streams,omitempty"`
}

// AllowsTemporaryStreams reports whether temporary alert streams are permitted (default true).
func (dv *DisplayVideoConfig) AllowsTemporaryStreams() bool {
	if dv == nil {
		return true
	}
	return derefOr(dv.TemporaryStreams, true)
}

// AllowsPersistentStreams reports whether persistent streams are permitted (default true).
func (dv *DisplayVideoConfig) AllowsPersistentStreams() bool {
	if dv == nil {
		return true
	}
	return derefOr(dv.PersistentStreams, true)
}

// ResolveVideoForNode returns the effective display video stream policy for nodeID,
// merging display.video with display.nodes[nodeID].video field-by-field.
// A non-nil node field overrides the base field; a nil node field inherits the base field.
func (dc DisplayConfig) ResolveVideoForNode(nodeID string) *DisplayVideoConfig {
	var nodeVideo *DisplayVideoConfig
	if nodeID != "" {
		if node, ok := dc.Nodes[nodeID]; ok {
			nodeVideo = node.Video
		}
	}
	if nodeVideo == nil {
		return dc.Video
	}
	if dc.Video == nil {
		return nodeVideo
	}
	merged := *dc.Video
	if nodeVideo.TemporaryStreams != nil {
		merged.TemporaryStreams = nodeVideo.TemporaryStreams
	}
	if nodeVideo.PersistentStreams != nil {
		merged.PersistentStreams = nodeVideo.PersistentStreams
	}
	return &merged
}

var displayVideoAllowedKeys = map[string]bool{"temporary_streams": true, "persistent_streams": true}
