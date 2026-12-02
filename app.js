// app.js — 앱 코어: 전역 인덱스·내비 트리·문서 렌더 체인·About FX·지식지도 hydrate·
// 태그/폴더 화면·최근문서·설정(effSettings)·라우터·부트스트랩.
// index.html에서 추출 (동작 불변 이동). 부트 코드가 즉시 실행되므로
// 모든 모듈 뒤, body 끝에서 로드되어야 한다 (music은 그 다음).
// ---- Global indexes (built once the list loads) ----
var DOCS = [];         // real docs: {name, label, section, tags:[]}
var TAG_INDEX = {};    // tag -> [doc, ...]
var DOC_BY_NAME = {};  // name -> doc
var FOLDER_DOCS = {};  // section (parent-folder path) -> [doc, ...] in tree order
// Authoring-model badge. The only truth is the list node's "model"
// field — set it from the AUTHORING SESSION's model when a doc is added
// or substantially rewritten. There is deliberately NO fallback: a
// missing field used to render a default ('Claude Fable 5') that
// mislabeled docs written by other models (2026-10-14). No field → no
// badge; check_translation.py's model-gate requires it on new docs.

function buildIndexes(tree){
    // `path` is canonical (node.title, Korean) — it keys FOLDER_DOCS and
    // the 'Work Log' prefix checks. `dpath` is the localized twin, kept
    // only for display (doc.sectionL).
    (function walk(nodes, path, dpath){
        nodes.forEach(function(node){
            if(node.children && node.children.length){
                walk(node.children,
                     node.title ? path.concat(node.title) : path,
                     node.title ? dpath.concat(labelFor(node) || node.title) : dpath);
            } else if(node.name && !node.route){
                var doc = {
                    name: node.name,
                    // list 노드의 "path" = docs/<lang>/ 아래 물리 위치.
                    // 없으면 flat 레거시(파일명 = name)로 폴백.
                    path: node.path || node.name,
                    label: labelFor(node) || node.name,
                    section: path.join(' · '),
                    sectionL: dpath.join(' · '),
                    tags: tagsFor(node),
                    model: node.model || '',   // optional per-doc override
                    nonum: !!node.nonum,   // meta/nav page (지식지도 등) — 최근 문서에서 제외
                    // 번역 본문이 있는 언어 — label_<lang>은 그 언어 본문이 있을 때만 단다.
                    tl: Object.keys(node).filter(function(k){ return k.indexOf('label_') === 0; })
                                         .map(function(k){ return k.substr(6); })
                };
                DOCS.push(doc);
                DOC_BY_NAME[doc.name] = doc;
                // Group by immediate parent folder, in tree order. Kept
                // separate from DOCS so the later date-sort of DOCS
                // doesn't reorder a folder's own reading sequence.
                (FOLDER_DOCS[doc.section] = FOLDER_DOCS[doc.section] || []).push(doc);
                doc.tags.forEach(function(t){
                    (TAG_INDEX[t] = TAG_INDEX[t] || []).push(doc);
                });
            }
        });
    })(tree, [], []);
}

// ---- Navigation tree ----
// A folder with 2+ DIRECT docs gets a digest icon that shows those docs on
// one page ("read this folder in order"). The icon appears ONLY on the leaf
// folder that actually holds the doc files — Work Log 도 동일하게 말단(일
// 폴더)에만 뜬다(월/연/최상위엔 직속 문서가 없어 아이콘도 없다). The icon rides
// inside the title button as a flex child (stopPropagation keeps it from
// toggling the branch). `path` mirrors buildIndexes so the folder's section
// key matches FOLDER_DOCS.
function folderDigestSpan(sectionKey){
    var docs = FOLDER_DOCS[sectionKey];
    if(!docs || docs.length < 2){ return ''; }
    // 말단(leaf) 폴더에만 — 하위 폴더를 더 가진 폴더엔 달지 않는다. 예:
    // 최상위 'Work Log'는 직속 메타 문서(가이드·백로그)와 연/월/일 하위를
    // 함께 가지므로 leaf가 아니다 → 아이콘 제외.
    var hasSub = Object.keys(FOLDER_DOCS).some(function(k){
        return k.indexOf(sectionKey + ' · ') === 0;
    });
    if(hasSub){ return ''; }
    return '<span class="folder-digest" role="button" tabindex="0"'
         + ' title="' + STR('digestTitle') + '" aria-label="' + STR('digestTitle') + '"'
         + ' data-section="' + escapeHtml(sectionKey) + '"'
         + ' onclick="openFolderDigest(event, this)"'
         + ' onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();openFolderDigest(event,this);}">&#10697;</span>';
}
function openFolderDigest(ev, el){
    ev.stopPropagation();   // don't toggle the branch
    location.hash = '#!folder:' + encodeURIComponent(el.getAttribute('data-section'));
}
// ⤓ on the Work Log title — jumps to the newest log: collapses every
// other date, expands only the most recent day, then opens it.
function worklogJumpSpan(){
    return '<span class="nav-jump" role="button" tabindex="0"'
         + ' title="' + STR('worklogRecent') + '" aria-label="' + STR('worklogRecent') + '"'
         + ' onclick="jumpRecentWorklog(event)"'
         + ' onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();jumpRecentWorklog(event);}">&#10515;</span>';
}
function renderNodes(nodes, path){
    path = path || [];
    var html = '<ul>';
    var docSeq = 0;   // numbers the docs within this branch, per folder
    nodes.forEach(function(node){
        var label = labelFor(node) || node.title || node.name;
        if(node.children){    // a branch, collapsed by default
            // A branch consumes one sequence slot too, so a doc that
            // follows a folder keeps a coherent number (e.g. docs 01–05,
            // folder titled "06. …", next doc auto-numbers 07).
            docSeq++;
            var childPath = node.title ? path.concat(node.title) : path;
            // Tag top-level categories so Settings can show/hide them.
            var catAttr = (path.length === 0 && node.title)
                        ? ' data-cat="' + escapeHtml(node.title) + '"' : '';
            // Display-only glyph (e.g. ✎ on Work Log) — the section
            // path keeps using the bare title, so routing/worklog
            // detection are untouched. With iconOpen the glyph also
            // mirrors the branch state (CSS shows one of the pair
            // from the li's collapsed class).
            var deco = '';
            if(node.icon){
                deco = '<span class="nav-ico">'
                     +   '<span class="ico-c">' + escapeHtml(node.icon) + '</span>'
                     +   '<span class="ico-o">' + escapeHtml(node.iconOpen || node.icon) + '</span>'
                     + '</span>';
            }
            var jumpSpan = (path.length === 0 && node.title === 'Work Log')
                         ? worklogJumpSpan() : '';
            // 최상위 대분류(AI·Douzone·Work Log 등, path.length===0)는 기본 펼침.
            // 그 하위(중첩) 브랜치는 종전처럼 collapsed로 시작.
            var branchCls = (path.length === 0) ? 'nav-branch' : 'nav-branch collapsed';
            html += '<li class="' + branchCls + '"' + catAttr + '>'
                 +  '<button type="button" class="nav-title" onclick="toggleBranch(this)">'
                 +  '<span class="nav-caret">&#9662;</span>'
                 +  '<span class="nav-title-text">' + deco + escapeHtml(label) + '</span>'
                 +  '<span class="nav-newbadge" hidden></span>'
                 +  folderDigestSpan(childPath.join(' · '))
                 +  jumpSpan
                 +  '</button>';
            html += renderNodes(node.children, childPath);
            html += '</li>';
        } else {
            var target = node.route ? node.route : node.name;
            var numHtml;
            if(node.mark){
                // A marked doc (e.g. a guide) shows a symbol, not a
                // sequence number, and doesn't consume the count.
                numHtml = '<span class="doc-num doc-mark">' + escapeHtml(node.mark) + '</span>';
            } else if(node.nonum){
                // A top-level standalone doc (e.g. 지식 지도) carries no
                // number and doesn't consume the count.
                numHtml = '';
            } else {
                docSeq++;
                var num = (docSeq < 10 ? '0' : '') + docSeq;
                numHtml = '<span class="doc-num">' + num + '.</span>';
            }
            html += '<li><a href="#!' + target + '">'
                 +  (numHtml ? numHtml + ' ' : '') + escapeHtml(label) + '</a></li>';
        }
    });
    html += '</ul>';
    return html;
}

// ---- Tag chip (no icon; used for the tags listed under a doc) ----
function tagChip(tag){
    return '<a class="tag" href="#!tag:' + encodeURIComponent(tag) + '">'
         + escapeHtml(tag) + '</a>';
}

// ---- Dictionary-index entry: term, dot leader, usage count ----
function tagIndexEntry(tag, count, rank){
    var cls = 'idx-entry' + (rank ? ' top-' + rank : '');
    return '<a class="' + cls + '" href="#!tag:' + encodeURIComponent(tag) + '">'
         + '<span class="idx-term">' + escapeHtml(tag) + '</span>'
         + '<span class="idx-dots"></span>'
         + '<span class="idx-count">' + count + '</span>'
         + '</a>';
}

// The ten most-used tags, each given a distinct rank 1..10 so the
// index can grade its emphasis by rank. Sorted by usage count, with
// ties broken by name so the ordering is stable and reproducible.
function topTagRanks(){
    var arr = Object.keys(TAG_INDEX).map(function(t){
        return { tag: t, n: TAG_INDEX[t].length };
    });
    arr.sort(function(a, b){
        if(b.n !== a.n){ return b.n - a.n; }
        return a.tag.toLowerCase().localeCompare(b.tag.toLowerCase(), 'ko');
    });
    var ranks = {};
    for(var i = 0; i < arr.length && i < 10; i++){
        ranks[arr[i].tag] = i + 1;
    }
    return ranks;
}

// ---- Article helpers ----
// 표 반응형 자동 보정: .tbl-wrap(overflow-x:auto) 없이 들어온 맨 <table>을
// 렌더 시 감싼다. 모바일은 body가 overflow-x:clip이라 래퍼 없는 표가
// 스크롤 불가로 잘리므로, 작성 누락이 있어도 여기서 구조적으로 막는다.
function wrapBareTables(container){
    if(!container){ return; }
    container.querySelectorAll('table').forEach(function(tb){
        if(tb.parentElement && tb.parentElement.classList.contains('tbl-wrap')){ return; }
        var wrap = document.createElement('div');
        wrap.className = 'tbl-wrap';
        tb.parentNode.insertBefore(wrap, tb);
        wrap.appendChild(tb);
    });
}
function setArticle(html){
    var art = document.querySelector('article');
    art.innerHTML = html;
    wrapBareTables(art);
    // Clear per-doc extras left over from the previous doc — the
    // authoring-model badge and the AI related-docs block both live on
    // the #article wrapper (outside <article>), so replacing the body
    // alone would leave them showing the PREVIOUS doc's content.
    // 좋아요 독도 같다 — 태그 줄이 없는 화면(About)에선 <article> 밖에 붙어서,
    // 문서가 아닌 화면(태그·설정 등)으로 옮겨도 남아 About에 좋아요를 보냈다.
    document.querySelectorAll('#article .doc-model, #article .related, #article .relations, #article > .like-dock')
        .forEach(function(el){ el.remove(); });
    // Only the content pane resets; the sidebar and masthead stay put.
    var scroller = document.getElementById('content-scroll');
    if(scroller){ scroller.scrollTop = 0; }
    window.scrollTo(0, 0);   // mobile still scrolls the page itself
    // Re-trigger the gentle fade-up animation on each navigation.
    art.classList.remove('fade-in');
    void art.offsetWidth;   // force reflow so the animation restarts
    art.classList.add('fade-in');
    initCarousels(art);
    initScenarioTimeline(art);
    initAboutFx(art);
}

// 인터랙티브 연표(.tl-scenario)도 innerHTML로 오므로 wiring은 여기.
// 각 노드가 data-title·data-desc를 지녀 별도 데이터 소스가 필요 없다.
function initScenarioTimeline(root){
    root.querySelectorAll('.tl-scenario').forEach(function(tl){
        var nodes = Array.prototype.slice.call(tl.querySelectorAll('.tl-node'));
        var panel = tl.querySelector('.tl-panel');
        if(!nodes.length || !panel){ return; }
        function show(i){
            i = (i + nodes.length) % nodes.length;
            nodes.forEach(function(n, k){ n.setAttribute('aria-selected', k === i ? 'true' : 'false'); });
            var n = nodes[i];
            panel.innerHTML = '<h4><span class="tl-yr">' + escapeHtml(n.getAttribute('data-year') || '')
                + '</span> — ' + escapeHtml(n.getAttribute('data-title') || '') + '</h4>'
                + '<p>' + escapeHtml(n.getAttribute('data-desc') || '') + '</p>';
        }
        nodes.forEach(function(n, k){ n.addEventListener('click', function(){ show(k); }); });
        tl.addEventListener('keydown', function(ev){
            var cur = nodes.findIndex(function(n){ return n.getAttribute('aria-selected') === 'true'; });
            if(cur < 0){ cur = 0; }
            if(ev.key === 'ArrowRight'){ show(cur + 1); nodes[(cur + 1) % nodes.length].focus(); ev.preventDefault(); }
            if(ev.key === 'ArrowLeft'){ show(cur - 1); nodes[(cur - 1 + nodes.length) % nodes.length].focus(); ev.preventDefault(); }
        });
        show(0);
    });
}

// Carousels arrive via innerHTML, so their wiring lives here.
function initCarousels(root){
    root.querySelectorAll('.carousel').forEach(function(car){
        var scns = Array.prototype.slice.call(car.querySelectorAll('.scn'));
        var dots = Array.prototype.slice.call(car.querySelectorAll('.carousel-dots button'));
        var stage = car.querySelector('.carousel-stage');
        var label = car.querySelector('.carousel-nav .cn-label');
        var prev = car.querySelector('.carousel-nav .prev');
        var next = car.querySelector('.carousel-nav .next');
        if(!scns.length){ return; }
        var idx = 0;
        function show(i){
            idx = (i + scns.length) % scns.length;
            scns.forEach(function(s, k){ s.classList.toggle('active', k === idx); });
            dots.forEach(function(d, k){ d.classList.toggle('active', k === idx); });
            if(label){ label.textContent = (idx + 1) + ' / ' + scns.length; }
            if(stage){ stage.scrollTop = 0; }   // each panel starts at its top
        }
        dots.forEach(function(d, k){
            d.addEventListener('click', function(){ show(k); });
        });
        if(prev){ prev.addEventListener('click', function(){ show(idx - 1); }); }
        if(next){ next.addEventListener('click', function(){ show(idx + 1); }); }
        show(0);
    });
}

// ---- About page effects: particle canvas + scroll reveal ----
// The about fragment (docs/<lang>/about, opened from the profile
// photo) arrives via innerHTML, so its wiring lives here. Handles are
// kept so each navigation tears the previous page down. Language is
// the site-wide setting — the fragment itself is single-language.
var ABOUT_FX = { raf: 0, cleanups: [] };

function destroyAboutFx(){
    if(ABOUT_FX.raf){ cancelAnimationFrame(ABOUT_FX.raf); ABOUT_FX.raf = 0; }
    ABOUT_FX.cleanups.forEach(function(fn){ fn(); });
    ABOUT_FX.cleanups = [];
}

function initAboutFx(root){
    destroyAboutFx();
    var page = root.querySelector('.about-page');
    if(!page){ return; }
    initAboutReveal(page);
    initAboutCanvas(page);
}

function initAboutReveal(page){
    var els = page.querySelectorAll('.about-reveal');
    if(!('IntersectionObserver' in window)){
        els.forEach(function(el){ el.classList.add('visible'); });
        return;
    }
    var io = new IntersectionObserver(function(entries){
        entries.forEach(function(en){
            if(en.isIntersecting){
                en.target.classList.add('visible');
                io.unobserve(en.target);
            }
        });
    }, { threshold: 0.12 });
    els.forEach(function(el){ io.observe(el); });
    ABOUT_FX.cleanups.push(function(){ io.disconnect(); });
}

