/**
 * 위키 MCP 서버 — 읽기 전용 (Cloudflare Worker의 POST /mcp)
 *
 * 무엇을 주나
 *   도구 4개  search_docs · get_doc · related_docs · list_sections
 *   스킬 2개  cite-wiki · traverse-graph  (Skills 확장, worker/skills/ 가 원본)
 *
 * 설계 결정 (2026-11-29, wl-20261129-ops)
 *   · 데이터를 복제하지 않는다. 위키가 이미 발행하는 정적 파일(knowledge-graph.json,
 *     knowledge-index.<lang>.json, doc-dates.json, docs/<lang>/<path>)을 가져와 쓴다.
 *     D1은 건드리지 않는다 — 이 파일은 좋아요·조회수 계층과 완전히 분리돼 있다.
 *   · 의존성이 없다. Worker가 번들 설정 없이 배포되고 있어서 JSON-RPC를 직접 다룬다.
 *   · 읽기 전용·무인증. 내주는 것은 전부 이미 공개된 CC BY 4.0 문서다.
 *   · 규약은 MCP 2026-07-28(상태 없음, 요청마다 _meta)과 그 이전의 initialize
 *     방식을 둘 다 받는다(dual-era). 스킬 확장은 2026-07-28에서만 광고한다.
 *
 * 규약 근거: modelcontextprotocol/modelcontextprotocol 의 2026-07-28 명세
 * (basic/versioning, basic/transports/streamable-http, server/tools, schema.ts)와
 * modelcontextprotocol/ext-skills 의 beta 명세. 계약 검사는 tools/check_mcp.mjs.
 */
import { SKILLS } from './skills.generated.js';

export const MODERN_VERSIONS = ['2026-07-28'];
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const SITE = 'https://dewytear.github.io/';
const LANGS = ['ko', 'en', 'ja'];
const SKILLS_EXT = 'io.modelcontextprotocol/skills';
const K_VERSION = 'io.modelcontextprotocol/protocolVersion';
const K_SERVER = 'io.modelcontextprotocol/serverInfo';

const SERVER_INFO = {
    name: 'dewytear-wiki',
    title: "Aaron's Claude Wiki",
    version: '0.1.0',
    websiteUrl: SITE,
};

const INSTRUCTIONS =
    "Read-only access to Aaron's Claude Wiki (dewytear.github.io): documents on Claude Code, skills, MCP, " +
    'harness engineering, LLM wikis and second brains, graph databases, ontology and AI news, each in Korean, ' +
    'English and Japanese. Use search_docs to find documents, get_doc to read one, related_docs to follow the ' +
    'knowledge graph, list_sections for an overview. Content is CC BY 4.0: cite the page URL that get_doc returns. ' +
    'Two skills explain how to cite (skill://cite-wiki/SKILL.md) and how to follow relations ' +
    '(skill://traverse-graph/SKILL.md).';

// JSON-RPC·MCP 오류 코드
const E_PARSE = -32700, E_REQUEST = -32600, E_METHOD = -32601, E_PARAMS = -32602, E_INTERNAL = -32603;
const E_HEADER = -32020, E_VERSION = -32022;

const MAX_BODY = 64 * 1024;
const TTL_MS = 10 * 60 * 1000;          // 원본을 다시 가져오는 주기이자 클라이언트 캐시 힌트
const CACHE = { ttlMs: TTL_MS, cacheScope: 'public' };

const LANG_PROP = { type: 'string', enum: LANGS, description: 'Language of titles, summaries and body: ko (default), en or ja.' };

