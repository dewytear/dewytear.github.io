#!/usr/bin/env python3
"""Deterministically build knowledge-index.json from tools/doc-entries.json + list.

The LLM-authored raw data lives in tools/doc-entries.json — one object per doc
with {name, title, summary, concepts}. This script adds the *computed* fields
(section, related) and writes the site's knowledge-index.json. Given the same
inputs it always produces the same output, so the daily curator only needs to
add/update entries for new or changed docs and re-run this.

Usage:  python3 tools/build_index.py           # build + write
        python3 tools/build_index.py --check    # verify output matches on disk

related[]: rarity-weighted (idf) concept overlap. Two docs sharing rare concepts
rank higher than docs sharing common ones. Docs with little concept overlap are
topped up with same-folder neighbours (via: "folder") so most docs get 2-4.

Acceptance (2026-09-24, from the kgs-accuracy edge audit — dense inside a
System, sparse between Systems):
  · same folder (System): 2+ shared concepts, or 1 shared concept with df <= 3
  · across folders: 3+ shared, or 2 shared of which one has df <= 3 — a single
    shared concept, however rare, does not cross a System boundary
  · folder top-up skips dated articles (news-YYYYMMDD-*): a date folder is not
    a reading sequence, so its neighbours are not related by being neighbours
"""
import glob, json, math, os, re, sys

DATED = re.compile(r'^news-\d{8}-')   # dated articles: no folder top-up

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LIST = os.path.join(ROOT, 'list')
NOTE = {
    'ko': ('AI가 각 문서를 읽어 만든 구조적 지식 인덱스(요약·핵심개념·연관문서). '
           'related는 희소성 가중 개념 중복(via:concept) + 같은 폴더 보완(via:folder)으로 계산.'),
}
NOTE_DEFAULT = ('Structured knowledge index built by AI from every doc (summary, key '
                'concepts, related docs). related = idf-weighted concept overlap '
                '(via:concept) topped up with same-folder neighbours (via:folder).')


def langs():
    """Languages that have a raw-entries file: tools/doc-entries.<lang>.json."""
    out = []
    for p in sorted(glob.glob(os.path.join(ROOT, 'tools', 'doc-entries.*.json'))):
        out.append(os.path.basename(p).split('.')[1])
    return out


def entries_path(lang):
    return os.path.join(ROOT, 'tools', 'doc-entries.%s.json' % lang)


def out_path(lang):
    return os.path.join(ROOT, 'data', 'knowledge-index.%s.json' % lang)


# In-body internal links (same pattern as validate_routes.py) — the source of
# the computed citedBy backlinks below.
LINK_RE = re.compile(r'href="#!([^"]*)"')


def load_paths():
    """name -> fragment path under docs/<lang>/, in nav order (from `list`)."""
    tree = json.load(open(LIST, encoding='utf-8'))
    paths = {}

    def walk(nodes):
        for n in nodes:
            if n.get('children'):
                walk(n['children'])
            elif n.get('name') and n.get('path'):
                paths[n['name']] = n['path']
    walk(tree if isinstance(tree, list) else tree.get('children', tree))
    return paths


def load_sections(lang='ko'):
    """section path + nav order + folder groupings, from the `list` tree.

    Returns (sec_of, folder_docs, secl_of). `section` is CANONICAL — always
    built from the Korean folder titles, because it keys folder groupings,
    tools/clusters.json and the galaxy split. `secl_of` is its localized twin
    (folder `title_<lang>`, falling back to the Korean title) and exists only
    for display: breadcrumbs, citedBy paths, folder digests. Mixing the two
    would either break the joins or show Korean to English readers."""
    tree = json.load(open(LIST, encoding='utf-8'))
    sec_of, secl_of, order = {}, {}, []

    def title_l(n):
        return (lang != 'ko' and n.get('title_' + lang)) or n.get('title')

    def walk(nodes, path, lpath):
        for n in nodes:
            if n.get('children'):
                walk(n['children'],
                     path + [n['title']] if n.get('title') else path,
                     lpath + [title_l(n)] if n.get('title') else lpath)
            elif n.get('name') and not n.get('route'):
                sec_of[n['name']] = ' · '.join(path)
                secl_of[n['name']] = ' · '.join(lpath)
                order.append(n['name'])
    walk(tree if isinstance(tree, list) else tree.get('children', tree), [], [])
    folder_docs = {}
    for nm in order:
        folder_docs.setdefault(sec_of.get(nm, ''), []).append(nm)
    return sec_of, folder_docs, secl_of


