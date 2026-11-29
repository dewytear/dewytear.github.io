# 데이터 스키마 계약 (schemaVersion 2)

이 문서는 위키가 생성·소비하는 데이터 파일의 **동결된 계약**이다. wiki-plugin,
미래 백엔드, 외부 소비자는 이 문서를 기준으로 통합한다. 실물과 이 문서가
어긋나면 그것이 버그다.

## 호환 규칙 (동결의 핵심)

- **필드 추가 = 하위호환.** 소비자는 모르는 필드를 무시해야 한다(strict 파싱 금지).
- **필드의 의미 변경·제거·타입 변경 = 파괴적.** 반드시 `schemaVersion`을 올리고,
  소비자(아래 목록)를 같은 PR에서 이행한다.
- **데이터 키는 리네임하지 않는다** — `stats.galaxies` 등 천문 은유 키 포함
  (표기는 World → Domain → System → Document로 바뀌었지만 키는 불변, CLAUDE.md 디자인 규칙).
- 소비자 목록(2026-07 기준): `app.js`(지식지도 hydrate·연관 블록), `cosmos.js`(3D),
  `graphviews.js`(2D 뷰), `search.js`(개념 검색), (예정) wiki-plugin.

---

## 1. `data/knowledge-index.<lang>.json`

생성: `python3 tools/build_index.py` (입력: `tools/doc-entries.<lang>.json` + `list`).
같은 입력이면 항상 같은 출력(결정적 빌드, `--check`로 검증).

```jsonc
{
  "schemaVersion": 2,
  "note": "…",                  // 인덱스 성격 설명(사람용, 언어별)
  "docCount": 94,               // docs 배열 길이
  "stats": { … },               // ↓ §1.2
  "docs": [ { … } ]             // ↓ §1.1
}
```

### 1.1 `docs[]` — 문서 하나

```jsonc
{
  "name": "welcome",            // 불변 논리 ID = 해시 라우트(#!welcome) = 인덱스 키.
                                //   물리 위치는 list 노드의 path가 정한다(항상 쌍으로 기록).
  "title": "Welcome",           // 표시 제목
  "summary": "…",               // 한두 문장 요약 (LLM 큐레이션, doc-entries 원본).
                                //   길이 상한: ko·ja 200자, en 320자 (validate_docs의 summary-too-long ERROR).
                                //   메타 설명·호버 미리보기·llms.txt·피드가 이 칸을 그대로 쓴다.
  "detail": "…",                // (선택, 2026-11-29 additive) 긴 요약 — 무엇을 어떤 수치·구성으로 다루는지.
                                //   없으면 키 생략. 검색 색인과 knowledge-graph.json이 summary와 함께 쓴다.
  "concepts": ["Claude Code", "터미널", …],   // 본문에 실재하는 핵심 개념만(정직성 규칙)
  "section": "AI · Claude · Code · Introduction",  // list 트리 경로(' · ' 구분, 한국어 원본 타이틀)
  "related": [                  // 연관 문서 0~4개, 대부분 2~4개 (계산 필드 — 직접 쓰지 말 것)
    {
      "name": "ccb-what",
      "title": "Claude Code란 무엇인가",
      "shared": ["Claude Code", …],   // 공유 개념(무거운 것부터, 최대 3) — via:folder면 []
      "via": "concept"          // "concept" | "folder"
    }
  ]
}
```

**`sectionL` (선택 필드 — 표시용 현지화 경로, 2026-07-26 additive 추가):** `section`은
**canonical**(항상 한국어 폴더 제목)이라 폴더 그룹·`tools/clusters.json`·World 분리의
조인 키로 쓰인다. 화면에 그 경로를 보여 줄 때는 `title_<lang>`으로 만든 `sectionL`을 쓴다
(같으면 키 생략). 둘을 섞으면 조인이 깨지거나 영어 사용자에게 한국어가 보인다.

**related 생성 규칙** (build_index.py — 재현 가능):
- 개념 중복을 **희소성 가중(idf)** 으로 점수화: `weight(c) = ln((N+1)/df(c))`.
- 채택 조건(2026-09-24 개정 — kgs-accuracy의 엣지 판정에서 도출, 의미 변경이지만 필드 형태는 그대로라 하위호환):
  - **같은 폴더(System)**: 공유 개념 **2개 이상**, 또는 **1개뿐이면 그 개념의 df ≤ 3**.
  - **폴더를 넘을 때**: 공유 **3개 이상**, 또는 **2개 중 하나의 df ≤ 3**. 개념 1개로는 넘지 않는다
    (흔한 개념 둘·동음이의 개념 하나로 생기던 헛걸음 엣지를 막는다). 최대 4개.
