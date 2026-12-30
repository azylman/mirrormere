function count_newlines(s,    n, p) {
    n = 0
    while ((p = index(s, "\n")) > 0) {
        n++
        s = substr(s, p + 1)
    }
    return n
}

function emit(line, msg) {
    printf "🚨 [Mirrormere Style Guard] %s:%d: %s\n", file, line, msg > "/dev/stderr"
    errors++
}

function is_hex_digit(c) {
    return (c ~ /^[0-9a-fA-F]$/)
}

function is_ident_char(c) {
    return (c ~ /^[a-zA-Z0-9_-]$/)
}

function check_color_literals(text,    len, i, c, prev, j, hlen, nextc, token, low, s, off, mstart, lead_len, fn_call, close_pos) {
    # 1. Raw hex colors (#rgb, #rgba, #rrggbb, #rrggbbaa)
    len = length(text)
    for (i = 1; i <= len; i++) {
        c = substr(text, i, 1)
        if (c == "#") {
            prev = (i > 1) ? substr(text, i - 1, 1) : ""
            if (prev != "" && is_ident_char(prev)) continue
            j = i + 1
            hlen = 0
            while (j <= len && is_hex_digit(substr(text, j, 1))) {
                hlen++
                j++
            }
            nextc = (j <= len) ? substr(text, j, 1) : ""
            if ((hlen == 3 || hlen == 4 || hlen == 6 || hlen == 8) && (nextc == "" || !is_ident_char(nextc))) {
                token = substr(text, i, hlen + 1)
                emit(1 + count_newlines(substr(text, 1, i - 1)),
                    "raw hex color literal \"" token "\" is forbidden in TSX/TS (use @azylman/aerial-ui tokens or .svg assets)")
                i = j - 1
            }
        }
    }

    # 2. Functional color literals with numeric arguments (rgb, rgba, hsl, hsla, oklch, oklab)
    low = tolower(text)
    s = low
    off = 0
    while (match(s, /(^|[^a-z0-9_-])(rgb|rgba|hsl|hsla|oklch|oklab)[ \t\r\n]*\([ \t\r\n]*([0-9]|\.[0-9])/)) {
        mstart = RSTART
        fn_call = substr(s, RSTART, RLENGTH)
        lead_len = 0
        if (substr(fn_call, 1, 1) ~ /[^a-z]/) {
            lead_len = 1
            fn_call = substr(fn_call, 2)
        }
        close_pos = index(substr(text, off + mstart + lead_len), ")")
        if (close_pos > 0) {
            fn_call = substr(text, off + mstart + lead_len, close_pos)
        } else {
            fn_call = substr(text, off + mstart + lead_len, RLENGTH - lead_len) "..."
        }
        gsub(/[ \t\r\n]+/, " ", fn_call)
        emit(1 + count_newlines(substr(low, 1, off + mstart + lead_len - 1)),
            "raw color function \"" fn_call "\" is forbidden in TSX/TS (use @azylman/aerial-ui tokens or .svg assets)")
        off += RSTART + RLENGTH - 1
        s = substr(s, RSTART + RLENGTH)
    }
}

function check_font_brackets(text,    s, off, tok) {
    s = text
    off = 0
    while (match(s, /(^|[^a-zA-Z0-9_-])font-\[["'][^\]]*\]/)) {
        tok = substr(s, RSTART, RLENGTH)
        gsub(/^[^f]+/, "", tok)
        emit(1 + count_newlines(substr(text, 1, off + RSTART - 1)),
            "hardcoded font stack \"" tok "\" is forbidden (use Tailwind font-sans / font-mono)")
        off += RSTART + RLENGTH - 1
        s = substr(s, RSTART + RLENGTH)
    }
}

function check_legacy_vars(text,    s, off, tok) {
    s = text
    off = 0
    while (match(s, /var\([ \t\r\n]*(--mm-|--hud-|--bg-base|--accent-primary|--text-primary)[a-zA-Z0-9_-]*/)) {
        tok = substr(s, RSTART, RLENGTH)
        emit(1 + count_newlines(substr(text, 1, off + RSTART - 1)),
            "legacy CSS variable reference \"" tok ")\" is forbidden (use canonical --ae-* tokens)")
        off += RSTART + RLENGTH - 1
        s = substr(s, RSTART + RLENGTH)
    }
}

function check_tailwind_palette(text,    s, off, mstart, tok) {
    # 1. Raw Tailwind palette color utilities (e.g. bg-emerald-400, from-pink-400/10, dark:text-pink-300)
    s = text
    off = 0
    while (match(s, /(^|[^a-zA-Z0-9_-])(bg|text|border(-[trblxyse])?|outline|ring(-offset)?|drop-shadow|inset-shadow|inset-ring|shadow|from|via|to|fill|stroke|accent|caret|decoration|divide|placeholder|text-shadow)-(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(50|100|200|300|400|500|600|700|800|900|950)([^a-zA-Z0-9_-]|$)/)) {
        mstart = RSTART
        tok = substr(s, RSTART, RLENGTH)
        if (substr(tok, 1, 1) ~ /[^a-zA-Z]/) {
            mstart++
            tok = substr(tok, 2)
        }
        if (substr(tok, length(tok), 1) ~ /[^0-9]/) {
            tok = substr(tok, 1, length(tok) - 1)
        }
        emit(1 + count_newlines(substr(text, 1, off + mstart - 1)),
            "raw Tailwind palette utility \"" tok "\" is forbidden (use canonical @azylman/aerial-ui semantic tokens)")
        off += RSTART + RLENGTH - 1
        s = substr(s, RSTART + RLENGTH)
        if (off > 0 && substr(text, off, 1) ~ /[^a-zA-Z0-9_-]/) {
            s = substr(text, off, 1) s
            off--
        }
    }

    # 2. CSS variable references to Tailwind palette colors (e.g. var(--color-emerald-400))
    s = text
    off = 0
    while (match(s, /var\([ \t\r\n]*--color-(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[a-zA-Z0-9_-]*/)) {
        tok = substr(s, RSTART, RLENGTH)
        emit(1 + count_newlines(substr(text, 1, off + RSTART - 1)),
            "raw Tailwind palette CSS variable \"" tok ")\" is forbidden (use canonical --ae-* tokens)")
        off += RSTART + RLENGTH - 1
        s = substr(s, RSTART + RLENGTH)
    }
}

function check_dom_style_mutations(text,    s, off, tok) {
    s = text
    off = 0
    while (match(s, /(\?\.|\.)style\.(color|background|backgroundColor|borderColor|boxShadow|fill|stroke|fontFamily)([^a-zA-Z0-9_-]|$)/)) {
        tok = substr(s, RSTART, RLENGTH)
        if (substr(tok, length(tok), 1) ~ /[^a-zA-Z]/) {
            tok = substr(tok, 1, length(tok) - 1)
        }
        emit(1 + count_newlines(substr(text, 1, off + RSTART - 1)),
            "imperative DOM visual style mutation \"" tok "\" is forbidden (use Tailwind utilities or semantic CSS classes)")
        off += RSTART + RLENGTH - 1
        s = substr(s, RSTART + RLENGTH)
    }
}

function check_arbitrary_rounded(text,    s, off, mstart, mlen, tok, bpos, inner) {
    s = text
    off = 0
    while (match(s, /(^|[^a-zA-Z0-9_-])rounded(-(t|r|b|l|tl|tr|br|bl|s|e|ss|se|es|ee))?-\[[^\]]+\]/)) {
        mstart = RSTART
        mlen = RLENGTH
        tok = substr(s, mstart, mlen)
        if (substr(tok, 1, 1) != "r") {
            mstart++
            mlen--
            tok = substr(tok, 2)
        }
        bpos = index(tok, "[")
        inner = substr(tok, bpos + 1, length(tok) - bpos - 1)
        if (inner != "inherit") {
            emit(1 + count_newlines(substr(text, 1, off + mstart - 1)),
                "arbitrary border-radius utility \"" tok "\" is forbidden (use rounded-xs/sm/md/lg/xl/2xl/3xl/full or rounded-[inherit])")
        }
        off += RSTART + RLENGTH - 1
        s = substr(s, RSTART + RLENGTH)
    }
}

function check_inline_style_visual_props(text,    s, off, body_start, len, i, depth, c, q, block, block_line, bs, boff, prop) {
    s = text
    off = 0
    len = length(text)
    while (match(s, /style[ \t\r\n]*=[ \t\r\n]*\{[ \t\r\n]*\{/)) {
        body_start = off + RSTART + RLENGTH
        depth = 1
        q = ""
        i = body_start
        while (i <= len && depth > 0) {
            c = substr(text, i, 1)
            if (q != "") {
                if (c == "\\" && i < len) {
                    i += 2
                    continue
                }
                if (c == q) q = ""
            } else if (c == "\"" || c == "\047" || c == "`") {
                q = c
            } else if (c == "{") {
                depth++
            } else if (c == "}") {
                depth--
            }
            i++
        }
        block = substr(text, body_start, i - body_start - 1)
        block_line = 1 + count_newlines(substr(text, 1, body_start - 1))

        # Check banned visual CSS properties used as object keys inside style={{ ... }}.
        bs = block
        boff = 0
        while (match(bs, /(^|[^a-zA-Z0-9_-])(color|background|backgroundColor|borderColor|fill|stroke|fontFamily|boxShadow)[ \t\r\n]*:/)) {
            prop = substr(bs, RSTART, RLENGTH)
            gsub(/^[^a-zA-Z]+/, "", prop)
            gsub(/[ \t\r\n]*:$/, "", prop)
            emit(block_line + count_newlines(substr(block, 1, boff + RSTART - 1)),
                "visual property \"" prop "\" in inline style={{}} is forbidden (use Tailwind utilities or '--*' CSS custom properties)")
            boff += RSTART + RLENGTH - 1
            bs = substr(bs, RSTART + RLENGTH)
        }

        off = i - 1
        s = substr(text, i)
    }
}

{
    raw = raw $0 "\n"
}

END {
    # Pass 1: strip // and /* ... */ comments while keeping string/template literals intact
    # and preserving exact newlines for line numbers.
    len = length(raw)
    clean = ""
    i = 1
    quote = ""
    in_line_comment = 0
    in_block_comment = 0
    while (i <= len) {
        c = substr(raw, i, 1)
        c2 = (i < len) ? substr(raw, i + 1, 1) : ""
        if (in_line_comment) {
            if (c == "\n") {
                in_line_comment = 0
                clean = clean "\n"
            }
            i++
            continue
        }
        if (in_block_comment) {
            if (c == "*" && c2 == "/") {
                in_block_comment = 0
                clean = clean " "
                i += 2
                continue
            }
            if (c == "\n") clean = clean "\n"
            i++
            continue
        }
        if (quote != "") {
            clean = clean c
            if (c == "\\" && i < len) {
                clean = clean c2
                i += 2
                continue
            }
            if (c == quote) {
                quote = ""
            }
            i++
            continue
        }
        if (c == "/" && c2 == "/") {
            in_line_comment = 1
            i += 2
            continue
        }
        if (c == "/" && c2 == "*") {
            in_block_comment = 1
            i += 2
            continue
        }
        if (c == "\"" || c == "\047" || c == "`") {
            quote = c
            clean = clean c
            i++
            continue
        }
        clean = clean c
        i++
    }

    errors = 0
    check_color_literals(clean)
    check_font_brackets(clean)
    check_legacy_vars(clean)
    check_tailwind_palette(clean)
    check_dom_style_mutations(clean)
    check_arbitrary_rounded(clean)
    check_inline_style_visual_props(clean)
    exit (errors > 0 ? 1 : 0)
}
