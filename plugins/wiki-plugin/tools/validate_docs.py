#!/usr/bin/env python3
"""Validate the ko doc corpus for duplication, staleness, and metadata drift.

Cross-checks three sources of truth that must stay consistent by hand:
  - `list`                      nav tree (doc nodes carry tags/labels)
  - `docs/ko/<path>`            HTML-fragment doc bodies (117 files)
  - `tools/doc-entries.ko.json` AI-authored index entries (title/summary/concepts)

Usage:  python tools/validate_docs.py [--repo PATH] [--stale-days N]

Exposes run(root) -> list[dict] so validate_all.py can compose this with
other validators. Each finding is
  {"level": "ERROR"|"WARN"|"INFO", "check": "<kebab-id>", "name": "<doc name or '-'>",
   "message": "<one line>"}
"""
import argparse
import difflib
import html
import json
import os
import re
import subprocess
import sys

LEVEL_RANK = {'ERROR': 0, 'WARN': 1, 'INFO': 2}

# Doc names intentionally absent from doc-entries.ko.json: work-log entries
# (they document themselves) and the two knowledge-map pages (meta, not content).
UNINDEXED_PREFIXES = ('wl-',)
UNINDEXED_NAMES = {'ai-map', 'dz-map', 'ai-guide'}


def is_unindexed(name):
    return name in UNINDEXED_NAMES or any(name.startswith(p) for p in UNINDEXED_PREFIXES)


# ---------------------------------------------------------------------------
# Loading

def load_list_tree(root):
    with open(os.path.join(root, 'list'), encoding='utf-8') as f:
        return json.load(f)


def iter_doc_nodes(tree):
    """Yield every leaf doc node ({name, path, label, tags, ...}) in `list`."""
    def walk(nodes):
        for n in nodes:
            if n.get('children'):
                yield from walk(n['children'])
            elif n.get('name') and not n.get('route'):
                yield n
    yield from walk(tree if isinstance(tree, list) else tree.get('children', tree))


def normalize_text(raw):
    """HTML fragment -> comparable plain text: strip tags, unescape entities,
    collapse whitespace, lowercase."""
    text = re.sub(r'<[^>]+>', ' ', raw)
    text = html.unescape(text)
    text = re.sub(r'\s+', ' ', text).strip()
    return text.lower()


def load_doc_bodies(root, doc_nodes):
    """name -> (raw_html, normalized_text). Missing files are skipped silently;
    that's a broken-link concern for a different check, not this one."""
    bodies = {}
    for n in doc_nodes:
        if not n.get('path'):
            continue   # validate_routes flags the missing field; don't crash here
        fpath = os.path.join(root, 'docs', 'ko', n['path'])
        if not os.path.isfile(fpath):
            continue
        with open(fpath, encoding='utf-8') as f:
            raw = f.read()
        bodies[n['name']] = (raw, normalize_text(raw))
    return bodies


def load_entries(root):
    path = os.path.join(root, 'tools', 'doc-entries.ko.json')
    if not os.path.isfile(path):
        return []
    with open(path, encoding='utf-8') as f:
        return json.load(f)


# ---------------------------------------------------------------------------
# Checks

def check_duplicate_doc(bodies):
    """Exact duplicates: identical normalized body text between two docs."""
    findings = []
    by_text = {}
    for name, (_, norm) in bodies.items():
        if not norm:
            continue
        by_text.setdefault(norm, []).append(name)
    for norm, names in by_text.items():
        if len(names) < 2:
            continue
        names_sorted = sorted(names)
        for i in range(len(names_sorted)):
            for j in range(i + 1, len(names_sorted)):
                a, b = names_sorted[i], names_sorted[j]
                findings.append({
                    'level': 'ERROR', 'check': 'duplicate-doc', 'name': a,
                    'message': '%s 와(과) 본문이 완전히 동일함' % b,
                })
    return findings


