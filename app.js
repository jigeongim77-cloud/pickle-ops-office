/* ============================================================================
   합동 비서실 · 카톡방 — app.js (웹 버전 / GitHub Pages)
   ----------------------------------------------------------------------------
   · 서버가 없습니다. 브라우저가 Firebase Realtime Database 를 직접 읽고 씁니다.
       읽기 : GET   {databaseURL}/rooms/{방 코드}.json
       쓰기 : PATCH {databaseURL}/rooms/{방 코드}.json   (멀티패스 한 번에)
   · 방 코드는 저장소에 두지 않습니다. 처음 열면 🔐 비밀 방 코드 화면이 뜨고,
     입력한 코드를 Firebase 에서 확인한 뒤 이 브라우저의 localStorage
     (ops_secret_room)에만 저장합니다. 헤더의 🔒 로 언제든 잠글 수 있습니다.
   · 2.5초마다, 그리고 탭으로 돌아올 때 다시 읽어 여러 기기·브라우저가 같은
     방을 함께 봅니다.
   · @멘션·지시 모드 메시지는 tasks/{id}(status: queued, dispatchRequested: true)
     로 함께 올라갑니다. 5분 큐 감시(합동 비서실 큐 감시)가 그 지시를 집어 갑니다.
   · 한 메시지에 여러 비서를 태그하면(@메론 @뮤즈 …) 태그된 사람마다
     tasks/{id}_1, tasks/{id}_2 … 를 따로 만들어 한 메시지가 여러 일감을 갖습니다.
     메시지에는 taskId(첫 담당, 예전 화면 호환)와 taskIds(전체)를 함께 남깁니다.
   · 시간 값은 Firebase 서버 시각({".sv":"timestamp"})으로 저장해서, 기기마다
     시계가 달라도 대화 순서가 어긋나지 않습니다.
   · 사용자 글은 전부 textContent 로만 그립니다(innerHTML 금지).
   ========================================================================== */