function initAboutCanvas(page){
    var canvas = page.querySelector('.about-canvas');
    if(!canvas || !canvas.getContext){ return; }
    var ctx = canvas.getContext('2d');
    var reduced = window.matchMedia
               && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Colors follow the theme tokens so day/night both look right —
    // re-read on body class/style changes (theme toggle, accent pick).
    var colors;
    function readColors(){
        var cs = getComputedStyle(document.body);
        colors = {
            dot: cs.getPropertyValue('--accent').trim() || '#4db6ac',
            line: cs.getPropertyValue('--muted').trim() || '#9aa4b2'
        };
    }
    readColors();
    var themeWatch = new MutationObserver(readColors);
    themeWatch.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
    ABOUT_FX.cleanups.push(function(){ themeWatch.disconnect(); });

    var parts = [], mouse = { x: -9999, y: -9999 };

    function resize(){
        canvas.width = page.clientWidth;
        canvas.height = page.clientHeight;
        var want = Math.min(110, Math.round(canvas.width * canvas.height / 22000));
        while(parts.length < want){
            // Base drift never decays (perpetual ambient motion);
            // the mouse only adds a temporary impulse on top.
            parts.push({
                x: Math.random() * canvas.width,
                y: Math.random() * canvas.height,
                bvx: (Math.random() < 0.5 ? -1 : 1) * (0.12 + Math.random() * 0.28),
                bvy: (Math.random() < 0.5 ? -1 : 1) * (0.12 + Math.random() * 0.28),
                ivx: 0,
                ivy: 0,
                r: 1.2 + Math.random() * 1.6
            });
        }
        parts.length = want;
    }
    resize();
    window.addEventListener('resize', resize);
    ABOUT_FX.cleanups.push(function(){ window.removeEventListener('resize', resize); });

    function onMove(e){
        var box = canvas.getBoundingClientRect();
        mouse.x = e.clientX - box.left;
        mouse.y = e.clientY - box.top;
    }
    function onLeave(){ mouse.x = -9999; mouse.y = -9999; }

    var LINK = 130, MOUSE_LINK = 150;

    function draw(){
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        var i, j, p, q, dx, dy, d;
        for(i = 0; i < parts.length; i++){
            p = parts[i];
            // Gentle pull toward a nearby cursor makes it feel alive.
            dx = mouse.x - p.x; dy = mouse.y - p.y;
            d = Math.sqrt(dx * dx + dy * dy);
            if(d < MOUSE_LINK && d > 1){
                p.ivx += dx / d * 0.018;
                p.ivy += dy / d * 0.018;
            }
            // Only the mouse impulse decays — the base drift keeps the
            // whole field in continuous motion across the full page.
            p.ivx *= 0.94; p.ivy *= 0.94;
            p.x += p.bvx + p.ivx;
            p.y += p.bvy + p.ivy;
            if(p.x < 0 || p.x > canvas.width){ p.bvx *= -1; p.ivx *= -1; }
            if(p.y < 0 || p.y > canvas.height){ p.bvy *= -1; p.ivy *= -1; }
            p.x = Math.max(0, Math.min(canvas.width, p.x));
            p.y = Math.max(0, Math.min(canvas.height, p.y));
        }
        ctx.strokeStyle = colors.line;
        for(i = 0; i < parts.length; i++){
            p = parts[i];
            for(j = i + 1; j < parts.length; j++){
                q = parts[j];
                dx = p.x - q.x; dy = p.y - q.y;
                if(dx > LINK || dx < -LINK || dy > LINK || dy < -LINK){ continue; }
                d = Math.sqrt(dx * dx + dy * dy);
                if(d > LINK){ continue; }
                ctx.globalAlpha = (1 - d / LINK) * 0.28;
                ctx.beginPath();
                ctx.moveTo(p.x, p.y);
                ctx.lineTo(q.x, q.y);
                ctx.stroke();
            }
            dx = p.x - mouse.x; dy = p.y - mouse.y;
            d = Math.sqrt(dx * dx + dy * dy);
            if(d < MOUSE_LINK){
                ctx.globalAlpha = (1 - d / MOUSE_LINK) * 0.4;
                ctx.beginPath();
                ctx.moveTo(p.x, p.y);
                ctx.lineTo(mouse.x, mouse.y);
                ctx.stroke();
            }
        }
        ctx.fillStyle = colors.dot;
        for(i = 0; i < parts.length; i++){
            p = parts[i];
            ctx.globalAlpha = 0.55;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
    }

    if(reduced){
        draw();   // a single still frame; no motion, no listeners
        return;
    }
    page.addEventListener('mousemove', onMove);
    page.addEventListener('mouseleave', onLeave);
    ABOUT_FX.cleanups.push(function(){
        page.removeEventListener('mousemove', onMove);
        page.removeEventListener('mouseleave', onLeave);
    });
    (function loop(){
        draw();
        ABOUT_FX.raf = requestAnimationFrame(loop);
    })();
}

function renderDocTags(tags){
    var html = '<div class="doc-tags"><span class="doc-tags-label">Tags</span>';
    tags.forEach(function(t){ html += tagChip(t); });
    html += '</div>';
    return html;
}


// Which docs show their *updated* date instead of the created date:
// living meta pages whose value is freshness, not authorship moment.
var UPDATED_DATE_DOCS = { 'ai-map': 1, 'dz-map': 1, 'wl-backlog': 1, 'wl-guide': 1 };

// 제목(첫 h2) 바로 밑에 이 문서의 폴더 경로(브레드크럼)를 단다 — 새 글·최근·
// 연관 문서로 진입했을 때 "어느 폴더에 속한 문서인지" 위치를 보여준다. 맨 끝
// (가장 깊은) 폴더만 그 폴더 모아보기(#!folder:)로 링크하고, 상위 세그먼트는
// 텍스트로만 둔다(중간 폴더는 직속 문서가 없어 다이제스트가 빌 수 있음).
// doc.sectionL=현지화(표시)·doc.section=canonical(라우팅) — walk에서 병렬
// 생성이라 세그먼트 수가 같다. 미등록(About)·최상위(경로 없음) 문서는 스킵.
function injectBreadcrumb(name){
    var doc = DOC_BY_NAME[name];
    if(!doc || !doc.sectionL){ return; }
    // Work Log 문서는 제목 아래 폴더 경로(브레드크럼)를 달지 않는다 — 데브
    // 저널이라 폴더 위치 표기가 불필요. 제목 아래엔 생성일자만 남긴다.
    if(doc.section && doc.section.indexOf('Work Log') === 0){ return; }
    var art = document.getElementById('article');
    var h2 = art && art.querySelector('h2');
    if(!art || !h2 || art.querySelector('.doc-crumb')){ return; }
    var disp = doc.sectionL.split(' · ');
    var last = disp.length - 1;
    var html = '';
    disp.forEach(function(seg, i){
        if(i){ html += '<span class="doc-crumb-sep"> · </span>'; }
        if(i === last){
            html += '<a href="#!folder:' + encodeURIComponent(doc.section) + '"'
                 +  ' title="' + STR('digestTitle') + '">' + escapeHtml(seg) + '</a>';
        } else {
            html += '<span>' + escapeHtml(seg) + '</span>';
        }
    });
    var nav = document.createElement('nav');
    nav.className = 'doc-crumb';
    nav.innerHTML = html;
    h2.insertAdjacentElement('afterend', nav);
}

// 제목(첫 h2) 바로 밑에 생성/수정일자를 작은 우측 정렬 텍스트로 단다.
// 날짜 데이터는 git 이력에서 빌드 타임에 생성 (tools/build_dates.py).
function injectDocDate(name){
    App.data.loadDates().then(function(dd){
        if(CURRENT_DOC !== name){ return; }   // 라우트가 이미 바뀐 늦은 응답
        var rec = (dd.docs || {})[name];
        if(!rec){ return; }
        var useUpdated = UPDATED_DATE_DOCS[name] === 1;
        var text = formatDocDate(useUpdated ? rec.u : rec.c);
        if(!text){ return; }
        var art = document.getElementById('article');
        var h2 = art && art.querySelector('h2');
        if(!art || art.querySelector('.doc-date')){ return; }
        var p = document.createElement('p');
        p.className = 'doc-date';
        p.textContent = STR(useUpdated ? 'dateUpdated' : 'dateCreated') + ' ' + text;
        // 메타 라인(.doc-meta)이 있으면 그 오른쪽(모델 브랜드 옆)에, 없으면
        // crumb/제목 뒤에 폴백(About 등 미등록 문서).
        var meta = art.querySelector('.doc-meta');
        var right = art.querySelector('.doc-meta-r');
        var crumb = art.querySelector('.doc-crumb');
        if(right){ right.appendChild(p); }   // 조회수 뒤에 날짜 (오른쪽 정렬 그룹)
        else if(meta){ meta.appendChild(p); }
        else if(crumb){ crumb.insertAdjacentElement('afterend', p); }
        else if(h2){ h2.insertAdjacentElement('afterend', p); }
        else { art.insertAdjacentElement('afterbegin', p); }
    });
}

function fetchPage(filename){
    var seq = ROUTE_SEQ;
    fetchDoc(filename).then(function(text){
            // 그사이 다른 화면으로 옮겼으면 늦게 온 본문은 버린다 — 안 그러면
            // 지금 화면(다른 문서·태그·설정)을 이전 문서가 덮어쓴다.
            if(seq !== ROUTE_SEQ){ return; }
            var doc = DOC_BY_NAME[filename];
            if(!text && !doc){ showNotFound(); return; }
            if(doc && doc.tags.length){
                text += renderDocTags(doc.tags);
            }
            setArticle(text);
            var art = document.getElementById('article');
            CURRENT_DOC = filename;
            // 제목 아래 폴더 경로(브레드크럼) 먼저 — 메타 라인이 그 뒤에 붙는다.
            injectBreadcrumb(filename);
            // 저작 모델 배지 — 예전엔 우상단 절대배치였으나, 모바일 제목 폭을
            // 확보하려 생성일자와 같은 라인(.doc-meta)의 왼쪽으로 옮겼다. 등재된
            // 지식 문서만 표시(About 등 미등재 특수 페이지는 모델 표기 없음).
            // Work Log는 사람/AI가 함께 큐레이트하는 데브 저널이라 저작-모델 배지를
            // 달지 않는다. model 필드가 없는 문서도 배지 없음(기본값으로 추정 표기하지 않는다).
            // 본문이 실제로 들어온 지금이 제목을 가장 정확히 아는 순간이다 —
            // 라벨은 내비게이션용 축약이라 문서의 진짜 제목(h2)과 다를 수 있다.
            var h2 = art && art.querySelector('h2');
            if(h2 && h2.textContent.trim()){
                setPageMeta(h2.textContent.trim(),
                            (KNOWLEDGE && KNOWLEDGE[filename] || {}).summary);
            }
            var isWorklog = doc && doc.section && doc.section.indexOf('Work Log') === 0;
            var label = (doc && !isWorklog && doc.model) ? doc.model : '';
            if(art && label){
                var meta = document.createElement('div');
                meta.className = 'doc-meta';
                var span = document.createElement('span');
                span.className = 'doc-model';
                span.textContent = label;
                meta.appendChild(span);
                // 오른쪽 정렬 그룹 — 조회수와 생성일자가 여기에 차례로 들어온다.
                var right = document.createElement('span');
                right.className = 'doc-meta-r';
                meta.appendChild(right);
                var anchor = art.querySelector('.doc-crumb') || art.querySelector('h2');
                if(anchor){ anchor.insertAdjacentElement('afterend', meta); }
                else { art.insertAdjacentElement('afterbegin', meta); }
            }
            // AI 연관 문서 추천 (knowledge-index.json). May arrive after
            // this render, so injectRelated re-runs when the index loads.
            injectDocViews(filename);
            injectLikes(filename);
            loadCounters(filename);   // 좋아요가 없어도(워크로그) 조회수는 센다
            injectDocDate(filename);
            injectRelations();
            injectRelated();
            injectCitedBy();   // 반드시 injectRelated 뒤 (related 가드 충돌 방지)
            hydrateAiMap();
    })
}

// 없는 경로(지워진 문서·오타 링크) — 빈 화면 대신 안내를 그린다.
function showNotFound(){
    setArticle('<h2>' + escapeHtml(STR('notFoundHead')) + '</h2>'
             + '<p class="empty">' + escapeHtml(STR('notFoundBody')) + '</p>');
    setPageMeta(STR('notFoundHead'));
}

// 라우팅 세대 — route()가 부를 때마다 올라간다. 비동기로 그리는 화면은 시작할
// 때 값을 쥐고 있다가, 도착했을 때 값이 바뀌었으면(사용자가 이미 다른 화면으로
// 갔으면) 그리지 않는다.
var ROUTE_SEQ = 0;
// 깨진 퍼센트 인코딩(#!tag:% 등)에서 decodeURIComponent가 던지는 URIError로
// 라우팅이 중간에 멈추지 않게 — 실패하면 원문 그대로 쓴다.
function safeDecode(s){
    try{ return decodeURIComponent(s); }catch(e){ return s; }
}

// ---- AI knowledge index (structural embedding) ----
var KNOWLEDGE = null;        // name -> {summary, concepts, related:[...]}
var KNOWLEDGE_STATS = null;  // aggregated stats from the same index
var CURRENT_DOC = null;      // the doc currently in the content pane, or null
// Jump to unified search pre-filled with a concept — the "click a
// concept anywhere, search by meaning" pivot. showSearch consumes it.
var PENDING_QUERY = '';
function searchConcept(el){
    PENDING_QUERY = el.getAttribute('data-c') || '';
    if(location.hash === '#!search'){
        var box = document.getElementById('search-input');
        if(box){ box.value = PENDING_QUERY; box.focus(); renderSearchResults(PENDING_QUERY); }
        PENDING_QUERY = '';
        return;
    }
    location.hash = '#!search';
}
function conceptBtn(c){
    // data-c=canonical 개념 키(클릭 시 그 키로 검색) / 표시는 현지화 라벨.
    return '<button type="button" class="rel-c" data-c="' + escapeHtml(c)
         + '" onclick="searchConcept(this)">' + escapeHtml(conceptLabel(c)) + '</button>';
}
function renderRelatedHTML(rel){
    var items = rel.map(function(r){
        var why = (r.shared && r.shared.length)
                ? r.shared.map(conceptBtn).join('')
                : '<span class="rel-why-plain">' + STR('relFolder') + '</span>';
        return '<li><a href="#!' + encodeURIComponent(r.name) + '">'
             + escapeHtml(r.title) + '</a>'
             + '<span class="rel-why">' + why + '</span></li>';
    }).join('');
    return '<nav class="related" aria-label="' + STR('related') + '">'
         + '<h3 class="related-title">' + STR('related') + '</h3>'
         + '<ul class="related-list">' + items + '</ul></nav>';
}
function injectRelated(){
    if(!KNOWLEDGE || !CURRENT_DOC){ return; }
    var art = document.getElementById('article');
    if(!art || art.querySelector('.related')){ return; }
    var info = KNOWLEDGE[CURRENT_DOC];
    if(!info || !info.related || !info.related.length){ return; }
    var wrap = document.createElement('div');
    wrap.innerHTML = renderRelatedHTML(info.related);
    var node = wrap.firstChild;
    // 본문 맨 끝(태그 다음)에 붙인다. 예전엔 우상단 모델 배지가 article의
    // 마지막 직속 자식이라 그 앞에 끼웠지만, 배지가 상단 .doc-meta로 옮겨간
    // 뒤로는 단순 append가 맞다.
    art.appendChild(node);
}

// ---- 지식 관계 (큐레이트된 의미 관계 — 자동 '연관 문서'와 별개) ----
// relations는 사람이 선언한 방향 있는 관계(선행지식·구현·사례·근거·대체).
// 정방향은 이 문서의 relations, 역방향은 전 문서를 스캔해 유도한다.
var REL_TYPE_KEY = {
    'prerequisite': 'relTypePrerequisite', 'implements': 'relTypeImplements',
    'example-of': 'relTypeExampleOf', 'evidence-for': 'relTypeEvidenceFor',
    'supersedes': 'relTypeSupersedes'
};
function relTypeLabel(t){ return STR(REL_TYPE_KEY[t] || t); }
function relRow(name, type, ev){
    var info = (KNOWLEDGE && KNOWLEDGE[name]) || {};
    var title = info.title || name;
    var why = ev ? '<span class="rel-ev">' + escapeHtml(ev) + '</span>' : '';
    return '<li><span class="rel-type rt-' + escapeHtml(type) + '">'
         + escapeHtml(relTypeLabel(type)) + '</span>'
         + '<a href="#!' + encodeURIComponent(name) + '">' + escapeHtml(title) + '</a>'
         + why + '</li>';
}
function relInverse(cur){
    var out = [];
    Object.keys(KNOWLEDGE || {}).forEach(function(n){
        ((KNOWLEDGE[n] && KNOWLEDGE[n].relations) || []).forEach(function(r){
            if(r.target === cur){ out.push({ name: n, type: r.type, ev: r.evidenceRef }); }
        });
    });
    return out;
}
function relGroup(dirKey, rows){
    if(!rows.length){ return ''; }
    return '<div class="rel-group"><span class="rel-dir">' + STR(dirKey) + '</span>'
         + '<ul class="relations-list">' + rows.join('') + '</ul></div>';
}
function renderRelationsHTML(cur){
    var info = (KNOWLEDGE && KNOWLEDGE[cur]) || {};
    var outRels = info.relations || [];
    var inRels = relInverse(cur);
    if(!outRels.length && !inRels.length){ return ''; }
    var outHtml = relGroup('relOut', outRels.map(function(r){
        return relRow(r.target, r.type, r.evidenceRef); }));
    var inHtml = relGroup('relIn', inRels.map(function(r){
        return relRow(r.name, r.type, r.ev); }));
    return '<nav class="relations" aria-label="' + STR('relations') + '">'
         + '<h3 class="relations-title">' + STR('relations') + '</h3>'
         + outHtml + inHtml + '</nav>';
}
function injectRelations(){
    if(!KNOWLEDGE || !CURRENT_DOC){ return; }
    var art = document.getElementById('article');
    if(!art || art.querySelector('.relations')){ return; }
    var html = renderRelationsHTML(CURRENT_DOC);
    if(!html){ return; }
    var wrap = document.createElement('div');
    wrap.innerHTML = html;
    art.appendChild(wrap.firstChild);
}

// ---- 인용 백링크 (citedBy — build_index가 본문 #!링크를 역인덱스한 계산 필드) ----
// "이 문서를 인용한 문서" 목록. 마크업은 .related 계열을 재사용해(스타일·
// '연관 숨기기' 설정 상속) 인용자의 계층 경로를 근거 자리에 보여준다.
// 반드시 injectRelated 뒤에 불러야 한다 — related 블록의 중복 가드가
// '.related' 존재로 판정하므로, citedby(related citedby)가 먼저 붙으면
// 진짜 연관 블록이 건너뛰어진다.
function injectCitedBy(){
    if(!KNOWLEDGE || !CURRENT_DOC){ return; }
    var art = document.getElementById('article');
    if(!art || art.querySelector('.citedby')){ return; }
    var info = KNOWLEDGE[CURRENT_DOC];
    if(!info || !info.citedBy || !info.citedBy.length){ return; }
    var items = info.citedBy.map(function(n){
        var o = KNOWLEDGE[n] || {};
        // 경로는 표시용 현지화본(sectionL)을 우선 — canonical section은 조인 키라 ko 고정.
        var path = o.sectionL || o.section;
        var why = path
                ? '<span class="rel-why"><span class="rel-why-plain">' + escapeHtml(path) + '</span></span>' : '';
        return '<li><a href="#!' + encodeURIComponent(n) + '">'
             + escapeHtml(o.title || n) + '</a>' + why + '</li>';
    }).join('');
    var wrap = document.createElement('div');
    wrap.innerHTML = '<nav class="related citedby" aria-label="' + STR('citedBy') + '">'
                   + '<h3 class="related-title">' + STR('citedBy') + '</h3>'
                   + '<ul class="related-list">' + items + '</ul></nav>';
    art.appendChild(wrap.firstChild);
}

// ---- 지식 지도 라이브 집계 ----
// The 지식 지도 page carries static fallback numbers; when the index is
// loaded we overwrite them with live aggregation so the map can never
// drift from knowledge-index.json. Runs on both orders (doc first /
// index first) — whichever completes last does the hydration.
function docLink(name, title){
    return '<a href="#!' + encodeURIComponent(name) + '">' + escapeHtml(title) + '</a>';
}
function hydrateAiMap(){
    var s = KNOWLEDGE_STATS;
    // Knowledge-map pages: each galaxy map (ai-map, dz-map, …)
    // shares the same live-rendered blocks.
    if(!s || ['ai-map', 'dz-map'].indexOf(CURRENT_DOC) === -1){ return; }
    var el = document.getElementById('km-clusters');
    // A per-galaxy map (data-section-prefix) hydrates EVERY block —
    // clusters, hubs, bridges, top concepts, totals — from its own
    // galaxy's stats, so one map never leaks another galaxy's data.
    var pref = el ? (el.getAttribute('data-section-prefix') || '') : '';
    if(pref && s.galaxies && s.galaxies[pref]){ s = s.galaxies[pref]; }
    if(el){
        var topics = {};
        try{ topics = JSON.parse(el.getAttribute('data-topics')) || {}; }catch(e){}
        var rows = pref
            ? s.clusters.filter(function(c){ return c.section.indexOf(pref) === 0; })
            : s.clusters;
        el.innerHTML = rows.map(function(c){
            return '<tr><td><strong>' + escapeHtml(c.label) + '</strong></td>'
                 + '<td>' + c.count + '</td>'
                 + '<td>' + escapeHtml(topics[c.label] || '') + '</td>'
                 + '<td>' + docLink(c.hub.name, c.hub.title) + '</td></tr>';
        }).join('');
    }
    el = document.getElementById('km-hubs');
    if(el){
        // Group hubs by reference count, one line per count.
        var byRefs = {};
        s.hubs.forEach(function(h){ (byRefs[h.refs] = byRefs[h.refs] || []).push(h); });
        el.innerHTML = Object.keys(byRefs).sort(function(a, b){ return b - a; })
            .map(function(n){
                var links = byRefs[n].map(function(h){ return docLink(h.name, h.title); }).join(' · ');
                var label = byRefs[n].length > 1 ? STRF('kmEach', { n: n }) : STRF('kmRefs', { n: n });
                return '<li>' + links + ' <span class="scn-sub">· ' + label + '</span></li>';
            }).join('');
    }
    el = document.getElementById('km-bridges');
    if(el){
        el.innerHTML = s.bridges.map(function(b){
            return '<tr><td><strong>' + escapeHtml(conceptLabel(b.c)) + '</strong></td>'
                 + '<td>' + STRF('kmBridgeN', { n: b.clusters.length }) + b.clusters.map(escapeHtml).join(' · ') + '</td>'
                 + '<td>' + STRF('kmDocsN', { n: b.n }) + '</td></tr>';
        }).join('');
    }
    el = document.getElementById('km-top');
    if(el){
        el.innerHTML = s.topConcepts.filter(function(t){ return t.n >= 5; })
            .map(function(t){ return conceptBtn(t.c) + ' <span class="km-n">' + t.n + '</span>'; })
            .join(' ');
    }
    el = document.getElementById('km-totals');
    if(el){
        el.textContent = STRF('kmTotals', { d: s.docCount, c: s.conceptCount });
    }
}


// ---- Tag index (all tags) with instant search ----
function showTagIndex(){
    var html = '<h2>' + escapeHtml(STR('tagsTitle')) + '</h2>'
             + '<input id="tag-search" type="search" placeholder="' + escapeHtml(STR('tagsSearchPh')) + '"'
             + ' oninput="filterTags(this.value)" autocomplete="off">'
             + '<div id="tag-top"></div>'
             + '<div id="tag-cloud"></div>';
    setArticle(html);
    renderTopTags();
    filterTags('');
    var box = document.getElementById('tag-search');
    if(box){ box.focus(); }
}

// Highlighted band of the most-used tags, ordered by the top-10
// ranking and showing only the tag words. Top-3 keep medal colors.
function renderTopTags(){
    var ranks = topTagRanks();
    var ranked = Object.keys(ranks);
    var el = document.getElementById('tag-top');
    if(!el){ return; }
    if(!ranked.length){ el.innerHTML = ''; return; }
    ranked.sort(function(a, b){ return ranks[a] - ranks[b]; });
    var html = '<h3 class="idx-top-title">' + STR('tagsTop') + '</h3>'
             + '<ol class="idx-top-list">';
    ranked.forEach(function(t){
        html += '<li><a class="idx-top-item top-' + ranks[t] + '"'
             +  ' href="#!tag:' + encodeURIComponent(t) + '">'
             +  escapeHtml(t)
             +  '</a></li>';
    });
    html += '</ol>';
    el.innerHTML = html;
}

// Initial-letter buckets for the index. English tags group under
// A-Z; Korean tags group under their leading consonant (초성), with
// the doubled consonants folded onto their base (ㄲ→ㄱ, ㅃ→ㅂ, ...).
var HANGUL_CHO = ['ㄱ','ㄱ','ㄴ','ㄷ','ㄷ','ㄹ','ㅁ','ㅂ','ㅂ','ㅅ',
                  'ㅅ','ㅇ','ㅈ','ㅈ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'];
var CHO_ORDER = ['ㄱ','ㄴ','ㄷ','ㄹ','ㅁ','ㅂ','ㅅ','ㅇ','ㅈ',
                 'ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'];
function tagInitial(tag){
    var ch = tag.charAt(0);
    var code = ch.charCodeAt(0);
    if(code >= 0xAC00 && code <= 0xD7A3){   // a composed Hangul syllable
        return HANGUL_CHO[Math.floor((code - 0xAC00) / 588)];
    }
    var up = ch.toUpperCase();
    return (up >= 'A' && up <= 'Z') ? up : '#';
}
// Order buckets as A-Z first, then the Korean consonants, then '#'.
function initialRank(k){
    if(k >= 'A' && k <= 'Z'){ return [0, k.charCodeAt(0)]; }
    var ci = CHO_ORDER.indexOf(k);
    return ci >= 0 ? [1, ci] : [2, 0];
}

// Group the (optionally filtered) tags by initial and lay them out
// like the index at the back of a dictionary. The top-10 usage ranks
// still drive the emphasis on each entry.
function filterTags(query){
    var q = query.trim().toLowerCase();
    var tags = Object.keys(TAG_INDEX).sort(function(a, b){
        return a.toLowerCase().localeCompare(b.toLowerCase(), 'ko');
    });
    var ranks = topTagRanks();
    // 한 번만 쓰인 태그는 전체의 3/4라 알파벳 색인을 길게만 만든다(2026-10-19 검토 E).
    // 검색 중이 아니면 접힌 절로 내려보내고, 2회 이상만 본 색인에 둔다.
    function build(list){
        var groups = {}, letters = [];
        list.forEach(function(t){
            var k = tagInitial(t);
            if(!groups[k]){ groups[k] = []; letters.push(k); }
            groups[k].push(t);
        });
        letters.sort(function(a, b){
            var ra = initialRank(a), rb = initialRank(b);
            return ra[0] - rb[0] || ra[1] - rb[1];
        });
        var out = '';
        letters.forEach(function(k){
            out += '<section class="idx-group">'
                +  '<h3 class="idx-letter">' + escapeHtml(k) + '</h3>'
                +  '<div class="idx-list">';
            groups[k].forEach(function(t){
                out += tagIndexEntry(t, TAG_INDEX[t].length, ranks[t]);
            });
            out += '</div></section>';
        });
        return out;
    }
    var shown = tags.filter(function(t){ return !q || t.toLowerCase().indexOf(q) !== -1; });
    var main = q ? shown : shown.filter(function(t){ return TAG_INDEX[t].length >= 2; });
    var rare = q ? [] : shown.filter(function(t){ return TAG_INDEX[t].length < 2; });
    var html = build(main);
    if(rare.length){
        html += '<details class="idx-rare"><summary>' + escapeHtml(STRF('tagsRare', { n: rare.length })) + '</summary>'
              + build(rare) + '</details>';
    }
    if(!html){ html = '<p class="empty">' + escapeHtml(STR('tagsNone')) + '</p>'; }
    var cloud = document.getElementById('tag-cloud');
    if(cloud){ cloud.innerHTML = html; }
    // The "most used" band belongs to the full index, not a search.
    var top = document.getElementById('tag-top');
    if(top){ top.style.display = q ? 'none' : ''; }
}

// ---- Docs for a single tag ----
function showTag(tag){
    var docs = TAG_INDEX[tag] || [];
    // 결과가 하나뿐이면 목록을 건너뛰고 바로 그 문서로. location.replace로
    // 현재 #!tag: 항목을 교체 → 문서에서 뒤로가기 시 태그로 되돌아왔다가
    // 다시 문서로 튕기는 루프 방지.
    if(docs.length === 1){ location.replace('#!' + docs[0].name); return; }
    var html = '<h2>' + escapeHtml(tag) + '</h2>'
             + '<p class="tag-back"><a href="#!tags">' + escapeHtml(STR('tagsAll')) + '</a></p>'
             + '<ul class="more-list">';
    docs.forEach(function(d){
        html += '<li><a href="#!' + d.name + '">'
             +  '<span class="more-name">' + escapeHtml(d.label) + '</span>'
             +  '<span class="more-meta">' + escapeHtml(d.sectionL) + '</span></a></li>';
    });
    html += '</ul>';
    if(!docs.length){ html += '<p class="empty">' + escapeHtml(STR('tagsNone')) + '</p>'; }
    setArticle(html);
}

// ---- "새 글 모아보기" (#!new) — 최근 newDays일 내 생성 문서 ----
// 생성일 내림차순. showTag과 같은 .more-list 마크업을 재사용.
// #!new 게시판: 판정 창(새 글)만이 아니라 최근순 전체를 7개씩 페이지네이션
// (본문 하단 "최근 문서" 보드와 같은 형태 + 처음/끝 이동). Work Log·메타 제외.
function newPageCount(){
    return Math.max(1, Math.ceil(recentDocs().length / NEW_PAGE_SIZE));
}
function renderNewBoard(){
    var docs = recentDocs();
    var pages = newPageCount();
    newPage = Math.max(0, Math.min(newPage, pages - 1));
    var html = '<h2>' + STR('newPageHead') + '</h2>';
    if(!docs.length){
        setArticle(html + '<p class="empty">' + STR('newEmpty') + '</p>');
        return;
    }
    var start = newPage * NEW_PAGE_SIZE;
    html += '<ul class="more-list">';
    docs.slice(start, start + NEW_PAGE_SIZE).forEach(function(d){
        var cd = formatDocDate((d.date || '').slice(0, 10));
        var meta = d.sectionL + (cd ? ' · ' + cd : '');
        html += '<li><a href="#!' + d.name + '">'
             +  '<span class="more-name">' + escapeHtml(d.label) + '</span>'
             +  '<span class="more-meta">' + escapeHtml(meta) + '</span></a></li>';
    });
    html += '</ul>' + boardPager(newPage, pages, 'new');
    setArticle(html);
}
// route/진입은 첫 페이지부터. 페이저는 renderNewBoard만 다시 그린다(리셋 없음).
function showNew(){ newPage = 0; renderNewBoard(); }
function newGoto(page){
    newPage = Math.max(0, Math.min(page, newPageCount() - 1));
    renderNewBoard();
    var sc = document.getElementById('content-scroll');
    if(sc){ sc.scrollTop = 0; }
}
function newBlock(dir){
    var maxBlock = Math.floor((newPageCount() - 1) / MORE_BLOCK);
    var block = Math.max(0, Math.min(Math.floor(newPage / MORE_BLOCK) + dir, maxBlock));
    newPage = block * MORE_BLOCK;
    renderNewBoard();
    var sc = document.getElementById('content-scroll');
    if(sc){ sc.scrollTop = 0; }
}

// ---- Folder digest: every direct doc of a folder on one page ----
// Fetches the folder's docs in reading order and concatenates their
// bodies, with a jump-to table of contents. No tags / model badge.
function showFolder(section){
    var docs = FOLDER_DOCS[section] || [];
    // 라우팅 키는 canonical section, 화면 표기는 그 폴더 문서의 sectionL
    // (내비 트리에서 title_<lang>으로 만든 현지화 경로).
    var disp = (docs[0] && docs[0].sectionL) || section;
    var parts = disp.split(' · ');
    var title = parts[parts.length - 1] || disp;
    setPageMeta(title);   // 탭 제목도 현지화된 폴더 이름으로
    if(!docs.length){
        setArticle('<h2>' + escapeHtml(title) + '</h2>'
                 + '<p class="empty">' + STR('folderEmpty') + '</p>');
        return;
    }
    var toc = '<div class="folder-head">'
            + '<h2>' + escapeHtml(title) + '</h2>'
            + '<p class="folder-sub">' + escapeHtml(disp)
            + ' · ' + STRF('folderCount', { n: docs.length }) + '</p>'
            + '<ol class="folder-toc">';
    docs.forEach(function(d, i){
        // Buttons (not #anchors) so jumping doesn't trigger the router.
        toc += '<li><button type="button" class="folder-toc-link"'
             + ' onclick="scrollFolderDoc(' + i + ')">'
             + escapeHtml(d.label) + '</button></li>';
    });
    toc += '</ol></div>';
    setArticle(toc + '<div class="folder-body"><p class="empty">' + STR('loading') + '</p></div>');
    var seq = ROUTE_SEQ;
    Promise.all(docs.map(function(d){
        return fetchDoc(d.name);
    })).then(function(texts){
        if(seq !== ROUTE_SEQ){ return; }   // 다른 폴더로 옮겼으면 버린다
        var body = document.querySelector('.folder-body');
        if(!body){ return; }
        // 문서를 한꺼번에 붙이지 않는다. 자리만 깔아 두고 화면에 가까워진 것부터
        // 하나씩 채운다. 도식이 많은 System을 통째로 그리면 iOS Safari가 탭을
        // 잃었다(2026-12-02, AI 스킬 플랫폼 4편 · 페이지 10만 px).
        FOLDER_TEXTS = texts;
        if(FOLDER_IO){ FOLDER_IO.disconnect(); FOLDER_IO = null; }
        var html = '';
        docs.forEach(function(d, i){
            // Each doc already opens with its own heading, so no extra
            // numbered title here (it would duplicate). The section id
            // still anchors the table-of-contents jump.
            html += '<section class="folder-doc folder-doc-pending" id="folder-doc-' + i + '" data-i="' + i + '">'
                 +  '<h2>' + escapeHtml(d.label) + '</h2>'
                 +  '<p class="empty">' + STR('loading') + '</p>'
                 +  '</section>';
        });
        body.innerHTML = html;
        fillFolderDoc(0);
        if('IntersectionObserver' in window){
            var io = FOLDER_IO = new IntersectionObserver(function(entries){
                entries.forEach(function(en){
                    if(en.isIntersecting){
                        // 빠르게 내려 건너뛴 앞 문서도 함께 채워, 빈 자리가 남지 않게 한다.
                        var n = +en.target.getAttribute('data-i');
                        for(var k = 0; k <= n; k++){ fillFolderDoc(k); }
                    }
                });
            }, { rootMargin: '1200px 0px' });
            body.querySelectorAll('.folder-doc-pending').forEach(function(el){ io.observe(el); });
        }else{
            docs.forEach(function(d, i){ fillFolderDoc(i); });
        }
    });
}

// 폴더 모아보기의 i번째 문서 자리를 실제 본문으로 채운다(한 번만).
var FOLDER_TEXTS = [];
var FOLDER_IO = null;
function fillFolderDoc(i){
    var el = document.getElementById('folder-doc-' + i);
    if(!el || !el.classList.contains('folder-doc-pending') || FOLDER_TEXTS[i] == null){ return; }
    el.classList.remove('folder-doc-pending');
    if(FOLDER_IO){ FOLDER_IO.unobserve(el); }
    el.innerHTML = FOLDER_TEXTS[i];
    wrapBareTables(el); initCarousels(el); initScenarioTimeline(el);
}

// Smooth-scroll a folder-digest section into view (works whether the
// scroller is #content-scroll or the window). 앞 문서들을 먼저 채워
// 뛰어간 뒤에 위쪽이 늘어나 자리가 밀리지 않게 한다.
function scrollFolderDoc(i){
    for(var k = 0; k <= i; k++){ fillFolderDoc(k); }
    var el = document.getElementById('folder-doc-' + i);
    if(el){ el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
}



// ---- "Recent docs" module: paginated board ----
// Ordered by each doc's created date from data/doc-dates.json (built at
// PR time from git history — see tools/build_dates.py). Until dates
// arrive, list order shows.
var MORE_PAGE_SIZE = 5;
var MORE_BLOCK = 6;    // page numbers shown per pager block (fits mobile width)
var morePage = 0;
var NEW_PAGE_SIZE = 7;   // #!new 게시판 페이지당 개수
var newPage = 0;

// 공용 게시판 페이저: [« 처음][‹ 이전블록][1 2 3 …][› 다음블록][» 끝].
// ns = 'more' | 'new' → ns+'Goto'(i) / ns+'Block'(dir) 핸들러를 부른다.
function boardPager(cur, pages, ns){
    if(pages <= 1){ return ''; }
    var block = Math.floor(cur / MORE_BLOCK);
    var first = block * MORE_BLOCK;
    var last = Math.min(first + MORE_BLOCK, pages);
    var h = '<div class="more-nav">'
        + '<button class="more-arrow" onclick="' + ns + 'Goto(0)"' + (cur === 0 ? ' disabled' : '')
        +   ' aria-label="' + STR('pagerFirst') + '" title="' + STR('pagerFirst') + '">&laquo;</button>'
        + '<button class="more-arrow" onclick="' + ns + 'Block(-1)"' + (block === 0 ? ' disabled' : '')
        +   ' aria-label="' + STR('pagerPrev') + '" title="' + STR('pagerPrev') + '">&lsaquo;</button>'
        + '<span class="more-pages">';
    for(var i = first; i < last; i++){
        h += '<button class="more-page' + (i === cur ? ' active' : '') + '"'
          +  ' onclick="' + ns + 'Goto(' + i + ')">' + (i + 1) + '</button>';
    }
    h += '</span>'
      + '<button class="more-arrow" onclick="' + ns + 'Block(1)"' + (last >= pages ? ' disabled' : '')
      +   ' aria-label="' + STR('pagerNext') + '" title="' + STR('pagerNext') + '">&rsaquo;</button>'
      + '<button class="more-arrow" onclick="' + ns + 'Goto(' + (pages - 1) + ')"' + (cur === pages - 1 ? ' disabled' : '')
      +   ' aria-label="' + STR('pagerLast') + '" title="' + STR('pagerLast') + '">&raquo;</button>'
      + '</div>';
    return h;
}

// 최근 문서 목록의 대상 — 메타/네비게이션 페이지(nonum: 지식지도 등)는 제외.
// 이름 하드코딩이 아니라 list의 구조 신호(nonum)로 거른다.
function recentDocs(){
    // 메타/네비 페이지(nonum)와 Work Log(데브 저널)는 최근 문서에서 제외 —
    // Work Log는 section이 'Work Log'로 시작(#!new·새 글 표시와 동일 기준).
    return DOCS.filter(function(d){
        return !d.nonum && !(d.section && d.section.indexOf('Work Log') === 0);
    });
}

function morePageCount(){
    return Math.max(1, Math.ceil(recentDocs().length / MORE_PAGE_SIZE));
}

function renderMore(){
    var pages = morePageCount();
    if(morePage >= pages){ morePage = pages - 1; }
    var start = morePage * MORE_PAGE_SIZE;
    var html = '<h3 class="more-title">' + STR('recent') + '</h3><ul class="more-list">';
    recentDocs().slice(start, start + MORE_PAGE_SIZE).forEach(function(d){
        var dd = formatDocDate((d.date || '').slice(0, 10));
        var meta = d.sectionL + (dd ? ' · ' + dd : '');
        html += '<li><a href="#!' + d.name + '">'
             +  '<span class="more-name">' + escapeHtml(d.label) + '</span>'
             +  '<span class="more-meta">' + escapeHtml(meta) + '</span></a></li>';
    });
    html += '</ul>';
    html += boardPager(morePage, pages, 'more');   // [« ‹ 1 2 3 › »]
    return html;
}

function moreGoto(page){
    var pages = morePageCount();
    morePage = Math.max(0, Math.min(page, pages - 1));
    document.querySelector('#more').innerHTML = renderMore();
}

// Jump forward/back a full seven-page block, landing on its first page.
function moreBlock(dir){
    var pages = morePageCount();
    var maxBlock = Math.floor((pages - 1) / MORE_BLOCK);
    var block = Math.floor(morePage / MORE_BLOCK) + dir;
    block = Math.max(0, Math.min(block, maxBlock));
    morePage = block * MORE_BLOCK;
    document.querySelector('#more').innerHTML = renderMore();
}

// ---- "새 글" 판정 (생성일 기준 최근 newDays일, Work Log·메타 제외) ----
// 데이터는 applyDocDates가 doc-dates.json에서 채운다. newDays는 설정값
// (하드코딩 없음 — effSettings().newDays, 기본 7). 그라데이션 신선도는
// 생성 경과일을 하루 단위로 계단화한다.
var DOC_DATES = {};   // name -> {c, u}
function newDaysSetting(){
    var n = parseInt(effSettings().newDays, 10);
    return (n > 0) ? n : 7;
}
// 오늘(KST, Asia/Seoul 달력일) — 데이터의 생성일이 KST로 저장되므로 판정도
// KST 기준으로 맞춘다(방문자 tz와 무관하게 한국시간으로 며칠 됐나를 센다).
function kstTodayYMD(){
    try{
        return new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit'
        }).format(new Date());   // "YYYY-MM-DD"
    }catch(e){
        var d = new Date(Date.now() + 9 * 3600 * 1000);   // 폴백: UTC+9
        return d.getUTCFullYear() + '-'
             + String(d.getUTCMonth() + 1).padStart(2, '0') + '-'
             + String(d.getUTCDate()).padStart(2, '0');
    }
}
function docAgeDays(name){
    var rec = DOC_DATES[name];
    var m = rec && /^(\d{4})-(\d{2})-(\d{2})/.exec(rec.c || '');
    if(!m){ return null; }
    var created = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    var t = kstTodayYMD().split('-');
    var today = Date.UTC(+t[0], +t[1] - 1, +t[2]);
    return Math.round((today - created) / 86400000);
}
// 새 글이면 신선도 0..1(오늘=1, newDays-1일=거의 0), 아니면 null.
// Work Log·nonum(메타) 문서는 항상 null(제외).
function docFreshness(name){
    var d = DOC_BY_NAME[name];
    if(!d || d.nonum){ return null; }
    if(d.section && d.section.indexOf('Work Log') === 0){ return null; }
    var age = docAgeDays(name);
    if(age === null || age < 0){ return null; }
    var N = newDaysSetting();
    if(age >= N){ return null; }
    return (N - age) / N;
}
function isNewDoc(name){ return docFreshness(name) !== null; }
function anyNewDocs(){
    return DOCS.some(function(d){ return isNewDoc(d.name); });
}
// 날짜 로드 후 nav DOM에 새 글 표시를 단다(펼침 상태 보존, 재렌더 없음):
// ① 폴더 제목 배지 = 하위 새 글 수, ② 문서 숫자 그라데이션, ③ 검색 new+ 배경.
function applyNavNewMarkers(){
    var nav = document.getElementById('navigation');
    if(!nav){ return; }
    // ② 제목 앞 숫자: 새 글 링크의 doc-num 자체를 그라데이션.
    nav.querySelectorAll('a[href^="#!"]').forEach(function(a){
        var name = a.getAttribute('href').slice(2);
        var num = a.querySelector('.doc-num');
        if(!num || num.classList.contains('doc-mark')){ return; }
        var f = docFreshness(name);
        if(f !== null){
            num.classList.add('is-new');
            num.style.setProperty('--nf', f.toFixed(3));
        } else {
            num.classList.remove('is-new');
            num.style.removeProperty('--nf');
        }
    });
    // ① 폴더 배지: 그 브랜치 하위(중첩 포함) 새 글 수.
    nav.querySelectorAll('li.nav-branch').forEach(function(li){
        var btn = li.querySelector('button.nav-title');   // 첫 매치 = 이 브랜치 자신
        var badge = btn && btn.querySelector('.nav-newbadge');
        if(!badge){ return; }
        var n = 0;
        li.querySelectorAll('a[href^="#!"]').forEach(function(a){
            if(isNewDoc(a.getAttribute('href').slice(2))){ n++; }
        });
        if(n > 0){
            badge.textContent = '+' + n;   // "+N" — 총 문서 수가 아니라 "새 글 수"임을 구분
            badge.hidden = false;
            badge.setAttribute('title', STRF('newCount', { n: n }));
            badge.setAttribute('aria-label', STRF('newCount', { n: n }));
        } else {
            badge.hidden = true;
            badge.textContent = '';
            badge.removeAttribute('title');
            badge.removeAttribute('aria-label');
        }
    });
    // ③ 검색창 new+ 버튼: 새 글이 있을 때만 배경색.
    var sn = document.querySelector('.search-new');
    if(sn){ sn.classList.toggle('has-new', anyNewDocs()); }
}