def check_similar_doc(bodies):
    """Near-duplicates via difflib ratio, quick_ratio() prefiltered.

    wl-* logs legitimately share boilerplate structure, so they're only
    compared against other wl-* logs, at a stricter 0.95/WARN threshold.
    Non-wl-* docs use 0.90 WARN / 0.75 INFO, prefiltered at quick_ratio()>0.75.
    """
    findings = []
    names = sorted(bodies.keys())
    wl_names = [n for n in names if n.startswith('wl-')]
    other_names = [n for n in names if not n.startswith('wl-')]

    def pairs(group):
        for i in range(len(group)):
            for j in range(i + 1, len(group)):
                yield group[i], group[j]

    # 사전 필터를 SequenceMatcher 밖에서 계산한다(2026-10-16). 예전엔 쌍마다
    # SequenceMatcher를 먼저 만들었는데(autojunk=False라 b쪽 전체 색인) 그 생성
    # 자체가 check_all 3분 40초 중 2분 30초를 먹었다. ratio() ≤ quick_ratio() ≤
    # real_quick_ratio()이므로 같은 상한을 문자 빈도만으로 먼저 걸러도 결과는 같다.
    from collections import Counter
    counts = {n: Counter(bodies[n][1]) for n in names if bodies[n][1]}

    def upper_bound(a, b):
        la, lb = len(bodies[a][1]), len(bodies[b][1])
        if 2.0 * min(la, lb) / (la + lb) <= floor_:   # real_quick_ratio
            return 0.0
        inter = sum((counts[a] & counts[b]).values())   # quick_ratio
        return 2.0 * inter / (la + lb)

    floor_ = 0.75
    for a, b in pairs(other_names):
        if a not in counts or b not in counts:
            continue
        if upper_bound(a, b) <= 0.75:
            continue
        ratio = difflib.SequenceMatcher(None, bodies[a][1], bodies[b][1], autojunk=False).ratio()
        if ratio >= 0.90:
            findings.append({'level': 'WARN', 'check': 'similar-doc', 'name': a,
                              'message': '%s 와(과) 거의 동일 (유사도 %.2f)' % (b, ratio)})
        elif ratio >= 0.75:
            findings.append({'level': 'INFO', 'check': 'similar-doc', 'name': a,
                              'message': '%s 와(과) 유사 (유사도 %.2f)' % (b, ratio)})

    # Work Log는 0.95 이상만 보고하므로 상한이 0.95 미만이면 비교할 필요가 없다.
    floor_ = 0.95
    for a, b in pairs(wl_names):
        if a not in counts or b not in counts:
            continue
        if upper_bound(a, b) < 0.95:
            continue
        ratio = difflib.SequenceMatcher(None, bodies[a][1], bodies[b][1], autojunk=False).ratio()
        if ratio >= 0.95:
            findings.append({'level': 'WARN', 'check': 'similar-doc', 'name': a,
                              'message': '%s 와(과) 거의 동일 (Work Log, 유사도 %.2f)' % (b, ratio)})

    return findings


def git_last_commit_ts(root):
    """name(relative path under docs/ko) -> newest commit unix timestamp.

    A single `git log --name-only --format=%ct` over docs/ko, keeping the
    newest timestamp seen per file. Renames aren't followed (files were
    bulk-moved during the 2026-07-06 restructuring), so results reflect that
    restructuring date rather than true content history for moved files.
    """
    try:
        out = subprocess.run(
            ['git', 'log', '--name-only', '--format=%ct', '--', 'docs/ko'],
            cwd=root, capture_output=True, text=True, check=True,
        ).stdout
    except Exception:
        return None

    ts_by_path = {}
    current_ts = None
    for line in out.splitlines():
        line = line.strip()
        if not line:
            continue
        if line.isdigit():
            current_ts = int(line)
            continue
        if current_ts is not None and line.startswith('docs/ko/'):
            rel = line[len('docs/ko/'):]
            if rel not in ts_by_path or current_ts > ts_by_path[rel]:
                ts_by_path[rel] = current_ts
    return ts_by_path


