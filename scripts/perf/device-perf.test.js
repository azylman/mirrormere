const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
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

// --- run-device-profile.mjs ---

function assertNoMutatingAdbCommand(adbCalls) {
  for (const args of adbCalls) {
    assert.ok(!args.includes('pm'), `unexpected pm command: ${args.join(' ')}`);
    assert.ok(!args.includes('am'), `unexpected am command: ${args.join(' ')}`);
    assert.ok(!args.includes('disable-user'), `unexpected disable-user: ${args.join(' ')}`);
    assert.ok(!args.includes('force-stop'), `unexpected force-stop: ${args.join(' ')}`);
  }
}

test('run-device-profile parseArgs and resolveAdbBinary handle defaults, env, flags, and errors', async () => {
  const { parseArgs, resolveAdbBinary, DEFAULT_CDP_PORT, DEFAULT_SOCKET, UsageError } =
    await loadModule('run-device-profile.mjs');

  assert.equal(DEFAULT_CDP_PORT, 19222);
  assert.equal(DEFAULT_SOCKET, 'chrome_devtools_remote');

  assert.deepEqual(parseArgs([], { env: {} }), {
    port: DEFAULT_CDP_PORT,
    out: null,
    rounds: null,
    urlMatch: null,
    serial: null,
    adb: 'adb',
    socket: DEFAULT_SOCKET,
    dryRun: false,
  });

  assert.deepEqual(parseArgs([], { env: { ANDROID_SERIAL: 'dev-001', ADB: '/opt/sdk/adb' } }), {
    port: DEFAULT_CDP_PORT,
    out: null,
    rounds: null,
    urlMatch: null,
    serial: 'dev-001',
    adb: '/opt/sdk/adb',
    socket: DEFAULT_SOCKET,
    dryRun: false,
  });

  assert.deepEqual(
    parseArgs(
      [
        '--port',
        '19333',
        '--out',
        '/tmp/device-out.json',
        '--rounds',
        '5',
        '--url-match',
        '/display',
        '--serial',
        'emulator-5554',
        '--adb',
        '/usr/local/bin/adb',
        '--socket',
        'custom_devtools_socket',
        '--dry-run',
      ],
      { env: {} },
    ),
    {
      port: 19333,
      out: '/tmp/device-out.json',
      rounds: 5,
      urlMatch: '/display',
      serial: 'emulator-5554',
      adb: '/usr/local/bin/adb',
      socket: 'custom_devtools_socket',
      dryRun: true,
    },
  );

  assert.equal(resolveAdbBinary({ adb: '/explicit/adb', env: { ADB: '/env/adb' } }), '/explicit/adb');
  assert.equal(resolveAdbBinary({ env: { ADB: '/env/adb' } }), '/env/adb');
  assert.equal(resolveAdbBinary({ env: {} }), 'adb');

  for (const badArgs of [
    ['--port', '0'],
    ['--port', '65536'],
    ['--port', 'abc'],
    ['--port', '1.5'],
    ['--rounds', '0'],
    ['--rounds', '-2'],
    ['--rounds', '1e2'],
    ['--rounds', 'abc'],
    ['--out'],
    ['--out', ''],
    ['--serial', '   '],
    ['--adb', ''],
    ['--socket', 'bad socket;rm -rf /'],
    ['--unknown'],
    ['positional'],
  ]) {
    assert.throws(() => parseArgs(badArgs, { env: {} }), UsageError, `expected UsageError for ${badArgs.join(' ')}`);
  }
});

test('checkDeviceAndSocket validates online device, live socket, and error cases', async () => {
  const { checkDeviceAndSocket } = await loadModule('run-device-profile.mjs');

  const okCalls = [];
  const res = await checkDeviceAndSocket({
    adb: '/custom/adb',
    serial: 'device-123',
    socket: 'chrome_devtools_remote',
    env: {},
    execFileImpl: async (bin, args) => {
      okCalls.push([bin, ...args]);
      if (args.includes('get-state')) return { stdout: 'device\n', stderr: '' };
      return {
        stdout: '0000000000000000: 00000002 00000000 00010000 0001 01 12345 @chrome_devtools_remote\n',
        stderr: '',
      };
    },
  });
  assert.deepEqual(res, {
    state: 'device',
    socket: 'chrome_devtools_remote',
    serial: 'device-123',
    adb: '/custom/adb',
  });
  assert.deepEqual(okCalls, [
    ['/custom/adb', '-s', 'device-123', 'get-state'],
    ['/custom/adb', '-s', 'device-123', 'shell', 'grep', '-a', 'chrome_devtools_remote', '/proc/net/unix'],
  ]);
  assertNoMutatingAdbCommand(okCalls);

  await assert.rejects(
    checkDeviceAndSocket({
      env: {},
      execFileImpl: async () => ({ stdout: 'offline\n', stderr: '' }),
    }),
    /not online.*offline/,
  );

  await assert.rejects(
    checkDeviceAndSocket({
      serial: 'dev-offline',
      env: {},
      execFileImpl: async () => {
        const err = new Error('device not found');
        err.stderr = 'error: device not found';
        throw err;
      },
    }),
    /device "dev-offline" is not online/,
  );

  await assert.rejects(
    checkDeviceAndSocket({
      env: {},
      execFileImpl: async (_bin, args) => {
        if (args.includes('get-state')) return { stdout: 'device\n', stderr: '' };
        const err = new Error('Command failed');
        err.code = 1;
        throw err;
      },
    }),
    /Chrome TWA \/ remote debugging is not active/,
  );

  await assert.rejects(
    checkDeviceAndSocket({
      env: {},
      execFileImpl: async (_bin, args) => {
        if (args.includes('get-state')) return { stdout: 'device\n', stderr: '' };
        return { stdout: '0000000000000000: 00000002 @chrome_devtools_remote_other\n', stderr: '' };
      },
    }),
    /Live CDP socket "chrome_devtools_remote" was not found/,
  );
});