- 2개 미만이면 **같은 폴더 이웃**으로 보충(`via: "folder"`, `shared: []`) — 최대 3개까지.
  **날짜 기사(`news-YYYYMMDD-*`)는 보충하지도, 보충에 쓰이지도 않는다** — 날짜 폴더는
  읽는 순서가 아니다. 그래서 0~1개인 문서가 생길 수 있고(`isolated-doc` WARN), 정상이다.
- 경계값 주의: df 3→4로 넘어가는 개념 추가는 옆 문서의 단일-공유 엣지를 끊을 수 있다
  (CLAUDE.md 지식 그래프 WARN 해석 규칙 참조).

**`relations` (선택 필드 — 큐레이트된 의미 관계):** `related`(계산)와 **별개**로,
사람이 손으로 선언하는 방향 있는 의미 관계. 없으면 키 자체를 생략한다(하위호환).
```jsonc
"relations": [
  {
    "target": "install",          // 대상 문서 name (미존재 = ERROR)
    "type": "prerequisite",       // prerequisite | implements | example-of | evidence-for | supersedes
    "evidenceRef": "…",           // 이 관계의 한 줄 근거(본문 어디서 성립하는지)
    "source": "human"             // 생성 주체: human | ai-proposed | imported | rule-derived
  }
]
```
- 방향은 `A(문서) → target`. 역관계(예: prerequisite ↔ has-prerequisite)는 **저장 안 하고**
  소비자가 전 문서 스캔으로 유도한다(저장은 정방향 1회).
- **읽는 법은 다섯 타입 모두 "A가 target의 ○○"다** — A가 target을 구현한다, A가 target의 사례다,
  A가 target의 근거다, 그리고 **A가 target의 선행지식이다(A를 먼저 읽는다)**. 선행지식만 반대로
  적기 쉽다: "이 글을 읽으려면 저 글이 먼저"라는 관계는 **이 글이 아니라 저 글의 엔트리에**
  `target: 이 글`로 적는다(2026-11-30 — 66건 중 27건이 거꾸로 적혀 있던 것을 바로잡으며 명문화).
- 원본은 `doc-entries.<lang>.json`(비-ko는 ko에서 상속). 자동 추론 금지 — 본문에 실재하는
  관계만(정직성 규칙). 검증은 `validate_graph.py`의 `relations-*` 체크.
- **번역 규약**: 비-ko 오버레이의 `relations`는 통째로 덮지 않는다. `target`·`type`·`source`는
  구조(언어 무관)라 ko가 정본이고, 화면에 보이는 **`evidenceRef`만** 갈아끼운다 —
  오버레이 형식 `"relations": [{"target": "…", "evidenceRef": "…"}]`(부분 지정 가능).

**`citedBy` (선택 필드 — 계산된 인용 백링크, 2026-07-24 additive 추가):** 본문 안
`href="#!name"` 내부 링크의 **역인덱스**. build_index.py가 각 문서의 프래그먼트를 파싱해
"이 문서를 인용한 문서" name 배열(내비 순서 정렬)로 계산한다 — 직접 쓰지 말 것.
```jsonc
"citedBy": ["kgs-edges", "claude-md-commandments"]   // 인용이 없으면 키 생략
```
- 인용자는 **인덱스에 든 문서만** 센다(Work Log 저널의 링크는 제외). 자기 링크·인덱스 밖
  대상은 버린다. `related`(개념 중복)·`relations`(큐레이트 선언)와 **독립인 세 번째 연결층** —
  본문에 실재하는 링크에서만 나오므로 정직성 규칙과 정합.

### 1.2 `stats` — 집계

