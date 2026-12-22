/**
 * Mirrormere display performance instrumentation for the React display.
 *
 * Loaded only when the page is requested with ?perf=1 (see display_react.html). Records long
 * tasks, Event Timing interactions, frame timing during screen transitions, and gesture and
 * screen latency. Samples are flushed to POST api/perf every 10 s and kept in memory for
 * window.__mmPerf.snapshot() (p50 / p95 / max per metric). Every sample is tagged ui 'react'.
 */
(function () {
  'use strict';

  const METRICS = [
    'gesture_first_frame',
    'swipe_settle',
    'frame',
    'long_task',
    'interaction',
    'screen_ready',
  ];
  const UI_LABEL = 'react';
  const GRID_CANVAS_ID = 'grid-canvas';
  const MAX_BATCH = 200; // POST /api/perf accepts at most 200 samples per request
  const MAX_BUFFER = 2000; // unsent samples kept before the oldest are dropped
  const MAX_RETAINED = 1000; // per-metric samples kept for snapshot()
  const FLUSH_INTERVAL_MS = 10000;
  const SWIPE_TOUCH_WINDOW_MS = 1000; // data-animating this soon after a gesture end belongs to that gesture
  const SWIPE_SETTLE_MAX_MS = 10000; // drop a pending swipe that never settled (e.g. paused carousel)

  /** Nearest-rank percentile of an unsorted numeric array; null when empty. */
  function percentile(values, q) {
    if (!values.length) return null;
    const sorted = values.slice().sort((a, b) => a - b);
    const rank = Math.ceil((q / 100) * sorted.length);
    return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
  }

  function round1(v) {
    return v === null ? null : Math.round(v * 10) / 10;
  }

  /** { count, p50, p95, max } for an unsorted numeric array. */
  function summarize(values) {
    if (!values.length) return { count: 0, p50: null, p95: null, max: null };
    let max = values[0];
    for (const v of values) {
      if (v > max) max = v;
    }
    return {
      count: values.length,
      p50: round1(percentile(values, 50)),
      p95: round1(percentile(values, 95)),
      max: round1(max),
    };
  }

  /**
   * Sample buffer with retained per-metric history. `send(body)` posts one JSON
   * body and returns whether it was accepted for delivery.
   */
  function createRecorder(send) {
    const retained = {};
    for (const m of METRICS) retained[m] = [];
    let pending = [];

    return {
      record(metric, valueMs) {
        if (METRICS.indexOf(metric) < 0 || typeof valueMs !== 'number' || !isFinite(valueMs) || valueMs < 0) {
          return false;
        }
        const history = retained[metric];
        history.push(valueMs);
        if (history.length > MAX_RETAINED) history.splice(0, history.length - MAX_RETAINED);
        pending.push({ metric, value_ms: valueMs, ui: UI_LABEL });
        if (pending.length > MAX_BUFFER) pending = pending.slice(pending.length - MAX_BUFFER);
        return true;
      },
      snapshot() {
        const out = {};
        for (const m of METRICS) out[m] = summarize(retained[m]);
        return out;
      },
      pendingCount() {
        return pending.length;
      },
      /** Sends pending samples in batches of at most MAX_BATCH. Returns the number of requests sent. */
      flush() {
        let sent = 0;
        while (pending.length) {
          const batch = pending.splice(0, MAX_BATCH);
          send(JSON.stringify({ samples: batch }));
          sent++;
        }
        return sent;
      },
    };
  }

  const api = {
    METRICS,
    MAX_BATCH,
    percentile,
    summarize,
    createRecorder,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }

  function sendBeacon(body) {
    if (navigator.sendBeacon && navigator.sendBeacon('api/perf', body)) return;
    fetch('api/perf', { method: 'POST', keepalive: true, body }).catch(() => {});
  }

  function observeEntries(type, extra, onEntry) {
    if (typeof PerformanceObserver !== 'function') return;
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) onEntry(entry);
      });
      observer.observe(Object.assign({ type, buffered: true }, extra));
    } catch (_) {
      // Entry type unsupported by this browser; that metric stays empty.
    }
  }

  function install(recorder) {
    const body = document.body;
    // #grid-canvas moves between panes in the React carousel, so it is looked up at each use.
    const canvasNow = () => document.getElementById(GRID_CANVAS_ID);
    const isAnimating = () => body.dataset.animating === '1';

    window.__mmPerf = { snapshot: () => recorder.snapshot() };

    observeEntries('longtask', {}, (e) => recorder.record('long_task', e.duration));
    observeEntries('event', { durationThreshold: 16 }, (e) => recorder.record('interaction', e.duration));

    // gesture_first_frame: touchstart to the first frame painted after it.
    window.addEventListener('touchstart', () => {
      const t0 = performance.now();
      requestAnimationFrame(() => recorder.record('gesture_first_frame', performance.now() - t0));
    }, { passive: true, capture: true });

    // frame: rAF deltas, sampled only while the page flags a transition (body data-animating).
    let frameRunning = false;
    let lastFrame = null;
    const frameTick = (ts) => {
      if (!isAnimating()) {
        frameRunning = false;
        lastFrame = null;
        return;
      }
      if (lastFrame !== null) recorder.record('frame', ts - lastFrame);
      lastFrame = ts;
      requestAnimationFrame(frameTick);
    };

    // swipe_settle: a touchend or pointerup followed by data-animating becoming '1' starts it
    // (the carousel's navigation fetch comes after the settle, so it cannot). The end is the
    // first frame after data-animating returns to '0' with the current #grid-canvas hydrated.
    let gestureEndAt = null; // matched against data-animating becoming '1'
    let swipeStart = null;

    const checkSettle = () => {
      if (swipeStart === null || isAnimating()) return;
      const canvas = canvasNow();
      if (canvas && canvas.dataset.screenHydrated === 'true') {
        const t0 = swipeStart;
        swipeStart = null;
        if (performance.now() - t0 < SWIPE_SETTLE_MAX_MS) recorder.record('swipe_settle', performance.now() - t0);
        return;
      }
      if (performance.now() - swipeStart >= SWIPE_SETTLE_MAX_MS) {
        swipeStart = null;
        return;
      }
      requestAnimationFrame(checkSettle);
    };

    new MutationObserver(() => {
      const animating = isAnimating();
      if (animating && !frameRunning) {
        frameRunning = true;
        lastFrame = null;
        requestAnimationFrame(frameTick);
      }
      if (animating) {
        if (gestureEndAt !== null) {
          const t0 = gestureEndAt;
          gestureEndAt = null;
          if (performance.now() - t0 < SWIPE_TOUCH_WINDOW_MS) swipeStart = t0;
        }
      } else if (swipeStart !== null) {
        requestAnimationFrame(checkSettle);
      }
    }).observe(body, { attributes: true, attributeFilter: ['data-animating'] });

    for (const type of ['touchend', 'pointerup']) {
      window.addEventListener(type, () => {
        gestureEndAt = performance.now();
      }, { passive: true, capture: true });
    }

    // screen_ready: navigation start to the first data-screen-hydrated stamp on #grid-canvas.
    // A page that was already hydrated when this script ran has no usable stamp time, so it
    // is not recorded.
    const hydratedNow = () => {
      const canvas = canvasNow();
      return canvas !== null && canvas.dataset.screenHydrated === 'true';
    };
    let screenReadyDone = hydratedNow();
    if (!screenReadyDone) {
      const screenReadyObserver = new MutationObserver(() => {
        if (!screenReadyDone && hydratedNow()) {
          screenReadyDone = true;
          screenReadyObserver.disconnect();
          recorder.record('screen_ready', performance.now());
        }
      });
      screenReadyObserver.observe(body, { attributes: true, subtree: true, attributeFilter: ['data-screen-hydrated', 'id'] });
    }

    setInterval(() => recorder.flush(), FLUSH_INTERVAL_MS);
    const flushIfHidden = () => {
      if (document.visibilityState === 'hidden') recorder.flush();
    };
    document.addEventListener('visibilitychange', flushIfHidden);
    window.addEventListener('pagehide', () => recorder.flush());
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined' && document.body) {
    install(createRecorder(sendBeacon));
  }
})();
