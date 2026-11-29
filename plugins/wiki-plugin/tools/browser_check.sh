#!/usr/bin/env bash
# 브라우저 검사 두 가지를 한 줄로 돌린다 — 로컬 서버와 헤드리스 브라우저를
# 띄우고, 검사를 실행하고, 자기가 띄운 것만 정리한다.
#
#   tools/browser_check.sh bounds [route ...]   도식 경계 (check_diagram_bounds.mjs)
#   tools/browser_check.sh i18n                 번역 렌더 (check_i18n_render.mjs)
#   tools/browser_check.sh all                  둘 다
#
# 왜 있나 (2026-11-29). 준비 절차(서버 → 브라우저 → 디버깅 포트 대기)가 CI
# 워크플로의 두 잡에만 복사돼 있었고 로컬에는 없었다. 그래서 세션마다 임시
# 스크립트를 다시 짰고, 그때마다 같은 곳에서 걸렸다 — 브라우저를 주소 없이
# 띄우면 탭이 없어 검사가 "no page target"으로 죽는다. 맨 끝의 about:blank가
# 그 탭을 만든다. CI도 이제 이 파일을 부른다(절차가 한 곳에만 있도록).
#
# 환경변수: HTTP_PORT(8799) · CDP_PORT(9333) · CHROME(브라우저 실행 파일).
# 이미 떠 있는 서버·브라우저가 있으면 그대로 쓰고, 끝날 때 건드리지 않는다.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HTTP_PORT="${HTTP_PORT:-8799}"
CDP_PORT="${CDP_PORT:-9333}"
export HTTP_PORT CDP_PORT

mode="${1:-}"
case "$mode" in
  bounds|i18n|all) shift ;;
  *) sed -n '2,8p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac

up() { curl -sf -o /dev/null --max-time 2 "$1"; }

find_chrome() {
  if [ -n "${CHROME:-}" ]; then echo "$CHROME"; return; fi
  local c
  for c in google-chrome-stable google-chrome chromium-browser chromium; do
    if command -v "$c" >/dev/null 2>&1; then command -v "$c"; return; fi
  done
  # Playwright가 내려받아 둔 Chromium (클라우드 세션 등)
  for c in /opt/pw-browsers/chromium /opt/pw-browsers/chromium-*/chrome-linux/chrome; do
    if [ -x "$c" ] && [ ! -d "$c" ]; then echo "$c"; return; fi
  done
  return 1
}

pids=()
profile=""
cleanup() {
  local p
  for p in "${pids[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null || true; done
  wait 2>/dev/null || true          # 브라우저가 프로필 폴더를 놓을 때까지
  [ -n "$profile" ] && rm -rf "$profile" 2>/dev/null || true
}
trap cleanup EXIT

if up "http://127.0.0.1:${HTTP_PORT}/list"; then
  echo "server: 이미 떠 있는 :${HTTP_PORT} 사용"
else
  (cd "$ROOT" && exec python3 -m http.server "$HTTP_PORT" >/dev/null 2>&1) &
  pids+=("$!")
  for _ in $(seq 1 30); do up "http://127.0.0.1:${HTTP_PORT}/list" && break; sleep 0.5; done
  up "http://127.0.0.1:${HTTP_PORT}/list" || { echo "FAIL: 로컬 서버가 :${HTTP_PORT}에서 뜨지 않았다"; exit 1; }
  echo "server: :${HTTP_PORT} 시작"
fi

if up "http://127.0.0.1:${CDP_PORT}/json/version"; then
  echo "browser: 이미 떠 있는 :${CDP_PORT} 사용"
else
  chrome="$(find_chrome)" || { echo "FAIL: 브라우저를 찾지 못했다 — CHROME=<실행 파일>로 지정"; exit 1; }
  profile="$(mktemp -d)"
  "$chrome" --headless=new --remote-debugging-port="$CDP_PORT" --user-data-dir="$profile" \
      --no-sandbox --disable-gpu about:blank >/dev/null 2>&1 &
  pids+=("$!")
  for _ in $(seq 1 60); do up "http://127.0.0.1:${CDP_PORT}/json/version" && break; sleep 0.5; done
  up "http://127.0.0.1:${CDP_PORT}/json/version" || { echo "FAIL: 브라우저 디버깅 포트 :${CDP_PORT}가 열리지 않았다 ($chrome)"; exit 1; }
  echo "browser: $chrome (:${CDP_PORT})"
fi

rc=0
cd "$ROOT"
if [ "$mode" = bounds ] || [ "$mode" = all ]; then
  echo "== diagram bounds =="
  if [ "$mode" = bounds ]; then node tools/check_diagram_bounds.mjs "$@" || rc=1
  else node tools/check_diagram_bounds.mjs || rc=1; fi
fi
if [ "$mode" = i18n ] || [ "$mode" = all ]; then
  echo "== i18n render =="
  node tools/check_i18n_render.mjs || rc=1
fi
exit "$rc"
