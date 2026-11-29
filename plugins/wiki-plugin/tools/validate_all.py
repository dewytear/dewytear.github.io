"""Aggregate the tools/validate_*.py checks into one report.

Each sibling module (validate_docs, validate_routes, validate_i18n,
validate_graph, validate_design) exposes run(root) -> list[dict] findings. This script does
not duplicate their logic — it loads whichever ones exist, runs them, and
prints a combined report. Missing modules degrade to a WARN, not a crash.

WARN 래칫 (2026-11-30). WARN은 머지를 막지 않는다. 그래서 늘 떠 있는 검토 신호
십여 건 사이에 **새로 뜬 WARN이 묻혔다** — 공유 카드의 수치가 낡았다는
og-card-drift가 문서 8편이 늘어나는 동안 매 실행마다 떴는데 아무도 보지 않았다.
"WARN은 검토 후 보정하거나 사유를 남긴다"는 규칙이 글로만 있었기 때문이다.

이제 그 검토를 파일로 남긴다. tools/warn-baseline.json에 **사유와 함께 등록된
WARN만** 통과하고, 등록되지 않은 WARN은 ERROR(unreviewed-warn)다. 새 WARN이 뜨면
고치거나, 봤다는 사실과 그대로 두는 이유를 적어야 한다. 더는 뜨지 않는 등록분은
INFO로 알리고 `--prune-baseline`으로 걷어낸다. 파일이 없으면 래칫은 꺼진다
(플러그인을 받은 다른 위키가 갑자기 막히지 않게).
"""
import argparse
import importlib.util
import json
import os
import sys

MODULE_NAMES = ['validate_docs', 'validate_routes', 'validate_i18n', 'validate_graph', 'validate_design']

_LEVEL_ORDER = {'ERROR': 0, 'WARN': 1, 'INFO': 2}

BASELINE_REL = os.path.join('tools', 'warn-baseline.json')
RATCHET = 'warn-baseline'      # 요약 표에 나오는 가상 모듈 이름
MIN_WHY = 10                   # "ok" 같은 빈 사유를 막는 최소 길이
INFO_FOLD = 3                  # 같은 검사의 INFO는 이만큼만 보이고 나머지는 건수로


def load_baseline(root):
    """-> (accepted: {(check, name): why} | None, problems: [finding]). None = 파일 없음."""
    path = os.path.join(root, BASELINE_REL)
    if not os.path.isfile(path):
        return None, []
    try:
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
    except (OSError, ValueError) as e:
        return {}, [{'level': 'ERROR', 'check': 'warn-baseline-invalid', 'name': '-',
                     'message': f'{BASELINE_REL}을 읽지 못함: {e}'}]
    accepted, problems = {}, []
    for i, e in enumerate(data.get('accepted', [])):
        check, name, why = e.get('check'), e.get('name'), (e.get('why') or '').strip()
        if not check or not name:
            problems.append({'level': 'ERROR', 'check': 'warn-baseline-invalid', 'name': f'#{i}',
                             'message': 'accepted 항목에 check·name이 없음'})
            continue
        if len(why) < MIN_WHY:
            problems.append({'level': 'ERROR', 'check': 'warn-baseline-invalid',
                             'name': f'{check}:{name}',
                             'message': f'why(사유)가 비었거나 너무 짧음 — 왜 그대로 두는지 {MIN_WHY}자 이상으로'})
            continue
        accepted[(check, name)] = why
    return accepted, problems


def apply_ratchet(root, per_module):
    """등록되지 않은 WARN을 ERROR로 올리고, 래칫 자체의 findings를 돌려준다.

    -> (findings, stats | None). stats = {'accepted': n, 'new': n, 'stale': [(check, name)]}"""
    accepted, findings = load_baseline(root)
    if accepted is None:
        return [{'level': 'INFO', 'check': 'warn-baseline-missing', 'name': '-',
                 'message': f'{BASELINE_REL} 없음 — WARN 래칫이 꺼져 있다(새 WARN이 머지를 막지 않음)'}], None
    fired = {}
    for name, fs in per_module.items():
        for f in fs:
            if f['level'] == 'WARN':
                fired.setdefault((f['check'], f['name']), f)
    new = sorted(k for k in fired if k not in accepted)
    for check, name in new:
        findings.append({
            'level': 'ERROR', 'check': 'unreviewed-warn', 'name': f'{check}:{name}',
            'message': '새 WARN — 고치거나, 그대로 둘 이유가 있으면 '
                       f'{BASELINE_REL}의 accepted에 {{"check": "{check}", "name": "{name}", "why": "…"}}로 등록'})
    stale = sorted(k for k in accepted if k not in fired)
    for check, name in stale:
        findings.append({
            'level': 'INFO', 'check': 'warn-baseline-stale', 'name': f'{check}:{name}',
            'message': '등록돼 있지만 더는 뜨지 않음 — python3 tools/validate_all.py --prune-baseline으로 걷어낸다'})
    return findings, {'accepted': len(fired) - len(new), 'new': len(new), 'stale': stale}


def prune_baseline(root, stale):
    path = os.path.join(root, BASELINE_REL)
    with open(path, encoding='utf-8') as f:
        data = json.load(f)
    gone = set(stale)
    data['accepted'] = [e for e in data.get('accepted', [])
                        if (e.get('check'), e.get('name')) not in gone]
    with open(path, 'w', encoding='utf-8') as f:
        f.write(json.dumps(data, ensure_ascii=False, indent=1) + '\n')


