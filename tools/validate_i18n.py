#!/usr/bin/env python3
"""Validate the i18n side-channels described in tools/i18n.md stay in sync:
translated bodies mirror the Korean path, derived data (label_<lang>, doc
index overlays, map data-topics, STRINGS) travels with the body translation
it belongs to, per the "docs/i18n" rules in CLAUDE.md.

Usage:  python3 tools/validate_i18n.py [--repo PATH]

Exposes run(root) -> list[finding] for tools/validate_all.py to compose with
the other validators; finding = {"level", "check", "name", "message"}.
"""
import argparse
import importlib.util
import json
import os
import re
import sys


HANGUL_RE = re.compile(r'[가-힣]')

# work-log 면제는 **없다**(2026-07-28 폐지). 한때 "라벨만 번역, 본문은 ko
# 폴백"을 허용하려고 경로 기반 면제를 뒀는데, 그 면제가 존재한 이유는
# 날짜 일지 59편 중 5편만 번역 라벨을 갖고 있던 **불일치를 수용하기
# 위해서**였다. 그 5편의 라벨을 떼자 면제할 대상이 0이 됐다.
#
# 그래서 규칙이 한 줄로 줄었다 — **label_<lang>가 있다 = 그 언어의 본문이
# 있다.** 워크로그 본문은 번역하지 않는 정책이므로(CLAUDE.md) 워크로그는
# 번역 라벨을 가질 수 없고, 이 규칙 하나가 그것을 자동으로 강제한다.
# 예외는 `wl-guide` 하나 — ko·en·ja 본문을 실제로 갖췄으므로 통과한다.


def _f(level, check, name, message):
    return {'level': level, 'check': check, 'name': name, 'message': message}


# ── 본문 구조 대조 (2026-11-29) ─────────────────────────────────────────
# 번역본은 원문과 **같은 뼈대**여야 한다. 파일이 있고 한글이 안 새는 것만으로는
# 문단·표의 행·도식 하나가 통째로 빠진 번역을 못 잡는다 — 등재 때마다 태그
# 수를 손으로 대조하던 것을 두 번 하고 나서 게이트로 옮겼다(wl-20261129-ops).
# 등급은 실측으로 정했다: 도입 시점 89편×2언어에서 태그 수·링크 불일치는 0건
# (→ ERROR), 도식 좌표 차이는 15건(언어별로 박스를 넓힌 의도된 차이 → INFO),
# 숫자 차이는 표기 차이가 섞여 있어 INFO다.
PARITY_TAGS = ('h2', 'h3', 'h4', 'p', 'ul', 'ol', 'li', 'table', 'tr', 'th', 'td',
               'pre', 'figure', 'img', 'svg', 'text', 'rect', 'line', 'circle',
               'polygon', 'polyline', 'path')
_GEOM_EL = re.compile(r'<(svg|rect|line|circle|polygon|polyline|path|text)\b([^>]*)>')
_GEOM_ATTR = re.compile(r'\b(?:viewBox|x|y|x1|x2|y1|y2|width|height|cx|cy|r|rx|points|d|class|text-anchor)="[^"]*"')
_NUM_RE = re.compile(r'\d[\d,.]*\d|\d')


def _tag_counts(html):
    return {t: len(re.findall(r'<%s[\s>]' % t, html)) for t in PARITY_TAGS}


def _geometry(html):
    return [m.group(1) + ' ' + ' '.join(sorted(_GEOM_ATTR.findall(m.group(2))))
            for m in _GEOM_EL.finditer(html)]


def _hrefs(html):
    return sorted(re.findall(r'href="([^"]+)"', html))


def _numbers(html):
    text = re.sub(r'<svg.*?</svg>', ' ', html, flags=re.S)
    text = re.sub(r'<[^>]+>', ' ', text)
    return {n.replace(',', '').rstrip('.') for n in _NUM_RE.findall(text)}


