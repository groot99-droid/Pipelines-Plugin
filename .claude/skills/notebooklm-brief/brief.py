#!/usr/bin/env python3
"""Turn anything into one document for a NotebookLM notebook (Markdown or PDF).

Stdlib only. NotebookLM's Audio Overview reads text aloud, so the output is
plain prose: tables become sentences, links become their words, images and
code blocks are dropped, dashes are removed, and every source gets a short
heading so the hosts can tell where one thing ends and the next begins.

    python brief.py INPUT [INPUT ...] --title "..." [--focus "..."] [--format md|pdf] [--out DIR]

INPUT is a file (.md .txt .html .json), a folder (its .md/.txt/.html files,
sorted by name), or "-" for stdin. Nothing is sent anywhere.
"""
import argparse, datetime, html, json, os, re, shutil, subprocess, sys, tempfile

SOURCE_WORD_LIMIT = 500_000      # NotebookLM's per-source limit
DEFAULT_MAX = 400_000            # stay well under it
TEXT_EXT = {'.md', '.markdown', '.txt', '.html', '.htm', '.json'}


def words(s):
    return len(s.split())


# ---------------------------------------------------------------- reading
def read_input(spec):
    """Return a list of (name, text)."""
    if spec == '-':
        return [('pasted text', sys.stdin.read())]
    if os.path.isdir(spec):
        out = []
        for f in sorted(os.listdir(spec)):
            p = os.path.join(spec, f)
            if os.path.isfile(p) and os.path.splitext(f)[1].lower() in TEXT_EXT:
                out += read_input(p)
        return out
    if not os.path.isfile(spec):
        raise SystemExit('not found: ' + spec)
    ext = os.path.splitext(spec)[1].lower()
    if ext not in TEXT_EXT:
        raise SystemExit('unsupported type %s (%s). Convert it to text or Markdown first.' % (ext or 'none', spec))
    raw = open(spec, encoding='utf-8', errors='replace').read()
    name = os.path.basename(spec)
    if ext in ('.html', '.htm'):
        raw = html_to_md(raw)
    elif ext == '.json':
        raw = json_to_md(raw)
    return [(name, raw)]


def html_to_md(t):
    t = re.sub(r'(?is)<(script|style|head|nav|footer)\b.*?</\1>', '', t)
    for n in range(1, 7):
        t = re.sub(r'(?is)<h%d[^>]*>(.*?)</h%d>' % (n, n), lambda m, n=n: '\n\n' + '#' * n + ' ' + m.group(1) + '\n\n', t)
    t = re.sub(r'(?is)<li[^>]*>(.*?)</li>', r'\n- \1', t)
    t = re.sub(r'(?is)<br\s*/?>|</p>|</div>|</tr>', '\n\n', t)
    t = re.sub(r'(?s)<[^>]+>', '', t)
    return html.unescape(t)


def json_to_md(raw):
    try:
        d = json.loads(raw)
    except ValueError:
        return raw

    def walk(v, depth=0):
        pad = '  ' * depth
        if isinstance(v, dict):
            lines = []
            for k, x in v.items():
                if isinstance(x, (dict, list)):
                    lines.append('%s- %s:\n%s' % (pad, k, walk(x, depth + 1)))
                else:
                    lines.append('%s- %s: %s' % (pad, k, x))
            return '\n'.join(lines)
        if isinstance(v, list):
            return '\n'.join('%s- %s' % (pad, walk(x, depth + 1).lstrip()) for x in v)
        return '%s%s' % (pad, v)
    return walk(d)


# ---------------------------------------------------------- audio cleanup
def split_row(line):
    return [c.strip() for c in line.strip().strip('|').split('|')]


def table_to_prose(rows):
    head = split_row(rows[0])
    body = [split_row(r) for r in rows[2:]] if len(rows) > 2 else []
    out = []
    for r in body:
        if len(r) == 1 or not any(r):
            continue
        first = r[0]
        rest = ['%s %s' % (h, c) for h, c in zip(head[1:], r[1:]) if c]
        out.append('- %s: %s.' % (first, '; '.join(rest)) if rest else '- %s.' % first)
    return out