const TOOLS = [
    {
        name: 'search_docs',
        title: 'Search wiki documents',
        description: 'Search the wiki by keyword. Matches concepts, titles, section names and summaries (not full body text) ' +
            'and returns the best documents with name, title, summary and page URL. Follow up with get_doc to read one.',
        inputSchema: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Two to four keywords, e.g. "MCP skills approval" or "하네스 검증".' },
                lang: LANG_PROP,
                limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Maximum results (default 8).' },
            },
            required: ['query'],
        },
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    {
        name: 'get_doc',
        title: 'Read a wiki document',
        description: 'Return one document as plain text with a header (title, url, created, updated, license). ' +
            'Diagrams are replaced by their text description. Long documents are paged with offset.',
        inputSchema: {
            type: 'object',
            properties: {
                name: { type: 'string', description: 'Document name from search_docs, e.g. "skl-mcp-skills".' },
                lang: LANG_PROP,
                offset: { type: 'integer', minimum: 0, description: 'Character offset to continue from (default 0).' },
                max_chars: { type: 'integer', minimum: 1000, maximum: 60000, description: 'Maximum characters to return (default 24000).' },
            },
            required: ['name'],
        },
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    {
        name: 'related_docs',
        title: 'Follow the knowledge graph',
        description: 'Return the links of one document: related (computed from shared concepts), relations (typed links ' +
            'declared by the author: prerequisite, implements, example-of, evidence-for, supersedes) and citedBy (incoming relations).',
        inputSchema: {
            type: 'object',
            properties: {
                name: { type: 'string', description: 'Document name, e.g. "hns-rust-migration".' },
                lang: LANG_PROP,
            },
            required: ['name'],
        },
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    {
        name: 'list_sections',
        title: 'List sections and documents',
        description: 'Return every section of the wiki with its documents in reading order (name and title). Use it for an overview.',
        inputSchema: { type: 'object', properties: { lang: LANG_PROP } },
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
];

// ── 스킬 ────────────────────────────────────────────────────────────────
const skillUri = (name, path) => 'skill://' + name + '/' + path;
const SKILL_ENTRIES = SKILLS.map((s) => ({
    uri: skillUri(s.name, 'SKILL.md'),
    frontmatter: s.frontmatter,
    resources: s.files.map((f) => ({ uri: skillUri(s.name, f.path), digest: f.digest, size: f.size })),
}));
const SKILL_FILES = new Map();
for (const s of SKILLS) for (const f of s.files) SKILL_FILES.set(skillUri(s.name, f.path), f);

// ── 원본 가져오기 (아이솔레이트 메모리 + 엣지 캐시) ─────────────────────
const memo = new Map();
async function load(url, kind, deps) {
    const hit = memo.get(url);
    const now = Date.now();
    if (hit && now - hit.t < TTL_MS) return hit.v;
    const res = await deps.fetch(url, { cf: { cacheTtl: TTL_MS / 1000, cacheEverything: true } });
    if (!res.ok) {
        if (hit) return hit.v;                       // 원본이 잠깐 죽어도 가진 것으로 답한다
        const err = new Error('upstream ' + res.status + ' ' + url);
        err.status = res.status;
        throw err;
    }
    const v = kind === 'json' ? await res.json() : await res.text();
    memo.set(url, { t: now, v });
    if (memo.size > 400) memo.delete(memo.keys().next().value);
    return v;
}

async function corpus(lang, deps) {
    const [graph, index, dates] = await Promise.all([
        load(SITE + 'data/knowledge-graph.json', 'json', deps),
        load(SITE + 'data/knowledge-index.' + lang + '.json', 'json', deps),
        load(SITE + 'data/doc-dates.json', 'json', deps).catch(() => ({ docs: {} })),
    ]);
    const loc = new Map(index.docs.map((d) => [d.name, d]));
    const docs = graph.nodes.map((n) => {
        const l = loc.get(n.name) || n;
        // url은 원문 조각 주소(docs/ko/<path>) — 언어만 바꾸면 그 언어의 조각이다.
        const path = String(n.url || '').replace(SITE + 'docs/ko/', '');
        return {
            name: n.name, path,
            title: l.title || n.title, summary: l.summary || n.summary, detail: l.detail || n.detail || '',
            section: l.sectionL || l.section || n.section, concepts: n.concepts || [],
            related: l.related || n.related || [], relations: l.relations || n.relations || [],
            citedBy: l.citedBy || n.citedBy || [],
            page: lang === 'ko' ? SITE + 'p/' + n.name + '/' : SITE + 'p/' + lang + '/' + n.name + '/',
            dates: (dates.docs || {})[n.name] || null,
        };
    });
    return { docs, byName: new Map(docs.map((d) => [d.name, d])) };
}

async function conceptLabels(lang, deps) {
    if (lang === 'ko') return {};
    try { return (await load(SITE + 'tools/concepts.' + lang + '.json', 'json', deps)).labels || {}; }
    catch (_) { return {}; }                          // 없어도 검색은 된다 — 개념 키(한국어)로만 맞춘다
}

// ── 본문 조각(HTML) → 읽기용 텍스트 ─────────────────────────────────────
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', rarr: '→', larr: '←',
    ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', mdash: '—', ndash: '–', hellip: '…', times: '×' };
function decode(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
        if (e[0] === '#') {
            const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
            return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
        }
        return Object.prototype.hasOwnProperty.call(ENT, e) ? ENT[e] : m;
    });
}
const strip = (s) => s.replace(/<[^>]+>/g, '');
const attr = (tag, name) => { const m = new RegExp('\\b' + name + '="([^"]*)"').exec(tag); return m ? m[1] : ''; };

