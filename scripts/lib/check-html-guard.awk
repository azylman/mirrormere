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

function is_allowed_theme_color(val,    lv) {
    lv = tolower(trim(val))
    return (lv == "#171324" || lv == "#ebe5da")
}

function extract_attr(tag, attr_name,    tlen, i, c, q, kstart, key, vstart, val, in_tmpl, found, target) {
    tlen = length(tag)
    target = tolower(attr_name)
    i = 1
    # Skip leading '<tagname'
    while (i <= tlen && substr(tag, i, 1) !~ /^[ \t\r\n\/>]$/) i++
    while (i <= tlen) {
        while (i <= tlen && substr(tag, i, 1) ~ /^[ \t\r\n\/]$/) i++
        if (i > tlen || substr(tag, i, 1) == ">") break
        if (substr(tag, i, 2) == "{{") {
            i += 2
            while (i <= tlen && substr(tag, i, 2) != "}}") i++
            i += 2
            continue
        }
        kstart = i
        while (i <= tlen && substr(tag, i, 1) !~ /^[ \t\r\n=\/>]$/) i++
        key = tolower(substr(tag, kstart, i - kstart))
        while (i <= tlen && substr(tag, i, 1) ~ /^[ \t\r\n]$/) i++
        val = ""
        if (i <= tlen && substr(tag, i, 1) == "=") {
            i++
            while (i <= tlen && substr(tag, i, 1) ~ /^[ \t\r\n]$/) i++
            c = substr(tag, i, 1)
            if (c == "\"" || c == "\047") {
                q = c
                i++
                vstart = i
                in_tmpl = 0
                while (i <= tlen) {
                    if (in_tmpl) {
                        if (substr(tag, i, 2) == "}}") {
                            in_tmpl = 0
                            i += 2
                            continue
                        }
                        i++
                        continue
                    }
                    if (substr(tag, i, 2) == "{{") {
                        in_tmpl = 1
                        i += 2
                        continue
                    }
                    if (substr(tag, i, 1) == q) break
                    i++
                }
                val = substr(tag, vstart, i - vstart)
                if (i <= tlen) i++
            } else {
                vstart = i
                while (i <= tlen && substr(tag, i, 1) !~ /^[ \t\r\n>]$/) i++
                val = substr(tag, vstart, i - vstart)
            }
        }
        if (key == target) return "1:" val
    }
    return "0:"
}

function check_theme_color(tag, tag_start_line,    name_res, content_res, val, rest, open_pos, close_pos, chunk, static_count, bad_count) {
    name_res = extract_attr(tag, "name")
    if (substr(name_res, 1, 2) != "1:") return
    if (tolower(trim(substr(name_res, 3))) != "theme-color") return

    content_res = extract_attr(tag, "content")
    if (substr(content_res, 1, 2) != "1:") {
        emit(tag_start_line, "meta theme-color is missing content attribute (must be #171324 or #ebe5da)")
        return
    }
    val = trim(substr(content_res, 3))
    if (index(val, "{{") == 0) {
        if (!is_allowed_theme_color(val)) {
            emit(tag_start_line, "disallowed theme-color value \"" val "\" (strict allowlist: #171324 for dark or #ebe5da for light)")
        }
        return
    }

    # Go template expression: every static literal chunk between {{ ... }} must be #171324 or #ebe5da.
    rest = val
    static_count = 0
    bad_count = 0
    while ((open_pos = index(rest, "{{")) > 0) {
        chunk = trim(substr(rest, 1, open_pos - 1))
        if (chunk != "") {
            static_count++
            if (!is_allowed_theme_color(chunk)) {
                emit(tag_start_line, "disallowed theme-color value \"" chunk "\" (strict allowlist: #171324 for dark or #ebe5da for light)")
                bad_count++
            }
        }
        rest = substr(rest, open_pos + 2)
        close_pos = index(rest, "}}")
        if (close_pos == 0) {
            emit(tag_start_line, "unterminated template expression in theme-color content")
            return
        }
        rest = substr(rest, close_pos + 2)
    }
    chunk = trim(rest)
    if (chunk != "") {
        static_count++
        if (!is_allowed_theme_color(chunk)) {
            emit(tag_start_line, "disallowed theme-color value \"" chunk "\" (strict allowlist: #171324 for dark or #ebe5da for light)")
            bad_count++
        }
    }
    if (static_count == 0 && bad_count == 0) {
        emit(tag_start_line, "dynamic theme-color template expression is not statically allowlisted (use #171324 or #ebe5da)")
    }
}

