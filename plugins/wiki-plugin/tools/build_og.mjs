#!/usr/bin/env node
// 공유 카드(og-image.png)를 지금의 지식 그래프로 다시 만든다.
//
//   tools/browser_check.sh og        ← 보통은 이렇게 부른다(서버·브라우저를 띄워 준다)
//   node tools/build_og.mjs          ← 서버(:8799)와 브라우저(:9333)가 이미 떠 있을 때
//
// 하는 일
//   1. data/knowledge-graph.json의 문서 수·개념 수를 tools/og-card.html에 적는다.
//   2. 그 카드를 1200×630으로 렌더해 og-image.png로 저장한다.
//
// 왜 있나 (2026-11-30). 카드의 수치가 인덱스와 어긋나면 validate_docs가
// og-card-drift를 낸다. 그런데 고치는 절차가 카드 파일의 주석에만 있고 손으로
// 해야 해서, 문서 8편이 늘어나는 동안 경고만 뜨고 아무도 고치지 않았다(78·323
// → 실제 86·334). 이제 경고는 WARN 래칫으로 머지를 막고, 고치는 일은 이 한 줄이다.
//
// 글꼴. 카드는 Pretendard를 CDN(jsdelivr)에서 받는다. CDN이 막힌 환경에서 그대로
// 찍으면 **대체 글꼴로 찍힌 카드**가 조용히 만들어진다. 그래서 글꼴이 실제로
// 적용됐는지 확인하고, 아니면 파일을 쓰지 않고 멈춘다. OG_FONT_DIR에
// pretendard 패키지의 dist/web/variable 폴더를 주면 CDN 요청을 그 파일로 대신
// 내준다(browser_check.sh og가 CDN이 막혀 있으면 npm에서 받아 이 값을 채운다).
//
// Env: CDP_PORT (9333), HTTP_PORT (8799), OG_FONT_DIR.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CDP = process.env.CDP_PORT || '9333';
const HTTP = process.env.HTTP_PORT || '8799';
const FONT_DIR = process.env.OG_FONT_DIR || '';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CARD = path.join(ROOT, 'tools', 'og-card.html');
const OUT = path.join(ROOT, 'og-image.png');
const W = 1200, H = 630;

function syncNumbers() {
  const stats = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'knowledge-graph.json'), 'utf8')).stats;
  const want = { docs: stats.docCount, concepts: stats.conceptCount };
  let html = fs.readFileSync(CARD, 'utf8');
  const before = html;
  for (const [word, n] of Object.entries(want)) {
    const re = new RegExp(`<b>\\d+</b> ${word}`);
    if (!re.test(html)) throw new Error(`og-card.html에서 "<b>N</b> ${word}" 칩을 찾지 못했다`);
    html = html.replace(re, `<b>${n}</b> ${word}`);
  }
  if (html !== before) fs.writeFileSync(CARD, html);
  return { want, changed: html !== before };
}

async function main() {
  const { want, changed } = syncNumbers();
  console.log(`card: ${want.docs} docs · ${want.concepts} concepts${changed ? ' (og-card.html 갱신)' : ''}`);

  const targets = await (await fetch(`http://127.0.0.1:${CDP}/json`)).json();
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('no page target — is Chromium running with --remote-debugging-port?');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pend = new Map();
  const send = (method, params) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); return; }
    if (m.method === 'Fetch.requestPaused') {
      // CDN 글꼴 요청을 로컬 파일로 대신 내준다. 파일이 없으면 그냥 보낸다.
      const { requestId, request } = m.params;
      const rel = (new URL(request.url).pathname.split('/dist/web/variable/')[1] || '').replace('.min.css', '.css');
      const file = FONT_DIR && rel ? path.join(FONT_DIR, rel) : '';
      if (file && fs.existsSync(file)) {
        send('Fetch.fulfillRequest', {
          requestId, responseCode: 200,
          responseHeaders: [
            { name: 'Content-Type', value: file.endsWith('.css') ? 'text/css' : 'font/woff2' },
            { name: 'Access-Control-Allow-Origin', value: '*' },
          ],
          body: fs.readFileSync(file).toString('base64'),
        });
      } else {
        send('Fetch.continueRequest', { requestId });
      }
    }
  });
  await new Promise((r) => ws.addEventListener('open', r));
  const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result.value;

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Fetch.enable', { patterns: [{ urlPattern: 'https://cdn.jsdelivr.net/*' }] });
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${HTTP}/tools/og-card.html` });

  // 카드는 requestAnimationFrame을 3프레임에서 멈추고 title을 READY로 바꾼다.
  // 그래서 rAF가 아니라 타이머로 기다린다.
  let ready = false;
  for (let i = 0; i < 150 && !ready; i++) {
    await new Promise((r) => setTimeout(r, 200));
    ready = (await ev('document.title')) === 'READY';
  }
  if (!ready) throw new Error('카드가 READY가 되지 않았다 (30초) — 서버가 저장소 루트를 내주고 있는지 확인');
  await ev('document.fonts.ready.then(() => true)');
  await new Promise((r) => setTimeout(r, 500));

  const fontOk = await ev(`[...document.fonts].some(f => /Pretendard/.test(f.family) && f.status === 'loaded')`);
  if (!fontOk) {
    console.error('FAIL: 카드 글꼴(Pretendard)이 적용되지 않았다 — 이대로 찍으면 대체 글꼴 카드가 된다. og-image.png는 그대로 뒀다.');
    console.error('  글꼴 CDN(cdn.jsdelivr.net)이 막힌 환경이면:');
    console.error('    npm pack pretendard@1.3.9 && tar xzf pretendard-1.3.9.tgz package/dist/web/variable');
    console.error('    OG_FONT_DIR=$PWD/package/dist/web/variable tools/browser_check.sh og');
    process.exit(1);
  }

  const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale: 1 } });
  fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
  console.log(`OK: og-image.png 재생성 (${Math.round(fs.statSync(OUT).size / 1024)}KB, ${W}×${H})`);
  ws.close();
}

main().catch((e) => { console.error('FAIL: ' + e.message); process.exit(1); });