def clean(text):
    text = text.replace('\r\n', '\n')
    text = re.sub(r'(?s)\A---\n.*?\n---\n', '', text)                 # frontmatter
    text = re.sub(r'(?s)<!--.*?-->', '', text)                         # comments
    out, lines, i = [], text.split('\n'), 0
    while i < len(lines):
        ln = lines[i]
        if ln.strip().startswith('```'):                               # code block
            j = i + 1
            while j < len(lines) and not lines[j].strip().startswith('```'):
                j += 1
            block = lines[i + 1:j]
            if len(block) <= 3:
                out += [b.strip() for b in block if b.strip()]
            else:
                out.append('(A code listing of %d lines is left out here.)' % len(block))
            i = j + 1
            continue
        if '|' in ln and i + 1 < len(lines) and re.match(r'^\s*\|?\s*:?-{2,}', lines[i + 1]):
            j = i
            while j < len(lines) and '|' in lines[j]:
                j += 1
            out += table_to_prose(lines[i:j])
            i = j
            continue
        out.append(ln)
        i += 1
    t = '\n'.join(out)
    t = re.sub(r'!\[[^\]]*\]\([^)]*\)', '', t)                         # images
    t = re.sub(r'\[([^\]]+)\]\((?:[^)]*)\)', r'\1', t)                 # links
    t = re.sub(r'<(https?://[^>]+)>', '', t)
    t = re.sub(r'https?://\S+', '', t)                                 # bare urls
    t = re.sub(r'`([^`]+)`', r'\1', t)                                 # inline code
    t = re.sub(r'(\*\*|__)(.+?)\1', r'\2', t)
    t = re.sub(r'^\s*>\s?', '', t, flags=re.M)                         # quote marks
    t = re.sub(r'^\s*[-*_]{3,}\s*$', '', t, flags=re.M)                # rules
    t = t.replace('\u2014', ', ').replace('\u2013', ' to ').replace(' -- ', ', ')
    t = re.sub(r'[ \t]+\n', '\n', t)
    t = re.sub(r'\n{3,}', '\n\n', t)
    return t.strip()


def demote(text, by=1):
    return re.sub(r'^(#{1,6}) ', lambda m: '#' * min(6, len(m.group(1)) + by) + ' ', text, flags=re.M)


# ---------------------------------------------------------------- compose
def pretty(name):
    stem = os.path.splitext(name)[0]
    return re.sub(r'[-_]+', ' ', stem).strip().capitalize() if re.search(r'[-_]', stem) or stem.islower() else stem


def compose(title, date, focus, sources, part_offset=0, total=None):
    L = ['# ' + title, '', 'A brief for NotebookLM, written to be listened to. Prepared %s.' % date, '']
    if focus:
        L += ['## What to focus on', '', focus.strip(), '']
    if (total or len(sources)) == 1:
        L += [demote(sources[0][1], 1), '']
        return '\n'.join(L)
    L += ['## What is in this document', '']
    for n, (name, text) in enumerate(sources, 1):
        L.append('%d. %s' % (n + part_offset, pretty(name)))
    L.append('')
    for n, (name, text) in enumerate(sources, 1):
        L += ['## Part %d: %s' % (n + part_offset, pretty(name)), '', demote(text, 1), '']
    L += ['## Sources', '', 'This document was assembled from: ' + '; '.join('%s (%d words)' % (pretty(n), words(t)) for n, t in sources) + '.', '']
    return '\n'.join(L)


def pack(sources, max_words):
    groups, cur, n = [], [], 0
    for s in sources:
        w = words(s[1])
        if w > max_words:
            raise SystemExit('%s alone is %d words; the limit is %d. Split it first.' % (s[0], w, max_words))
        if cur and n + w > max_words:
            groups.append(cur)
            cur, n = [], 0
        cur.append(s)
        n += w
    if cur:
        groups.append(cur)
    return groups


# -------------------------------------------------------------------- pdf
CSS = 'body{font:12pt/1.5 Georgia,serif;max-width:42em;margin:2em auto;color:#111}h1{font-size:24pt}h2{font-size:16pt;margin-top:1.6em;border-bottom:1px solid #999}h3{font-size:13pt}li{margin:.2em 0}'


