#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$SCRIPT_DIR/check-legacy-css.sh"

T=""
cleanup() {
    if [ -n "$T" ]; then
        rm -rf "$T"
    fi
}
trap cleanup EXIT

new_repo() {
    cleanup
    T=$(mktemp -d)
    mkdir -p "$T/scripts/lib" "$T/web/ui/src" "$T/web/templates" "$T/internal/pkg"
    cp "$SRC" "$T/scripts/check-legacy-css.sh"
    chmod +x "$T/scripts/check-legacy-css.sh"
    cp "$SCRIPT_DIR/lib/check-css-guard.awk" \
       "$SCRIPT_DIR/lib/check-html-guard.awk" \
       "$SCRIPT_DIR/lib/check-tsx-style-guard.awk" \
       "$T/scripts/lib/"
    cat > "$T/web/ui/src/index.css" <<'EOF'
@import "tailwindcss";
@import "@azylman/aerial-ui/theme.css";
@import "@azylman/aerial-ui/fonts.css";
EOF
    cat > "$T/web/ui/index.html" <<'EOF'
<!doctype html>
<html lang="en">
  <head>
    <meta name="theme-color" content="#171324" />
  </head>
  <body><div id="root"></div></body>
</html>
EOF
    cat > "$T/web/templates/display_react.html" <<'EOF'
<!DOCTYPE html>
<html lang="en">
  <head>
    <meta name="theme-color" content="#ebe5da">
  </head>
  <body><div id="root"></div></body>
</html>
EOF
    cat > "$T/web/ui/src/App.tsx" <<'EOF'
export function App() {
  return <div className="rounded-xl rounded-[inherit] rounded-t-[inherit] w-[120px]" style={{ top: '10px', '--cf-cols': 3 } as React.CSSProperties}>ok</div>;
}
EOF
    cat > "$T/internal/pkg/clean.go" <<'EOF'
package pkg
const HTML = `<div class="ok">hello</div>`
EOF
}

run() { "$T/scripts/check-legacy-css.sh" >/dev/null 2>&1; }

expect_pass() {
    local label="$1"
    if ! run; then
        echo "FAIL (expected pass): $label" >&2
        "$T/scripts/check-legacy-css.sh" >&2 || true
        exit 1
    fi
}

expect_fail() {
    local label="$1"
    if run; then
        echo "FAIL (expected fail): $label" >&2
        exit 1
    fi
}

# Baseline valid fixture (includes rounded-[inherit], layout w-[120px], runtime top & --cf-cols)
new_repo
expect_pass "baseline valid repo"

# --- CSS guard fixtures ---
new_repo
echo 'a { display: block; }' > "$T/web/ui/src/extra.css"
expect_fail "extra CSS file under web/ui/src/"

new_repo
mkdir -p "$T/web/ui/src/widgets/foo"
echo 'a { display: block; }' > "$T/web/ui/src/widgets/foo/foo.css"
expect_fail "nested CSS file under web/ui/src/"

new_repo
printf '@import "tailwindcss/theme.css";\n' > "$T/web/ui/src/index.css"
expect_fail "missing @import \"tailwindcss\";"

new_repo
cat >> "$T/web/ui/src/index.css" <<'EOF'
.foo { display: block !important; }
EOF
expect_fail "CSS !important"

new_repo
cat >> "$T/web/ui/src/index.css" <<'EOF'
@media (prefers-reduced-motion: reduce) {
  .foo { transition: none !important; }
}
EOF
expect_fail "CSS !important even inside prefers-reduced-motion"

new_repo
cat >> "$T/web/ui/src/index.css" <<'EOF'
:root { --custom-token: 4px; }
EOF
expect_fail "CSS custom --* declaration"

