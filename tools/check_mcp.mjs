#!/usr/bin/env node
// 위키 MCP 서버(worker/mcp.js) 계약 검사 — 네트워크 없이 돈다.
//
// 서버는 발행된 정적 파일을 가져다 쓰므로, 여기서는 fetch를 저장소의 같은
// 파일로 돌려 놓고 실제 처리기에 요청을 넣는다. 보는 것은 세 가지다.
//   ① 규약: 2026-07-28(요청마다 _meta + 헤더 대조)과 이전 initialize 방식
//   ② 도구: 네 도구가 저장소의 실제 데이터로 답하는가
//   ③ 스킬: skills/list의 다이제스트·크기가 resources/read가 주는 바이트와 맞는가
//
// Usage: node tools/check_mcp.mjs      (실패가 하나라도 있으면 exit 1)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SITE = 'https://dewytear.github.io/';
const { handleMcp, MODERN_VERSIONS, LEGACY_VERSIONS, htmlToText } =
  await import(pathToFileURL(path.join(ROOT, 'worker', 'mcp.js')).href);

const fetched = [];
const deps = {
  fetch: async (url) => {
    fetched.push(url);
    if (!url.startsWith(SITE)) return new Response('', { status: 599 });
    const file = path.join(ROOT, decodeURIComponent(url.slice(SITE.length)));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      return new Response('not found', { status: 404 });
    }
    return new Response(fs.readFileSync(file));
  },
};

const V = MODERN_VERSIONS[0];
let nextId = 1;
const b64 = (s) => '=?base64?' + Buffer.from(s, 'utf8').toString('base64') + '?=';

/** 새 방식 요청. opts.headers로 헤더를 덮거나(null이면 삭제) opts.version으로 판을 바꾼다. */
async function modern(method, params = {}, opts = {}) {
  const version = opts.version || V;
  const body = { jsonrpc: '2.0', id: nextId++, method, params: {
    ...params,
    _meta: { 'io.modelcontextprotocol/protocolVersion': version,
             'io.modelcontextprotocol/clientInfo': { name: 'check_mcp', version: '1' },
             'io.modelcontextprotocol/clientCapabilities': {} } } };
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': version, 'Mcp-Method': method };
  const nm = method === 'tools/call' ? params.name : method === 'resources/read' ? params.uri : undefined;
  if (nm !== undefined) headers['Mcp-Name'] = /^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(nm) ? nm : b64(nm);
  for (const [k, v] of Object.entries(opts.headers || {})) { if (v === null) delete headers[k]; else headers[k] = v; }
  return send(body, headers);
}
async function legacy(method, params, id = nextId++) {
  const body = { jsonrpc: '2.0', method, ...(id === null ? {} : { id }), ...(params ? { params } : {}) };
  return send(body, { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' });
}
async function send(body, headers, method = 'POST') {
  const res = await handleMcp(new Request('https://example.test/mcp', {
    method, headers, ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) }), deps);
  const textBody = await res.text();
  let json = null;
  try { json = textBody ? JSON.parse(textBody) : null; } catch (_) { /* 아래 검사에서 드러난다 */ }
  return { status: res.status, json, headers: res.headers };
}

let failed = 0, passed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; return; }
  failed++;
  console.log('FAIL: ' + name + (detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 300) : ''));
}
const toolText = (r) => (r.json && r.json.result && r.json.result.content && r.json.result.content[0].text) || '';

// ── ① 규약: 새 방식 ────────────────────────────────────────────────────
let r = await modern('server/discover');
check('discover 200', r.status === 200, r);
check('discover resultType', r.json.result.resultType === 'complete');
check('discover versions', JSON.stringify(r.json.result.supportedVersions) === JSON.stringify(MODERN_VERSIONS));
check('discover advertises skills extension', !!r.json.result.capabilities.extensions['io.modelcontextprotocol/skills']);
check('discover declares resources (skills need it)', !!r.json.result.capabilities.resources);
check('discover cacheable', typeof r.json.result.ttlMs === 'number' && r.json.result.cacheScope === 'public');
check('result carries serverInfo', r.json.result._meta['io.modelcontextprotocol/serverInfo'].name === 'dewytear-wiki');

r = await modern('tools/list', {}, { version: '1900-01-01' });
check('unsupported version → 400 -32022', r.status === 400 && r.json.error.code === -32022, r);
check('unsupported version lists supported', r.json.error.data.supported.includes(V) && r.json.error.data.requested === '1900-01-01');

r = await modern('tools/list', {}, { headers: { 'MCP-Protocol-Version': null } });
check('missing version header → 400 -32020', r.status === 400 && r.json.error.code === -32020, r);
r = await modern('tools/list', {}, { headers: { 'Mcp-Method': 'tools/call' } });
check('Mcp-Method mismatch → 400 -32020', r.status === 400 && r.json.error.code === -32020, r);
r = await modern('tools/call', { name: 'list_sections', arguments: {} }, { headers: { 'Mcp-Name': 'get_doc' } });
check('Mcp-Name mismatch → 400 -32020', r.status === 400 && r.json.error.code === -32020, r);
r = await modern('tools/call', { name: 'list_sections', arguments: {} }, { headers: { 'Mcp-Name': null } });
check('Mcp-Name missing → 400 -32020', r.status === 400 && r.json.error.code === -32020, r);
r = await modern('tools/call', { name: 'list_sections', arguments: {} }, { headers: { 'Mcp-Name': b64('list_sections') } });
check('Mcp-Name base64 sentinel accepted', r.status === 200 && !r.json.error, r);
r = await modern('no/such');
check('unknown method → 404 -32601', r.status === 404 && r.json.error.code === -32601, r);

