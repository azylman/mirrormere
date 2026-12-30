#!/usr/bin/env bash
# Deterministic design-system CSS, HTML, TSX, and Go guard powered by aerial-ui-lint.
# Automatically checks web/static/ui/app.css when present unless --source-only or --dist is passed.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

LINT_ARGS=(--root "$REPO_ROOT")
SOURCE_ONLY=0
HAS_DIST=0
FORWARD_ARGS=()

while [ $# -gt 0 ]; do
  case "$1" in
    --source-only)
      SOURCE_ONLY=1
      shift
      ;;
    --dist)
      HAS_DIST=1
      FORWARD_ARGS+=("$1")
      shift
      if [ $# -gt 0 ]; then
        FORWARD_ARGS+=("$1")
        shift
      fi
      ;;
    --dist=*)
      HAS_DIST=1
      FORWARD_ARGS+=("$1")
      shift
      ;;
    *)
      FORWARD_ARGS+=("$1")
      shift
      ;;
  esac
done

# Include compiled CSS bundle for the dist gate when present (unless --source-only or --dist was given).
if [ "$SOURCE_ONLY" -eq 0 ] && [ "$HAS_DIST" -eq 0 ] && [ -f "$REPO_ROOT/web/static/ui/app.css" ]; then
  LINT_ARGS+=(--dist "$REPO_ROOT/web/static/ui/app.css")
fi

# 1. Explicit binary override (used by CI or local test harnesses).
if [ -n "${AERIAL_UI_LINT_BIN:-}" ]; then
  if [ -x "$AERIAL_UI_LINT_BIN" ]; then
    exec "$AERIAL_UI_LINT_BIN" "${LINT_ARGS[@]}" ${FORWARD_ARGS[@]+"${FORWARD_ARGS[@]}"}
  fi
  echo "🚨 [Mirrormere Style Guard] AERIAL_UI_LINT_BIN is not executable: $AERIAL_UI_LINT_BIN" >&2
  exit 1
fi

# 2. Workspace-installed @azylman/aerial-ui CLI binary.
LOCAL_BIN="$REPO_ROOT/web/ui/node_modules/.bin/aerial-ui-lint"
if [ -x "$LOCAL_BIN" ]; then
  exec "$LOCAL_BIN" "${LINT_ARGS[@]}" ${FORWARD_ARGS[@]+"${FORWARD_ARGS[@]}"}
fi

# 3. Globally installed aerial-ui-lint binary.
if command -v aerial-ui-lint >/dev/null 2>&1; then
  exec aerial-ui-lint "${LINT_ARGS[@]}" ${FORWARD_ARGS[@]+"${FORWARD_ARGS[@]}"}
fi

echo "🚨 [Mirrormere Style Guard] aerial-ui-lint is not available (run 'npm ci' in web/ui, set AERIAL_UI_LINT_BIN, or install @azylman/aerial-ui)." >&2
exit 1