def check_stale_doc(root, doc_nodes, stale_days):
    findings = []
    ts_by_path = git_last_commit_ts(root)
    if ts_by_path is None:
        return [{'level': 'INFO', 'check': 'stale-doc', 'name': '-',
                  'message': 'git unavailable'}]

    now = None
    try:
        now = int(subprocess.run(['git', 'log', '-1', '--format=%ct'], cwd=root,
                                  capture_output=True, text=True, check=True).stdout.strip())
    except Exception:
        import time
        now = int(time.time())

    stale_seconds = stale_days * 86400
    for n in doc_nodes:
        ts = ts_by_path.get(n['path'])
        if ts is None:
            continue
        age_days = (now - ts) / 86400
        if now - ts > stale_seconds:
            findings.append({
                'level': 'INFO', 'check': 'stale-doc', 'name': n['name'],
                'message': '마지막 커밋 %d일 전 (2026-07-06 구조 개편으로 이동된 문서는 실제 최신화일이 아닐 수 있음)' % age_days,
            })
    return findings


TAG_HYPHEN_RE = re.compile(r'[-\s]+')
# 띄어쓰기·하이픈 차이("지식지도" vs "지식 지도", "omc-doctor" vs "omcdoctor")로
# 인한 오탐을 없애기 위해, 공백·하이픈류를 전부 제거한 평탄 문자열끼리도 비교한다.
FLAT_RE = re.compile(r'[\s\-–—·]+')


def flatten(text):
    return FLAT_RE.sub('', text)


def tag_in_text(tag, text, flat):
    t = tag.lower()
    if t in text:
        return True
    return flatten(t) in flat


def check_tag_content_mismatch(doc_nodes, bodies):
    findings = []
    for n in doc_nodes:
        tags = n.get('tags') or []
        if not tags:
            continue
        body = bodies.get(n['name'])
        if body is None:
            continue
        text = body[1]
        flat = flatten(text)
        present = [t for t in tags if tag_in_text(t, text, flat)]
        missing = [t for t in tags if t not in present]
        if len(present) < len(tags) / 2:
            findings.append({
                'level': 'WARN', 'check': 'tag-content-mismatch', 'name': n['name'],
                'message': '태그 %d/%d개만 본문에서 발견, 누락: %s' % (
                    len(present), len(tags), ', '.join(missing)),
            })
    return findings


GLYPH_STRIP_RE = re.compile(r'^[\s❖✦§·\-–—•*#>:]+')


def extract_first_h2(raw_html):
    m = re.search(r'<h2[^>]*>(.*?)</h2>', raw_html, re.IGNORECASE | re.DOTALL)
    if not m:
        return None
    text = re.sub(r'<[^>]+>', ' ', m.group(1))
    text = html.unescape(text)
    text = re.sub(r'\s+', ' ', text).strip()
    text = GLYPH_STRIP_RE.sub('', text).strip()
    return text


def tokenize(text):
    return set(re.findall(r'[\w가-힣]+', text.lower()))


def jaccard(a, b):
    if not a and not b:
        return 1.0
    if not a or not b:
        return 0.0
    inter = len(a & b)
    union = len(a | b)
    return inter / union if union else 0.0


def check_title_mismatch(entries, bodies):
    findings = []
    for e in entries:
        name = e['name']
        body = bodies.get(name)
        if body is None:
            continue
        h2 = extract_first_h2(body[0])
        if h2 is None:
            findings.append({'level': 'WARN', 'check': 'title-mismatch', 'name': name,
                              'message': '본문에서 <h2> 제목을 찾지 못함'})
            continue
        title_norm = e['title'].strip().lower()
        h2_norm = h2.lower()
        if title_norm in h2_norm or h2_norm in title_norm:
            continue
        overlap = jaccard(tokenize(e['title']), tokenize(h2))
        if overlap < 0.4:
            findings.append({
                'level': 'WARN', 'check': 'title-mismatch', 'name': name,
                'message': '엔트리 제목 "%s" 이(가) 본문 <h2> "%s" 와(과) 매칭되지 않음 (중복도 %.2f)' % (
                    e['title'], h2, overlap),
            })
    return findings


PUNCT_RE = re.compile(r'[^\w가-힣]+')


def summary_tokens(summary):
    raw_tokens = re.split(r'\s+', summary.strip())
    out = []
    for t in raw_tokens:
        t = PUNCT_RE.sub('', t)
        if len(t) >= 2:
            out.append(t)
    return out


