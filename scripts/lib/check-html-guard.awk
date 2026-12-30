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
            # Check <meta ...> for stale theme-color values.
            if (tolower(substr(clean, i, 5)) == "<meta") {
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
                    if (low_tag ~ /name[ \t\r\n]*=[ \t\r\n]*["']theme-color["']/) {
                        ts = low_tag
                        toff = 0
                        while (match(ts, /#(211c30|181825|f8fafc|3b364c|f8f5ee)([^0-9a-f]|$)/)) {
                            stale = substr(ts, RSTART, 7)
                            hit_line = tag_start_line + count_newlines(substr(low_tag, 1, toff + RSTART - 1))
                            emit(hit_line, "stale theme-color value \"" stale "\" is forbidden (use #171324 for dark or #ebe5da for light)")
                            toff += RSTART + RLENGTH - 1
                            ts = substr(ts, RSTART + RLENGTH)
                        }
                    }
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
