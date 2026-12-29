/**
 * cdp.mjs - shared zero-dependency Chrome DevTools Protocol client and target discovery helpers.
 *
 * Used by profile-device.mjs and capture-screens.mjs to connect to a remotely debuggable
 * Chromium/WebView page forwarded to localhost.
 */

export const DEFAULT_CDP_PORT = 19222;
export const DEFAULT_DISCOVER_TIMEOUT_MS = 20000;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const round1 = (n) => Math.round((n || 0) * 10) / 10;

/**
 * Selects the best debuggable page target from a `/json/list` array.
 * Precedence: caller-supplied `urlMatch` -> `/display` -> `mirrormere` -> first `type === 'page'`.
 * Only targets exposing `webSocketDebuggerUrl` are considered.
 */
export function selectTarget(targets, urlMatch = null) {
  const pages = (Array.isArray(targets) ? targets : []).filter(
    (t) => t && t.type === 'page' && t.webSocketDebuggerUrl,
  );
  if (urlMatch) {
    const matched = pages.find((t) => (t.url || '').includes(urlMatch));
    if (matched) return matched;
  }
  return (
    pages.find((t) => (t.url || '').includes('/display')) ||
    pages.find((t) => (t.url || '').includes('mirrormere')) ||
    pages[0] ||
    null
  );
}

/**
 * Selects a preferred target (matching `urlMatch` when provided, otherwise `/display` or
 * `mirrormere`) so discovery stops polling immediately when the intended page is ready.
 */
function selectPreferredTarget(targets, urlMatch = null) {
  const pages = (Array.isArray(targets) ? targets : []).filter(
    (t) => t && t.type === 'page' && t.webSocketDebuggerUrl,
  );
  if (urlMatch) {
    return pages.find((t) => (t.url || '').includes(urlMatch)) || null;
  }
  return (
    pages.find((t) => (t.url || '').includes('/display')) ||
    pages.find((t) => (t.url || '').includes('mirrormere')) ||
    null
  );
}

/**
 * Rewrites a target's WebSocket debugger URL to connect through the local forwarded port.
 */
export function rewriteWsUrl(webSocketDebuggerUrl, port) {
  return webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/, `ws://127.0.0.1:${port}`);
}

/**
 * Polls `http://127.0.0.1:<port>/json/list` until a matching debuggable page target is found
 * (or falls back to the best available page target once `timeoutMs` elapses).
 */
export async function discoverTarget({
  port = DEFAULT_CDP_PORT,
  urlMatch = null,
  timeoutMs = DEFAULT_DISCOVER_TIMEOUT_MS,
  pollIntervalMs = 500,
  fetchImpl = globalThis.fetch,
} = {}) {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let lastTargets = [];

  while (true) {
    try {
      const res = await fetchImpl(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const list = await res.json();
        if (Array.isArray(list)) {
          lastTargets = list;
          const preferred = selectPreferredTarget(list, urlMatch);
          if (preferred) {
            return {
              target: preferred,
              wsUrl: rewriteWsUrl(preferred.webSocketDebuggerUrl, port),
              targets: list,
            };
          }
        }
      }
    } catch {}

    if (Date.now() >= deadline) break;
    await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())));
  }

  const fallback = selectTarget(lastTargets, urlMatch);
  if (!fallback) {
    throw new Error(
      `No debuggable page target on port ${port}${urlMatch ? ` matching "${urlMatch}"` : ''}: ${JSON.stringify(lastTargets)}`,
    );
  }
  return {
    target: fallback,
    wsUrl: rewriteWsUrl(fallback.webSocketDebuggerUrl, port),
    targets: lastTargets,
  };
}

/**
 * Minimal WebSocket-based Chrome DevTools Protocol client with zero external dependencies.
 */
export class CDPClient {
  constructor(url, { WebSocketImpl = globalThis.WebSocket } = {}) {
    this.url = url;
    this.WebSocketImpl = WebSocketImpl;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.ws = null;
  }

  async connect() {
    this.ws = new this.WebSocketImpl(this.url);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) || []) fn(msg.params);
      }
    });
    const rejectPending = () => {
      const err = new Error('CDP WebSocket closed');
      for (const { reject } of this.pending.values()) reject(err);
      this.pending.clear();
    };
    this.ws.addEventListener('close', rejectPending, { once: true });
    this.ws.addEventListener('error', rejectPending, { once: true });
  }

  send(method, params = {}) {
    if (!this.ws) {
      return Promise.reject(new Error(`CDPClient is not connected (cannot send ${method})`));
    }
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  off(method, fn) {
    this.listeners.set(
      method,
      (this.listeners.get(method) || []).filter((f) => f !== fn),
    );
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`CDP eval error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws?.close();
    } catch {}
  }
}

/**
 * Finds viewport dimensions and a vertical coordinate clear of swipe-blocking calendar widgets.
 */
export async function getSwipeEnv(client) {
  return client.eval(`(() => {
    const blockers = [...document.querySelectorAll('.widget-calendar-grid, .widget-calendar-family, [data-prevent-screen-swipe]')].map((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    });
    let swipeY = Math.floor(innerHeight * 0.88);
    for (const cand of [0.88, 0.92, 0.12, 0.75, 0.5]) {
      const y = Math.floor(innerHeight * cand);
      if (!blockers.some((b) => y >= b.top && y <= b.bottom)) {
        swipeY = y;
        break;
      }
    }
    return { w: innerWidth, h: innerHeight, swipeY };
  })()`);
}

/**
 * Dispatches a single horizontal touch swipe via CDP `Input.dispatchTouchEvent`.
 * `direction = -1` swipes left (toward next screen); `direction = 1` swipes right.
 */
export async function dispatchTouchSwipe(client, swipeEnv, direction, { steps = 8, stepDelayMs = 16 } = {}) {
  const halfSpan = Math.min(200, swipeEnv.w * 0.3);
  const x0 = Math.floor(swipeEnv.w * 0.5 - direction * halfSpan);
  const x1 = Math.floor(swipeEnv.w * 0.5 + direction * halfSpan);
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: x0, y: swipeEnv.swipeY, id: 1 }],
  });
  for (let s = 1; s <= steps; s++) {
    const x = Math.round(x0 + ((x1 - x0) * s) / steps);
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: swipeEnv.swipeY, id: 1 }],
    });
    await sleep(stepDelayMs);
  }
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