function applyDocDates(dd){
    var dates = (dd && dd.docs) || {};
    if(!Object.keys(dates).length){ return; }
    DOC_DATES = dates;   // 새 글 판정이 재사용
    DOCS.forEach(function(d){
        var rec = dates[d.name];
        d.date = rec ? rec.c : '';
    });
    DOCS.sort(function(a, b){
        return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
    });
    morePage = 0;   // reordering restarts the board at page one
    document.querySelector('#more').innerHTML = renderMore();
    // 검색 홈의 '최근 등재' 알약도 날짜순으로 다시(날짜가 오기 전엔 list 순서였다).
    if(typeof renderSearchRecent === 'function'){ renderSearchRecent(); }
    applyNavNewMarkers();   // nav 새 글 표시 갱신
    // #!new 화면에 이미 있었다면(날짜 로드 전 렌더된 경우) 다시 그린다.
    if(location.hash === '#!new'){ showNew(); }
}

function refreshRecentDocs(){
    App.data.loadDates().then(applyDocDates);
}

// ---- Settings (client-side, password-gated) ----
var SETTINGS_KEY = 'wikiSettings';
var SETTINGS_UNLOCKED = false;
var SETTINGS_CATS = null;   // category transfer-list working state
var SETTINGS_TAB = 'basic'; // active settings tab (basic | design)
// Theme accent defaults (must match the tokens in style.css).
var ACCENT_DAY_DEFAULT = '#ff6600';
var ACCENT_NIGHT_DEFAULT = '#4db6ac';