def build(lang='ko'):
    # Non-Korean entry files are OVERLAYS: they carry only the docs (and
    # fields) that are translated; everything else inherits from Korean.
    # Concepts stay shared across languages so related[] and stats keep an
    # identical structure — only display fields (title, summary) localize.
    entries = json.load(open(entries_path('ko'), encoding='utf-8'))
    if lang != 'ko':
        overlay = {e['name']: e for e in json.load(open(entries_path(lang), encoding='utf-8'))}
        entries = [dict(base, **{k: v for k, v in overlay.get(base['name'], {}).items()
                                 # concepts도 덮지 않는다 — 개념은 언어 공통 구조라 ko가
                                 # 정본이다. 오버레이에 복사본이 있으면 ko를 고쳤을 때
                                 # 그 언어 그래프만 조용히 갈라졌다(2026-10-16 발견·제거).
                                 if k not in ('name', 'relations', 'concepts')})
                   for base in entries]
        # relations는 통째로 덮지 않는다 — target·type·source는 구조(언어 무관)라
        # ko가 정본이고, 화면에 보이는 근거 문구(evidenceRef)만 번역본으로 갈아끼운다.
        # 오버레이 형식: "relations": [{"target": "…", "evidenceRef": "…"}] (부분 가능).
        for e in entries:
            ov = overlay.get(e['name'], {})
            ev_by_target = {r.get('target'): r.get('evidenceRef')
                            for r in ov.get('relations', []) if r.get('evidenceRef')}
            if not ev_by_target or not e.get('relations'):
                continue
            e['relations'] = [dict(r, evidenceRef=ev_by_target[r['target']])
                              if r.get('target') in ev_by_target else r
                              for r in e['relations']]
    docs = [{'name': e['name'], 'title': e['title'].strip(),
             'summary': e['summary'].strip(),
             # 긴 요약(선택) — summary는 한 문장으로 두고 자세한 정리는 여기에.
             # 메타 설명·호버·llms.txt는 summary만, 검색·그래프 JSON은 둘 다 쓴다.
             **({'detail': e['detail'].strip()} if (e.get('detail') or '').strip() else {}),
             'concepts': [c.strip() for c in e['concepts'] if c.strip()],
             # Curated semantic relations (additive passthrough) — DISTINCT from
             # the computed `related` below. Author-declared {target,type,
             # evidenceRef,source}; omit key when a doc has none.
             **({'relations': e['relations']} if e.get('relations') else {})}
            for e in entries]

    sec_of, folder_docs, secl_of = load_sections(lang)
    for d in docs:
        d['section'] = sec_of.get(d['name'], '')
        # 표시용 현지화 경로(additive) — canonical section은 조인 키로 불변.
        secl = secl_of.get(d['name'], '')
        if secl and secl != d['section']:
            d['sectionL'] = secl

    # idf: rarer concepts weigh more when scoring shared-concept overlap.
    df = {}
    for d in docs:
        for c in set(d['concepts']):
            df[c] = df.get(c, 0) + 1
    N = len(docs)
    def weight(c):
        return math.log((N + 1) / df.get(c, 1))

    by_name = {d['name']: d for d in docs}
    for d in docs:
        dc = set(d['concepts'])
        scored = []
        for o in docs:
            if o['name'] == d['name']:
                continue
            shared = dc & set(o['concepts'])
            if not shared:
                continue
            # Deterministic shared order: heaviest concept first, ties by name
            # (set iteration is hash-randomized, so an explicit tiebreak is
            # required for a reproducible build).
            shared_sorted = sorted(shared, key=lambda c: (-weight(c), c))
            # Sum in that FIXED order — float addition is order-sensitive, and
            # summing over the raw set made near-ties flip between runs.
            score = sum(weight(c) for c in shared_sorted)
            scored.append((score, len(shared), o['name'], shared_sorted))
        scored.sort(key=lambda t: (-t[0], -t[1], t[2]))
        rel, picked = [], set()
        for score, ns, nm, sh in scored:
            if by_name[nm].get('section') == d.get('section'):
                ok = ns >= 2 or (ns == 1 and df[sh[0]] <= 3)
            else:
                # Crossing a System needs more than one shared word: 3+, or 2
                # with a rare anchor. Two common concepts (install + slash
                # command) or one homonym (metadata, query) no longer bridge.
                ok = ns >= 3 or (ns == 2 and min(df[c] for c in sh) <= 3)
            if ok:
                rel.append({'name': nm, 'title': by_name[nm]['title'],
                            'shared': sh[:3], 'via': 'concept'})
                picked.add(nm)
            if len(rel) >= 4:
                break
        if len(rel) < 2 and d.get('section') and not DATED.match(d['name']):
            for nm in folder_docs.get(d['section'], []):
                if nm == d['name'] or nm in picked or DATED.match(nm):
                    continue
                rel.append({'name': nm, 'title': by_name[nm]['title'],
                            'shared': [], 'via': 'folder'})
                picked.add(nm)
                if len(rel) >= 3:
                    break
        d['related'] = rel

    # citedBy: 본문 `#!` 링크의 역인덱스(백링크). 인덱스에 든 문서만 인용자로
    # 세고(Work Log 저널은 자연히 제외), 자기 링크·인덱스 밖 대상은 버린다.
    # 본문에 실재하는 링크만 쓰므로 개념 정직성 규칙과 정합. additive 계산
    # 필드 — 인용이 없으면 키 자체를 생략한다(related 계산과는 완전 독립).
    paths = load_paths()
    nav_pos = {nm: i for i, nm in enumerate(paths)}
    cited = {}
    for d in docs:
        rel_path = paths.get(d['name'])
        if not rel_path:
            continue
        fp = os.path.join(ROOT, 'docs', lang, rel_path)
        if not os.path.exists(fp):
            fp = os.path.join(ROOT, 'docs', 'ko', rel_path)   # 번역 폴백 계층
        try:
            body = open(fp, encoding='utf-8').read()
        except OSError:
            continue
        for target in set(LINK_RE.findall(body)):
            if target != d['name'] and target in by_name:
                cited.setdefault(target, []).append(d['name'])
    for d in docs:
        citers = cited.get(d['name'])
        if citers:
            d['citedBy'] = sorted(citers, key=lambda nm: nav_pos.get(nm, 1 << 30))

    labels = CLUSTER_LABELS_BY_LANG.get(lang, CLUSTER_LABELS)
    stats = build_stats(docs, labels)
    # Per-galaxy stats: the same aggregation scoped to one top-level category
    # (the section's first segment — "AI", "Douzone", …). Galaxy map pages
    # (data-section-prefix) hydrate every block from their own galaxy here,
    # while the graph and cross-galaxy views keep using the global stats.
    galaxies = {}
    for d in docs:
        g = d['section'].split(' · ')[0] if d['section'] else ''
        if g:
            galaxies.setdefault(g, []).append(d)
    stats['galaxies'] = {g: build_stats(members, labels)
                         for g, members in sorted(galaxies.items())}
    return {'schemaVersion': 2, 'note': NOTE.get(lang, NOTE_DEFAULT),
            'docCount': len(docs), 'stats': stats, 'docs': docs}