test('runDeviceProfile orders forward -> profile-device.mjs -> forward --remove on success and failure', async () => {
  const { runDeviceProfile } = await loadModule('run-device-profile.mjs');

  const events = [];
  const adbCalls = [];
  let spawnedArgs = null;
  let spawnedOpts = null;

  const result = await runDeviceProfile({
    port: 19444,
    out: '/tmp/out.json',
    rounds: 3,
    urlMatch: '/display',
    serial: 'dev-abc',
    adb: '/bin/adb',
    socket: 'chrome_devtools_remote',
    env: {},
    signalTarget: new EventEmitter(),
    execFileImpl: async (bin, args) => {
      adbCalls.push(args);
      events.push(`${bin} ${args.join(' ')}`);
      if (args.includes('get-state')) return { stdout: 'device\n', stderr: '' };
      if (args.includes('grep')) return { stdout: '000: @chrome_devtools_remote\n', stderr: '' };
      return { stdout: '', stderr: '' };
    },
    spawnImpl: (bin, args, opts) => {
      spawnedArgs = args;
      spawnedOpts = opts;
      events.push(`spawn ${bin} ${path.basename(args[0])}`);
      const child = new EventEmitter();
      child.kill = () => {};
      setImmediate(() => child.emit('exit', 0, null));
      return child;
    },
  });

  assert.equal(result.exitCode, 0);
  assert.deepEqual(events, [
    '/bin/adb -s dev-abc get-state',
    '/bin/adb -s dev-abc shell grep -a chrome_devtools_remote /proc/net/unix',
    '/bin/adb -s dev-abc forward tcp:19444 localabstract:chrome_devtools_remote',
    `spawn ${process.execPath} profile-device.mjs`,
    '/bin/adb -s dev-abc forward --remove tcp:19444',
  ]);
  assert.deepEqual(spawnedArgs.slice(1), [
    '--port',
    '19444',
    '--out',
    '/tmp/out.json',
    '--rounds',
    '3',
    '--url-match',
    '/display',
  ]);
  assert.equal(spawnedOpts.stdio, 'inherit');
  assertNoMutatingAdbCommand(adbCalls);

  // Profiler non-zero exit must still remove the port forward.
  const failEvents = [];
  const failAdbCalls = [];
  await assert.rejects(
    runDeviceProfile({
      port: 19555,
      serial: 'dev-xyz',
      env: {},
      signalTarget: new EventEmitter(),
      execFileImpl: async (_bin, args) => {
        failAdbCalls.push(args);
        failEvents.push(args.join(' '));
        if (args.includes('get-state')) return { stdout: 'device\n', stderr: '' };
        if (args.includes('grep')) return { stdout: '@chrome_devtools_remote\n', stderr: '' };
        return { stdout: '', stderr: '' };
      },
      spawnImpl: () => {
        failEvents.push('spawn');
        const child = new EventEmitter();
        child.kill = () => {};
        setImmediate(() => child.emit('exit', 7, null));
        return child;
      },
    }),
    (err) => err.exitCode === 7 && /exited with code 7/.test(err.message),
  );
  assert.deepEqual(failEvents, [
    '-s dev-xyz get-state',
    '-s dev-xyz shell grep -a chrome_devtools_remote /proc/net/unix',
    '-s dev-xyz forward tcp:19555 localabstract:chrome_devtools_remote',
    'spawn',
    '-s dev-xyz forward --remove tcp:19555',
  ]);
  assertNoMutatingAdbCommand(failAdbCalls);
});