def body_parity(root, lang, name, rel, drift=False):
    """ko 원문과 번역본의 뼈대 대조 findings.

    drift=True면 참고 신호 두 가지(도식 좌표·숫자 차이)도 낸다. 둘 다 정상인
    경우가 대부분이라(언어별로 넓힌 박스, 만→million 환산) 기본 실행에서는
    감춘다 — 상시 30건의 INFO가 진짜 신호를 가리기 때문. 번역을 검수할 때
    `python3 tools/validate_i18n.py --drift`로 켠다."""
    try:
        ko = open(os.path.join(root, 'docs', 'ko', rel), encoding='utf-8').read()
        tr = open(os.path.join(root, 'docs', lang, rel), encoding='utf-8').read()
    except OSError:
        return []
    out = []
    ck, ct = _tag_counts(ko), _tag_counts(tr)
    diff = ['<%s> ko %d / %s %d' % (t, ck[t], lang, ct[t]) for t in PARITY_TAGS if ck[t] != ct[t]]
    if diff:
        out.append(_f('ERROR', 'body-structure-parity', name,
                      'docs/%s/%s 의 태그 수가 원문과 다르다 — %s (문단·행·도식이 빠졌거나 '
                      '더해졌다; 번역은 뼈대를 그대로 두고 글만 옮긴다 — tools/i18n.md)'
                      % (lang, rel, '; '.join(diff[:6]))))
    hk, ht = _hrefs(ko), _hrefs(tr)
    if hk != ht:
        only_ko = sorted(set(hk) - set(ht))[:3]
        only_tr = sorted(set(ht) - set(hk))[:3]
        out.append(_f('ERROR', 'body-link-parity', name,
                      'docs/%s/%s 의 링크가 원문과 다르다 — 원문에만 %s / 번역에만 %s '
                      '(같은 링크의 개수가 다른 경우도 포함)' % (lang, rel, only_ko, only_tr)))
    if not drift:
        return out
    if not diff and _geometry(ko) != _geometry(tr):
        out.append(_f('INFO', 'diagram-geometry-drift', name,
                      'docs/%s/%s 의 도식 좌표·크기가 원문과 다르다 (라벨 폭 때문에 언어별로 '
                      '박스를 넓힌 것이면 정상)' % (lang, rel)))
    missing = sorted(n for n in _numbers(ko) - _numbers(tr) if len(n) >= 3)
    if missing:
        out.append(_f('INFO', 'body-number-drift', name,
                      'docs/%s/%s 에 원문의 숫자가 보이지 않는다 — %s (만·億 같은 단위 환산이면 '
                      '정상, 아니면 수치 누락)' % (lang, rel, ', '.join(missing[:5]))))
    return out



def read_langs_ready(root):
    """i18n.js의 `var LANGS_READY = [...]` — 실제로 켜진 언어 목록(정본)."""
    try:
        text = open(os.path.join(root, 'i18n.js'), encoding='utf-8').read()
    except OSError:
        return []
    m = re.search(r'LANGS_READY\s*=\s*\[([^\]]*)\]', text)
    return re.findall(r"['\"]([A-Za-z-]+)['\"]", m.group(1)) if m else []


def iter_nodes(nodes):
    for n in nodes:
        if not isinstance(n, dict):
            continue
        yield n
        children = n.get('children')
        if isinstance(children, list):
            yield from iter_nodes(children)


def load_list(root):
    """-> (문서 리프, 브랜치 노드, findings).

    브랜치(폴더) 노드는 `name`이 없어 오래도록 라벨 검사에서 통째로 빠져
    있었다 — 2026-07-28 일본어 점검에서 `Wiki` 폴더가 `label_en`만 있고
    `label_ja`가 없어 일본어 사이드바에 한국어가 뜨는 것을 발견해 함께
    돌려준다."""
    try:
        tree = json.load(open(os.path.join(root, 'list'), encoding='utf-8'))
    except (OSError, json.JSONDecodeError) as e:
        return None, None, [_f('ERROR', 'en-mirror', '-', 'cannot parse list: %s' % e)]
    top = tree if isinstance(tree, list) else tree.get('children', [])
    nodes = list(iter_nodes(top))
    return ([n for n in nodes if 'name' in n],
            [n for n in nodes if 'name' not in n and isinstance(n.get('children'), list)],
            [])


def walk_files(base_dir):
    out = set()
    if not os.path.isdir(base_dir):
        return out
    for dirpath, _dirnames, filenames in os.walk(base_dir):
        for fn in filenames:
            rel = os.path.relpath(os.path.join(dirpath, fn), base_dir).replace(os.sep, '/')
            out.add(rel)
    return out


