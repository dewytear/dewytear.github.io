"""Validate the structural health of data/knowledge-index.ko.json's doc graph.

Checks operate purely on the index (docs[], stats.clusters) — no filesystem
doc bodies are read here (see validate_docs.py for that). Findings are
heuristics tuned for low false positives; only "dangling-ref" is an
objective-breakage ERROR.

Interpretation rule (see CLAUDE.md "지식 그래프 WARN 해석 규칙"):
`isolated-doc`, `wrong-cluster`, and `generic-concept` are REVIEW SIGNALS, not
defects. A sparsely-connected doc is often correct — some docs (sequential
lecture/reference pages, already linked to neighbours via "folder") have no
reason to share concepts with others. Do NOT silence these WARNs by adding
concepts that are not genuinely in the doc's body: that distorts the graph and,
because a single-shared-concept edge requires df<=3, bumping a borderline
concept's df from 3 to 4 can sever a neighbour's only edge (whack-a-mole). Only
enrich when a link is truly missing, and only with concepts real to the body.
"""
import argparse
import difflib
import importlib.util
import json
import os
import statistics
import sys

GENERIC_CONCEPT_SHARE = 0.20
SYNONYM_RATIO = 0.8
SYNONYM_MAX_LEN_DIFF = 4
WRONG_CLUSTER_MARGIN = 2
WRONG_CLUSTER_MIN_CONCEPTS = 3
WRONG_CLUSTER_DENSITY_RATIO = 1.5   # 상대 클러스터 밀도가 자기 밀도의 1.5배를 넘어야 WARN
OVER_CONNECTED_MIN_INDEGREE = 8