export function htmlToText(html) {
    const keep = [];
    const park = (text) => { keep.push(text); return '\u0000' + (keep.length - 1) + '\u0000'; };
    let s = html.replace(/\r/g, '');
    s = s.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/g, (m, body) => park('\n```\n' + decode(strip(body)).replace(/\n+$/, '') + '\n```\n'));
    s = s.replace(/<svg\b([^>]*)>[\s\S]*?<\/svg>/g, (m, a) => park('\n[diagram: ' + decode(attr(a, 'aria-label')) + ']\n'));
    s = s.replace(/<figure\b[^>]*>([\s\S]*?)<\/figure>/g, (m, body) => {
        const img = /<img\b[^>]*>/.exec(body);
        const cap = /<figcaption[^>]*>([\s\S]*?)<\/figcaption>/.exec(body);
        return park('\n[image: ' + decode(img ? attr(img[0], 'alt') : '') + (cap ? ' / ' + decode(strip(cap[1])).trim() : '') + ']\n');
    });
    s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/g, (m, a, text) => {
        const href = attr(a, 'href');
        if (href.startsWith('#!')) return text + ' (wiki:' + href.slice(2) + ')';
        if (/^https?:/.test(href)) return text + ' (' + href + ')';
        return text;
    });
    s = s.replace(/\s*\n\s*/g, ' ');
    s = s.replace(/<h2\b[^>]*>/g, '\n\n# ').replace(/<h3\b[^>]*>/g, '\n\n## ').replace(/<h4\b[^>]*>/g, '\n\n### ');
    s = s.replace(/<li\b[^>]*>/g, '\n- ').replace(/<tr\b[^>]*>/g, '\n').replace(/<\/t[hd]>\s*<t[hd]\b[^>]*>/g, ' | ');
    s = s.replace(/<br\s*\/?>/g, '\n').replace(/<\/(p|div|h[2-4]|ul|ol|table|thead|tbody)>/g, '\n').replace(/<(p|div|ul|ol|table)\b[^>]*>/g, '\n');
    s = decode(strip(s));
    // 줄 정리를 먼저 하고 나서 코드·도식을 되돌린다 — 코드 블록의 들여쓰기를 지키려고.
    s = s.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n');
    s = s.replace(/\u0000(\d+)\u0000/g, (m, i) => keep[+i]);
    return s.replace(/\n{3,}/g, '\n\n').trim();
}

