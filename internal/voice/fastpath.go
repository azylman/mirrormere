package voice

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// Fast-path outcomes, used for logs and the "fast_path" stage-duration status.
const (
	fastPathHit   = "hit"
	fastPathMiss  = "miss"
	fastPathError = "error"
)

var (
	wakeWordPrefixRe = regexp.MustCompile(`(?i)^\s*(?:hey[\s,]+)?(?:aerial|ariel)(?:[\s,.:;!?—–-]+|$)`)

	localTimeQueries = map[string]struct{}{
		"what time is it":             {},
		"what time is it now":         {},
		"what's the time":             {},
		"what is the time":            {},
		"what's the current time":     {},
		"what is the current time":    {},
		"tell me the time":            {},
		"current time":                {},
		"do you know what time it is": {},
	}

	localDateQueries = map[string]struct{}{
		"what day is it":         {},
		"what day is it today":   {},
		"what's the day":         {},
		"what is the day":        {},
		"what's today":           {},
		"what is today":          {},
		"what's today's date":    {},
		"what is today's date":   {},
		"what's the date":        {},
		"what is the date":       {},
		"what's the date today":  {},
		"what is the date today": {},
		"what date is it":        {},
		"what date is it today":  {},
		"today's date":           {},
	}
)

// stripWakeWordPrefix removes a leading wake-word address prefix (such as
// "Hey Aerial," or "Ariel.") and surrounding whitespace from a transcript.
func stripWakeWordPrefix(text string) string {
	return strings.TrimSpace(wakeWordPrefixRe.ReplaceAllString(text, ""))
}

func normalizeFastPathQuery(text string) string {
	s := strings.ToLower(strings.TrimSpace(text))
	s = strings.ReplaceAll(s, "\u2019", "'")
	s = strings.TrimRight(s, ".?!,;: ")
	return strings.Join(strings.Fields(s), " ")
}

func tryLocalFastPath(text string, now time.Time) (string, bool) {
	q := normalizeFastPathQuery(text)
	if _, ok := localTimeQueries[q]; ok {
		return "It's " + now.Format("3:04 PM") + ".", true
	}
	if _, ok := localDateQueries[q]; ok {
		return "Today is " + now.Format("Monday, January 2, 2006") + ".", true
	}
	return "", false
}

// FastPathResult is what one fast-path attempt produced.
type FastPathResult struct {
	// Handled is true when the endpoint matched and executed the command, so
	// the turn must not also go to the brain.
	Handled bool
	// Outcome is "hit", "miss" or "error".
	Outcome string
	// Reason qualifies miss and error outcomes (and a hit whose stream broke
	// after speech started).
	Reason string
	// Reply is the spoken text for a hit.
	Reply string
}

// FastPathClient asks a deterministic intent endpoint whether it can answer a
// transcript without the brain. Sentence text is delivered to onAudio exactly
// as a streaming brain delivers it.
type FastPathClient interface {
	Try(ctx context.Context, req AskRequest, onAudio func(chunk BrainAudioChunk)) FastPathResult
}

// DefaultFastPathClient implements POST /intent (LAMMAS) over HTTP + SSE.
type DefaultFastPathClient struct {
	url        string
	timeout    time.Duration
	httpClient *http.Client
}

// NewDefaultFastPathClient builds a client; timeout bounds the wait for the
// response headers.
func NewDefaultFastPathClient(url string, timeout time.Duration) *DefaultFastPathClient {
	// The header wait is bounded by the transport, not by cancelling the
	// request context, so a timer can never sever a stream whose headers
	// arrived just in time.
	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           (&net.Dialer{Timeout: timeout}).DialContext,
		ResponseHeaderTimeout: timeout,
		MaxIdleConns:          4,
		IdleConnTimeout:       90 * time.Second,
	}
	return &DefaultFastPathClient{url: strings.TrimSpace(url), timeout: timeout, httpClient: &http.Client{Transport: transport}}
}