function loadSettings(){
    try{ return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; }
    catch(e){ return {}; }
}
function saveSettings(s){
    // 저장소가 막힌 브라우저(사이트 데이터 차단·용량 초과)에서도 예외로 멈추지 않게.
    try{ localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); }catch(e){}
}
// One-time cleanup (2026-08-19): the settings dialog used to prefill the
// music field with the site default, so saving settings froze that track in
// this browser and later config.json changes never arrived. Drop a stored
// pick once — an empty field means "follow the site" from now on. The marker
// keeps a deliberate pick made after this release from being wiped again.
var SETTINGS_MIGRATION_KEY = 'wikiSettingsMigration';
function migrateSettings(){
    try{
        if(localStorage.getItem(SETTINGS_MIGRATION_KEY) === 'music-follow-site'){ return; }
        var s = loadSettings();
        if(s.music !== undefined){ delete s.music; saveSettings(s); }
        localStorage.setItem(SETTINGS_MIGRATION_KEY, 'music-follow-site');
    }catch(e){}
}
// Runs at load, before music.js reads the effective settings (script order).
migrateSettings();
// ---- Site-wide defaults (config.json "defaults") ----
// The repo serves defaults to every visitor; a personal value saved
// in this browser wins on top. Hard-coded fallbacks keep the site
// working when config.json carries no defaults block.
var SITE_DEFAULTS = {};
var HARD_DEFAULTS = { navLineStyle: 'dashed', navLineWidth: '1px',
                      // lang의 기본은 ''(자동 감지) — 'ko'로 두면 비한국어
                      // 브라우저 사용자가 설정에서 한국어를 '명시'해도 setOrClear가
                      // 기본값과 같다며 지워 자동 감지(en)로 되돌아가는 버그가 된다.
                      searchGame: 'g2048', music: '', lang: '',
                      hideRecent: false, hideRelated: false, newDays: 7,
                      cosmosRoundness: 55, cosmosLabelMin: 4,
                      // 테마 전환의 먹 번짐 — colors.js가 읽는다.
                      themeFx: 'ink', themeFxMs: 750, themeFxBoth: true };
