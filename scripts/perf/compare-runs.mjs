#!/usr/bin/env node
/**
 * compare-runs.mjs - compares two profile-device.mjs JSON reports (and an optional original baseline).
 *
 * Usage:
 *   node scripts/perf/compare-runs.mjs <baseline.json> <candidate.json> [--orig <original.json>]
 *
 * Zero npm dependencies. Exits 2 on usage errors.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { INTERACTIVE_FLOWS } from './profile-device.mjs';

const COLD_LOAD_METRICS = [
  ['fcp_ms', 'ms'],
  ['dom_interactive_ms', 'ms'],
  ['screen_ready_ms', 'ms'],
  ['js_wire_kb', 'KiB'],
  ['css_wire_kb', 'KiB'],
  ['total_wire_kb', 'KiB'],
  ['trace_js_ms', 'ms'],
  ['trace_recalc_ms', 'ms'],
  ['trace_layout_ms', 'ms'],
  ['trace_paint_ms', 'ms'],
  ['trace_gc_ms', 'ms'],
  ['long_tasks', ''],
];

const SWIPE_METRICS = [
  ['gesture_first_frame_p95', 'ms', 'p50'],
  ['gesture_first_frame_p95', 'ms', 'p95'],
  ['swipe_settle_p95', 'ms', 'p50'],
  ['swipe_settle_p95', 'ms', 'p95'],
  ['frame_p95', 'ms', 'p50'],
  ['frame_p95', 'ms', 'p95'],
  ['interaction_p95', 'ms', 'p50'],
  ['layout_count', '', 'p50'],
  ['recalc_count', '', 'p50'],
  ['trace_js_ms', 'ms', 'p50'],
  ['trace_recalc_ms', 'ms', 'p50'],
  ['trace_layout_ms', 'ms', 'p50'],
  ['trace_paint_ms', 'ms', 'p50'],
  ['long_tasks', '', 'p95'],
];

const INTERACTIVE_METRICS = [
  'paint_ms',
  'trace_js_ms',
  'trace_recalc_ms',
  'trace_layout_ms',
  'trace_paint_ms',
  'layout_count',
  'recalc_count',
  'max_recalc_elements',
];

const HIGHLIGHT_METRICS = [
  ['cold_load', 'fcp_ms', 'ms'],
  ['cold_load', 'screen_ready_ms', 'ms'],
  ['cold_load', 'total_wire_kb', 'KiB'],
  ['cold_load', 'trace_js_ms', 'ms'],
  ['cold_load', 'trace_layout_ms', 'ms'],
];

const CPU_PROFILE_KEYS = ['cold_load', 'swipes', 'theme_toggle', 'layout_editor', 'calendar'];

export class UsageError extends Error {}

/**
 * Parses CLI arguments `<baseline.json> <candidate.json> [--orig <original.json>]`. Pure: no I/O.
 */
export function parseArgs(argv) {
  const opts = { baseline: null, candidate: null, orig: null };
  const positionals = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--orig') {
      const value = argv[++i];
      if (value === undefined) throw new UsageError('--orig requires a value');
      opts.orig = value;
    } else if (arg.startsWith('-')) {
      throw new UsageError(`unknown argument ${arg}`);
    } else {
      positionals.push(arg);
    }
  }

  if (positionals.length !== 2) {
    throw new UsageError('expected <baseline.json> and <candidate.json>');
  }
  [opts.baseline, opts.candidate] = positionals;
  return opts;
}

/**
 * Returns the upper-middle median of numeric values, or `null` when empty.
 */
export function median(values) {
  const clean = (Array.isArray(values) ? values : [])
    .filter((v) => typeof v === 'number' && !Number.isNaN(v))
    .sort((a, b) => a - b);
  if (!clean.length) return null;
  return clean[Math.floor(clean.length / 2)];
}

/**
 * Computes numeric difference and percentage change for a single summary stat entry.
 */
export function compareMetricStat(baseObj, candObj, stat = 'p50') {
  const base = baseObj?.[stat] ?? null;
  const cand = candObj?.[stat] ?? null;
  const diff = base !== null && cand !== null ? Math.round((cand - base) * 1000) / 1000 : null;
  const pct =
    base !== null && base !== 0 && cand !== null
      ? Math.round(((cand - base) / base) * 1000) / 10
      : null;
  return { base, cand, diff, pct };
}

/**
 * Formats a single delta comparison line. Pure: no I/O.
 */