```jsonc
{
  "docCount": 94,
  "conceptCount": 306,          // 고유 개념 수
  "clusters": [                 // tools/clusters.json(언어별) 순서의 클러스터 요약
    {
      "label": "Introduction",  // 표시 라벨(언어별)
      "section": "AI · Claude · Code · Introduction",
      "count": 6,               // 소속 문서 수
      "hub": { "name": "welcome", "title": "Welcome", "refs": 5 }  // 연관 최다 문서
    }
  ],
  "hubs": [                     // 전역 허브 문서(연관 참조 많은 순)
    { "name": "hns-anatomy", "title": "하네스의 구성과 효과", "refs": 11 }
  ],
  "topConcepts": [              // 최다 사용 개념
    { "c": "스킬", "n": 20 }    // c=개념, n=사용 문서 수
  ],
  "bridges": [                  // 여러 클러스터에 걸치는 다리 개념
    { "c": "스킬", "n": 20, "clusters": ["Harness 엔지니어링", "Skill", …] }
  ],
  "galaxies": {                 // World(최상위 대분류)별로 같은 집계를 스코프
    "AI": { "docCount": …, "conceptCount": …, "clusters": […], "hubs": […], "topConcepts": […], "bridges": […] },
    "Douzone": { … }
  }
}
```

`stats.galaxies`의 각 값은 최상위 `stats`에서 **galaxies만 뺀 같은 모양**(재귀 없음).
지식지도 페이지가 `data-section-prefix`로 자기 World 블록을 hydrate.

### 1.3 개념 표시명 — `tools/concepts.<lang>.json`

```jsonc
{ "note": "…", "labels": { "지식그래프": "Knowledge graph", … } }
```

- 개념(`concepts`)은 **언어 공유 조인 키**다 — 번역하면 `related` 계산·검색·그래프가 언어별로
  갈라진다. 그래서 키는 한국어 원본을 유지하고, **화면에 그릴 때만** 이 사전으로 바꾼다
  (`i18n.js`의 `conceptLabel()`; 매핑 없으면 키 그대로 — 라틴 문자 개념은 애초에 등재하지 않는다).
- 적용 지점: 연관 근거 칩 · 검색 결과 매칭 칩 · 검색 개념 제안 · 지식지도(상위·다리 개념) ·
  2D 개념 그래프 노드 · 3D 그래프 문서 카드. 검색은 **키와 표시명 양쪽으로 매칭**하되
  결과에 담는 값은 항상 키다.
- 라벨은 서로 **유일**해야 한다(두 키가 같은 라벨이면 화면에서 중복으로 보인다).


---

## 2. `data/doc-dates.json`

생성: `python3 tools/build_dates.py` (git 이력, `--follow`로 이동 추적).

```jsonc
{
  "docs": {
    "<name>": {
      "c": "2026-07-07T11:35:16+09:00",   // 생성(최초 커밋) — strict ISO 8601, KST(+09:00) 정규화
      "u": "2026-07-09T22:23:07+09:00"    // 수정(최근 커밋)
    }
  }
}
```

- **타임존은 항상 KST(Asia/Seoul)로 정규화** — 커밋 tz가 무엇이든 한국시간 기준
  같은 날짜로 집계된다(자정 전후 UTC/KST 혼재 버그 방지).
- 용도 계약: **표시는 날짜부(YYYY-MM-DD)만**(`formatDocDate`), **정렬은 전체 문자열**
  (ISO 사전순 = 시간순), **새 글 판정은 `c`의 날짜부**(KST 오늘 기준 경과일).
- 커밋되지 않은 파일은 이력이 없어 빠진다 — 커밋 후 재생성하면 포함.

---

## 3. `list` — 내비게이션 트리 (참고 계약)

인덱스의 상류 입력. 문서 노드의 핵심 쌍:

- `name` — **불변 논리 ID**(해시 라우트·인덱스 키·doc-dates 키). 바꾸지 않는다.
- `path` — `docs/<lang>/` 아래 **물리 경로**(도메인 트리). 이동 시 path만 갱신.
- `label`(+`label_<lang>`), `tags`(+`tags_<lang>`), 선택: `model`, `nonum`(메타 페이지),
  `mark`(번호 대신 기호), 브랜치 노드는 `title`(+`title_<lang>`)·`children`.

검증: `python3 tools/validate_all.py` — name/path 계약·고아·깨진 링크를 ERROR로 강제.

---

## 4. AI 내보내기 산출물 (`tools/build_ai_export.py`)