// Effective settings = site defaults overlaid with personal values.
function effSettings(){
    var out = {}, k;
    for(k in SITE_DEFAULTS){ out[k] = SITE_DEFAULTS[k]; }
    var s = loadSettings();
    for(k in s){ out[k] = s[k]; }
    return out;
}
function accentDefault(which){
    var v = which === 'day' ? SITE_DEFAULTS.accentDay : SITE_DEFAULTS.accentNight;
    return (v || (which === 'day' ? ACCENT_DAY_DEFAULT : ACCENT_NIGHT_DEFAULT)).toLowerCase();
}
// Store only deviations: a value equal to the effective default is
// removed, so future site-default changes keep reaching this browser.
function setOrClear(s, key, val){
    var d = SITE_DEFAULTS[key] !== undefined ? SITE_DEFAULTS[key] : HARD_DEFAULTS[key];
    if(val === d){ delete s[key]; } else { s[key] = val; }
}
function getPassword(){
    var s = loadSettings();
    return s.password || '1111';   // default password
}
// Show/hide top-level nav categories by title (hidden = list of titles).
function applyCategoryVisibility(hidden){
    hidden = hidden || [];
    document.querySelectorAll('#navigation li.nav-branch[data-cat]').forEach(function(li){
        var off = hidden.indexOf(li.getAttribute('data-cat')) !== -1;
        li.style.display = off ? 'none' : '';
    });
}
function applySettings(){
    var s = effSettings();   // site defaults + personal overrides
    if(s.title){
        var h = document.querySelector('#masthead h1 a');
        if(h){ h.textContent = s.title; }
        SITE_TITLE = s.title;              // setPageMeta suffixes every route with it
        document.title = s.title;
    }
    // <html lang> follows the reading language — screen readers, translation
    // prompts and search engines all key off it, and it was fixed at "ko"
    // even for a visitor reading the whole wiki in English.
    document.documentElement.lang = currentLang();
    if(s.tagline != null){
        var t = document.getElementById('tagline');
        if(t){ t.textContent = s.tagline; }
    }
    if(s.photoLine != null){
        var pl = document.getElementById('profile-tagline');
        var plt = pl && pl.querySelector('.ptl-text');
        if(pl && plt){
            if(s.photoLine.trim()){ plt.textContent = s.photoLine; pl.style.display = ''; }
            else { pl.style.display = 'none'; }   // cleared → hide the line
        }
    }
    // Navigation list line style / thickness.
    var root = document.documentElement;
    root.style.setProperty('--nav-line-style', s.navLineStyle || 'dashed');
    root.style.setProperty('--nav-line-width', s.navLineWidth || '1px');
    // Theme accent colors (per light/dark mode, from Settings).
    applyAccentVars(s.accentDay, s.accentNight);
    // "Recent docs" and "Related docs" footer modules — each toggled
    // independently from Settings, both hidden on non-doc screens.
    document.body.classList.toggle('hide-recent', !!s.hideRecent);
    document.body.classList.toggle('hide-related', !!s.hideRelated);
    // Top-level category visibility.
    applyCategoryVisibility(s.hiddenCats);
    // 사이트 기본(config.json defaults.theme)이 있으면 그것, 없으면 day — 개인 선택이 우선.
    var isDay = (s.theme || 'day') === 'day';
    document.body.classList.toggle('day', isDay);
    var toggle = document.getElementById('theme-toggle');
    if(toggle){ toggle.checked = isDay; }
    // Background-music track (site default or personal pick).
    if(window.setMusicVideo){ window.setMusicVideo(s.music || ''); }
    // Document language for a11y / search engines.
    document.documentElement.setAttribute('lang', currentLang());
    // Static chrome attributes follow the language too.
    var sl = document.getElementById('settings-link');
    if(sl){ sl.title = STR('settings'); sl.setAttribute('aria-label', STR('settings')); }
    var tsw = document.getElementById('theme-switch');
    if(tsw){ tsw.title = STR('themeSwitch'); }
    // Footer meta row (RSS · for AI · license) — labels are language-neutral,
    // only the explanatory title/aria follow the language.
    [['feed-link', 'feedTitle'], ['forai-link', 'forAiTitle'],
     ['license-link', 'licenseTitle']].forEach(function(p){
        var el = document.getElementById(p[0]);
        if(el){ el.title = STR(p[1]); el.setAttribute('aria-label', STR(p[1])); }
    });
    // The feed itself is per-language (ko is feed.xml, others feed.<lang>.xml),
    // so point RSS at the reader's own feed instead of always the Korean one.
    var fl = document.getElementById('feed-link');
    if(fl){ fl.href = currentLang() === 'ko' ? 'feed.xml' : 'feed.' + currentLang() + '.xml'; }
    var mbtn = document.getElementById('music-btn');
    if(mbtn){ mbtn.title = STR('musicTitle'); mbtn.setAttribute('aria-label', STR('musicAria')); }
    // 프로필 링크 aria-label — index.html에 한국어로 하드코딩돼 있던 자리.
    var plink = document.getElementById('profile-link');
    if(plink){ plink.setAttribute('aria-label', STR('aboutAria')); }
    // 새 글 기간(newDays)·언어 변경 등이 반영되도록 nav 새 글 표시를 다시 단다.
    applyNavNewMarkers();
}

// Global config lives in the repo (same-origin, no API key needed).
// The profile image points at a public Google Drive file by id.
function driveImageUrl(id){
    return 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(id) + '&sz=w512';
}
function applyRepoConfig(){
    return fetch('config.json', { cache: 'no-store' }).then(function(r){
        return r.ok ? r.json() : null;
    }).then(function(cfg){
        if(!cfg){ return; }
        // Site-wide defaults for visitor-facing settings; personal
        // localStorage values overlay these (see effSettings).
        SITE_DEFAULTS = cfg.defaults || {};
        // index.html의 첫 페인트 스크립트가 config.json을 기다리지 않고 같은
        // 테마로 그리도록 사이트 기본 테마를 기억해 둔다(깜빡임 방지).
        try{ localStorage.setItem('siteThemeDefault', SITE_DEFAULTS.theme || 'day'); }catch(e){}
        if(cfg.title){
            var h = document.querySelector('#masthead h1 a');
            if(h){ h.textContent = cfg.title; }
            SITE_TITLE = cfg.title;
            document.title = cfg.title;
        }
        if(cfg.tagline != null){
            var t = document.getElementById('tagline');
            if(t){ t.textContent = cfg.tagline; }
        }
        var src = cfg.imageId ? driveImageUrl(cfg.imageId) : (cfg.image || '');
        if(src){
            var img = document.getElementById('profile-img');
            if(img){ img.src = src; }
        }
    }).catch(function(){ /* offline / missing config: keep defaults */ });
}

// Override the theme accent tokens per mode. Only valid #rrggbb values
// (what <input type="color"> yields) are accepted; defaults emit no
// override so style.css stays the single source of truth.
function applyAccentVars(day, night){
    var HEX = /^#[0-9a-f]{6}$/i;
    var css = '';
    if(night && HEX.test(night) && night.toLowerCase() !== ACCENT_NIGHT_DEFAULT){
        css += ':root{--accent:' + night + ';--accent-ink:' + night + ';}';
    }
    if(day && HEX.test(day) && day.toLowerCase() !== ACCENT_DAY_DEFAULT){
        // Small-text ink is a darkened shade so contrast on white holds.
        css += 'body.day{--accent:' + day + ';'
             + '--accent-ink:color-mix(in srgb,' + day + ' 78%, black);}';
    }
    var el = document.getElementById('theme-vars');
    if(!el){
        el = document.createElement('style');
        el.id = 'theme-vars';
        document.head.appendChild(el);
    }
    el.textContent = css;
}
// Live preview while dragging the color pickers (persisted on 저장).
function previewAccent(){
    var d = document.getElementById('settings-accent-day');
    var n = document.getElementById('settings-accent-night');
    applyAccentVars(d && d.value, n && n.value);
}
function resetAccent(which){
    var el = document.getElementById('settings-accent-' + which);
    if(el){ el.value = accentDefault(which); }
    previewAccent();
}

function switchSettingsTab(tab){
    SETTINGS_TAB = tab;
    ['basic', 'design'].forEach(function(t){
        var panel = document.getElementById('settings-panel-' + t);
        if(panel){ panel.hidden = t !== tab; }
        var btn = document.getElementById('settings-tab-' + t);
        if(btn){
            btn.classList.toggle('active', t === tab);
            btn.setAttribute('aria-selected', t === tab ? 'true' : 'false');
        }
    });
}

function openSettings(){
    if(SETTINGS_UNLOCKED){ showSettings(); }
    else { showSettingsLock(); }
}

function showSettingsLock(){
    var html = '<h2>' + STR('settings') + '</h2>'
             + '<p class="settings-note">' + STR('lockNote') + '</p>'
             + '<div class="settings-field">'
             +   '<label for="settings-pass">' + STR('pw') + '</label>'
             +   '<input id="settings-pass" type="password" autocomplete="current-password"'
             +   ' onkeydown="if(event.key===\'Enter\'){unlockSettings();}">'
             + '</div>'
             + '<div class="settings-actions">'
             +   '<button class="settings-save" onclick="unlockSettings()">' + STR('ok') + '</button>'
             + '</div>'
             + '<p id="settings-msg" class="settings-msg error" hidden>' + STR('wrongPw') + '</p>';
    setArticle(html);
    var box = document.getElementById('settings-pass');
    if(box){ box.focus(); }
}

function unlockSettings(){
    var box = document.getElementById('settings-pass');
    if(box && box.value === getPassword()){
        SETTINGS_UNLOCKED = true;
        showSettings();
    } else {
        var msg = document.getElementById('settings-msg');
        if(msg){ msg.hidden = false; }
        if(box){ box.value = ''; box.focus(); }
    }
}

function showSettings(){
    var s = effSettings();   // shows site defaults until overridden
    var curTitle = s.title || document.querySelector('#masthead h1 a').textContent;
    var curTagline = s.tagline != null ? s.tagline
                   : document.getElementById('tagline').textContent;
    // Personal pick only — the site default must NOT be prefilled here.
    // A prefilled default gets saved back as a personal value, which
    // freezes this browser on that track and hides later site changes.
    var curMusic = loadSettings().music || '';
    var curPhotoLine = s.photoLine != null ? s.photoLine
                     : ((document.querySelector('#profile-tagline .ptl-text') || {}).textContent || '');
    var curNavStyle = s.navLineStyle || 'dashed';
    var curNavWidth = s.navLineWidth || '1px';
    var curGame = s.searchGame || HARD_DEFAULTS.searchGame;
    var curLang = s.lang || currentLang();   // 자동 감지 언어가 선택돼 보이게
    var hiddenCats = s.hiddenCats || [];
    function opt(val, label, cur){
        return '<option value="' + val + '"' + (val === cur ? ' selected' : '') + '>' + label + '</option>';
    }
    var cats = [].map.call(
        document.querySelectorAll('#navigation li.nav-branch[data-cat]'),
        function(li){ return li.getAttribute('data-cat'); });
    // Working state for the category transfer list (left=전체, right=노출).
    SETTINGS_CATS = { all: cats,
                      exposed: cats.filter(function(c){ return hiddenCats.indexOf(c) === -1; }) };
    var curAccentDay = s.accentDay || accentDefault('day');
    var curAccentNight = s.accentNight || accentDefault('night');
    var curRound = (s.cosmosRoundness != null ? s.cosmosRoundness : 55);
    var curLabelMin = (s.cosmosLabelMin != null ? s.cosmosLabelMin : 4);
    // 먹 번짐: 저장은 ms, 입력은 초 단위(사람이 읽기 쉬운 쪽).
    var curFx = s.themeFx === 'off' ? 'off' : 'ink';
    var curFxSec = ((s.themeFxMs != null ? s.themeFxMs : 750) / 1000).toFixed(2);
    var curFxBoth = s.themeFxBoth !== false;
    var basic =
        '<div id="settings-panel-basic" class="settings-panel"'
      +   (SETTINGS_TAB === 'basic' ? '' : ' hidden') + '>'
      + '<div class="settings-field">'
      +   '<label for="settings-title">' + STR('fTitle') + '</label>'
      +   '<input id="settings-title" type="text" value="' + escapeHtml(curTitle) + '">'
      + '</div>'
      + '<div class="settings-field">'
      +   '<label for="settings-tagline">' + STR('fTagline') + '</label>'
      +   '<input id="settings-tagline" type="text" value="' + escapeHtml(curTagline) + '">'
      + '</div>'
      + '<div class="settings-field">'
      +   '<label for="settings-photoline">' + STR('fPhoto') + '</label>'
      +   '<input id="settings-photoline" type="text" value="' + escapeHtml(curPhotoLine) + '"'
      +     ' placeholder="' + STR('phPhoto') + '">'
      + '</div>'
      + '<div class="settings-field">'
      +   '<label for="settings-music">' + STR('fMusic') + '</label>'
      +   '<input id="settings-music" type="text" value="' + escapeHtml(curMusic) + '"'
      +     ' placeholder="' + STR('phMusic') + '">'
      + '</div>'
      + '<div class="settings-field">'
      +   '<label for="settings-lang">' + STR('fLang') + '</label>'
      +   '<select id="settings-lang">'
      +     opt('ko', STR('langKo'), curLang)
      +     opt('en', STR('langEn'), curLang)
      +     opt('zh', STR('langZh'), curLang)
      +     opt('ja', STR('langJa'), curLang)
      +   '</select>'
      + '</div>'
      + '<div class="settings-field">'
      +   '<label for="settings-game">' + STR('fGame') + '</label>'
      +   '<select id="settings-game">'
      +     opt('g2048', STR('g2048Long'), curGame)
      +     opt('concept', STR('gConceptLong'), curGame)
      +     opt('breakout', STR('gBreakoutDef'), curGame)
      +     opt('pong', STR('gPongLong'), curGame)
      +     opt('plane', STR('gPlaneLong'), curGame)
      +   '</select>'
      + '</div>'
      + '<div class="settings-field">'
      +   '<label>' + STR('fDisplay') + '</label>'
      +   '<label class="settings-check"><input type="checkbox" id="settings-hiderecent"'
      +     (s.hideRecent ? ' checked' : '') + '> ' + STR('hideRecentL') + '</label>'
      +   '<label class="settings-check"><input type="checkbox" id="settings-hiderelated"'
      +     (s.hideRelated ? ' checked' : '') + '> ' + STR('hideRelatedL') + '</label>'
      + '</div>'
      + '<div class="settings-field">'
      +   '<label for="settings-newdays">' + STR('fNewDays') + '</label>'
      +   '<input id="settings-newdays" type="number" min="1" max="30" value="'
      +     (parseInt(s.newDays, 10) || 7) + '">'
      + '</div>'
      + '<div class="settings-field">'
      +   '<label>' + STR('fCats') + '</label>'
      +   '<div class="cat-transfer">'
      +     '<div class="cat-pane">'
      +       '<div class="cat-pane-h">' + STR('catAll') + '</div>'
      +       '<ul id="cat-left" class="cat-list"></ul>'
      +     '</div>'
      +     '<div class="cat-arrows">'
      +       '<button type="button" class="cat-arrow" onclick="catMove(1)" aria-label="' + STR('catAdd') + '" title="' + STR('catAdd') + '">&#8594;</button>'
      +       '<button type="button" class="cat-arrow" onclick="catMove(-1)" aria-label="' + STR('catRemove') + '" title="' + STR('catRemove') + '">&#8592;</button>'
      +     '</div>'
      +     '<div class="cat-pane">'
      +       '<div class="cat-pane-h">' + STR('catShown') + '</div>'
      +       '<ul id="cat-right" class="cat-list"></ul>'
      +     '</div>'
      +   '</div>'
      + '</div>'
      + '<div class="settings-field">'
      +   '<label for="settings-newpass">' + STR('fNewPw') + '</label>'
      +   '<input id="settings-newpass" type="password" autocomplete="new-password" placeholder="' + STR('phNewPw') + '">'
      + '</div>'
      + '</div>';
    var design =
        '<div id="settings-panel-design" class="settings-panel"'
      +   (SETTINGS_TAB === 'design' ? '' : ' hidden') + '>'
      + '<div class="settings-field">'
      +   '<label>' + STR('fAccent') + '</label>'
      +   '<div class="color-row">'
      +     '<span class="color-name">' + STR('dayMode') + '</span>'
      +     '<input type="color" id="settings-accent-day" value="' + escapeHtml(curAccentDay) + '" oninput="previewAccent()">'
      +     '<button type="button" class="color-reset" onclick="resetAccent(\'day\')">' + STR('resetDefault') + '</button>'
      +   '</div>'
      +   '<div class="color-row">'
      +     '<span class="color-name">' + STR('nightMode') + '</span>'
      +     '<input type="color" id="settings-accent-night" value="' + escapeHtml(curAccentNight) + '" oninput="previewAccent()">'
      +     '<button type="button" class="color-reset" onclick="resetAccent(\'night\')">' + STR('resetDefault') + '</button>'
      +   '</div>'
      + '</div>'
      + '<div class="settings-field">'
      +   '<label for="settings-themefx">' + STR('fThemeFx') + '</label>'
      +   '<select id="settings-themefx">'
      +     opt('ink', STR('optFxInk'), curFx)
      +     opt('off', STR('optFxOff'), curFx)
      +   '</select>'
      + '</div>'
      + '<div class="settings-field">'
      +   '<label for="settings-themefx-ms">' + STR('fThemeFxMs') + '</label>'
      +   '<input id="settings-themefx-ms" type="number" min="0.4" max="1.4" step="0.05" value="'
      +     curFxSec + '">'
      +   '<label class="settings-check"><input type="checkbox" id="settings-themefx-both"'
      +     (curFxBoth ? ' checked' : '') + '> ' + STR('themeFxBothL') + '</label>'
      +   '<p class="settings-hint">' + STR('fThemeFxMsHint') + '</p>'
      + '</div>'
      + '<div class="settings-field">'
      +   '<label for="settings-navstyle">' + STR('fNavStyle') + '</label>'
      +   '<select id="settings-navstyle">'
      +     opt('dashed', STR('optDashed'), curNavStyle)
      +     opt('dotted', STR('optDotted'), curNavStyle)
      +     opt('solid', STR('optSolid'), curNavStyle)
      +   '</select>'
      + '</div>'
      + '<div class="settings-field">'
      +   '<label for="settings-navwidth">' + STR('fNavWidth') + '</label>'
      +   '<select id="settings-navwidth">'
      +     opt('1px', STR('optThin'), curNavWidth)
      +     opt('2px', STR('optMed'), curNavWidth)
      +     opt('3px', STR('optThick'), curNavWidth)
      +   '</select>'
      + '</div>'
      + '<div class="settings-field">'
      +   '<label for="settings-roundness">' + STR('fRoundness') + '</label>'
      +   '<input id="settings-roundness" type="number" min="0" max="100" step="10" value="'
      +     curRound + '">'
      +   '<p class="settings-hint">' + STR('fRoundnessHint') + '</p>'
      + '</div>'
      + '<div class="settings-field">'
      +   '<label for="settings-labelmin">' + STR('fCosmosLabelMin') + '</label>'
      +   '<input id="settings-labelmin" type="number" min="1" max="20" step="1" value="'
      +     curLabelMin + '">'
      +   '<p class="settings-hint">' + STR('fCosmosLabelMinHint') + '</p>'
      + '</div>'
      + '</div>';
    var html =
        '<h2>' + STR('settings') + '</h2>'
      + '<p class="settings-note">' + STR('setNote') + '</p>'
      + '<div class="settings-tabs" role="tablist">'
      +   '<button type="button" id="settings-tab-basic" class="settings-tab'
      +     (SETTINGS_TAB === 'basic' ? ' active' : '') + '" role="tab"'
      +     ' aria-selected="' + (SETTINGS_TAB === 'basic') + '"'
      +     ' onclick="switchSettingsTab(\'basic\')">' + STR('tabBasic') + '</button>'
      +   '<button type="button" id="settings-tab-design" class="settings-tab'
      +     (SETTINGS_TAB === 'design' ? ' active' : '') + '" role="tab"'
      +     ' aria-selected="' + (SETTINGS_TAB === 'design') + '"'
      +     ' onclick="switchSettingsTab(\'design\')">' + STR('tabDesign') + '</button>'
      + '</div>'
      + basic
      + design
      + '<div class="settings-actions">'
      +   '<button class="settings-save" onclick="saveSettingsForm()">' + STR('save') + '</button>'
      +   '<button class="settings-reset" onclick="resetSettings()">' + STR('resetAll') + '</button>'
      + '</div>'
      + '<p id="settings-msg" class="settings-msg" hidden></p>'
      + '<details class="settings-dump-wrap">'
      +   '<summary>' + STR('dumpSummary') + '</summary>'
      +   '<div id="settings-dump"></div>'
      + '</details>';
    setArticle(html);
    renderCatTransfer();
    renderSettingsDump();
}

