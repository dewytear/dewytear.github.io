// music.js — 배경 음악(YouTube IFrame) — index.html에서 추출한 모듈 (동작 불변 이동).
// 클래식 스크립트: 최상위 선언은 전역(window) 공유. 로드 순서는 index.html 참조.
// Accept a YouTube URL (watch / youtu.be / embed / shorts) or a raw
// 11-char video id; return the id, or '' if it doesn't look like one.
function parseYouTubeId(input){
    input = (input || '').trim();
    if(!input){ return ''; }
    var m = input.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|v\/|shorts\/))([A-Za-z0-9_-]{11})/);
    if(m){ return m[1]; }
    if(/^[A-Za-z0-9_-]{11}$/.test(input)){ return input; }
    return '';
}

// Accept a playlist URL (youtube.com or music.youtube.com) or a raw list
// id; return the id, or '' when the input isn't a playlist. Checked before
// parseYouTubeId, since a watch URL can carry both v= and list=.
function parseYouTubeList(input){
    input = (input || '').trim();
    if(!input){ return ''; }
    var m = input.match(/[?&]list=([A-Za-z0-9_-]{12,})/);
    if(m){ return m[1]; }
    if(/^(?:PL|OL|RD|UU|LL|FL)[A-Za-z0-9_-]{10,}$/.test(input)){ return input; }
    return '';
}

// 재생 중 제목을 채운다. 칸보다 길면 잘라 두지 않고 천천히 흘린다.
//
// 칸 너비는 min(46vw, 260px)라 한글 스무 자 남짓에서 넘친다. 예전엔 넘친 뒷부분이
// 그냥 잘렸다(2026-11-30 지적). 넘칠 때만 같은 글을 한 벌 더 이어 붙여 끊김 없이
// 돌린다 — 한 바퀴의 처음에 잠깐 멈춰 제목 첫머리를 읽을 틈을 준다. 짧은 제목은
// 예전 그대로 가만히 있다. 움직임 줄이기를 켠 사용자에게는 흘리지 않고 말줄임표로 둔다.
var MUSIC_TITLE_GAP = 56;     // 한 벌과 다음 벌 사이 간격(px)
var MUSIC_TITLE_SPEED = 26;   // 흐르는 속도(px/s) — 낮은 존재감을 위해 느리게
function layoutMusicTitle(el, text){
    if(!el){ return; }
    if(typeof text === 'string'){ el.setAttribute('data-title', text); }
    var t = el.getAttribute('data-title') || '';
    el.classList.remove('marquee');
    el.style.removeProperty('--mt-shift');
    el.style.removeProperty('--mt-dur');
    el.textContent = '';
    if(!t){ return; }
    var run = document.createElement('span');
    run.className = 'mt-run';
    var one = document.createElement('span');
    one.className = 'mt-text';
    one.textContent = t;
    run.appendChild(one);
    el.appendChild(run);
    // 넘치기 전의 칸은 글을 말줄임표로 줄여 두므로 보이는 너비가 아니라 글의 실제 너비로 잰다.
    var full = one.scrollWidth;
    var over = full - el.clientWidth;
    var still = false;
    try{ still = window.matchMedia('(prefers-reduced-motion: reduce)').matches; }catch(e){}
    if(over <= 1 || still){ return; }
    var two = one.cloneNode(true);
    run.appendChild(two);
    var shift = full + MUSIC_TITLE_GAP;
    el.style.setProperty('--mt-shift', (-shift) + 'px');
    el.style.setProperty('--mt-dur', Math.max(8, shift / MUSIC_TITLE_SPEED).toFixed(1) + 's');
    el.classList.add('marquee');
}