def md_to_html(md, title):
    pandoc = shutil.which('pandoc')
    if pandoc:
        body = subprocess.run([pandoc, '-f', 'gfm', '-t', 'html5', '--wrap=none'], input=md, capture_output=True, text=True).stdout
    else:
        body, in_list = [], False
        for ln in md.split('\n'):
            m = re.match(r'^(#{1,6}) (.*)', ln)
            li = re.match(r'^\s*(?:[-*]|\d+\.) (.*)', ln)
            if in_list and not li:
                body.append('</ul>')
                in_list = False
            if m:
                body.append('<h%d>%s</h%d>' % (len(m.group(1)), html.escape(m.group(2)), len(m.group(1))))
            elif li:
                if not in_list:
                    body.append('<ul>')
                    in_list = True
                body.append('<li>%s</li>' % html.escape(li.group(1)))
            elif ln.strip():
                body.append('<p>%s</p>' % html.escape(ln))
        if in_list:
            body.append('</ul>')
        body = '\n'.join(body)
    return '<!doctype html><html><head><meta charset="utf-8"><title>%s</title><style>%s</style></head><body>%s</body></html>' % (html.escape(title), CSS, body)


def find_chrome():
    for c in (os.environ.get('CHROME'), shutil.which('google-chrome'), shutil.which('chromium'), shutil.which('chromium-browser'), '/opt/pw-browsers/chromium'):
        if c and os.path.exists(c):
            return c
    return None


def write_pdf(md, title, path):
    chrome = find_chrome()
    if not chrome:
        raise SystemExit('No Chrome or Chromium found for PDF output. Set CHROME to its path, or use --format md (NotebookLM takes Markdown as text).')
    with tempfile.TemporaryDirectory() as d:
        h = os.path.join(d, 'b.html')
        open(h, 'w', encoding='utf-8').write(md_to_html(md, title))
        r = subprocess.run([chrome, '--headless', '--no-sandbox', '--disable-gpu', '--no-pdf-header-footer', '--print-to-pdf=' + os.path.abspath(path), 'file://' + h], capture_output=True, text=True, timeout=120)
    if not os.path.exists(path):
        raise SystemExit('PDF failed: ' + r.stderr[-300:])


# ------------------------------------------------------------------- main
def slug(s):
    return re.sub(r'[^a-z0-9]+', '-', s.lower()).strip('-')[:60] or 'brief'


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('inputs', nargs='+')
    ap.add_argument('--title', required=True)
    ap.add_argument('--focus', default='', help='what the hosts should concentrate on (shown at the top)')
    ap.add_argument('--format', choices=['md', 'pdf'], default='md')
    ap.add_argument('--out', default='.')
    ap.add_argument('--date', default=datetime.date.today().strftime('%d %B %Y').lstrip('0'))
    ap.add_argument('--max-words', type=int, default=DEFAULT_MAX)
    a = ap.parse_args(argv)
    if a.max_words > SOURCE_WORD_LIMIT:
        raise SystemExit('--max-words may not exceed %d (NotebookLM per-source limit)' % SOURCE_WORD_LIMIT)
    sources = []
    for spec in a.inputs:
        sources += [(n, clean(t)) for n, t in read_input(spec)]
    sources = [s for s in sources if s[1]]
    if not sources:
        raise SystemExit('nothing to put in the brief')
    os.makedirs(a.out, exist_ok=True)
    groups = pack(sources, a.max_words)
    written, offset = [], 0
    for gi, g in enumerate(groups, 1):
        title = a.title if len(groups) == 1 else '%s, volume %d of %d' % (a.title, gi, len(groups))
        doc = compose(title, a.date, a.focus, g, offset, len(sources))
        offset += len(g)
        base = os.path.join(a.out, slug(title))
        if a.format == 'md':
            open(base + '.md', 'w', encoding='utf-8').write(doc)
            written.append((base + '.md', words(doc)))
        else:
            write_pdf(doc, title, base + '.pdf')
            written.append((base + '.pdf', words(doc)))
    for p, w in written:
        print('%s  (%d words)' % (p, w))
    return written


if __name__ == '__main__':
    main()