def token_in_body(token, body_text, flat):
    t = token.lower()
    if t in body_text:
        return True
    ft = flatten(t)
    # 조사("에서"·"으로")나 어미("한다")가 붙은 토큰도 어근이 본문에 있으면 인정.
    for cut in (0, 1, 2):
        s = ft[:-cut] if cut else ft
        if len(s) >= 2 and s in flat:
            return True
    return False


# summary는 한두 문장 — 메타 설명·호버 미리보기·llms.txt·피드에 그대로 나간다.
# 스키마는 처음부터 "1문장"이었는데 상한이 없어서, 2026-09 이후 등재분의 요약이
# 600~2,000자까지 불었다(86편 중 20편). 긴 정리는 선택 칸 `detail`로 옮기고
# 여기서 길이를 막는다(2026-11-29). 영어는 같은 뜻에 글자가 약 두 배 든다
# (새로 쓴 41편 실측: ko 최대 160자일 때 en 최대 300자).
SUMMARY_LIMIT = {'ko': 200, 'en': 320, 'ja': 200}


def check_summary_length(root):
    findings = []
    tools_dir = os.path.join(root, 'tools')
    for fn in sorted(os.listdir(tools_dir)):
        m = re.match(r'doc-entries\.([A-Za-z-]+)\.json$', fn)
        if not m:
            continue
        lang = m.group(1)
        limit = SUMMARY_LIMIT.get(lang, 320)
        try:
            with open(os.path.join(tools_dir, fn), encoding='utf-8') as f:
                entries = json.load(f)
        except (OSError, ValueError):
            continue
        for e in entries:
            n = len((e.get('summary') or '').strip())
            if n > limit:
                findings.append({
                    'level': 'ERROR', 'check': 'summary-too-long', 'name': e.get('name', '-'),
                    'message': '%s summary %d자 > 상한 %d자 — 한두 문장으로 줄이고 긴 정리는 detail 칸으로 '
                               '(tools/schema.md §1.1)' % (fn, n, limit),
                })
    return findings


def check_summary_content_mismatch(entries, bodies):
    findings = []
    for e in entries:
        name = e['name']
        body = bodies.get(name)
        if body is None:
            continue
        text = body[1]
        flat = flatten(text)
        tokens = summary_tokens(e['summary'])
        if not tokens:
            continue
        found = [t for t in tokens if token_in_body(t, text, flat)]
        ratio = len(found) / len(tokens)
        if ratio < 0.30:
            missing = [t for t in tokens if t not in found]
            findings.append({
                'level': 'WARN', 'check': 'summary-content-mismatch', 'name': name,
                'message': '요약 토큰 %d/%d개(%.0f%%)만 본문에서 발견, 누락 예: %s' % (
                    len(found), len(tokens), ratio * 100, ', '.join(missing[:6])),
            })
    return findings


def check_orphan_entries(doc_nodes, entries):
    """ERROR: a doc-entries.ko.json entry whose `name` matches no doc node.
    Such an entry is dead data — build_index walks `list`, so the entry never
    reaches the knowledge index, and if the name is a typo the doc it was
    written for silently loses its title/summary/concept links."""
    findings = []
    known = {n['name'] for n in doc_nodes}
    for e in entries:
        name = e.get('name', '')
        if name not in known:
            findings.append({
                'level': 'ERROR', 'check': 'orphan-entry', 'name': name or '-',
                'message': "doc-entries.ko.json 엔트리가 list의 어떤 doc 노드와도 매칭되지 않음 (오타 또는 삭제된 문서의 잔재)",
            })
    return findings


# CLAUDE.md 디자인 규칙: 지식 계층 표기는 World→Domain→System→Document,
# 천문 은유(우주·갤럭시·성단·은하) 표현 금지 — 2026-07-06 개편(300dc4f) 이전에
# 실제로 쓰이다 사후 금지된 이력이 있어, 재등장을 기계적으로 표면화한다.
BANNED_METAPHORS = ('우주', '갤럭시', '성단', '은하')