function emit(line, msg) {
    printf "🚨 [Mirrormere Style Guard] %s:%d: %s\n", file, line, msg > "/dev/stderr"
    errors++
}

{
    raw = raw $0 "\n"
}

END {
    # Pass 1: strip <!-- ... --> HTML comments while preserving newlines for exact line numbers.
    len = length(raw)
    clean = ""
    i = 1
    in_comment = 0
    while (i <= len) {
        if (in_comment) {
            if (substr(raw, i, 3) == "-->") {
                in_comment = 0
                clean = clean " "
                i += 3
                continue
            }
            if (substr(raw, i, 1) == "\n") clean = clean "\n"
            i++
            continue
        }
        if (substr(raw, i, 4) == "<!--") {
            in_comment = 1
            i += 4
            continue
        }
        clean = clean substr(raw, i, 1)
        i++
    }

    errors = 0

    # Check fonts.googleapis.com and fonts.gstatic.com anywhere outside comments.
    low_clean = tolower(clean)
    s = low_clean
    off = 0
    while (match(s, /fonts\.(googleapis|gstatic)\.com/)) {
        host = substr(s, RSTART, RLENGTH)
        hit_line = 1 + count_newlines(substr(low_clean, 1, off + RSTART - 1))
        emit(hit_line, "external font host \"" host "\" is forbidden (use self-hosted fonts from @azylman/aerial-ui)")
        off += RSTART + RLENGTH - 1
        s = substr(s, RSTART + RLENGTH)
    }

    # Pass 2: inspect HTML tags (<meta>, <body>).
    cur_line = 1
    clen = length(clean)
    i = 1
    while (i <= clen) {
        c = substr(clean, i, 1)
        if (c == "<") {
            tag_start_line = cur_line
            # Check <meta ...> for strict theme-color allowlist (#171324 or #ebe5da).
            if (tolower(substr(clean, i, 5)) == "<meta") {
                after = (i + 5 <= clen) ? substr(clean, i + 5, 1) : ""
                if (after ~ /^[ \t\r\n\/>]$/) {
                    tag = ""
                    quote = ""
                    in_tmpl = 0
                    while (i <= clen) {
                        tc = substr(clean, i, 1)
                        if (in_tmpl) {
                            if (substr(clean, i, 2) == "}}") {
                                tag = tag "}}"
                                in_tmpl = 0
                                i += 2
                                continue
                            }
                            tag = tag tc
                            if (tc == "\n") cur_line++
                            i++
                            continue
                        }
                        if (substr(clean, i, 2) == "{{") {
                            tag = tag "{{"
                            in_tmpl = 1
                            i += 2
                            continue
                        }
                        tag = tag tc
                        if (tc == "\n") cur_line++
                        if (quote != "") {
                            if (tc == quote) quote = ""
                        } else if (tc == "\"" || tc == "\047") {
                            quote = tc
                        } else if (tc == ">") {
                            break
                        }
                        i++
                    }
                    check_theme_color(tag, tag_start_line)
                    i++
                    continue
                }
            }
            # Check <body ...> for ae-ambient-backdrop.
            if (tolower(substr(clean, i, 5)) == "<body") {
                after = (i + 5 <= clen) ? substr(clean, i + 5, 1) : ""
                if (after ~ /^[ \t\r\n\/>]$/) {
                    tag = ""
                    quote = ""
                    while (i <= clen) {
                        tc = substr(clean, i, 1)
                        tag = tag tc
                        if (tc == "\n") cur_line++
                        if (quote != "") {
                            if (tc == quote) quote = ""
                        } else if (tc == "\"" || tc == "\047") {
                            quote = tc
                        } else if (tc == ">") {
                            break
                        }
                        i++
                    }
                    low_tag = tolower(tag)
                    if (match(low_tag, /ae-ambient-backdrop/)) {
                        hit_line = tag_start_line + count_newlines(substr(low_tag, 1, RSTART - 1))
                        emit(hit_line, "\"ae-ambient-backdrop\" on <body> is forbidden")
                    }
                    i++
                    continue
                }
            }
        }
        if (c == "\n") cur_line++
        i++
    }
    exit (errors > 0 ? 1 : 0)
}
