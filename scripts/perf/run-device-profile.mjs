#!/usr/bin/env node
/**
 * run-device-profile.mjs - zero-mutation ADB port-forward wrapper for Mirrormere device profiling.
 *
 * Attaches to an Android Chrome TWA's live `localabstract:chrome_devtools_remote` socket,
 * runs `scripts/perf/profile-device.mjs`, and removes the ADB forward on exit or signal.
 * Never invokes package-mutating or app-lifecycle ADB commands.
 *
 * Usage:
 *   node scripts/perf/run-device-profile.mjs [--port 19222] [--out <path>] [--rounds <n>]
 *     [--url-match <substr>] [--serial <id>] [--adb <path>] [--socket chrome_devtools_remote]
 *     [--dry-run]
 *
 * Zero npm dependencies; uses Node's built-in child_process, os, and url modules.
 */
import { execFile, spawn } from 'node:child_process';
import { constants as osConstants } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { DEFAULT_CDP_PORT } from './cdp.mjs';

export { DEFAULT_CDP_PORT };

export const DEFAULT_SOCKET = 'chrome_devtools_remote';

const PROFILE_SCRIPT_PATH = fileURLToPath(new URL('./profile-device.mjs', import.meta.url));
const SOCKET_NAME_RE = /^[a-zA-Z0-9._-]+$/;
const defaultExecFile = promisify(execFile);

export class UsageError extends Error {}

function parsePositiveInt(raw, label, { max = Infinity } = {}) {
  if (!/^\d+$/.test(raw)) {
    const range = max === Infinity ? 'a positive integer' : `an integer between 1 and ${max}`;
    throw new UsageError(`${label} must be ${range} (got ${raw})`);
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    const range = max === Infinity ? 'a positive integer' : `an integer between 1 and ${max}`;
    throw new UsageError(`${label} must be ${range} (got ${raw})`);
  }
  return n;
}

function requireNonEmpty(value, flag) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new UsageError(`${flag} must be a non-empty string`);
  }
  return value;
}