def check_banned_astronomy_metaphor(doc_nodes, entries, bodies):
    """WARN: 천문 은유 단어가 살아있는 콘텐츠(label/tags/summary/concepts/본문)에
    등장. ERROR가 아닌 이유 — 금지 대상은 지식 계층의 '은유'이지 단어 자체가
    아니고, 단순 부분 문자열 매칭은 정당한 사용을 구분하지 못한다(예: 일반 단어
    '구성단위'가 '성단'을 포함, 삼성 '갤럭시' 기기 기사, '우주항공' 산업 기사).
    은유인지 아닌지는 사람 판단이 필요하므로 "사람이 한번 볼 목록"(WARN)으로 낸다.
    work-log/ 문서는 제외 — 개편 이전/개편 과정 자체를 서술한 불변 역사
    기록이라 CLAUDE.md의 "옛 로그는 소급 수정하지 않는다" 원칙이 적용된다."""
    findings = []

    def hits(text):
        return sorted({w for w in BANNED_METAPHORS if w in (text or '')})

    for n in doc_nodes:
        if (n.get('path') or '').startswith('work-log/'):
            continue
        fields = {
            'label': n.get('label', ''), 'label_en': n.get('label_en', ''),
            'tags': ' '.join(n.get('tags') or []), 'tags_en': ' '.join(n.get('tags_en') or []),
        }
        for field, text in fields.items():
            for w in hits(text):
                findings.append({
                    'level': 'WARN', 'check': 'banned-astronomy-metaphor', 'name': n['name'],
                    'message': f'list의 {field}에 금지된 천문 은유 "{w}" 사용',
                })
        body = bodies.get(n['name'])
        if body:
            _, normalized = body
            for w in hits(normalized):
                findings.append({
                    'level': 'WARN', 'check': 'banned-astronomy-metaphor', 'name': n['name'],
                    'message': f'본문에 금지된 천문 은유 "{w}" 사용',
                })

    worklog_names = {n['name'] for n in doc_nodes if (n.get('path') or '').startswith('work-log/')}
    for e in entries:
        if e.get('name') in worklog_names:
            continue
        fields = {'title': e.get('title', ''), 'summary': e.get('summary', ''),
                   'concepts': ' '.join(e.get('concepts') or [])}
        for field, text in fields.items():
            for w in hits(text):
                findings.append({
                    'level': 'WARN', 'check': 'banned-astronomy-metaphor', 'name': e.get('name', '-'),
                    'message': f'doc-entries.ko.json의 {field}에 금지된 천문 은유 "{w}" 사용',
                })
    return findings


# Map pages carry a static fallback table (for no-JS / index-load-failure)
# that mirrors stats hydrateAiMap would render live. Fallback numbers rot
# silently when docs are added, so cross-check them against the index.
# 번역판 지도도 같은 폴백 표를 들고 있으므로 언어를 늘릴 때마다 이 목록에
# 함께 넣는다 — 빠지면 그 언어의 폴백 수치만 조용히 낡는다(2026-07-28에
# ja 두 줄·en dz-map 한 줄이 빠져 있던 것을 발견해 보강).
MAP_FALLBACKS = [
    # (doc path under docs/, index file under data/, stats galaxy key)
    ('ko/ai/map/ai-map', 'knowledge-index.ko.json', 'AI'),
    ('en/ai/map/ai-map', 'knowledge-index.en.json', 'AI'),
    ('ja/ai/map/ai-map', 'knowledge-index.ja.json', 'AI'),
    ('ko/douzone/map/dz-map', 'knowledge-index.ko.json', 'Douzone'),
    ('en/douzone/map/dz-map', 'knowledge-index.en.json', 'Douzone'),
    ('ja/douzone/map/dz-map', 'knowledge-index.ja.json', 'Douzone'),
]