export function formatDeltaRow(
  name,
  baseObj,
  candObj,
  { unit = '', stat = 'p50', baseLabel = 'base', candLabel = 'cand' } = {},
) {
  const { base, cand, diff, pct } = compareMetricStat(baseObj, candObj, stat);
  const diffStr = diff === null ? 'n/a'.padStart(7) : `${diff >= 0 ? '+' : ''}${diff.toFixed(1)}`.padStart(7);
  const pctStr = pct === null ? 'n/a' : `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
  const bStr = String(base).padStart(7);
  const cStr = String(cand).padStart(7);
  return `  ${name.padEnd(30)} ${baseLabel}=${bStr}${unit} -> ${candLabel}=${cStr}${unit} (${diffStr}${unit}, ${pctStr})`;
}

const isHighlightResource = (r) => {
  const url = r?.url || '';
  return (
    url.includes('artwork') ||
    url.includes('photo-carousel') ||
    url.includes('/pw/') ||
    url.includes('app.js')
  );
};

/**
 * Computes structured cold-load, swipe, interactive, resource, and CPU-profile deltas
 * between a baseline report and candidate report (with an optional original baseline).
 */
export function compareRuns(baseline, candidate, { orig = null } = {}) {
  const coldLoad = COLD_LOAD_METRICS.map(([key, unit]) => ({
    key,
    unit,
    stat: 'p50',
    ...compareMetricStat(baseline?.summary?.cold_load?.[key], candidate?.summary?.cold_load?.[key], 'p50'),
  }));

  const coldLoadMedians = ['dom_nodes', 'total_requests'].map((key) => {
    const baseMed = median((baseline?.rounds || []).map((r) => r.cold_load?.[key]));
    const candMed = median((candidate?.rounds || []).map((r) => r.cold_load?.[key]));
    const origMed = orig ? median((orig?.rounds || []).map((r) => r.cold_load?.[key])) : null;
    const diff = baseMed !== null && candMed !== null ? candMed - baseMed : null;
    return { key, orig: origMed, base: baseMed, cand: candMed, diff };
  });

  const swipes = SWIPE_METRICS.map(([key, unit, stat]) => ({
    key,
    unit,
    stat,
    ...compareMetricStat(baseline?.summary?.swipes_6_cdp?.[key], candidate?.summary?.swipes_6_cdp?.[key], stat),
  }));

  const roundLtDelta = (rounds) =>
    (rounds || []).map((r) => {
      const sLt = r.swipes_6_cdp?.mm_perf?.long_task?.count;
      const cLt = r.cold_load?.mm_perf?.long_task?.count;
      return typeof sLt === 'number' && typeof cLt === 'number' ? sLt - cLt : null;
    });

  const swipeArrays = {
    base_frame_p95: (baseline?.rounds || []).map((r) => r.swipes_6_cdp?.mm_perf?.frame?.p95 ?? null),
    cand_frame_p95: (candidate?.rounds || []).map((r) => r.swipes_6_cdp?.mm_perf?.frame?.p95 ?? null),
    base_trace_lt: (baseline?.rounds || []).map((r) => r.swipes_6_cdp?.trace?.long_task_count ?? null),
    cand_trace_lt: (candidate?.rounds || []).map((r) => r.swipes_6_cdp?.trace?.long_task_count ?? null),
    base_lt_deltas: roundLtDelta(baseline?.rounds),
    cand_lt_deltas: roundLtDelta(candidate?.rounds),
  };

  const interactive = Object.fromEntries(
    INTERACTIVE_FLOWS.map((flow) => [
      flow,
      INTERACTIVE_METRICS.map((key) => ({
        key,
        unit: '',
        stat: 'p50',
        ...compareMetricStat(
          baseline?.summary?.interactive?.[flow]?.[key],
          candidate?.summary?.interactive?.[flow]?.[key],
          'p50',
        ),
      })),
    ]),
  );

  const resources = {
    base_highlights: (baseline?.top_resources_round1 || []).filter(isHighlightResource),
    cand_highlights: (candidate?.top_resources_round1 || []).filter(isHighlightResource),
    cand_top15: (candidate?.top_resources_round1 || []).slice(0, 15),
  };

  const cpuProfiles = Object.fromEntries(
    CPU_PROFILE_KEYS.map((key) => [
      key,
      {
        base_top_self: (baseline?.cpu_profiles?.[key]?.top_self || []).slice(0, 5),
        cand_top_self: (candidate?.cpu_profiles?.[key]?.top_self || []).slice(0, 5),
      },
    ]),
  );

  const origHighlights = orig
    ? HIGHLIGHT_METRICS.map(([section, key, unit]) => ({
        section,
        key,
        unit,
        ...compareMetricStat(orig?.summary?.[section]?.[key], candidate?.summary?.[section]?.[key], 'p50'),
      }))
    : null;

  return {
    cold_load: coldLoad,
    cold_load_medians: coldLoadMedians,
    swipes_6_cdp: swipes,
    swipe_arrays: swipeArrays,
    interactive,
    resources,
    cpu_profiles: cpuProfiles,
    orig_highlights: origHighlights,
  };
}

function formatEntryRow(name, entry, baseLabel, candLabel) {
  const diffStr =
    entry.diff === null ? 'n/a'.padStart(7) : `${entry.diff >= 0 ? '+' : ''}${entry.diff.toFixed(1)}`.padStart(7);
  const pctStr = entry.pct === null ? 'n/a' : `${entry.pct >= 0 ? '+' : ''}${entry.pct.toFixed(1)}%`;
  const bStr = String(entry.base).padStart(7);
  const cStr = String(entry.cand).padStart(7);
  return `  ${name.padEnd(30)} ${baseLabel}=${bStr}${entry.unit} -> ${candLabel}=${cStr}${entry.unit} (${diffStr}${entry.unit}, ${pctStr})`;
}

/**
 * Formats a `compareRuns()` result as a plain-text terminal report. Pure: no I/O.
 */
export function formatComparisonReport(result, { baseLabel = 'base', candLabel = 'cand' } = {}) {
  const lines = [];
  lines.push(`=== COLD LOAD (p50) [${baseLabel} -> ${candLabel}] ===`);
  for (const entry of result.cold_load) {
    lines.push(formatEntryRow(entry.key, entry, baseLabel, candLabel));
  }
  for (const m of result.cold_load_medians) {
    const origPart = m.orig !== null ? `orig=${m.orig} ` : '';
    const diffPart = m.diff !== null ? `${m.diff >= 0 ? '+' : ''}${m.diff}` : 'n/a';
    lines.push(`  ${m.key.padEnd(30)} ${origPart}${baseLabel}=${m.base} -> ${candLabel}=${m.cand} (${diffPart})`);
  }

  lines.push(`\n=== SWIPES (6 CDP) [${baseLabel} -> ${candLabel}] ===`);
  for (const entry of result.swipes_6_cdp) {
    lines.push(formatEntryRow(`${entry.key} (${entry.stat})`, entry, baseLabel, candLabel));
  }
  const sa = result.swipe_arrays;
  lines.push(`  ${baseLabel} frame_p95: ${JSON.stringify(sa.base_frame_p95)}`);
  lines.push(`  ${candLabel} frame_p95: ${JSON.stringify(sa.cand_frame_p95)}`);
  lines.push(`  ${baseLabel} trace_lt : ${JSON.stringify(sa.base_trace_lt)}`);
  lines.push(`  ${candLabel} trace_lt : ${JSON.stringify(sa.cand_trace_lt)}`);
  lines.push(`  ${baseLabel} lt deltas: ${JSON.stringify(sa.base_lt_deltas)}`);
  lines.push(`  ${candLabel} lt deltas: ${JSON.stringify(sa.cand_lt_deltas)}`);

  lines.push(`\n=== INTERACTIVE (p50) [${baseLabel} -> ${candLabel}] ===`);
  for (const flow of INTERACTIVE_FLOWS) {
    lines.push(`  [${flow}]`);
    for (const entry of result.interactive[flow] || []) {
      lines.push(formatEntryRow(entry.key, entry, baseLabel, candLabel));
    }
  }

  const fmtRes = (r) =>
    `    ${String(r.kb).padStart(6)} KiB  ${String(r.type || '').padEnd(10)} ${String(r.url || '').slice(0, 95)}`;
  lines.push(`\n=== ${baseLabel.toUpperCase()} vs ${candLabel.toUpperCase()} KEY RESOURCES (Round 1) ===`);
  lines.push(`  ${baseLabel}:`);
  for (const r of result.resources.base_highlights) lines.push(fmtRes(r));
  lines.push(`  ${candLabel}:`);
  for (const r of result.resources.cand_highlights) lines.push(fmtRes(r));

  lines.push(`\n=== ${candLabel.toUpperCase()} COLD LOAD TOP 15 RESOURCES ===`);
  for (const r of result.resources.cand_top15) lines.push(fmtRes(r).slice(2));

  lines.push(`\n=== CPU PROFILES (${baseLabel} vs ${candLabel} top_self) ===`);
  for (const key of CPU_PROFILE_KEYS) {
    const entry = result.cpu_profiles[key];
    lines.push(`  [${key}] ${baseLabel}: ${JSON.stringify(entry.base_top_self)}`);
    lines.push(`  [${key}] ${candLabel}: ${JSON.stringify(entry.cand_top_self)}`);
  }

  if (result.orig_highlights) {
    lines.push(`\n=== ORIGINAL -> ${candLabel.toUpperCase()} HIGHLIGHT (p50) ===`);
    for (const h of result.orig_highlights) {
      const diffStr = h.diff === null ? 'n/a' : `${h.diff >= 0 ? '+' : ''}${h.diff.toFixed(1)}${h.unit}`;
      const pctStr = h.pct === null ? 'n/a' : `${h.pct >= 0 ? '+' : ''}${h.pct.toFixed(1)}%`;
      lines.push(`  ${h.section}.${h.key}: orig=${h.base}${h.unit} -> ${candLabel}=${h.cand}${h.unit} (${diffStr}, ${pctStr})`);
    }
  }

  return `${lines.join('\n')}\n`;
}

const USAGE = `usage: node scripts/perf/compare-runs.mjs <baseline.json> <candidate.json> [--orig <original.json>]
`;

function main() {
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

  const baseline = JSON.parse(readFileSync(opts.baseline, 'utf8'));
  const candidate = JSON.parse(readFileSync(opts.candidate, 'utf8'));
  const orig = opts.orig ? JSON.parse(readFileSync(opts.orig, 'utf8')) : null;
  const result = compareRuns(baseline, candidate, { orig });
  process.stdout.write(formatComparisonReport(result));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
