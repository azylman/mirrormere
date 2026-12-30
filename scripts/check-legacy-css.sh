#!/usr/bin/env bash
# Deterministic design-system CSS, HTML, TSX, and Go guard powered by aerial-ui-lint.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

LINT_ARGS=(--root "$REPO_ROOT")

# Include compiled CSS bundle for the dist gate when present.
if [ -f "$REPO_ROOT/web/static/ui/app.css" ]; then
  LINT_ARGS+=(--dist "$REPO_ROOT/web/static/ui/app.css")
fi

# 1. Explicit binary override (used by CI or local test harnesses).
if [ -n "${AERIAL_UI_LINT_BIN:-}" ]; then
  if [ -x "$AERIAL_UI_LINT_BIN" ]; then
    exec "$AERIAL_UI_LINT_BIN" "${LINT_ARGS[@]}" "$@"
  fi
  echo "🚨 [Mirrormere Style Guard] AERIAL_UI_LINT_BIN is not executable: $AERIAL_UI_LINT_BIN" >&2
  exit 1
fi

# 2. Workspace-installed @azylman/aerial-ui CLI binary.
LOCAL_BIN="$REPO_ROOT/web/ui/node_modules/.bin/aerial-ui-lint"
if [ -x "$LOCAL_BIN" ]; then
  exec "$LOCAL_BIN" "${LINT_ARGS[@]}" "$@"
fi

# 3. Globally installed aerial-ui-lint binary.
if command -v aerial-ui-lint >/dev/null 2>&1; then
  exec aerial-ui-lint "${LINT_ARGS[@]}" "$@"
fi

echo "🚨 [Mirrormere Style Guard] aerial-ui-lint is not available (run 'npm ci' in web/ui, set AERIAL_UI_LINT_BIN, or install @azylman/aerial-ui)." >&2
exit 1