def _sort_key(f):
    return (_LEVEL_ORDER.get(f['level'], 3), f['check'], f['name'])


def _load_module(root, name):
    path = os.path.join(root, 'tools', f'{name}.py')
    if not os.path.isfile(path):
        return None
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def run_all(root):
    """Returns (per_module_findings: dict[str, list[dict]], missing: list[str])."""
    per_module = {}
    missing = []
    for name in MODULE_NAMES:
        try:
            mod = _load_module(root, name)
        except Exception as e:
            per_module[name] = [{
                'level': 'ERROR', 'check': 'validator-crash', 'name': '-',
                'message': f'{name} 로드 실패: {e}',
            }]
            continue
        if mod is None:
            missing.append(name)
            continue
        try:
            per_module[name] = mod.run(root)
        except Exception as e:
            per_module[name] = [{
                'level': 'ERROR', 'check': 'validator-crash', 'name': '-',
                'message': f'{name}.run() 예외: {e}',
            }]
    return per_module, missing


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except AttributeError:
        pass

    default_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    parser = argparse.ArgumentParser(description='Run all tools/validate_*.py checks.')
    parser.add_argument('--repo', default=default_root)
    parser.add_argument('--json', action='store_true', help='Dump all findings as a JSON array instead of text.')
    parser.add_argument('--all', action='store_true',
                        help='INFO를 접지 않고 전부 출력한다(기본: 같은 검사의 INFO는 앞 3줄 + 건수).')
    parser.add_argument('--prune-baseline', action='store_true',
                        help='warn-baseline.json에서 더는 뜨지 않는 등록분을 지운다.')
    args = parser.parse_args()

    per_module, missing = run_all(args.repo)
    ratchet_findings, ratchet = apply_ratchet(args.repo, per_module)
    if args.prune_baseline:
        if ratchet and ratchet['stale']:
            prune_baseline(args.repo, ratchet['stale'])
            print(f"pruned {len(ratchet['stale'])} stale entr{'y' if len(ratchet['stale']) == 1 else 'ies'} "
                  f"from {BASELINE_REL}")
            ratchet_findings = [f for f in ratchet_findings if f['check'] != 'warn-baseline-stale']
        else:
            print(f'{BASELINE_REL}: 걷어낼 등록분 없음')
    per_module[RATCHET] = ratchet_findings

    if args.json:
        all_findings = []
        for name, findings in per_module.items():
            for f in findings:
                all_findings.append({'module': name, **f})
        for name in missing:
            all_findings.append({'module': name, 'level': 'ERROR', 'check': 'validate-all',
                                  'name': '-', 'message': f'{name} not found'})
        print(json.dumps(all_findings, ensure_ascii=False, indent=2))
        total_errors = sum(1 for f in all_findings if f['level'] == 'ERROR')
        sys.exit(1 if total_errors else 0)

    summary_rows = []
    total = {'ERROR': 0, 'WARN': 0, 'INFO': 0}

    for name in MODULE_NAMES + [RATCHET]:
        print(f"== {name} ==")
        if name in missing:
            # 검증기 파일이 없으면 그 검사 전체가 조용히 빠진다 — 예전엔 WARN이라
            # validate_design을 지워도 도식 넘침 ERROR가 0으로 집계됐다(2026-10-16).
            print(f"[ERROR] validate-all | - | {name} not found — 이 검증기의 검사가 통째로 빠집니다")
            summary_rows.append((name, 1, 0, 0))
            total['ERROR'] += 1
            continue
        findings = sorted(per_module.get(name, []), key=_sort_key)
        counts = {'ERROR': 0, 'WARN': 0, 'INFO': 0}
        # INFO는 접는다. 예전엔 stale-doc 146줄·synonym-concept 44줄이 매번 쏟아져
        # 그 위의 WARN이 화면 밖으로 밀려났다 — 신호가 소음에 묻힌 한 원인이었다.
        info_total, info_shown = {}, {}
        for f in findings:
            if f['level'] == 'INFO':
                info_total[f['check']] = info_total.get(f['check'], 0) + 1
        for f in findings:
            counts[f['level']] = counts.get(f['level'], 0) + 1
            total[f['level']] = total.get(f['level'], 0) + 1
            if f['level'] == 'INFO' and not args.all and info_total[f['check']] > 2 * INFO_FOLD:
                info_shown[f['check']] = info_shown.get(f['check'], 0) + 1
                if info_shown[f['check']] > INFO_FOLD:
                    if info_shown[f['check']] == INFO_FOLD + 1:
                        print(f"[INFO] {f['check']} | … | 외 {info_total[f['check']] - INFO_FOLD}건 (--all로 전체)")
                    continue
            print(f"[{f['level']}] {f['check']} | {f['name']} | {f['message']}")
        summary_rows.append((name, counts['ERROR'], counts['WARN'], counts['INFO']))

    print()
    print(f"{'module':<16}{'errors':>8}{'warnings':>10}{'infos':>8}")
    for name, e, w, i in summary_rows:
        print(f"{name:<16}{e:>8}{w:>10}{i:>8}")
    print(f"{'TOTAL':<16}{total['ERROR']:>8}{total['WARN']:>10}{total['INFO']:>8}")
    if ratchet is not None:
        print(f"WARN 래칫: 등록된 WARN {ratchet['accepted']} · 새 WARN {ratchet['new']}"
              + (' — 새 WARN은 위 unreviewed-warn(ERROR)로 집계' if ratchet['new'] else ''))

    sys.exit(1 if total['ERROR'] else 0)


if __name__ == '__main__':
    main()