def check_map_fallback_drift(root):
    """WARN: static fallback numbers in the knowledge-map pages disagree with
    the generated index (cluster counts, hub doc, or the km-totals line)."""
    findings = []
    for rel, idx_file, galaxy in MAP_FALLBACKS:
        fpath = os.path.join(root, 'docs', rel)
        ipath = os.path.join(root, 'data', idx_file)
        if not (os.path.isfile(fpath) and os.path.isfile(ipath)):
            continue
        with open(fpath, encoding='utf-8') as f:
            doc = f.read()
        with open(ipath, encoding='utf-8') as f:
            stats = json.load(f).get('stats') or {}
        g = (stats.get('galaxies') or {}).get(galaxy, stats)
        want = {c['label']: c for c in g.get('clusters', [])}
        name = rel.split('/')[-1] + ' (' + rel.split('/')[0] + ')'

        # Fallback rows: <tr><td><strong>LABEL</strong></td><td>N</td>...#!hub
        rows = re.findall(
            r'<tr><td><strong>(.*?)</strong></td><td>(\d+)</td>.*?#!([\w-]+)', doc)
        seen = set()
        for raw_label, count, hub in rows:
            label = html.unescape(raw_label)
            seen.add(label)
            c = want.get(label)
            if c is None:
                findings.append({'level': 'WARN', 'check': 'map-fallback-drift', 'name': name,
                    'message': f"fallback 행 '{label}'이 인덱스 클러스터에 없음"})
            else:
                if int(count) != c['count']:
                    findings.append({'level': 'WARN', 'check': 'map-fallback-drift', 'name': name,
                        'message': f"'{label}' fallback 편수 {count} ≠ 인덱스 {c['count']}"})
                if hub != c['hub']['name']:
                    findings.append({'level': 'WARN', 'check': 'map-fallback-drift', 'name': name,
                        'message': f"'{label}' fallback 허브 {hub} ≠ 인덱스 {c['hub']['name']}"})
        for label in want:
            if label not in seen:
                findings.append({'level': 'WARN', 'check': 'map-fallback-drift', 'name': name,
                    'message': f"인덱스 클러스터 '{label}'의 fallback 행이 없음"})

        # Top-concepts line (#km-top). Hydration replaces it, so a reader with
        # JS never sees it — but the prerendered snapshot ships it verbatim to
        # crawlers, and it was **byte-identical Korean in all three languages**
        # until 2026-07-28. Compare against the same source hydrateAiMap uses:
        # topConcepts with n>=5, run through that language's display names.
        m = re.search(r'id="km-top"[^>]*>(.*?)</', doc, re.DOTALL)
        if m:
            lang = rel.split('/')[0]
            labels = {}
            if lang != 'ko':
                try:
                    with open(os.path.join(root, 'tools', 'concepts.%s.json' % lang),
                              encoding='utf-8') as f:
                        labels = (json.load(f) or {}).get('labels') or {}
                except (OSError, ValueError):
                    labels = {}
            top = [t for t in (g.get('topConcepts') or []) if t.get('n', 0) >= 5]
            expect = ' · '.join('%s %d' % (labels.get(t['c'], t['c']), t['n']) for t in top)
            got = ' '.join(re.sub(r'<[^>]+>', '', m.group(1)).split())
            if top and got != expect:
                findings.append({'level': 'WARN', 'check': 'map-fallback-drift', 'name': name,
                    'message': "km-top fallback이 인덱스·표시명과 다름 — "
                               "python3 tools/build_index.py 후 그 언어의 개념 표시명으로 갱신"})

        # Totals line: the two numbers in #km-totals (docs, then concepts).
        m = re.search(r'id="km-totals"[^>]*>([^<]*)<', doc)
        if m:
            nums = [int(x) for x in re.findall(r'\d+', m.group(1))]
            expect = [g.get('docCount'), g.get('conceptCount')]
            if len(nums) >= 2 and nums[:2] != expect:
                findings.append({'level': 'WARN', 'check': 'map-fallback-drift', 'name': name,
                    'message': f"km-totals fallback {nums[:2]} ≠ 인덱스 {expect}"})

        # 'System 상세'의 절 제목에 손으로 적는 편수 — "라벨 — 설명 (13편)".
        # km-* 블록은 build_map_fallbacks.py가 만들지만 이 산문은 사람이 쓰고,
        # 문서가 늘면 조용히 낡는다(2026-08-12 감사에서 OMC의 '편수가 가장
        # 많습니다'가 News & Articles와 동수가 된 것을 사람이 눈으로 잡았다).
        for raw in re.findall(r'<h4>(.*?)</h4>', doc, re.DOTALL):
            head = html.unescape(re.sub(r'<[^>]+>', '', raw)).strip()
            label = re.split(r'\s+—\s+', head)[0].strip()
            c = want.get(label)
            if c is None:
                continue   # 클러스터가 아닌 절(자유 소제목)은 대상이 아니다
            m = re.search(r'[(（]\s*(\d+)\s*(?:편|docs?|編)\s*[)）]', head)
            if m and int(m.group(1)) != c['count']:
                findings.append({'level': 'WARN', 'check': 'map-section-count', 'name': name,
                    'message': f"'{label}' 상세 절의 편수 {m.group(1)} ≠ 인덱스 {c['count']}"})
    return findings


