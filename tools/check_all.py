#!/usr/bin/env python3
"""Run EVERY python gate the CI validate-all job runs, in the same order.

Why this exists (2026-08-03). The CI job is eight separate steps; locally they
were being run piecemeal from memory, and twice a late edit slipped past the
one gate that wasn't re-run afterwards:
  - #375: a Work Log edit after `build_ai_export.py` had already been run —
    CI failed on feed/llms drift.
  - #381: `tools/concepts.*.json`·`og-card.html` edits after
    `check_plugin_sync.py` had already been run — CI failed on bundle drift.
The failure mode is not "didn't know the gate" but "gate ran before the last
edit". The fix is mechanical: one command that runs the whole battery LAST,
after every edit and regeneration, exactly as CI will.

Green here == green on the CI validate-all job (same scripts, same order,
same flags). The two browser jobs (diagram-bounds · i18n-render) are separate
CI jobs and need a headless Chromium — `tools/browser_check.sh` starts the
server and browser and runs them; this script reminds you when to.

Diff gates (worklog·cachebuster·translation·plugin version) compare COMMITS
(base...HEAD) — uncommitted edits are invisible to them. So this script refuses
to call a dirty working tree green: commit first (amend is fine), then run it.
`--allow-dirty` runs anyway for debugging, but the verdict is then not CI's.

Usage:  python3 tools/check_all.py [--base origin/master] [--allow-dirty]
"""
import argparse
import os
import subprocess
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# (label, argv builder, needs_base) — mirrors .github/workflows/validate.yml
STEPS = [
    ('validate_all',          lambda b: ['tools/validate_all.py'],                 False),
    # 사이트가 실제로 읽는 data/knowledge-index.*.json의 신선도. export·prerender는
    # build_index.build()를 메모리에서 다시 돌려 이 파일을 보지 않으므로, 이 단계가
    # 없으면 인덱스를 재생성하지 않은 PR이 전부 초록으로 지나갔다(2026-10-16 발견).
    ('build_index chk',       lambda b: ['tools/build_index.py', '--check'],      False),
    ('build_ai_export chk',   lambda b: ['tools/build_ai_export.py', '--check'],   False),
    ('build_prerender chk',   lambda b: ['tools/build_prerender.py', '--check'],   False),
    ('map fallbacks chk',     lambda b: ['tools/build_map_fallbacks.py', '--check'], False),
    # MCP 서버가 내주는 스킬 번들(worker/skills.generated.js)의 신선도 — 이 저장소 전용.
    ('mcp skills chk',        lambda b: ['tools/build_mcp_skills.py', '--check'],  False),
    ('check_plugin_sync',     lambda b: ['tools/check_plugin_sync.py', '--base', b], True),
    ('check_worklog',         lambda b: ['tools/check_worklog.py', '--base', b],   True),
    ('check_cachebuster',     lambda b: ['tools/check_cachebuster.py', '--base', b], True),
    ('check_translation',     lambda b: ['tools/check_translation.py', '--base', b], True),
    # 비차단 리뷰 신호 (CI에서도 always exit 0) — 출력만 보인다.
    ('relations review',      lambda b: ['tools/check_relations_review.py', '--base', b], True),
]


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--base', default='origin/master',
                    help='diff base for the PR gates (default: origin/master)')
    ap.add_argument('--allow-dirty', action='store_true',
                    help='run even with uncommitted changes (verdict is then not CI-equivalent)')
    args = ap.parse_args()

    sys.stdout.reconfigure(encoding='utf-8')
    dirty = subprocess.run(['git', 'status', '--porcelain', '--untracked-files=normal'],
                           cwd=REPO, capture_output=True, text=True).stdout.splitlines()
    if dirty and not args.allow_dirty:
        print('FAIL: 커밋하지 않은 변경 %d건 — diff 게이트(worklog·cachebuster·translation·'
              'plugin version)는 커밋된 것만 본다. 커밋(또는 amend)한 뒤 다시 실행하세요.' % len(dirty))
        for line in dirty[:10]:
            print('  ' + line)
        print('  (디버깅용으로 그대로 돌리려면 --allow-dirty — 그때의 초록은 CI 초록이 아니다)')
        return 1
    failed = []
    for label, argv, _needs_base in STEPS:
        cmd = [sys.executable] + [os.path.join(REPO, a) if a.startswith('tools/') else a
                                  for a in argv(args.base)]
        print('\n== %s ==' % label, flush=True)
        # 플러그인 번들로 배포된 사본에는 check_plugin_sync.py가 없다(이 저장소 전용
        # 게이트라 번들 제외). 다운스트림 위키에서 그 단계가 늘 실패하지 않게 건너뛴다.
        if not os.path.isfile(cmd[1]):
            print('SKIP: %s 없음 (이 설치본에 포함되지 않은 게이트)' % os.path.relpath(cmd[1], REPO))
            continue
        rc = subprocess.call(cmd, cwd=REPO)
        if rc != 0 and label != 'relations review':
            failed.append(label)

    print('\n' + '=' * 56)
    if failed:
        print('FAIL: %d/%d 게이트 실패 — %s' % (len(failed), len(STEPS) - 1, ', '.join(failed)))
        print('→ 고친 뒤 다시 python3 tools/check_all.py — 마지막 편집 이후에 다시 도는 것이 핵심')
        return 1
    print('OK: CI validate-all의 파이썬 게이트 %d단계 전부 초록' % (len(STEPS) - 1))
    print('· 도식을 만졌다면:  tools/browser_check.sh bounds [route ...]  (CI diagram-bounds 잡)')
    print('· UI 문구를 만졌다면: tools/browser_check.sh i18n               (CI i18n-render 잡)')
    print('· og-card-drift가 떴다면: tools/browser_check.sh og              (수치 맞춤 + og-image.png 재생성)')
    if os.path.isfile(os.path.join(REPO, 'tools', 'check_mcp.mjs')):
        print('· worker/를 만졌다면:  node tools/check_mcp.mjs                    (CI mcp-contract 잡)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