// ---- "이 브라우저의 현재 값" 진단 패널 ----
// Settings live only in each visitor's browser (localStorage); this
// panel makes them visible on the device itself — per key: the
// effective value and where it comes from (개인 저장 > 사이트 기본 >
// 앱 기본). The raw JSON (password masked) can be copied out.
function renderSettingsDump(){
    var box = document.getElementById('settings-dump');
    if(!box){ return; }
    var personal = loadSettings();
    var eff = effSettings();
    var KEYS = ['theme', 'lang', 'accentDay', 'accentNight', 'searchGame',
                'navLineStyle', 'navLineWidth', 'hideRecent', 'hideRelated', 'newDays',
                'cosmosRoundness', 'cosmosLabelMin', 'themeFx', 'themeFxMs', 'themeFxBoth',
                'music', 'title', 'tagline', 'photoLine', 'hiddenCats'];
    var rows = KEYS.map(function(k){
        var v = eff[k];
        var src = personal[k] !== undefined ? STR('srcPersonal')
                : SITE_DEFAULTS[k] !== undefined ? STR('srcSite')
                : v !== undefined ? STR('srcApp') : '—';
        var shown = v === undefined ? '—'
                  : Array.isArray(v) ? (v.length ? v.join(', ') : STR('valEmpty'))
                  : String(v);
        return '<tr><td>' + k + '</td><td>' + escapeHtml(shown)
             + '</td><td>' + src + '</td></tr>';
    });
    rows.push('<tr><td>password</td><td>' + (personal.password ? STR('pwChanged') : STR('pwDefault'))
            + '</td><td>' + (personal.password ? STR('srcPersonal') : STR('srcApp')) + '</td></tr>');
    var pick = '', collapsed = '';
    try{ pick = localStorage.getItem('wikiGamePick') || ''; }catch(e){}
    try{ collapsed = localStorage.getItem('navCollapsed') || ''; }catch(e){}
    rows.push('<tr><td>' + STR('rowPick') + '</td><td>'
            + (pick ? escapeHtml(pick) : '—') + '</td><td>'
            + (pick ? STR('srcPersonal') : '—') + '</td></tr>');
    rows.push('<tr><td>' + STR('rowCollapsed') + '</td><td>'
            + (collapsed === '' ? '—' : collapsed === '0' ? 'false' : 'true')
            + '</td><td>' + (collapsed === '' ? '—' : STR('srcPersonal')) + '</td></tr>');
    var raw = {};
    Object.keys(personal).forEach(function(k){ raw[k] = personal[k]; });
    if(raw.password){ raw.password = '***'; }
    var json = JSON.stringify(raw, null, 1);
    box.innerHTML =
        '<div class="tbl-wrap"><table>'
      +   '<thead><tr><th>' + STR('thKey') + '</th><th>' + STR('thVal') + '</th><th>' + STR('thSrc') + '</th></tr></thead>'
      +   '<tbody>' + rows.join('') + '</tbody>'
      + '</table></div>'
      + '<label class="dump-raw-label">' + STR('dumpRawL') + '</label>'
      + '<textarea id="settings-dump-raw" readonly rows="4">' + escapeHtml(json) + '</textarea>'
      + '<button type="button" class="color-reset" onclick="copySettingsDump()">' + STR('copy') + '</button>';
}
function copySettingsDump(){
    var ta = document.getElementById('settings-dump-raw');
    if(!ta){ return; }
    ta.select();
    try{
        if(navigator.clipboard){ navigator.clipboard.writeText(ta.value); }
        else { document.execCommand('copy'); }
        settingsMsg(STR('copied'));
    }catch(e){ settingsMsg(STR('copyFail'), true); }
}

// ---- Category transfer list (전체 ↔ 노출) ----
function catSelect(li){ li.classList.toggle('sel'); }
function renderCatTransfer(){
    var L = document.getElementById('cat-left'), R = document.getElementById('cat-right');
    if(!L || !R || !SETTINGS_CATS){ return; }
    L.innerHTML = SETTINGS_CATS.all.map(function(c){
        var on = SETTINGS_CATS.exposed.indexOf(c) !== -1;   // already exposed
        return '<li class="cat-item' + (on ? ' on' : '') + '" data-cat="'
             + escapeHtml(c) + '" onclick="catSelect(this)">' + escapeHtml(c) + '</li>';
    }).join('');
    R.innerHTML = SETTINGS_CATS.exposed.map(function(c){
        return '<li class="cat-item" data-cat="' + escapeHtml(c)
             + '" onclick="catSelect(this)">' + escapeHtml(c) + '</li>';
    }).join('');
}
function catMove(dir){
    if(!SETTINGS_CATS){ return; }
    var side = dir > 0 ? 'cat-left' : 'cat-right';
    var sel = [].map.call(document.querySelectorAll('#' + side + ' .cat-item.sel'),
                          function(li){ return li.getAttribute('data-cat'); });
    if(dir > 0){
        sel.forEach(function(c){
            if(SETTINGS_CATS.exposed.indexOf(c) === -1){ SETTINGS_CATS.exposed.push(c); }
        });
        // keep exposed in the original category order
        SETTINGS_CATS.exposed = SETTINGS_CATS.all.filter(function(c){
            return SETTINGS_CATS.exposed.indexOf(c) !== -1;
        });
    } else {
        SETTINGS_CATS.exposed = SETTINGS_CATS.exposed.filter(function(c){
            return sel.indexOf(c) === -1;
        });
    }
    renderCatTransfer();
    persistCats();   // apply + save live
}
function persistCats(){
    if(!SETTINGS_CATS){ return; }
    var s = loadSettings();
    s.hiddenCats = SETTINGS_CATS.all.filter(function(c){
        return SETTINGS_CATS.exposed.indexOf(c) === -1;
    });
    saveSettings(s);
    applyCategoryVisibility(s.hiddenCats);
}

function settingsMsg(text, isError){
    var el = document.getElementById('settings-msg');
    if(!el){ return; }
    el.textContent = text;
    el.hidden = false;
    el.classList.toggle('error', !!isError);
}

function saveSettingsForm(){
    var s = loadSettings();
    // Empty title = no override → fall back to config/default (so the
    // shown value matches the applied value on reopen).
    // 제목·태그라인·사진 문구는 사이트 값이 미리 채워져 있다. 손대지 않은 칸까지
    // 저장하면 그 값이 개인 설정으로 굳어 이후 config.json 변경이 이 브라우저에
    // 안 닿는다(음악 칸과 같은 함정) — 사용자가 실제로 고친 칸만 저장한다.
    // (defaultValue = 폼을 그릴 때 채운 값)
    var tEl = document.getElementById('settings-title');
    if(tEl.value !== tEl.defaultValue){
        var titleVal = tEl.value.trim();
        if(titleVal){ s.title = titleVal; } else { delete s.title; }
    }
    var tgEl = document.getElementById('settings-tagline');
    if(tgEl.value !== tgEl.defaultValue){ s.tagline = tgEl.value; }
    var plEl = document.getElementById('settings-photoline');
    if(plEl.value !== plEl.defaultValue){ s.photoLine = plEl.value; }
    // Design/feature fields store only deviations from the site
    // default, so config.json changes keep reaching this browser.
    // 음악 칸은 개인 선택만 담는다(사이트 기본을 미리 채우지 않음) — 빈 칸은
    // "사이트 기본을 따른다"는 뜻이라 저장하지 않는다. setOrClear에 그대로 넘기면
    // ''이 사이트 기본과 다르다며 저장돼 이 브라우저의 배경음악이 꺼졌다.
    var mus = document.getElementById('settings-music').value.trim();
    if(mus){ setOrClear(s, 'music', mus); } else { delete s.music; }
    setOrClear(s, 'navLineStyle', document.getElementById('settings-navstyle').value);
    setOrClear(s, 'navLineWidth', document.getElementById('settings-navwidth').value);
    setOrClear(s, 'hideRecent', document.getElementById('settings-hiderecent').checked);
    setOrClear(s, 'hideRelated', document.getElementById('settings-hiderelated').checked);
    setOrClear(s, 'newDays', parseInt(document.getElementById('settings-newdays').value, 10) || 7);
    setOrClear(s, 'searchGame', document.getElementById('settings-game').value);
    // 3D 그래프 둥글기 (%): 0~100 클램프, 기본 55.
    var rv = parseInt(document.getElementById('settings-roundness').value, 10);
    if(isNaN(rv)){ rv = 55; }
    if(rv < 0){ rv = 0; }
    if(rv > 100){ rv = 100; }
    setOrClear(s, 'cosmosRoundness', rv);
    // 3D 이름표 기준(피참조 수): 1~20 클램프, 기본 4.
    var lm = parseInt(document.getElementById('settings-labelmin').value, 10);
    if(isNaN(lm)){ lm = 4; }
    if(lm < 1){ lm = 1; }
    if(lm > 20){ lm = 20; }
    setOrClear(s, 'cosmosLabelMin', lm);
    // 먹 번짐: 초 입력 → ms 저장, 0.4~1.4초로 클램프.
    setOrClear(s, 'themeFx', document.getElementById('settings-themefx').value === 'off' ? 'off' : 'ink');
    var fx = Math.round((parseFloat(document.getElementById('settings-themefx-ms').value) || 0.75) * 1000);
    if(fx < 400){ fx = 400; }
    if(fx > 1400){ fx = 1400; }
    setOrClear(s, 'themeFxMs', fx);
    setOrClear(s, 'themeFxBoth', document.getElementById('settings-themefx-both').checked);
    var prevLang = currentLang();
    // 언어 칸은 자동 감지된 언어가 선택돼 보인다 — 개인 언어가 없던 사람이
    // 손대지 않고 저장하면 감지값이 고정돼 ?lang= 링크·브라우저 감지가 더는
    // 먹지 않았다. 감지값 그대로면 저장하지 않는다.
    var langVal = document.getElementById('settings-lang').value;
    if(!loadSettings().lang && langVal === currentLang()){ delete s.lang; }
    else { setOrClear(s, 'lang', langVal); }
    // Accent overrides: the (site) default value = no override stored.
    var ad = document.getElementById('settings-accent-day').value;
    var an = document.getElementById('settings-accent-night').value;
    if(ad && ad.toLowerCase() !== accentDefault('day')){ s.accentDay = ad; } else { delete s.accentDay; }
    if(an && an.toLowerCase() !== accentDefault('night')){ s.accentNight = an; } else { delete s.accentNight; }
    if(SETTINGS_CATS){
        s.hiddenCats = SETTINGS_CATS.all.filter(function(c){
            return SETTINGS_CATS.exposed.indexOf(c) === -1;
        });
    }
    var np = document.getElementById('settings-newpass').value;
    if(np){ s.password = np; }
    try{
        saveSettings(s);
        applySettings();   // also re-applies the music track
        document.getElementById('settings-newpass').value = '';
        // Language shapes nav labels·doc bodies·index at load time —
        // a clean reload applies it everywhere at once.
        if(currentLang() !== prevLang){
            settingsMsg(STR('savedLang'));
            setTimeout(function(){ location.reload(); }, 700);
            return;
        }
        settingsMsg(np ? STR('savedPw') : STR('saved'));
    }catch(e){
        settingsMsg(STR('saveFail'), true);
    }
}

function resetSettings(){
    if(!window.confirm(STR('resetConfirm'))){ return; }
    try{ localStorage.removeItem(SETTINGS_KEY); }catch(e){}
    SETTINGS_UNLOCKED = false;
    location.reload();
}

// Mark the nav link for the doc on screen (null clears every mark).
function markActiveNav(name){
    var nav = document.getElementById('navigation');
    if(!nav){ return; }
    var want = name ? '#!' + name : null;
    nav.querySelectorAll('a').forEach(function(a){
        a.classList.toggle('nav-active', a.getAttribute('href') === want);
    });
}

// ---- Router ----
// ---- 방문 집계 (GoatCounter) ----
// 이 위키는 해시 라우팅이라 문서를 옮겨 다녀도 브라우저에겐 '같은 페이지'다 —
// count.js의 자동 집계(onload)는 index.html에서 꺼 두고, 라우터가 문서 단위로
// 직접 센다(`#!kgs-views` → `/kgs-views`, 홈·검색은 `/`). 쿠키를 쓰지 않는다.
var GC_TIMER = null;
function countPageview(path){
    var p = '/' + (path || '');
    try{ p = decodeURIComponent(p); }catch(e){}
    if(GC_TIMER){ clearTimeout(GC_TIMER); GC_TIMER = null; }
    var tries = 0;
    (function send(){
        if(window.goatcounter && typeof goatcounter.count === 'function'){
            goatcounter.count({ path: p });
            return;
        }
        // 스크립트가 async라 첫 진입엔 아직 안 떠 있을 수 있다 — 잠깐 기다렸다 재시도
        // (그 사이 다른 문서로 이동하면 위에서 타이머를 지워 낡은 경로는 안 보낸다).
        if(tries++ < 20){ GC_TIMER = setTimeout(send, 250); }
    })();
}

// 문서 메타 라인: 생성일자 **바로 앞**에 이 문서의 조회수를 붙인다.
// `.doc-meta-r`은 오른쪽 정렬 그룹이라 앞에 끼워 넣어도 날짜는 제자리 —
// 숫자가 늦게 도착해도 레이아웃이 밀리지 않는다.
//
// **숫자의 출처가 GoatCounter에서 Worker로 바뀌었다**(2026-07-30). 예전에는
// `/counter/<name>.json`을 읽었는데 그 응답은 서버에서 4시간 캐시되고
// (`GetStale`이라 만료 후 첫 방문자는 여전히 옛 값을 받는다) 차단기가
// goatcounter.com을 막으면 아무것도 그리지 못했다. 이제 좋아요와 같은 D1 행에서
// 온다 — 즉시 반영되고, 요청도 좋아요와 **한 번으로 합쳐졌다**.
//
// 자리(엘리먼트)는 여기서 **동기적으로** 만들고 숫자만 나중에 채운다.
// injectLikes가 `.doc-likes`를 이 앞에 끼우므로(좋아요·조회·날짜 순) 자리가
// 미리 있어야 순서가 흔들리지 않는다.
function injectDocViews(name){
    var art = document.getElementById('article');
    var right = art && art.querySelector('.doc-meta-r');
    if(!right || right.querySelector('.doc-views')){ return; }
    var el = document.createElement('span');
    el.className = 'doc-views';
    el.hidden = true;                        // 숫자가 오기 전엔 자리도 차지하지 않는다
    el.title = STR('docViewsTitle');
    el.innerHTML = '<span class="dv-k">' + escapeHtml(STR('docViews')) + '</span>'
                 + '<b>0</b>';
    right.insertBefore(el, right.querySelector('.doc-date'));
}

/** 조회수를 그린다. 0이면 감춘 채로 둔다 — "조회: 0"은 알려 주는 바가 없다. */
function paintViews(name, n){
    if(CURRENT_DOC !== name){ return; }   // 그 사이 다른 문서로 갔다
    var el = document.querySelector('.doc-views');
    if(!el || typeof n !== 'number' || n <= 0){ return; }
    el.querySelector('b').textContent = n.toLocaleString();
    el.hidden = false;
}