test('runDeviceProfile cleans up forward once on SIGINT, skips remove if forward fails, and supports dry-run', async () => {
  const { runDeviceProfile } = await loadModule('run-device-profile.mjs');

  // SIGINT cleanup
  const sigTarget = new EventEmitter();
  const sigAdbCalls = [];
  const killedWith = [];
  const sigResult = await runDeviceProfile({
    port: 19666,
    env: {},
    signalTarget: sigTarget,
    execFileImpl: async (_bin, args) => {
      sigAdbCalls.push(args);
      if (args.includes('get-state')) return { stdout: 'device\n', stderr: '' };
      if (args.includes('grep')) return { stdout: '@chrome_devtools_remote\n', stderr: '' };
      return { stdout: '', stderr: '' };
    },
    spawnImpl: () => {
      const child = new EventEmitter();
      child.kill = (sig) => {
        killedWith.push(sig);
        setImmediate(() => child.emit('exit', null, sig));
      };
      setImmediate(() => sigTarget.emit('SIGINT'));
      return child;
    },
  });
  assert.equal(sigResult.signal, 'SIGINT');
  assert.deepEqual(killedWith, ['SIGINT']);
  assert.equal(sigTarget.listenerCount('SIGINT'), 0);
  assert.equal(sigTarget.listenerCount('SIGTERM'), 0);
  assert.equal(sigAdbCalls.filter((args) => args.includes('--remove')).length, 1);
  assertNoMutatingAdbCommand(sigAdbCalls);

  // SIGTERM cleanup when listener is invoked with zero arguments.
  const termTarget = new EventEmitter();
  const termAdbCalls = [];
  const termKilledWith = [];
  const termResult = await runDeviceProfile({
    port: 19667,
    env: {},
    signalTarget: termTarget,
    execFileImpl: async (_bin, args) => {
      termAdbCalls.push(args);
      if (args.includes('get-state')) return { stdout: 'device\n', stderr: '' };
      if (args.includes('grep')) return { stdout: '@chrome_devtools_remote\n', stderr: '' };
      return { stdout: '', stderr: '' };
    },
    spawnImpl: () => {
      const child = new EventEmitter();
      child.kill = (sig) => {
        termKilledWith.push(sig);
        setImmediate(() => child.emit('exit', null, sig));
      };
      setImmediate(() => termTarget.emit('SIGTERM'));
      return child;
    },
  });
  assert.equal(termResult.signal, 'SIGTERM');
  assert.deepEqual(termKilledWith, ['SIGTERM']);
  assert.equal(termTarget.listenerCount('SIGINT'), 0);
  assert.equal(termTarget.listenerCount('SIGTERM'), 0);
  assert.equal(termAdbCalls.filter((args) => args.includes('--remove')).length, 1);
  assertNoMutatingAdbCommand(termAdbCalls);

  // Forward creation failure must not invoke forward --remove.
  const fwdFailCalls = [];
  await assert.rejects(
    runDeviceProfile({
      port: 19777,
      env: {},
      signalTarget: new EventEmitter(),
      execFileImpl: async (_bin, args) => {
        fwdFailCalls.push(args);
        if (args.includes('get-state')) return { stdout: 'device\n', stderr: '' };
        if (args.includes('grep')) return { stdout: '@chrome_devtools_remote\n', stderr: '' };
        throw new Error('cannot bind listener');
      },
      spawnImpl: () => {
        throw new Error('spawn should not be called');
      },
    }),
    /cannot bind listener/,
  );
  assert.equal(fwdFailCalls.filter((args) => args.includes('--remove')).length, 0);

  // Dry run prints commands without calling execFileImpl or spawnImpl.
  let outBuf = '';
  const dryRes = await runDeviceProfile({
    port: 19888,
    rounds: 2,
    serial: 'dev-dry',
    dryRun: true,
    env: {},
    stdout: { write: (s) => { outBuf += s; } },
    execFileImpl: async () => {
      throw new Error('execFileImpl should not run in dry-run');
    },
    spawnImpl: () => {
      throw new Error('spawnImpl should not run in dry-run');
    },
  });
  assert.equal(dryRes.dryRun, true);
  assert.match(outBuf, /adb -s dev-dry get-state/);
  assert.match(outBuf, /adb -s dev-dry shell grep -a chrome_devtools_remote \/proc\/net\/unix/);
  assert.match(outBuf, /adb -s dev-dry forward tcp:19888 localabstract:chrome_devtools_remote/);
  assert.match(outBuf, /profile-device\.mjs --port 19888 --rounds 2/);
  assert.match(outBuf, /adb -s dev-dry forward --remove tcp:19888/);

  // CLI entrypoint sanity check.
  const script = path.join(__dirname, 'run-device-profile.mjs');
  const dryCli = spawnSync(process.execPath, [script, '--dry-run', '--port', '19999'], { encoding: 'utf8' });
  assert.equal(dryCli.status, 0, dryCli.stderr);
  assert.match(dryCli.stdout, /forward tcp:19999 localabstract:chrome_devtools_remote/);

  const badCli = spawnSync(process.execPath, [script, '--bogus'], { encoding: 'utf8' });
  assert.equal(badCli.status, 2);
});