생성: `python3 tools/build_ai_export.py` (입력: knowledge-index + `list` + `data/doc-dates.json`
+ `config.json`). **결정적 빌드** — 같은 입력이면 같은 출력(`--check`가 CI에서 드리프트 차단).
공통: 절대 URL의 호스트는 `config.json`의 `url`에서만 온다(하드코딩 금지). 라이선스는
스크립트 상수 `LICENSE_NAME`/`LICENSE_URL`(CC BY 4.0) 한 곳에서 4개 산출물로 퍼진다.

| 산출물 | 계약 |
| --- | --- |
| `llms.txt` | llmstxt.org 사인포스트. 위키 소개 + 라이선스 + 기계 파일 포인터 + System(클러스터 순) 그룹의 문서 목록(title·summary·원문 URL). |
| `llms-full.txt` | 전체 코퍼스 덤프. 헤더(라이선스·문서/개념 수) 뒤 문서마다 `# 제목` / `Section:` / `URL:` / 본문 평문. 본문은 태그 제거·엔티티 unescape·행별 공백 접기(케이스 보존), 인라인 SVG는 `<text>` 라벨만 남긴다. 순서는 llms.txt와 동일한 순회. |
| `feed.xml` | Atom 피드. 인덱스 문서를 `doc-dates.json`의 `c` 내림차순 상위 30편. entry: title·link(해시 라우트)·id(프래그먼트 URL)·published=`c`·updated=`u`·summary·category(section). 채널 `<updated>`=포함 문서의 max `u` — **빌드 시각 금지**(결정론). |
| `robots.txt` | 생성물(수작업 금지). `User-agent: *` Allow + `AI_CRAWLERS` 명시 환영 + 라이선스 주석 + Sitemap + AI 진입점 주석(llms·llms-full·graph·feed·순회 가이드). |
| `sitemap.xml` | 홈 + 기계 파일(llms·llms-full·feed·graph) + **전 문서의 프리렌더 스냅샷 URL**(`/p/<name>/`, 내비 순서). 번역 본문이 있는 문서는 그 언어의 URL도 함께 싣고 `xhtml:link` hreflang(ko·en·ja·x-default=ko)을 붙인다 — 언어 목록은 `build_prerender.LANGS`가 정본이라 언어를 늘려도 이 표를 고칠 일은 없다. `<lastmod>` 없음(--check 결정론). |
| `data/knowledge-graph.json` | 자기완결 그래프(§1의 docs + `url`/`route`/`page` 인라인 + stats). 소비: 외부 AI가 한 번의 fetch로 전체 순회. |

### 4.1 프리렌더 스냅샷 (`tools/build_prerender.py`)

생성: `python3 tools/build_prerender.py` (입력: 인덱스 + `list` + `docs/<lang>/` 본문 +
`doc-dates.json` + `config.json`). 결정적 빌드 — `--check`가 드리프트와 **stale**(더 이상
생성되지 않는 옛 스냅샷)을 함께 잡는다.

| 산출물 | 계약 |
| --- | --- |
| `p/<name>/index.html` | 한국어 스냅샷. `<title>`=본문 첫 `<h2>`, `meta description`=인덱스 summary, `canonical`=자기 주소, hreflang(ko·en·ja·x-default), Article JSON-LD(`license`=CC BY 4.0, `datePublished`/`dateModified`=doc-dates), 본문 프래그먼트 인라인. 본문의 `#!name` 링크는 **같은 언어의 스냅샷 주소로 재작성**돼 JS 없는 크롤러도 전체를 순회한다. 사람이 열면 `location.replace`로 SPA 라우트로 이동(`?static`을 붙이면 정적 유지). |
| `p/en/<name>/index.html` | 영어 스냅샷. en 본문이 있는 문서만 생성(부분 번역 안전). |
| `p/ja/<name>/index.html` | 일본어 스냅샷. 같은 규칙 — `LANGS`의 번역 언어마다 `p/<lang>/<name>/`가 생긴다. |
| `404.html` | GitHub Pages 404 → `/p/<name>/` 경로면 해당 문서의 SPA 라우트로, 그 외에는 홈으로 리다이렉트. |

- **왜 스냅샷을 광고하나**: `docs/<lang>/<path>`는 `<h2>…<p>` 조각이라 title·description·canonical이 없다. 검색엔진에는 스냅샷을, 기계 소비자에게는 조각(`url`)·전체 코퍼스(`llms-full.txt`)를 준다 — 같은 지식의 두 표면.
- 노드의 `page` 필드는 이 스냅샷 주소(additive, 하위호환).