/**
 * 이 방문을 조회수로 셀 것인가.
 *
 * 프로덕션에서만 센다. 로컬(127.0.0.1)과 CI가 걸러지는 것이 요점이다 —
 * i18n-render가 44화면, diagram-bounds가 도식 문서 전부를 실제 Chrome으로
 * 여니 막지 않으면 **PR마다 조회수가 오른다**. Worker의 봇 UA 필터가 두 번째
 * 그물이지만, 애초에 보내지 않는 것이 첫 번째다(요청도 아끼고 의도도 분명하다).
 */
function countsViews(){
    return location.hostname === 'dewytear.github.io';
}

// ---- 좋아요 (Cloudflare Worker + D1) ----
// GitHub Pages는 정적이라 쓰기가 없다. 좋아요만을 위해 바깥에 아주 작은 쓰기
// 계층을 둔다(소스·배포법은 저장소의 `worker/`).
//
// **비어 있으면 기능이 통째로 꺼진다** — 버튼도 숫자도 그리지 않는다. Worker가
// 없거나 죽어도 위키 본문은 그대로 읽힌다. 이 계층은 장식이지 뼈대가 아니다.
var LIKES_API = 'https://dewytear-wiki.youngjinkwak-5ee.workers.dev';
// 화면은 둘, 누르는 곳은 하나 (2026-07-29 결정).
//   ·본문 끝  `.like-dock` — 필 버튼. 다 읽은 자리에서 누른다
//   ·상단 메타 `.doc-likes` — **표시 전용**. 조회수 옆의 통계처럼 읽힌다
// 상단을 버튼으로 두지 않은 이유: 12px은 모바일 탭 타깃으로 너무 작고(권장 44px),
// 같은 동작에 누를 곳이 둘이면 "어느 걸 눌러야 하나"가 생긴다.
var LIKE_KEY = 'wiki.liked.';
var LIKE_N = {};        // name → 서버가 준 마지막 좋아요 수

function likedAlready(name){
    // 중복 방지는 이 표식 하나뿐이다 — 서버는 누가 눌렀는지 저장하지 않는다.
    // 그래서 시크릿창·다른 기기로는 우회된다. 알고 고른 한계다(worker/README.md).
    // 값은 '1'(옛 표식) 또는 누른 시각(ms). 둘 다 "눌렀다"로 읽는다 —
    // 2026-07-30에 시각 저장으로 바꾸기 전 표식이 '1'이라 그것도 살려야 한다.
    try{
        var v = localStorage.getItem(LIKE_KEY + name);
        return !!v && v !== '0';
    }catch(_){ return false; }
}
function markLiked(name){
    // 누른 **시각**을 남긴다. 옛 표식('1')은 시각 미상으로 남고, 이후 누른 것부터
    // 좋아요 목록을 최근순으로 정렬할 수 있다(과거분은 되살릴 수 없다).
    try{ localStorage.setItem(LIKE_KEY + name, String(Date.now())); }catch(_){ /* 사파리 사생활 모드 등 */ }
}

/**
 * 이 브라우저가 좋아요한 문서 — 최근 누른 순.
 *
 * **서버에는 이 목록이 없다.** 누가 무엇을 눌렀는지 저장하지 않기로 한 설계의
 * 결과이고(worker/README.md의 중복 방지 방침), 그래서 이 목록은 정확히
 * "이 브라우저의 기록"이다. 다른 기기·시크릿창은 각자 따로이며 복구는 불가능하다.
 *
 * `list`에 없는 이름(이관·삭제된 문서의 옛 표식)은 조용히 건너뛴다 — 표식은
 * 지우지 않는다(그 문서가 되살아나면 다시 보이는 편이 낫다).
 */
function likedDocs(){
    var out = [];
    try{
        for(var i = 0; i < localStorage.length; i++){
            var k = localStorage.key(i);
            if(!k || k.indexOf(LIKE_KEY) !== 0){ continue; }
            var v = localStorage.getItem(k);
            if(!v || v === '0'){ continue; }
            var name = k.substr(LIKE_KEY.length);
            var doc = DOC_BY_NAME[name];
            if(!doc){ continue; }
            // 10자리 이상 숫자만 시각으로 본다 — 옛 표식 '1'은 0(미상)이 된다.
            out.push({ doc: doc, t: /^[0-9]{10,}$/.test(v) ? parseInt(v, 10) : 0 });
        }
    }catch(_){ /* 사파리 사생활 모드에서는 localStorage 접근 자체가 던진다 */ }
    // 최근 누른 순. 시각 미상('1' 표식)은 뒤로 모으고, 그 안에서는 문서 이름순
    // — 정렬 기준이 없는 것들을 무작위로 흔들지 않기 위해서다.
    out.sort(function(x, y){
        if(x.t !== y.t){ return y.t - x.t; }
        return x.doc.name < y.doc.name ? -1 : 1;
    });
    return out;
}

/** 좋아요한 문서 화면 — 연관 문서와 같은 카드 목록(2026-07-30 A안 확정). */
function showLiked(){
    var items = likedDocs();
    var head = '<div class="folder-head"><h2>' + escapeHtml(STR('likedDocs')) + '</h2>';
    if(!items.length){
        setArticle(head + '</div><p class="empty">' + escapeHtml(STR('likedDocsEmpty'))
                 + '<br><span class="scn-sub">' + escapeHtml(STR('likedDocsNote')) + '</span></p>');
        return;
    }
    head += '<p class="folder-sub">'
          + escapeHtml(STRF('likedDocsSub', { n: items.length })) + '</p></div>';
    var lis = items.map(function(it){
        return '<li><a href="#!' + encodeURIComponent(it.doc.name) + '">'
             + escapeHtml(it.doc.label) + '</a>'
             + '<span class="rel-why">' + escapeHtml(it.doc.sectionL || '') + '</span></li>';
    }).join('');
    // 클래스는 `.related`가 **아니어야** 한다 — setArticle이 직후에
    // `#article .related`를 지운다(이전 문서의 연관 블록 정리용). 카드 모양은
    // `.related-list`가 단독으로 갖고 있어 그것만 빌려 쓴다(2026-07-30 실사고).
    setArticle(head + '<nav class="liked-docs" aria-label="' + escapeHtml(STR('likedDocs')) + '">'
             + '<ul class="related-list">' + lis + '</ul></nav>');
}

/** 좋아요 수를 두 화면에 동시에 반영한다. 한쪽만 갱신하면 숫자가 어긋난다. */
function paintLikes(name, n, liked){
    if(CURRENT_DOC !== name){ return; }   // 그 사이 다른 문서로 갔다
    LIKE_N[name] = n;
    var btn = document.querySelector('.like-btn');
    if(btn){
        btn.querySelector('.lk-n').textContent = n.toLocaleString();
        btn.classList.toggle('on', !!liked);
        btn.disabled = !!liked;
        btn.title = STR(liked ? 'likedTitle' : 'likeTitle');
        btn.setAttribute('aria-pressed', liked ? 'true' : 'false');
        btn.hidden = false;
    }
    var top = document.querySelector('.doc-likes');
    if(top){
        top.querySelector('b').textContent = n.toLocaleString();
        top.classList.toggle('on', !!liked);
        top.hidden = false;
    }
}

/** 워크로그(개발 일지)인가 — 섹션 경로가 'Work Log'로 시작한다(route()와 같은 판정). */
function isWorklog(name){
    var doc = DOC_BY_NAME[name];
    return !!(doc && doc.section && doc.section.indexOf('Work Log') === 0);
}

function injectLikes(name){
    if(!LIKES_API || !window.fetch){ return; }
    var art = document.getElementById('article');
    var right = art && art.querySelector('.doc-meta-r');
    if(!art){ return; }

    // 이 가드가 **문서를 알아야** 한다(2026-07-30 버그픽스). `.like-dock`은
    // `#article`의 직계 자식이라 본문 교체를 살아남는다 — 그런데 예전 가드는
    // "dock이 있으면 그만"이었다. 그래서 문서를 옮기면:
    //   ① 살아남은 버튼의 클로저가 **옛 문서 이름**을 붙들고 있어 좋아요가
    //      엉뚱한 문서에 붙었고(읽던 글이 아니라 직전 글의 수치가 올랐다),
    //   ② 조기 반환 때문에 상단 `.doc-likes` 칩이 두 번째 문서부터 안 그려졌다.
    // 같은 문서면 그대로 두고(중복 append 방지), 다른 문서면 걷어내고 다시 짠다.
    var stale = art.querySelector('.like-dock');
    if(stale && stale.getAttribute('data-doc') === name){ return; }
    if(stale && stale.parentNode){ stale.parentNode.removeChild(stale); }

    // 워크로그에는 좋아요를 달지 않는다(2026-07-30 결정). 개발 일지는 읽고
    // 반응할 글이 아니라 기록이다 — 브레드크럼·최근 문서 모듈·번역에서 이미
    // 워크로그를 예외로 두는 것과 같은 결이다. **조회수는 그대로 센다**
    // (loadCounters가 이 함수와 무관하게 돈다).
    //
    // 이 반환은 위의 stale 제거보다 **뒤여야 한다** — 앞에 두면 일반 문서에서
    // 워크로그로 이동할 때 이전 문서의 버튼이 그대로 남는다(같은 dock이
    // `#article`의 직계 자식이라 본문 교체를 살아남는 그 성질 때문이다).
    if(isWorklog(name)){ return; }

    // 상단 표시 — 조회수 **앞**에 끼운다(좋아요·조회·날짜 순). `.doc-meta-r`은
    // 오른쪽 정렬 그룹이라 늦게 도착한 숫자가 날짜를 밀지 않는다.
    if(right && !right.querySelector('.doc-likes')){
        var top = document.createElement('span');
        top.className = 'doc-likes';
        top.hidden = true;                       // 숫자가 오기 전엔 자리도 차지하지 않는다
        top.title = STR('likesTitle');
        top.innerHTML = likeHeartSVG() + '<b>0</b>';
        right.insertBefore(top, right.querySelector('.doc-views') || right.firstChild);
    }

    // 본문 끝 버튼 — 연관 문서보다 위. injectRelated가 append하므로 여기서 먼저
    // 붙이면 자연히 그 앞에 온다.
    var dock = document.createElement('div');
    dock.className = 'like-dock';
    dock.setAttribute('data-doc', name);   // 위 가드가 읽는다 — 어느 문서의 dock인가
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'like-btn';
    btn.hidden = true;
    btn.innerHTML = likeHeartSVG()
                  + '<span class="lk-k">' + escapeHtml(STR('like')) + '</span>'
                  + '<b class="lk-n">0</b>';
    btn.addEventListener('click', function(){ sendLike(name); });
    dock.appendChild(btn);

    // 태그 줄(`.doc-tags`) **앞**에 놓는다(2026-07-30 결정). 그 줄은
    // `border-top`을 가진 구분선 — "글이 여기서 끝난다"는 선이다. 그 뒤에
    // 두면 버튼이 글에도, 연관 문서에도 속하지 않는 자리에 뜬다. 좋아요는 다
    // 읽은 사람에게 하는 요청이니 **마지막 문장 바로 아래**가 맞고, 태그 선이
    // 그 아래에서 글 전체를 닫는다. 태그가 없는 문서는 예전처럼 맨 끝.
    var tags = art.querySelector('.doc-tags');
    if(tags && tags.parentNode){ tags.parentNode.insertBefore(dock, tags); }
    else { art.appendChild(dock); }

}

/**
 * 조회를 기록하고 두 숫자를 그린다.
 *
 * **좋아요 UI와 분리해 둔 이유** — 워크로그는 좋아요를 달지 않지만(injectLikes가
 * 건너뛴다) 조회수는 센다. 예전엔 이 fetch가 injectLikes 안에 있어서, 좋아요를
 * 끄면 조회수까지 함께 죽었다(2026-07-30 분리).
 *
 * 조회 기록과 두 숫자 읽기는 **한 요청**이다. `POST /v1/view`가 올린 뒤의 행을
 * 그대로 돌려주므로(`{doc, likes, views}`) 따로 읽을 이유가 없고, 그래야
 * **읽는 사람 자신의 방문이 화면 숫자에 바로 포함**된다. 세지 않는 환경
 * (로컬·CI)에서는 읽기만 한다. `paintLikes`는 버튼·칩이 없으면 아무 일도 하지
 * 않으니 워크로그에서도 그냥 호출한다.
 */
function loadCounters(name){
    if(!LIKES_API || !window.fetch){ return; }
    var req = countsViews()
        ? fetch(LIKES_API + '/v1/view', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ doc: name }),
          })
        : fetch(LIKES_API + '/v1/counters?doc=' + encodeURIComponent(name), { cache: 'no-store' });

    req.then(function(r){ return r.json(); })
        .then(function(j){
            if(!j || typeof j.likes !== 'number'){ return; }
            paintLikes(name, j.likes, likedAlready(name));
            paintViews(name, j.views);
        })
        .catch(function(e){
            // 화면에는 아무것도 띄우지 않되(방문자에게 보일 오류가 아니다),
            // 왜 안 뜨는지 확인할 단서는 콘솔에 남긴다.
            try{ console.warn('[counters] ' + e); }catch(_){}
        });
}

function sendLike(name){
    if(likedAlready(name)){ return; }
    // 낙관적 갱신 — 눌렀는데 아무 반응이 없으면 두 번 누른다. 표식을 먼저 심어
    // 연타를 막고, 서버 응답이 오면 그 값으로 덮는다.
    markLiked(name);
    paintLikes(name, (LIKE_N[name] || 0) + 1, true);
    fetch(LIKES_API + '/v1/like', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ doc: name }),
    })
        .then(function(r){ return r.json(); })
        .then(function(j){
            if(j && typeof j.likes === 'number'){ paintLikes(name, j.likes, true); }
        })
        .catch(function(e){
            // 실패해도 표식은 남긴다 — 안 되는 버튼을 계속 누르게 하는 것보다,
            // 이 브라우저에서 조용히 끝나는 편이 낫다.
            try{ console.warn('[likes] ' + e); }catch(_){}
        });
}

/** 테마를 따르는 단색 스트로크 하트 — 채워짐은 CSS(.on)가 담당한다. */
function likeHeartSVG(){
    return '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"'
         + ' stroke-width="1.7" stroke-linejoin="round">'
         + '<path d="M12 20.5 4.4 13a4.6 4.6 0 1 1 7.6-5 4.6 4.6 0 1 1 7.6 5Z"/></svg>';
}

// ---- 화면 제목 (탭·북마크·공유) ----
// 해시 라우팅이라 문서를 옮겨 다녀도 브라우저가 페이지를 새로 열지 않는다 —
// 그래서 `document.title`을 우리가 직접 갈아 끼우지 않으면 모든 문서가 탭에도
// 북마크에도 방문기록에도 똑같은 사이트 이름으로 남는다.
// og:*도 함께 갱신하지만, 링크를 펼쳐 보여 주는 쪽(X·Slack 등)은 JS를 돌리지
// 않으므로 그 값은 정적 스냅샷(/p/<name>/)이 담당한다. 여기 갱신은 브라우저
// 확장·인앱 브라우저처럼 실제 DOM을 읽는 소비자를 위한 것.
var SITE_TITLE = '';
function setPageMeta(title, desc){
    var site = SITE_TITLE || document.title;
    document.title = title ? (title + ' — ' + site) : site;
    var set = function(sel, val){
        var el = document.querySelector(sel);
        if(el && val){ el.setAttribute('content', val); }
    };
    set('meta[property="og:title"]', document.title);
    set('meta[name="twitter:title"]', document.title);
    if(desc){
        set('meta[property="og:description"]', desc);
        set('meta[name="twitter:description"]', desc);
    }
}

