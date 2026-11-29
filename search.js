// search.js — 통합 검색: 전문(lazy full-text) · 개념 · 검색 화면 UI(게임 도크 마크업 포함).
// index.html에서 추출 (동작 불변 이동). buildTextIndex의 '전 문서 fetch' 절벽 교체는
// 이 모듈 내부 수술로 국소화된다. 로드 순서: i18n 이후, games보다 앞뒤 무관, app 부트 이전.
// ---- Unified search screen (landing page & title click) ----
// Full-text index over the doc bodies, built lazily in the background
// the first time the search screen opens.
var DOC_TEXT = {};        // name -> lowercased plain-text body (matching)
var DOC_TEXT_RAW = {};    // name -> plain-text body, original case (snippets)
var TEXT_INDEX_READY = false;
var textIndexStarted = false;

// Work Log entries are dev journal, not reference content — keep them
// out of the unified search (results and the body index alike).
function isSearchableDoc(d){
    return d.section.indexOf('Work Log') !== 0;
}

// Turn a doc's HTML into searchable plain text. Bodies carry only
// inline SVG (no external <img>), so a detached element is safe and
// its textContent also captures diagram labels.
function stripHtml(html){
    var d = document.createElement('div');
    d.innerHTML = html;
    return (d.textContent || '').replace(/\s+/g, ' ').trim();
}

function buildTextIndex(){
    return Promise.all(DOCS.filter(isSearchableDoc).map(function(d){
        return fetchDoc(d.name).then(function(t){
            var txt = stripHtml(t);
            DOC_TEXT_RAW[d.name] = txt;
            DOC_TEXT[d.name] = txt.toLowerCase();
        }).catch(function(){});
    })).then(function(){
        TEXT_INDEX_READY = true;
        // Re-run the current query now that bodies are searchable.
        var box = document.getElementById('search-input');
        var _sr = document.getElementById('search-results');
        if(box && box.value.trim() && _sr && _sr.classList.contains('open')){ renderSearchResults(box.value); }
    });
}

function ensureTextIndex(){
    if(textIndexStarted){ return; }
    textIndexStarted = true;
    buildTextIndex();
}

