const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const loadModule = (filename) => import(pathToFileURL(path.join(__dirname, filename)).href);

// --- cdp.mjs ---

test('selectTarget honors urlMatch -> /display -> mirrormere -> first page target', async () => {
  const { selectTarget } = await loadModule('cdp.mjs');
  const targets = [
    { type: 'service_worker', url: 'https://example.test/display', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/sw' },
    { type: 'page', url: 'https://example.test/other', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/other' },
    { type: 'page', url: 'https://mirrormere.example.test/home', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/mm' },
    { type: 'page', url: 'https://app.example.test/display', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/disp' },
    { type: 'page', url: 'https://custom.example.test/kiosk', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/custom' },
    { type: 'page', url: 'https://custom.example.test/no-ws' },
  ];

  assert.equal(selectTarget(targets, 'custom.example.test').url, 'https://custom.example.test/kiosk');
  assert.equal(selectTarget(targets, 'missing').url, 'https://app.example.test/display');
  assert.equal(selectTarget(targets).url, 'https://app.example.test/display');
  assert.equal(
    selectTarget(targets.filter((t) => !t.url.includes('/display'))).url,
    'https://mirrormere.example.test/home',
  );
  assert.equal(
    selectTarget([targets[0], targets[1], targets[5]]).url,
    'https://example.test/other',
  );
  assert.equal(selectTarget([targets[0], targets[5]]), null);
  assert.equal(selectTarget([]), null);
});

test('discoverTarget rewrites wsUrl port, falls back after timeout, and rejects when empty', async () => {
  const { discoverTarget } = await loadModule('cdp.mjs');

  const preferred = await discoverTarget({
    port: 19333,
    timeoutMs: 50,
    fetchImpl: async () => ({
      ok: true,
      json: async () => [
        { type: 'page', url: 'https://example.test/blank', webSocketDebuggerUrl: 'ws://0.0.0.0:9222/1' },
        { type: 'page', url: 'https://example.test/display', webSocketDebuggerUrl: 'ws://0.0.0.0:9222/2' },
      ],
    }),
  });
  assert.equal(preferred.target.url, 'https://example.test/display');
  assert.equal(preferred.wsUrl, 'ws://127.0.0.1:19333/2');

  const fallback = await discoverTarget({
    port: 19444,
    timeoutMs: 0,
    fetchImpl: async () => ({
      ok: true,
      json: async () => [
        { type: 'page', url: 'https://example.test/generic', webSocketDebuggerUrl: 'ws://localhost:9222/g' },
      ],
    }),
  });
  assert.equal(fallback.target.url, 'https://example.test/generic');
  assert.equal(fallback.wsUrl, 'ws://127.0.0.1:19444/g');

  await assert.rejects(
    discoverTarget({
      port: 19555,
      urlMatch: 'specific',
      timeoutMs: 0,
      fetchImpl: async () => ({ ok: true, json: async () => [] }),
    }),
    /No debuggable page target on port 19555 matching "specific"/,
  );
});

// --- profile-device.mjs ---

test('profile-device parseArgs handles defaults, flags, positional fallback, and errors', async () => {
  const { parseArgs, DEFAULT_OUT_PATH, DEFAULT_ROUNDS, UsageError } = await loadModule('profile-device.mjs');

  assert.deepEqual(parseArgs([]), {
    port: 19222,
    out: DEFAULT_OUT_PATH,
    rounds: DEFAULT_ROUNDS,
    urlMatch: null,
  });

  assert.deepEqual(
    parseArgs(['--port', '9333', '--out', '/tmp/p.json', '--rounds', '3', '--url-match', '/display']),
    { port: 9333, out: '/tmp/p.json', rounds: 3, urlMatch: '/display' },
  );

  assert.deepEqual(parseArgs(['19225', '/tmp/pos.json', '4']), {
    port: 19225,
    out: '/tmp/pos.json',
    rounds: 4,
    urlMatch: null,
  });

  for (const badArgs of [
    ['--port', '0'],
    ['--port', '70000'],
    ['--rounds', '0'],
    ['--rounds', 'abc'],
    ['--out'],
    ['--bogus'],
    ['19222', 'a.json', '2', 'extra'],
  ]) {
    assert.throws(() => parseArgs(badArgs), UsageError);
  }
});

test('findRendererMainThread picks CrRendererMain with the highest RunTask count', async () => {
  const { findRendererMainThread } = await loadModule('profile-device.mjs');
  const events = [
    { ph: 'M', name: 'thread_name', pid: 1, tid: 10, args: { name: 'CrBrowserMain' } },
    { ph: 'M', name: 'thread_name', pid: 2, tid: 20, args: { name: 'CrRendererMain' } },
    { ph: 'M', name: 'thread_name', pid: 3, tid: 30, args: { name: 'CrRendererMain' } },
    { ph: 'X', name: 'RunTask', pid: 1, tid: 10, ts: 0, dur: 100 },
    { ph: 'X', name: 'RunTask', pid: 1, tid: 10, ts: 100, dur: 100 },
    { ph: 'X', name: 'RunTask', pid: 1, tid: 10, ts: 200, dur: 100 },
    { ph: 'X', name: 'RunTask', pid: 2, tid: 20, ts: 0, dur: 100 },
    { ph: 'X', name: 'RunTask', pid: 3, tid: 30, ts: 0, dur: 100 },
    { ph: 'X', name: 'RunTask', pid: 3, tid: 30, ts: 200, dur: 100 },
  ];

  assert.deepEqual(findRendererMainThread(events), { pid: 3, tid: 30 });
  assert.deepEqual(findRendererMainThread([{ ph: 'M', name: 'thread_name', pid: 1, tid: 1, args: { name: 'GPU' } }]), {
    pid: null,
    tid: null,
  });
});

test('sumNonOverlapping merges overlapping and touching spans without mutating input', async () => {
  const { sumNonOverlapping } = await loadModule('profile-device.mjs');

  assert.equal(sumNonOverlapping([]), 0);
  const input = [
    [10, 20],
    [0, 5],
    [2, 8],
    [8, 12],
    [13, 15],
    [30, 40],
  ];
  const snapshot = JSON.stringify(input);
  // Merged: [0, 20] (20) + [30, 40] (10) = 30
  assert.equal(sumNonOverlapping(input), 30);
  assert.equal(JSON.stringify(input), snapshot);
});

test('analyzeTrace, summarizeCpuProfile, and summarizeProfile aggregate metrics accurately', async () => {
  const { analyzeTrace, summarizeCpuProfile, summarizeProfile, stats } = await loadModule('profile-device.mjs');

  assert.deepEqual(stats([]), { n: 0 });
  assert.deepEqual(stats([10, 20, 30, 40]), {
    n: 4,
    min: 10,
    p50: 20,
    mean: 25,
    p95: 40,
    max: 40,
    sd: 11.2,
  });

  const traceEvents = [
    { ph: 'M', name: 'thread_name', pid: 7, tid: 9, args: { name: 'CrRendererMain' } },
    { ph: 'X', name: 'RunTask', pid: 7, tid: 9, ts: 0, dur: 60000 },
    { ph: 'X', name: 'EvaluateScript', pid: 7, tid: 9, ts: 1000, dur: 12000 },
    { ph: 'X', name: 'FunctionCall', pid: 7, tid: 9, ts: 5000, dur: 10000 },
    {
      ph: 'X',
      name: 'UpdateLayoutTree',
      pid: 7,
      tid: 9,
      ts: 16000,
      dur: 9000,
      args: { elementCount: 42, beginData: { stackTrace: [{ functionName: 'measure' }] } },
    },
    { ph: 'X', name: 'Layout', pid: 7, tid: 9, ts: 26000, dur: 5000, args: { beginData: { dirtyObjects: 11 } } },
    { ph: 'X', name: 'RunTask', pid: 99, tid: 99, ts: 0, dur: 99000 }, // ignored other thread
  ];
  const analyzed = analyzeTrace(traceEvents);
  assert.equal(analyzed.long_task_count, 1);
  assert.equal(analyzed.long_task_max_ms, 60);
  assert.equal(analyzed.js_ms, 14);
  assert.equal(analyzed.recalc_count, 1);
  assert.equal(analyzed.max_recalc_elements, 42);
  assert.equal(analyzed.layout_count, 1);
  assert.equal(analyzed.max_layout_dirty, 11);
  assert.equal(analyzed.forced_reflow_count, 1);
  assert.equal(analyzed.top_events[0].name, 'EvaluateScript');

  const cpu = summarizeCpuProfile({
    nodes: [
      { id: 1, callFrame: { functionName: '(root)' }, children: [2, 3] },
      { id: 2, callFrame: { functionName: '(idle)' } },
      { id: 3, callFrame: { functionName: 'render', url: 'https://example.test/app.js', lineNumber: 9, columnNumber: 4 }, children: [4] },
      { id: 4, callFrame: { functionName: 'diff', url: 'https://example.test/app.js', lineNumber: 19, columnNumber: 0 } },
    ],
    samples: [2, 3, 4],
    timeDeltas: [5000, 3000, 2000],
  });
  assert.equal(cpu.total_ms, 10);
  assert.deepEqual(cpu.top_self, [
    { fn: 'render @ /app.js:10:5', ms: 3 },
    { fn: 'diff @ /app.js:20:1', ms: 2 },
  ]);
  assert.deepEqual(cpu.top_total, [
    { fn: 'render @ /app.js:10:5', ms: 5 },
    { fn: 'diff @ /app.js:20:1', ms: 2 },
  ]);

  const warnings = [];
  const summary = summarizeProfile([
    {
      cold_load: { fcp_ms: 400, dom_interactive_ms: 300, mm_perf: { screen_ready: { p50: 500 } }, js_wire_kb: 80, css_wire_kb: 10, total_wire_kb: 120, trace: { js_ms: 50, recalc_style_ms: 5, layout_ms: 8, paint_ms: 4, gc_ms: 2, long_task_count: 1 } },
      swipes_6_cdp: { mm_perf: { gesture_first_frame: { p95: 12 }, swipe_settle: { p95: 250 }, frame: { p95: 16.7 }, interaction: { p95: 30 } }, layout_count_delta: 2, recalc_style_count_delta: 3, trace: { js_ms: 20, recalc_style_ms: 4, layout_ms: 6, paint_ms: 5, long_task_count: 0 } },
      interactive: {
        settings_menu_open: { ok: true, paint_ms: 18, layout_count_delta: 1, recalc_style_count_delta: 2, trace: { js_ms: 3, recalc_style_ms: 2, layout_ms: 1, paint_ms: 1, max_recalc_elements: 25, forced_reflow_count: 0 } },
        layout_editor_enter: { ok: false, layout_count_delta: 9, recalc_style_count_delta: 9, trace: { js_ms: 99, recalc_style_ms: 9, layout_ms: 9, paint_ms: 9, max_recalc_elements: 99, forced_reflow_count: 9 } },
      },
    },
  ], { onWarn: (msg) => warnings.push(msg) });
  assert.equal(summary.rounds, 1);
  assert.equal(summary.cold_load.fcp_ms.p50, 400);
  assert.equal(summary.swipes_6_cdp.frame_p95.p95, 16.7);
  assert.equal(summary.interactive.settings_menu_open.paint_ms.p50, 18);
  assert.equal(summary.interactive.layout_editor_enter.paint_ms.n, 0);
  assert.equal(summary.interactive.layout_editor_enter.trace_js_ms.n, 0);
  assert.equal(summary.interactive.layout_editor_enter.layout_count.n, 0);
  assert.equal(summary.interactive.calendar_member_filter.paint_ms.n, 0);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /layout_editor_enter/);
});

test('ensurePerfQueryParam sets perf=1 while preserving query params and hash', async () => {
  const { ensurePerfQueryParam } = await loadModule('profile-device.mjs');

  assert.equal(
    ensurePerfQueryParam('https://example.test/display?node=kitchen#main'),
    'https://example.test/display?node=kitchen&perf=1#main',
  );
  assert.equal(
    ensurePerfQueryParam('https://example.test/display?perf=0&theme=night'),
    'https://example.test/display?perf=1&theme=night',
  );
});

// --- capture-screens.mjs ---

test('capture-screens parseArgs and buildOutputPaths handle flags, defaults, and errors', async () => {
  const { parseArgs, buildOutputPaths, UsageError } = await loadModule('capture-screens.mjs');

  assert.deepEqual(parseArgs([]), { port: 19222, outDir: '/tmp', prefix: 'device', urlMatch: null });
  assert.deepEqual(
    parseArgs(['--port', '19333', '--out-dir', '/tmp/shots', '--prefix', 'run1', '--url-match', '/display']),
    { port: 19333, outDir: '/tmp/shots', prefix: 'run1', urlMatch: '/display' },
  );
  assert.deepEqual(parseArgs(['19224', '/tmp/pos']), {
    port: 19224,
    outDir: '/tmp/pos',
    prefix: 'device',
    urlMatch: null,
  });

  for (const badArgs of [['--port', 'bad'], ['--prefix', 'a/b'], ['--prefix', ''], ['--unknown'], ['1', 'dir', 'extra']]) {
    assert.throws(() => parseArgs(badArgs), UsageError);
  }

  assert.deepEqual(buildOutputPaths('/tmp/shots', 'run1'), {
    screen0: path.join('/tmp/shots', 'run1-screen0.png'),
    screen1: path.join('/tmp/shots', 'run1-screen1.png'),
    popover: path.join('/tmp/shots', 'run1-screen0-popover.png'),
    night: path.join('/tmp/shots', 'run1-screen0-night.png'),
    summary: path.join('/tmp/shots', 'run1-visual-check.json'),
  });
});

// --- compare-runs.mjs ---

function makeReport(fcp, domNodes, longTaskCount, resourceKb) {
  const stat = (v) => ({ n: 2, min: v, p50: v, mean: v, p95: v, max: v, sd: 0 });
  return {
    summary: {
      cold_load: {
        fcp_ms: stat(fcp),
        dom_interactive_ms: stat(fcp - 50),
        screen_ready_ms: stat(fcp + 100),
        js_wire_kb: stat(resourceKb),
        css_wire_kb: stat(10),
        total_wire_kb: stat(resourceKb + 50),
        trace_js_ms: stat(100),
        trace_recalc_ms: stat(10),
        trace_layout_ms: stat(20),
        trace_paint_ms: stat(8),
        trace_gc_ms: stat(4),
        long_tasks: stat(longTaskCount),
      },
      swipes_6_cdp: {
        gesture_first_frame_p95: stat(14),
        swipe_settle_p95: stat(280),
        frame_p95: stat(16.7),
        interaction_p95: stat(30),
        layout_count: stat(2),
        recalc_count: stat(4),
        trace_js_ms: stat(25),
        trace_recalc_ms: stat(5),
        trace_layout_ms: stat(6),
        trace_paint_ms: stat(4),
        long_tasks: stat(longTaskCount),
      },
      interactive: {
        settings_menu_open: {
          paint_ms: stat(20),
          trace_js_ms: stat(4),
          trace_recalc_ms: stat(2),
          trace_layout_ms: stat(1),
          trace_paint_ms: stat(1),
          layout_count: stat(1),
          recalc_count: stat(2),
          max_recalc_elements: stat(30),
        },
      },
    },
    rounds: [
      {
        cold_load: { dom_nodes: domNodes, total_requests: 12, mm_perf: { long_task: { count: 1 } } },
        swipes_6_cdp: { mm_perf: { frame: { p95: 16.5 }, long_task: { count: 1 + longTaskCount } }, trace: { long_task_count: longTaskCount } },
      },
      {
        cold_load: { dom_nodes: domNodes + 20, total_requests: 14, mm_perf: { long_task: { count: 2 } } },
        swipes_6_cdp: { mm_perf: { frame: { p95: 17.0 }, long_task: { count: 2 + longTaskCount } }, trace: { long_task_count: longTaskCount } },
      },
    ],
    top_resources_round1: [
      { url: '/static/ui/app.js', type: 'Script', kb: resourceKb },
      { url: '/api/other', type: 'XHR', kb: 5 },
    ],
  };
}

test('compare-runs computes deltas, medians, orig highlights, and formats report', async () => {
  const { parseArgs, UsageError, median, compareMetricStat, compareRuns, formatComparisonReport } =
    await loadModule('compare-runs.mjs');

  assert.deepEqual(parseArgs(['base.json', 'cand.json']), {
    baseline: 'base.json',
    candidate: 'cand.json',
    orig: null,
  });
  assert.deepEqual(parseArgs(['base.json', 'cand.json', '--orig', 'orig.json']), {
    baseline: 'base.json',
    candidate: 'cand.json',
    orig: 'orig.json',
  });
  assert.throws(() => parseArgs(['only-one.json']), UsageError);
  assert.throws(() => parseArgs(['a.json', 'b.json', '--orig']), UsageError);

  assert.equal(median([]), null);
  assert.equal(median([42]), 42);
  assert.equal(median([30, 10, 20]), 20);
  assert.equal(median([40, 10, 30, 20]), 30);

  assert.deepEqual(compareMetricStat({ p50: 200 }, { p50: 150 }, 'p50'), {
    base: 200,
    cand: 150,
    diff: -50,
    pct: -25,
  });
  assert.deepEqual(compareMetricStat({ p50: 0 }, { p50: 10 }, 'p50'), {
    base: 0,
    cand: 10,
    diff: 10,
    pct: null,
  });

  const orig = makeReport(600, 900, 2, 100);
  const base = makeReport(500, 800, 1, 90);
  const cand = makeReport(400, 750, 0, 80);
  const diff = compareRuns(base, cand, { orig });

  const fcpEntry = diff.cold_load.find((e) => e.key === 'fcp_ms');
  assert.equal(fcpEntry.diff, -100);
  assert.equal(fcpEntry.pct, -20);

  const domMed = diff.cold_load_medians.find((m) => m.key === 'dom_nodes');
  assert.deepEqual(domMed, { key: 'dom_nodes', orig: 920, base: 820, cand: 770, diff: -50 });

  assert.deepEqual(diff.swipe_arrays.base_lt_deltas, [1, 1]);
  assert.deepEqual(diff.swipe_arrays.cand_lt_deltas, [0, 0]);
  assert.equal(diff.resources.cand_highlights.length, 1);
  assert.equal(diff.resources.cand_highlights[0].url, '/static/ui/app.js');
  assert.equal(diff.orig_highlights.find((h) => h.key === 'fcp_ms').diff, -200);

  const text = formatComparisonReport(diff);
  assert.match(text, /COLD LOAD \(p50\)/);
  assert.match(text, /fcp_ms\s+base=\s*500ms -> cand=\s*400ms \(\s*-100\.0ms, -20\.0%\)/);
  assert.match(text, /ORIGINAL -> CAND HIGHLIGHT/);
});

test('compare-runs CLI exits 0 on valid reports and 2 on missing arguments', () => {
  const script = path.join(__dirname, 'compare-runs.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-compare-'));
  const basePath = path.join(dir, 'base.json');
  const candPath = path.join(dir, 'cand.json');
  fs.writeFileSync(basePath, JSON.stringify(makeReport(500, 800, 1, 90)));
  fs.writeFileSync(candPath, JSON.stringify(makeReport(400, 750, 0, 80)));

  const ok = spawnSync(process.execPath, [script, basePath, candPath], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /COLD LOAD \(p50\)/);

  const bad = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(bad.status, 2);

  fs.rmSync(dir, { recursive: true, force: true });
});