// ── 도구 구현 ───────────────────────────────────────────────────────────
const text = (t, structured, isError) => ({
    content: [{ type: 'text', text: t }],
    ...(structured !== undefined ? { structuredContent: structured } : {}),
    isError: !!isError,
});
const fail = (msg) => text(msg, undefined, true);
const pickLang = (a) => (LANGS.includes(a && a.lang) ? a.lang : 'ko');

async function searchDocs(a, deps) {
    const q = String((a && a.query) || '').toLowerCase().trim();
    if (!q) return fail('query is required.');
    const lang = pickLang(a);
    const limit = Math.min(20, Math.max(1, Number.isInteger(a.limit) ? a.limit : 8));
    const [{ docs }, labels] = await Promise.all([corpus(lang, deps), conceptLabels(lang, deps)]);
    const terms = q.split(/\s+/).filter(Boolean).slice(0, 8);
    const scored = [];
    for (const d of docs) {
        if (d.name.startsWith('wl-')) continue;       // 워크로그는 운영 기록이라 검색에서 뺀다
        const concepts = d.concepts.flatMap((c) => [c.toLowerCase(), String(labels[c] || '').toLowerCase()]).filter(Boolean);
        const title = d.title.toLowerCase(), section = String(d.section).toLowerCase();
        const summary = d.summary.toLowerCase(), detail = d.detail.toLowerCase();
        let score = 0, hit = 0;
        for (const t of terms) {
            let s = 0;
            if (concepts.includes(t)) s = 8;
            else if (concepts.some((c) => c.includes(t))) s = 5;
            if (title.includes(t)) s = Math.max(s, 4);
            if (d.name.includes(t)) s = Math.max(s, 4);
            if (section.includes(t) || summary.includes(t)) s = Math.max(s, 2);
            if (!s && detail.includes(t)) s = 1;
            if (s) hit++;
            score += s;
        }
        if (hit) scored.push({ d, score: score + (hit === terms.length ? 10 : 0) });
    }
    scored.sort((x, y) => y.score - x.score || x.d.name.localeCompare(y.d.name));
    const results = scored.slice(0, limit).map(({ d, score }) => ({
        name: d.name, title: d.title, summary: d.summary, section: d.section, url: d.page, score,
    }));
    if (!results.length) return text('No documents matched "' + q + '". Try a broader keyword or the Korean term.', { results: [] });
    return text(results.map((r, i) => (i + 1) + '. ' + r.title + '\n   name: ' + r.name + '\n   section: ' + r.section +
        '\n   url: ' + r.url + '\n   ' + r.summary).join('\n\n'), { results });
}

async function getDoc(a, deps) {
    const name = String((a && a.name) || '');
    const lang = pickLang(a);
    const { byName } = await corpus(lang, deps);
    const d = byName.get(name);
    if (!d || !d.path) return fail('No document named "' + name + '". Use search_docs or list_sections to find names.');
    let used = lang, html;
    try { html = await load(SITE + 'docs/' + lang + '/' + d.path, 'text', deps); }
    catch (e) {
        if (lang === 'ko' || e.status !== 404) throw e;
        used = 'ko';                                   // 번역이 없는 문서(워크로그 등)는 한국어 원문으로
        html = await load(SITE + 'docs/ko/' + d.path, 'text', deps);
    }
    const body = htmlToText(html);
    const offset = Math.max(0, Number.isInteger(a.offset) ? a.offset : 0);
    const max = Math.min(60000, Math.max(1000, Number.isInteger(a.max_chars) ? a.max_chars : 24000));
    const slice = body.slice(offset, offset + max);
    const more = offset + slice.length < body.length;
    const header = [
        'title: ' + d.title, 'name: ' + d.name, 'url: ' + d.page, 'language: ' + used +
            (used !== lang ? ' (no ' + lang + ' translation; Korean original returned)' : ''),
        'section: ' + d.section,
        d.dates ? 'created: ' + d.dates.c + '\nupdated: ' + d.dates.u : null,
        'license: CC BY 4.0 (cite the url above)',
        'characters: ' + offset + '-' + (offset + slice.length) + ' of ' + body.length +
            (more ? ' (call again with offset=' + (offset + slice.length) + ' for the rest)' : ''),
    ].filter(Boolean).join('\n');
    return text(header + '\n\n' + slice, {
        name: d.name, title: d.title, url: d.page, language: used, section: d.section,
        created: d.dates ? d.dates.c : null, updated: d.dates ? d.dates.u : null,
        offset, returned: slice.length, total: body.length, more,
    });
}