// ---- Query normalisation ----
// Measured on 2026-09-24 (kgs-accuracy): every sentence query failed, because
// a page is listed only if every space-separated piece appears in it, and
// pieces such as "불러와지나요?" or "documents?" appear nowhere. Each piece is
// now turned into the forms worth matching — punctuation trimmed, a Korean
// particle/ending or an English suffix peeled off as an alternative stem,
// Japanese split into script runs — and question words are dropped. Matching
// stays substring-based, so a stem like "adopt" still finds "adopting".
var SEARCH_PUNCT = /^[\s?!.,;:\"'`()\[\]{}<>…·‧–—\-？！。、「」『』（）【】“”‘’]+|[\s?!.,;:\"'`()\[\]{}<>…·‧–—\-？！。、「」『』（）【】“”‘’]+$/g;
var SEARCH_STOP = {
    // English function and question words
    'a':1,'an':1,'the':1,'is':1,'are':1,'was':1,'were':1,'be':1,'do':1,'does':1,'did':1,
    'how':1,'what':1,'why':1,'when':1,'where':1,'which':1,'who':1,'can':1,'could':1,
    'should':1,'would':1,'will':1,'i':1,'my':1,'me':1,'you':1,'your':1,'it':1,'its':1,
    'this':1,'that':1,'these':1,'those':1,'of':1,'to':1,'in':1,'on':1,'for':1,'with':1,
    'and':1,'or':1,'from':1,'into':1,'about':1,'if':1,'much':1,'many':1,
    // Korean question words and fillers that carry no topic
    '어떻게':1,'언제':1,'무엇':1,'무엇이':1,'무엇을':1,'뭐':1,'뭐가':1,'뭘':1,'무슨':1,
    '뭔가요':1,'뭐예요':1,'왜':1,'어디':1,'어떤':1,'어느':1,
    '누가':1,'얼마':1,'얼마나':1,'이':1,'그':1,'저':1,'좀':1,'더':1,'잘':1,'수':1,
    // Korean question verbs that stand alone as a piece
    '있나요':1,'없나요':1,'하나요':1,'되나요':1,'있어요':1,'없어요':1,'해요':1,'돼요':1,
    '됩니다':1,'합니다':1,'있습니다':1,'궁금해요':1,'궁금합니다':1,'싶어요':1,'싶습니다':1,
    '할까요':1,'될까요':1,'알려줘':1,'알려주세요':1
};
// Longest first. Peeled only when a stem of 2+ syllables remains.
var KO_ENDINGS = ['인가요','하나요','되나요','있나요','없나요','습니까','싶어요','려면요',
    '으려면','하려면','이에요','에서는','에게서','으로는','으로서','으로써','이라는','이라고',
    '나요','가요','까요','세요','어요','아요','해요','예요','에요','려면','인지',
    '에서','에게','으로','까지','부터','처럼','보다','이랑','하고','이나','이란','라는','라고',
    '에는','와는','과는','은','는','이','가','을','를','의','에','로','와','과','도','만','랑','란'];
var EN_SUFFIXES = ['ations','ation','ments','ment','ings','ing','ions','ion','ness','ers','er',
    'ies','ied','es','ed','ly','s'];
var HANGUL = /[가-힣]/, JA = /[぀-ヿ一-鿿]/;

function koStems(t){
    var out = [];
    for(var i = 0; i < KO_ENDINGS.length; i++){
        var e = KO_ENDINGS[i];
        if(t.length > e.length && t.slice(-e.length) === e){
            var st = t.slice(0, -e.length);
            // 'code에서' → 'code': a latin word with a Korean particle glued on
            if(st.length >= 2 && (HANGUL.test(st) || /^[a-z0-9.+#\-]+$/.test(st))){
                out.push(st);
                // light verbs: 연결하(다)·사용되(다) → 연결·사용
                var last = st.slice(-1);
                if((last === '하' || last === '되') && st.length >= 3){ out.push(st.slice(0, -1)); }
            }
            break;
        }
    }
    return out;
}
function enStem(t){
    if(!/^[a-z]+$/.test(t)){ return null; }
    for(var i = 0; i < EN_SUFFIXES.length; i++){
        var x = EN_SUFFIXES[i];
        if(t.length > x.length && t.slice(-x.length) === x){
            var st = t.slice(0, -x.length);
            return st.length >= 4 ? st : null;
        }
    }
    return null;
}
// Japanese has no spaces: keep katakana, kanji and latin runs (2+ chars),
// drop hiragana runs (particles and okurigana).
function jaRuns(t){
    var runs = [], cur = '', kind = '';
    function cls(ch){
        if(/[゠-ヿ]/.test(ch)){ return 'kata'; }
        if(/[一-鿿㐀-䶿]/.test(ch)){ return 'kanji'; }
        if(/[぀-ゟ]/.test(ch)){ return 'hira'; }
        if(/[a-z0-9.\-]/.test(ch)){ return 'latin'; }
        return 'other';
    }
    for(var i = 0; i < t.length; i++){
        var k = cls(t[i]);
        if(k !== kind && cur){ runs.push([kind, cur]); cur = ''; }
        kind = k; cur += t[i];
    }
    if(cur){ runs.push([kind, cur]); }
    return runs.filter(function(r){ return r[0] !== 'hira' && r[0] !== 'other' && r[1].length >= 2; })
               .map(function(r){ return r[1]; });
}
// query -> [{raw, forms:[...]}]; forms are what each piece may match as.
function normalizeQuery(query){
    var pieces = [];
    query.trim().toLowerCase().split(/\s+/).forEach(function(p){
        p = p.replace(SEARCH_PUNCT, '');
        if(!p){ return; }
        if(JA.test(p) && !HANGUL.test(p)){
            var runs = jaRuns(p);
            if(runs.length){ runs.forEach(function(r){ pieces.push(r); }); return; }
        }
        pieces.push(p);
    });
    var terms = pieces.map(function(p){
        var forms = [p];
        if(HANGUL.test(p)){ koStems(p).forEach(function(s){ if(forms.indexOf(s) === -1){ forms.push(s); } }); }
        var es = enStem(p); if(es && forms.indexOf(es) === -1){ forms.push(es); }
        return { raw: p, forms: forms };
    });
    var kept = terms.filter(function(t){
        return !SEARCH_STOP[t.raw] && !(t.forms[1] && SEARCH_STOP[t.forms[1]]);
    });
    return kept.length ? kept : terms;   // a query of only stopwords still searches
}

function isDatedArticle(d){ return /^news-\d{8}-/.test(d.name); }

// Score one piece against one doc: the best field weight over its forms —
// concept 5 (exact 8) > label 4 > tag 3 > summary/section 2 > body 1 — plus a
// title bonus (+3 when the title starts with it, +1 when it merely contains
// it) so the page ABOUT a word outranks pages that carry it as one concept.
function scoreTerm(t, f){
    var s = 0, matched = [];
    t.forms.forEach(function(form){
        for(var i = 0; i < f.conceptHay.length; i++){
            if(f.conceptHay[i].s.indexOf(form) !== -1){
                s = Math.max(s, f.conceptHay[i].s === form ? 8 : 5);
                if(matched.indexOf(f.conceptHay[i].key) === -1){ matched.push(f.conceptHay[i].key); }
            }
        }
        if(f.label.indexOf(form) !== -1){ s = Math.max(s, 4); }
        if(f.tags.indexOf(form) !== -1){ s = Math.max(s, 3); }
        if(f.summary.indexOf(form) !== -1){ s = Math.max(s, 2); }
        if(f.section.indexOf(form) !== -1){ s = Math.max(s, 2); }
        if(f.body.indexOf(form) !== -1){ s = Math.max(s, 1); }
    });
    if(s > 0){
        var bonus = 0;
        t.forms.forEach(function(form){
            if(f.label.indexOf(form) === 0){ bonus = Math.max(bonus, 3); }
            else if(f.label.indexOf(form) !== -1){ bonus = Math.max(bonus, 1); }
        });
        s += bonus;
    }
    return { s: s, matched: matched };
}

function docFields(d){
    var info = KNOWLEDGE ? KNOWLEDGE[d.name] : null;
    var concepts = (info && info.concepts) || [];
    // 개념은 키(canonical)와 현지화 표시명 **둘 다로** 매칭한다 — 영어로
    // 'knowledge graph'를 쳐도 '지식그래프' 키를 가진 문서가 잡히게. 다만
    // 결과 칩에 담는 것은 언제나 키(표시는 렌더 시 conceptLabel이 맡는다).
    var conceptHay = [];
    concepts.forEach(function(c){
        conceptHay.push({ key: c, s: c.toLowerCase() });
        var cl = conceptLabel(c);
        if(cl !== c){ conceptHay.push({ key: c, s: cl.toLowerCase() }); }
    });
    return { conceptHay: conceptHay, label: d.label.toLowerCase(), section: d.section.toLowerCase(),
             tags: d.tags.join(' ').toLowerCase(), summary: (((info && info.summary) || '') + ' ' + ((info && info.detail) || '')).toLowerCase(),
             body: DOC_TEXT[d.name] || '' };
}

// Concept-aware ranked search in three passes. (1) Every piece must match
// somewhere in the page. (2) If nothing does, pieces that match no page at
// all are dropped and (1) is retried. (3) If still nothing, pages matching at
// least half of the remaining pieces are listed (any one piece, if none
// reach half), most pieces first. Results
// of (2) and (3) carry `partial` so the screen can say so. Ties: evergreen
// pages before dated articles, then newest (DOCS order).
// Returns [{d, score, concepts}] with .partial and .terms (forms to highlight).
function searchDocs(query){
    var terms = normalizeQuery(query || '');
    var out = [];
    out.partial = false; out.terms = [];
    if(!terms.length){ return out; }
    var docs = DOCS.filter(isSearchableDoc).map(function(d){ return { d: d, f: docFields(d) }; });
    function run(ts, need){
        var res = [];
        docs.forEach(function(x){
            var score = 0, hit = 0, matched = [];
            ts.forEach(function(t){
                var r = scoreTerm(t, x.f);
                if(r.s > 0){ hit++; score += r.s; r.matched.forEach(function(c){ if(matched.indexOf(c) === -1){ matched.push(c); } }); }
            });
            if(hit >= need && score > 0){ res.push({ d: x.d, score: score, hit: hit, concepts: matched }); }
        });
        res.sort(function(a, b){
            return (b.hit - a.hit) || (b.score - a.score) ||
                   ((isDatedArticle(a.d) ? 1 : 0) - (isDatedArticle(b.d) ? 1 : 0));
        });
        return res;
    }
    var flat = function(ts){ var f = []; ts.forEach(function(t){ f = f.concat(t.forms); }); return f; };
    var res = run(terms, terms.length);
    if(res.length){ res.terms = flat(terms); res.partial = false; return res; }
    var live = terms.filter(function(t){ return docs.some(function(x){ return scoreTerm(t, x.f).s > 0; }); });
    if(!live.length){ return out; }
    if(live.length < terms.length){
        res = run(live, live.length);
        if(res.length){ res.terms = flat(live); res.partial = true; return res; }
    }
    res = run(live, Math.max(1, Math.ceil(live.length / 2)));
    if(!res.length){ res = run(live, 1); }   // still ranked: most pieces first
    res.terms = flat(live); res.partial = true;
    return res;
}

// Concept names containing the query — offered as one-tap pivots so a
// user can search by meaning (the wiki's shared vocabulary).
var ALL_CONCEPTS = [];
function buildConceptIndex(){
    var set = {};
    Object.keys(KNOWLEDGE || {}).forEach(function(n){
        ((KNOWLEDGE[n] && KNOWLEDGE[n].concepts) || []).forEach(function(c){ set[c] = true; });
    });
    ALL_CONCEPTS = Object.keys(set).sort(function(a, b){ return a.localeCompare(b, 'ko'); });
}
function conceptSuggestions(query){
    var q = query.trim().toLowerCase();
    if(!q || !ALL_CONCEPTS.length){ return []; }
    return ALL_CONCEPTS.filter(function(c){
        var cl = c.toLowerCase(), ll = conceptLabel(c).toLowerCase();
        if(cl === q || ll === q){ return false; }   // skip the exact-typed one
        // 개념 키(한국어)와 표시명(영어) 어느 쪽으로 쳐도 잡히게 — 영어 사용자가
        // 화면에 보이는 라벨을 그대로 입력하는 것이 자연스럽다.
        return cl.indexOf(q) !== -1 || ll.indexOf(q) !== -1;
    }).slice(0, 6);
}
function pickConcept(el){
    var box = document.getElementById('search-input');
    if(box){ box.value = el.getAttribute('data-c'); box.focus(); renderSearchResults(box.value); }
}

// Wrap each search term in <mark>, matching against the RAW text (so
// terms like "amp"/"lt" don't hit HTML entities), then escape each
// segment. Case-insensitive; overlapping matches merged.
function highlightTerms(text, terms){
    var lower = text.toLowerCase(), ranges = [];
    terms.forEach(function(t){
        if(!t){ return; }
        t = t.toLowerCase();
        var i = 0, p;
        while((p = lower.indexOf(t, i)) !== -1){ ranges.push([p, p + t.length]); i = p + t.length; }
    });
    if(!ranges.length){ return escapeHtml(text); }
    ranges.sort(function(a, b){ return a[0] - b[0]; });
    var merged = [];
    ranges.forEach(function(r){
        var last = merged[merged.length - 1];
        if(last && r[0] <= last[1]){ last[1] = Math.max(last[1], r[1]); }
        else { merged.push(r.slice()); }
    });
    var out = '', pos = 0;
    merged.forEach(function(r){
        out += escapeHtml(text.slice(pos, r[0]))
             + '<mark>' + escapeHtml(text.slice(r[0], r[1])) + '</mark>';
        pos = r[1];
    });
    return out + escapeHtml(text.slice(pos));
}

// A short body excerpt around the first matching term, highlighted.
// Empty when the match was only in the label/section/tags.
function makeSnippet(name, terms){
    var low = DOC_TEXT[name], raw = DOC_TEXT_RAW[name];
    if(!low || !raw){ return ''; }
    var pos = -1;
    terms.forEach(function(t){
        var p = t ? low.indexOf(t) : -1;
        if(p !== -1 && (pos === -1 || p < pos)){ pos = p; }
    });
    if(pos === -1){ return ''; }
    var start = Math.max(0, pos - 40);
    var end = Math.min(raw.length, pos + 80);
    return (start > 0 ? '…' : '') + highlightTerms(raw.slice(start, end), terms)
         + (end < raw.length ? '…' : '');
}

var SEARCH_LIMIT = 8;
// Show/hide the results panel AND the 2048 board watermark in lockstep.
// Hiding only removes .open (CSS: #search-results:not(.open){display:none})
// so the built results and the typed query survive — an outside click can
// dismiss, and re-focusing the field restores them.
function setSearchShown(on){
    var r = document.getElementById('search-results');
    var s = document.querySelector('.search-screen');
    if(r){ r.classList.toggle('open', on); }
    if(s){ s.classList.toggle('searching', on); }
}
// 지우기 컨트롤은 입력이 있을 때만 — 빈 검색창에 X가 떠 있으면 지울 것도
// 없는데 존재감만 남는다. .search-field의 클래스로 CSS가 여닫는다.
function syncSearchClear(v){
    var f = document.querySelector('.search-field');
    if(f){ f.classList.toggle('has-text', !!(v || '').length); }
}
window.clearSearchInput = function(){
    var b = document.getElementById('search-input');
    if(!b){ return; }
    b.value = '';
    renderSearchResults('');
    b.focus();
};
function renderSearchResults(query){
    var box = document.getElementById('search-results');
    if(!box){ return; }
    syncSearchClear(query);
    paddleReset();   // typing = searching: glide the field back home
    var q = query.trim();
    if(!q){ box.innerHTML = ''; setSearchShown(false); return; }
    var hits = searchDocs(query);
    var terms = hits.terms && hits.terms.length ? hits.terms : q.toLowerCase().split(/\s+/);
    var indexing = !TEXT_INDEX_READY
                 ? '<p class="search-indexing">' + STR('searchIndexing') + '</p>' : '';
    // Meaning-level pivots: concepts the query partially names.
    var suggests = conceptSuggestions(query);
    var suggestHtml = '';
    if(suggests.length){
        suggestHtml = '<div class="sh-suggests"><span class="sh-suggests-label">' + STR('searchSuggests') + '</span>';
        suggests.forEach(function(c){
            suggestHtml += '<button type="button" class="sh-suggest" data-c="'
                        +  escapeHtml(c) + '" onclick="pickConcept(this)">'
                        +  escapeHtml(conceptLabel(c)) + '</button>';
        });
        suggestHtml += '</div>';
    }
    if(!hits.length){
        box.innerHTML = suggestHtml
                      + '<p class="search-empty">' + STRF('searchEmpty', { q: escapeHtml(q) }) + '</p>' + indexing;
        setSearchShown(true);
        return;
    }
    var html = suggestHtml;
    // Fallback results (not every word found in one page) say so.
    if(hits.partial){ html += '<p class="search-indexing search-partial">' + STR('searchPartial') + '</p>'; }
    hits.slice(0, SEARCH_LIMIT).forEach(function(h){
        var d = h.d;
        html += '<a class="search-hit" href="#!' + d.name + '">'
             +  '<span class="sh-label">' + escapeHtml(d.label) + '</span>'
             +  '<span class="sh-meta">' + escapeHtml(d.sectionL) + '</span>';
        // Which concept(s) matched — the "semantic" signal.
        if(h.concepts.length){
            html += '<span class="sh-concepts">';
            h.concepts.slice(0, 3).forEach(function(c){
                html += '<span class="sh-concept">' + escapeHtml(conceptLabel(c)) + '</span>';
            });
            html += '</span>';
        }
        // Body snippet around the match; else fall back to the AI summary.
        var snip = makeSnippet(d.name, terms);
        if(snip){
            html += '<span class="sh-snippet">' + snip + '</span>';
        } else {
            var info = KNOWLEDGE && KNOWLEDGE[d.name];
            if(info && info.summary){
                html += '<span class="sh-summary">' + escapeHtml(info.summary) + '</span>';
            }
        }
        if(d.tags.length){
            html += '<span class="sh-tags">';
            d.tags.slice(0, 4).forEach(function(t){
                html += '<span class="sh-tag">' + escapeHtml(t) + '</span>';
            });
            html += '</span>';
        }
        html += '</a>';
    });
    if(hits.length > SEARCH_LIMIT){
        html += '<p class="search-more">' + STRF('searchMore', { n: hits.length - SEARCH_LIMIT }) + '</p>';
    }
    box.innerHTML = html + indexing;
    setSearchShown(true);
}

// 검색창 아래 '최근 등재' 알약 3개 — 생성일순(recentDocs)에서 메타 페이지·워크로그를 뺀 앞 셋.
function renderSearchRecent(){
    var el = document.getElementById('search-recent');
    if(!el){ return; }
    var docs = (typeof recentDocs === 'function' ? recentDocs() : []).slice(0, 3);
    if(!docs.length){ el.innerHTML = ''; return; }
    el.innerHTML = '<span class="k">' + escapeHtml(STR('searchRecent')) + '</span>'
        + docs.map(function(d){
            return '<a href="#!' + escapeHtml(d.name) + '">' + escapeHtml(d.label) + '</a>';
        }).join('');
}
function showSearch(){
    var html =
        '<div class="search-screen">'
      // 수묵 잉크 배경. 번짐 질감은 프랙탈 노이즈를 '정적 mask-image'(style.css의
      // --ink-mask, 데이터 URI SVG)에 구워 1회만 래스터 — 라이브 filter를 매 프레임
      // 재계산하던 옛 방식이 5fps로 떨어져(옆 캔버스 리페인트가 필터 캐시 무효화) 이전.
      // 색은 background: var(--accent)가 마스크 알파로 드러나 테마 대응, 애니는
      // transform/opacity만이라 컴포지터가 처리(60fps).
      +   '<div class="search-ink" aria-hidden="true">'
      // 대·중·소 세 웅덩이. 이동·진하기 변화는 startInkDrift()가 WAAPI로 랜덤 부여.
      +     '<span class="ink-blob ib1"></span><span class="ink-blob ib2"></span>'
      +     '<span class="ink-blob ib3"></span>'
      // 커서 자취 — startSearchInk()가 pointermove 때 이 안의 스탬프 풀을 재사용.
      +     '<div class="ink-trail"></div>'
      +   '</div>'
      +   '<canvas class="search-game" aria-hidden="true"></canvas>'
      +   '<div class="search-core">'
      +     '<h2 class="search-head">' + STR('searchHead') + '</h2>'
      +     '<p class="search-sub">' + escapeHtml(STR('searchSubline')) + '</p>'
      +     '<div class="search-field">'
      +       '<input id="search-input" type="search" autocomplete="off"'
      +         ' placeholder="' + STR('searchPh') + '"'
      +         ' oninput="renderSearchResults(this.value)">'
      +       '<span class="search-ctrls">'
      +         '<button type="button" class="search-clear" title="' + STR('searchClearAria') + '" aria-label="' + STR('searchClearAria') + '"'
      +           ' onpointerdown="event.stopPropagation()" onclick="clearSearchInput()"></button>'
      +         '<button type="button" class="search-new" title="' + STR('newCollect') + '" aria-label="' + STR('newCollect') + '"'
      +           ' onpointerdown="event.stopPropagation()" onclick="location.hash=\'#!new\'">'
      +           'new<span class="plus" aria-hidden="true">+</span></button>'
      +         '<button type="button" class="search-go" title="' + STR('searchGoAria') + '" aria-label="' + STR('searchGoAria') + '"'
      +           ' onpointerdown="event.stopPropagation()"'
      +           ' onclick="var b=document.getElementById(\'search-input\'); renderSearchResults(b.value); b.focus();">'
      +           '<span class="go-dot" aria-hidden="true"></span></button>'
      +       '</span>'
      +     '</div>'
      +     '<div id="search-recent"></div>'
      +     '<div id="search-results"></div>'
      +   '</div>'
      +   (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? '' :
          '<div class="game-dock" role="group" aria-label="' + STR('dockAria') + '">'
        +   '<button type="button" data-g="concept" title="' + STR('gConceptLong') + '" aria-label="' + STR('gConcept') + '" onclick="switchSearchGame(this)">'
        +     '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
        +       '<path d="M16.5 4.5l1 2.5 2.5 1-2.5 1-1 2.5-1-2.5-2.5-1 2.5-1z"/>'
        +       '<line x1="4" y1="15" x2="9.5" y2="10.5"/><line x1="7" y1="19.5" x2="12" y2="15.5"/>'
        +     '</svg></button>'
        +   '<button type="button" data-g="g2048" title="' + STR('g2048Long') + '" aria-label="' + STR('g2048') + '" onclick="switchSearchGame(this)">'
        +     '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">'
        +       '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/>'
        +       '<rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>'
        +     '</svg></button>'
        +   '<button type="button" data-g="breakout" title="' + STR('gBreakout') + '" aria-label="' + STR('gBreakout') + '" onclick="switchSearchGame(this)">'
        +     '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">'
        +       '<line x1="4" y1="5" x2="9.5" y2="5"/><line x1="13" y1="5" x2="20" y2="5"/>'
        +       '<line x1="4" y1="9" x2="7.5" y2="9"/><line x1="11" y1="9" x2="16.5" y2="9"/>'
        +       '<circle cx="12" cy="14.5" r="1.4" fill="currentColor" stroke="none"/>'
        +       '<line x1="8" y1="20" x2="16" y2="20" stroke-width="2.4"/>'
        +     '</svg></button>'
        +   '<button type="button" data-g="pong" title="' + STR('gPong') + '" aria-label="' + STR('gPong') + '" onclick="switchSearchGame(this)">'
        +     '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">'
        +       '<line x1="4.5" y1="8" x2="4.5" y2="16"/><line x1="19.5" y1="8" x2="19.5" y2="16"/>'
        +       '<circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/>'
        +     '</svg></button>'
        +   '<button type="button" data-g="plane" title="' + STR('gPlaneLong') + '" aria-label="' + STR('gPlane') + '" onclick="switchSearchGame(this)">'
        +     '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
        +       '<path d="M22 2 11 13"/><path d="m22 2-7 20-4-9-9-4 20-7z"/>'
        +     '</svg></button>'
        + '</div>')
      + '</div>';
    setArticle(html);
    renderSearchRecent();
    ensureTextIndex();   // start fetching doc bodies in the background
    startSearchGame();   // ambient mini game behind the field
    startInkDrift();     // 웅덩이(대·중·소)가 랜덤 경로로 흐르고 진하기가 변한다
    startSearchInk();    // 수묵 커서 자취(호버 시 배경이 깨어남)
    enableSearchPaddle();   // drag the field left/right like a paddle
    // new+ 버튼: 새 글이 있을 때만 배경색(app.js의 anyNewDocs).
    var sn = document.querySelector('.search-new');
    if(sn && typeof anyNewDocs === 'function'){ sn.classList.toggle('has-new', anyNewDocs()); }
    var box = document.getElementById('search-input');
    if(box){
        box.focus();
        // A concept chip was clicked somewhere — run that search now.
        if(PENDING_QUERY){
            box.value = PENDING_QUERY;
            renderSearchResults(PENDING_QUERY);
            PENDING_QUERY = '';
        }
        // Results panel = the single "searching" state (board recedes).
        // Click outside the search area → dismiss the panel but KEEP the
        // typed query; focus the field again → restore it. (oninput keeps
        // rendering as you type.)
        var scr = document.querySelector('.search-screen');
        if(scr){
            scr.addEventListener('pointerdown', function(e){
                var r = document.getElementById('search-results');
                if(r && r.classList.contains('open') && !e.target.closest('.search-core')){
                    setSearchShown(false);   // dismiss; value + built results kept
                }
            });
        }
        box.addEventListener('focus', function(){
            var r = document.getElementById('search-results');
            if(box.value.trim() && r && !r.classList.contains('open')){
                renderSearchResults(box.value);   // restore on re-focus
            }
        });
    }
}

// ---- 수묵 커서 자취 (ink bleed trail) ----
// 마우스가 배경 위를 지날 때 먹이 배어 나와 한지에 스미듯 번지고 사라지는 자취.
// 미리 만든 스탬프(span) 풀을 순환 재사용하고, 각 스탬프는 Web Animations API로
// "번져 나왔다 스며 사라짐"을 한 번 재생 — RAF 루프가 없고 transform/opacity만
// 애니(컴포지터 처리)라 저렴하다. 번짐 질감은 스탬프의 정적 mask-image(--ink-mask)에서
// 오며 런타임 필터가 없다. 위치는 커서를 컨테이너 기준 %로 매핑해 left/top으로 놓는다.
// reduced-motion이거나 hover 불가(터치)면 자취를 걸지 않는다 — 평소 수묵 blob은 유지.
function startSearchInk(){
    var screen = document.querySelector('.search-screen');
    if(!screen){ return; }
    var layer = screen.querySelector('.search-ink');
    if(!layer){ return; }
    var mm = window.matchMedia;
    if(mm && mm('(prefers-reduced-motion: reduce)').matches){ return; }
    // 자취는 정밀 포인터(데스크톱) 전용 — 터치엔 hover가 없다.
    if(mm && !mm('(hover: hover) and (pointer: fine)').matches){ return; }

    var trail = layer.querySelector('.ink-trail');
    if(!trail){ return; }
    var N = 22, pool = [], idx = 0;
    for(var i = 0; i < N; i++){
        var c = document.createElement('span');
        c.className = 'ink-stamp' + (i % 2 ? ' alt' : '');   // 마스크 시드 2종 교차
        trail.appendChild(c);
        pool.push(c);
    }
    if(!pool[0].animate){ return; }   // WAAPI 미지원 브라우저: 정적 수묵만 유지

    var lastX = null, lastY = null;
    screen.addEventListener('pointermove', function(e){
        var rect = layer.getBoundingClientRect();
        if(!rect.width || !rect.height){ return; }
        var px = (e.clientX - rect.left) / rect.width * 100;
        var py = (e.clientY - rect.top) / rect.height * 100;
        // 거리 임계값(≈2.2%) — 촘촘한 이벤트를 솎아 자취가 균질한 붓결이 되게.
        if(lastX !== null){
            var dx = px - lastX, dy = py - lastY;
            if(dx * dx + dy * dy < 5){ return; }
        }
        lastX = px; lastY = py;
        var c = pool[idx = (idx + 1) % N];
        var seed = idx;
        var peak = 1.1 + (seed % 5) * 0.15;          // 최종 크기 변주(붓 자취의 불균질함)
        var dur = 1350 + (seed % 4) * 220;
        var op = 0.58 + (seed % 3) * 0.08;
        c.style.left = px.toFixed(2) + '%';
        c.style.top = py.toFixed(2) + '%';
        // translate(-50%,-50%)로 커서에 중심 정렬, scale로 번져 나옴.
        c.animate([
            { transform: 'translate(-50%,-50%) scale(0.28)', opacity: 0 },
            { opacity: op, offset: 0.22 },
            { transform: 'translate(-50%,-50%) scale(' + peak.toFixed(2) + ')', opacity: 0 }
        ], { duration: dur, easing: 'ease-out' });
    });
}

// ---- 웅덩이 랜덤 드리프트 + 진하기 변화 + 개별 숨쉬기 ----
// 대·중·소 세 웅덩이가 각기 다른 '랜덤 경로'로 천천히 흐르고(transform: translate),
// 진하기(opacity)도 서서히 변하며, 그 위에 각자 리듬의 '숨쉬기'(독립 scale: 속성)가
// 겹친다 — 이동은 transform, 숨쉬기는 scale로 채널을 분리해 서로 곱해져 합성된다.
// 모두 transform/scale/opacity만 애니(WAAPI, 컴포지터 처리 — RAF 없음)라 마스크
// 웅덩이 위에서도 60fps. 앰비언트라 hover/터치 무관하게 돌되, prefers-reduced-motion
// 이면 정적(CSS 기본 opacity로 남는다).
function startInkDrift(){
    var layer = document.querySelector('.search-ink');
    if(!layer){ return; }
    if(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches){ return; }
    var blobs = layer.querySelectorAll('.ink-blob');
    if(!blobs.length || !blobs[0].animate){ return; }
    var day = document.body.classList.contains('day');
    function rnd(a, b){ return a + Math.random() * (b - a); }
    blobs.forEach(function(el, i){
        // 대(ib1)는 크므로 진하기를 살짝 낮게, 소(ib3)는 조금 높게.
        var opLo = day ? 0.42 : 0.30, opHi = day ? 0.72 : 0.62;
        if(i === 0){ opLo -= 0.06; opHi -= 0.10; }        // 대: 은은하게
        if(i === 2){ opLo += 0.04; opHi += 0.04; }        // 소: 또렷하게
        // 드리프트: 위치(translate)만 랜덤 경로로. 크기는 아래 숨쉬기가 전담.
        var steps = 5, frames = [];
        for(var s = 0; s <= steps; s++){
            // 마지막 프레임 = 처음과 같게 → 매끄러운 무한 순환.
            if(s === steps){ frames.push(frames[0]); break; }
            frames.push({
                transform: 'translate(' + rnd(-7, 7).toFixed(1) + 'vmax,' + rnd(-7, 7).toFixed(1) + 'vmax)',
                opacity: rnd(opLo, opHi).toFixed(3)
            });
        }
        el.animate(frames, {
            duration: rnd(50000, 90000),   // 50~90초 — 천천히
            iterations: Infinity,
            easing: 'ease-in-out'
        });
        // 숨쉬기: 독립 scale 속성으로 각자 리듬(6~10초)·위상(음수 delay)으로 부풀었다
        // 줄어든다. transform과 다른 채널이라 드리프트와 충돌 없이 겹쳐진다.
        el.animate([
            { scale: '1' },
            { scale: rnd(1.03, 1.06).toFixed(3) },
            { scale: '1' }
        ], {
            duration: rnd(6000, 10000),
            iterations: Infinity,
            easing: 'ease-in-out',
            delay: -rnd(0, 5000)          // 위상 어긋내기 — 제각각 숨쉬게
        });
    });
}