# Cluster display names for the Knowledge Map page, keyed by section path.
# Per-wiki config in tools/clusters.json — {lang: [[section, label], …]};
# new clusters must be added to EVERY language there. A missing file just
# means no named clusters (fresh wikis bootstrap fine without one), so the
# plugin bundle ships the engine without dewytear-specific section names.
def _load_cluster_labels():
    path = os.path.join(ROOT, 'tools', 'clusters.json')
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


CLUSTER_LABELS_BY_LANG = _load_cluster_labels()
# Backward-compatible alias (Korean is the source language).
CLUSTER_LABELS = CLUSTER_LABELS_BY_LANG.get('ko', [])


def build_stats(docs, cluster_labels=None):
    """Deterministic aggregation the site renders live on the 지식 지도 page.

    Everything here derives from the entries alone (no clock, no randomness),
    so the same inputs always produce the same stats and --check stays valid.
    """
    if cluster_labels is None:
        cluster_labels = CLUSTER_LABELS
    by_name = {d['name']: d for d in docs}
    label_of = dict(cluster_labels)

    # Cluster membership is a subtree match: a doc belongs to the cluster
    # whose section is the LONGEST prefix of the doc's section path. Exact
    # equality alone silently dropped docs nested in sub-folders (e.g. the
    # 4 docs under "… News & Articles · 2026 · 04. AI 2040: Plan A"), and
    # longest-match keeps a doc in exactly one cluster even if a sub-folder
    # is later promoted to its own cluster.
    _sections = sorted((s for s, _ in cluster_labels), key=len, reverse=True)

    def cluster_of(section):
        for cs in _sections:
            if section == cs or section.startswith(cs + ' · '):
                return cs
        return None

    # In-degree over related links = "how often docs point here".
    indeg = {}
    for d in docs:
        for r in d['related']:
            indeg[r['name']] = indeg.get(r['name'], 0) + 1

    # Clusters in the fixed display order, each with its own top hub.
    clusters = []
    for section, label in cluster_labels:
        members = [d for d in docs if cluster_of(d['section']) == section]
        if not members:
            continue
        hub = max(members, key=lambda d: (indeg.get(d['name'], 0), d['name']))
        clusters.append({'label': label, 'section': section, 'count': len(members),
                         'hub': {'name': hub['name'], 'title': hub['title'],
                                 'refs': indeg.get(hub['name'], 0)}})

    # Overall hubs: most-referenced docs (ties by name for determinism).
    # related[] may point outside the given doc subset (cross-galaxy links
    # when building per-galaxy stats) — only docs in the subset qualify.
    hubs = sorted(((n, c) for n, c in indeg.items()), key=lambda t: (-t[1], t[0]))
    hubs = [{'name': n, 'title': by_name[n]['title'], 'refs': c}
            for n, c in hubs if c >= 6 and n in by_name]

    # Concept frequency + cluster spread (bridges connect 3+ clusters).
    freq, spread = {}, {}
    for d in docs:
        _cs = cluster_of(d['section'])
        cl = label_of[_cs] if _cs else d['section']
        for c in set(d['concepts']):
            freq[c] = freq.get(c, 0) + 1
            spread.setdefault(c, set()).add(cl)
    top_concepts = sorted(freq.items(), key=lambda t: (-t[1], t[0]))[:16]
    bridges = sorted(((c, n) for c, n in freq.items() if len(spread[c]) >= 3),
                     key=lambda t: (-len(spread[t[0]]), -t[1], t[0]))[:8]

    return {
        'docCount': len(docs),
        'conceptCount': len(freq),
        'clusters': clusters,
        'hubs': hubs,
        'topConcepts': [{'c': c, 'n': n} for c, n in top_concepts],
        'bridges': [{'c': c, 'n': freq[c],
                     'clusters': sorted(spread[c])} for c, n in bridges],
    }


def dump(obj):
    return json.dumps(obj, ensure_ascii=False, indent=1)


if __name__ == '__main__':
    # Every language with a doc-entries file gets its own index; --check
    # verifies all of them (any drift fails the run).
    failed = False
    for lang in langs():
        out = build(lang)
        text = dump(out)
        target = out_path(lang)
        if '--check' in sys.argv:
            cur = open(target, encoding='utf-8').read() if os.path.exists(target) else ''
            if cur.strip() == text.strip():
                print('OK: %s is up to date (%d docs)' % (os.path.basename(target), out['docCount']))
            else:
                print('DRIFT: %s differs from a fresh build. Run without --check to rewrite.'
                      % os.path.basename(target))
                failed = True
        else:
            open(target, 'w', encoding='utf-8').write(text)
            print('wrote %s (%d docs)' % (os.path.basename(target), out['docCount']))
    sys.exit(1 if failed else 0)
