#!/usr/bin/env python3
"""worker/skills/<name>/ 의 파일을 Worker가 읽을 수 있는 JS 모듈로 묶는다.

Cloudflare Worker에는 파일 시스템이 없다. MCP Skills 확장은 스킬의 **모든 파일**을
SHA-256 다이제스트·크기와 함께 나열하라고 요구하므로(skills/list), 빌드 때 한 번
계산해 `worker/skills.generated.js`에 박아 둔다. 서버는 이 모듈을 import만 한다.

같은 입력이면 항상 같은 출력이다(결정적). `--check`는 커밋된 생성물이 지금의
스킬 파일과 일치하는지 본다 — SKILL.md를 고치고 생성물을 다시 안 만들면, 서버가
옛 글을 옛 다이제스트로 내주는데도 아무도 모르게 된다.

Usage:  python3 tools/build_mcp_skills.py [--check]
"""
import argparse
import hashlib
import json
import os
import re
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(REPO, 'worker', 'skills')
OUT = os.path.join(REPO, 'worker', 'skills.generated.js')

# Agent Skills 명세의 이름 규칙 — 소문자·숫자·하이픈, 64자 이내.
NAME_RE = re.compile(r'^[a-z0-9]+(?:-[a-z0-9]+)*$')
# 스킬 확장 명세의 스킬당 한도.
MAX_FILES = 512
MAX_BYTES = 16 * 1024 * 1024


def parse_frontmatter(text, where):
    """`---` 사이의 `key: value` 한 줄짜리만 읽는다 (YAML 전체를 쓰지 않는다).

    이 저장소의 스킬은 name·description 두 줄이면 충분하다. 여러 줄 값이나 중첩이
    필요해지면 그때 파서를 바꾸고, 지금은 모르는 모양을 조용히 넘기지 않고 멈춘다.
    """
    m = re.match(r'^---\n(.*?)\n---\n', text, re.S)
    if not m:
        sys.exit('FAIL: %s — SKILL.md는 --- 프론트매터로 시작해야 한다' % where)
    fm = {}
    for line in m.group(1).splitlines():
        if not line.strip():
            continue
        km = re.match(r'^([A-Za-z][A-Za-z0-9_-]*):\s+(\S.*)$', line)
        if not km:
            sys.exit('FAIL: %s — 프론트매터 줄을 읽지 못했다: %r (key: value 한 줄만 지원)' % (where, line))
        fm[km.group(1)] = km.group(2).strip()
    for k in ('name', 'description'):
        if not fm.get(k):
            sys.exit('FAIL: %s — 프론트매터에 %s가 없다' % (where, k))
    return fm


def collect():
    skills = []
    if not os.path.isdir(SRC):
        return skills
    for name in sorted(os.listdir(SRC)):
        root = os.path.join(SRC, name)
        if not os.path.isdir(root):
            continue
        if not NAME_RE.match(name) or len(name) > 64:
            sys.exit('FAIL: worker/skills/%s — 폴더 이름이 스킬 이름 규칙에 맞지 않는다' % name)
        files = []
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames.sort()
            for fn in sorted(filenames):
                full = os.path.join(dirpath, fn)
                rel = os.path.relpath(full, root).replace(os.sep, '/')
                raw = open(full, 'rb').read()
                try:
                    text = raw.decode('utf-8')
                except UnicodeDecodeError:
                    sys.exit('FAIL: worker/skills/%s/%s — UTF-8 텍스트만 지원한다' % (name, rel))
                files.append({
                    'path': rel,
                    'mimeType': 'text/markdown' if rel.endswith('.md') else 'text/plain',
                    'digest': 'sha256:' + hashlib.sha256(raw).hexdigest(),
                    'size': len(raw),
                    'text': text,
                })
        # SKILL.md를 맨 앞에, 나머지는 경로순.
        files.sort(key=lambda f: (f['path'] != 'SKILL.md', f['path']))
        if not files or files[0]['path'] != 'SKILL.md':
            sys.exit('FAIL: worker/skills/%s — SKILL.md가 없다' % name)
        if len(files) > MAX_FILES or sum(f['size'] for f in files) > MAX_BYTES:
            sys.exit('FAIL: worker/skills/%s — 스킬당 한도(파일 512개·16MiB) 초과' % name)
        fm = parse_frontmatter(files[0]['text'], 'worker/skills/%s/SKILL.md' % name)
        if fm['name'] != name:
            sys.exit('FAIL: worker/skills/%s — 프론트매터 name(%s)이 폴더 이름과 다르다' % (name, fm['name']))
        skills.append({'name': name, 'frontmatter': fm, 'files': files})
    return skills


def render(skills):
    body = json.dumps(skills, ensure_ascii=False, indent=2, sort_keys=True)
    return ('// 생성 파일 — 직접 고치지 않는다. worker/skills/ 를 고친 뒤\n'
            '//   python3 tools/build_mcp_skills.py\n'
            '// 로 다시 만든다 (--check가 드리프트를 막는다).\n'
            'export const SKILLS = ' + body + ';\n')


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--check', action='store_true')
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding='utf-8')
    want = render(collect())
    if args.check:
        have = open(OUT, encoding='utf-8').read() if os.path.isfile(OUT) else ''
        if have != want:
            print('FAIL: worker/skills.generated.js is stale — run python3 tools/build_mcp_skills.py')
            return 1
        print('OK: worker/skills.generated.js is up to date')
        return 0
    with open(OUT, 'w', encoding='utf-8') as f:
        f.write(want)
    print('wrote worker/skills.generated.js')
    return 0


if __name__ == '__main__':
    sys.exit(main())