// 현재 라우트의 화면 이름 — 문서면 그 라벨(현지화), 특수 화면이면 그 화면 이름.
// 라벨 앞의 장식 글리프(✦·§·⤓ 등)는 탭 제목에선 소음이라 떼고 쓴다. 문서를
// 실제로 그린 뒤에는 fetchPage가 본문 h2로 더 정확히 덮어쓴다.
function routeTitle(path){
    var doc = DOC_BY_NAME[path];
    if(doc){ return String(labelFor(doc) || '').replace(/^[\s❖✦§·⤓\-–—•*#>:]+/, ''); }
    if(path.indexOf('folder:') === 0){ return safeDecode(path.substr(7)); }
    var screens = { cosmos: 'cosmosTitle', tags: 'tagsTitle', settings: 'settings',
                    'new': 'newPageHead', about: 'aboutTitle', liked: 'likedDocs',
                    graph: 'glTitle' };
    if(screens[path]){ return STR(screens[path]); }
    return '';   // 홈·검색은 사이트 이름 그대로
}

function route(){
    document.body.classList.remove('nav-open');   // close mobile drawer
    ROUTE_SEQ++;
    var h = location.hash;
    // 문서 링크는 #!이름 형식이다. 예전 일부 로그가 쓴 경로형 링크
    // (#work-log/2026/07/29/wl-…)는 마지막 조각이 문서 이름이면 그리로 보낸다.
    if(h && h.indexOf('#!') !== 0){
        var seg = safeDecode(h.substr(1)).split('/').pop();
        if(DOC_BY_NAME[seg]){ location.replace('#!' + seg); return; }
    }
    var path = !h ? '' : (h.indexOf('#!') === 0 ? h.substr(2) : h.substr(1));   // strip "#!"
    countPageview(path === 'search' ? '' : path);  // 홈·검색은 한 경로로 합친다
    setPageMeta(routeTitle(path), (KNOWLEDGE && KNOWLEDGE[path] || {}).summary);
    // Left the jumped Work Log page → restore the ⤓ icon to default.
    // (On the jump's own navigation, hash === target, so it stays active.)
    if(worklogJumpReturn !== null && h !== worklogJumpTarget){ clearWorklogJump(); }
    // Hide the "recent docs" module on the settings, tags and search screens.
    document.body.classList.toggle('settings-view', path === 'settings');
    document.body.classList.toggle('tags-view', path === 'tags');
    document.body.classList.toggle('about-view', path === 'about');
    // The unified search screen is both the landing page (empty hash)
    // and the destination of the masthead title link (#!search).
    var isSearch = !h || path === 'search';
    document.body.classList.toggle('search-view', isSearch);
    document.body.classList.toggle('folder-view', path.indexOf('folder:') === 0);
    document.body.classList.toggle('cosmos-view', path === 'cosmos');
    document.body.classList.toggle('newlist-view', path === 'new');
    document.body.classList.toggle('liked-view', path === 'liked');
    document.body.classList.toggle('graph-view', path === 'graph');
    // 그래프 스튜디오는 document/window에 리스너를 건다 — 화면을 떠날 때마다
    // 회수해야 하므로 라우팅마다 부른다(마운트 전이면 no-op).
    if(window.GraphLive){ GraphLive.unmount(); }
    // Work Log docs are dev journal: like tags, the "recent docs"
    // module stays out of them — Work Log 폴더 모아보기(folder:Work Log …)도 동일.
    var doc = DOC_BY_NAME[path];
    var wlFolder = path.indexOf('folder:') === 0
                && safeDecode(path.substr(7)).indexOf('Work Log') === 0;
    document.body.classList.toggle('worklog-view',
        !!(doc && doc.section.indexOf('Work Log') === 0) || wlFolder);
    CURRENT_DOC = null;   // cleared here; fetchPage sets it for real docs
    if(isSearch){ showSearch(); markActiveNav(null); return; }
    if(path === 'cosmos'){ showCosmos(); markActiveNav(null); return; }
    if(path === 'graph'){ showGraphLab(); markActiveNav(null); return; }
    if(path === 'tags'){ showTagIndex(); markActiveNav(null); }
    else if(path.indexOf('tag:') === 0){ showTag(safeDecode(path.substr(4))); markActiveNav(null); }
    else if(path.indexOf('folder:') === 0){ showFolder(safeDecode(path.substr(7))); markActiveNav(null); }
    else if(path === 'new'){ showNew(); markActiveNav(null); }
    else if(path === 'liked'){ showLiked(); markActiveNav(null); }
    else if(path === 'settings'){ openSettings(); markActiveNav(null); }
    else { fetchPage(path); markActiveNav(path); }
}

function toggleNav(){
    // Desktop: collapse/expand the sidebar column (default collapsed on first visit;
    // the choice is remembered per browser). Mobile: slide the drawer.
    if(window.matchMedia && window.matchMedia('(min-width: 801px)').matches){
        var on = document.body.classList.toggle('nav-collapsed');
        try{ localStorage.setItem('navCollapsed', on ? '1' : '0'); }catch(e){}
    } else {
        document.body.classList.toggle('nav-open');
    }
}

function toggleBranch(btn){
    btn.parentNode.classList.toggle('collapsed');
}

// Work Log는 날짜 트리(연/월/일)라 다 펴면 수십 줄이 쏟아져 나머지 대분류를
// 화면 밖으로 밀어낸다 — 읽으려고 편 것이 오히려 안 보이게 만든다. 그래서
// '모두 펼치기'는 이 가지를 **건드리지 않고 지나간다**(접지도, 펴지도 않음):
// 직접 열어 둔 상태면 그대로 남고, 최근 로그는 ⤓ 점프 버튼이 따로 담당한다.
function isWorklogBranch(li){
    var root = li.closest ? li.closest('.nav-branch[data-cat]') : null;
    var cat = (root && root.getAttribute('data-cat')) || '';
    return cat.indexOf('Work Log') === 0;
}

function setAllBranches(collapsed){
    // '모두 접기'에서도 최상위 대분류(data-cat)는 접지 않고 열어둔다 — 이 결과가
    // 기본 레이아웃(최상위 열림·하위 접힘)과 같다. '모두 펼치기'는 전부 편다.
    document.querySelectorAll('#navigation .nav-branch').forEach(function(li){
        if(!collapsed && isWorklogBranch(li)){ return; }   // 펼치기에선 Work Log 제외
        if(collapsed && li.hasAttribute('data-cat')){ li.classList.remove('collapsed'); return; }
        li.classList.toggle('collapsed', collapsed);
    });
}
function expandAll(){ setAllBranches(false); }
function collapseAll(){ setAllBranches(true); }

// The page we were on when the Work Log jump button was last pressed —
// null means "not currently jumped", so the next press is a fresh jump.
var worklogJumpReturn = null;
// The newest-log hash the jump opened. route() compares against it so
// that leaving the log by ANY means (not just a second press) reverts
// the ⤓ icon to its default state.
var worklogJumpTarget = null;
// Revert the jump icon (⤓) to its resting state and clear the flags.
function clearWorklogJump(){
    var btn = document.querySelector('#navigation .nav-jump');
    if(btn){
        btn.classList.remove('is-back');
        btn.title = STR('worklogRecent');
        btn.setAttribute('aria-label', STR('worklogRecent'));
    }
    worklogJumpReturn = null;
    worklogJumpTarget = null;
}
// Toggle the newest Work Log entry. First press: remember the current
// page, collapse every date, expand only the newest day's ancestor
// chain, reveal it, and open the doc. Press again while still on that
// log: collapse Work Log and return to the page we came from.
// (The list authors days chronologically, so the last <a> is newest.)
function jumpRecentWorklog(ev){
    if(ev){ ev.stopPropagation(); }   // don't toggle the branch
    var wl = document.querySelector('#navigation li.nav-branch[data-cat="Work Log"]');
    if(!wl){ return; }
    var links = wl.querySelectorAll('a[href^="#!"]');
    var last = links[links.length - 1];
    if(!last){ return; }
    var target = last.getAttribute('href');   // '#!<name>' — what route() expects
    var btn = document.querySelector('#navigation .nav-jump');
    var collapseAllWl = function(){
        wl.querySelectorAll('.nav-branch').forEach(function(li){ li.classList.add('collapsed'); });
    };
    // Second press on the newest log → collapse and go back.
    if(worklogJumpReturn !== null && location.hash === target){
        collapseAllWl();
        wl.classList.add('collapsed');
        var back = worklogJumpReturn;
        clearWorklogJump();
        location.hash = (back && back.charAt(0) === '#') ? back : '#!search';
        return;
    }
    // First press → remember where we are, then expand + open newest.
    worklogJumpReturn = location.hash;
    worklogJumpTarget = target;
    collapseAllWl();
    wl.classList.remove('collapsed');
    var el = last.parentNode;
    while(el && el !== wl){
        if(el.classList && el.classList.contains('nav-branch')){ el.classList.remove('collapsed'); }
        el = el.parentNode;
    }
    if(btn){ btn.classList.add('is-back'); btn.title = STR('worklogBack'); btn.setAttribute('aria-label', STR('worklogBack')); }
    last.scrollIntoView({ behavior: 'smooth', block: 'center' });
    location.hash = target;
}

// 첫 방문 자동 언어 — 저장된 값(개인·사이트 기본)이 없으면 브라우저 언어로
// 정한다: LANGS_READY에 있는 브라우저 언어면 그 언어, 아니면 영어(아래 본문 참조).
function detectLang(){
    // `?lang=en` — 링크 하나로 언어를 지정할 수 있어야 한다. 영어 스냅샷
    // (/p/en/<name>/)이 사라졌을 때 404가 이 형태로 SPA에 넘겨주고, 영어권
    // 독자에게 링크를 보낼 때도 쓴다. 브라우저 감지보다 우선, 저장된 설정보다는 뒤.
    try{
        var q = (location.search || '').match(/[?&]lang=([a-z]{2})\b/);
        if(q && LANGS_READY.indexOf(q[1]) !== -1){ return q[1]; }
    }catch(e){}
    // 브라우저 언어 → 준비된 언어로 매칭. 예전에는 "한국어냐 아니냐"로만 갈라
    // 비한국어를 전부 영어로 보냈다 — ja/zh 본문을 넣어도 자동으로는 영어가
    // 나가는 함정이었다. 이제 LANGS_READY에 있으면 그 언어로, 없으면 영어,
    // 영어도 없으면 한국어. (`zh-TW`·`zh-CN`은 둘 다 `zh`로 뭉쳐진다.)
    try{
        var nav = (navigator.language || '').toLowerCase().slice(0, 2);
        if(nav && nav !== 'ko' && LANGS_READY.indexOf(nav) !== -1){ return nav; }
        if(nav && nav !== 'ko' && LANGS_READY.indexOf('en') !== -1){ return 'en'; }
    }catch(e){}
    return 'ko';
}
// i18n에 언어 provider 등록 — effSettings는 같은 스크립트의 호이스팅 함수.
// 설정에서 고른 값이 항상 우선하고, 없을 때만 자동 감지가 채운다.
i18nSetLangProvider(function(){ return effSettings().lang || detectLang(); });

// ---- Boot ----
window.addEventListener('hashchange', route);
// Repo config is the global source; local (localStorage) tweaks win on top.
applyRepoConfig().then(applySettings);

App.data.loadList().then(function(tree){
        buildIndexes(tree);
        document.querySelector('#navigation').innerHTML =
            '<div class="nav-tools">'
          + '<button type="button" class="nav-tool" onclick="expandAll()"'
          +   ' title="' + STR('expandAllTitle') + '">'
          +   '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
          +     '<path d="m7 9 5-5 5 5"/><path d="m7 15 5 5 5-5"/>'
          +   '</svg>' + STR('expandAll') + '</button>'
          + '<button type="button" class="nav-tool" onclick="collapseAll()">'
          +   '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
          +     '<path d="m7 4 5 5 5-5"/><path d="m7 20 5-5 5 5"/>'
          +   '</svg>' + STR('collapseAll') + '</button>'
          + '</div>'
          // Pinned header: top-level route-only entries (e.g. ❖ Knowledge
          // Graph) stay fixed with the profile/tools; the tree below gets
          // its own scroll area (#nav-scroll) so scrolling never hides them.
          + renderNodes(tree.filter(function(n){ return n.route && !n.children; }), [])
          + '<div id="nav-scroll">'
          + renderNodes(tree.filter(function(n){ return !(n.route && !n.children); }), [])
          + '</div>';
        applyCategoryVisibility(effSettings().hiddenCats);   // nav now exists (사이트 기본 포함)
        document.querySelector('#more').innerHTML = renderMore();
        refreshRecentDocs();   // reorder by last-modified once dates load
        route();   // render the initial page once indexes exist
})

// Load the AI knowledge index (summaries·concepts·related). Non-blocking:
// if a doc is already shown when it arrives, inject its related block.
// The current language's index is preferred; missing → Korean fallback.
window.__loadKnowledge = loadConceptLabels().then(function(){
    return App.data.loadIndex(currentLang());
});
window.__loadKnowledge.then(function(idx){
    KNOWLEDGE = {};
    (idx.docs || []).forEach(function(d){ KNOWLEDGE[d.name] = d; });
    KNOWLEDGE_STATS = idx.stats || null;
    buildConceptIndex();
    injectRelations();
    injectRelated();
    injectCitedBy();   // 반드시 injectRelated 뒤 (related 가드 충돌 방지)
    hydrateAiMap();
    // Concepts now available — re-rank any in-progress search.
    var box = document.getElementById('search-input');
    if(box && box.value.trim()){ renderSearchResults(box.value); }
}).catch(function(){ KNOWLEDGE = {}; });

// ---- 내부 링크 팝오버 미리보기 ----
// 본문(#article)의 #!문서 링크에 hover하면 대상 문서의 제목·계층 경로·요약
// 카드를 띄운다. 데이터는 이미 로드된 KNOWLEDGE를 재사용하므로 추가 fetch 없음.
// hover가 있는 정밀 포인터에서만 발동 — 터치 기기는 탭=이동 그대로.
var PO_SHOW_DELAY = 300;
var PO_HIDE_DELAY = 80;   // 링크→카드 사이 8px 틈을 건널 시간
var poShowTimer = null, poHideTimer = null, poCard = null, poAnchor = null;

// #! 뒤가 순수 문서 이름인 링크만 대상 (tag:/folder: 등 콜론 라우트와
// 지금 보고 있는 문서 자신은 제외).
function poLinkTarget(a){
    var href = a.getAttribute('href') || '';
    if(href.slice(0, 2) !== '#!') return null;
    var name = safeDecode(href.slice(2));
    if(!name || name.indexOf(':') !== -1) return null;
    if(name === safeDecode(location.hash.slice(2))) return null;
    return name;
}

function poHide(){
    clearTimeout(poShowTimer); poShowTimer = null;
    clearTimeout(poHideTimer); poHideTimer = null;
    if(poCard){ poCard.remove(); poCard = null; }
    if(poAnchor){ poAnchor.removeAttribute('aria-describedby'); poAnchor = null; }
}

function poShow(a, name){
    var doc = KNOWLEDGE && KNOWLEDGE[name];
    if(!doc || !doc.summary) return;   // 인덱스 미도착·미등재 문서는 조용히 무발동
    poHide();
    var card = document.createElement('div');
    card.className = 'po-card';
    card.id = 'link-popover';
    card.setAttribute('role', 'tooltip');
    card.innerHTML =
        '<p class="po-title">' + escapeHtml(doc.title || name) + '</p>'
      + (doc.sectionL || doc.section ? '<p class="po-path">' + escapeHtml(doc.sectionL || doc.section) + '</p>' : '')
      + '<p class="po-sum">' + escapeHtml(doc.summary) + '</p>';
    document.body.appendChild(card);
    var r = a.getBoundingClientRect();
    var x = Math.max(12, Math.min(r.left, window.innerWidth - card.offsetWidth - 12));
    var y = r.bottom + 8;
    if(y + card.offsetHeight > window.innerHeight - 12){ y = r.top - card.offsetHeight - 8; }
    card.style.left = x + 'px';
    card.style.top = Math.max(12, y) + 'px';
    a.setAttribute('aria-describedby', 'link-popover');
    // 커서가 카드 위에 머무는 동안 유지, 떠나면 닫는다(카드 안에 링크 없음 — 중첩 없음).
    card.addEventListener('mouseenter', function(){ clearTimeout(poHideTimer); });
    card.addEventListener('mouseleave', poHide);
    poCard = card; poAnchor = a;
}

function poScheduleHide(){
    clearTimeout(poShowTimer); poShowTimer = null;
    clearTimeout(poHideTimer);
    poHideTimer = setTimeout(poHide, PO_HIDE_DELAY);
}

(function initLinkPopover(){
    if(!(window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches)) return;
    var art = document.getElementById('article');
    if(!art || !art.addEventListener) return;
    function linkOf(ev){
        var el = ev.target;
        return (el && el.closest) ? el.closest('a[href^="#!"]') : null;
    }
    art.addEventListener('mouseover', function(ev){
        var a = linkOf(ev);
        if(!a) return;
        clearTimeout(poHideTimer); poHideTimer = null;
        if(poAnchor === a && poCard) return;
        var name = poLinkTarget(a);
        if(!name) return;
        clearTimeout(poShowTimer);
        poShowTimer = setTimeout(function(){ poShow(a, name); }, PO_SHOW_DELAY);
    });
    art.addEventListener('mouseout', function(ev){
        if(!linkOf(ev)) return;
        var to = ev.relatedTarget;
        if(to && poCard && poCard.contains(to)) return;
        poScheduleHide();
    });
    // 키보드 접근성: 포커스로도 열리고, 포커스가 떠나면 닫힌다.
    art.addEventListener('focusin', function(ev){
        var a = linkOf(ev);
        if(!a) return;
        var name = poLinkTarget(a);
        if(name){ poShow(a, name); }
    });
    art.addEventListener('focusout', poScheduleHide);
    // 화면이 움직이면 좌표가 낡으므로 재배치 대신 닫는다 (반응형·단순성).
    window.addEventListener('scroll', poHide, { passive: true });
    window.addEventListener('resize', poHide);
    window.addEventListener('orientationchange', poHide);
    window.addEventListener('hashchange', poHide);
    document.addEventListener('keydown', function(ev){ if(ev.key === 'Escape') poHide(); });
    document.addEventListener('click', poHide);
})();
