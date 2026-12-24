package config

import (
	"fmt"
	"maps"
	"slices"
	"strings"
)

// DisplayVideoConfig configures which video stream priorities a display node accepts
// and optional per-node stream volume scaling multipliers in [0.0, 1.0].
// Omitted priority fields default to true (allow) for backwards compatibility;
// omitted volume scaling fields default to 1.0 (unscaled).
type DisplayVideoConfig struct {
	TemporaryStreams     *bool              `yaml:"temporary_streams,omitempty"      json:"temporary_streams,omitempty"`
	PersistentStreams    *bool              `yaml:"persistent_streams,omitempty"     json:"persistent_streams,omitempty"`
	TemporaryVolumeScale *float64           `yaml:"temporary_volume_scale,omitempty" json:"temporary_volume_scale,omitempty"`
	StreamVolumeScales   map[string]float64 `yaml:"stream_volume_scales,omitempty"   json:"stream_volume_scales,omitempty"`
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

// HasVolumeScaling reports whether temporary_volume_scale or any stream_volume_scales override is configured.
func (dv *DisplayVideoConfig) HasVolumeScaling() bool {
	return dv != nil && (dv.TemporaryVolumeScale != nil || len(dv.StreamVolumeScales) > 0)
}

// ResolveVolumeScale returns the effective volume scale for the given stream ID and priority.
// Precedence: stream_volume_scales[streamID] > temporary_volume_scale (for "temporary" priority) > 1.0.
func (dv *DisplayVideoConfig) ResolveVolumeScale(streamID, priority string) float64 {
	if dv == nil {
		return 1.0
	}
	if s, ok := dv.StreamVolumeScales[streamID]; ok {
		return s
	}
	if priority == "temporary" && dv.TemporaryVolumeScale != nil {
		return *dv.TemporaryVolumeScale
	}
	return 1.0
}

// ResolveVideoForNode returns the effective display video stream policy for nodeID,
// merging display.video with display.nodes[nodeID].video field-by-field.
// A non-nil node field overrides the base field; a nil node field inherits the base field.
// StreamVolumeScales clones the base map and overlays node entries when either is non-empty.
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
	if nodeVideo.TemporaryVolumeScale != nil {
		merged.TemporaryVolumeScale = nodeVideo.TemporaryVolumeScale
	}
	if len(dc.Video.StreamVolumeScales) > 0 || len(nodeVideo.StreamVolumeScales) > 0 {
		merged.StreamVolumeScales = maps.Clone(dc.Video.StreamVolumeScales)
		if merged.StreamVolumeScales == nil {
			merged.StreamVolumeScales = make(map[string]float64, len(nodeVideo.StreamVolumeScales))
		}
		maps.Copy(merged.StreamVolumeScales, nodeVideo.StreamVolumeScales)
	}
	return &merged
}

var displayVideoAllowedKeys = map[string]bool{
	"temporary_streams":      true,
	"persistent_streams":     true,
	"temporary_volume_scale": true,
	"stream_volume_scales":   true,
}

func validateDisplayVideoConfig(v *DisplayVideoConfig, labelPrefix string) error {
	if v == nil {
		return nil
	}
	if err := checkUnitFloat(v.TemporaryVolumeScale, 0.0, labelPrefix+"video temporary_volume_scale"); err != nil {
		return err
	}
	for _, streamID := range slices.Sorted(maps.Keys(v.StreamVolumeScales)) {
		if strings.TrimSpace(streamID) == "" {
			return fmt.Errorf("%svideo stream_volume_scales keys must be non-empty", labelPrefix)
		}
		scale := v.StreamVolumeScales[streamID]
		if err := checkUnitFloat(&scale, 0.0, fmt.Sprintf("%svideo stream_volume_scales[%q]", labelPrefix, streamID)); err != nil {
			return err
		}
	}
	return nil
}