// ---- Floating background music (YouTube IFrame API) ----
(function(){
    // Site default: a single video. A personal pick in settings may be
    // either a playlist or a single video — exactly one of LIST_ID/VIDEO_ID
    // is set at any time.
    var DEFAULT_ID = 'AYipm0EnLos';   // config.json defaults.music와 같은 곡
    function resolvePick(){
        var raw = '';
        try{ raw = (effSettings().music) || ''; }catch(e){}
        var list = parseYouTubeList(raw);
        if(list){ return { list: list, id: '' }; }
        var id = parseYouTubeId(raw);
        if(id){ return { list: '', id: id }; }
        return { list: '', id: DEFAULT_ID };
    }
    var pick = resolvePick();
    var LIST_ID = pick.list, VIDEO_ID = pick.id;
    function trackUrl(){
        return LIST_ID ? ('https://music.youtube.com/playlist?list=' + LIST_ID)
                       : ('https://www.youtube.com/watch?v=' + VIDEO_ID);
    }
    var VIDEO_URL = trackUrl();
    var player, ready = false, playing = false, wantPlay = false, failed = false;
    var btn = document.getElementById('music-btn');
    var titleEl = document.getElementById('music-title');
    var titleTimer = null;

    // If the API never loads (offline / blocked by an ad- or tracker
    // blocker), tell the user instead of leaving a dead button.
    var apiTimer = setTimeout(function(){
        if(!player){ fail(STR('musicFail')); }
    }, 6000);

    var tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    tag.onerror = function(){ fail(STR('musicFail')); };
    document.head.appendChild(tag);

    window.onYouTubeIframeAPIReady = function(){
        clearTimeout(apiTimer);
        var vars = { autoplay: 0, controls: 0, loop: 1, playsinline: 1,
                     origin: location.origin };
        // A playlist loops through listType/list; a single video needs its
        // own id repeated in `playlist` for loop:1 to have any effect.
        if(LIST_ID){ vars.listType = 'playlist'; vars.list = LIST_ID; }
        else{ vars.playlist = VIDEO_ID; }
        player = new YT.Player('yt-music', {
            // Real (off-screen) size — Safari refuses playback on a
            // zero-size/hidden media element even after a user tap.
            height: '200', width: '200',
            videoId: LIST_ID ? undefined : VIDEO_ID,
            playerVars: vars,
            events: {
                onReady: function(){
                    ready = true;
                    try{ player.setVolume(35); }catch(e){}
                    // Fallback for a tap that arrived before the player
                    // object even existed (see toggleMusic).
                    if(wantPlay){ start(); }
                },
                onStateChange: function(e){
                    playing = (e.data === YT.PlayerState.PLAYING);
                    if(playing){ failed = false; }
                    render();
                },
                onError: function(){
                    // 2=bad id · 5=HTML5 error · 100=removed ·
                    // 101/150=embedding disabled by the uploader.
                    fail(STR('musicEmbed'));
                }
            }
        });
    };
    function start(){
        try{ player.playVideo(); player.setVolume(35); }catch(e){}
    }
    function fail(msg){
        failed = true; playing = false; wantPlay = false;
        if(btn){
            btn.classList.remove('playing'); btn.classList.add('idle', 'blocked');
            btn.title = STR('musicBlockedTitle');
            btn.setAttribute('aria-label', btn.title);
        }
        showMusicNote();
        if(titleEl){ clearTimeout(titleTimer); titleEl.classList.remove('show'); }
        try{ console.warn('[music] ' + msg); }catch(e){}
    }
    // A one-time bubble explaining the block (usually Safari's tracker
    // prevention on youtube.com) and pointing to the YouTube fallback.
    function showMusicNote(){
        if(document.getElementById('music-note')){ return; }
        var n = document.createElement('div');
        n.id = 'music-note';
        n.innerHTML = STR('musicNotice')
                    + '<button type="button" class="mn-x" aria-label="' + STR('musicNoteClose') + '">&#x2715;</button>';
        n.querySelector('.mn-x').addEventListener('click', function(){ n.remove(); });
        document.body.appendChild(n);
        void n.offsetWidth;
        n.classList.add('show');
        setTimeout(function(){ if(n.parentNode){ n.classList.remove('show'); } }, 9000);
        setTimeout(function(){ if(n.parentNode){ n.remove(); } }, 9400);
    }
    // Now-playing title. getVideoData() can still be empty for a beat after
    // the PLAYING event (and after a playlist advances), so a miss retries a
    // few times instead of settling on a blank line.
    function trackTitle(){
        try{
            var d = player && player.getVideoData && player.getVideoData();
            return (d && d.title) ? String(d.title) : '';
        }catch(e){ return ''; }
    }
    var titleResize = null;
    window.addEventListener('resize', function(){
        if(!titleEl || !titleEl.classList.contains('show')){ return; }
        clearTimeout(titleResize);
        titleResize = setTimeout(function(){ layoutMusicTitle(titleEl); }, 200);
    });
    function renderTitle(tries){
        if(!titleEl){ return; }
        clearTimeout(titleTimer);
        if(!playing || failed){ titleEl.classList.remove('show'); return; }
        var t = trackTitle();
        if(t){
            layoutMusicTitle(titleEl, t);
            titleEl.classList.add('show');
            return;
        }
        if((tries || 0) < 6){
            titleTimer = setTimeout(function(){ renderTitle((tries || 0) + 1); }, 400);
        }
    }
    function render(){
        if(!btn || failed){ return; }
        btn.classList.toggle('playing', playing);
        btn.classList.toggle('idle', !playing);
        // 라벨은 STRINGS에서 — 하드코딩 한글이 있던 자리라 영어·일본어 모드에서도
        // 한국어가 떴다(2026-07-28). 재생/정지 두 상태 모두 키가 필요하다.
        var S = (typeof STR === 'function') ? STR : function(k){ return k; };
        btn.setAttribute('aria-label', playing ? S('musicAriaStop') : S('musicAria'));
        btn.setAttribute('aria-pressed', playing ? 'true' : 'false');
        btn.title = playing ? S('musicTitleStop') : S('musicTitle');
        renderTitle(0);
    }
    window.toggleMusic = function(){
        // Blocked (e.g. Safari tracker prevention): open the track on
        // YouTube directly — this tap is a user gesture, so it's allowed.
        if(failed){
            var note = document.getElementById('music-note');
            if(note){ note.remove(); }
            window.open(VIDEO_URL, '_blank', 'noopener');
            return;
        }
        // Player object not created yet (API script still loading):
        // remember the intent; onReady will honour it.
        if(!player){
            wantPlay = true;
            if(btn){ btn.classList.add('playing'); btn.classList.remove('idle'); }
            return;
        }
        failed = false;
        if(playing){ player.pauseVideo(); wantPlay = false; }
        else{
            // Call playVideo() synchronously inside the user gesture. The
            // YT API queues commands issued before onReady, so playback
            // starts with sound instead of being deferred to a
            // non-gesture callback (which browsers block).
            start();
        }
    };
    // Settings can swap the track (a playlist or single-video link/id).
    // Apply live when the player exists; otherwise it takes effect on the
    // next load (resolvePick reads the saved setting at init).
    window.setMusicVideo = function(raw){
        var next = { list: parseYouTubeList(raw || ''), id: '' };
        if(!next.list){ next.id = parseYouTubeId(raw || ''); }
        if(!next.list && !next.id){ next.id = DEFAULT_ID; }
        if(next.list === LIST_ID && next.id === VIDEO_ID){ return; }
        LIST_ID = next.list; VIDEO_ID = next.id;
        VIDEO_URL = trackUrl();
        if(player){
            try{
                if(LIST_ID && player.cuePlaylist){
                    player.cuePlaylist({ listType: 'playlist', list: LIST_ID });
                }else if(VIDEO_ID && player.cueVideoById){
                    player.cueVideoById(VIDEO_ID);
                }
                failed = false;
                if(btn){ btn.classList.remove('blocked'); }
            }catch(e){}
        }
    };
})();