function validateSocketName(socket) {
  if (typeof socket !== 'string' || !SOCKET_NAME_RE.test(socket)) {
    throw new UsageError(`--socket must match ${SOCKET_NAME_RE} (got ${socket})`);
  }
  return socket;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildAdbArgs(serial, args) {
  return serial ? ['-s', serial, ...args] : [...args];
}

function buildProfilerArgs({ port = DEFAULT_CDP_PORT, out = null, rounds = null, urlMatch = null }) {
  const args = [PROFILE_SCRIPT_PATH, '--port', String(port)];
  if (out !== null && out !== undefined) args.push('--out', out);
  if (rounds !== null && rounds !== undefined) args.push('--rounds', String(rounds));
  if (urlMatch !== null && urlMatch !== undefined) args.push('--url-match', urlMatch);
  return args;
}

function formatCommand(bin, args) {
  const quote = (part) => (/[\s"'\\]/.test(part) ? JSON.stringify(part) : part);
  return [bin, ...args].map(quote).join(' ');
}

function signalExitCode(signal) {
  const num = osConstants.signals[signal];
  return typeof num === 'number' ? 128 + num : 1;
}

function resolveSerial(serial, env) {
  if (typeof serial === 'string' && serial.trim().length > 0) return serial;
  if (typeof env?.ANDROID_SERIAL === 'string' && env.ANDROID_SERIAL.trim().length > 0) {
    return env.ANDROID_SERIAL;
  }
  return null;
}

/**
 * Resolves the ADB binary path: explicit `opts.adb` -> `env.ADB` -> `'adb'`.
 */
export function resolveAdbBinary({ adb = null, env = process.env } = {}) {
  if (typeof adb === 'string' && adb.trim().length > 0) return adb;
  if (typeof env?.ADB === 'string' && env.ADB.trim().length > 0) return env.ADB;
  return 'adb';
}

/**
 * Parses CLI arguments for the ADB device profile wrapper.
 */
export function parseArgs(argv, { env = process.env } = {}) {
  const opts = {
    port: DEFAULT_CDP_PORT,
    out: null,
    rounds: null,
    urlMatch: null,
    serial: resolveSerial(null, env),
    adb: resolveAdbBinary({ env }),
    socket: DEFAULT_SOCKET,
    dryRun: false,
  };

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
        opts.out = requireNonEmpty(take(), '--out');
        break;
      case '--rounds':
        opts.rounds = parsePositiveInt(take(), '--rounds');
        break;
      case '--url-match':
        opts.urlMatch = take();
        break;
      case '--serial':
        opts.serial = requireNonEmpty(take(), '--serial');
        break;
      case '--adb':
        opts.adb = requireNonEmpty(take(), '--adb');
        break;
      case '--socket':
        opts.socket = validateSocketName(take());
        break;
      case '--dry-run':
        opts.dryRun = true;
        break;
      default:
        throw new UsageError(`unknown argument ${arg}`);
    }
  }

  return opts;
}

/**
 * Verifies the target Android device is online and exposes the live abstract CDP socket.
 * Read-only: only runs `adb get-state` and `adb shell grep -a <socket> /proc/net/unix`.
 */
export async function checkDeviceAndSocket({
  adb = null,
  serial = null,
  socket = DEFAULT_SOCKET,
  env = process.env,
  execFileImpl = defaultExecFile,
} = {}) {
  const adbBin = resolveAdbBinary({ adb, env });
  const targetSerial = resolveSerial(serial, env);
  const safeSocket = validateSocketName(socket);
  const deviceLabel = targetSerial ? `device "${targetSerial}"` : 'ADB device';

  let stateResult;
  try {
    stateResult = await execFileImpl(adbBin, buildAdbArgs(targetSerial, ['get-state']), {
      encoding: 'utf8',
      env,
    });
  } catch (err) {
    const detail = (err?.stderr || err?.message || String(err)).trim();
    throw new Error(`${deviceLabel} is not online (adb get-state failed: ${detail})`, { cause: err });
  }

  const state = (stateResult?.stdout ?? '').trim();
  if (state !== 'device') {
    throw new Error(`${deviceLabel} is not online (expected state "device", got "${state || 'empty'}")`);
  }

  let socketResult;
  try {
    socketResult = await execFileImpl(
      adbBin,
      buildAdbArgs(targetSerial, ['shell', 'grep', '-a', safeSocket, '/proc/net/unix']),
      { encoding: 'utf8', env },
    );
  } catch (err) {
    const detail = (err?.stderr || err?.message || '').trim();
    throw new Error(
      `Live CDP socket "${safeSocket}" was not found on ${deviceLabel}. Chrome TWA / remote debugging is not active; ensure the app is running with remote debugging enabled and retry.${detail ? ` (${detail})` : ''}`,
      { cause: err },
    );
  }

  const socketPattern = new RegExp(`(?:^|[\\s@])${escapeRegExp(safeSocket)}(?:\\s|$)`);
  const matched = (socketResult?.stdout ?? '')
    .split(/\r?\n/)
    .some((line) => socketPattern.test(line.trim()));
  if (!matched) {
    throw new Error(
      `Live CDP socket "${safeSocket}" was not found on ${deviceLabel}. Chrome TWA / remote debugging is not active; ensure the app is running with remote debugging enabled and retry.`,
    );
  }

  return { state, socket: safeSocket, serial: targetSerial, adb: adbBin };
}

/**
 * Attaches an ADB port forward to the device's live abstract CDP socket, runs `profile-device.mjs`,
 * and guarantees `adb forward --remove` runs on exit, error, or SIGINT/SIGTERM.
 */
export async function runDeviceProfile({
  port = DEFAULT_CDP_PORT,
  out = null,
  rounds = null,
  urlMatch = null,
  serial = null,
  adb = null,
  socket = DEFAULT_SOCKET,
  dryRun = false,
  env = process.env,
  execFileImpl = defaultExecFile,
  spawnImpl = spawn,
  stdout = process.stdout,
  stderr = process.stderr,
  signalTarget = process,
} = {}) {
  const adbBin = resolveAdbBinary({ adb, env });
  const targetSerial = resolveSerial(serial, env);
  const safeSocket = validateSocketName(socket);
  const getStateArgs = buildAdbArgs(targetSerial, ['get-state']);
  const grepSocketArgs = buildAdbArgs(targetSerial, ['shell', 'grep', '-a', safeSocket, '/proc/net/unix']);
  const forwardArgs = buildAdbArgs(targetSerial, ['forward', `tcp:${port}`, `localabstract:${safeSocket}`]);
  const removeArgs = buildAdbArgs(targetSerial, ['forward', '--remove', `tcp:${port}`]);
  const profilerArgs = buildProfilerArgs({ port, out, rounds, urlMatch });

  const commands = {
    getState: [adbBin, ...getStateArgs],
    grepSocket: [adbBin, ...grepSocketArgs],
    forward: [adbBin, ...forwardArgs],
    profile: [process.execPath, ...profilerArgs],
    removeForward: [adbBin, ...removeArgs],
  };

  if (dryRun) {
    stdout?.write(`${formatCommand(adbBin, getStateArgs)}\n`);
    stdout?.write(`${formatCommand(adbBin, grepSocketArgs)}\n`);
    stdout?.write(`${formatCommand(adbBin, forwardArgs)}\n`);
    stdout?.write(`${formatCommand(process.execPath, profilerArgs)}\n`);
    stdout?.write(`${formatCommand(adbBin, removeArgs)}\n`);
    return {
      dryRun: true,
      exitCode: 0,
      signal: null,
      adb: adbBin,
      serial: targetSerial,
      socket: safeSocket,
      port,
      commands,
    };
  }

  await checkDeviceAndSocket({
    adb: adbBin,
    serial: targetSerial,
    socket: safeSocket,
    env,
    execFileImpl,
  });

  let forwarded = false;
  let child = null;
  let pendingSignal = null;
  let cleanupPromise = null;

  const removeForward = () => {
    if (!forwarded) return Promise.resolve();
    if (!cleanupPromise) {
      cleanupPromise = (async () => {
        try {
          await execFileImpl(adbBin, removeArgs, { encoding: 'utf8', env });
        } catch (err) {
          const detail = (err?.stderr || err?.message || String(err)).trim();
          stderr?.write(`[warn] failed to remove ADB forward tcp:${port}: ${detail}\n`);
        } finally {
          forwarded = false;
        }
      })();
    }
    return cleanupPromise;
  };

  const onSignal = (sig) => {
    pendingSignal = sig;
    try {
      child?.kill(sig);
    } catch {}
    if (forwarded) void removeForward();
  };
  const onSigint = () => onSignal('SIGINT');
  const onSigterm = () => onSignal('SIGTERM');

  signalTarget?.on?.('SIGINT', onSigint);
  signalTarget?.on?.('SIGTERM', onSigterm);

  try {
    await execFileImpl(adbBin, forwardArgs, { encoding: 'utf8', env });
    forwarded = true;

    if (pendingSignal) {
      return {
        exitCode: null,
        signal: pendingSignal,
        adb: adbBin,
        serial: targetSerial,
        socket: safeSocket,
        port,
      };
    }

    child = spawnImpl(process.execPath, profilerArgs, { stdio: 'inherit', env });
    const { code, signal } = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (exitCode, exitSignal) => {
        resolve({ code: exitCode, signal: exitSignal });
      });
    });

    if (pendingSignal || signal) {
      return {
        exitCode: null,
        signal: pendingSignal || signal,
        adb: adbBin,
        serial: targetSerial,
        socket: safeSocket,
        port,
      };
    }
    if (code !== 0) {
      const err = new Error(`profile-device.mjs exited with code ${code ?? 'unknown'}`);
      err.exitCode = code ?? 1;
      throw err;
    }

    return { exitCode: 0, signal: null, adb: adbBin, serial: targetSerial, socket: safeSocket, port };
  } finally {
    signalTarget?.off?.('SIGINT', onSigint);
    signalTarget?.off?.('SIGTERM', onSigterm);
    await removeForward();
  }
}

const USAGE = `usage: node scripts/perf/run-device-profile.mjs [--port ${DEFAULT_CDP_PORT}] [--out <path>] [--rounds <n>] [--url-match <substr>] [--serial <id>] [--adb <path>] [--socket ${DEFAULT_SOCKET}] [--dry-run]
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

  try {
    const result = await runDeviceProfile(opts);
    if (result.signal) {
      process.exit(signalExitCode(result.signal));
    }
  } catch (err) {
    process.stderr.write(`${err?.message || String(err)}\n`);
    process.exit(typeof err?.exitCode === 'number' ? err.exitCode : 1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
