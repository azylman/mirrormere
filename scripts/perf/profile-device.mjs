#!/usr/bin/env node
/**
 * profile-device.mjs - multi-round CDP trace and V8 CPU profiler for a live Mirrormere device.
 *
 * Usage:
 *   node scripts/perf/profile-device.mjs [--port 19222] [--out /tmp/mirrormere-device-profile.json]
 *     [--rounds 10] [--url-match <substr>]
 *   Positional fallback: node scripts/perf/profile-device.mjs [port] [out] [rounds]
 *
 * Zero npm dependencies; uses Node's built-in fetch and WebSocket APIs.
 */
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import {
  CDPClient,
  DEFAULT_CDP_PORT,
  discoverTarget,
  dispatchTouchSwipe,
  getSwipeEnv,
  round1,
  sleep,
} from './cdp.mjs';

export const DEFAULT_OUT_PATH = '/tmp/mirrormere-device-profile.json';
export const DEFAULT_ROUNDS = 10;

export const INTERACTIVE_FLOWS = [
  'settings_menu_open',
  'theme_toggle_day_night',
  'layout_editor_enter',
  'layout_editor_exit',
  'calendar_week_to_month',
  'calendar_month_to_week',
  'calendar_event_modal_open',
  'calendar_member_filter',
];

export class UsageError extends Error {}

function parsePositiveInt(raw, label, { max = Infinity } = {}) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    const range = max === Infinity ? 'a positive integer' : `an integer between 1 and ${max}`;
    throw new UsageError(`${label} must be ${range} (got ${raw})`);
  }
  return n;
}

/**
 * Parses CLI arguments supporting named flags (`--port`, `--out`, `--rounds`, `--url-match`)
 * and positional fallback (`[port] [out] [rounds]`). Pure: no I/O.
 */
export function parseArgs(argv) {
  const opts = {
    port: DEFAULT_CDP_PORT,
    out: DEFAULT_OUT_PATH,
    rounds: DEFAULT_ROUNDS,
    urlMatch: null,
  };
  const positionals = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const take = () => {
      const value = argv[++i];
      if (value === undefined) throw new UsageError(`${arg} requires a value`);
      return value;
    };
    switch (arg) {
      case '--port':
        opts.port = parsePositiveInt(take(), '--port', { max: 65535 });
        break;
      case '--out':
        opts.out = take();
        break;
      case '--rounds':
        opts.rounds = parsePositiveInt(take(), '--rounds');
        break;
      case '--url-match':
        opts.urlMatch = take();
        break;
      default:
        if (arg.startsWith('-')) throw new UsageError(`unknown argument ${arg}`);
        positionals.push(arg);
        break;
    }
  }

  if (positionals.length > 3) {
    throw new UsageError(`unexpected extra positional argument ${positionals[3]}`);
  }
  if (positionals[0] !== undefined) {
    opts.port = parsePositiveInt(positionals[0], 'port', { max: 65535 });
  }
  if (positionals[1] !== undefined) {
    opts.out = positionals[1];
  }
  if (positionals[2] !== undefined) {
    opts.rounds = parsePositiveInt(positionals[2], 'rounds');
  }

  return opts;
}

/**
 * Identifies the primary renderer main thread (`CrRendererMain` with the most `RunTask` events).
 */
