#!/usr/bin/env bash
# Deterministic zero-carve-out design-system style guard for Mirrormere.
# Enforces CSS, HTML, TSX/TS, and Go rules via scripts/lib/check-{css,html,tsx-style}-guard.awk.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

CSS_GUARD="$SCRIPT_DIR/lib/check-css-guard.awk"
HTML_GUARD="$SCRIPT_DIR/lib/check-html-guard.awk"
TSX_GUARD="$SCRIPT_DIR/lib/check-tsx-style-guard.awk"

failed=0

# 1. CSS guard (web/ui/src/)
if [ -d "web/ui/src" ]; then
    legacy_css=$(find web/ui/src -maxdepth 10 -type f -name '*.css' ! -path 'web/ui/src/index.css' 2>/dev/null || true)
    if [ -n "$legacy_css" ]; then
        echo "🚨 [Mirrormere Style Guard] Extra CSS files under web/ui/src/ are forbidden (consolidate into web/ui/src/index.css):" >&2
        while IFS= read -r css_file; do
            printf '   • %s\n' "$css_file" >&2
        done <<< "$legacy_css"
        failed=1
    fi
    if [ -f "web/ui/src/index.css" ]; then
        if ! grep -Eq '^@import "tailwindcss";' "web/ui/src/index.css"; then
            echo "🚨 [Mirrormere Style Guard] web/ui/src/index.css must contain @import \"tailwindcss\";." >&2
            failed=1
        fi
        if ! awk -v file="web/ui/src/index.css" -f "$CSS_GUARD" "web/ui/src/index.css"; then
            failed=1
        fi
    else
        echo "🚨 [Mirrormere Style Guard] Missing required entrypoint web/ui/src/index.css." >&2
        failed=1
    fi
fi

# 2. HTML guard (web/ui/index.html and web/templates/display_react.html)
for html in "web/ui/index.html" "web/templates/display_react.html"; do
    if [ -f "$html" ]; then
        if ! awk -v file="$html" -f "$HTML_GUARD" "$html"; then
            failed=1
        fi
    fi
done

# 3. TSX/TS guard (web/ui/src/**/*.{ts,tsx}, excluding *.test.* and *.stories.*)
if [ -d "web/ui/src" ]; then
    while IFS= read -r tsx; do
        [ -n "$tsx" ] || continue
        if ! awk -v file="$tsx" -f "$TSX_GUARD" "$tsx"; then
            failed=1
        fi
    done < <(find web/ui/src -maxdepth 10 -type f \( -name '*.ts' -o -name '*.tsx' \) ! -name '*.test.*' ! -name '*.stories.*' 2>/dev/null | sort)
fi

# 4. Go guard (all non-test *.go files)
while IFS= read -r gofile; do
    [ -n "$gofile" ] || continue
    if grep -niE '<style([[:space:]>]|$)' "$gofile" >/dev/null 2>&1; then
        echo "🚨 [Mirrormere Style Guard] $gofile: hand-written <style> block is forbidden in Go files:" >&2
        grep -niE '<style([[:space:]>]|$)' "$gofile" | sed 's/^/   • /' >&2
        failed=1
    fi
    if grep -niE '(^|[^a-zA-Z0-9_-])style[[:space:]]*=[[:space:]]*\\?["'\'']' "$gofile" >/dev/null 2>&1; then
        echo "🚨 [Mirrormere Style Guard] $gofile: inline style attribute is forbidden in Go files:" >&2
        grep -niE '(^|[^a-zA-Z0-9_-])style[[:space:]]*=[[:space:]]*\\?["'\'']' "$gofile" | sed 's/^/   • /' >&2
        failed=1
    fi
    if grep -niE '(fill|stroke|stop-color)[[:space:]]*=[[:space:]]*\\?["'\''][[:space:]]*#[0-9a-fA-F]{3,8}([^0-9a-fA-F]|$)' "$gofile" >/dev/null 2>&1; then
        echo "🚨 [Mirrormere Style Guard] $gofile: raw hex color in SVG fill/stroke/stop-color attribute is forbidden in Go files (use var(--ae-*) tokens):" >&2
        grep -niE '(fill|stroke|stop-color)[[:space:]]*=[[:space:]]*\\?["'\''][[:space:]]*#[0-9a-fA-F]{3,8}([^0-9a-fA-F]|$)' "$gofile" | sed 's/^/   • /' >&2
        failed=1
    fi
    if grep -niE '(--mm-|--hud-)[a-zA-Z0-9_-]*' "$gofile" >/dev/null 2>&1; then
        echo "🚨 [Mirrormere Style Guard] $gofile: legacy --mm-*/--hud-* CSS variable is forbidden in Go files (use canonical --ae-* tokens):" >&2
        grep -niE '(--mm-|--hud-)[a-zA-Z0-9_-]*' "$gofile" | sed 's/^/   • /' >&2
        failed=1
    fi
done < <(find . -maxdepth 8 -type f -name '*.go' ! -name '*_test.go' ! -path './vendor/*' ! -path './node_modules/*' ! -path './.git/*' 2>/dev/null | sort)

exit "$failed"