def _load_build_index(root):
    """Load tools/build_index.py as a module to reuse CLUSTER_LABELS_BY_LANG.

    The module has an `if __name__ == '__main__':` guard, so importing it
    under a non-'__main__' name does not trigger CLI execution.
    """
    path = os.path.join(root, 'tools', 'build_index.py')
    spec = importlib.util.spec_from_file_location('build_index_ref', path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _load_index(root):
    path = os.path.join(root, 'data', 'knowledge-index.ko.json')
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def _finding(level, check, name, message):
    return {'level': level, 'check': check, 'name': name, 'message': message}


def _check_dangling_ref(docs, by_name):
    findings = []
    for d in docs:
        for r in d.get('related', []):
            rn = r.get('name')
            if rn not in by_name:
                findings.append(_finding(
                    'ERROR', 'dangling-ref', d['name'],
                    f"related에 존재하지 않는 문서 '{rn}' 참조"))
    return findings


# 큐레이트된 의미 관계(relations)의 무결성. 자동 related와 달리 사람이 손으로
# 적으므로 오타·미존재 target·미정의 타입을 기계로 잡는다. 어휘는 doc-entries
# 커레이터가 쓰는 5종으로 동결(방향은 A→target).
RELATION_TYPES = {'prerequisite', 'implements', 'example-of', 'evidence-for', 'supersedes'}


def _check_relations(docs, by_name):
    findings = []
    # (source, target) → 타입 집합, 상충(맞물림) 검사용.
    seen = {}
    for d in docs:
        for r in d.get('relations', []):
            tgt, typ = r.get('target'), r.get('type')
            if tgt not in by_name:
                findings.append(_finding(
                    'ERROR', 'relations-dangling-ref', d['name'],
                    f"relations에 존재하지 않는 문서 '{tgt}' 참조"))
            if typ not in RELATION_TYPES:
                findings.append(_finding(
                    'ERROR', 'relations-unknown-type', d['name'],
                    f"relations에 미정의 타입 '{typ}' (허용: {', '.join(sorted(RELATION_TYPES))})"))
            if not (r.get('evidenceRef') or '').strip():
                findings.append(_finding(
                    'WARN', 'relations-missing-evidence', d['name'],
                    f"relations({tgt})에 evidenceRef 근거가 비어 있음"))
            seen[(d['name'], tgt, typ)] = True
    # 상충: 같은 타입이 A→B와 B→A로 동시에 있으면 방향 모순(prerequisite/
    # supersedes 같은 비대칭 관계에서 특히 문제).
    for (s, t, typ) in seen:
        if typ in ('prerequisite', 'supersedes', 'implements', 'example-of') and (t, s, typ) in seen:
            findings.append(_finding(
                'WARN', 'relations-conflict', s,
                f"'{s}'↔'{t}' 이 '{typ}' 관계로 상호 지정됨(방향 모순 검토)"))
    return findings


def _check_prerequisite_direction(docs, root):
    """선행지식(prerequisite)이 거꾸로 적힌 것을 생성일로 잡는다.

    규약: `A → B prerequisite`는 "A를 먼저 읽는다"(tools/schema.md). 그런데 새 문서를
    쓰면서 "이 글은 저 글을 전제한다"를 **새 문서의 엔트리**에 적으면 방향이 뒤집힌다.
    2026-11-30 전체 점검에서 66건 중 27건이 이렇게 거꾸로였고, 그때까지 어떤 게이트도
    방향을 보지 않았다(target 존재·타입·근거 유무만 봤다).

    방향 자체는 뜻의 문제라 기계가 판정할 수 없다. 대신 대리 신호를 쓴다 — 선행지식을
    내보내는 문서(A)가 대상(B)보다 **나중에 만들어졌으면** 의심한다. 나중에 쓴 글이 먼저
    쓴 글의 선행지식인 경우는 드물다. 정정 전 데이터에서 이 신호는 뒤집힌 27건을 전부
    잡았고, 정정 뒤에는 3건만 남았다(모두 실제로 맞는 방향). 맞는 방향이면
    tools/warn-baseline.json에 사유와 함께 등록한다.

    생성일은 data/doc-dates.json의 `c`. 파일이 없거나 날짜가 없는 문서는 건너뛴다
    (날짜 누락은 validate_routes의 missing-date가 따로 막는다)."""
    path = os.path.join(root, 'data', 'doc-dates.json')
    try:
        with open(path, encoding='utf-8') as f:
            dates = json.load(f).get('docs', {})
    except (OSError, ValueError):
        return []

    def created(name):
        v = dates.get(name)
        return v.get('c') if isinstance(v, dict) else None

    findings = []
    for d in docs:
        for r in d.get('relations', []):
            if r.get('type') != 'prerequisite':
                continue
            src, tgt = d['name'], r.get('target')
            a, b = created(src), created(tgt)
            if a and b and a > b:
                findings.append(_finding(
                    'WARN', 'prerequisite-newer-source', f'{src}>{tgt}',
                    f"'{src}'({a[:10]})가 더 먼저 만들어진 '{tgt}'({b[:10]})의 선행지식으로 적혀 있음 — "
                    f"'{src}'가 '{tgt}'를 전제하는 것이라면 관계를 '{tgt}'의 엔트리로 옮긴다"
                    f"(target: {src}). 방향이 맞으면 warn-baseline.json에 사유 등록"))
    return findings


def _check_isolated_doc(docs, indeg):
    findings = []
    for d in docs:
        name = d['name']
        if indeg.get(name, 0) > 0:
            continue
        related = d.get('related', [])
        has_concept_edge = any(r.get('via') == 'concept' for r in related)
        if has_concept_edge:
            findings.append(_finding(
                'INFO', 'isolated-doc', name,
                "다른 문서가 이 문서를 참조하지 않음(in-degree 0), "
                "본인 concept 연관은 있음"))
        else:
            findings.append(_finding(
                'WARN', 'isolated-doc', name,
                "다른 문서가 이 문서를 참조하지 않고(in-degree 0), "
                "본인 related도 folder 연관뿐(개념 중복 없음)"))
    return findings


def _check_over_connected(docs, indeg):
    findings = []
    values = [indeg.get(d['name'], 0) for d in docs]
    if len(values) < 2:
        return findings
    mean = statistics.mean(values)
    stdev = statistics.pstdev(values)
    threshold = mean + 2 * stdev
    for d in docs:
        name = d['name']
        c = indeg.get(name, 0)
        if c >= OVER_CONNECTED_MIN_INDEGREE and c > threshold:
            findings.append(_finding(
                'INFO', 'over-connected', name,
                f"in-degree {c} > 평균+2*표준편차({threshold:.1f}) — "
                "허브일 수 있으니 검토"))
    return findings


def _check_wrong_cluster(docs, cluster_labels):
    findings = []
    label_of_section = dict(cluster_labels)
    # concept frequency pool per cluster label (section -> label already
    # resolved); docs outside any known cluster label are skipped for pool
    # membership but still checked against pools that do exist.
    docs_by_label = {}
    for d in docs:
        label = label_of_section.get(d.get('section'))
        if label is None:
            continue
        docs_by_label.setdefault(label, []).append(d)

    if len(docs_by_label) < 2:
        return findings

    def pool_for(label, exclude_name):
        pool = {}
        for d in docs_by_label.get(label, []):
            if d['name'] == exclude_name:
                continue
            for c in d.get('concepts', []):
                pool[c] = pool.get(c, 0) + 1
        return pool

    for d in docs:
        name = d['name']
        own_label = label_of_section.get(d.get('section'))
        if own_label is None:
            continue
        concepts = d.get('concepts', [])
        if len(concepts) < WRONG_CLUSTER_MIN_CONCEPTS:
            continue
        own_pool = pool_for(own_label, name)
        own_score = sum(1 for c in concepts if c in own_pool)
        best_other_label, best_other_score = None, -1
        for label in docs_by_label:
            if label == own_label:
                continue
            other_pool = pool_for(label, name)
            score = sum(1 for c in concepts if c in other_pool)
            if score > best_other_score:
                best_other_label, best_other_score = label, score
        # 2026-10-19: 원점수는 큰 클러스터에 끌린다 — 뉴스(18편)는 어휘 풀이 넓어 거의
        # 모든 문서가 '뉴스가 더 맞다'로 나와 WARN 26건 중 대부분이 소음이었다. 풀 크기의
        # 제곱근으로 나눈 밀도로 한 번 더 걸러, 원점수 차이와 밀도 차이가 둘 다 날 때만 띄운다.
        def density(label, score):
            n_docs = max(1, len(docs_by_label.get(label, [])) - (1 if label == own_label else 0))
            return score / (n_docs ** 0.5)
        if (best_other_label is not None
                and best_other_score >= own_score + WRONG_CLUSTER_MARGIN
                and density(best_other_label, best_other_score) > density(own_label, own_score) * WRONG_CLUSTER_DENSITY_RATIO):
            findings.append(_finding(
                'WARN', 'wrong-cluster', name,
                f"own {own_label} {own_score}점 vs {best_other_label}클러스터 {best_other_score}점 "
                f"(밀도 {density(own_label, own_score):.2f} vs {density(best_other_label, best_other_score):.2f})"))
    return findings


def _check_generic_concept(docs):
    findings = []
    total = len(docs)
    if total == 0:
        return findings
    freq = {}
    for d in docs:
        for c in set(d.get('concepts', [])):
            freq[c] = freq.get(c, 0) + 1
    threshold = total * GENERIC_CONCEPT_SHARE
    for c, n in sorted(freq.items(), key=lambda t: (-t[1], t[0])):
        if n > threshold:
            share = n / total
            # name은 개념 자체 — '-'로 두면 warn-baseline에 한 번 등록한 것이
            # 앞으로 뜰 다른 일반 개념까지 통과시킨다(2026-11-30).
            findings.append(_finding(
                'WARN', 'generic-concept', c,
                f"'{c}' 개념이 {n}/{total}개 문서({share:.0%})에 등장 — 너무 일반적"))
    return findings


def _check_synonym_concept(docs):
    findings = []
    counts = {}
    for d in docs:
        for c in d.get('concepts', []):
            counts[c] = counts.get(c, 0) + 1

    concepts = sorted(counts.keys())
    seen = set()
    for i, a in enumerate(concepts):
        for b in concepts[i + 1:]:
            key = (a, b)
            if key in seen:
                continue
            seen.add(key)
            if counts[a] == 1 and counts[b] == 1:
                continue
            a_l, b_l = a.lower(), b.lower()
            if a_l == b_l:
                continue
            contained = a_l in b_l or b_l in a_l
            len_diff = abs(len(a_l) - len(b_l))
            if contained and len_diff <= SYNONYM_MAX_LEN_DIFF:
                findings.append(_finding(
                    'INFO', 'synonym-concept', '-',
                    f"'{a}'(n={counts[a]}) / '{b}'(n={counts[b]}) — 포함 관계, "
                    "동의어보다 상하위 개념일 수 있음"))
                continue
            ratio = difflib.SequenceMatcher(None, a_l, b_l).ratio()
            if not contained and ratio >= SYNONYM_RATIO:
                findings.append(_finding(
                    'WARN', 'synonym-concept', '-',
                    f"'{a}'(n={counts[a]}) / '{b}'(n={counts[b]}) — 유사도 {ratio:.2f}, 동의어 의심"))
    return findings


def run(root):
    index = _load_index(root)
    docs = index.get('docs', [])
    by_name = {d['name']: d for d in docs}

    indeg = {}
    for d in docs:
        for r in d.get('related', []):
            indeg[r['name']] = indeg.get(r['name'], 0) + 1

    build_index_mod = _load_build_index(root)
    cluster_labels = build_index_mod.CLUSTER_LABELS_BY_LANG.get('ko', [])

    findings = []
    findings += _check_dangling_ref(docs, by_name)
    findings += _check_relations(docs, by_name)
    findings += _check_prerequisite_direction(docs, root)
    findings += _check_isolated_doc(docs, indeg)
    findings += _check_over_connected(docs, indeg)
    findings += _check_wrong_cluster(docs, cluster_labels)
    findings += _check_generic_concept(docs)
    findings += _check_synonym_concept(docs)
    return findings


_LEVEL_ORDER = {'ERROR': 0, 'WARN': 1, 'INFO': 2}


def _sort_key(f):
    return (_LEVEL_ORDER.get(f['level'], 3), f['check'], f['name'])


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except AttributeError:
        pass

    parser = argparse.ArgumentParser(description='Validate the knowledge graph structure.')
    default_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    parser.add_argument('--repo', default=default_root)
    args = parser.parse_args()

    findings = run(args.repo)
    findings.sort(key=_sort_key)

    counts = {'ERROR': 0, 'WARN': 0, 'INFO': 0}
    for f in findings:
        print(f"[{f['level']}] {f['check']} | {f['name']} | {f['message']}")
        counts[f['level']] = counts.get(f['level'], 0) + 1

    print(f"validate_graph: {counts['ERROR']} errors, {counts['WARN']} warnings, {counts['INFO']} infos")
    sys.exit(1 if counts['ERROR'] else 0)


if __name__ == '__main__':
    main()