export function findRendererMainThread(events) {
  const names = new Map();
  for (const e of events) {
    if (e.ph === 'M' && e.name === 'thread_name' && e.args?.name) {
      names.set(`${e.pid}:${e.tid}`, e.args.name);
    }
  }
  const counts = new Map();
  for (const e of events) {
    const key = `${e.pid}:${e.tid}`;
    if (names.get(key) === 'CrRendererMain' && e.name === 'RunTask') {
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  let best = null;
  let bestCount = -1;
  for (const [key, count] of counts.entries()) {
    if (count > bestCount) {
      bestCount = count;
      best = key;
    }
  }
  if (!best) return { pid: null, tid: null };
  const [pid, tid] = best.split(':').map(Number);
  return { pid, tid };
}

/**
 * Sums total covered duration across `[start, end]` intervals after merging overlaps.
 * Pure: does not mutate the caller's array.
 */
export function sumNonOverlapping(spans) {
  if (!spans.length) return 0;
  const sorted = [...spans].sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let total = 0;
  let [curStart, curEnd] = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const [start, end] = sorted[i];
    if (start <= curEnd) {
      if (end > curEnd) curEnd = end;
    } else {
      total += curEnd - curStart;
      curStart = start;
      curEnd = end;
    }
  }
  return total + (curEnd - curStart);
}

/**
 * Extracts main-thread timing breakdown, long-task counts, and top events from CDP trace events.
 */
export function analyzeTrace(events) {
  const { pid, tid } = findRendererMainThread(events);
  const longTasks = [];
  const jsSpans = [];
  const parseSpans = [];
  const recalcSpans = [];
  const layoutSpans = [];
  const paintSpans = [];
  const compSpans = [];
  const gcSpans = [];
  let maxRecalcElements = 0;
  let totalRecalcElements = 0;
  let recalcCount = 0;
  let maxLayoutDirty = 0;
  let layoutCount = 0;
  let forcedReflowCount = 0;
  const topEvents = [];

  for (const e of events) {
    if (e.ph !== 'X' || !e.dur) continue;
    if (pid !== null && (e.pid !== pid || e.tid !== tid)) continue;
    const start = e.ts;
    const end = e.ts + e.dur;
    const durMs = e.dur / 1000;
    if (e.name === 'RunTask' && e.dur >= 50000) longTasks.push(round1(durMs));
    if (
      e.name === 'EvaluateScript' ||
      e.name === 'FunctionCall' ||
      e.name === 'v8.callFunction' ||
      e.name === 'V8.Execute'
    ) {
      jsSpans.push([start, end]);
    }
    if (e.name === 'v8.compile' || e.name === 'V8.CompileScript' || e.name === 'V8.ParseFunction') {
      parseSpans.push([start, end]);
    }
    if (e.name === 'UpdateLayoutTree') {
      recalcSpans.push([start, end]);
      recalcCount++;
      const elCount = e.args?.elementCount || 0;
      totalRecalcElements += elCount;
      if (elCount > maxRecalcElements) maxRecalcElements = elCount;
      if (e.args?.beginData?.stackTrace?.length) forcedReflowCount++;
    }
    if (e.name === 'Layout') {
      layoutSpans.push([start, end]);
      layoutCount++;
      const dirty = e.args?.beginData?.dirtyObjects || 0;
      if (dirty > maxLayoutDirty) maxLayoutDirty = dirty;
      if (e.args?.beginData?.stackTrace?.length) forcedReflowCount++;
    }
    if (e.name === 'Paint' || e.name === 'PrePaint') paintSpans.push([start, end]);
    if (e.name === 'CompositeLayers' || e.name === 'Commit') compSpans.push([start, end]);
    if (e.name === 'MinorGC' || e.name === 'MajorGC' || e.name.startsWith('V8.GC')) gcSpans.push([start, end]);

    if (durMs >= 8 && e.name !== 'RunTask' && e.name !== 'ThreadControllerImpl::RunTask') {
      topEvents.push({
        name: e.name,
        dur_ms: round1(durMs),
        detail:
          e.args?.data?.functionName ||
          e.args?.data?.url ||
          (e.args?.elementCount ? `elements=${e.args.elementCount}` : undefined) ||
          (e.args?.beginData?.dirtyObjects ? `dirty=${e.args.beginData.dirtyObjects}` : undefined) ||
          undefined,
      });
    }
  }

  topEvents.sort((a, b) => b.dur_ms - a.dur_ms);
  return {
    long_task_count: longTasks.length,
    long_task_total_ms: round1(longTasks.reduce((a, b) => a + b, 0)),
    long_task_max_ms: longTasks.length ? Math.max(...longTasks) : 0,
    js_ms: round1(sumNonOverlapping(jsSpans) / 1000),
    v8_parse_ms: round1(sumNonOverlapping(parseSpans) / 1000),
    recalc_style_ms: round1(sumNonOverlapping(recalcSpans) / 1000),
    layout_ms: round1(sumNonOverlapping(layoutSpans) / 1000),
    paint_ms: round1(sumNonOverlapping(paintSpans) / 1000),
    composite_ms: round1(sumNonOverlapping(compSpans) / 1000),
    gc_ms: round1(sumNonOverlapping(gcSpans) / 1000),
    recalc_count: recalcCount,
    max_recalc_elements: maxRecalcElements,
    total_recalc_elements: totalRecalcElements,
    layout_count: layoutCount,
    max_layout_dirty: maxLayoutDirty,
    forced_reflow_count: forcedReflowCount,
    top_events: topEvents.slice(0, 8),
  };
}

/**
 * Aggregates self and inclusive sample durations from a V8 CPU profile.
 */
export function summarizeCpuProfile(profile) {
  if (!profile?.nodes?.length || !profile?.samples?.length) {
    return { total_ms: 0, top_self: [], top_total: [] };
  }
  const nodeMap = new Map();
  const parentMap = new Map();
  for (const n of profile.nodes) {
    nodeMap.set(n.id, n);
    for (const child of n.children || []) parentMap.set(child, n.id);
  }
  const selfUs = new Map();
  const totalUs = new Map();
  let sumUs = 0;
  const deltas = profile.timeDeltas || [];
  for (let i = 0; i < profile.samples.length; i++) {
    const id = profile.samples[i];
    const dt = deltas[i] || 0;
    sumUs += dt;
    selfUs.set(id, (selfUs.get(id) || 0) + dt);
    const seen = new Set();
    let cur = id;
    while (cur !== undefined && cur !== null && !seen.has(cur)) {
      seen.add(cur);
      totalUs.set(cur, (totalUs.get(cur) || 0) + dt);
      cur = parentMap.get(cur);
    }
  }
  const keyOf = (n) => {
    const cf = n.callFrame || {};
    const fn = cf.functionName || '(anonymous)';
    const url = (cf.url || '').replace(/^https?:\/\/[^/]+/, '');
    return url ? `${fn} @ ${url}:${(cf.lineNumber || 0) + 1}:${(cf.columnNumber || 0) + 1}` : fn;
  };
  const aggregate = (map) => {
    const merged = new Map();
    for (const [id, us] of map.entries()) {
      const n = nodeMap.get(id);
      if (!n) continue;
      const fn = n.callFrame?.functionName || '';
      if (fn === '(idle)' || fn === '(root)' || fn === '(program)') continue;
      const k = keyOf(n);
      merged.set(k, (merged.get(k) || 0) + us);
    }
    return [...merged.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([fn, us]) => ({ fn, ms: round1(us / 1000) }));
  };
  return {
    total_ms: round1(sumUs / 1000),
    top_self: aggregate(selfUs),
    top_total: aggregate(totalUs),
  };
}

/**
 * Computes summary statistics (min, p50, mean, p95, max, sd) over numeric samples.
 */
export function stats(vals) {
  const clean = vals
    .filter((v) => typeof v === 'number' && !Number.isNaN(v))
    .sort((a, b) => a - b);
  if (!clean.length) return { n: 0 };
  const sum = clean.reduce((a, b) => a + b, 0);
  const mean = sum / clean.length;
  const percentile = (q) => {
    const idx = Math.min(clean.length - 1, Math.max(0, Math.ceil(q * clean.length) - 1));
    return clean[idx];
  };
  const variance = clean.reduce((s, v) => s + (v - mean) ** 2, 0) / clean.length;
  return {
    n: clean.length,
    min: round1(clean[0]),
    p50: round1(percentile(0.5)),
    mean: round1(mean),
    p95: round1(percentile(0.95)),
    max: round1(clean[clean.length - 1]),
    sd: round1(Math.sqrt(variance)),
  };
}

/**
 * Ensures the target URL includes `perf=1` while preserving existing query params and hash.
 */
export function ensurePerfQueryParam(rawUrl) {
  const parsed = new URL(rawUrl);
  parsed.searchParams.set('perf', '1');
  return parsed.toString();
}

/**
 * Aggregates per-round profiling payloads into summary statistics for cold load, idle soak,
 * horizontal swipes, and interactive UI flows.
 * Excludes interactive rounds with `ok === false` from every statistic for that flow.
 */
export function summarizeProfile(rounds, { onWarn = (msg) => process.stderr.write(`${msg}\n`) } = {}) {
  return {
    rounds: rounds.length,
    cold_load: {
      fcp_ms: stats(rounds.map((r) => r.cold_load?.fcp_ms)),
      dom_interactive_ms: stats(rounds.map((r) => r.cold_load?.dom_interactive_ms)),
      screen_ready_ms: stats(rounds.map((r) => r.cold_load?.mm_perf?.screen_ready?.p50)),
      js_wire_kb: stats(rounds.map((r) => r.cold_load?.js_wire_kb)),
      css_wire_kb: stats(rounds.map((r) => r.cold_load?.css_wire_kb)),
      total_wire_kb: stats(rounds.map((r) => r.cold_load?.total_wire_kb)),
      trace_js_ms: stats(rounds.map((r) => r.cold_load?.trace?.js_ms)),
      trace_recalc_ms: stats(rounds.map((r) => r.cold_load?.trace?.recalc_style_ms)),
      trace_layout_ms: stats(rounds.map((r) => r.cold_load?.trace?.layout_ms)),
      trace_paint_ms: stats(rounds.map((r) => r.cold_load?.trace?.paint_ms)),
      trace_gc_ms: stats(rounds.map((r) => r.cold_load?.trace?.gc_ms)),
      long_tasks: stats(rounds.map((r) => r.cold_load?.trace?.long_task_count)),
    },
    idle_soak_5s: {
      js_heap_mb: stats(rounds.map((r) => r.idle_soak_5s?.js_heap_mb)),
      layout_count: stats(rounds.map((r) => r.idle_soak_5s?.layout_count_delta)),
      recalc_count: stats(rounds.map((r) => r.idle_soak_5s?.recalc_style_count_delta)),
      script_ms: stats(rounds.map((r) => r.idle_soak_5s?.script_duration_delta_ms)),
      trace_js_ms: stats(rounds.map((r) => r.idle_soak_5s?.trace?.js_ms)),
      trace_recalc_ms: stats(rounds.map((r) => r.idle_soak_5s?.trace?.recalc_style_ms)),
      trace_layout_ms: stats(rounds.map((r) => r.idle_soak_5s?.trace?.layout_ms)),
      trace_paint_ms: stats(rounds.map((r) => r.idle_soak_5s?.trace?.paint_ms)),
    },
    swipes_6_cdp: {
      gesture_first_frame_p95: stats(rounds.map((r) => r.swipes_6_cdp?.mm_perf?.gesture_first_frame?.p95)),
      swipe_settle_p95: stats(rounds.map((r) => r.swipes_6_cdp?.mm_perf?.swipe_settle?.p95)),
      frame_p95: stats(rounds.map((r) => r.swipes_6_cdp?.mm_perf?.frame?.p95)),
      interaction_p95: stats(rounds.map((r) => r.swipes_6_cdp?.mm_perf?.interaction?.p95)),
      layout_count: stats(rounds.map((r) => r.swipes_6_cdp?.layout_count_delta)),
      recalc_count: stats(rounds.map((r) => r.swipes_6_cdp?.recalc_style_count_delta)),
      trace_js_ms: stats(rounds.map((r) => r.swipes_6_cdp?.trace?.js_ms)),
      trace_recalc_ms: stats(rounds.map((r) => r.swipes_6_cdp?.trace?.recalc_style_ms)),
      trace_layout_ms: stats(rounds.map((r) => r.swipes_6_cdp?.trace?.layout_ms)),
      trace_paint_ms: stats(rounds.map((r) => r.swipes_6_cdp?.trace?.paint_ms)),
      long_tasks: stats(rounds.map((r) => r.swipes_6_cdp?.trace?.long_task_count)),
    },
    interactive: Object.fromEntries(
      INTERACTIVE_FLOWS.map((flow) => {
        const skipped = rounds.filter((r) => r.interactive?.[flow]?.ok === false).length;
        if (skipped > 0 && onWarn) {
          onWarn(`[warn] skipped ${skipped}/${rounds.length} round(s) for interactive flow "${flow}" (control missing)`);
        }
        const valid = rounds.filter((r) => {
          const entry = r.interactive?.[flow];
          return entry && entry.ok !== false;
        });
        return [
          flow,
          {
            paint_ms: stats(valid.map((r) => r.interactive[flow].paint_ms)),
            trace_js_ms: stats(valid.map((r) => r.interactive[flow].trace?.js_ms)),
            trace_recalc_ms: stats(valid.map((r) => r.interactive[flow].trace?.recalc_style_ms)),
            trace_layout_ms: stats(valid.map((r) => r.interactive[flow].trace?.layout_ms)),
            trace_paint_ms: stats(valid.map((r) => r.interactive[flow].trace?.paint_ms)),
            layout_count: stats(valid.map((r) => r.interactive[flow].layout_count_delta)),
            recalc_count: stats(valid.map((r) => r.interactive[flow].recalc_style_count_delta)),
            max_recalc_elements: stats(valid.map((r) => r.interactive[flow].trace?.max_recalc_elements)),
            forced_reflows: stats(valid.map((r) => r.interactive[flow].trace?.forced_reflow_count)),
          },
        ];
      }),
    ),
  };
}

async function sendEscape(client) {
  await client.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await client.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
}

async function dismissOverlay(client, { closeSelector = null, overlaySelector, label, timeoutMs = 600 }) {
  const isOpen = () => client.eval(`Boolean(document.querySelector(${JSON.stringify(overlaySelector)}))`);
  if (!(await isOpen())) return true;

  if (closeSelector) {
    const clicked = await client.eval(`(() => {
      const btn = document.querySelector(${JSON.stringify(closeSelector)});
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    if (!clicked) await sendEscape(client);
  } else {
    await sendEscape(client);
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isOpen())) return true;
    await sleep(50);
  }
  await sendEscape(client);
  await sleep(100);
  if (await isOpen()) {
    process.stderr.write(`[warn] overlay "${overlaySelector}" remained open after closing ${label}\n`);
    return false;
  }
  return true;
}

async function ensurePerfInstrumentation(client, fallbackUrl) {
  const hasPerf = () => client.eval('Boolean(window.__mmPerf?.snapshot)');
  if (await hasPerf()) return fallbackUrl;

  const currentUrl = (await client.eval('location.href')) || fallbackUrl;
  const perfUrl = ensurePerfQueryParam(currentUrl);
  process.stderr.write(`[perf] window.__mmPerf missing; navigating to ${perfUrl}\n`);
  await client.send('Page.navigate', { url: perfUrl });

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    await sleep(250);
    try {
      if (await hasPerf()) return perfUrl;
    } catch {}
  }
  throw new Error(
    `window.__mmPerf is unavailable after navigating to ${perfUrl}. Ensure perf instrumentation is enabled (?perf=1 or server perf config).`,
  );
}

async function collectTrace(client, categories, fn) {
  const events = [];
  const onData = (p) => {
    if (Array.isArray(p?.value)) events.push(...p.value);
  };
  let doneResolve;
  const donePromise = new Promise((resolve) => {
    doneResolve = resolve;
  });
  client.on('Tracing.dataCollected', onData);
  client.on('Tracing.tracingComplete', doneResolve);
  await client.send('Tracing.start', {
    categories,
    transferMode: 'ReportEvents',
  });
  let result;
  try {
    result = await fn();
  } finally {
    await client.send('Tracing.end');
    await Promise.race([donePromise, sleep(10000)]);
    client.off('Tracing.dataCollected', onData);
    client.off('Tracing.tracingComplete', doneResolve);
  }
  return { events, result };
}

async function withCpuProfile(client, fn) {
  await client.send('Profiler.start');
  let result;
  let err;
  let hasErr = false;
  try {
    result = await fn();
  } catch (e) {
    err = e;
    hasErr = true;
  }
  const { profile } = await client.send('Profiler.stop');
  if (hasErr) throw err;
  return { result, cpu: summarizeCpuProfile(profile) };
}

const metricsMap = (m) => Object.fromEntries(m.metrics.map((x) => [x.name, x.value]));

async function runSingleRound(client, roundIdx, totalRounds, captureResources) {
  process.stderr.write(`[round ${roundIdx}/${totalRounds}] starting cold load...\n`);

  const netReqs = new Map();
  const onReq = (p) => netReqs.set(p.requestId, { url: p.request.url, type: p.type, startTs: p.timestamp });
  const onResp = (p) => {
    const r = netReqs.get(p.requestId);
    if (r) {
      r.status = p.response.status;
      r.mime = p.response.mimeType;
    }
  };
  const onFin = (p) => {
    const r = netReqs.get(p.requestId);
    if (r) {
      r.endTs = p.timestamp;
      r.bytes = p.encodedDataLength || 0;
    }
  };
  client.on('Network.requestWillBeSent', onReq);
  client.on('Network.responseReceived', onResp);
  client.on('Network.loadingFinished', onFin);
  await client.send('Network.setCacheDisabled', { cacheDisabled: true });

  const coldLoadTrace = await collectTrace(
    client,
    'devtools.timeline,v8.execute,blink.user_timing,loading,toplevel',
    async () => {
      await client.send('Page.reload', { ignoreCache: true });
      await sleep(5000);
      return client.eval(`(() => {
        const nav = performance.getEntriesByType('navigation')[0];
        const paints = Object.fromEntries(performance.getEntriesByType('paint').map(p => [p.name, Math.round(p.startTime)]));
        return {
          ttfb_ms: nav ? Math.round(nav.responseStart - nav.requestStart) : null,
          dom_interactive_ms: nav ? Math.round(nav.domInteractive) : null,
          dom_content_loaded_ms: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
          load_event_ms: nav ? Math.round(nav.loadEventEnd) : null,
          fp_ms: paints['first-paint'] ?? null,
          fcp_ms: paints['first-contentful-paint'] ?? null,
          mm_perf: window.__mmPerf?.snapshot?.() ?? null,
          dom_nodes: document.querySelectorAll('*').length,
        };
      })()`);
    },
  );
  client.off('Network.requestWillBeSent', onReq);
  client.off('Network.responseReceived', onResp);
  client.off('Network.loadingFinished', onFin);
  await client.send('Network.setCacheDisabled', { cacheDisabled: false });

  const reqList = [...netReqs.values()].filter((r) => r.startTs);
  const sumKB = (items) => round1(items.reduce((s, r) => s + (r.bytes || 0), 0) / 1024);
  const coldLoad = {
    ...coldLoadTrace.result,
    total_requests: reqList.length,
    total_wire_kb: sumKB(reqList),
    js_wire_kb: sumKB(reqList.filter((r) => r.type === 'Script' || r.url.endsWith('.js'))),
    css_wire_kb: sumKB(reqList.filter((r) => r.type === 'Stylesheet' || r.url.endsWith('.css'))),
    font_wire_kb: sumKB(reqList.filter((r) => r.type === 'Font' || r.url.endsWith('.woff2'))),
    trace: analyzeTrace(coldLoadTrace.events),
  };
  if (captureResources) {
    coldLoad.top_resources = reqList
      .map((r) => ({
        url: r.url.replace(/^https?:\/\/[^/]+/, ''),
        type: r.type,
        kb: round1((r.bytes || 0) / 1024),
        dur_ms: r.endTs && r.startTs ? round1((r.endTs - r.startTs) * 1000) : null,
      }))
      .sort((a, b) => b.kb - a.kb)
      .slice(0, 15);
  }

  // 5s Idle Soak
  const idleBeforeM = metricsMap(await client.send('Performance.getMetrics'));
  const idleTrace = await collectTrace(
    client,
    'devtools.timeline,v8.execute,blink.user_timing,toplevel',
    async () => {
      await sleep(5000);
      return client.eval(`(() => ({
        dom_nodes: document.querySelectorAll('*').length,
        running_animations: document.getAnimations ? document.getAnimations().length : 0,
      }))()`);
    },
  );
  const idleAfterM = metricsMap(await client.send('Performance.getMetrics'));
  const idleSoak = {
    ...idleTrace.result,
    js_heap_mb: round1(idleAfterM.JSHeapUsedSize / 1048576),
    layout_count_delta: idleAfterM.LayoutCount - idleBeforeM.LayoutCount,
    recalc_style_count_delta: idleAfterM.RecalcStyleCount - idleBeforeM.RecalcStyleCount,
    script_duration_delta_ms: round1((idleAfterM.ScriptDuration - idleBeforeM.ScriptDuration) * 1000),
    trace: analyzeTrace(idleTrace.events),
  };

  // 6 Horizontal Screen Swipes via CDP touch events
  const swipeEnv = await getSwipeEnv(client);
  const swipeBeforeM = metricsMap(await client.send('Performance.getMetrics'));
  const swipeTrace = await collectTrace(
    client,
    'devtools.timeline,v8.execute,blink.user_timing,latencyInfo,toplevel',
    async () => {
      for (let i = 0; i < 6; i++) {
        await dispatchTouchSwipe(client, swipeEnv, i % 2 === 0 ? -1 : 1);
        await sleep(800);
      }
      return client.eval('window.__mmPerf?.snapshot?.() ?? null');
    },
  );
  const swipeAfterM = metricsMap(await client.send('Performance.getMetrics'));
  const swipes = {
    mm_perf: swipeTrace.result,
    layout_count_delta: swipeAfterM.LayoutCount - swipeBeforeM.LayoutCount,
    recalc_style_count_delta: swipeAfterM.RecalcStyleCount - swipeBeforeM.RecalcStyleCount,
    script_duration_delta_ms: round1((swipeAfterM.ScriptDuration - swipeBeforeM.ScriptDuration) * 1000),
    trace: analyzeTrace(swipeTrace.events),
  };

  async function measureAction(name, fn) {
    const beforeM = metricsMap(await client.send('Performance.getMetrics'));
    const { events, result } = await collectTrace(
      client,
      'devtools.timeline,v8.execute,blink.user_timing,toplevel',
      fn,
    );
    const afterM = metricsMap(await client.send('Performance.getMetrics'));
    return {
      name,
      ...result,
      layout_count_delta: afterM.LayoutCount - beforeM.LayoutCount,
      recalc_style_count_delta: afterM.RecalcStyleCount - beforeM.RecalcStyleCount,
      trace: analyzeTrace(events),
    };
  }

  const settingsOpen = await measureAction('settings_menu_open', async () => {
    const r = await client.eval(`(async () => {
      const btn = document.querySelector('#header-settings-btn');
      if (!btn) return { ok: false };
      const t0 = performance.now();
      btn.click();
      const paintMs = await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(() => res(performance.now() - t0))));
      return { ok: true, paint_ms: Math.round(paintMs * 10) / 10 };
    })()`);
    await sleep(250);
    return r;
  });

  const themeToggle = await measureAction('theme_toggle_day_night', async () => {
    const r = await client.eval(`(async () => {
      const beforeTheme = document.documentElement.getAttribute('data-theme');
      const targetText = beforeTheme === 'night' ? 'Day' : 'Night';
      const targetBtn = [...document.querySelectorAll('button')].find(b => (b.textContent || '').trim().toLowerCase() === targetText.toLowerCase());
      if (!targetBtn) return { ok: false, beforeTheme };
      const t0 = performance.now();
      targetBtn.click();
      const paintMs = await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(() => res(performance.now() - t0))));
      return { ok: true, beforeTheme, afterTheme: document.documentElement.getAttribute('data-theme'), paint_ms: Math.round(paintMs * 10) / 10 };
    })()`);
    await sleep(250);
    await client.eval(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => (b.textContent || '').trim().toLowerCase() === 'auto');
      btn?.click();
    })()`);
    await sleep(200);
    return r;
  });

  const layoutEditorEnter = await measureAction('layout_editor_enter', async () => {
    const r = await client.eval(`(async () => {
      const btn = [...document.querySelectorAll('button')].find(b => /edit layout|customize|arrange/i.test(b.textContent || ''));
      if (!btn) return { ok: false };
      const t0 = performance.now();
      btn.click();
      const paintMs = await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(() => res(performance.now() - t0))));
      return { ok: true, paint_ms: Math.round(paintMs * 10) / 10 };
    })()`);
    await sleep(300);
    return r;
  });

  const layoutEditorExit = await measureAction('layout_editor_exit', async () => {
    const r = await client.eval(`(async () => {
      const btn = [...document.querySelectorAll('button')].find(b => /cancel|done|exit|close/i.test((b.textContent || '').trim()));
      if (!btn) return { ok: false };
      const t0 = performance.now();
      btn.click();
      const paintMs = await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(() => res(performance.now() - t0))));
      return { ok: true, paint_ms: Math.round(paintMs * 10) / 10 };
    })()`);
    await sleep(250);
    await dismissOverlay(client, {
      closeSelector: '#header-settings-btn',
      overlaySelector: '#header-settings-menu',
      label: 'layout_editor_exit',
    });
    await dismissOverlay(client, {
      closeSelector: '.cf-dialog-close',
      overlaySelector: '.cf-modal-popup',
      label: 'layout_editor_exit',
    });
    await sleep(150);
    return r;
  });

  const calendarToMonth = await measureAction('calendar_week_to_month', async () => {
    const r = await client.eval(`(async () => {
      const btn = [...document.querySelectorAll('.cf-view-btn')].find(b => (b.textContent || '').trim() === 'Month');
      if (!btn) return { ok: false };
      const t0 = performance.now();
      btn.click();
      const paintMs = await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(() => res(performance.now() - t0))));
      return { ok: true, paint_ms: Math.round(paintMs * 10) / 10 };
    })()`);
    await sleep(250);
    return r;
  });

  const calendarToWeek = await measureAction('calendar_month_to_week', async () => {
    const r = await client.eval(`(async () => {
      const btn = [...document.querySelectorAll('.cf-view-btn')].find(b => (b.textContent || '').trim() === 'Week');
      if (!btn) return { ok: false };
      const t0 = performance.now();
      btn.click();
      const paintMs = await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(() => res(performance.now() - t0))));
      return { ok: true, paint_ms: Math.round(paintMs * 10) / 10 };
    })()`);
    await sleep(250);
    return r;
  });

  const calendarEventModal = await measureAction('calendar_event_modal_open', async () => {
    const r = await client.eval(`(async () => {
      const ev = document.querySelector('.cf-event-clickable');
      if (!ev) return { ok: false };
      const t0 = performance.now();
      ev.click();
      const paintMs = await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(() => res(performance.now() - t0))));
      return { ok: true, paint_ms: Math.round(paintMs * 10) / 10 };
    })()`);
    await sleep(250);
    await dismissOverlay(client, {
      closeSelector: '.cf-dialog-close',
      overlaySelector: '.cf-modal-popup',
      label: 'calendar_event_modal_open',
    });
    await sleep(200);
    return r;
  });

  const calendarMemberFilter = await measureAction('calendar_member_filter', async () => {
    const r = await client.eval(`(async () => {
      const chip = document.querySelector('.cf-member-chip');
      if (!chip) return { ok: false };
      const t0 = performance.now();
      chip.click();
      const paintMs = await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(() => res(performance.now() - t0))));
      return { ok: true, paint_ms: Math.round(paintMs * 10) / 10 };
    })()`);
    await sleep(200);
    await client.eval(`document.querySelector('.cf-member-chip')?.click()`);
    await sleep(150);
    return r;
  });

  return {
    round: roundIdx,
    cold_load: coldLoad,
    idle_soak_5s: idleSoak,
    swipes_6_cdp: swipes,
    interactive: {
      settings_menu_open: settingsOpen,
      theme_toggle_day_night: themeToggle,
      layout_editor_enter: layoutEditorEnter,
      layout_editor_exit: layoutEditorExit,
      calendar_week_to_month: calendarToMonth,
      calendar_month_to_week: calendarToWeek,
      calendar_event_modal_open: calendarEventModal,
      calendar_member_filter: calendarMemberFilter,
    },
  };
}

