#!/usr/bin/env node
/**
 * capture-screens.mjs - live CDP multi-screen visual, DOM, and cache-header capture.
 *
 * Captures Screen 0, Screen 1, Screen 0 settings popover, and Screen 0 night-mode screenshots
 * along with a JSON DOM/header summary.
 *
 * Usage:
 *   node scripts/perf/capture-screens.mjs [--port 19222] [--out-dir /tmp] [--prefix device]
 *     [--url-match <substr>]
 *   Positional fallback: node scripts/perf/capture-screens.mjs [port] [out-dir]
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  CDPClient,
  DEFAULT_CDP_PORT,
  discoverTarget,
  dispatchTouchSwipe,
  getSwipeEnv,
  sleep,
} from './cdp.mjs';

export const DEFAULT_OUT_DIR = '/tmp';
export const DEFAULT_PREFIX = 'device';

export class UsageError extends Error {}

function parsePort(raw, label) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new UsageError(`${label} must be an integer between 1 and 65535 (got ${raw})`);
  }
  return n;
}

/**
 * Parses CLI arguments supporting named flags (`--port`, `--out-dir`, `--prefix`, `--url-match`)
 * and positional fallback (`[port] [out-dir]`). Pure: no I/O.
 */
export function parseArgs(argv) {
  const opts = {
    port: DEFAULT_CDP_PORT,
    outDir: DEFAULT_OUT_DIR,
    prefix: DEFAULT_PREFIX,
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
        opts.port = parsePort(take(), '--port');
        break;
      case '--out-dir':
        opts.outDir = take();
        break;
      case '--prefix':
        opts.prefix = take();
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

  if (positionals.length > 2) {
    throw new UsageError(`unexpected extra positional argument ${positionals[2]}`);
  }
  if (positionals[0] !== undefined) {
    opts.port = parsePort(positionals[0], 'port');
  }
  if (positionals[1] !== undefined) {
    opts.outDir = positionals[1];
  }
  if (!opts.prefix || /[\\/]/.test(opts.prefix)) {
    throw new UsageError('--prefix must be a non-empty filename prefix without path separators');
  }

  return opts;
}

/**
 * Computes output file paths for captured screenshots and the JSON visual check summary.
 */
export function buildOutputPaths(outDir, prefix) {
  return {
    screen0: path.join(outDir, `${prefix}-screen0.png`),
    screen1: path.join(outDir, `${prefix}-screen1.png`),
    popover: path.join(outDir, `${prefix}-screen0-popover.png`),
    night: path.join(outDir, `${prefix}-screen0-night.png`),
    summary: path.join(outDir, `${prefix}-visual-check.json`),
  };
}

const USAGE = `usage: node scripts/perf/capture-screens.mjs [--port ${DEFAULT_CDP_PORT}] [--out-dir ${DEFAULT_OUT_DIR}] [--prefix ${DEFAULT_PREFIX}] [--url-match <substr>]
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

  const outPaths = buildOutputPaths(opts.outDir, opts.prefix);
  const { wsUrl } = await discoverTarget({ port: opts.port, urlMatch: opts.urlMatch });

  const cdp = new CDPClient(wsUrl);
  await cdp.connect();
  try {
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    await cdp.send('Runtime.enable');

    const reqs = [];
    cdp.on('Network.responseReceived', (p) => {
      if (p.response.url.includes('cast-control/artwork') || p.response.url.includes('photo-carousel')) {
        reqs.push({
          url: p.response.url.replace(/^https?:\/\/[^/]+/, ''),
          status: p.response.status,
          cacheControl: p.response.headers['cache-control'] || p.response.headers['Cache-Control'] || null,
          etag: p.response.headers.etag || p.response.headers.ETag || null,
        });
      }
    });

    // Cold reload to capture fresh Screen 0 state and response headers.
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(5000);

    const s0Info = await cdp.eval(`(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      bodyTheme: document.body.getAttribute('data-theme'),
      appTheme: document.querySelector('#mirrormere-app')?.getAttribute('data-theme'),
      url: location.href,
      innerW: innerWidth,
      innerH: innerHeight,
      activeDots: [...document.querySelectorAll('.carousel-dot, [aria-current="true"], [data-active]')].length,
      calEvents: document.querySelectorAll('.cf-event-clickable, .cf-event').length,
      hiddenLocs: [...document.querySelectorAll('.cf-event-location')].filter(el => getComputedStyle(el).display === 'none').length,
      totalLocs: document.querySelectorAll('.cf-event-location').length,
      photoImgs: [...document.querySelectorAll('img')].map(img => ({
        cls: img.className,
        src: (img.currentSrc || img.src || '').replace(/^https?:\\/\\/[^/]+/, '').slice(0, 100),
        loading: img.loading,
        fetchPriority: img.fetchPriority,
        complete: img.complete,
        natW: img.naturalWidth,
        natH: img.naturalHeight,
      })),
      screensCount: document.querySelectorAll('.carousel-pane, .screen-pane, [data-screen-index]').length,
    }))()`);

    const s0Shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(outPaths.screen0, Buffer.from(s0Shot.data, 'base64'));

    // Swipe to Screen 1.
    const swipeEnv = await getSwipeEnv(cdp);
    await dispatchTouchSwipe(cdp, swipeEnv, -1);
    await sleep(2500);

    const s1Info = await cdp.eval(`(() => ({
      url: location.href,
      castImgs: [...document.querySelectorAll('.cast-art-img')].map(img => ({
        src: (img.currentSrc || img.src || '').replace(/^https?:\\/\\/[^/]+/, ''),
        complete: img.complete,
        natW: img.naturalWidth,
        natH: img.naturalHeight,
      })),
      photoImgs: [...document.querySelectorAll('.photo-carousel img, img')]
        .filter(img => img.src?.includes('googleusercontent') || img.src?.includes('/pw/') || img.className.includes('photo'))
        .map(img => ({
          cls: img.className,
          loading: img.loading,
          complete: img.complete,
          natW: img.naturalWidth,
          natH: img.naturalHeight,
        })),
    }))()`);

    const s1Shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(outPaths.screen1, Buffer.from(s1Shot.data, 'base64'));

    // Swipe back to Screen 0 before capturing popover and night mode.
    await dispatchTouchSwipe(cdp, swipeEnv, 1);
    await sleep(1000);

    await cdp.eval(`document.querySelector('#header-settings-btn')?.click()`);
    await sleep(300);
    const popShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(outPaths.popover, Buffer.from(popShot.data, 'base64'));
    await cdp.eval(`document.querySelector('#header-settings-btn')?.click()`);
    await sleep(200);

    // Verify Night theme toggle visual and single ancestor attribute.
    await cdp.eval(`document.querySelector('#header-settings-btn')?.click()`);
    await sleep(200);
    await cdp.eval(`[...document.querySelectorAll('button')].find(b => (b.textContent || '').trim().toLowerCase() === 'night')?.click()`);
    await sleep(300);
    const nightCheck = await cdp.eval(`(() => ({
      htmlTheme: document.documentElement.getAttribute('data-theme'),
      bodyTheme: document.body.getAttribute('data-theme'),
      appTheme: document.querySelector('#mirrormere-app')?.getAttribute('data-theme'),
      htmlDark: document.documentElement.classList.contains('dark'),
      htmlLight: document.documentElement.classList.contains('light'),
    }))()`);
    const nightShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(outPaths.night, Buffer.from(nightShot.data, 'base64'));

    // Restore Auto theme.
    await cdp.eval(`[...document.querySelectorAll('button')].find(b => (b.textContent || '').trim().toLowerCase() === 'auto')?.click()`);
    await sleep(200);

    // Verify ETag / 304 on artwork if observed during cold reload.
    let etagProbe = null;
    const artReq = reqs.find((r) => r.url.includes('cast-control/artwork') && r.etag);
    if (artReq) {
      etagProbe = await cdp.eval(`(async () => {
        const r = await fetch(${JSON.stringify(artReq.url)}, { headers: { 'If-None-Match': ${JSON.stringify(artReq.etag)} } });
        return { status: r.status, cacheControl: r.headers.get('cache-control'), etag: r.headers.get('etag') };
      })()`);
    }

    await cdp.send('Network.setCacheDisabled', { cacheDisabled: false });

    const summary = { s0Info, s1Info, nightCheck, reqs, etagProbe };
    await writeFile(outPaths.summary, JSON.stringify(summary, null, 2));
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } finally {
    cdp.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
