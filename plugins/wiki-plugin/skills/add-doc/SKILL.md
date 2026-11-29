---
name: add-doc
description: LLM 위키에 문서를 추가하는 전체 워크플로 — 파일 생성, list 노드 등록, doc-entries 큐레이션, 인덱스·일자 재생성, Work Log, 검증까지 한 번에. 문서/글/기사를 위키에 추가·등록할 때 사용.
---

# 위키 문서 추가 워크플로

위키에 문서 하나를 추가하면 **지식 체계 반영이 항상 동반**된다. 아래 순서를 빠짐없이 수행한다.
프로젝트 루트에 `tools/build_index.py`가 있으면 **프로젝트의 tools/**를 쓰고, 없으면
`${CLAUDE_PLUGIN_ROOT}/tools/`의 동봉 사본을 쓴다.

## 순서

1. **문서 파일 생성** — `docs/ko/<도메인 트리 경로>/<name>` (확장자 없음, HTML 프래그먼트).
   - `name`은 불변 논리 ID(해시 라우트). 물리 경로는 도메인 트리(예: `ai/claude/code/tutorial/`).
   - 표는 반드시 `<div class="tbl-wrap">`로 감싼다(모바일 가로 스크롤).
   - 도식은 인라인 `<svg>`를 `<div class="diagram">`에 넣고 `.d-box`/`.d-label` 등 시맨틱 클래스만 사용.
2. **`list`에 노드 추가** — `name`·`path`(docs/<lang>/ 아래 상대 경로)·`label`·`tags`, 그리고 **강제 번역 언어마다** `label_<lang>`/`tags_<lang>`(이 위키는 en·ja — `tools/check_translation.py`의 `ENFORCED_LANGS`가 정본). 새 폴더를 만들면 브랜치 노드의 `title_<lang>`도 같은 언어 집합으로. 새 문서·대폭 재작성이면 `model`도 기록. **name과 path는 항상 쌍으로.**
3. **`tools/doc-entries.ko.json`에 엔트리 추가** — `{name, title, summary, concepts}` (+선택 `detail`).
   - `summary`는 **한두 문장**(ko·ja 200자, en 320자 이내 — 넘으면 `summary-too-long` ERROR). 메타 설명·호버·`llms.txt`에 그대로 나간다. 수치와 구성을 길게 적고 싶으면 `detail`에 쓴다(검색과 그래프 JSON이 함께 읽는다).
   - `concepts`는 **본문에 실재하는 개념만**(정직성). 기존 개념 어휘를 재사용해야 연관 링크가 생긴다.
   - 연관 규칙: 공유 개념 2개↑ 또는 단일 공유 개념 df≤3 (스키마 계약: `tools/schema.md`).
   - **관계(`relations`)의 방향**: 다섯 타입 모두 "이 엔트리의 문서가 target의 ○○"로 읽는다. 선행지식만 거꾸로 적기 쉽다 — `A → B 선행지식`은 "A를 먼저 읽는다"이므로, **새 문서가 기존 문서를 전제하면 관계는 새 문서가 아니라 그 기존 문서의 엔트리에** `target: 새 문서`로 적는다. `validate_graph`의 `prerequisite-newer-source`가 생성일로 의심 건을 띄운다.
   - **번역 동반**(다국어 위키인 경우, 워크로그 본문 제외): `ENFORCED_LANGS`의 **각 언어 L**마다
     `docs/L/<같은 상대 경로>` 번역 본문 + `label_L`/`tags_L` + `doc-entries.L.json`
     오버레이(`{name, title, summary}` — concepts 없음)를 같은 PR에 싣는다. 이 위키는 현재
     **en·ja**이고, 빠지면 `check_translation`이 PR을 막는다. 도식의 SVG `<text>`·aria-label도
     번역한다(지오메트리 보존, 라벨 폭 선검토 — 영어는 길어지고 일본어는 가나가 전각이라
     글자 수가 늘기 쉽다).
4. **인덱스 재생성** — `python3 tools/build_index.py` 후 `--check`로 0 확인. `python3 tools/build_dates.py`도 실행(문서 커밋 후 재실행해야 새 문서 날짜가 잡힘 — git 이력 기반).
5. **Work Log** — 하루 안에서 **빅 프레임 4종**(콘텐츠/기능/디자인·UI/운영·도구)으로 묶는다. 같은 날 같은 프레임 로그가 있으면 **그 로그에 `<h3>` 섹션 추가**, 없으면 `wl-YYYYMMDD-<frame>` 새 파일 + `list` 날짜 트리 노드(`"tags": []`). 날짜는 **KST** 기준. 로그에 "확인하지 못했다·보류했다" 같은 열린 일을 적었으면 **같은 PR에서 Backlog(`wl-backlog`)에도** 올린다(`check_worklog`가 막는다).
6. **검증** — 커밋한 뒤 `python3 tools/check_all.py` 실행, **ERROR 0가 머지 조건**. 새 WARN이 뜨면 고치거나 `tools/warn-baseline.json`에 사유와 함께 등록한다(등록되지 않은 WARN은 `unreviewed-warn` ERROR). 문서 수·개념 수가 바뀌어 `og-card-drift`가 뜨면 `tools/browser_check.sh og`로 공유 카드를 다시 만든다.

## 주의
- 새 대분류(섹션)를 만들면 `tools/clusters.json`에 **모든 언어** 라벨([섹션 경로, 표시명]) 추가 + 지식지도 문서의 fallback 갱신이 필요하다. clusters.json은 위키별 설정이라 플러그인에 동봉되지 않는다 — 없으면 이름 붙은 클러스터 없이 동작.
- 번역·언어 작업은 `tools/i18n.md` 체크리스트를 따른다(오버레이는 본문 번역과 같은 PR에서만).
- 프로젝트에 CLAUDE.md가 있으면 그 규칙이 우선한다 — 이 스킬은 그 규칙의 실행 절차다.