r = await send('{not json', { 'Content-Type': 'application/json' });
check('parse error → 400 -32700', r.status === 400 && r.json.error.code === -32700, r);
r = await send([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }], { 'Content-Type': 'application/json' });
check('batch rejected → 400 -32600', r.status === 400 && r.json.error.code === -32600, r);
r = await send(null, {}, 'GET');
check('GET → 405', r.status === 405);
r = await send(null, {}, 'OPTIONS');
check('OPTIONS → 204 + CORS', r.status === 204 && r.headers.get('Access-Control-Allow-Origin') === '*');
r = await send('x'.repeat(70 * 1024), { 'Content-Type': 'application/json' });
check('oversized body → 413', r.status === 413);

// ── ① 규약: 이전 방식 (initialize 핸드셰이크) ──────────────────────────
r = await legacy('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'old', version: '1' } });
check('legacy initialize echoes supported version', r.status === 200 && r.json.result.protocolVersion === '2025-06-18', r);
check('legacy initialize serverInfo', r.json.result.serverInfo.name === 'dewytear-wiki' && !!r.json.result.capabilities.tools);
r = await legacy('initialize', { protocolVersion: '2024-01-01', capabilities: {} });
check('legacy unknown version → newest legacy', r.json.result.protocolVersion === LEGACY_VERSIONS[0]);
r = await legacy('notifications/initialized', undefined, null);
check('notification → 202 empty', r.status === 202 && r.json === null);
r = await legacy('tools/list');
check('legacy tools/list works without _meta', r.status === 200 && r.json.result.tools.length === 4, r);
r = await legacy('ping');
check('legacy ping', r.status === 200 && !!r.json.result);

// ── ② 도구 ─────────────────────────────────────────────────────────────
r = await modern('tools/list');
const tools = r.json.result.tools;
check('four tools in fixed order', tools.map((t) => t.name).join() === 'search_docs,get_doc,related_docs,list_sections', tools.map((t) => t.name));
check('every tool has an object inputSchema and is read-only',
  tools.every((t) => t.inputSchema.type === 'object' && t.annotations.readOnlyHint === true));

r = await modern('tools/call', { name: 'search_docs', arguments: { query: 'MCP 스킬', lang: 'ko' } });
check('search (ko) finds the MCP skills doc', r.status === 200 && r.json.result.isError === false &&
  r.json.result.structuredContent.results.some((x) => x.name === 'skl-mcp-skills'), toolText(r).slice(0, 200));
r = await modern('tools/call', { name: 'search_docs', arguments: { query: 'harness verification', lang: 'en', limit: 5 } });
const en = r.json.result.structuredContent.results;
check('search (en) returns English titles and /p/en/ urls', en.length > 0 && en.length <= 5 &&
  en.every((x) => x.url.startsWith(SITE + 'p/en/') && !/[가-힣]/.test(x.title)), en.slice(0, 2));
check('search excludes work logs', !en.some((x) => x.name.startsWith('wl-')));
r = await modern('tools/call', { name: 'search_docs', arguments: { query: 'zzzzqqqq-no-such-thing' } });
check('search with no match is not an error', r.json.result.isError === false && r.json.result.structuredContent.results.length === 0);
r = await modern('tools/call', { name: 'search_docs', arguments: {} });
check('search without query → isError', r.status === 200 && r.json.result.isError === true);

r = await modern('tools/call', { name: 'get_doc', arguments: { name: 'skl-mcp-skills', lang: 'ja', max_chars: 5000 } });
const doc = toolText(r);
check('get_doc header', /^title: /.test(doc) && doc.includes('url: ' + SITE + 'p/ja/skl-mcp-skills/') && doc.includes('license: CC BY 4.0'), doc.slice(0, 300));
check('get_doc body has no tags and no Korean in ja', !/<\/?(p|div|svg|table|h3)\b/.test(doc) && !/[가-힣]/.test(doc));
check('get_doc pages long documents', r.json.result.structuredContent.more === true && r.json.result.structuredContent.returned === 5000);
const off = r.json.result.structuredContent.returned;
r = await modern('tools/call', { name: 'get_doc', arguments: { name: 'skl-mcp-skills', lang: 'ja', offset: off, max_chars: 60000 } });
check('get_doc offset continues to the end', r.json.result.structuredContent.more === false &&
  r.json.result.structuredContent.offset === off, r.json.result.structuredContent);
check('get_doc keeps diagrams as descriptions and code as fences', (doc + toolText(r)).includes('[diagram: ') && (doc + toolText(r)).includes('```'));
r = await modern('tools/call', { name: 'get_doc', arguments: { name: '../../etc/passwd' } });
check('get_doc unknown name → isError, nothing fetched outside docs', r.json.result.isError === true &&
  !fetched.some((u) => u.includes('..') || u.includes('passwd')));

r = await modern('tools/call', { name: 'related_docs', arguments: { name: 'skl-context', lang: 'en' } });
const rel = r.json.result.structuredContent;
check('related_docs returns incoming typed relations', rel.citedBy.some((x) => x.name === 'skl-mcp-skills' && x.type === 'implements' && x.evidenceRef.length > 20), rel.citedBy);
check('related_docs returns computed related', rel.related.length > 0 && rel.related.every((x) => x.via === 'concept' || x.via === 'folder'));
r = await modern('tools/call', { name: 'related_docs', arguments: { name: 'hns-rust-migration' } });
check('related_docs returns declared relations', r.json.result.structuredContent.relations.some((x) => x.target === 'hns-overview' && x.type === 'example-of'));

r = await modern('tools/call', { name: 'list_sections', arguments: { lang: 'en' } });
const secs = r.json.result.structuredContent.sections;
const total = secs.reduce((n, s) => n + s.docs.length, 0);
const indexed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'knowledge-index.ko.json'), 'utf8')).docs.filter((d) => !d.name.startsWith('wl-')).length;
check('list_sections covers every indexed document once', total === indexed, { total, indexed });
r = await modern('tools/call', { name: 'no_such_tool', arguments: {} });
check('unknown tool → -32602 protocol error', r.json.error && r.json.error.code === -32602, r);
r = await modern('tools/call', { name: 'list_sections', arguments: [] });
check('non-object arguments → -32602', r.json.error && r.json.error.code === -32602, r);

