function count_newlines(s,    n, p) {
    n = 0
    while ((p = index(s, "\n")) > 0) {
        n++
        s = substr(s, p + 1)
    }
    return n
}

function trim(s) {
    gsub(/^[ \t\r\n]+|[ \t\r\n]+$/, "", s)
    return s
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

function is_html_or_body_prelude(prelude,    norm, n, i, sel, parts, t) {
    norm = tolower(prelude)
    gsub(/[ \t\r\n]+/, " ", norm)
    norm = trim(norm)
    if (norm == "" || substr(norm, 1, 1) == "@") return 0
    n = split(norm, parts, ",")
    for (i = 1; i <= n; i++) {
        sel = trim(parts[i])
        t = sel
        if (t ~ /^(html|body)([.:# \[]|$)/) return 1
    }
    return 0
}

function check_hex_colors(val, base_line,    len, i, c, prev, j, hlen, nextc, token) {
    len = length(val)
    for (i = 1; i <= len; i++) {
        c = substr(val, i, 1)
        if (c == "#") {
            prev = (i > 1) ? substr(val, i - 1, 1) : ""
            if (prev != "" && is_ident_char(prev)) continue
            j = i + 1
            hlen = 0
            while (j <= len && is_hex_digit(substr(val, j, 1))) {
                hlen++
                j++
            }
            nextc = (j <= len) ? substr(val, j, 1) : ""
            if ((hlen == 3 || hlen == 4 || hlen == 6 || hlen == 8) && (nextc == "" || !is_ident_char(nextc))) {
                token = substr(val, i, hlen + 1)
                emit(base_line + count_newlines(substr(val, 1, i - 1)),
                    "hardcoded hex color \"" token "\" is forbidden in app CSS (use var(--ae-*) tokens)")
                i = j - 1
            }
        }
    }
}

function check_legacy_vars(text, base_line,    s, off, tok) {
    s = text
    off = 0
    while (match(s, /(^|[^a-zA-Z0-9_-])(--mm-[a-zA-Z0-9_-]*|--hud-[a-zA-Z0-9_-]*|--bg-base|--accent-primary|--text-primary)([^a-zA-Z0-9_-]|$)/)) {
        tok = substr(s, RSTART, RLENGTH)
        gsub(/^[^-]+/, "", tok)
        gsub(/[^a-zA-Z0-9_-]+$/, "", tok)
        emit(base_line + count_newlines(substr(text, 1, off + RSTART - 1)),
            "legacy CSS variable \"" tok "\" is forbidden (use canonical --ae-* tokens)")
        off += RSTART + RLENGTH - 1
        s = substr(s, RSTART + RLENGTH)
        if (substr(text, off, 1) ~ /[^a-zA-Z0-9_-]/) {
            s = substr(text, off, 1) s
            off--
        }
    }
}

function check_important(text, base_line,    low, s, off) {
    low = tolower(text)
    s = low
    off = 0
    while (match(s, /![ \t\r\n]*important([^a-z0-9_-]|$)/)) {
        emit(base_line + count_newlines(substr(low, 1, off + RSTART - 1)),
            "!important is unconditionally forbidden in app CSS")
        off += RSTART + RLENGTH - 1
        s = substr(s, RSTART + RLENGTH)
    }
}

function check_color_literals(val, val_line,    low, s, off, mstart, lead_len, fn_call, close_pos) {
    check_hex_colors(val, val_line)

    low = tolower(val)
    s = low
    off = 0
    while (match(s, /(^|[^a-z0-9_-])(rgb|rgba|hsl|hsla|oklch|oklab|lch|lab)[ \t\r\n]*\([ \t\r\n]*([0-9]|\.[0-9])/)) {
        mstart = RSTART
        fn_call = substr(s, RSTART, RLENGTH)
        lead_len = 0
        if (substr(fn_call, 1, 1) ~ /[^a-z]/) {
            lead_len = 1
            fn_call = substr(fn_call, 2)
        }
        close_pos = index(substr(val, off + mstart + lead_len), ")")
        if (close_pos > 0) {
            fn_call = substr(val, off + mstart + lead_len, close_pos)
        } else {
            fn_call = substr(val, off + mstart + lead_len, RLENGTH - lead_len) "..."
        }
        gsub(/[ \t\r\n]+/, " ", fn_call)
        emit(val_line + count_newlines(substr(low, 1, off + mstart + lead_len - 1)),
            "hardcoded color function \"" fn_call "\" is forbidden in app CSS (use var(--ae-*) tokens)")
        off += RSTART + RLENGTH - 1
        s = substr(s, RSTART + RLENGTH)
    }
}

function check_prelude(text, base_line,    t, s, off, tok) {
    t = trim(text)
    if (t == "") return
    if (substr(t, 1, 1) != "@") {
        s = text
        off = 0
        while (match(s, /\.ae-[a-zA-Z0-9_-]+/)) {
            tok = substr(s, RSTART, RLENGTH)
            emit(base_line + count_newlines(substr(text, 1, off + RSTART - 1)),
                "custom \".ae-*\" selector override \"" tok "\" is forbidden in app CSS (owned by @azylman/aerial-ui)")
            off += RSTART + RLENGTH - 1
            s = substr(s, RSTART + RLENGTH)
        }
    }
    check_legacy_vars(text, base_line)
    check_important(text, base_line)
}

function check_apply(text, base_line,    low, body, body_line, color_body, s, off, tok, tok_line) {
    low = tolower(text)
    if (!match(low, /^[ \t\r\n]*@apply[ \t\r\n]+/)) return
    body = substr(text, RLENGTH + 1)
    body_line = base_line + count_newlines(substr(text, 1, RLENGTH))

    color_body = body
    gsub(/_/, " ", color_body)

    check_legacy_vars(body, body_line)
    check_color_literals(color_body, body_line)
    check_important(body, body_line)

    s = body
    off = 0
    while (match(s, /[^ \t\r\n]+/)) {
        tok = substr(s, RSTART, RLENGTH)
        tok_line = body_line + count_newlines(substr(body, 1, off + RSTART - 1))
        if (tolower(tok) != "!important" && tok != "!") {
            if (tok ~ /!$/ || tok ~ /(^|:)!/) {
                emit(tok_line,
                    "Tailwind important modifier \"" tok "\" in @apply is forbidden in app CSS")
            }
        }
        off += RSTART + RLENGTH - 1
        s = substr(s, RSTART + RLENGTH)
    }
}

function check_declaration(text, base_line, in_html_body,    t, s, off, tok, colon_pos, val, val_line, low_decl, prop) {
    t = trim(text)
    if (t == "") return
    if (substr(t, 1, 1) == "@") {
        check_apply(text, base_line)
        return
    }

    s = text
    off = 0
    while (match(s, /(^|[^a-zA-Z0-9_-])--[a-zA-Z0-9_-]+[ \t\r\n]*:/)) {
        tok = substr(s, RSTART, RLENGTH)
        gsub(/^[^-]+/, "", tok)
        gsub(/[ \t\r\n]*:$/, "", tok)
        emit(base_line + count_newlines(substr(text, 1, off + RSTART - 1)),
            "custom variable declaration \"" tok ":\" is forbidden in app CSS (consume tokens from @azylman/aerial-ui)")
        off += RSTART + RLENGTH - 1
        s = substr(s, RSTART + RLENGTH)
    }

    check_legacy_vars(text, base_line)
    check_important(text, base_line)

    colon_pos = index(text, ":")
    if (colon_pos > 0) {
        prop = tolower(trim(substr(text, 1, colon_pos - 1)))
        val = substr(text, colon_pos + 1)
        val_line = base_line + count_newlines(substr(text, 1, colon_pos))
        check_color_literals(val, val_line)

        if (in_html_body > 0) {
            low_decl = tolower(val)
            if (prop ~ /^background(-image)?$/ && (low_decl ~ /(radial|linear|conic)-gradient[ \t\r\n]*\(/ || low_decl ~ /--ae-ambient-backdrop/)) {
                emit(base_line,
                    "redundant ambient backdrop gradient on html/body is forbidden (use .ae-ambient-backdrop utility from @azylman/aerial-ui)")
            }
        }
    }
}

{
    raw = raw $0 "\n"
}

END {
    # Pass 1: strip /* ... */ comments and quoted string interiors while preserving newlines.
    len = length(raw)
    clean = ""
    i = 1
    in_comment = 0
    quote = ""
    while (i <= len) {
        c = substr(raw, i, 1)
        c2 = (i < len) ? substr(raw, i + 1, 1) : ""
        if (in_comment) {
            if (c == "*" && c2 == "/") {
                in_comment = 0
                clean = clean " "
                i += 2
                continue
            }
            if (c == "\n") clean = clean "\n"
            i++
            continue
        }
        if (quote != "") {
            if (c == "\\" && i < len) {
                if (c2 == "\n") clean = clean "\n"
                i += 2
                continue
            }
            if (c == quote) {
                quote = ""
                clean = clean c
            } else if (c == "\n") {
                clean = clean "\n"
            }
            i++
            continue
        }
        if (c == "/" && c2 == "*") {
            in_comment = 1
            i += 2
            continue
        }
        if (c == "\"" || c == "\047") {
            quote = c
            clean = clean c
            i++
            continue
        }
        clean = clean c
        i++
    }

    # Pass 2: walk cleaned CSS tracking brace depth and html/body selector blocks.
    errors = 0
    depth = 0
    hb_depth = 0
    cur_line = 1
    stmt = ""
    stmt_line = 1
    clen = length(clean)
    for (i = 1; i <= clen; i++) {
        c = substr(clean, i, 1)
        if (c == "{") {
            check_prelude(stmt, stmt_line)
            hb = is_html_or_body_prelude(stmt)
            stack[++depth] = hb
            if (hb) hb_depth++
            stmt = ""
            stmt_line = cur_line
        } else if (c == "}") {
            check_declaration(stmt, stmt_line, hb_depth)
            if (depth > 0) {
                if (stack[depth]) hb_depth--
                depth--
            }
            stmt = ""
            stmt_line = cur_line
        } else if (c == ";") {
            check_declaration(stmt, stmt_line, hb_depth)
            stmt = ""
            stmt_line = cur_line
        } else {
            stmt = stmt c
            if (c == "\n") cur_line++
        }
    }
    if (trim(stmt) != "") {
        check_declaration(stmt, stmt_line, hb_depth)
    }
    exit (errors > 0 ? 1 : 0)
}