const USAGE = `usage: node scripts/perf/profile-device.mjs [--port ${DEFAULT_CDP_PORT}] [--out ${DEFAULT_OUT_PATH}] [--rounds ${DEFAULT_ROUNDS}] [--url-match <substr>]
`;

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`${err.message}\n\n${USAGE}`);
      process.exit(2);
    }
    throw err;
  }

  const { target, wsUrl } = await discoverTarget({ port: opts.port, urlMatch: opts.urlMatch });
  const version = await fetch(`http://127.0.0.1:${opts.port}/json/version`)
    .then((r) => r.json())
    .catch(() => ({}));

  const client = new CDPClient(wsUrl);
  await client.connect();
  try {
    await client.send('Page.enable');
    await client.send('Network.enable');
    await client.send('Runtime.enable');
    await client.send('Performance.enable');
    await client.send('Profiler.enable');
    await client.send('Profiler.setSamplingInterval', { interval: 200 });

    const activeUrl = await ensurePerfInstrumentation(client, target.url);

    const rounds = [];
    for (let r = 1; r <= opts.rounds; r++) {
      rounds.push(await runSingleRound(client, r, opts.rounds, r === 1));
    }

    // Dedicated V8 CPU Profile pass (200us sampling) so timing rounds stay unskewed.
    process.stderr.write('[cpu-profile] running V8 CPU profiling pass...\n');
    await client.send('Network.setCacheDisabled', { cacheDisabled: true });
    const cpuColdLoad = await withCpuProfile(client, async () => {
      await client.send('Page.reload', { ignoreCache: true });
      await sleep(4500);
    });
    await client.send('Network.setCacheDisabled', { cacheDisabled: false });

    const swipeEnv = await getSwipeEnv(client);
    const cpuSwipes = await withCpuProfile(client, async () => {
      for (let i = 0; i < 4; i++) {
        await dispatchTouchSwipe(client, swipeEnv, i % 2 === 0 ? -1 : 1);
        await sleep(600);
      }
    });

    const cpuThemeToggle = await withCpuProfile(client, async () => {
      await client.eval(`document.querySelector('#header-settings-btn')?.click()`);
      await sleep(250);
      for (const label of ['Day', 'Night', 'Day', 'Auto']) {
        await client.eval(`(() => {
          const btn = [...document.querySelectorAll('button')].find(b => (b.textContent || '').trim().toLowerCase() === '${label.toLowerCase()}');
          btn?.click();
        })()`);
        await sleep(300);
      }
      await dismissOverlay(client, {
        closeSelector: '#header-settings-btn',
        overlaySelector: '#header-settings-menu',
        label: 'cpu_theme_toggle',
      });
      await sleep(150);
    });

    const cpuLayoutEditor = await withCpuProfile(client, async () => {
      for (let i = 0; i < 3; i++) {
        await client.eval(`document.querySelector('#header-settings-btn')?.click()`);
        await sleep(200);
        await client.eval(`(() => {
          const btn = [...document.querySelectorAll('button')].find(b => /edit layout/i.test(b.textContent || ''));
          btn?.click();
        })()`);
        await sleep(350);
        await client.eval(`(() => {
          const btn = [...document.querySelectorAll('button')].find(b => /cancel/i.test((b.textContent || '').trim()));
          btn?.click();
        })()`);
        await sleep(350);
      }
    });

    const cpuCalendar = await withCpuProfile(client, async () => {
      for (let i = 0; i < 3; i++) {
        await client.eval(`[...document.querySelectorAll('.cf-view-btn')].find(b => b.textContent.trim() === 'Month')?.click()`);
        await sleep(300);
        await client.eval(`[...document.querySelectorAll('.cf-view-btn')].find(b => b.textContent.trim() === 'Week')?.click()`);
        await sleep(300);
      }
      await client.eval(`document.querySelector('.cf-event-clickable')?.click()`);
      await sleep(300);
      await dismissOverlay(client, {
        closeSelector: '.cf-dialog-close',
        overlaySelector: '.cf-modal-popup',
        label: 'cpu_calendar',
      });
    });

    const summary = summarizeProfile(rounds);
    const report = {
      timestamp: new Date().toISOString(),
      browser: version.Browser || null,
      user_agent: version['User-Agent'] || null,
      url: activeUrl,
      summary,
      cpu_profiles: {
        cold_load: cpuColdLoad.cpu,
        swipes: cpuSwipes.cpu,
        theme_toggle: cpuThemeToggle.cpu,
        layout_editor: cpuLayoutEditor.cpu,
        calendar: cpuCalendar.cpu,
      },
      top_resources_round1: rounds[0]?.cold_load?.top_resources || [],
      rounds,
    };

    await writeFile(opts.out, JSON.stringify(report, null, 2));
    process.stdout.write(
      `${JSON.stringify(
        {
          summary,
          cpu_profiles: report.cpu_profiles,
          top_resources_round1: report.top_resources_round1,
        },
        null,
        2,
      )}\n`,
    );
  } finally {
    client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