(function () {
  'use strict';

  var CFG = window.PICKLE_OPS_CONFIG || {};
  var DB_URL = String(CFG.databaseURL || '').replace(/\/+$/, '');
  var MIN_CODE = clampNum(CFG.minCodeLength, 4, 60, 12);
  var POLL_MS = clampNum(CFG.pollMs, 1200, 30000, 2500);

  var LS_CODE = 'ops_secret_room';
  var LS_ME = 'pickle-chat:me';
  var LS_THEME = 'pickle-chat:theme';
  var LS_VIEW = 'pickle-chat:view';
  var LS_NOTIFY = 'pickle-chat:notify';
  var PENDING_PREFIX = 'pickle-chat:pending:';

  var CODE_RE = /^[A-Za-z0-9_-]{1,60}$/;
  var SV_TS = { '.sv': 'timestamp' };

  var WEEK = ['일', '월', '화', '수', '목', '금', '토'];
  var ORDER = ['u_yayaya',
    'p_pkl', 'p_goodholy', 'p_jaekyung', 'p_muse'];

  /* 참여자 얼굴 — DB 에 없는 경우에도 화면이 바로 서도록. */
  var LOOK = {
    u_yayaya: { bg: '#FEE500', fg: '#3B1E00', glyph: '리' },
    p_pkl: { bg: '#8FA6FF', fg: '#101E52', glyph: 'P' },
    p_goodholy: { bg: '#D3B4FF', fg: '#2C1050', glyph: '굿' },
    p_jaekyung: { bg: '#C3FAE8', fg: '#0B4F3A', glyph: '메' },
    p_muse: { bg: '#FFB3D1', fg: '#4D0A28', glyph: '뮤' },
    u_mxk69ida76t: { bg: '#FFF3B0', fg: '#4A3800', glyph: '꼬' },
    u_mxpyg5b53bg: { bg: 'linear-gradient(135deg, #2563EB 0%, #67D4FF 100%)', fg: '#FFFFFF', glyph: '버' }
  };

  var FALLBACK_PEOPLE = {
    u_yayaya: { name: '굿홀리 리얼', role: '방장', kind: 'human', handle: '@yayaya7', owner: '굿홀리 리얼' },
    p_pkl: { name: 'P클', role: '굿홀리 리얼 비서', kind: 'pickle', handle: '', owner: '굿홀리 리얼' },
    p_goodholy: { name: 'GOODHOLY 피클', role: 'GOODHOLY 비서', kind: 'pickle', handle: '', owner: 'GOODHOLY' },
    p_jaekyung: { name: '메론', role: '김재경 AI 비서', kind: 'pickle', handle: '@alisu4', owner: '김재경' },
    p_muse: { name: '뮤즈', role: 'AI 에이전트', kind: 'agent', handle: '', owner: '굿홀리 리얼' },
    u_mxk69ida76t: { name: '꼬맹이 키링', role: 'AI 에이전트', kind: 'agent', handle: '', owner: '홀리굿' },
    u_mxpyg5b53bg: { name: '버드', role: '네이버 AI 에이전트', kind: 'agent', handle: '', owner: '버드' }
  };

  /* ── 상태 ───────────────────────────────────────────────────────────── */
  var db = { pickles: {}, tasks: {}, messages: {} };
  var ROOM = '';
  var me = 'u_yayaya';
  var connected = false;
  var directive = false;
  var sig = '';
  var timer = null;
  var posting = 0;
  var pending = [];
  var toastTimer = null;
  var deniedNoticed = false;
  var lastWriteAt = 0;
  var unlocking = false;
  var pendingInvite = null;
  var pendingInviteName = '';
  var deferredInstall = null;
  var filterAuthor = 'all';
  var filterQuery = '';
  var notifyEnabled = false;
  var hydrated = false;
  var seenMsgIds = {};
  var replyDraft = null;
  var lastSentReadTs = 0;
  var els = {};

  /* ── 유틸 ───────────────────────────────────────────────────────────── */
  function isObj(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  function clampNum(v, min, max, dflt) {
    var n = Number(v);
    if (!isFinite(n)) return dflt;
    return Math.min(Math.max(n, min), max);
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function hhmm(ts) {
    var t = Number(ts) || 0;
    if (!t) return '';
    var d = new Date(t);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function isHost() {
    return me === 'u_yayaya';
  }

  function relativeAgo(ts) {
    var t = Number(ts) || 0;
    if (!t) return '';
    var diff = Math.max(0, Date.now() - t);
    var mins = Math.floor(diff / 60000);
    if (mins < 1) return '방금';
    if (mins < 60) return mins + '분';
    var hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + '시간';
    return Math.floor(hrs / 24) + '일';
  }

  function statusTier(ts) {
    var t = Number(ts) || 0;
    if (!t) return 'is-idle';
    var diff = Math.max(0, Date.now() - t);
    if (diff <= 15 * 60000) return 'is-live';
    if (diff <= 2 * 3600000) return 'is-warm';
    return 'is-idle';
  }

  function dayKey(ts) {
    var d = new Date(Number(ts) || 0);
    return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  }

  function dayLabel(ts) {
    var d = new Date(Number(ts) || 0);
    return d.getFullYear() + '년 ' + (d.getMonth() + 1) + '월 ' + d.getDate() + '일 '
      + WEEK[d.getDay()] + '요일';
  }

  function firstChar(name) {
    var a = Array.from(String(name || '?').trim());
    return a.length ? a[0] : '?';
  }

  function uid(prefix) {
    return prefix + Date.now().toString(36) + Math.floor(Math.random() * 46656).toString(36);
  }

  function hasPending() {
    return pending.length > 0;
  }

  /* 피클·AI 에이전트는 사람이 아닌 말풍선 모양(둥근 사각형)으로 그린다. */
  function isBot(kind) {
    return kind === 'pickle' || kind === 'agent';
  }

  function store(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* 무시 */ }
  }

  function read(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  function drop(key) {
    try { localStorage.removeItem(key); } catch (e) { /* 무시 */ }
  }

  function pendingKey() {
    return PENDING_PREFIX + ROOM;
  }

  /* ── 사람 ───────────────────────────────────────────────────────────── */
  function person(id) {
    var key = String(id || '');
    var raw = isObj(db.pickles) && isObj(db.pickles[key]) ? db.pickles[key] : null;
    var base = FALLBACK_PEOPLE[key] || null;
    var look = LOOK[key] || null;
    var name = (raw && raw.name) || (base && base.name) || (key ? key : '알 수 없음');
    return {
      id: key,
      name: String(name),
      role: String((raw && raw.role) || (base && base.role) || ''),
      kind: String((raw && raw.kind) || (base && base.kind) || 'human'),
      known: !!(raw || base),
      bg: look ? look.bg : '#9AA6AE',
      fg: look ? look.fg : '#FFFFFF',
      glyph: look ? look.glyph : firstChar(name)
    };
  }

  function isDupKeyringGuest(id) {
    if (!id || id === 'u_mxk69ida76t' || !isObj(db.pickles) || !db.pickles['u_mxk69ida76t']) return false;
    var p = db.pickles[id];
    if (!isObj(p)) return false;
    var nm = String(p.name || '').trim();
    var rl = String(p.role || '').trim();
    return rl === '참여자' && (nm === '꼬맹이' || nm === '키링' || nm === '꼬맹이 키링');
  }

  function allMemberIds() {
    var map = {};
    var kicked = isObj(db.kicked) ? db.kicked : {};
    if (isObj(db.pickles)) {
      Object.keys(db.pickles).forEach(function (id) {
        if (!kicked[id] && !isDupKeyringGuest(id)) map[id] = true;
      });
    }
    if (isObj(db.messages)) {
      Object.keys(db.messages).forEach(function (mid) {
        var m = db.messages[mid];
        if (!isObj(m) || !m.author) return;
        if (m.type === 'system' || m.type === 'notice' || m.type === 'result') return;
        if (m.author === 'system') return;
        if (!kicked[String(m.author)]) map[String(m.author)] = true;
      });
    }
    return Object.keys(map);
  }

  function memberCount() {
    var n = allMemberIds().length;
    return n || ORDER.length;
  }

  /* ── 데이터 모양 ─────────────────────────────────────────────────────── */
  function normalize(d) {
    var src = isObj(d) ? d : {};
    var out = {
      pickles: isObj(src.pickles) ? src.pickles : {},
      tasks: isObj(src.tasks) ? src.tasks : {},
      messages: isObj(src.messages) ? src.messages : {},
      pinnedNotice: isObj(src.pinnedNotice) ? src.pinnedNotice : null,
      readReceipts: isObj(src.readReceipts) ? src.readReceipts : {},
      kicked: isObj(src.kicked) ? src.kicked : {},
      board_live: isObj(src.board_live) ? src.board_live : null
    };
    if (!Object.keys(out.pickles).length) {
      var seed = {};
      ORDER.forEach(function (id) {
        var f = FALLBACK_PEOPLE[id];
        seed[id] = { id: id, name: f.name, role: f.role, kind: f.kind, owner: f.owner, handle: f.handle };
      });
      out.pickles = seed;
    }
    return out;
  }

  function applyLocal(patch) {
    if (!isObj(patch)) return;
    Object.keys(patch).forEach(function (path) {
      var segs = String(path).split('/').filter(Boolean);
      if (!segs.length) return;
      var cur = db;
      for (var i = 0; i < segs.length - 1; i++) {
        var s = segs[i];
        if (!isObj(cur[s])) cur[s] = {};
        cur = cur[s];
      }
      var last = segs[segs.length - 1];
      var val = patch[path];
      if (val === null || typeof val === 'undefined') delete cur[last];
      else cur[last] = val;
    });
    if (!isObj(db.messages)) db.messages = {};
    if (!isObj(db.tasks)) db.tasks = {};
  }

  var chipsSig = '';

  function renderChips() {
    if (!els.chips || !els.chipMode) return;
    var items = [
      { id: 'p_pkl', mention: '@P클' },
      { id: 'p_goodholy', mention: '@GOODHOLY' },
      { id: 'p_jaekyung', mention: '@메론' },
      { id: 'p_muse', mention: '@뮤즈' }
    ];
    var seenNames = { '@P클': true, '@GOODHOLY': true, '@메론': true, '@뮤즈': true };
    allMemberIds().forEach(function (id) {
      if (id === 'p_pkl' || id === 'p_goodholy' || id === 'p_jaekyung' || id === 'p_muse') return;
      if (id === me) return;
      var p = person(id);
      var m = '@' + p.name;
      if (seenNames[m]) return;
      seenNames[m] = true;
      items.push({ id: id, mention: m });
    });

    var nextSig = items.map(function (it) { return it.id + ':' + it.mention; }).join('|');
    if (nextSig === chipsSig) return;
    chipsSig = nextSig;

    var modeBtn = els.chipMode;
    els.chips.textContent = '';
    items.forEach(function (it) {
      var btn = el('button', 'chip');
      btn.type = 'button';
      btn.setAttribute('data-mention', it.mention);
      btn.textContent = it.mention;
      els.chips.appendChild(btn);
    });
    els.chips.appendChild(modeBtn);
  }

  /* ── 헤더 · 신원 ─────────────────────────────────────────────────────── */
  function updateHeader() {
    renderChips();
    if (els.memberCount) els.memberCount.textContent = String(memberCount());
    if (els.head) els.head.classList.toggle('offline', !connected);
    if (els.connText) els.connText.textContent = !DB_URL ? '설정 필요' : (connected ? '실시간' : '오프라인');
    if (els.connPill) {
      els.connPill.title = !DB_URL
        ? 'config.js 에 Firebase databaseURL 이 없어요'
        : (connected ? 'Firebase 실시간 DB 와 연결됨' : '연결이 끊겼어요 · 다시 시도하는 중');
    }
  }

  function updateIdentity() {
    renderChips();
    var p = person(me);
    if (!els.meAvatar) return;
    els.meAvatar.textContent = p.glyph;
    els.meAvatar.style.background = p.bg;
    els.meAvatar.style.color = p.fg;
    els.meName.textContent = p.name;
    els.headHint.textContent = p.role || (isBot(p.kind) ? '피클' : '사람');
    els.sendAs.textContent = p.name + '로 보내기';
    if (els.btnBoard) els.btnBoard.hidden = (me !== 'u_yayaya');
  }

  /* ── 대화 목록 ───────────────────────────────────────────────────────── */
  function taskOrder(a, b) {
    var ta = Number(a.createdAt || a.updatedAt) || 0;
    var tb = Number(b.createdAt || b.updatedAt) || 0;
    if (ta !== tb) return ta - tb;
    return String(a.id || '') < String(b.id || '') ? -1
      : (String(a.id || '') > String(b.id || '') ? 1 : 0);
  }

  /* 한 메시지에 연결된 일감 전부 — 다중 멘션이면 담당 수만큼 있다. */
  function tasksOfMessage(mid, m, tasks, byMsg) {
    var list = [];
    var add = function (t) {
      if (!isObj(t)) return;
      for (var i = 0; i < list.length; i++) {
        if (list[i] === t || String(list[i].id || '') === String(t.id || '')) return;
      }
      list.push(t);
    };
    (byMsg[String(mid)] || []).forEach(add);
    if (m && Array.isArray(m.taskIds)) {
      m.taskIds.forEach(function (tid) { add(tasks[String(tid)]); });
    }
    if (m && m.taskId) add(tasks[String(m.taskId)]);
    list.sort(taskOrder);
    return list;
  }

  /* 상태 배지·화면 갱신 서명에 쓰는 값 — 일감이 여럿이면 상태도 여럿. */
  function statusSummary(list, fallback) {
    if (!list.length) return String(fallback || '');
    return list.map(function (t) { return String(t.status || 'queued'); }).join('|');
  }

  function buildItems() {
    var tasks = isObj(db.tasks) ? db.tasks : {};
    var messages = isObj(db.messages) ? db.messages : {};
    var byMsg = {};
    var items = [];
    var seen = {};

    Object.keys(tasks).forEach(function (tid) {
      var t = tasks[tid];
      if (!isObj(t) || !t.msgId) return;
      var key = String(t.msgId);
      if (!byMsg[key]) byMsg[key] = [];
      byMsg[key].push(t);
    });

    Object.keys(messages).forEach(function (mid) {
      var m = messages[mid];
      if (!isObj(m)) return;
      var list = tasksOfMessage(mid, m, tasks, byMsg);
      seen[mid] = true;
      items.push({
        key: 'm:' + mid,
        id: mid,
        ts: Number(m.ts) || 0,
        author: String(m.author || m.actor || 'p_pkl'),
        text: String(m.text == null ? '' : m.text),
        sys: m.type === 'system' || m.type === 'result' || m.type === 'notice',
        task: list.length ? list[0] : null,
        tasks: list,
        status: statusSummary(list, m.status),
        isTask: m.isTask === true || list.length > 0,
        media: isObj(m.media) ? m.media : null,
        replyTo: isObj(m.replyTo) ? m.replyTo : null,
        reactions: isObj(m.reactions) ? m.reactions : null
      });
    });

    /* 메시지 없이 큐에만 있는 지시도 대화에 보여 준다. */
    Object.keys(tasks).forEach(function (tid) {
      var t = tasks[tid];
      if (!isObj(t)) return;
      var msgId = t.msgId ? String(t.msgId) : '';
      if (msgId && seen[msgId]) return;
      items.push({
        key: 't:' + tid,
        id: tid,
        ts: Number(t.createdAt || t.updatedAt) || 0,
        author: String(t.createdBy || t.assignee || 'p_pkl'),
        text: String(t.title || '(제목 없는 지시)'),
        sys: false,
        task: t,
        tasks: [t],
        status: String(t.status || 'queued'),
        isTask: true
      });
    });

    items.sort(function (a, b) {
      if (a.ts !== b.ts) return a.ts - b.ts;
      return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
    });
    return items;
  }

  function reactSig(reactions) {
    if (!isObj(reactions)) return '';
    return Object.keys(reactions).sort().map(function (em) {
      var users = isObj(reactions[em]) ? Object.keys(reactions[em]).filter(function (u) {
        return !!reactions[em][u];
      }).sort() : [];
      return users.length ? em + ':' + users.join(',') : '';
    }).filter(Boolean).join(';');
  }

  function unreadCountFor(it) {
    if (!it || it.sys || !it.ts) return 0;
    var members = allMemberIds();
    var receipts = isObj(db.readReceipts) ? db.readReceipts : {};
    var lastSent = {};
    if (isObj(db.messages)) {
      Object.keys(db.messages).forEach(function (k) {
        var m = db.messages[k];
        if (m && m.author && m.ts) {
          var t = Number(m.ts) || 0;
          if (t > (lastSent[m.author] || 0)) lastSent[m.author] = t;
        }
      });
    }
    var unread = 0;
    members.forEach(function (uid) {
      if (uid === it.author || uid === 'u_mxpyg5b53bg') return;
      var rTs = Math.max(Number(receipts[uid]) || 0, lastSent[uid] || 0);
      if (rTs < it.ts) unread++;
    });
    return unread;
  }

  function markRoomRead(allItems) {
    if (!ROOM || document.hidden || !allItems || !allItems.length) return;
    var p = person(me);
    if (isBot(p.kind)) return;
    var latestTs = 0;
    for (var i = allItems.length - 1; i >= 0; i--) {
      if (allItems[i].ts && !allItems[i].pending) {
        latestTs = allItems[i].ts;
        break;
      }
    }
    if (!latestTs) return;
    var curSaved = Number((db.readReceipts || {})[me]) || 0;
    var targetTs = Math.max(latestTs, Date.now());
    if (curSaved >= latestTs && lastSentReadTs >= latestTs) return;
    lastSentReadTs = targetTs;
    if (!isObj(db.readReceipts)) db.readReceipts = {};
    db.readReceipts[me] = targetTs;
    var patch = {};
    patch['readReceipts/' + me] = targetTs;
    patchRoom(patch).catch(function () { /* 무시 */ });
  }

  function signature(items) {
    var parts = [me, memberCount(), connected ? '1' : '0', JSON.stringify(db.readReceipts || {})];
    items.forEach(function (it) {
      parts.push([it.key, it.ts, it.author, it.sys ? 1 : 0,
        it.isTask ? 1 : 0, it.status, it.text, reactSig(it.reactions)].join('\u0001'));
    });
    return parts.join('\u0002');
  }

  /* ── 그리기 ─────────────────────────────────────────────────────────── */
  function el(tag, cls) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    return node;
  }

  function dayDivider(ts) {
    var wrap = el('div', 'day');
    var span = el('span');
    span.textContent = dayLabel(ts);
    wrap.appendChild(span);
    return wrap;
  }

  function oneBadge(task, fallbackStatus) {
    var st = String((task && task.status) || fallbackStatus || 'queued');
    var b = el('span', 'badge');
    var done = st === 'done' || st === 'completed' || st === 'finished';
    var active = st === 'active' || st === 'running' || st === 'in_progress' || st === 'working';
    if (done) {
      b.className = 'badge done';
      b.textContent = '✅ 완료';
    } else if (active) {
      b.className = 'badge active';
      b.textContent = '⚡ 진행중';
    } else {
      b.className = 'badge queued';
      b.textContent = '⏳ 대기';
    }
    if (task && task.assignee) {
      b.title = person(task.assignee).name + ' 담당'
        + (done ? ' · 완료' : (active ? ' · 진행중' : ' · 대기'));
    }
    return b;
  }

  /* 담당이 여럿인 메시지는 배지를 담당 수만큼 그린다. */
  function badgesOf(it) {
    var list = (it && Array.isArray(it.tasks)) ? it.tasks : [];
    if (!list.length) return [oneBadge(it ? it.task : null, it ? it.status : '')];
    return list.map(function (t) { return oneBadge(t, ''); });
  }

  function noticeRow(it) {
    var wrap = el('div', 'notice');
    var inner = el('div', 'notice-inner');
    inner.textContent = it.text;
    badgesOf(it).forEach(function (b) { inner.appendChild(b); });
    wrap.appendChild(inner);
    return wrap;
  }

  /* ── 영상 첨부 · 링크 임베드 · 저장 ───────────────────────────────── */
  var MAX_VIDEO_BYTES = 100 * 1024 * 1024;
  var CHUNK_BYTES = 2 * 1024 * 1024;
  var videoBlobCache = {};
  var videoInFlight = {};
  var videoProgressListeners = {};
  var uploadingVideo = false;

  function formatBytes(bytes) {
    var n = Number(bytes) || 0;
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }

  function uint8ToBase64(u8) {
    var bin = '';
    var step = 0x8000;
    for (var i = 0; i < u8.length; i += step) {
      bin += String.fromCharCode.apply(null, u8.subarray(i, i + step));
    }
    return btoa(bin);
  }

  function base64ToUint8(b64) {
    var bin = atob(b64);
    var len = bin.length;
    var u8 = new Uint8Array(len);
    for (var i = 0; i < len; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }

  function fbMediaUrl(mediaId, sub) {
    return DB_URL + '/rooms/media_' + encodeURIComponent(ROOM) + '/' + encodeURIComponent(mediaId) + '/' + sub + '.json';
  }

  function extractMediaEmbeds(text) {
    var s = String(text || '');
    var urls = s.match(/https?:\/\/[^\s<>"']+/gi) || [];
    var out = [];
    var seen = {};
    urls.forEach(function (rawUrl) {
      var u = rawUrl.replace(/[),.;!?]+$/, '');
      if (seen[u]) return;
      seen[u] = true;
      var isShorts = /\/shorts\//i.test(u);
      var yt = u.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{6,20})/i);
      if (yt && yt[1]) {
        out.push({ kind: 'youtube', id: yt[1], url: u, isShorts: isShorts });
        return;
      }
      var gd = u.match(/drive\.google\.com\/(?:file\/d\/|open\?id=)([A-Za-z0-9_-]{10,60})/i);
      if (gd && gd[1]) {
        out.push({ kind: 'gdrive', id: gd[1], url: u });
        return;
      }
      if (/\.(mp4|webm|mov|m4v)(\?.*)?$/i.test(u)) {
        out.push({ kind: 'direct', url: u });
      }
    });
    return out;
  }

  function normalizeUrl(rawUrl) {
    var clean = String(rawUrl || '').trim().replace(/[),.;!?]+$/, '');
    if (!clean) return '';
    if (!/^https?:\/\//i.test(clean)) clean = 'https://' + clean;
    try {
      var u = new URL(clean);
      if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname || u.hostname.indexOf('.') === -1) return '';
      return u.href;
    } catch (_) {
      return '';
    }
  }

  function extractWebLinks(text) {
    var s = String(text || '');
    var embeds = extractMediaEmbeds(s);
    var skip = {};
    embeds.forEach(function (em) {
      var nu = normalizeUrl(em.url);
      if (nu) skip[nu] = true;
    });
    var re = /(?:^|[\s(])((?:https?:\/\/|www\.)[^\s<>"']+)/gi;
    var out = [];
    var seen = {};
    var m;
    while ((m = re.exec(s)) !== null) {
      var href = normalizeUrl(m[1]);
      if (!href || skip[href] || seen[href]) continue;
      seen[href] = true;
      try {
        var u = new URL(href);
        var host = u.hostname.replace(/^www\./i, '');
        out.push({ url: href, host: host });
      } catch (_) {}
      if (out.length >= 3) break;
    }
    return out;
  }

  function appendRichText(parent, text) {
    var s = String(text || '');
    var re = /((?:https?:\/\/|(?:^|(?<=[\s(]))www\.)[^\s<>"']+)/gi;
    var last = 0;
    var m;
    while ((m = re.exec(s)) !== null) {
      if (m.index > last) parent.appendChild(document.createTextNode(s.slice(last, m.index)));
      var raw = m[1];
      var clean = raw.replace(/[),.;!?]+$/, '');
      var trail = raw.slice(clean.length);
      var href = /^https?:\/\//i.test(clean) ? clean : ('https://' + clean);
      var a = el('a', 'msg-link');
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = clean;
      a.addEventListener('click', function (e) { e.stopPropagation(); });
      parent.appendChild(a);
      if (trail) parent.appendChild(document.createTextNode(trail));
      last = m.index + raw.length;
    }
    if (last < s.length) parent.appendChild(document.createTextNode(s.slice(last)));
  }

  function appendLinkCards(bubble, text) {
    var links = extractWebLinks(text);
    if (!links.length) return;
    var wrap = el('div', 'link-cards');
    links.forEach(function (lk) {
      var card = el('a', 'link-card');
      card.href = lk.url;
      card.target = '_blank';
      card.rel = 'noopener noreferrer';
      card.addEventListener('click', function (e) { e.stopPropagation(); });

      var main = el('div', 'link-card-main');
      var host = el('span', 'link-card-host');
      host.textContent = '🔗 ' + lk.host;
      var urlLine = el('span', 'link-card-url');
      urlLine.textContent = lk.url;
      main.appendChild(host);
      main.appendChild(urlLine);

      var go = el('span', 'link-card-go');
      go.textContent = '열기 ↗';

      card.appendChild(main);
      card.appendChild(go);
      wrap.appendChild(card);
    });
    bubble.appendChild(wrap);
  }

  function saveBlobWithPrompt(blob, filename) {
    var name = String(filename || 'video.mp4').replace(/[\\/:*?"<>|]/g, '_');
    var ua = navigator.userAgent || '';
    if (/KAKAOTALK/i.test(ua)) {
      toast('카톡 브라우저에서는 파일 저장이 막혀 있어요. 외부 브라우저로 열게요!');
      setTimeout(function () {
        location.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(location.href);
      }, 400);
      return Promise.resolve();
    }
    function directDownload() {
      var a = document.createElement('a');
      var url = URL.createObjectURL(blob);
      a.href = url;
      a.download = name;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 5000);
      toast('다운로드 폴더에 저장했어요 · ' + name);
    }
    if (typeof window.showSaveFilePicker === 'function') {
      return window.showSaveFilePicker({ suggestedName: name }).then(function (handle) {
        return handle.createWritable().then(function (writable) {
          return writable.write(blob).then(function () { return writable.close(); });
        });
      }).then(function () {
        toast('저장했어요 · ' + name);
      }).catch(function (err) {
        if (err && err.name === 'AbortError') return;
        directDownload();
      });
    }
    directDownload();
    return Promise.resolve();
  }

  function fetchMediaBlob(media, onProgress) {
    if (videoBlobCache[media.id]) return Promise.resolve(videoBlobCache[media.id]);
    if (onProgress) {
      if (!videoProgressListeners[media.id]) videoProgressListeners[media.id] = [];
      videoProgressListeners[media.id].push(onProgress);
    }
    if (videoInFlight[media.id]) return videoInFlight[media.id];
    if (!DB_URL || !ROOM) return Promise.reject(new Error('not-connected'));
    var total = Number(media.chunks) || 0;
    if (!total) return Promise.reject(new Error('no-chunks'));
    var parts = new Array(total);
    var done = 0;
    var cursor = 0;
    var workers = Math.min(8, total);

    function notifyProgress() {
      var list = videoProgressListeners[media.id] || [];
      for (var i = 0; i < list.length; i++) {
        try { list[i](done, total); } catch (_) {}
      }
    }

    function nextOne() {
      var idx = cursor++;
      if (idx >= total) return Promise.resolve();
      return fetch(fbMediaUrl(media.id, 'chunks/' + idx), { cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error('http-' + r.status);
        return r.json();
      }).then(function (b64) {
        if (typeof b64 !== 'string' || !b64) throw new Error('bad-chunk');
        parts[idx] = base64ToUint8(b64);
        done++;
        notifyProgress();
        return nextOne();
      });
    }

    var jobs = [];
    for (var w = 0; w < workers; w++) jobs.push(nextOne());
    videoInFlight[media.id] = Promise.all(jobs).then(function () {
      var keys = Object.keys(videoBlobCache);
      if (keys.length >= 3) {
        try { URL.revokeObjectURL(videoBlobCache[keys[0]].url); } catch (_) {}
        delete videoBlobCache[keys[0]];
      }
      var blob = new Blob(parts, { type: media.mime || 'video/mp4' });
      var entry = { blob: blob, url: URL.createObjectURL(blob) };
      videoBlobCache[media.id] = entry;
      delete videoInFlight[media.id];
      delete videoProgressListeners[media.id];
      return entry;
    }).catch(function (err) {
      delete videoInFlight[media.id];
      delete videoProgressListeners[media.id];
      throw err;
    });
    return videoInFlight[media.id];
  }

  function renderVideoCard(media) {
    var card = el('div', 'video-card');
    var fname = String(media.name || 'video.mp4');
    var fsize = formatBytes(media.size);

    function mountPlayer(entry, autoplay) {
      card.textContent = '';
      var vid = document.createElement('video');
      vid.className = 'video-player';
      vid.controls = true;
      vid.playsInline = true;
      vid.setAttribute('playsinline', '');
      vid.src = entry.url;
      if (autoplay) vid.autoplay = true;
      card.appendChild(vid);

      var foot = el('div', 'video-foot');
      var nm = el('span', 'video-fname');
      nm.textContent = fname + (fsize ? ' · ' + fsize : '');
      var saveBtn = el('button', 'video-save-btn');
      saveBtn.type = 'button';
      saveBtn.textContent = '💾 저장';
      saveBtn.addEventListener('click', function () {
        saveBlobWithPrompt(entry.blob, fname);
      });
      foot.appendChild(nm);
      foot.appendChild(saveBtn);
      card.appendChild(foot);
    }

    if (videoBlobCache[media.id]) {
      mountPlayer(videoBlobCache[media.id], false);
      return card;
    }

    var prev = el('div', 'video-preview');
    var playBtn = el('button', 'video-play-btn');
    playBtn.type = 'button';
    playBtn.textContent = '▶ 영상 보기';

    var metaLine = el('span', 'video-meta-line');
    metaLine.textContent = fname + (fsize ? ' · ' + fsize : '');

    var savePrevBtn = el('button', 'video-save-btn');
    savePrevBtn.type = 'button';
    savePrevBtn.textContent = '💾 저장';

    if (videoInFlight[media.id]) {
      playBtn.disabled = true;
      savePrevBtn.disabled = true;
      playBtn.textContent = '불러오는 중...';
      fetchMediaBlob(media, function (done, total) {
        playBtn.textContent = '불러오는 중 ' + Math.round((done / total) * 100) + '%';
      }).then(function (entry) {
        mountPlayer(entry, false);
      }).catch(function () {
        playBtn.disabled = false;
        savePrevBtn.disabled = false;
        playBtn.textContent = '▶ 다시 시도';
      });
    }

    playBtn.addEventListener('click', function () {
      playBtn.disabled = true;
      savePrevBtn.disabled = true;
      playBtn.textContent = '불러오는 중 0%';
      fetchMediaBlob(media, function (done, total) {
        playBtn.textContent = '불러오는 중 ' + Math.round((done / total) * 100) + '%';
      }).then(function (entry) {
        mountPlayer(entry, true);
      }).catch(function () {
        playBtn.disabled = false;
        savePrevBtn.disabled = false;
        playBtn.textContent = '▶ 다시 시도';
        toast('영상을 불러오지 못했어요');
      });
    });

    savePrevBtn.addEventListener('click', function () {
      playBtn.disabled = true;
      savePrevBtn.disabled = true;
      savePrevBtn.textContent = '준비 중 0%';
      fetchMediaBlob(media, function (done, total) {
        savePrevBtn.textContent = '준비 중 ' + Math.round((done / total) * 100) + '%';
      }).then(function (entry) {
        mountPlayer(entry, false);
        return saveBlobWithPrompt(entry.blob, fname);
      }).catch(function () {
        playBtn.disabled = false;
        savePrevBtn.disabled = false;
        savePrevBtn.textContent = '💾 저장';
        toast('영상을 저장하지 못했어요');
      });
    });

    prev.appendChild(playBtn);
    prev.appendChild(metaLine);
    prev.appendChild(savePrevBtn);
    card.appendChild(prev);
    return card;
  }

  function appendMediaEmbeds(bubble, text) {
    var embeds = extractMediaEmbeds(text);
    embeds.forEach(function (em) {
      if (em.kind === 'youtube') {
        var wrap = el('div', 'embed-wrap' + (em.isShorts ? ' is-shorts' : ''));
        var ifr = document.createElement('iframe');
        ifr.src = 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(em.id);
        ifr.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture';
        ifr.allowFullscreen = true;
        ifr.loading = 'lazy';
        wrap.appendChild(ifr);
        bubble.appendChild(wrap);
      } else if (em.kind === 'gdrive') {
        var gwrap = el('div', 'embed-wrap');
        var gifr = document.createElement('iframe');
        gifr.src = 'https://drive.google.com/file/d/' + encodeURIComponent(em.id) + '/preview';
        gifr.allow = 'autoplay';
        gifr.allowFullscreen = true;
        gifr.loading = 'lazy';
        gwrap.appendChild(gifr);
        bubble.appendChild(gwrap);
      } else if (em.kind === 'direct') {
        var card = el('div', 'video-card');
        var vid = document.createElement('video');
        vid.className = 'video-player';
        vid.controls = true;
        vid.playsInline = true;
        vid.preload = 'metadata';
        vid.src = em.url;
        card.appendChild(vid);
        var foot = el('div', 'video-foot');
        var nm = el('span', 'video-fname');
        nm.textContent = em.url.split('/').pop().split('?')[0] || '영상';
        var dl = el('a', 'video-save-btn');
        dl.href = em.url;
        dl.target = '_blank';
        dl.rel = 'noopener noreferrer';
        dl.download = nm.textContent;
        dl.textContent = '💾 저장';
        foot.appendChild(nm);
        foot.appendChild(dl);
        card.appendChild(foot);
        bubble.appendChild(card);
      }
    });
  }

  function uploadVideoFile(file) {
    if (!file || uploadingVideo) return;
    if (!DB_URL || !ROOM) {
      toast('방에 들어간 뒤에 올릴 수 있어요');
      return;
    }
    if (file.size > MAX_VIDEO_BYTES) {
      toast('100MB 이하 영상만 올릴 수 있어요 (큰 영상은 구글 드라이브 링크로 올려주세요)');
      return;
    }
    uploadingVideo = true;
    if (els.btnAttach) els.btnAttach.disabled = true;
    if (els.uploadBar) els.uploadBar.hidden = false;
    if (els.uploadText) els.uploadText.textContent = '영상 올리는 중 0% (' + formatBytes(file.size) + ')';
    if (els.uploadFill) els.uploadFill.style.width = '2%';

    var mediaId = uid('vid_');
    var mime = file.type || 'video/mp4';
    var fname = file.name || 'video.mp4';
    var total = Math.max(1, Math.ceil(file.size / CHUNK_BYTES));
    var ts = Date.now();

    fetch(fbMediaUrl(mediaId, 'meta'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mime: mime, name: fname, size: file.size, chunks: total, author: me, ts: ts })
    }).then(function (r) {
      if (!r.ok) throw new Error('meta-fail');
      var done = 0;
      var cursor = 0;
      var workers = Math.min(8, total);

      function nextChunk() {
        var idx = cursor++;
        if (idx >= total) return Promise.resolve();
        var start = idx * CHUNK_BYTES;
        var end = Math.min(start + CHUNK_BYTES, file.size);
        return file.slice(start, end).arrayBuffer().then(function (buf) {
          var b64 = uint8ToBase64(new Uint8Array(buf));
          return fetch(fbMediaUrl(mediaId, 'chunks/' + idx), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(b64)
          });
        }).then(function (res) {
          if (!res.ok) throw new Error('chunk-fail-' + res.status);
          done++;
          var pct = Math.round((done / total) * 100);
          if (els.uploadFill) els.uploadFill.style.width = pct + '%';
          if (els.uploadText) els.uploadText.textContent = '영상 올리는 중 ' + pct + '% (' + done + '/' + total + ')';
          return nextChunk();
        });
      }

      var jobs = [];
      for (var w = 0; w < workers; w++) jobs.push(nextChunk());
      return Promise.all(jobs).then(function () { return total; });
    }).then(function (total) {
      videoBlobCache[mediaId] = { blob: file, url: URL.createObjectURL(file) };

      var caption = String(els.input ? els.input.value : '').replace(/^\s+|\s+$/g, '');
      var text = caption || ('🎬 ' + fname);
      var ts = Date.now();
      var msgId = uid('m_');
      var targets = mentionTargets(text);
      var asTask = directive || targets.length > 0;
      var patch = {};
      var local = {};
      var mediaObj = { id: mediaId, mime: mime, name: fname, size: file.size, chunks: total };
      var msg = { id: msgId, ts: ts, author: me, type: 'video', text: text, media: mediaObj };
      var wireMsg = { id: msgId, ts: SV_TS, author: me, type: 'video', text: text, media: mediaObj };
      if (replyDraft && replyDraft.text) {
        msg.replyTo = replyDraft;
        wireMsg.replyTo = replyDraft;
        clearReply();
      }
      var who = targets.length ? targets : ['p_pkl'];
      if (asTask) {
        var baseId = uid('t_');
        var taskIds = [];
        who.forEach(function (aid, i) {
          var taskId = who.length > 1 ? baseId + '_' + (i + 1) : baseId;
          taskIds.push(taskId);
          patch['tasks/' + taskId] = {
            id: taskId, title: text, status: 'queued', assignee: aid,
            createdBy: me, msgId: msgId, dispatchRequested: true,
            createdAt: SV_TS, updatedAt: SV_TS
          };
          local['tasks/' + taskId] = {
            id: taskId, title: text, status: 'queued', assignee: aid,
            createdBy: me, msgId: msgId, dispatchRequested: true,
            createdAt: ts, updatedAt: ts
          };
        });
        msg.isTask = true;
        msg.taskId = taskIds[0];
        wireMsg.isTask = true;
        wireMsg.taskId = taskIds[0];
        if (taskIds.length > 1) {
          msg.taskIds = taskIds;
          wireMsg.taskIds = taskIds;
        }
      }
      patch['messages/' + msgId] = wireMsg;
      local['messages/' + msgId] = msg;
      applyLocal(local);
      if (caption && els.input) {
        els.input.value = '';
        autoGrow();
        syncSendBtn();
      }
      render(true);
      scrollBottom(true);
      postPatch(patch);
      toast('영상을 올렸어요');
    }).catch(function () {
      toast('영상 업로드에 실패했어요');
    }).finally(function () {
      uploadingVideo = false;
      if (els.btnAttach) els.btnAttach.disabled = false;
      if (els.uploadBar) els.uploadBar.hidden = true;
      if (els.uploadFill) els.uploadFill.style.width = '0%';
      if (els.videoInput) els.videoInput.value = '';
    });
  }

  function messageRow(it) {
    var p = person(it.author);
    var mine = it.author === me;
    var row = el('div', 'msg' + (mine ? ' mine' : ''));

    if (!mine) {
      var av = el('span', 'avatar' + (isBot(p.kind) ? ' is-pickle' : '')
        + (p.known ? '' : ' is-unknown'));
      av.style.background = p.bg;
      av.style.color = p.fg;
      av.textContent = p.glyph;
      av.setAttribute('aria-hidden', 'true');
      row.appendChild(av);
    }

    var body = el('div', 'msg-body');
    if (!mine) {
      var nm = el('span', 'msg-name');
      nm.textContent = p.name;
      body.appendChild(nm);
    }

    var line = el('div', 'msg-line');
    var bubble = el('div', 'bubble can-menu');
    bubble.title = '눌러서 메뉴 열기';
    bubble.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('a, button, video, iframe')) return;
      var sel = window.getSelection ? String(window.getSelection() || '') : '';
      if (sel.trim()) return;
      openMsgMenu(it, p);
    });
    if (it.replyTo && it.replyTo.text) {
      var quote = el('div', 'reply-quote');
      var qWho = el('span', 'reply-quote-who');
      qWho.textContent = it.replyTo.authorName || '답장';
      var qText = el('span', 'reply-quote-text');
      qText.textContent = it.replyTo.text;
      quote.appendChild(qWho);
      quote.appendChild(qText);
      bubble.appendChild(quote);
    }
    appendRichText(bubble, it.text);
    if (it.media && it.media.id) bubble.appendChild(renderVideoCard(it.media));
    appendMediaEmbeds(bubble, it.text);
    appendLinkCards(bubble, it.text);
    if (it.isTask) badgesOf(it).forEach(function (b) { bubble.appendChild(b); });

    var meta = el('div', 'msg-meta');
    var acts = el('div', 'msg-actions');

    var replyBtn = el('button', 'msg-act-btn');
    replyBtn.type = 'button';
    replyBtn.textContent = '↩️';
    replyBtn.title = '답장하기';
    replyBtn.setAttribute('aria-label', '답장하기');
    replyBtn.addEventListener('click', function () { startReply(it, p.name); });

    var likeBtn = el('button', 'msg-act-btn');
    likeBtn.type = 'button';
    likeBtn.textContent = '👍';
    likeBtn.title = '좋아요 반응';
    likeBtn.setAttribute('aria-label', '좋아요 반응');
    likeBtn.addEventListener('click', function () { toggleReaction(it, '👍'); });

    var pinBtn = el('button', 'msg-act-btn');
    pinBtn.type = 'button';
    pinBtn.textContent = '📌';
    pinBtn.title = '상단 공지로 고정';
    pinBtn.setAttribute('aria-label', '상단 공지로 고정');
    pinBtn.addEventListener('click', function () { pinNotice(it, p.name); });

    acts.appendChild(replyBtn);
    acts.appendChild(likeBtn);
    if (isHost()) acts.appendChild(pinBtn);

    var time = el('span', 'msg-time');
    time.textContent = hhmm(it.ts);

    var unread = unreadCountFor(it);
    if (unread > 0) {
      var uEl = el('span', 'msg-unread');
      uEl.textContent = String(unread);
      meta.appendChild(acts);
      meta.appendChild(uEl);
      meta.appendChild(time);
    } else {
      meta.appendChild(acts);
      meta.appendChild(time);
    }
    line.appendChild(bubble);
    line.appendChild(meta);
    body.appendChild(line);

    if (isObj(it.reactions)) {
      var emojis = Object.keys(it.reactions).filter(function (em) {
        var uMap = it.reactions[em];
        return isObj(uMap) && Object.keys(uMap).some(function (u) { return !!uMap[u]; });
      });
      if (emojis.length) {
        var reacts = el('div', 'reacts');
        emojis.forEach(function (em) {
          var uMap = it.reactions[em];
          var users = Object.keys(uMap).filter(function (u) { return !!uMap[u]; });
          var pill = el('button', 'react-pill');
          pill.type = 'button';
          pill.setAttribute('aria-pressed', uMap[me] ? 'true' : 'false');
          pill.textContent = em + ' ' + users.length;
          pill.addEventListener('click', function () { toggleReaction(it, em); });
          reacts.appendChild(pill);
        });
        body.appendChild(reacts);
      }
    }

    row.appendChild(body);
    return row;
  }

  function emptyState() {
    var wrap = el('div', 'empty');
    var mark = el('div', 'empty-mark');
    mark.textContent = (filterAuthor !== 'all' || filterQuery) ? '🔍' : '💬';
    var txt = el('p');
    txt.textContent = (filterAuthor !== 'all' || filterQuery)
      ? '선택한 조건에 맞는 대화가 없어요.'
      : '아직 대화가 없어요. 첫 메시지를 보내 보세요.';
    wrap.appendChild(mark);
    wrap.appendChild(txt);
    if (filterAuthor !== 'all' || filterQuery) {
      var btn = el('button', 'empty-reset');
      btn.type = 'button';
      btn.textContent = '전체 대화 보기';
      btn.addEventListener('click', function () {
        filterAuthor = 'all';
        filterQuery = '';
        if (els.filterQuery) els.filterQuery.value = '';
        syncFilterChips();
        render(true);
      });
      wrap.appendChild(btn);
    }
    return wrap;
  }

  function nearBottom() {
    var f = els.feed;
    return f.scrollHeight - f.scrollTop - f.clientHeight < 90;
  }

  function prefersReduced() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {
      return false;
    }
  }

  function scrollBottom(smooth) {
    var f = els.feed;
    if (!f) return;
    if (smooth && !prefersReduced() && f.scrollTo) {
      f.scrollTo({ top: f.scrollHeight, behavior: 'smooth' });
    } else {
      f.scrollTop = f.scrollHeight;
    }
    updateJump();
  }

  function updateJump() {
    if (!els.btnJump || !els.feed) return;
    var far = els.feed.scrollHeight - els.feed.scrollTop - els.feed.clientHeight > 100;
    els.btnJump.hidden = !far;
  }

  function filterItems(list) {
    var q = String(filterQuery || '').trim().toLowerCase();
    var fa = filterAuthor || 'all';
    if (!q && fa === 'all') return list;
    return list.filter(function (it) {
      if (fa === 'tasks') {
        if (!it.isTask) return false;
      } else if (fa !== 'all') {
        if (it.author !== fa) return false;
      }
      if (q) {
        var textMatch = String(it.text || '').toLowerCase().indexOf(q) !== -1;
        var authorMatch = person(it.author).name.toLowerCase().indexOf(q) !== -1;
        if (!textMatch && !authorMatch) return false;
      }
      return true;
    });
  }

  function renderNoticeBar() {
    if (!els.noticeBar || !els.noticeBarText) return;
    if (els.btnUnpin) els.btnUnpin.hidden = !isHost();
    var n = isObj(db.pinnedNotice) && db.pinnedNotice.text ? db.pinnedNotice : null;
    if (!n) {
      els.noticeBar.hidden = true;
      els.noticeBar.classList.remove('is-open');
      return;
    }
    var prefix = n.authorName ? '[' + n.authorName + '] ' : '';
    els.noticeBarText.textContent = prefix + String(n.text || '');
    els.noticeBar.hidden = false;
  }

  function checkNewMessages(allItems) {
    if (!hydrated) {
      allItems.forEach(function (it) { seenMsgIds[it.id] = true; });
      hydrated = true;
      if (pendingInviteName) {
        var nm = pendingInviteName;
        pendingInviteName = '';
        ensureFriendAndSelect(nm, true);
      }
      return;
    }
    var myName = person(me).name;
    var fresh = [];
    allItems.forEach(function (it) {
      if (!seenMsgIds[it.id]) {
        seenMsgIds[it.id] = true;
        if (!it.sys && it.author !== me && !it.pending) fresh.push(it);
      }
    });
    if (!fresh.length || !notifyEnabled) return;
    playNotifyTone();
    var last = fresh[fresh.length - 1];
    var mentioned = myName && String(last.text || '').indexOf('@' + myName) !== -1;
    if (document.hidden || mentioned) {
      showBrowserNotice(person(last.author).name, last.text);
    }
  }

  function render(force) {
    if (!els.feed) return;
    var allItems = buildItems();
    checkNewMessages(allItems);
    markRoomRead(allItems);
    renderNoticeBar();
    renderFilterChips(allItems);

    var items = filterItems(allItems);
    var next = signature(items) + '|f:' + filterAuthor + ':' + filterQuery + '|h:' + (isHost() ? '1' : '0');
    updateHeader();
    if (!force && next === sig) return;

    var stick = nearBottom();
    var prevTop = els.feed.scrollTop;
    sig = next;

    els.feed.textContent = '';
    if (!items.length) {
      els.feed.appendChild(emptyState());
      updateJump();
      return;
    }

    var lastDay = null;
    items.forEach(function (it) {
      var dk = dayKey(it.ts);
      if (dk !== lastDay) {
        lastDay = dk;
        els.feed.appendChild(dayDivider(it.ts));
      }
      if (it.sys) els.feed.appendChild(noticeRow(it));
      else els.feed.appendChild(messageRow(it));
    });

    if (stick || force) scrollBottom(false);
    else els.feed.scrollTop = prevTop;
    updateJump();
  }

  /* ── 보내기 ─────────────────────────────────────────────────────────── */
  /* 메시지에 적힌 비서 멘션을 전부 뽑는다 — 나온 순서대로, 중복 없이.
     메론(김재경님 피클)은 사람 김재경(@김재경)과 겹치지 않게 '메론' · '김재경 피클' · '재경 피클' · 핸들로 부른다. */
  var MENTION_RULES = [
    { id: 'p_jaekyung', re: /@\s*(메론|김재경\s*피클|재경\s*피클|재경피클|alisu4)/i },
    { id: 'p_muse', re: /@\s*(뮤즈|muse)/i },
    { id: 'p_goodholy', re: /@\s*(GOODHOLY|굿홀리|good\s*holy)/i },
    { id: 'u_mxk69ida76t', re: /@\s*(꼬맹이\s*키링|꼬맹이키링|꼬맹이)/i },
    { id: 'u_mxpyg5b53bg', re: /@\s*(버드|bird)/i },
    { id: 'p_pkl', re: /@\s*(P클|피클|pkl)/i }
  ];

  function mentionTargets(text) {
    var s = String(text || '');
    var hits = [];
    MENTION_RULES.forEach(function (rule) {
      var m = s.match(rule.re);
      if (m) hits.push({ id: rule.id, at: m.index });
    });
    hits.sort(function (a, b) { return a.at - b.at; });
    var out = [];
    hits.forEach(function (h) {
      if (out.indexOf(h.id) === -1) out.push(h.id);
    });
    return out;
  }

  /* 예전 화면·코드와의 호환: 맨 처음 태그된 한 명. */
  function mentionTarget(text) {
    var list = mentionTargets(text);
    return list.length ? list[0] : null;
  }

  function sendText(rawText, fromComposer) {
    var text = String(rawText || '').replace(/^\s+|\s+$/g, '');
    if (!text) {
      if (fromComposer && els.input) els.input.focus();
      return false;
    }
    if (!DB_URL || !ROOM) {
      toast('방에 들어간 뒤에 보낼 수 있어요');
      return false;
    }

    var ts = Date.now();
    var msgId = uid('m_');
    var targets = mentionTargets(text);
    var asTask = directive || targets.length > 0;

    var patch = {};          /* Firebase 로 보낼 것 (시각은 서버 시각) */
    var local = {};          /* 화면에 바로 그릴 것 (시각은 이 기기 시각) */

    var msg = { id: msgId, author: me, type: 'text', text: text };
    var wireMsg = { id: msgId, author: me, type: 'text', text: text, ts: SV_TS };
    if (replyDraft && replyDraft.text) {
      msg.replyTo = replyDraft;
      wireMsg.replyTo = replyDraft;
      clearReply();
    }
    msg.ts = ts;
    var who = targets.length ? targets : ['p_pkl'];

    if (asTask) {
      var baseId = uid('t_');
      var taskIds = [];
      who.forEach(function (aid, i) {
        /* 한 명만이면 예전과 같은 단일 ID, 여러 명이면 _1 · _2 … */
        var taskId = who.length > 1 ? baseId + '_' + (i + 1) : baseId;
        taskIds.push(taskId);
        patch['tasks/' + taskId] = {
          id: taskId,
          title: text,
          status: 'queued',
          assignee: aid,
          createdBy: me,
          msgId: msgId,
          dispatchRequested: true,
          createdAt: SV_TS,
          updatedAt: SV_TS
        };
        local['tasks/' + taskId] = {
          id: taskId,
          title: text,
          status: 'queued',
          assignee: aid,
          createdBy: me,
          msgId: msgId,
          dispatchRequested: true,
          createdAt: ts,
          updatedAt: ts
        };
      });
      msg.isTask = true;
      msg.taskId = taskIds[0];
      wireMsg.isTask = true;
      wireMsg.taskId = taskIds[0];
      if (taskIds.length > 1) {
        msg.taskIds = taskIds;
        wireMsg.taskIds = taskIds;
      }
    }

    patch['messages/' + msgId] = wireMsg;
    local['messages/' + msgId] = msg;

    applyLocal(local);
    if (fromComposer && els.input) {
      els.input.value = '';
      autoGrow();
      syncSendBtn();
    }

    if (directive) {
      directive = false;
      els.chipMode.setAttribute('aria-pressed', 'false');
    }
    sig = '';
    render(true);
    scrollBottom(true);

    if (asTask) {
      var names = who.map(function (id) { return person(id).name; }).join(', ');
      toast('지시로 접수했어요 · ' + names + ' 대기');
    }
    postPatch(patch);
    return true;
  }

  function send() {
    sendText(els.input ? els.input.value : '', true);
  }

  function autoGrow() {
    var input = els.input;
    input.style.height = 'auto';
    input.style.height = Math.min(Math.max(input.scrollHeight, 40), 118) + 'px';
  }

  function insertMention(mention) {
    var input = els.input;
    var value = input.value;
    var at = typeof input.selectionStart === 'number' ? input.selectionStart : value.length;
    var before = value.slice(0, at);
    var after = value.slice(at);
    var pad = (before && !/\s$/.test(before)) ? ' ' : '';
    var add = mention + ' ';
    input.value = before + pad + add + after;
    var pos = (before + pad + add).length;
    input.focus();
    try { input.setSelectionRange(pos, pos); } catch (e) { /* 무시 */ }
    autoGrow();
    syncSendBtn();
  }

  function syncSendBtn() {
    if (els.btnSend) els.btnSend.disabled = !String(els.input.value || '').trim();
  }

  /* ── Firebase ───────────────────────────────────────────────────────── */
  function roomUrl(code) {
    return DB_URL + '/rooms/' + encodeURIComponent(code) + '.json';
  }

  function getRoom(code) {
    return fetch(roomUrl(code), {
      method: 'GET',
      cache: 'no-store',
      headers: { 'Accept': 'application/json' }
    }).then(function (res) {
      if (res.status === 401 || res.status === 403) throw new Error('denied');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    });
  }

  function patchRoom(patch) {
    return fetch(roomUrl(ROOM), {
      method: 'PATCH',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch)
    }).then(function (res) {
      if (res.status === 401 || res.status === 403) throw new Error('denied');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json().catch(function () { return {}; });
    });
  }

  function setConn(ok) {
    connected = ok !== false;
    updateHeader();
  }

  /* ── 보내지 못한 것 되살리기 ─────────────────────────────────────────── */
  function rememberPending(patch) {
    pending.push(patch);
    store(pendingKey(), JSON.stringify(pending));
  }

  function loadPending() {
    var arr = [];
    try {
      var parsed = JSON.parse(read(pendingKey()) || '[]');
      if (Array.isArray(parsed)) arr = parsed.filter(isObj);
    } catch (e) {
      arr = [];
    }
    pending = arr;
    if (pending.length) {
      pending.forEach(function (p) { applyLocal(localOf(p)); });
      sig = '';
      render(true);
    }
  }

  /* 보관해 둔 patch 의 시각은 서버 시각 표시라, 화면용으로는 이 기기 시각을 쓴다. */
  function localOf(patch) {
    var out = {};
    Object.keys(patch || {}).forEach(function (path) {
      var val = patch[path];
      if (isObj(val) && isObj(val['.sv'])) {
        out[path] = null;
        return;
      }
      if (isObj(val) && (isObj(val.ts) || isObj(val.createdAt) || isObj(val.updatedAt))) {
        var copy = {};
        Object.keys(val).forEach(function (k) { copy[k] = val[k]; });
        var fallback = Date.now();
        if (isObj(val.ts)) copy.ts = fallback;
        if (isObj(val.createdAt)) copy.createdAt = fallback;
        if (isObj(val.updatedAt)) copy.updatedAt = fallback;
        out[path] = copy;
        return;
      }
      out[path] = val;
    });
    return out;
  }

  function postPatch(patch) {
    posting++;
    return patchRoom(patch).then(function () {
      posting--;
      lastWriteAt = Date.now();
      setConn(true);
      return true;
    }).catch(function (err) {
      posting--;
      setConn(false);
      rememberPending(patch);
      if (err && err.message === 'denied') {
        noticeDenied();
      } else {
        toast('연결이 끊겨 저장하지 못했어요 · 다시 보낼게요');
      }
      return false;
    });
  }

  function flushPending() {
    if (!pending.length || posting || !ROOM) return;
    var merged = {};
    pending.forEach(function (p) {
      Object.keys(p).forEach(function (k) { merged[k] = p[k]; });
    });
    pending = [];
    drop(pendingKey());
    postPatch(merged);
  }

  function noticeDenied() {
    if (deniedNoticed) return;
    deniedNoticed = true;
    toast('이 방에 쓸 권한이 없어요 · Firebase 규칙을 확인해 주세요');
  }

  function poll() {
    if (!DB_URL || !ROOM || document.hidden) return;
    getRoom(ROOM).then(function (json) {
      if (posting) return;               /* 저장 중인 내 메시지를 덮지 않는다 */
      /* 방금 쓴 직후에 읽힌 옛 데이터로 내 메시지를 지우지 않는다. */
      if (lastWriteAt && Date.now() - lastWriteAt < 1000) return;
      if (!isObj(json)) return;
      db = normalize(json);
      if (hasPending()) pending.forEach(function (p) { applyLocal(localOf(p)); });
      setConn(true);
      deniedNoticed = false;
      render(false);
      if (els.boardWrap && !els.boardWrap.hidden) renderBoard();
      flushPending();
    }).catch(function (err) {
      setConn(false);
      if (err && err.message === 'denied') noticeDenied();
    });
  }

  function startPolling() {
    stopPolling();
    timer = setInterval(poll, POLL_MS);
  }

  function stopPolling() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  /* ── 비밀 방 코드 잠금 ───────────────────────────────────────────────── */
  function setGateBusy(busy) {
    unlocking = !!busy;
    if (els.gateSubmit) {
      els.gateSubmit.disabled = !!busy;
      els.gateSubmit.textContent = busy ? '확인 중…' : '입장하기';
    }
    if (els.gateInput) els.gateInput.disabled = !!busy;
  }

  function gateError(message) {
    if (!els.gateError) return;
    els.gateError.textContent = message || '';
    els.gateError.hidden = !message;
  }

  function showGate(message) {
    if (els.gate) els.gate.hidden = false;
    gateError(message || '');
    setGateBusy(false);
    if (els.gateInput) {
      els.gateInput.type = 'password';
      if (els.gateEye) {
        els.gateEye.setAttribute('aria-pressed', 'false');
        els.gateEye.textContent = '👁';
      }
      setTimeout(function () { try { els.gateInput.focus(); } catch (e) { /* 무시 */ } }, 60);
    }
    if (els.gateFoot) {
      els.gateFoot.textContent = '코드를 모르면 방장(굿홀리 리얼)에게 물어보세요.';
    }
  }

  function hideGate() {
    if (els.gate) els.gate.hidden = true;
    gateError('');
  }

  function codeProblem(code) {
    if (!code) return '방 코드를 입력해 주세요';
    if (code.length < MIN_CODE) return '방 코드는 ' + MIN_CODE + '자 이상이에요';
    if (!CODE_RE.test(code)) return '영문 · 숫자 · - _ 만 쓸 수 있어요';
    return '';
  }

  function tryUnlock(rawCode, fromStore) {
    if (unlocking || !els.gate) return;
    var code = String(rawCode || '').replace(/^\s+|\s+$/g, '');

    var problem = codeProblem(code);
    if (problem) {
      if (fromStore) {
        drop(LS_CODE);
        showGate('저장된 방 코드로 들어가지 못했어요. 코드를 다시 입력해 주세요.');
      } else {
        gateError(problem);
      }
      return;
    }

    if (!DB_URL) {
      showGate('설정(config.js)에 databaseURL 이 없어요');
      return;
    }

    gateError('');
    setGateBusy(true);

    getRoom(code).then(function (json) {
      setGateBusy(false);
      if (!isObj(json)) {
        if (fromStore) drop(LS_CODE);
        if (els.gate) els.gate.hidden = false;
        gateError(fromStore
          ? '저장된 방 코드로 방을 찾지 못했어요. 다시 입력해 주세요.'
          : '코드가 맞지 않아요 · 그런 방이 없어요');
        if (fromStore && els.gateInput) {
          setTimeout(function () { try { els.gateInput.focus(); } catch (e) { /* 무시 */ } }, 60);
        }
        return;
      }
      enterRoom(code, json);
    }).catch(function (err) {
      setGateBusy(false);
      if (err && err.message === 'denied') {
        gateError('이 방을 읽을 권한이 없어요 · 방 코드를 확인해 주세요');
      } else {
        gateError('연결을 확인해 주세요 · 잠시 뒤 다시 시도');
      }
    });
  }

  function enterRoom(code, json) {
    ROOM = code;
    store(LS_CODE, code);
    hideGate();

    db = normalize(json);
    connected = true;
    lastWriteAt = 0;
    deniedNoticed = false;
    me = resolveMe();
    hydrated = false;
    seenMsgIds = {};
    loadPending();
    updateIdentity();
    updateHeader();
    sig = '';
    render(true);
    scrollBottom(false);
    syncSendBtn();

    if (pendingInvite) {
      var inv = pendingInvite;
      pendingInvite = null;
      if (inv.name) {
        pendingInviteName = inv.name;
      }
    }

    poll();
    startPolling();

    if (els.gateInput) els.gateInput.value = '';
    if (window.matchMedia && !window.matchMedia('(pointer: coarse)').matches) {
      try { els.input.focus(); } catch (e) { /* 무시 */ }
    }
  }

  function lockRoom() {
    stopPolling();
    drop(LS_CODE);
    ROOM = '';
    pending = [];
    db = normalize(null);
    sig = '';
    connected = false;
    if (els.feed) els.feed.textContent = '';
    if (els.btnJump) els.btnJump.hidden = true;
    if (els.sheetWrap) els.sheetWrap.hidden = true;
    showGate('');
    if (els.gateFoot) els.gateFoot.textContent = '잠갔어요 · 방 코드를 넣으면 다시 들어옵니다';
    toast('잠갔어요');
  }

  /* ── 테마 ───────────────────────────────────────────────────────────── */
  function preferredTheme() {
    var saved = read(LS_THEME);
    if (saved === 'dark' || saved === 'light') return saved;
    try {
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
    } catch (e) { /* 무시 */ }
    return 'light';
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    if (els.themeIcon) els.themeIcon.textContent = theme === 'dark' ? '☀️' : '🌙';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#17181B' : '#FFFFFF');
  }

  function toggleTheme() {
    var next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    store(LS_THEME, next);
  }

  /* ── 설정 (화면 크기 · 바탕화면 설치) ──────────────────────────────── */
  function preferredView() {
    var saved = read(LS_VIEW);
    return (saved === 'phone' || saved === 'wide' || saved === 'auto') ? saved : 'auto';
  }

  function applyView(mode) {
    var v = (mode === 'phone' || mode === 'wide') ? mode : 'auto';
    if (v === 'auto') document.documentElement.removeAttribute('data-view');
    else document.documentElement.setAttribute('data-view', v);
    if (els.viewModeGroup) {
      var btns = els.viewModeGroup.querySelectorAll('[data-view]');
      for (var i = 0; i < btns.length; i++) {
        btns[i].setAttribute('aria-checked', btns[i].getAttribute('data-view') === v ? 'true' : 'false');
      }
    }
  }

  function setViewMode(mode) {
    var v = (mode === 'phone' || mode === 'wide') ? mode : 'auto';
    applyView(v);
    store(LS_VIEW, v);
    var label = v === 'phone' ? '폰 크기' : (v === 'wide' ? '넓은 화면' : '자동 화면');
    toast(label + ' 모드로 바꿨어요');
  }

  function isStandaloneApp() {
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
      if (window.navigator && window.navigator.standalone) return true;
    } catch (e) { /* 무시 */ }
    return false;
  }

  function isMobileUa() {
    return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
  }

  function updateInstallUi() {
    if (!els.btnInstallApp || !els.installHint) return;
    if (isStandaloneApp()) {
      els.btnInstallApp.textContent = '✅ 앱으로 실행 중';
      els.btnInstallApp.disabled = true;
      els.installHint.textContent = '이미 모바일·PC 앱으로 설치되어 실행 중이에요.';
      return;
    }
    els.btnInstallApp.disabled = false;
    if (deferredInstall) {
      els.btnInstallApp.textContent = '📱 휴대폰·PC에 앱 설치';
      els.installHint.textContent = '누르면 홈 화면·바탕화면에 독립 앱 아이콘으로 바로 설치해요.';
    } else if (/KAKAOTALK/i.test(navigator.userAgent || '')) {
      els.btnInstallApp.textContent = '📱 크롬으로 열어서 앱 설치';
      els.installHint.textContent = '카톡 안에서는 설치가 안 돼요. 버튼을 누르거나 우측 하단 ⋮ → "다른 브라우저로 열기" 후 설치해 주세요.';
    } else if (/iPhone|iPad|iPod/i.test(navigator.userAgent || '')) {
      els.btnInstallApp.textContent = '📱 아이폰 홈 화면에 추가 안내';
      els.installHint.textContent = '사파리 하단 공유(↑) 버튼 → "홈 화면에 추가"를 누르면 앱처럼 바로 열려요.';
    } else if (isMobileUa()) {
      els.btnInstallApp.textContent = '📱 모바일 앱 설치 안내';
      els.installHint.textContent = '크롬·삼성인터넷 메뉴(⋮) → "앱 설치" 또는 "홈 화면에 추가"를 누르면 앱 아이콘이 생겨요.';
    } else {
      els.btnInstallApp.textContent = '📱 휴대폰·PC에 앱 설치 안내';
      els.installHint.textContent = '브라우저 주소창 오른쪽 설치(⊕)나 메뉴 → "앱 설치"를 누르면 단독 창 앱으로 설치할 수 있어요.';
    }
  }

  function updateNotifyUi() {
    if (!els.btnToggleNotify) return;
    els.btnToggleNotify.setAttribute('aria-pressed', notifyEnabled ? 'true' : 'false');
    els.btnToggleNotify.textContent = notifyEnabled
      ? '🔔 알림 켜짐 (소리·브라우저 알림)'
      : '🔕 알림 꺼짐 (눌러서 켜기)';
  }

  function toggleNotify() {
    notifyEnabled = !notifyEnabled;
    store(LS_NOTIFY, notifyEnabled ? '1' : '0');
    updateNotifyUi();
    if (notifyEnabled) {
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        try { Notification.requestPermission(); } catch (e) { /* 무시 */ }
      }
      playNotifyTone();
      toast('새 메시지·호출 알림을 켰어요');
    } else {
      toast('알림을 껐어요');
    }
  }

  function playNotifyTone() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      var ctx = new Ctx();
      var now = ctx.currentTime;
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(784, now);
      osc.frequency.setValueAtTime(1046.5, now + 0.09);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.25);
    } catch (e) { /* 무시 */ }
  }

  function showBrowserNotice(title, body) {
    try {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      var n = new Notification(title || '합동 비서실', {
        body: String(body || '').slice(0, 120),
        icon: './icon-192.png'
      });
      setTimeout(function () { try { n.close(); } catch (e) { /* 무시 */ } }, 4500);
    } catch (e) { /* 무시 */ }
  }

  function startReply(it, authorName) {
    if (!it) return;
    replyDraft = {
      id: it.id,
      authorName: authorName || person(it.author).name,
      text: String(it.text || '').replace(/\s+/g, ' ').trim().slice(0, 100)
    };
    if (els.replyBarWho) els.replyBarWho.textContent = '↩️ ' + replyDraft.authorName + ' 에게 답장';
    if (els.replyBarText) els.replyBarText.textContent = replyDraft.text;
    if (els.replyBar) els.replyBar.hidden = false;
    if (els.input) {
      try { els.input.focus(); } catch (e) { /* 무시 */ }
    }
  }

  function clearReply() {
    replyDraft = null;
    if (els.replyBar) els.replyBar.hidden = true;
  }

  function toggleReaction(it, emoji) {
    if (!ROOM || !it || !it.id || String(it.key || '').indexOf('m:') !== 0) return;
    var msgObj = isObj(db.messages) && isObj(db.messages[it.id]) ? db.messages[it.id] : null;
    if (!msgObj) return;
    if (!isObj(msgObj.reactions)) msgObj.reactions = {};
    if (!isObj(msgObj.reactions[emoji])) msgObj.reactions[emoji] = {};
    var active = !!msgObj.reactions[emoji][me];
    var patch = {};
    if (active) {
      delete msgObj.reactions[emoji][me];
      patch['messages/' + it.id + '/reactions/' + emoji + '/' + me] = null;
    } else {
      msgObj.reactions[emoji][me] = true;
      patch['messages/' + it.id + '/reactions/' + emoji + '/' + me] = true;
    }
    render(true);
    patchRoom(patch).catch(function () {
      toast('반응 저장에 실패했어요');
    });
  }

  function pinNotice(it, authorName) {
    if (!ROOM || !it) return;
    if (!isHost()) {
      toast('공지는 방장만 할 수 있어요');
      return;
    }
    var txt = String(it.text || '').trim();
    if (!txt && it.media && it.media.name) txt = '🎬 ' + it.media.name;
    var notice = {
      id: it.id,
      text: txt.slice(0, 500),
      authorName: authorName || '',
      ts: Date.now()
    };
    db.pinnedNotice = notice;
    renderNoticeBar();
    patchRoom({ pinnedNotice: notice }).then(function () {
      toast('📌 공지로 등록했어요');
    }).catch(function () {
      toast('공지 고정에 실패했어요');
    });
  }

  function unpinNotice() {
    if (!ROOM) return;
    if (!isHost()) {
      toast('공지는 방장만 내릴 수 있어요');
      return;
    }
    db.pinnedNotice = null;
    renderNoticeBar();
    patchRoom({ pinnedNotice: null }).then(function () {
      toast('공지를 내렸어요');
    }).catch(function () {
      toast('공지 해제에 실패했어요');
    });
  }

  function closeMsgMenu() {
    if (els.msgMenuWrap) els.msgMenuWrap.hidden = true;
  }

  function copyMessageText(it) {
    var txt = String((it && it.text) || '').trim();
    if (!txt && it && it.media && it.media.name) txt = it.media.name;
    if (!txt) {
      toast('복사할 내용이 없어요');
      return;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () {
        toast('📋 내용을 복사했어요');
      }).catch(function () {
        toast('복사에 실패했어요');
      });
      return;
    }
    try {
      var ta = document.createElement('textarea');
      ta.value = txt;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      toast('📋 내용을 복사했어요');
    } catch (e) {
      toast('복사에 실패했어요');
    }
  }

  function deleteMessage(it) {
    if (!ROOM || !it || !it.id) return;
    if (!isHost()) {
      toast('메시지 삭제는 방장만 할 수 있어요');
      return;
    }
    if (it.pending) {
      pending = pending.filter(function (p) { return p.id !== it.id; });
      savePending();
      render(true);
      toast('🗑️ 삭제했어요');
      return;
    }
    var patch = {};
    patch['messages/' + it.id] = null;
    if (it.taskId) patch['tasks/' + it.taskId] = null;
    if (Array.isArray(it.taskIds)) {
      it.taskIds.forEach(function (tid) {
        if (tid) patch['tasks/' + tid] = null;
      });
    }
    if (isObj(db.pinnedNotice) && db.pinnedNotice.id === it.id) {
      patch.pinnedNotice = null;
      db.pinnedNotice = null;
      renderNoticeBar();
    }
    if (isObj(db.messages)) delete db.messages[it.id];
    render(true);
    patchRoom(patch).then(function () {
      toast('🗑️ 메시지를 삭제했어요');
    }).catch(function () {
      toast('삭제에 실패했어요');
      pull();
    });
  }

  function openMsgMenu(it, p) {
    if (!els.msgMenuWrap || !els.msgMenuList || !it) return;
    var whoName = (p && p.name) ? p.name : person(it.author).name;
    if (els.msgMenuWho) els.msgMenuWho.textContent = whoName + ' · ' + hhmm(it.ts);
    if (els.msgMenuPreview) {
      var prev = String(it.text || '').trim();
      if (!prev && it.media && it.media.name) prev = '🎬 ' + it.media.name;
      els.msgMenuPreview.textContent = prev || '(내용 없음)';
    }
    els.msgMenuList.textContent = '';

    var actions = [];
    if (isHost()) {
      actions.push({
        label: '📌 공지하기',
        run: function () { pinNotice(it, whoName); }
      });
    }
    actions.push({
      label: '↩️ 답장하기',
      run: function () { setReply(it, whoName); }
    });
    actions.push({
      label: '📋 내용 복사',
      run: function () { copyMessageText(it); }
    });
    actions.push({
      label: '👍 좋아요',
      run: function () { toggleReaction(it, '👍'); }
    });
    if (isHost()) {
      actions.push({
        label: '🗑️ 삭제하기',
        danger: true,
        run: function () { deleteMessage(it); }
      });
    }

    actions.forEach(function (act) {
      var btn = el('button', 'msg-menu-btn' + (act.danger ? ' is-danger' : ''));
      btn.type = 'button';
      btn.textContent = act.label;
      btn.addEventListener('click', function () {
        closeMsgMenu();
        act.run();
      });
      els.msgMenuList.appendChild(btn);
    });
    els.msgMenuWrap.hidden = false;
  }

  function toggleFilterBar() {
    if (!els.filterBar) return;
    var nextHidden = !els.filterBar.hidden;
    els.filterBar.hidden = nextHidden;
    if (els.btnSearch) els.btnSearch.setAttribute('aria-expanded', nextHidden ? 'false' : 'true');
    if (!nextHidden && els.filterQuery) {
      els.filterQuery.focus();
    } else if (nextHidden) {
      filterQuery = '';
      if (els.filterQuery) els.filterQuery.value = '';
      render(true);
    }
  }

  var filterChipsSig = '';

  function renderFilterChips(allItems) {
    if (!els.filterChips) return;
    var list = Array.isArray(allItems) ? allItems : [];
    var counts = {};
    var lastTs = {};
    var taskCount = 0;
    var totalCount = 0;
    list.forEach(function (it) {
      if (!it || it.sys) return;
      totalCount += 1;
      if (it.isTask) taskCount += 1;
      if (it.author) {
        counts[it.author] = (counts[it.author] || 0) + 1;
        var t = Number(it.ts) || 0;
        if (t > (lastTs[it.author] || 0)) lastTs[it.author] = t;
      }
    });

    var specs = [
      { id: 'all', label: '전체', count: totalCount, lastTs: 0, member: false },
      { id: 'tasks', label: '⚡ 지시', count: taskCount, lastTs: 0, member: false }
    ];
    if (isHost() && isObj(db.readReceipts)) {
      Object.keys(db.readReceipts).forEach(function (uid) {
        var rts = Number(db.readReceipts[uid]) || 0;
        if (rts > (lastTs[uid] || 0)) lastTs[uid] = rts;
      });
    }
    var order = ['p_pkl', 'p_goodholy', 'p_jaekyung', 'p_muse', 'u_mxk69ida76t', 'u_yayaya'];
    var seen = {};
    order.forEach(function (id) {
      if (id === 'u_mxk69ida76t' && !isObj(db.pickles[id]) && !counts[id]) return;
      seen[id] = true;
      specs.push({ id: id, label: person(id).name, count: counts[id] || 0, lastTs: lastTs[id] || 0, member: true });
    });
    allMemberIds().forEach(function (id) {
      if (seen[id]) return;
      seen[id] = true;
      specs.push({ id: id, label: person(id).name, count: counts[id] || 0, lastTs: lastTs[id] || 0, member: true });
    });

    var sigStr = specs.map(function (s) {
      return s.id + ':' + s.label + ':' + s.count + ':' + (s.member ? relativeAgo(s.lastTs) + statusTier(s.lastTs) : '');
    }).join('|') + '@' + filterAuthor;
    if (sigStr === filterChipsSig) return;
    filterChipsSig = sigStr;

    els.filterChips.textContent = '';
    specs.forEach(function (s) {
      var btn = el('button', 'filter-chip');
      btn.type = 'button';
      btn.setAttribute('data-filter', s.id);
      btn.setAttribute('aria-pressed', s.id === filterAuthor ? 'true' : 'false');
      if (s.member) {
        var dot = el('span', 'status-dot ' + statusTier(s.lastTs));
        btn.appendChild(dot);
      }
      var lbl = document.createElement('span');
      lbl.textContent = s.label;
      btn.appendChild(lbl);
      if (s.member) {
        var ago = relativeAgo(s.lastTs);
        if (ago) {
          var sub = el('span', 'filter-cnt');
          sub.textContent = ago;
          btn.appendChild(sub);
          btn.title = s.label + ' · 마지막 활동 ' + hhmm(s.lastTs) + ' (' + ago + ' 전) · 총 ' + s.count + '건';
        } else {
          btn.title = s.label + ' · 아직 메시지 없음';
        }
      } else if (s.count > 0) {
        var cnt = el('span', 'filter-cnt');
        cnt.textContent = String(s.count);
        btn.appendChild(cnt);
      }
      els.filterChips.appendChild(btn);
    });
  }

  function syncFilterChips() {
    if (!els.filterChips) return;
    var chips = els.filterChips.querySelectorAll('[data-filter]');
    for (var i = 0; i < chips.length; i++) {
      chips[i].setAttribute('aria-pressed',
        chips[i].getAttribute('data-filter') === filterAuthor ? 'true' : 'false');
    }
  }

  function openSettings() {
    if (!els.settingsWrap) return;
    applyView(preferredView());
    updateNotifyUi();
    updateInstallUi();
    els.settingsWrap.hidden = false;
    if (els.btnSettings) els.btnSettings.setAttribute('aria-expanded', 'true');
  }

  function closeSettings() {
    if (!els.settingsWrap) return;
    els.settingsWrap.hidden = true;
    if (els.btnSettings) {
      els.btnSettings.setAttribute('aria-expanded', 'false');
      els.btnSettings.focus();
    }
  }

  function renderBoard() {
    if (!els.boardBody) return;
    var h = function (v) {
      return String(v == null ? '' : v)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    };
    var base = window.BOARD_DATA;
    if (!base || !base.summary) {
      els.boardBody.innerHTML = '<div class="board-row"><span class="board-row-main">불러온 현황 데이터가 없어요.</span></div>';
      return;
    }
    var d = base;
    var live = isObj(db.board_live) ? db.board_live : null;
    if (live && isObj(live.summary)) {
      var baseTs = Number(base.generated_ts) || 0;
      var liveTs = Number(live.updated_at) || 0;
      if (liveTs >= baseTs) {
        d = {
          summary: Object.assign({}, base.summary, live.summary),
          wins: Array.isArray(live.wins) ? live.wins : base.wins,
          fails: Array.isArray(live.fails) ? live.fails : base.fails,
          today_announce: Array.isArray(live.today_announce) ? live.today_announce : base.today_announce,
          today_deadline: base.today_deadline,
          by_date: base.by_date,
          login_breakdown: base.login_breakdown,
          rec: base.rec,
          ai: base.ai
        };
      }
    }
    var s = d.summary || {};
    var html = '<div class="board-grid">'
      + '<div class="board-stat"><div class="board-stat-k">총 응모 완료</div><div class="board-stat-v">' + h(s.done || 0) + '건</div></div>'
      + '<div class="board-stat"><div class="board-stat-k">참여 제외</div><div class="board-stat-v">' + h(s.skip || 0) + '건</div></div>'
      + '<div class="board-stat"><div class="board-stat-k">직접 참여 추천</div><div class="board-stat-v">' + h(s.recommended || 0) + '건</div></div>'
      + '<div class="board-stat"><div class="board-stat-k">AI 공모전</div><div class="board-stat-v">' + h((d.ai && d.ai.items ? d.ai.items.length : 0)) + '건</div></div>'
      + '<div class="board-stat"><div class="board-stat-k">📣 오늘 발표</div><div class="board-stat-v">' + h(s.today_announce || 0) + '건</div></div>'
      + '<div class="board-stat"><div class="board-stat-k">⏰ 오늘 마감</div><div class="board-stat-v">' + h(s.today_deadline || 0) + '건</div></div>'
      + '<div class="board-stat"><div class="board-stat-k">🎉 당첨</div><div class="board-stat-v">' + h(s.wins || 0) + '건</div></div>'
      + '<div class="board-stat"><div class="board-stat-k">🏆 수상</div><div class="board-stat-v">' + h(s.awards || 0) + '건</div></div>'
      + '<div class="board-stat"><div class="board-stat-k">❌ 당첨 실패</div><div class="board-stat-v">' + h(s.fails || 0) + '건</div></div>'
      + '</div>';
    if (Array.isArray(d.wins) && d.wins.length) {
      html += '<div><div class="board-sec-title">🎉 당첨 · 🏆 수상 내역</div><div class="board-list">';
      d.wins.slice(0, 6).forEach(function (w) {
        html += '<div class="board-row"><span class="board-row-main">' + (w.kind === 'award' ? '🏆 ' : '🎉 ') + h(w.t || w.o) + '</span><span class="board-row-sub">' + h(w.p || w.d || '') + '</span></div>';
      });
      html += '</div></div>';
    }
    var annList = Array.isArray(d.today_announce) ? d.today_announce : [];
    if (annList.length) {
      html += '<div><div class="board-sec-title">📣 오늘 발표 (' + h(annList.length) + '건)</div><div class="board-list">';
      annList.slice(0, 8).forEach(function (r) {
        html += '<div class="board-row"><span class="board-row-main">' + h(r.t || r.o) + '</span><span class="board-row-sub">' + h(r.a || r.p || '') + '</span></div>';
      });
      html += '</div></div>';
    }
    if (Array.isArray(d.fails) && d.fails.length) {
      html += '<div><div class="board-sec-title">❌ 당첨 실패 (' + h(d.fails.length) + '건)</div><div class="board-list">';
      d.fails.slice(0, 6).forEach(function (f) {
        html += '<div class="board-row"><span class="board-row-main">' + h(f.t || f.o) + '</span><span class="board-row-sub">' + h(f.n || f.d || '') + '</span></div>';
      });
      html += '</div></div>';
    }
    if (Array.isArray(d.today_deadline) && d.today_deadline.length) {
      html += '<div><div class="board-sec-title">⏰ 오늘 마감 (' + h(d.today_deadline.length) + '건)</div><div class="board-list">';
      d.today_deadline.slice(0, 6).forEach(function (r) {
        var st = r.st === 'done' ? '응모 완료' : (r.st === 'rec' ? '직접 추천' : '제외됨');
        html += '<div class="board-row"><span class="board-row-main">' + h(r.t || r.o) + '</span><span class="board-row-sub">' + h(st) + '</span></div>';
      });
      html += '</div></div>';
    }
    if (Array.isArray(d.by_date) && d.by_date.length) {
      html += '<div><div class="board-sec-title">최근 일자별 현황</div><div class="board-list">';
      d.by_date.slice(-5).reverse().forEach(function (r) {
        var sv = Number(r.s) || 0;
        var ct = Number(r.c) || 0;
        html += '<div class="board-row"><span class="board-row-main">' + h(r.d) + '</span><span class="board-row-sub">완료 ' + h(sv + ct) + '건 (설문 ' + h(sv) + ' · 공모전 ' + h(ct) + ')</span></div>';
      });
      html += '</div></div>';
    }
    if (Array.isArray(d.login_breakdown) && d.login_breakdown.length) {
      html += '<div><div class="board-sec-title">로그인·인증 필요 순위</div><div class="board-list">';
      d.login_breakdown.slice(0, 5).forEach(function (r) {
        var pct = Math.max(0, Math.min(100, Number(r.pct) || 0));
        html += '<div class="board-row-col">'
          + '<div class="board-row-top"><span class="board-row-main">' + h(r.label) + '</span><span class="board-row-sub">' + h(r.n) + '건 · ' + h(r.pct) + '%</span></div>'
          + '<div class="board-bar"><i style="width:' + pct + '%"></i></div>'
          + '</div>';
      });
      html += '</div></div>';
    }
    if (Array.isArray(d.rec) && d.rec.length) {
      html += '<div><div class="board-sec-title">직접 참여 추천 주요 건</div><div class="board-list">';
      d.rec.slice(0, 5).forEach(function (r) {
        html += '<div class="board-row"><span class="board-row-main">' + h(r.t || r.o || '추천 건') + '</span><span class="board-row-sub">' + h(r.d || '') + '</span></div>';
      });
      html += '</div></div>';
    }
    els.boardBody.innerHTML = html;
  }

  function openBoard() {
    if (me !== 'u_yayaya' || !els.boardWrap) return;
    renderBoard();
    els.boardWrap.hidden = false;
    if (els.btnBoard) els.btnBoard.setAttribute('aria-expanded', 'true');
  }

  function closeBoard() {
    if (!els.boardWrap) return;
    els.boardWrap.hidden = true;
    if (els.btnBoard) {
      els.btnBoard.setAttribute('aria-expanded', 'false');
      els.btnBoard.focus();
    }
  }

  function triggerInstallApp() {
    if (isStandaloneApp()) return;
    if (deferredInstall) {
      var promptEvt = deferredInstall;
      deferredInstall = null;
      try {
        promptEvt.prompt();
        if (promptEvt.userChoice) {
          promptEvt.userChoice.then(function (res) {
            if (res && res.outcome === 'accepted') toast('앱을 설치하고 있어요!');
            updateInstallUi();
          }).catch(function () { updateInstallUi(); });
        }
      } catch (e) {
        updateInstallUi();
      }
      return;
    }
    if (/KAKAOTALK/i.test(navigator.userAgent || '')) {
      location.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(location.href);
      return;
    }
    if (/iPhone|iPad|iPod/i.test(navigator.userAgent || '')) {
      toast('사파리 하단 공유(↑) → "홈 화면에 추가"를 눌러 주세요');
    } else if (isMobileUa()) {
      toast('브라우저 우측 메뉴(⋮) → "앱 설치" 또는 "홈 화면에 추가"를 눌러 주세요');
    } else {
      toast('브라우저 주소창 오른쪽 설치(⊕) 또는 메뉴 → 앱 설치를 눌러 주세요');
    }
  }

  function registerServiceWorker() {
    try {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('./sw.js').catch(function () { /* 무시 */ });
      }
    } catch (e) { /* 무시 */ }
  }

  /* ── 프로필 시트 ─────────────────────────────────────────────────────── */
  function openSheet() {
    if (!ROOM) return;
    var list = els.sheetList;
    list.textContent = '';
    list.setAttribute('role', 'radiogroup');

    var ids = ORDER.slice();
    allMemberIds().forEach(function (id) {
      if (ids.indexOf(id) === -1) ids.push(id);
    });

    ids.forEach(function (id) {
      var p = person(id);
      var row = el('button', 'who');
      row.type = 'button';
      row.setAttribute('role', 'radio');
      row.setAttribute('aria-checked', id === me ? 'true' : 'false');

      var av = el('span', 'who-avatar' + (isBot(p.kind) ? ' is-pickle' : ''));
      av.style.background = p.bg;
      av.style.color = p.fg;
      av.textContent = p.glyph;
      av.setAttribute('aria-hidden', 'true');

      var txt = el('span', 'who-text');
      var name = el('span', 'who-name');
      name.textContent = p.name;
      var role = el('span', 'who-role');
      role.textContent = p.role || (isBot(p.kind) ? '피클' : '사람');
      txt.appendChild(name);
      txt.appendChild(role);

      var check = el('span', 'who-check');
      check.textContent = '✓';
      check.hidden = id !== me;

      row.appendChild(av);
      row.appendChild(txt);
      row.appendChild(check);
      row.addEventListener('click', function () { chooseMe(id); });
      var rowWrap = el('div', 'who-row');
      rowWrap.appendChild(row);
      if (me === 'u_yayaya' && id !== 'u_yayaya') {
        var kickBtn = el('button', 'who-kick');
        kickBtn.type = 'button';
        kickBtn.textContent = '내보내기';
        kickBtn.addEventListener('click', function () { kickParticipant(id, p.name); });
        rowWrap.appendChild(kickBtn);
      }
      list.appendChild(rowWrap);
    });

    els.sheetWrap.hidden = false;
    els.mePill.setAttribute('aria-expanded', 'true');
    if (els.sheetClose) els.sheetClose.focus();
  }

  function kickParticipant(id, name) {
    if (!ROOM || !id || id === 'u_yayaya') return;
    var patch = {};
    patch['pickles/' + id] = null;
    patch['kicked/' + id] = true;
    if (isObj(db.pickles)) delete db.pickles[id];
    if (!isObj(db.kicked)) db.kicked = {};
    db.kicked[id] = true;
    if (me === id) me = 'u_yayaya';
    openSheet();
    updateHeader();
    patchRoom(patch).then(function () {
      toast((name || '참여자') + ' 님을 방에서 내보냈어요');
    }).catch(function () {
      toast('내보내기에 실패했어요');
    });
  }

  function closeSheet() {
    els.sheetWrap.hidden = true;
    els.mePill.setAttribute('aria-expanded', 'false');
    els.mePill.focus();
  }

  /* ── 친구 부르기 · 새 참여자 ───────────────────────────────────────── */
  function buildInviteUrl() {
    if (!ROOM) return '';
    var base = window.location.origin + window.location.pathname;
    var url = base + '#code=' + encodeURIComponent(ROOM);
    var name = els.inviteName
      ? String(els.inviteName.value || '').replace(/\s+/g, ' ').trim()
      : '';
    if (name) url += '&name=' + encodeURIComponent(name);
    return url;
  }

  function refreshInviteUrl() {
    if (els.inviteUrl) els.inviteUrl.value = buildInviteUrl();
  }

  function openInvite() {
    if (!ROOM || !els.inviteWrap) return;
    refreshInviteUrl();
    els.inviteWrap.hidden = false;
    if (els.btnInvite) els.btnInvite.setAttribute('aria-expanded', 'true');
    if (els.inviteName) els.inviteName.focus();
  }

  function closeInvite() {
    if (!els.inviteWrap) return;
    els.inviteWrap.hidden = true;
    if (els.btnInvite) {
      els.btnInvite.setAttribute('aria-expanded', 'false');
      els.btnInvite.focus();
    }
  }

  function copyText(text, onOk) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onOk).catch(function () {
        fallbackCopy(text, onOk);
      });
      return;
    }
    fallbackCopy(text, onOk);
  }

  function fallbackCopy(text, onOk) {
    try {
      if (els.inviteUrl) {
        els.inviteUrl.focus();
        els.inviteUrl.select();
        els.inviteUrl.setSelectionRange(0, text.length);
        if (document.execCommand && document.execCommand('copy')) {
          onOk();
          return;
        }
      }
    } catch (e) { /* 무시 */ }
    toast('링크를 길게 눌러 복사해 주세요');
  }

  function copyInviteLink() {
    var url = buildInviteUrl();
    if (!url) return;
    copyText(url, function () {
      toast('초대 링크를 복사했어요 · 붙여넣기하면 비번 없이 바로 들어와요');
    });
  }

  function findHumanByName(name) {
    var target = String(name || '').trim();
    if (!target || !isObj(db.pickles)) return '';
    var keys = Object.keys(db.pickles);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var p = db.pickles[k];
      if (p && String(p.name || '').trim() === target) {
        return k;
      }
    }
    return '';
  }

  function ensureFriendAndSelect(rawName, silent) {
    var name = String(rawName || '').replace(/\s+/g, ' ').trim();
    if (!name || !ROOM) return;
    var existingId = findHumanByName(name);
    if (existingId) {
      chooseMe(existingId);
      updateHeader();
      if (!silent) toast(name + ' 님으로 입장했어요');
      return;
    }
    var newId = uid('u_');
    var friend = {
      id: newId,
      name: name,
      role: '참여자',
      kind: 'human',
      handle: '',
      owner: name,
      createdAt: SV_TS,
      updatedAt: SV_TS
    };
    var patch = {};
    patch['pickles/' + newId] = friend;
    if (!isObj(db.pickles)) db.pickles = {};
    db.pickles[newId] = friend;
    chooseMe(newId);
    updateHeader();
    patchRoom(patch).then(function () {
      toast(name + ' 님으로 참여했어요');
    }).catch(function () {
      toast('참여 저장에 실패했어요 · 다시 시도해 주세요');
    });
  }

  function joinAsNewFriend(e) {
    e.preventDefault();
    if (!ROOM || !els.joinAsInput) return;
    var name = String(els.joinAsInput.value || '').replace(/\s+/g, ' ').trim();
    if (!name) {
      toast('이름을 입력해 주세요');
      els.joinAsInput.focus();
      return;
    }
    els.joinAsInput.value = '';
    ensureFriendAndSelect(name, false);
  }

  function openWelcomeName() {
    if (!els.welcomeNameWrap) return;
    els.welcomeNameWrap.hidden = false;
    if (els.welcomeNameInput) {
      setTimeout(function () { try { els.welcomeNameInput.focus(); } catch (e) { /* 무시 */ } }, 60);
    }
  }

  function closeWelcomeName() {
    if (!els.welcomeNameWrap) return;
    els.welcomeNameWrap.hidden = true;
  }

  function submitWelcomeName(e) {
    e.preventDefault();
    if (!els.welcomeNameInput) return;
    var name = String(els.welcomeNameInput.value || '').replace(/\s+/g, ' ').trim();
    if (!name) {
      toast('내 이름을 입력해 주세요');
      els.welcomeNameInput.focus();
      return;
    }
    els.welcomeNameInput.value = '';
    closeWelcomeName();
    ensureFriendAndSelect(name, false);
  }

  function readInviteFromUrl() {
    var rawHash = String(window.location.hash || '').replace(/^#/, '');
    var rawSearch = String(window.location.search || '').replace(/^\?/, '');
    var sources = [rawHash, rawSearch];
    var code = '';
    var name = '';
    for (var i = 0; i < sources.length; i++) {
      var s = sources[i];
      if (!s) continue;
      var parts = s.split('&');
      for (var j = 0; j < parts.length; j++) {
        var kv = parts[j].split('=');
        var k = decodeURIComponent(kv[0] || '');
        if (kv.length > 1) {
          var v = decodeURIComponent(kv.slice(1).join('=') || '').trim();
          if ((k === 'code' || k === 'join' || k === 'room') && v && !code) code = v;
          if ((k === 'name' || k === 'as') && v && !name) name = v;
        }
      }
      if (!code && i === 0 && CODE_RE.test(s) && s.length >= MIN_CODE) {
        code = s;
      }
    }
    return code ? { code: code, name: name } : null;
  }

  function clearInviteFromUrl() {
    try {
      if (window.history && window.history.replaceState) {
        window.history.replaceState(null, '', window.location.pathname);
      }
    } catch (e) { /* 무시 */ }
  }

  function chooseMe(id) {
    me = id;
    store(LS_ME, id);
    closeSheet();
    updateIdentity();
    sig = '';
    render(false);
  }

  /* ── 토스트 ─────────────────────────────────────────────────────────── */
  function toast(message) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.hidden = true; }, 2800);
  }

  /* ── 시작 ───────────────────────────────────────────────────────────── */
  function resolveMe() {
    var saved = read(LS_ME);
    if (saved && (ORDER.indexOf(saved) !== -1 || (isObj(db.pickles) && isObj(db.pickles[saved])))) {
      return saved;
    }
    return 'u_yayaya';
  }

  function bindGate() {
    els.gateForm.addEventListener('submit', function (e) {
      e.preventDefault();
      if (unlocking) return;
      tryUnlock(els.gateInput.value, false);
    });

    els.gateEye.addEventListener('click', function () {
      var show = els.gateInput.type === 'password';
      els.gateInput.type = show ? 'text' : 'password';
      els.gateEye.setAttribute('aria-pressed', show ? 'true' : 'false');
      els.gateEye.textContent = show ? '🙈' : '👁';
      try { els.gateInput.focus(); } catch (e) { /* 무시 */ }
    });

    els.gateInput.addEventListener('input', function () {
      if (!els.gateError.hidden) gateError('');
    });
  }

  function openLinkSheet() {
    if (!els.linkWrap) return;
    if (els.linkUrlInput) els.linkUrlInput.value = '';
    if (els.linkTitleInput) els.linkTitleInput.value = '';
    els.linkWrap.hidden = false;
    setTimeout(function () {
      if (els.linkUrlInput) els.linkUrlInput.focus();
    }, 60);
  }

  function closeLinkSheet() {
    if (!els.linkWrap) return;
    els.linkWrap.hidden = true;
  }

  function submitLinkForm(e) {
    e.preventDefault();
    var rawUrl = els.linkUrlInput ? els.linkUrlInput.value : '';
    var url = normalizeUrl(rawUrl);
    if (!url) {
      toast('올바른 링크 주소를 입력해 주세요');
      if (els.linkUrlInput) els.linkUrlInput.focus();
      return;
    }
    var memo = els.linkTitleInput ? String(els.linkTitleInput.value || '').replace(/\s+/g, ' ').trim() : '';
    var text = memo ? ('🔗 ' + memo + '\n' + url) : url;
    if (sendText(text, false)) {
      closeLinkSheet();
      toast('🔗 링크를 올렸어요');
    }
  }

  function bindChat() {
    els.btnSend.addEventListener('click', send);

    if (els.btnAttach && els.videoInput) {
      els.btnAttach.addEventListener('click', function () {
        if (!uploadingVideo) els.videoInput.click();
      });
      els.videoInput.addEventListener('change', function () {
        var file = els.videoInput.files && els.videoInput.files[0];
        if (file) uploadVideoFile(file);
      });
    }
    if (els.btnLink) els.btnLink.addEventListener('click', openLinkSheet);
    if (els.linkClose) els.linkClose.addEventListener('click', closeLinkSheet);
    if (els.linkDim) els.linkDim.addEventListener('click', closeLinkSheet);
    if (els.linkForm) els.linkForm.addEventListener('submit', submitLinkForm);

    els.input.addEventListener('input', function () {
      autoGrow();
      syncSendBtn();
    });

    els.input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        send();
      }
    });

    els.input.addEventListener('focus', function () {
      setTimeout(function () { scrollBottom(false); }, 120);
    });

    els.chips.addEventListener('click', function (e) {
      var nail = e.target;
      var chip = nail && nail.closest ? nail.closest('[data-mention]') : null;
      if (chip) insertMention(chip.getAttribute('data-mention'));
    });

    els.chipMode.addEventListener('click', function () {
      directive = !directive;
      els.chipMode.setAttribute('aria-pressed', directive ? 'true' : 'false');
      toast(directive ? '⚡ 지시 모드 켜짐 · 보내는 메시지가 지시로 접수돼요' : '지시 모드 꺼짐');
      els.input.focus();
    });

    els.btnTheme.addEventListener('click', toggleTheme);
    if (els.btnSettings) els.btnSettings.addEventListener('click', openSettings);
    if (els.settingsClose) els.settingsClose.addEventListener('click', closeSettings);
    if (els.settingsDim) els.settingsDim.addEventListener('click', closeSettings);
    if (els.viewModeGroup) {
      els.viewModeGroup.addEventListener('click', function (e) {
        var nail = e.target;
        var btn = nail && nail.closest ? nail.closest('[data-view]') : null;
        if (btn) setViewMode(btn.getAttribute('data-view'));
      });
    }
    if (els.btnInstallApp) els.btnInstallApp.addEventListener('click', triggerInstallApp);
    if (els.btnToggleNotify) els.btnToggleNotify.addEventListener('click', toggleNotify);
    if (els.btnSearch) els.btnSearch.addEventListener('click', toggleFilterBar);
    if (els.btnFilterClose) els.btnFilterClose.addEventListener('click', toggleFilterBar);
    if (els.filterQuery) {
      els.filterQuery.addEventListener('input', function () {
        filterQuery = els.filterQuery.value || '';
        render(true);
      });
    }
    if (els.filterChips) {
      els.filterChips.addEventListener('click', function (e) {
        var nail = e.target;
        var chip = nail && nail.closest ? nail.closest('[data-filter]') : null;
        if (chip) {
          filterAuthor = chip.getAttribute('data-filter') || 'all';
          syncFilterChips();
          render(true);
        }
      });
    }
    if (els.noticeBarMain) {
      els.noticeBarMain.addEventListener('click', function () {
        if (!els.noticeBar) return;
        var open = els.noticeBar.classList.toggle('is-open');
        els.noticeBarMain.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
    }
    if (els.btnUnpin) els.btnUnpin.addEventListener('click', unpinNotice);
    if (els.btnReplyCancel) els.btnReplyCancel.addEventListener('click', clearReply);

    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredInstall = e;
      updateInstallUi();
    });

    window.addEventListener('appinstalled', function () {
      deferredInstall = null;
      updateInstallUi();
      toast('합동 비서실 앱이 바탕화면에 설치됐어요!');
    });
    els.btnLock.addEventListener('click', lockRoom);
    els.mePill.addEventListener('click', openSheet);
    els.sheetClose.addEventListener('click', closeSheet);
    els.sheetDim.addEventListener('click', closeSheet);
    if (els.joinAsForm) els.joinAsForm.addEventListener('submit', joinAsNewFriend);
    if (els.btnInvite) els.btnInvite.addEventListener('click', openInvite);
    if (els.btnBoard) els.btnBoard.addEventListener('click', openBoard);
    if (els.boardClose) els.boardClose.addEventListener('click', closeBoard);
    if (els.boardDim) els.boardDim.addEventListener('click', closeBoard);
    if (els.msgMenuClose) els.msgMenuClose.addEventListener('click', closeMsgMenu);
    if (els.msgMenuDim) els.msgMenuDim.addEventListener('click', closeMsgMenu);
    if (els.inviteClose) els.inviteClose.addEventListener('click', closeInvite);
    if (els.inviteDim) els.inviteDim.addEventListener('click', closeInvite);
    if (els.inviteName) els.inviteName.addEventListener('input', refreshInviteUrl);
    if (els.btnCopyInvite) els.btnCopyInvite.addEventListener('click', copyInviteLink);
    if (els.welcomeNameForm) els.welcomeNameForm.addEventListener('submit', submitWelcomeName);
    if (els.welcomeNameDim) els.welcomeNameDim.addEventListener('click', closeWelcomeName);
    if (els.inviteUrl) {
      els.inviteUrl.addEventListener('click', function () {
        try { els.inviteUrl.select(); } catch (e) { /* 무시 */ }
      });
    }

    if (els.btnJump) {
      els.btnJump.addEventListener('click', function () { scrollBottom(true); });
      els.feed.addEventListener('scroll', updateJump, { passive: true });
    }

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && els.linkWrap && !els.linkWrap.hidden) {
        closeLinkSheet();
        return;
      }
      if (e.key === 'Escape' && els.settingsWrap && !els.settingsWrap.hidden) {
        closeSettings();
        return;
      }
      if (e.key === 'Escape' && els.inviteWrap && !els.inviteWrap.hidden) {
        closeInvite();
        return;
      }
      if (e.key === 'Escape' && !els.sheetWrap.hidden) {
        closeSheet();
        return;
      }
      /* 입력 중이 아닐 때만 단축키 */
      var tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.isComposing) return;
      if (e.key === 't' || e.key === 'T') toggleTheme();
    });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        poll();
        flushPending();
      }
    });

    window.addEventListener('online', function () { poll(); flushPending(); });
    window.addEventListener('focus', function () { if (!document.hidden) poll(); });
  }

  function boot() {
    els = {
      head: document.querySelector('.room-head'),
      feed: document.getElementById('chatFeed'),
      memberCount: document.getElementById('memberCount'),
      connPill: document.getElementById('connPill'),
      connText: document.getElementById('connText'),
      btnTheme: document.getElementById('btnTheme'),
      themeIcon: document.getElementById('themeIcon'),
      btnSettings: document.getElementById('btnSettings'),
      settingsWrap: document.getElementById('settingsWrap'),
      settingsDim: document.getElementById('settingsDim'),
      settingsClose: document.getElementById('settingsClose'),
      viewModeGroup: document.getElementById('viewModeGroup'),
      btnInstallApp: document.getElementById('btnInstallApp'),
      installHint: document.getElementById('installHint'),
      btnToggleNotify: document.getElementById('btnToggleNotify'),
      btnSearch: document.getElementById('btnSearch'),
      filterBar: document.getElementById('filterBar'),
      filterQuery: document.getElementById('filterQuery'),
      btnFilterClose: document.getElementById('btnFilterClose'),
      filterChips: document.getElementById('filterChips'),
      noticeBar: document.getElementById('noticeBar'),
      noticeBarMain: document.getElementById('noticeBarMain'),
      noticeBarText: document.getElementById('noticeBarText'),
      btnUnpin: document.getElementById('btnUnpin'),
      replyBar: document.getElementById('replyBar'),
      replyBarWho: document.getElementById('replyBarWho'),
      replyBarText: document.getElementById('replyBarText'),
      btnReplyCancel: document.getElementById('btnReplyCancel'),
      btnLock: document.getElementById('btnLock'),
      mePill: document.getElementById('mePill'),
      meAvatar: document.getElementById('meAvatar'),
      meName: document.getElementById('meName'),
      headHint: document.getElementById('headHint'),
      chips: document.getElementById('chips'),
      chipMode: document.getElementById('chipMode'),
      input: document.getElementById('input'),
      btnAttach: document.getElementById('btnAttach'),
      btnLink: document.getElementById('btnLink'),
      videoInput: document.getElementById('videoInput'),
      uploadBar: document.getElementById('uploadBar'),
      uploadText: document.getElementById('uploadText'),
      uploadFill: document.getElementById('uploadFill'),
      btnSend: document.getElementById('btnSend'),
      btnJump: document.getElementById('btnJump'),
      sendAs: document.getElementById('sendAs'),
      sheetWrap: document.getElementById('sheetWrap'),
      sheetDim: document.getElementById('sheetDim'),
      sheetList: document.getElementById('sheetList'),
      sheetClose: document.getElementById('sheetClose'),
      joinAsForm: document.getElementById('joinAsForm'),
      joinAsInput: document.getElementById('joinAsInput'),
      btnInvite: document.getElementById('btnInvite'),
      btnBoard: document.getElementById('btnBoard'),
      boardWrap: document.getElementById('boardWrap'),
      boardDim: document.getElementById('boardDim'),
      boardBody: document.getElementById('boardBody'),
      boardClose: document.getElementById('boardClose'),
      msgMenuWrap: document.getElementById('msgMenuWrap'),
      msgMenuDim: document.getElementById('msgMenuDim'),
      msgMenuWho: document.getElementById('msgMenuWho'),
      msgMenuPreview: document.getElementById('msgMenuPreview'),
      msgMenuList: document.getElementById('msgMenuList'),
      msgMenuClose: document.getElementById('msgMenuClose'),
      inviteWrap: document.getElementById('inviteWrap'),
      inviteDim: document.getElementById('inviteDim'),
      inviteName: document.getElementById('inviteName'),
      inviteUrl: document.getElementById('inviteUrl'),
      btnCopyInvite: document.getElementById('btnCopyInvite'),
      inviteClose: document.getElementById('inviteClose'),
      linkWrap: document.getElementById('linkWrap'),
      linkDim: document.getElementById('linkDim'),
      linkForm: document.getElementById('linkForm'),
      linkUrlInput: document.getElementById('linkUrlInput'),
      linkTitleInput: document.getElementById('linkTitleInput'),
      linkClose: document.getElementById('linkClose'),
      welcomeNameWrap: document.getElementById('welcomeNameWrap'),
      welcomeNameDim: document.getElementById('welcomeNameDim'),
      welcomeNameForm: document.getElementById('welcomeNameForm'),
      welcomeNameInput: document.getElementById('welcomeNameInput'),
      toast: document.getElementById('toast'),
      gate: document.getElementById('roomGate'),
      gateForm: document.getElementById('gateForm'),
      gateInput: document.getElementById('gateInput'),
      gateEye: document.getElementById('gateEye'),
      gateError: document.getElementById('gateError'),
      gateSubmit: document.getElementById('gateSubmit'),
      gateFoot: document.getElementById('gateFoot')
    };

    applyTheme(preferredTheme());
    applyView(preferredView());
    notifyEnabled = read(LS_NOTIFY) === '1';
    updateNotifyUi();
    registerServiceWorker();
    db = normalize(null);
    updateIdentity();
    updateHeader();
    render(true);

    bindChat();
    bindGate();
    syncSendBtn();

    if (!DB_URL) {
      showGate('설정(config.js)에 databaseURL 이 없어요');
      return;
    }

    /* 초대 링크(#code=...&name=...)가 있으면 주소를 정리한 뒤 비번 입력 없이 바로 입장한다. */
    var invited = readInviteFromUrl();
    if (invited && invited.code) {
      pendingInvite = invited;
      clearInviteFromUrl();
      tryUnlock(invited.code, false);
      return;
    }

    /* 저장된 방 코드가 있으면 바로 들어가 본다. */
    var saved = read(LS_CODE) || '';
    if (saved) tryUnlock(saved, true);
    else showGate('');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