async function relatedDocs(a, deps) {
    const name = String((a && a.name) || '');
    const { byName } = await corpus(pickLang(a), deps);
    const d = byName.get(name);
    if (!d) return fail('No document named "' + name + '".');
    const title = (n) => (byName.get(n) || {}).title || n;
    const related = d.related.map((r) => ({ name: r.name, title: title(r.name), via: r.via, shared: r.shared || [] }));
    const relations = d.relations.map((r) => ({ target: r.target, title: title(r.target), type: r.type, evidenceRef: r.evidenceRef || '' }));
    // citedBy는 이름 목록이다 — 관계의 타입과 근거는 그 문서의 relations에서 찾아 붙인다.
    const citedBy = d.citedBy.map((n) => {
        const src = byName.get(n);
        const rel = src ? src.relations.find((r) => r.target === d.name) : null;
        return { name: n, title: title(n), type: rel ? rel.type : '', evidenceRef: rel ? (rel.evidenceRef || '') : '' };
    });
    const lines = [d.title + ' (' + d.name + ')', '', 'related (computed from shared concepts):'];
    for (const r of related) lines.push('- ' + r.title + ' [' + r.name + '] via ' + r.via + (r.shared.length ? ': ' + r.shared.join(', ') : ''));
    lines.push('', 'relations (declared, this document -> target):');
    for (const r of relations) lines.push('- ' + r.type + ' -> ' + r.title + ' [' + r.target + ']' + (r.evidenceRef ? '\n  ' + r.evidenceRef : ''));
    lines.push('', 'citedBy (declared by other documents, source -> this document):');
    for (const r of citedBy) lines.push('- ' + r.title + ' [' + r.name + '] ' + (r.type || 'relation') + ' -> this' + (r.evidenceRef ? '\n  ' + r.evidenceRef : ''));
    return text(lines.join('\n'), { name: d.name, title: d.title, related, relations, citedBy });
}

async function listSections(a, deps) {
    const { docs } = await corpus(pickLang(a), deps);
    const sections = [];
    const at = new Map();
    for (const d of docs) {
        if (d.name.startsWith('wl-')) continue;
        if (!at.has(d.section)) { at.set(d.section, sections.length); sections.push({ section: d.section, docs: [] }); }
        sections[at.get(d.section)].docs.push({ name: d.name, title: d.title });
    }
    return text(sections.map((s) => s.section + ' (' + s.docs.length + ')\n' +
        s.docs.map((d) => '- ' + d.title + ' [' + d.name + ']').join('\n')).join('\n\n'), { sections });
}

const TOOL_IMPL = { search_docs: searchDocs, get_doc: getDoc, related_docs: relatedDocs, list_sections: listSections };

// ── JSON-RPC ────────────────────────────────────────────────────────────
class RpcError extends Error {
    constructor(code, message, http, data) { super(message); this.code = code; this.http = http || 200; this.data = data; }
}

const HEADERS = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    // 공개 읽기 전용 서버라 어떤 Origin이든 받는다. 쿠키·자격증명을 쓰지 않고, 로컬
    // 서버가 아니어서 DNS 리바인딩으로 얻을 것이 없다. 브라우저 기반 MCP 클라이언트가
    // 붙을 수 있게 CORS를 연다(자격증명 헤더는 허용하지 않는다).
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name',
    'Access-Control-Max-Age': '86400',
};
const reply = (body, status) => new Response(body === null ? null : JSON.stringify(body), { status, headers: HEADERS });
const rpcError = (id, e, status) => reply({
    jsonrpc: '2.0', ...(id !== undefined ? { id } : {}),
    error: { code: e.code, message: e.message, ...(e.data !== undefined ? { data: e.data } : {}) },
}, status);

