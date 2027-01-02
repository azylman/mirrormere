package eventstest

import (
	"sync"

	"github.com/azylman/mirrormere/internal/events"
)

func clonePtr[T any](v *T) *T {
	if v == nil {
		return nil
	}
	cp := *v
	return &cp
}

// StateSink records the latest audio, voice, and video state snapshots pushed
// by coordinators in tests. It is safe for concurrent use.
type StateSink struct {
	mu    sync.Mutex
	audio *events.AudioStateData
	voice *events.VoiceStateData
	video *events.VideoStateData
}

// SetAudioState stores a copy of st as the latest audio state.
func (s *StateSink) SetAudioState(st *events.AudioStateData) {
	s.mu.Lock()
	s.audio = clonePtr(st)
	s.mu.Unlock()
}

// AudioState returns a copy of the latest audio state, or nil if none was set.
func (s *StateSink) AudioState() *events.AudioStateData {
	s.mu.Lock()
	defer s.mu.Unlock()
	return clonePtr(s.audio)
}

// SetVoiceState stores a copy of st as the latest voice state.
func (s *StateSink) SetVoiceState(st *events.VoiceStateData) {
	s.mu.Lock()
	s.voice = clonePtr(st)
	s.mu.Unlock()
}

// VoiceState returns a copy of the latest voice state, or nil if none was set.
func (s *StateSink) VoiceState() *events.VoiceStateData {
	s.mu.Lock()
	defer s.mu.Unlock()
	return clonePtr(s.voice)
}

// SetVideoState stores a copy of st as the latest video state.
func (s *StateSink) SetVideoState(st *events.VideoStateData) {
	s.mu.Lock()
	s.video = clonePtr(st)
	s.mu.Unlock()
}

// VideoState returns a copy of the latest video state, or nil if none was set.
func (s *StateSink) VideoState() *events.VideoStateData {
	s.mu.Lock()
	defer s.mu.Unlock()
	return clonePtr(s.video)
}