def load_cluster_labels(root):
    """Import tools/build_index.py (it has an __main__ guard, so this is
    side-effect-free) and read CLUSTER_LABELS_BY_LANG off it."""
    path = os.path.join(root, 'tools', 'build_index.py')
    spec = importlib.util.spec_from_file_location('build_index_for_validate', path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return getattr(mod, 'CLUSTER_LABELS_BY_LANG', {})


def galaxy_labels(cluster_labels, lang, galaxy):
    return {label for section, label in cluster_labels.get(lang, [])
            if section.split(' · ')[0] == galaxy}


# --- string-aware brace matcher, used for extracting the STRINGS.<lang>
# object literals out of index.html without a JS parser. ---


def _mask_js_comments(text):
    """JS 주석(//…, /*…*/)을 같은 길이의 공백으로 바꾼다(줄바꿈 보존). 문자열 안의
    //·/*는 주석이 아니므로 따옴표 상태를 따라간다(정규식 리터럴은 근사)."""
    out, i, n, q = list(text), 0, len(text), None
    while i < n:
        c = text[i]
        if q:
            if c == '\\':
                i += 2
                continue
            if c == q:
                q = None
            i += 1
            continue
        if c in '\'"`':
            q = c
            i += 1
            continue
        if text.startswith('//', i):
            j = text.find('\n', i)
            j = n if j == -1 else j
            for k in range(i, j):
                out[k] = ' '
            i = j
            continue
        if text.startswith('/*', i):
            j = text.find('*/', i + 2)
            j = n if j == -1 else j + 2
            for k in range(i, j):
                if out[k] != '\n':
                    out[k] = ' '
            i = j
            continue
        i += 1
    return ''.join(out)

def _enclosing_brace(text, pos):
    """pos가 `{` 자체이면 그 위치, 아니면 pos를 감싸는 가장 가까운 여는 `{`."""
    if text[pos] == '{':
        return pos
    depth = 0
    i = pos
    while i >= 0:
        c = text[i]
        if c == '}':
            depth += 1
        elif c == '{':
            if depth == 0:
                return i
            depth -= 1
        i -= 1
    return None


def _top_keys(block):
    """객체 리터럴 문자열의 최상위 키 집합 (문자열·중첩 괄호는 건너뛴다)."""
    keys, depth, i, n = set(), 0, 0, len(block)
    expect_key = False
    while i < n:
        c = block[i]
        if c in '"\'`':
            j = i + 1
            while j < n and block[j] != c:
                j += 2 if block[j] == '\\' else 1
            if depth == 1 and expect_key:
                k = re.match(r'\s*:', block[j + 1:])
                if k:
                    keys.add(block[i + 1:j])
            expect_key = False
            i = j + 1
            continue
        if c in '{[(':
            depth += 1
            expect_key = depth == 1
        elif c in '}])':
            depth -= 1
        elif c == ',' and depth == 1:
            expect_key = True
        elif depth == 1 and expect_key and (c.isalpha() or c in '_$'):
            m = re.match(r'([A-Za-z_$][\w$]*)\s*:', block[i:])
            if m:
                keys.add(m.group(1))
                i += m.end()
                expect_key = False
                continue
            expect_key = False
        i += 1
    return keys

def extract_balanced(text, open_brace_index):
    depth = 0
    i = open_brace_index
    in_str = None
    n = len(text)
    while i < n:
        c = text[i]
        if in_str:
            if c == '\\':
                i += 2
                continue
            if c == in_str:
                in_str = None
        else:
            if c in ('"', "'"):
                in_str = c
            elif c == '{':
                depth += 1
            elif c == '}':
                depth -= 1
                if depth == 0:
                    return text[open_brace_index:i + 1]
        i += 1
    return None


def extract_strings_keys(index_html_text):
    """Return {lang: set(keys)} parsed from `var STRINGS = {...}`, or None if
    the shape can't be located (best-effort, per the contract)."""
    m = re.search(r'var\s+STRINGS\s*=\s*\{', index_html_text)
    if not m:
        return None
    block = extract_balanced(index_html_text, m.end() - 1)
    if block is None:
        return None
    result = {}
    for lang_m in re.finditer(r'[{,]\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*\{', block):
        lang = lang_m.group(1)
        sub = extract_balanced(block, lang_m.end() - 1)
        if sub is None:
            continue
        keys = set(re.findall(r'[{,]\s*([A-Za-z_][A-Za-z0-9_]*)\s*:', sub))
        result[lang] = keys
    return result or None


def run(root, drift=False):
    findings = []
    docs, branches, load_findings = load_list(root)
    findings.extend(load_findings)
    if docs is None:
        return findings

    ko_files = walk_files(os.path.join(root, 'docs', 'ko'))
    # 번역 언어는 docs/ 아래 실제 폴더에서 읽는다 — 언어를 하나 늘릴 때
    # 이 파일을 고치지 않아도 같은 검사가 그대로 적용되게.
    tr_langs = sorted(d for d in os.listdir(os.path.join(root, 'docs'))
                      if d != 'ko' and os.path.isdir(os.path.join(root, 'docs', d)))
    lang_files = {l: walk_files(os.path.join(root, 'docs', l)) for l in tr_langs}
    doc_by_name = {n['name']: n for n in docs}
    path_by_name = {n['name']: n.get('path', n['name']) for n in docs}

    # 1. en-mirror: every docs/en file must sit at a docs/ko-relative path
    # that actually exists on disk.
    for lang in tr_langs:
        for rel in sorted(lang_files[lang]):
            if rel not in ko_files:
                findings.append(_f('ERROR', '%s-mirror' % lang, rel,
                                    "docs/%s/%s has no docs/ko/%s twin" % (lang, rel, rel)))

    # 2 & 3: label_en <-> en body presence.
    # 2026-07-26 승격: 인덱스 문서 전체(115편)의 영어 본문이 갖춰졌으므로
    # label-without-en-body를 INFO -> ERROR로 올린다 — 라벨만 영어로 달고
    # 본문을 빼면 영어 사용자에게 "영어인 척하는 한국어 문서"가 되기 때문.
    # 예외 없음(2026-07-28) — 워크로그 본문은 번역하지 않는 정책이므로
    # 워크로그는 애초에 번역 라벨을 가질 수 없고, 이 규칙 하나로 강제된다.
    for lang in tr_langs:
        for n in docs:
            rel = n.get('path', n['name'])
            has_body = rel in lang_files[lang]
            has_label = ('label_%s' % lang) in n
            if has_body and not has_label:
                findings.append(_f('WARN', '%s-body-without-label' % lang, n['name'],
                                    "docs/%s/%s exists but list node has no label_%s"
                                    % (lang, rel, lang)))
            if has_label and not has_body:
                findings.append(_f('ERROR', 'label-without-%s-body' % lang, n['name'],
                                    "list node has label_%s but docs/%s/%s is missing "
                                    "(번역 라벨만 달고 본문을 빼면 그 언어인 척하는 "
                                    "한국어 문서가 된다 — tools/i18n.md)" % (lang, lang, rel)))

    # 3a. 본문 구조 대조 — 번역본이 원문과 같은 뼈대인지(위 body_parity 주석).
    for lang in tr_langs:
        for n in docs:
            rel = n.get('path', n['name'])
            if rel in ko_files and rel in lang_files[lang]:
                findings.extend(body_parity(root, lang, n['name'], rel, drift))

    # 3b. branch-label-parity: 폴더(브랜치) 노드의 번역 라벨은 언어들 사이에서
    # 대칭이어야 한다. 브랜치는 `name`이 없어 위 검사가 통째로 건너뛰던 사각이라
    # `Wiki` 폴더가 label_en만 갖고 ja 사이드바에 한국어로 뜨는 것을 아무도
    # 잡지 못했다(2026-07-28). 어떤 언어든 라벨을 하나 달았다면 나머지 번역
    # 언어에도 달아야 한다 — 라틴 문자라 번역이 불필요한 폴더(AI·Code·2026 등)는
    # 어느 언어에도 라벨이 없으므로 이 대칭 규칙에 걸리지 않는다.
    # 2026-10-16 확장: 폴더 노드의 번역은 대부분 `title_<lang>`에 있다(라벨형은
    # Wiki 등 3개뿐) — 예전 검사는 label_<lang>만 봐서 사실상 아무것도 막지
    # 못했다(title_ja를 지워도 0건). 이제 두 필드를 함께 보고, 한글 제목인
    # 폴더가 어떤 번역 언어에서든 번역 제목이 없으면 ERROR다(CLAUDE.md 규칙 1의
    # "새 폴더면 title_<lang>도 같이" — 빠지면 그 언어 사이드바·빵부스러기에
    # 한국어가 뜬다). 라틴 문자 폴더(AI·Code·2026 등)는 번역이 필요 없어 제외.
    def _tr(n, l):
        return ('label_%s' % l) in n or ('title_%s' % l) in n
    for n in branches:
        label = n.get('title') or n.get('label') or '-'
        hangul = any('\uac00' <= ch <= '\ud7a3' for ch in label)
        have = [l for l in tr_langs if _tr(n, l)]
        for l in tr_langs:
            if _tr(n, l):
                continue
            if hangul:
                findings.append(_f('ERROR', 'branch-label-parity', label,
                                    "한글 폴더 제목에 title_%s(또는 label_%s)가 없음 — %s "
                                    "사이드바·빵부스러기에 한국어가 그대로 뜬다" % (l, l, l)))
            elif have:
                findings.append(_f('WARN', 'branch-label-parity', label,
                                    "폴더 노드에 %s 번역이 있는데 %s 번역이 없음" % (have[0], l)))

    # 3b'. indexed-doc-parity (2026-10-16): 인덱스에 등재된 문서(doc-entries.ko)는
    # 번역 언어 본문과 list의 model을 모두 가져야 한다. check_translation·model-gate는
    # PR diff에서 "ko 파일이 새로 추가(A)되고 이미 등재된" 경우만 봐서, 등재를 다음
    # PR로 미루면(1단계: 미등재로 추가, 2단계: doc-entries만 추가) 둘 다 우회됐다.
    # 상태 기반 검사라 PR을 몇 개로 나눠도 결과가 같다.
    try:
        with open(os.path.join(root, 'tools', 'doc-entries.ko.json'), encoding='utf-8') as f:
            _ent = json.load(f)
        indexed = {e['name'] for e in (_ent if isinstance(_ent, list) else _ent.get('entries', []))}
    except (OSError, ValueError):
        indexed = set()
    for name in sorted(indexed):
        n = doc_by_name.get(name)
        if not n:
            continue
        rel = n.get('path', name)
        for l in tr_langs:
            if rel not in lang_files[l]:
                findings.append(_f('ERROR', 'indexed-doc-missing-%s' % l, name,
                                    "인덱스 등재 문서인데 docs/%s/%s가 없음 — 신규 문서는 "
                                    "번역 본문 동반이 규칙(CLAUDE.md 다국어 규칙)" % (l, rel)))
        if not n.get('model'):
            findings.append(_f('ERROR', 'indexed-doc-missing-model', name,
                                "인덱스 등재 문서인데 list 노드에 model이 없음 — 저작 모델을 "
                                "세션 정보에서 받아 기록한다(기본값 표기 없음)"))

    # 3c. concept-dict-coverage: 개념 표시명 사전(tools/concepts.<lang>.json)이
    # 인덱스의 한국어 개념을 전부 덮는지. 이 층은 2026-07-28까지 **완전히
    # 무게이트**였다 — ja 사전이 통째로 없는 채로 validate_all·check_translation·
    # build_index --check가 전부 초록이었고, 화면에서만 개념이 한국어로 보였다.
    # 키는 canonical 한국어라 라틴 문자 개념(Claude Code·MCP…)은 대상이 아니다.
    idx_path = os.path.join(root, 'data', 'knowledge-index.ko.json')
    try:
        _idx = json.load(open(idx_path, encoding='utf-8'))
        vocab = set()
        for d in _idx.get('docs', []):
            vocab.update(d.get('concepts') or [])
    except (OSError, json.JSONDecodeError, AttributeError) as e:
        vocab = None
        findings.append(_f('ERROR', 'concept-dict-coverage', '-',
                            'cannot read data/knowledge-index.ko.json: %s' % e))
    if vocab:
        needs = {c for c in vocab if HANGUL_RE.search(c)}
        for lang in tr_langs:
            path = os.path.join(root, 'tools', 'concepts.%s.json' % lang)
            if not os.path.isfile(path):
                findings.append(_f('ERROR', 'concept-dict-coverage', lang,
                                    'tools/concepts.%s.json 없음 — 개념 %d건이 그 언어에서 '
                                    '한국어 키 그대로 보인다(검색 칩·문서 하단·지식지도·그래프)'
                                    % (lang, len(needs))))
                continue
            try:
                labels = (json.load(open(path, encoding='utf-8')) or {}).get('labels') or {}
            except (OSError, json.JSONDecodeError, AttributeError) as e:
                findings.append(_f('ERROR', 'concept-dict-coverage', lang,
                                    'cannot parse tools/concepts.%s.json: %s' % (lang, e)))
                continue
            missing = sorted(needs - set(labels))
            if missing:
                findings.append(_f('ERROR', 'concept-dict-coverage', lang,
                                    '%d개 개념에 %s 표시명이 없다 (예: %s)'
                                    % (len(missing), lang, ', '.join(missing[:5]))))
            # 값이 아직 한국어면 사전에 넣기만 하고 번역을 안 한 것.
            untranslated = sorted(k for k, v in labels.items()
                                  if isinstance(v, str) and HANGUL_RE.search(v))
            if untranslated:
                findings.append(_f('ERROR', 'concept-dict-coverage', lang,
                                    '%d개 표시명의 값이 아직 한국어다 (예: %s)'
                                    % (len(untranslated), ', '.join(untranslated[:5]))))
            orphan = sorted(set(labels) - vocab)
            if orphan:
                findings.append(_f('WARN', 'concept-dict-coverage', lang,
                                    '%d개 라벨이 인덱스에 없는 개념이다 — 개념이 사라졌거나 '
                                    '오타 (예: %s)' % (len(orphan), ', '.join(orphan[:5]))))

    # 3d. hidden-lang-dict: STRINGS 밖에서 언어별 문구를 들고 있는 리터럴 사전.
    # `games.js`의 G2048_LADDER가 {ko, en}만 갖고 있어 일본어 모드에서 타일만
    # 영어로 나왔는데, 이런 "숨은 i18n"은 어떤 게이트에도 안 잡혔다(2026-07-28).
    ready = read_langs_ready(root)
    if ready:
        for fn in sorted(f for f in os.listdir(root) if f.endswith('.js')):
            try:
                text = open(os.path.join(root, fn), encoding='utf-8').read()
            except OSError:
                continue
            # 주석은 공백으로 지운다 — 주석 속 `{ko:'가'}` 예시가 ERROR가 되거나, 주석의
            # 아포스트로피(it's)가 괄호 짝 맞추기를 망쳐 진짜 사전을 놓치지 않게.
            text = _mask_js_comments(text)
            # 2026-10-16 확장: 예전엔 `var X = { ko: {` 한 모양만 봤다 — const·따옴표 키·
            # {en:…, ko:…} 순서·문자열 값({ko:'예', en:'yes'})·배열 안 객체 등은 전부
            # 통과했다. 이제 `ko` 키를 가진 **모든 객체 리터럴**을 찾아, 같은 객체의
            # 최상위 키에 LANGS_READY 언어가 다 있는지 본다. STRINGS 본체는 제외.
            skip = []
            sm = re.search(r'var\s+STRINGS\s*=\s*\{', text)
            if sm:
                blk = extract_balanced(text, text.index('{', sm.start()))
                if blk is not None:
                    skip.append((sm.start(), sm.start() + len(blk) + 64))
            seen = set()
            for m in re.finditer(r'[{,]\s*([\'"]?)ko\1\s*:', text):
                if any(a <= m.start() <= b for a, b in skip):
                    continue
                open_at = _enclosing_brace(text, m.start() + (0 if text[m.start()] == '{' else 0))
                if open_at is None or open_at in seen:
                    continue
                seen.add(open_at)
                block = extract_balanced(text, open_at)
                if block is None:
                    continue
                have = _top_keys(block)
                missing = [l for l in ready if l not in have]
                if missing:
                    line = text.count('\n', 0, open_at) + 1
                    findings.append(_f('ERROR', 'hidden-lang-dict', '%s:%d' % (fn, line),
                                        'STRINGS 밖의 언어 사전에 %s 항목이 없다 — 그 언어에서만 '
                                        '다른 언어 문구가 나온다. STRINGS로 옮기거나 항목을 채울 것'
                                        % ', '.join(missing)))

    # 4. <lang>-entry-orphan: doc-entries.<lang>.json entries must reference a
    # real ko entry name that also has a body in that language.
    ko_entries_path = os.path.join(root, 'tools', 'doc-entries.ko.json')
    try:
        ko_entry_names = {e['name'] for e in json.load(open(ko_entries_path, encoding='utf-8'))}
    except (OSError, json.JSONDecodeError) as e:
        ko_entry_names = None
        findings.append(_f('ERROR', 'entry-orphan', '-',
                            'cannot parse tools/doc-entries.ko.json: %s' % e))
    if ko_entry_names is not None:
        for lang in tr_langs:
            check = '%s-entry-orphan' % lang
            path = os.path.join(root, 'tools', 'doc-entries.%s.json' % lang)
            if not os.path.isfile(path):
                continue   # 아직 오버레이가 없는 언어 — 전부 ko 폴백이라 정상
            try:
                entries = json.load(open(path, encoding='utf-8'))
            except (OSError, json.JSONDecodeError) as e:
                entries = []
                findings.append(_f('ERROR', check, '-',
                                    'cannot parse tools/doc-entries.%s.json: %s' % (lang, e)))
            for e in entries:
                name = e.get('name', '-')
                if name not in ko_entry_names:
                    findings.append(_f('WARN', check, name,
                                        'doc-entries.%s.json entry has no ko counterpart' % lang))
                    continue
                rel = path_by_name.get(name)
                if rel is None or rel not in lang_files[lang]:
                    findings.append(_f('WARN', check, name,
                                        'doc-entries.%s.json entry has no %s body file'
                                        % (lang, lang)))

    # 4b. <lang>-relation-evidence: every typed relation in doc-entries.ko.json
    # needs a translated evidenceRef in each language overlay, whenever either
    # end of the relation has a body in that language. The relation block is
    # drawn on BOTH pages (outgoing on the source, incoming on the target), so
    # a missing translation puts a Korean sentence on a translated screen.
    # check_i18n_render.mjs renders a fixed list of screens and cannot see
    # these pages — 13 such leaks sat on master until 2026-09-24 (found while
    # measuring kgs-accuracy). A file check does not depend on which screens
    # a browser happens to visit.
    if ko_entry_names is not None:
        ko_entries = json.load(open(ko_entries_path, encoding='utf-8'))
        for lang in tr_langs:
            check = '%s-relation-evidence' % lang
            path = os.path.join(root, 'tools', 'doc-entries.%s.json' % lang)
            if not os.path.isfile(path):
                continue
            try:
                overlay = {e.get('name'): e for e in json.load(open(path, encoding='utf-8'))}
            except (OSError, json.JSONDecodeError):
                continue   # 4번이 이미 ERROR로 보고함
            def has_body(nm):
                rel = path_by_name.get(nm)
                return rel is not None and rel in lang_files[lang]
            for e in ko_entries:
                for r in e.get('relations', []):
                    tgt = r.get('target')
                    if not (has_body(e['name']) or has_body(tgt)):
                        continue   # 양쪽 다 ko 폴백 화면 — 한국어가 정상
                    ov = overlay.get(e['name'], {})
                    ok = any(x.get('target') == tgt and (x.get('evidenceRef') or '').strip()
                             for x in ov.get('relations', []))
                    if not ok:
                        findings.append(_f('ERROR', check, '%s->%s' % (e['name'], tgt),
                                            'relation evidenceRef has no %s translation in '
                                            'doc-entries.%s.json — the relation block shows '
                                            'Korean on the %s screen' % (lang, lang, lang)))

    # 5. data-topics: map docs' data-topics keys vs. that language's cluster
    # labels for the relevant galaxy.
    try:
        cluster_labels = load_cluster_labels(root)
    except Exception as e:
        cluster_labels = None
        findings.append(_f('ERROR', 'data-topics', '-',
                            'cannot load CLUSTER_LABELS_BY_LANG from build_index.py: %s' % e))

    if cluster_labels is not None:
        topics_re = re.compile(r'data-topics=\'(\{.*?\})\'', re.DOTALL)

        def check_map_doc(lang, rel, doc_label, expected_labels):
            path = os.path.join(root, 'docs', lang, rel)
            if not os.path.isfile(path):
                return  # missing-file is validate_routes' job
            text = open(path, encoding='utf-8').read()
            m = topics_re.search(text)
            if not m:
                findings.append(_f('ERROR', 'data-topics', doc_label,
                                    'no data-topics attribute found'))
                return
            try:
                topics = json.loads(m.group(1))
            except json.JSONDecodeError as e:
                findings.append(_f('ERROR', 'data-topics', doc_label,
                                    'data-topics is not valid JSON: %s' % e))
                return
            keys = set(topics.keys())
            for k in keys - expected_labels:
                findings.append(_f('ERROR', 'data-topics', doc_label,
                                    "data-topics key '%s' is not a known cluster label" % k))
            for k in expected_labels - keys:
                findings.append(_f('WARN', 'data-topics', doc_label,
                                    "cluster label '%s' missing from data-topics" % k))

        check_map_doc('ko', 'ai/map/ai-map', 'ai-map(ko)', galaxy_labels(cluster_labels, 'ko', 'AI'))
        for lang in tr_langs:
            if 'ai/map/ai-map' in lang_files.get(lang, {}):
                check_map_doc(lang, 'ai/map/ai-map', 'ai-map(%s)' % lang,
                              galaxy_labels(cluster_labels, lang, 'AI'))
        # dz-map은 한국어 문서 하나에 각 언어의 클러스터 라벨을 검색 키로 함께
        # 담는다. 그 언어의 Douzone 문서가 아직 없는데 키만 넣으면 검색에는
        # 잡히나 갈 곳이 없으므로, **그 언어에 실제 본문이 있는 갤럭시만** 센다.
        dz_expected = galaxy_labels(cluster_labels, 'ko', 'Douzone')
        for lang in tr_langs:
            if any(r.startswith('douzone/') for r in lang_files.get(lang, {})):
                dz_expected |= galaxy_labels(cluster_labels, lang, 'Douzone')
        check_map_doc('ko', 'douzone/map/dz-map', 'dz-map', dz_expected)

    # 6. strings-parity: STRINGS.ko vs 각 번역 언어의 키 집합.
    # STRINGS lives in i18n.js since the module split; fall back to index.html
    # so the check works across both layouts (older trees / future moves).
    index_text = None
    _read_err = None
    for _cand in ('i18n.js', 'index.html'):
        try:
            _t = open(os.path.join(root, _cand), encoding='utf-8').read()
        except OSError as e:
            _read_err = e
            continue
        if 'STRINGS' in _t:
            index_text = _t
            break
    if index_text is None:
        findings.append(_f('ERROR', 'strings-parity', '-',
                            'cannot read STRINGS source (i18n.js/index.html): %s' % _read_err))

    if index_text is not None:
        parsed = extract_strings_keys(index_text)
        if not parsed or 'ko' not in parsed:
            # A parse failure must fail loudly: silently skipping would turn
            # every future STRINGS refactor into an unchecked i18n blind spot.
            findings.append(_f('ERROR', 'strings-parity', '-',
                                "STRINGS.ko 파싱 실패 — i18n.js의 'var STRINGS = {' 구조가 바뀌었으면 extract_strings_keys를 함께 갱신할 것"))
        else:
            ko_keys = parsed['ko']
            for lang in sorted(k for k in parsed if k != 'ko'):
                keys = parsed[lang]
                for k in sorted(keys - ko_keys):
                    findings.append(_f('WARN', 'strings-parity', k,
                                        'STRINGS.%s has key not present in STRINGS.ko' % lang))
                for k in sorted(ko_keys - keys):
                    findings.append(_f('INFO', 'strings-parity', k,
                                        'STRINGS.ko has key not present in STRINGS.%s (falls back to ko)' % lang))

    return findings


LEVEL_ORDER = {'ERROR': 0, 'WARN': 1, 'INFO': 2}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    default_repo = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    parser.add_argument('--repo', default=default_repo)
    parser.add_argument('--drift', action='store_true',
                        help='번역 검수용 참고 신호(도식 좌표·숫자 차이)도 출력')
    args = parser.parse_args()

    sys.stdout.reconfigure(encoding='utf-8')
    findings = run(args.repo, args.drift)
    findings.sort(key=lambda f: (LEVEL_ORDER.get(f['level'], 9), f['check'], f['name']))
    for f in findings:
        print('[%s] %s | %s | %s' % (f['level'], f['check'], f['name'], f['message']))

    counts = {'ERROR': 0, 'WARN': 0, 'INFO': 0}
    for f in findings:
        counts[f['level']] = counts.get(f['level'], 0) + 1
    print('validate_i18n: %d errors, %d warnings, %d infos'
          % (counts['ERROR'], counts['WARN'], counts['INFO']))
    return 1 if counts['ERROR'] else 0


if __name__ == '__main__':
    sys.exit(main())