new_repo
cat >> "$T/web/ui/src/index.css" <<'EOF'
.foo { color: #123456; }
EOF
expect_fail "CSS hex color literal"

new_repo
cat >> "$T/web/ui/src/index.css" <<'EOF'
.foo { color: rgba(10, 20, 30, 0.5); }
EOF
expect_fail "CSS rgba() color literal"

new_repo
cat >> "$T/web/ui/src/index.css" <<'EOF'
.foo { color: oklch(0.7 0.2 120); }
EOF
expect_fail "CSS oklch() color literal"

new_repo
cat >> "$T/web/ui/src/index.css" <<'EOF'
.foo { color: lab(50% 20 -30); }
EOF
expect_fail "CSS lab() color literal"

new_repo
cat >> "$T/web/ui/src/index.css" <<'EOF'
.ae-button { padding: 4px; }
EOF
expect_fail "CSS .ae-* override"

new_repo
cat >> "$T/web/ui/src/index.css" <<'EOF'
.foo { color: var(--mm-accent); }
EOF
expect_fail "CSS legacy var(--mm-*)"

new_repo
cat >> "$T/web/ui/src/index.css" <<'EOF'
body { background-image: radial-gradient(circle, var(--ae-accent), transparent); }
EOF
expect_fail "CSS redundant body ambient gradient"

# --- HTML guard fixtures ---
new_repo
cat > "$T/web/ui/index.html" <<'EOF'
<html><head><link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet"></head><body></body></html>
EOF
expect_fail "HTML fonts.googleapis.com"

new_repo
cat > "$T/web/templates/display_react.html" <<'EOF'
<html><head><link href="https://fonts.gstatic.com" rel="preconnect"></head><body></body></html>
EOF
expect_fail "HTML fonts.gstatic.com"

for disallowed in "#211c30" "#181825" "#f8fafc" "#3b364c" "#f8f5ee" "#000000" "#ffffff" "#123456" "black" ""; do
    new_repo
    cat > "$T/web/templates/display_react.html" <<EOF
<html><head><meta name="theme-color" content="${disallowed}"></head><body></body></html>
EOF
    expect_fail "HTML disallowed theme-color '${disallowed}'"
done

new_repo
cat > "$T/web/templates/display_react.html" <<'EOF'
<html><head><meta name="theme-color"></head><body></body></html>
EOF
expect_fail "HTML theme-color missing content attribute"

new_repo
cat > "$T/web/templates/display_react.html" <<'EOF'
<html><head><meta name="theme-color" content="{{ if eq .Theme "night" }}#171324{{ else }}#ebe5da{{ end }}"></head><body></body></html>
EOF
expect_pass "HTML theme-color Go template with allowlisted values"

new_repo
cat > "$T/web/templates/display_react.html" <<'EOF'
<html><head><meta content="#EBE5DA" name="theme-color" /></head><body></body></html>
EOF
expect_pass "HTML theme-color case-insensitive allowlist with reversed attributes"

new_repo
cat > "$T/web/templates/display_react.html" <<'EOF'
<html><head><meta name="theme-color" content="{{ if eq .Theme "night" }}#171324{{ else }}#ffffff{{ end }}"></head><body></body></html>
EOF
expect_fail "HTML theme-color Go template with disallowed branch"

new_repo
cat > "$T/web/templates/display_react.html" <<'EOF'
<html><head><meta name="theme-color" content="{{ .ThemeColor }}"></head><body></body></html>
EOF
expect_fail "HTML theme-color Go template with dynamic expression"

new_repo
cat > "$T/web/templates/display_react.html" <<'EOF'
<html><head></head><body class="ae-ambient-backdrop"></body></html>
EOF
expect_fail "HTML ae-ambient-backdrop on body"

# Commented-out HTML tags should pass
new_repo
cat > "$T/web/ui/index.html" <<'EOF'
<html><head><!-- https://fonts.googleapis.com #211c30 --></head><body></body></html>
EOF
expect_pass "HTML comment ignored"

# --- TSX/TS guard fixtures ---
new_repo
cat > "$T/web/ui/src/Bad.tsx" <<'EOF'
export const Bad = () => <svg><path fill="#ff00aa" d="M0 0h10v10H0z" /></svg>;
EOF
expect_fail "TSX raw hex color in SVG"

new_repo
cat > "$T/web/ui/src/Bad.tsx" <<'EOF'
export const Bad = () => <div className="bg-[rgba(255,0,0,0.5)]" />;
EOF
expect_fail "TSX rgba() color literal"

new_repo
cat > "$T/web/ui/src/Bad.tsx" <<'EOF'
export const Bad = () => <div className="text-[oklch(0.7_0.2_120)]" />;
EOF
expect_fail "TSX oklch() color literal"

new_repo
cat > "$T/web/ui/src/Bad.tsx" <<'EOF'
export const Bad = () => <div className="font-['Inter',sans-serif]" />;
EOF
expect_fail "TSX hardcoded font-['...']"

new_repo
cat > "$T/web/ui/src/Bad.tsx" <<'EOF'
export const Bad = () => <div className='font-["Roboto"]' />;
EOF
expect_fail "TSX hardcoded font-[\"...\"]"

new_repo
cat > "$T/web/ui/src/Bad.tsx" <<'EOF'
export const Bad = () => <div style={{ '--x': 'var(--mm-accent)' } as React.CSSProperties} />;
EOF
expect_fail "TSX legacy var(--mm-*)"

new_repo
cat > "$T/web/ui/src/Bad.tsx" <<'EOF'
export const Bad = () => <div style={{ backgroundColor: 'var(--ae-canvas)' }} />;
EOF
expect_fail "TSX inline style visual property backgroundColor"

new_repo
cat > "$T/web/ui/src/Bad.tsx" <<'EOF'
export const Bad = () => <div style={{ boxShadow: 'none' }} />;
EOF
expect_fail "TSX inline style visual property boxShadow"

new_repo
cat > "$T/web/ui/src/Bad.tsx" <<'EOF'
export const Bad = () => <div className="rounded-[12px]" />;
EOF
expect_fail "TSX arbitrary rounded-[12px]"

new_repo
cat > "$T/web/ui/src/Bad.tsx" <<'EOF'
export const Bad = () => <div className="rounded-t-[8px]" />;
EOF
expect_fail "TSX arbitrary directional rounded-t-[8px]"

new_repo
cat > "$T/web/ui/src/Bad.tsx" <<'EOF'
export const Bad = () => <div className="rounded-[var(--ae-radius-xl)]" />;
EOF
expect_fail "TSX arbitrary rounded-[var(--ae-radius-xl)]"

new_repo
cat > "$T/web/ui/src/Bad.tsx" <<'EOF'
export const Bad = () => <div className="bg-emerald-400" />;
EOF
expect_fail "TSX raw Tailwind palette bg-emerald-400"

new_repo
cat > "$T/web/ui/src/Bad.tsx" <<'EOF'
export const Bad = () => <div className="bg-pink-400/15 dark:text-pink-300" />;
EOF
expect_fail "TSX raw Tailwind palette bg-pink-400/15"

new_repo
cat > "$T/web/ui/src/Bad.tsx" <<'EOF'
export const Bad = () => <div className="from-amber-400/10 bg-orange-700" />;
EOF
expect_fail "TSX raw Tailwind palette gradient/bg"

new_repo
cat > "$T/web/ui/src/Bad.tsx" <<'EOF'
export const Bad = () => <div className="shadow-[0_0_6px_var(--color-emerald-400)]" />;
EOF
expect_fail "TSX raw Tailwind palette var(--color-emerald-400)"

for prop in color background backgroundColor borderColor boxShadow fill stroke fontFamily; do
    new_repo
    cat > "$T/web/ui/src/Bad.tsx" <<EOF
export function mutate(el: HTMLElement) { el.style.${prop} = 'inherit'; }
EOF
    expect_fail "TSX imperative DOM style mutation .style.${prop}"
done

new_repo
cat > "$T/web/ui/src/Bad.tsx" <<'EOF'
export function mutate(el?: HTMLElement) { if (el) el?.style.color = 'inherit'; }
EOF
expect_fail "TSX optional-chaining DOM style mutation ?.style.color"

new_repo
cat > "$T/web/ui/src/Good.tsx" <<'EOF'
// comment mentioning #171324, #803, rgba(1,2,3,0.4), rounded-[12px], bg-emerald-400, el.style.color
export const Good = () => (
  <div className="rounded-xl rounded-[inherit] rounded-tl-[inherit] grid-cols-[1fr_2fr] min-h-[48px] bg-ok bg-accent-soft text-accent bg-warn text-accent-fg shadow-[0_0_6px_var(--ae-ok)] bg-[rgb(var(--ae-canvas-rgb)/0.8)]" style={{ width: '50%', '--cf-dot-color': 'var(--ae-accent)' } as React.CSSProperties}>
    <span>#12345</span>
  </div>
);
export function move(el: HTMLElement) {
  el.style.top = '10px';
  el.style.transform = 'scale(1)';
}
EOF
expect_pass "TSX comments, semantic tokens, layout mutations, rounded-[inherit], and --* vars pass"

new_repo
cat > "$T/web/ui/src/Bad.test.tsx" <<'EOF'
export const testColor = '#ff0000';
export const testClass = 'rounded-[12px]';
EOF
expect_pass "TSX test files excluded"

# --- Go guard fixtures ---
new_repo
cat > "$T/internal/pkg/bad_style.go" <<'EOF'
package pkg
const HTML = `<style>.foo { color: red; }</style>`
EOF
expect_fail "Go file with <style> block"

new_repo
cat > "$T/internal/pkg/bad_inline.go" <<'EOF'
package pkg
const HTML = "<div style=\"color: red\">hi</div>"
EOF
expect_fail "Go file with inline CSS rule"

new_repo
cat > "$T/internal/pkg/bad_inline_hyphen.go" <<'EOF'
package pkg
const HTML = "<div style=\"background-color: red\">hi</div>"
EOF
expect_fail "Go file with hyphenated inline CSS rule"

new_repo
cat > "$T/internal/pkg/bad_inline_any.go" <<'EOF'
package pkg
const HTML = "<div style=\"display: block;\">hi</div>"
EOF
expect_fail "Go file with any inline style attribute"

new_repo
cat > "$T/internal/pkg/bad_inline_single.go" <<'EOF'
package pkg
const HTML = `<div style='width: 100%'>hi</div>`
EOF
expect_fail "Go file with single-quoted inline style attribute"

new_repo
cat > "$T/internal/pkg/bad_fill_hex.go" <<'EOF'
package pkg
const SVG = `<circle fill="#f59e0b"/>`
EOF
expect_fail "Go file with raw hex in fill attribute"

new_repo
cat > "$T/internal/pkg/bad_stroke_hex.go" <<'EOF'
package pkg
const SVG = "<line stroke=\"#3b9edd\"/>"
EOF
expect_fail "Go file with raw hex in escaped stroke attribute"

new_repo
cat > "$T/internal/pkg/bad_stop_color_hex.go" <<'EOF'
package pkg
const SVG = `<stop stop-color="#ff6f59"/>`
EOF
expect_fail "Go file with raw hex in stop-color attribute"

new_repo
cat > "$T/internal/pkg/bad_mm_var.go" <<'EOF'
package pkg
const SVG = `<path stroke="var(--mm-coral)"/>`
EOF
expect_fail "Go file with legacy --mm-* variable"

new_repo
cat > "$T/internal/pkg/bad_hud_var.go" <<'EOF'
package pkg
const SVG = `<path fill="var(--hud-bg)"/>`
EOF
expect_fail "Go file with legacy --hud-* variable"

new_repo
cat > "$T/internal/pkg/good_svg.go" <<'EOF'
package pkg
const SVG = `<svg width="100%" height="100%" overflow="visible"><text fill="var(--ae-info)" pointer-events="none">ok</text></svg>`
EOF
expect_pass "Go file with semantic SVG tokens and presentation attributes"

new_repo
cat > "$T/internal/pkg/bad_test.go" <<'EOF'
package pkg
const HTML = `<style>.foo { color: red; }</style>`
EOF
expect_pass "Go test file excluded"

echo "PASS"
