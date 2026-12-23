# AGENTS.md

Mirrormere is a local-first smart wall display framework: a Go core server
(`cmd/server`) that aggregates calendar, weather, tasks and smart-home data and
serves it to touch-kiosk and e-ink display profiles, plus a LAN voice pipeline
(edge mic -> STT -> brain -> TTS) coordinated by the hub in `internal/voice`.
See `README.md` for the product overview.

## Build and test

- Build: `make build` (writes `bin/server`). Run: `make run`.
- Tests: `make test` (`go test -v ./...`). For a quick loop use a package, e.g.
  `go test ./internal/voice/... ./internal/config/...`.
- Pre-flight (canonical agent & developer gate): always stage all modified and newly created files first, then run from the repository root:
  `git add -A && sh scripts/verify.sh --staged`
  Staging (`git add -A`) is required so untracked files (such as newly extracted components or packages) are included in path-scoped checks. (`make verify` runs `sh scripts/verify.sh --full` across the entire repo; unrecognized flags fall back to `--staged`.)
  `scripts/verify.sh` runs:
  1. **Hygiene & structure guards**: UTF-8 BOM check, `gofmt`, no imperative DDL, and `web/ui/` per-widget CSS co-location.
  2. **Go static analysis & coverage** (when `.go` or Go config files are staged): ratcheted `code-health` limits (aerial's tool, pinned by commit in `scripts/verify.sh` and CI, configured by `.code-health-config.json`) (`max-lines` and cyclomatic complexity against `.code-health-baseline.json`, scoped to modified Go packages), `golangci-lint` (scoped to modified Go packages), and the 95.0% Go coverage floor (`scripts/check-coverage.sh`, scoped to modified Go packages in `--staged`). Whole-module dual-pass `deadcode` (`deadcode <main-entrypoints>` without `-test` plus `deadcode -test ./...`, auto-installed via `go install` when missing) is skipped in `--staged` and runs strictly in `--full` (`make verify`) and CI. Also runs scoped template/manifest Go tests (`./web` and `./internal/server` when `web/templates/` or `web/static/` outside `web/ui/` are staged; `./internal/render`, `./internal/server`, and `./internal/widget` when `widgets/` files are staged).
  3. **React UI (`web/ui/`)** (when `web/ui/` files are staged): automatically runs `npm ci` (if `node_modules` is missing) followed by `eslint` on the staged `web/ui/` `.ts`/`.tsx`/`.js` files (or full `npm run lint` when `eslint.config.js`/`package.json` changes), `npm run deadcode` and `npm run typecheck` (skipped when only CSS/asset files are staged unless `knip.json`/`tsconfig.json`/`vite.config.ts`/`package.json`/`scripts/verify.sh` changes), `vitest related` with coverage scoped to the touched `web/ui/src/` directories evaluated against a staged quality floor (85% statements, 75% branches, 70% functions, 85% lines; full `npm run test:coverage` with global 95/90/95/95 thresholds runs in `--full`/CI and whenever `vite.config.ts`/`tsconfig.json`/`package.json`/`scripts/verify.sh` changes), and `npm run build` inside a `(cd web/ui && ...)` subshell in `--full`/CI and whenever `web/ui/` `.css`, `index.html`, `vite.config.ts`, `tsconfig.json`, `package.json`, or `scripts/verify.sh` is staged.
  4. **Node & Python suites** (scoped to touched paths): Node tests (scoped to modified `scripts/perf/` and `sidecars/eink-renderer/test`) and Python suites (`sidecars/voice-fingerprinter`, `client/eink-node`, `client/ear`, `client/remote`, `client/ember`, `deploy/ical-bridge`).
- CI (`.github/workflows/ci.yml`) runs parallel path-scoped jobs (`changes`, `verify`, `lint`, `ui`, `verify-gate`) on pull requests to `main`, with failure remediation logs directing agents to run `git add -A && sh scripts/verify.sh --staged` from the repository root.

## Contributing

- **Fork-based Pull Request workflow**: Direct pushes to `main` are blocked by branch protection, and external contributors or agents without write access to `azylman/mirrormere` must push branches to their own fork and open a pull request from `<your-fork>:<branch>` targeting `azylman/mirrormere` `main`.
- **Branch from latest upstream `main`**: Before creating a branch, always fetch the latest `main` from `azylman/mirrormere` (e.g. `git fetch upstream main && git checkout -b <branch> upstream/main`, or sync your fork's `main` to upstream `main` first) rather than branching off a stale fork `main`.
- **Focused diffs & local verification**: Keep changes tightly scoped to the pull request objective without rewriting or reformatting unrelated code in touched files, and always run `git add -A && sh scripts/verify.sh --staged` from the repository root before committing or pushing updates to a pull request branch.

## Where things live

- `cmd/server/` - the server entrypoint (config load, 5s content-hash polling, and SIGHUP reload).
- `internal/` - the core packages: `config`, `voice` (hub, coordinator, metrics),
  `server` (HTTP handlers), `api` (HTTP DTO types), `widget`, `render`, `layout`,
  `rotation`, `provider`, `display`, `kiosk`, `events`, `chatlog`, `tasks`, `video`, `audio`, `domain`.
- `sidecars/` - separately deployed helpers: `hass-proxy` (Go, shares the root module),
  `eink-renderer` (Node), and `voice-fingerprinter` (Python).
- `client/` - edge clients: `ear` voice daemon, `eink-node`, `remote` (Python), and `cast-watcher` (Go).
- `web/` - the kiosk front end (static assets and templates) and its Node tests.
- `widgets/` - widget manifests and assets, one directory per widget.
- `deploy/` - compose files, kiosk and e-ink setup, and `deploy/examples/config.yaml`.
- `api/schemas/*.json` - the SSE event payload schemas.
- `docs/decisions.md` - architectural decisions and invariants; read it before changing behavior.

## web/ui/ (React display shell)

`web/ui/` is the Vite + React 19 + TypeScript (strict) source for the React display shell, the only
display shell, served at `/display` (`?ui=react` is still accepted and ignored). Running `git add -A && sh scripts/verify.sh --staged`
from the repository root automatically executes the full `web/ui/` verification pipeline (`npm ci` when
`node_modules` is missing, per-widget CSS co-location check, `npm run lint`, `npm run deadcode`,
`npm run typecheck`, `npm run test:coverage`, and `npm run build`) inside a subshell whenever `web/ui/` files
are staged—do not `cd web/ui` without a subshell or chain redundant `npm run lint` commands outside
`verify.sh`. For interactive local development, use `(cd web/ui && npm run dev)` or `(cd web/ui && npm test)`
(Node version in `web/ui/.nvmrc`).
The build writes to `web/static/ui/` (`app.js`, `app.css`, fixed names, no hashes), which is git-ignored
and compiled automatically inside the multi-stage `Dockerfile` (`ui-builder` stage). Do not commit or
hand-edit `web/static/ui/`.

## Conventions that are easy to miss

- Configuration is one YAML file (`config.yaml`). There are no command-line flags and
  no environment-variable overrides; the only environment variables are secrets,
  referenced from the YAML through explicit `*_env` keys (`docs/decisions.md` section 3).
- Config and assets (`custom.css`, widget packages, and runtime web assets) auto-reload via a 5-second SHA-256 content-hash poll (supporting direct edits and atomic parent-directory symlink swaps) as well as on `SIGHUP`. A config that fails validation is rejected and the
  last-known-good config stays active (`internal/config/lkgc.go`), so add validation in
  `internal/config/config.go` for any new key, give it a getter with a default, and
  document it in `deploy/examples/config.yaml`.
- Keep the core repo generic: no personal names, hostnames, IP addresses or household-specific
  keywords in code, defaults, docs or examples. Deployment specifics belong in a user's
  own `config.yaml`. (Maintainer convention; it is not written down elsewhere in the repo.)
- The voice hub communicates with STT over Wyoming TCP (`tcp://` or `wyoming://`), and talks
  to brain, TTS and optional fast-path endpoints over HTTP; the URLs come from the `voice_hub` section of the config.
- Go tests are expected to stay above the 95% coverage floor; new code needs tests.
- `Dockerfile` uses a multi-stage build: `ui-builder` compiles `web/ui/` into `/app/web/static/ui/`,
  `builder` compiles `/app/server`, and the runtime stage packages `/app/server` plus `/app/web/`
  and `/app/widgets/`. Built-in widgets are baked directly into the image (`/app/widgets/`), while
  custom overrides (`/config`) remain volume-mounted.