// Try posts the transcript. Any outcome other than a 200 event stream is
// reported as a miss or error so the caller falls through to the brain.
func (c *DefaultFastPathClient) Try(ctx context.Context, ask AskRequest, onAudio func(chunk BrainAudioChunk)) FastPathResult {
	text := stripWakeWordPrefix(ask.Prompt)
	if text == "" {
		return FastPathResult{Outcome: fastPathMiss, Reason: "empty_prompt"}
	}

	body, err := json.Marshal(map[string]string{
		"text":       text,
		speakerField: ask.Speaker,
		"node":       ask.NodeID,
		"turn_id":    ask.SessionID,
		"tts":        "none",
	})
	if err != nil {
		return FastPathResult{Outcome: fastPathError, Reason: "marshal: " + err.Error()}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.url, bytes.NewReader(body))
	if err != nil {
		return FastPathResult{Outcome: fastPathError, Reason: "request: " + err.Error()}
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")

	resp, err := c.httpClient.Do(req)
	if err != nil {
		var netErr net.Error
		if errors.As(err, &netErr) && netErr.Timeout() {
			return FastPathResult{Outcome: fastPathError, Reason: "timeout"}
		}
		return FastPathResult{Outcome: fastPathError, Reason: "connect: " + err.Error()}
	}
	defer resp.Body.Close()
	// Headers arrived in time; the stream itself is bounded by the turn context.

	switch {
	case resp.StatusCode == http.StatusNoContent:
		return FastPathResult{Outcome: fastPathMiss, Reason: "no_match"}
	case resp.StatusCode != http.StatusOK:
		if _, err := io.Copy(io.Discard, io.LimitReader(resp.Body, 1024)); err != nil {
			slog.Debug("voice fast path: draining error body failed", "err", err)
		}
		return FastPathResult{Outcome: fastPathError, Reason: fmt.Sprintf("status_%d", resp.StatusCode)}
	case !strings.Contains(resp.Header.Get("Content-Type"), "text/event-stream"):
		return FastPathResult{Outcome: fastPathError, Reason: "not_event_stream"}
	}

	var sentences []string
	spoken := func(chunk BrainAudioChunk) {
		sentences = append(sentences, chunk.Text)
		if onAudio != nil {
			onAudio(chunk)
		}
	}
	reply, streamErr := consumeStreamingSSE(resp.Body, nil, spoken)
	reply = strings.TrimSpace(reply)
	if reply == "" {
		reply = strings.TrimSpace(strings.Join(sentences, " "))
	}
	if len(sentences) == 0 && reply == "" {
		// Nothing was said, so there is nothing to commit to: let the brain answer.
		reason := "empty_stream"
		if streamErr != nil {
			reason = "stream: " + streamErr.Error()
		}
		return FastPathResult{Outcome: fastPathError, Reason: reason}
	}
	res := FastPathResult{Handled: true, Outcome: fastPathHit, Reply: reply}
	if streamErr != nil {
		// The command already executed and speech started: end the turn
		// here instead of asking the brain to repeat it.
		res.Reason = "stream_broke_after_speech: " + streamErr.Error()
	}
	return res
}

// fastPathBrain wraps the real brain for one turn: the fast path is tried
// first, and the real brain is asked only when it did not handle the turn.
// It implements AudioStreamingBrainClient so a hit plays through the hub's
// existing sentence-streaming path.
type fastPathBrain struct {
	inner   BrainClient
	fp      FastPathClient
	metrics *Metrics
	nodeID  string
	now     func() time.Time

	// handled and elapsed are set by AskStreaming so the hub can keep the
	// fast path out of its "brain" stage metric (one wrapper per turn).
	handled bool
	elapsed time.Duration
}

// brainStageSeconds returns the brain's own share of a turn's ask duration and
// whether a "brain" stage should be recorded at all: a fast-path hit never
// reached the brain, and a miss spent part of the duration on the fast path.
func brainStageSeconds(b BrainClient, total time.Duration) (float64, bool) {
	fp, ok := b.(*fastPathBrain)
	if !ok {
		return total.Seconds(), true
	}
	if fp.handled {
		return 0, false
	}
	d := max(total-fp.elapsed, 0)
	return d.Seconds(), true
}

func (b *fastPathBrain) currentTime() time.Time {
	if b.now != nil {
		return b.now()
	}
	return time.Now()
}

func (b *fastPathBrain) recordResult(req AskRequest, res FastPathResult, elapsed time.Duration) {
	b.metrics.RecordStageDuration(b.nodeID, "fast_path", res.Outcome, elapsed.Seconds())
	attrs := []any{"outcome", res.Outcome, "latency_ms", elapsed.Milliseconds(), "node", b.nodeID, "turn_id", req.SessionID}
	if res.Reason != "" {
		attrs = append(attrs, "reason", res.Reason)
	}
	slog.Info("voice fast path", attrs...)
	b.handled = res.Handled
	b.elapsed = elapsed
}

func (b *fastPathBrain) AskStreaming(ctx context.Context, req AskRequest, onStatus func(status string), onAudio func(chunk BrainAudioChunk)) (string, error) {
	start := time.Now()
	cleaned := stripWakeWordPrefix(req.Prompt)

	var res FastPathResult
	if cleaned == "" {
		res = FastPathResult{Outcome: fastPathMiss, Reason: "empty_prompt"}
	} else if reply, ok := tryLocalFastPath(cleaned, b.currentTime()); ok {
		if onAudio != nil {
			onAudio(BrainAudioChunk{Text: reply})
		}
		res = FastPathResult{Handled: true, Outcome: fastPathHit, Reason: "local", Reply: reply}
	} else {
		fpReq := req
		fpReq.Prompt = cleaned
		res = b.fp.Try(ctx, fpReq, onAudio)
	}
	b.recordResult(req, res, time.Since(start))
	if res.Handled {
		return res.Reply, nil
	}

	if b.inner == nil {
		return "", ErrBrainFailed
	}
	return b.inner.AskStreaming(ctx, req, onStatus, onAudio)
}