def check_og_card_drift(root):
    """WARN: the OG share card's stat chips disagree with the index.

    og-image.png is what every share of this site looks like, and its numbers
    are baked into pixels — nothing regenerates them automatically. It sat at
    `337 concepts · KO·EN` until 2026-07-28, long after the wiki reached 370
    concepts and three languages, so every share advertised a wiki that no
    longer existed.

    We can't read the PNG, so we check its SOURCE (tools/og-card.html) — the
    chips there are the record of what the image shows. A hit means: fix the
    HTML, then re-render the PNG (instructions are in that file's header).
    """
    findings = []
    cpath = os.path.join(root, 'tools', 'og-card.html')
    ipath = os.path.join(root, 'data', 'knowledge-index.ko.json')
    if not (os.path.isfile(cpath) and os.path.isfile(ipath)):
        return findings
    with open(cpath, encoding='utf-8') as f:
        card = f.read()
    with open(ipath, encoding='utf-8') as f:
        st = (json.load(f).get('stats') or {})

    for label, want in (('docs', st.get('docCount')), ('concepts', st.get('conceptCount'))):
        m = re.search(r'<b>(\d+)</b>\s*' + label, card)
        if m and want is not None and int(m.group(1)) != want:
            findings.append({'level': 'WARN', 'check': 'og-card-drift', 'name': 'og-card.html',
                'message': f"카드의 {label} {m.group(1)} ≠ 인덱스 {want} — "
                           f"tools/og-card.html 수정 후 og-image.png 재생성"})

    # The rendered PNG itself: a real card is ~550KB+, while a failed capture
    # (Chrome's "This site can't be reached" page — shipped by mistake in #399)
    # is ~25KB. The size floor catches that whole class without reading pixels.
    ppath = os.path.join(root, 'og-image.png')
    if os.path.isfile(ppath) and os.path.getsize(ppath) < 200_000:
        findings.append({'level': 'WARN', 'check': 'og-image-size', 'name': 'og-image.png',
            'message': f"og-image.png이 {os.path.getsize(ppath)//1024}KB — 정상 카드는 ~550KB, "
                       f"렌더 실패(에러 화면) 의심. 로컬 서버를 띄운 뒤 재캡처"})

    # Language chip (e.g. KO·EN·JA) vs i18n.js's LANGS_READY.
    m = re.search(r'<b>([A-Z]{2}(?:[^<A-Za-z]+[A-Z]{2})*)</b>', card)
    try:
        with open(os.path.join(root, 'i18n.js'), encoding='utf-8') as f:
            lm = re.search(r'LANGS_READY\s*=\s*\[([^\]]*)\]', f.read())
        ready = re.findall(r"['\"]([A-Za-z-]+)['\"]", lm.group(1)) if lm else []
    except (OSError, AttributeError):
        ready = []
    if m and ready:
        shown = set(re.findall(r'[A-Z]{2}', m.group(1)))
        want = {l.upper() for l in ready}
        if shown != want:
            findings.append({'level': 'WARN', 'check': 'og-card-drift', 'name': 'og-card.html',
                'message': f"카드의 언어 칩 {sorted(shown)} ≠ LANGS_READY {sorted(want)} — "
                           f"수정 후 og-image.png 재생성"})
    return findings