function headerValue(v) {
    // =?base64?…?= 표기(헤더에 못 싣는 값) 풀기
    const m = /^=\?base64\?(.*)\?=$/.exec(v || '');
    if (!m) return v;
    try {
        const bin = atob(m[1]);
        return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    } catch (_) { return v; }
}

function validateModern(request, msg) {
    const meta = (msg.params && msg.params._meta) || {};
    const requested = meta[K_VERSION];
    if (!MODERN_VERSIONS.includes(requested)) {
        throw new RpcError(E_VERSION, 'Unsupported protocol version', 400,
            { supported: MODERN_VERSIONS.concat(LEGACY_VERSIONS), requested: String(requested) });
    }
    const hv = request.headers.get('MCP-Protocol-Version');
    if (!hv) throw new RpcError(E_HEADER, 'Header mismatch: MCP-Protocol-Version header is missing', 400);
    if (hv !== requested) throw new RpcError(E_HEADER, "Header mismatch: MCP-Protocol-Version header value '" + hv + "' does not match body value '" + requested + "'", 400);
    const hm = request.headers.get('Mcp-Method');
    if (!hm) throw new RpcError(E_HEADER, 'Header mismatch: Mcp-Method header is missing', 400);
    if (hm !== msg.method) throw new RpcError(E_HEADER, "Header mismatch: Mcp-Method header value '" + hm + "' does not match body value '" + msg.method + "'", 400);
    if (msg.method === 'tools/call' || msg.method === 'resources/read') {
        const want = msg.method === 'tools/call' ? msg.params.name : msg.params.uri;
        const hn = request.headers.get('Mcp-Name');
        if (hn === null) throw new RpcError(E_HEADER, 'Header mismatch: Mcp-Name header is missing', 400);
        if (headerValue(hn) !== want) throw new RpcError(E_HEADER, "Header mismatch: Mcp-Name header value '" + headerValue(hn) + "' does not match body value '" + want + "'", 400);
    }
}

async function dispatch(msg, modern, deps) {
    const p = msg.params || {};
    switch (msg.method) {
        case 'server/discover':
            return {
                supportedVersions: MODERN_VERSIONS,
                capabilities: { tools: {}, resources: {}, extensions: { [SKILLS_EXT]: {} } },
                instructions: INSTRUCTIONS, ...CACHE,
            };
        case 'initialize': {
            if (modern) throw new RpcError(E_METHOD, 'initialize is not part of protocol ' + MODERN_VERSIONS[0] + '; use server/discover', 404);
            const want = p.protocolVersion;
            return {
                protocolVersion: LEGACY_VERSIONS.includes(want) ? want : LEGACY_VERSIONS[0],
                capabilities: { tools: {}, resources: {} },
                serverInfo: SERVER_INFO, instructions: INSTRUCTIONS,
            };
        }
        case 'ping':
            if (modern) throw new RpcError(E_METHOD, 'Method not found: ping', 404);
            return {};
        case 'tools/list':
            return { tools: TOOLS, ...CACHE };
        case 'tools/call': {
            const impl = TOOL_IMPL[p.name];
            if (!impl) throw new RpcError(E_PARAMS, 'Unknown tool: ' + p.name);
            const args = p.arguments === undefined ? {} : p.arguments;
            if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new RpcError(E_PARAMS, 'arguments must be an object');
            return impl(args, deps);
        }
        case 'resources/list':
            return {
                resources: [...SKILL_FILES.entries()].map(([uri, f]) => {
                    const isSkill = f.path === 'SKILL.md';
                    const s = SKILLS.find((x) => uri === skillUri(x.name, f.path));
                    return {
                        uri, mimeType: f.mimeType, size: f.size,
                        name: isSkill && s ? s.frontmatter.name : uri.replace('skill://', ''),
                        ...(isSkill && s ? { description: s.frontmatter.description } : {}),
                    };
                }),
                ...CACHE,
            };
        case 'resources/templates/list':
            return { resourceTemplates: [], ...CACHE };
        case 'resources/read': {
            const f = SKILL_FILES.get(p.uri);
            if (!f) throw new RpcError(E_PARAMS, 'Resource not found: ' + p.uri);
            return { contents: [{ uri: p.uri, mimeType: f.mimeType, text: f.text }], ...CACHE };
        }
        case 'skills/list':
            return { skills: SKILL_ENTRIES, ...CACHE };
        case 'skills/get': {
            const entry = SKILL_ENTRIES.find((s) => s.uri === p.uri);
            if (!entry) throw new RpcError(E_PARAMS, 'No skill is served at ' + p.uri);
            return { skill: entry, ...CACHE };
        }
        default:
            throw new RpcError(E_METHOD, 'Method not found: ' + msg.method, modern ? 404 : 200);
    }
}