// ── ③ 스킬 ─────────────────────────────────────────────────────────────
r = await modern('skills/list');
const skills = r.json.result.skills;
check('skills/list complete + cacheable', r.json.result.resultType === 'complete' && typeof r.json.result.ttlMs === 'number');
check('two skills', skills.map((s) => s.frontmatter.name).join() === 'cite-wiki,traverse-graph', skills.map((s) => s.uri));
for (const s of skills) {
  const dir = path.join(ROOT, 'worker', 'skills', s.frontmatter.name);
  check(s.frontmatter.name + ': uri ends with <name>/SKILL.md', s.uri === 'skill://' + s.frontmatter.name + '/SKILL.md');
  check(s.frontmatter.name + ': resources lists SKILL.md itself', s.resources.some((x) => x.uri === s.uri));
  for (const res of s.resources) {
    const got = await modern('resources/read', { uri: res.uri });
    const bytes = Buffer.from(got.json.result.contents[0].text, 'utf8');
    const onDisk = fs.readFileSync(path.join(dir, res.uri.replace('skill://' + s.frontmatter.name + '/', '')));
    check(res.uri + ': served bytes match digest, size and the file on disk',
      'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex') === res.digest &&
      bytes.length === res.size && bytes.equals(onDisk), { digest: res.digest, size: res.size, got: bytes.length });
    check(res.uri + ': read is cacheable', typeof got.json.result.ttlMs === 'number');
  }
  const one = await modern('skills/get', { uri: s.uri });
  check(s.frontmatter.name + ': skills/get equals the list entry', JSON.stringify(one.json.result.skill) === JSON.stringify(s));
  // 스킬이 가리키는 도구가 실제로 있는지 — 이름을 바꾸고 스킬을 안 고치는 사고 방지
  const md = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
  for (const m of md.matchAll(/`([a-z]+_[a-z_]+)`/g)) {
    check(s.frontmatter.name + ': mentions existing tool ' + m[1], tools.some((t) => t.name === m[1]));
  }
}
r = await modern('skills/get', { uri: 'skill://nope/SKILL.md' });
check('unknown skill → -32602', r.json.error && r.json.error.code === -32602, r);
r = await modern('resources/read', { uri: 'skill://cite-wiki/../../index.js' });
check('unknown resource → -32602', r.json.error && r.json.error.code === -32602, r);
r = await modern('resources/list');
check('resources/list enumerates skill files', r.json.result.resources.length === skills.reduce((n, s) => n + s.resources.length, 0));

// ── 변환기 단위 검사 ───────────────────────────────────────────────────
const t = htmlToText('<h2>T &amp; U</h2><p>a <a href="#!x-y">link</a> and <a href="https://e.x/">ext</a></p>' +
  '<ul><li>one</li><li>two</li></ul><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>' +
  '<pre><code>x &lt; y\n  z</code></pre><div class="diagram"><svg viewBox="0 0 1 1" aria-label="flow A to B"><text>q</text></svg></div>');
check('htmlToText', t === '# T & U\n\na link (wiki:x-y) and ext (https://e.x/)\n\n- one\n- two\n\nA | B\n1 | 2\n\n```\nx < y\n  z\n```\n\n[diagram: flow A to B]', t);

console.log(failed ? `\n${failed} failed, ${passed} passed` : `OK: MCP contract — ${passed} checks passed`);
process.exit(failed ? 1 : 0);