def check_cluster_coverage(root):
    """ERROR: an indexed doc's section resolves to no cluster in
    tools/clusters.json even though its galaxy has clusters defined.

    Membership mirrors build_index.build_stats: subtree (longest-prefix)
    match on the ' · '-joined section path. A miss means a new section was
    added without registering a cluster — its docs silently vanish from the
    knowledge-map table (the AI 2040 folder shipped that way: News showed 5
    while 4 nested docs counted nowhere). Galaxies with no clusters at all
    are exempt (fresh wikis bootstrap without clusters.json).
    """
    findings = []
    cpath = os.path.join(root, 'tools', 'clusters.json')
    ipath = os.path.join(root, 'data', 'knowledge-index.ko.json')
    if not (os.path.isfile(cpath) and os.path.isfile(ipath)):
        return findings
    with open(cpath, encoding='utf-8') as f:
        labels = json.load(f).get('ko', [])
    with open(ipath, encoding='utf-8') as f:
        docs = json.load(f).get('docs', [])
    sections = sorted((s for s, _ in labels), key=len, reverse=True)
    clustered_galaxies = {s.split(' · ')[0] for s in sections}

    def covered(sec):
        return any(sec == cs or sec.startswith(cs + ' · ') for cs in sections)

    missed = {}
    for d in docs:
        sec = d.get('section') or ''
        galaxy = sec.split(' · ')[0] if sec else ''
        if galaxy not in clustered_galaxies or covered(sec):
            continue
        missed.setdefault(sec, []).append(d.get('name', '-'))
    for sec, names in sorted(missed.items()):
        findings.append({
            'level': 'ERROR', 'check': 'cluster-coverage', 'name': names[0],
            'message': f"섹션 '{sec}'의 문서 {len(names)}편이 어느 클러스터에도 집계되지 않음"
                       f" — tools/clusters.json에 섹션(또는 상위 폴더) 등록 필요",
        })
    return findings


def check_unindexed_sanity(doc_nodes, entries):
    """Doc nodes that are neither indexed nor in the known-unindexed allowlist.

    2026-10-16 INFO → ERROR: 등재(doc-entries) 없이 list에만 단 문서는 번역 게이트
    (check_translation)·model-gate가 "새로 등재된 문서"로 보지 않아 en/ja 본문과
    model 없이 통과했다. 지식 문서는 반드시 인덱스에 오르고, 그러면
    validate_i18n의 indexed-doc-parity가 번역·model을 상태로 강제한다."""
    findings = []
    indexed = {e['name'] for e in entries}
    for n in doc_nodes:
        name = n['name']
        if name in indexed or is_unindexed(name):
            continue
        findings.append({
            'level': 'ERROR', 'check': 'unindexed-doc', 'name': name,
            'message': 'doc-entries.ko.json에 없고 허용 목록(wl-*, ai-map, dz-map)에도 없음',
        })
    return findings


# ---------------------------------------------------------------------------

def run(root):
    tree = load_list_tree(root)
    doc_nodes = list(iter_doc_nodes(tree))
    bodies = load_doc_bodies(root, doc_nodes)
    entries = load_entries(root)

    findings = []
    findings += check_duplicate_doc(bodies)
    findings += check_similar_doc(bodies)
    findings += check_stale_doc(root, doc_nodes, run.stale_days if hasattr(run, 'stale_days') else 90)
    findings += check_tag_content_mismatch(doc_nodes, bodies)
    findings += check_title_mismatch(entries, bodies)
    findings += check_summary_content_mismatch(entries, bodies)
    findings += check_summary_length(root)
    findings += check_unindexed_sanity(doc_nodes, entries)
    findings += check_orphan_entries(doc_nodes, entries)
    findings += check_banned_astronomy_metaphor(doc_nodes, entries, bodies)
    findings += check_map_fallback_drift(root)
    findings += check_og_card_drift(root)
    findings += check_cluster_coverage(root)
    return findings


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    default_repo = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', default=default_repo)
    parser.add_argument('--stale-days', type=int, default=90)
    args = parser.parse_args()

    run.stale_days = args.stale_days
    findings = run(args.repo)

    findings.sort(key=lambda f: (LEVEL_RANK.get(f['level'], 9), f['check'], f['name']))
    counts = {'ERROR': 0, 'WARN': 0, 'INFO': 0}
    for f in findings:
        counts[f['level']] = counts.get(f['level'], 0) + 1
        print('[%s] %s | %s | %s' % (f['level'], f['check'], f['name'], f['message']))

    print('validate_docs: %d errors, %d warnings, %d infos' % (
        counts['ERROR'], counts['WARN'], counts['INFO']))
    sys.exit(1 if counts['ERROR'] else 0)


if __name__ == '__main__':
    main()