// IP당 연타 눌러 두기 — 메모리에만 있고 저장하지 않는다(좋아요 계층과 같은 태도).
const hits = new Map();
function throttled(ip) {
    if (!ip) return false;
    const now = Date.now();
    const arr = (hits.get(ip) || []).filter((t) => now - t < 10_000);
    arr.push(now);
    hits.set(ip, arr);
    if (hits.size > 5000) hits.delete(hits.keys().next().value);
    return arr.length > 60;
}

export async function handleMcp(request, deps) {
    deps = deps || { fetch: (u, o) => fetch(u, o) };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEADERS });
    if (request.method !== 'POST') {
        // 2026-07-28에는 GET 스트림도 세션 DELETE도 없다.
        return new Response(null, { status: 405, headers: { ...HEADERS, Allow: 'POST, OPTIONS' } });
    }
    if (throttled(request.headers.get('CF-Connecting-IP'))) {
        return rpcError(undefined, new RpcError(E_REQUEST, 'Too many requests; slow down'), 429);
    }
    const raw = await request.text();
    if (raw.length > MAX_BODY) return rpcError(undefined, new RpcError(E_REQUEST, 'Request body too large'), 413);
    let msg;
    try { msg = JSON.parse(raw); } catch (_) { return rpcError(undefined, new RpcError(E_PARSE, 'Parse error'), 400); }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
        return rpcError(msg && !Array.isArray(msg) ? msg.id : undefined, new RpcError(E_REQUEST, 'Invalid request: expected one JSON-RPC 2.0 request object'), 400);
    }
    // 알림(id 없음) — 구판 클라이언트의 notifications/initialized 등. 받았다고만 답한다.
    if (msg.id === undefined || msg.id === null) return new Response(null, { status: 202, headers: HEADERS });

    const meta = msg.params && typeof msg.params === 'object' ? msg.params._meta : undefined;
    const hv = request.headers.get('MCP-Protocol-Version');
    // 시대 판정: 요청 메타에 버전이 있거나, 헤더가 새 판이거나, server/discover면 새 방식.
    const modern = msg.method !== 'initialize' &&
        ((meta && meta[K_VERSION] !== undefined) || MODERN_VERSIONS.includes(hv) || msg.method === 'server/discover' ||
         (hv !== null && !LEGACY_VERSIONS.includes(hv)));
    try {
        if (modern) validateModern(request, msg);
        const result = await dispatch(msg, modern, deps);
        const full = modern
            ? { resultType: 'complete', ...result, _meta: { [K_SERVER]: SERVER_INFO } }
            : result;
        return reply({ jsonrpc: '2.0', id: msg.id, result: full }, 200);
    } catch (e) {
        if (e instanceof RpcError) return rpcError(msg.id, e, e.http);
        console.error(e);
        return rpcError(msg.id, new RpcError(E_INTERNAL, 'Internal error'), 200);
    }
}
