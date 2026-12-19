/* Life OS — Integrações Google (Agenda, Tarefas, YouTube, Contatos)
 * Usa o login do Google (Google Identity Services). Só o ID de cliente público fica aqui.
 * Lê/grava os dados do app pela ponte window.__LOS (criada no index.html).
 */
(function () {
  'use strict';

  var CLIENT_ID = '869382451076-kb5l64fqbcggaa9hbokh8tjhm9qm35a2.apps.googleusercontent.com';
  var SCOPES = [
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
    'https://www.googleapis.com/auth/tasks',
    'https://www.googleapis.com/auth/youtube.readonly',
    'https://www.googleapis.com/auth/contacts.readonly'
  ].join(' ');
  var KEY = 'plos:google';
  var TZ = (Intl.DateTimeFormat().resolvedOptions().timeZone) || 'America/Sao_Paulo';

  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  var S = load();
  // v57: o modo simples não trava mais o acesso permanente (a v56 gravava noServer ao entrar com o Google)
  if (S.noServer) { delete S.noServer; save(); }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} }
  function LOS() { return window.__LOS; }
  function tokenOk() { return !!(S.token && S.exp && Date.now() < S.exp - 60000); }
  function has(scopePart) { return !S.scopes || S.scopes.indexOf(scopePart) >= 0; }

  /* ---------- utilidades ---------- */
  function pad(n) { return String(n).padStart(2, '0'); }
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function hm(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function addDays(s, n) { var p = s.split('-').map(Number); var d = new Date(p[0], p[1] - 1, p[2] + n); return ymd(d); }
  function today() { return ymd(new Date()); }
  // registro alterado no app depois da última sincronização (tolerância de 5 s, pois cada gravação atualiza updatedAt)
  function chg(r) { return !!(r.gSyncedAt && r.updatedAt && (new Date(r.updatedAt) - new Date(r.gSyncedAt)) > 5000); }

  /* ---------- acesso permanente (servidor no Supabase guarda a chave de renovação do Google) ---------- */
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function cloudSession() { try { var c = JSON.parse(localStorage.getItem('plos:cloud')); return c && c.session ? c.session : null; } catch (e) { return null; } }
  async function cloudJwt() { // o próprio app renova o login dele; aqui só espera o token estar fresco
    for (var i = 0; i < 24; i++) { var s = cloudSession(); if (s && s.access && s.expiresAt - Date.now() > 30000) return s.access; await sleep(500); }
    return null;
  }
  async function fnCall(body) {
    var cfg = window.LIFEOS_CONFIG || {}; var jwt = await cloudJwt();
    if (!cfg.url || !jwt) throw new Error('Entre na sua conta do Life OS primeiro.');
    var r = await fetch(cfg.url + '/functions/v1/google-auth', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + jwt, apikey: cfg.anonKey }, body: JSON.stringify(body) });
    var j = {}; try { j = await r.json(); } catch (e) {}
    if (!r.ok) { var er = new Error((j && (j.error || j.message)) || ('HTTP ' + r.status)); er.code = j && j.error; er.status = r.status; throw er; }
    return j;
  }
  var refreshing = null;
  function serverRefresh() {
    if (!S.server) return Promise.resolve(false);
    if (refreshing) return refreshing;
    refreshing = (async function () {
      try {
        var j = await fnCall({ action: 'refresh' });
        S.token = j.access_token; S.exp = Date.now() + (j.expires_in || 3600) * 1000; if (j.scope) S.scopes = j.scope; save(); return true;
      } catch (e) { if (e && e.code === 'reauth') { S.server = false; save(); } return false; }
      finally { refreshing = null; }
    })();
    return refreshing;
  }
  async function gfetch(url, opt, retried) {
    if (!tokenOk() && S.server) { await serverRefresh(); render(); }
    if (!tokenOk()) throw new Error('Conecte sua conta Google primeiro.');
    opt = opt || {};
    opt.headers = Object.assign({ Authorization: 'Bearer ' + S.token }, opt.headers || {});
    if (opt.body && typeof opt.body !== 'string') { opt.body = JSON.stringify(opt.body); opt.headers['Content-Type'] = 'application/json'; }
    var r = await fetch(url, opt);
    if (r.status === 401 && S.server && !retried) { S.exp = 0; if (await serverRefresh()) return gfetch(url, opt, true); }
    if (r.status === 401) { S.token = null; save(); render(); throw new Error('A sessão Google expirou. Clique em Conectar de novo.'); }
    if (r.status === 204) return null;
    var j = null; try { j = await r.json(); } catch (e) {}
    if (!r.ok) {
      var m = (j && j.error && (j.error.message || j.error)) || ('HTTP ' + r.status);
      throw new Error(typeof m === 'string' ? m : JSON.stringify(m));
    }
    return j;
  }

  /* ---------- login ---------- */
  function loadGIS(cb) {
    if (window.google && google.accounts && google.accounts.oauth2) return cb();
    var s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = cb; s.onerror = function () { toast('Não consegui carregar o login do Google.', true); };
    document.head.appendChild(s);
  }
  var TC = null, silent = false;
  function ensureTC(cb) {
    loadGIS(function () {
      if (!TC) {
        TC = google.accounts.oauth2.initTokenClient({
          client_id: CLIENT_ID, scope: SCOPES, hint: S.email || undefined,
          callback: function (r) {
            var wasSilent = silent; silent = false;
            if (r.error) { if (!wasSilent) toast('Google: ' + (r.error_description || r.error), true); return; }
            S.token = r.access_token; S.exp = Date.now() + (r.expires_in || 3600) * 1000;
            S.scopes = r.scope || ''; S.connectedOnce = true; save();
            loadEmail().then(function () { render(); if (S.auto !== false) syncAll(true); });
            render(); if (wasSilent) toast('Google reconectado.');
          },
          error_callback: function (e) { var wasSilent = silent; silent = false; if (!wasSilent) toast('Login cancelado (' + ((e && e.type) || 'erro') + ').', true); }
        });
      }
      cb();
    });
  }
  function connectImplicit() { ensureTC(function () { silent = false; TC.requestAccessToken({ prompt: S.connectedOnce ? '' : 'consent' }); }); }
  // Entrada com código: o servidor guarda a chave de renovação e o login passa a durar (sem pedir de novo)
  function connect() {
    if (!cloudSession() || S.noServer) return connectImplicit();
    loadGIS(function () {
      var cc = google.accounts.oauth2.initCodeClient({
        client_id: CLIENT_ID, scope: SCOPES, ux_mode: 'popup', prompt: 'consent', hint: S.email || undefined,
        callback: async function (r) {
          if (r.error) { toast('Google: ' + (r.error_description || r.error), true); return; }
          try {
            var j = await fnCall({ action: 'exchange', code: r.code });
            S.token = j.access_token; S.exp = Date.now() + (j.expires_in || 3600) * 1000; S.scopes = j.scope || ''; S.connectedOnce = true; S.server = !!j.stored; save();
            await loadEmail(); render();
            toast(S.server ? 'Google conectado para sempre neste login. Não precisa entrar de novo.' : 'Google conectado, mas sem acesso permanente (o Google não enviou a chave de renovação).');
            if (S.auto !== false) syncAll(true);
          } catch (e) {
            toast('Não consegui ativar o acesso permanente: ' + (e && e.message || e) + '. Use "Conectar (modo simples)".', true);
            S.noServer = true; save(); render();
          }
        },
        error_callback: function (e) { toast('Login cancelado (' + ((e && e.type) || 'erro') + ').', true); }
      });
      cc.requestCode();
    });
  }
  // O Google só dá 1 hora de acesso a sites. Quando vence, o primeiro toque na tela renova sozinho (sem pedir tudo de novo).
  var lastTry = 0;
  function refreshOnTap() {
    if (S.server) { if (!tokenOk() || S.exp - Date.now() < 4 * 60000) serverRefresh().then(render); return; }
    if (!S.connectedOnce || (tokenOk() && S.exp - Date.now() > 4 * 60000)) return;
    if (Date.now() - lastTry < 45000) return; lastTry = Date.now();
    ensureTC(function () { silent = true; try { TC.requestAccessToken({ prompt: '' }); } catch (e) { silent = false; } });
  }
  document.addEventListener('pointerdown', refreshOnTap, true);
  window.addEventListener('focus', refreshOnTap); document.addEventListener('visibilitychange', function () { if (!document.hidden) refreshOnTap(); }); setTimeout(refreshOnTap, 3000); setInterval(refreshOnTap, 5 * 60000);
  async function loadEmail() {
    try { var c = await gfetch('https://www.googleapis.com/calendar/v3/calendars/primary'); S.email = c && c.id; save(); } catch (e) {}
  }
  function disconnect() {
    if (S.server) { fnCall({ action: 'disconnect' }).catch(function () {}); S.server = false; }
    try { if (S.token && window.google && google.accounts) google.accounts.oauth2.revoke(S.token, function () {}); } catch (e) {}
    S.token = null; S.exp = 0; S.email = null; S.scopes = ''; S.connectedOnce = false; save(); render(); toast('Conta Google desconectada.');
  }

  /* ---------- AGENDA ---------- */
  function mapFromGoogle(g) {
    var o = { title: g.summary || '(sem título)', notes: g.description || undefined };
    if (g.start && g.start.date) { o.date = g.start.date; o.startTime = undefined; o.endTime = undefined; }
    else if (g.start && g.start.dateTime) {
      var s = new Date(g.start.dateTime); o.date = ymd(s); o.startTime = hm(s);
      if (g.end && g.end.dateTime) { var e = new Date(g.end.dateTime); o.endTime = (ymd(e) === o.date) ? hm(e) : undefined; }
    } else return null;
    return o;
  }
  function rrule(rec) {
    if (!rec || !rec.freq || rec.freq === 'nenhuma') return null;
    var r = 'RRULE:FREQ=';
    if (rec.freq === 'diaria') r += 'DAILY';
    else if (rec.freq === 'semanal') {
      r += 'WEEKLY';
      if (rec.weekdays && rec.weekdays.length) r += ';BYDAY=' + rec.weekdays.map(function (d) { return ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][d]; }).join(',');
    } else if (rec.freq === 'mensal') r += 'MONTHLY';
    else return null;
    return r;
  }
  function toGoogle(ev) {
    var b = { summary: ev.title, description: ev.notes || undefined };
    if (ev.startTime) {
      var s = new Date(ev.date + 'T' + ev.startTime + ':00');
      var e = ev.endTime ? new Date(ev.date + 'T' + ev.endTime + ':00') : new Date(s.getTime() + 3600000);
      if (e <= s) e = new Date(s.getTime() + 3600000);
      b.start = { dateTime: s.toISOString(), timeZone: TZ }; b.end = { dateTime: e.toISOString(), timeZone: TZ };
    } else { b.start = { date: ev.date }; b.end = { date: addDays(ev.date, 1) }; }
    var rr = rrule(ev.recurrence);
    if (rr) {
      if (ev.recurrence.until) rr += ';UNTIL=' + ev.recurrence.until.replace(/-/g, '') + (ev.startTime ? 'T235959Z' : '');
      b.recurrence = [rr];
    }
    return b;
  }

  // lista as agendas da conta (pessoal, família, etc.)
  async function listCalendars() {
    var r = await gfetch('https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=250');
    return (r.items || []).map(function (c) {
      var junk = /#holiday@group\.v\.calendar\.google\.com$|#contacts@group\.v\.calendar\.google\.com$|addressbook#contacts/.test(c.id);
      return { id: c.id, name: c.summaryOverride || c.summary || c.id, primary: !!c.primary, junk: junk };
    });
  }
  function selectedCalendars(all) {
    if (S.calSel) return all.filter(function (c) { return S.calSel.indexOf(c.id) >= 0; });
    return all.filter(function (c) { return !c.junk; }); // padrão: todas, menos feriados e aniversários automáticos
  }

  async function syncCalendar() {
    var st = { pulled: 0, updated: 0, removed: 0, pushed: 0, patched: 0, cals: 0 };
    var os = LOS(), t0 = today();
    var timeMin = new Date(addDays(t0, -30) + 'T00:00:00').toISOString();
    var timeMax = new Date(addDays(t0, 180) + 'T00:00:00').toISOString();
    var all = await listCalendars(); S.calList = all.map(function (c) { return { id: c.id, name: c.name, primary: c.primary, junk: c.junk }; }); save();
    var cals = selectedCalendars(all); st.cals = cals.length;
    var events = function () { return os.get().events; };
    detectDeleted('events');

    for (var ci = 0; ci < cals.length; ci++) {
      var cal = cals[ci], calKey = cal.primary ? 'primary' : cal.id;
      var items = [], pageToken = '';
      do {
        var q = 'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(cal.id) + '/events?singleEvents=true&showDeleted=true&maxResults=250&orderBy=startTime' +
          '&timeMin=' + encodeURIComponent(timeMin) + '&timeMax=' + encodeURIComponent(timeMax) + (pageToken ? '&pageToken=' + pageToken : '');
        var r = await gfetch(q); items = items.concat(r.items || []); pageToken = r.nextPageToken || '';
      } while (pageToken);
      var byG = function (id) { return events().find(function (e) { return e.gcalId === id && (e.gCal || 'primary') === calKey; }); };
      var tag = 'Agenda Google: ' + cal.name;
      for (var i = 0; i < items.length; i++) {
        var g = items[i], ex = byG(g.id);
        if (!ex && tomb('events')[calKey + '|' + g.id]) continue; // foi apagado aqui: não volta
        if (g.status === 'cancelled') { if (ex) { os.remove('events', ex.id, ex.title); st.removed++; } continue; }
        if (g.recurringEventId && byG(g.recurringEventId)) continue; // instância de evento recorrente criado pelo app
        var m = mapFromGoogle(g); if (!m) continue;
        m.notes = (m.notes ? m.notes + '\n' : '') + tag;
        if (!ex) {
          var n = os.upsert('events', Object.assign({ id: os.id(), category: 'pessoal', recurrence: { freq: 'nenhuma' }, occurrences: {}, gcalId: g.id, gCal: calKey, gCalName: cal.name, gUpdated: g.updated }, m), m.title);
          os.upsert('events', Object.assign({}, n, { gSyncedAt: n.updatedAt }), m.title); st.pulled++;
        } else if (g.updated && g.updated > (ex.gUpdated || '') && !chg(ex)) {
          var u = os.upsert('events', Object.assign({}, ex, m, { gUpdated: g.updated, gCalName: cal.name }), m.title);
          os.upsert('events', Object.assign({}, u, { gSyncedAt: u.updatedAt }), m.title); st.updated++;
        }
      }
    }
    // app -> Google (opcional; só para a agenda principal)
    if (S.push === true) {
      var t1 = today(), list = events().slice();
      for (var k = 0; k < list.length; k++) {
        var ev = list[k];
        if (ev.demo || !ev.date) continue;
        var rec = ev.recurrence && ev.recurrence.freq && ev.recurrence.freq !== 'nenhuma';
        if (!ev.gcalId) {
          var relevant = rec ? (!ev.recurrence.until || ev.recurrence.until >= t1) : ev.date >= addDays(t1, -7);
          if (!relevant) continue;
          var created = await gfetch('https://www.googleapis.com/calendar/v3/calendars/primary/events', { method: 'POST', body: toGoogle(ev) });
          var w = os.upsert('events', Object.assign({}, ev, { gcalId: created.id, gCal: 'primary', gUpdated: created.updated }), ev.title);
          os.upsert('events', Object.assign({}, w, { gSyncedAt: w.updatedAt }), ev.title); st.pushed++;
        } else if ((ev.gCal || 'primary') === 'primary' && chg(ev)) {
          var p = await gfetch('https://www.googleapis.com/calendar/v3/calendars/primary/events/' + encodeURIComponent(ev.gcalId), { method: 'PATCH', body: toGoogle(ev) });
          var w2 = os.upsert('events', Object.assign({}, ev, { gUpdated: p.updated }), ev.title);
          os.upsert('events', Object.assign({}, w2, { gSyncedAt: w2.updatedAt }), ev.title); st.patched++;
        }
      }
    }
    markSeen('events');
    return 'Agenda: ' + st.cals + ' agenda(s) lida(s) · ' + st.pulled + ' eventos novos, ' + st.updated + ' atualizados, ' + st.removed + ' removidos' +
      (S.push === true ? ' · ' + st.pushed + ' enviados e ' + st.patched + ' alterados no Google.' : '.');
  }

  /* ---------- TAREFAS ---------- */
  function norm(s) { return String(s || '').trim().toLowerCase(); }
  // Itens apagados no Life OS: lembra o que já estava ligado ao Google; se sumiu daqui, não deixa voltar na próxima sincronização
  function tomb(kind) { S.tomb = S.tomb || {}; return (S.tomb[kind] = S.tomb[kind] || {}); }
  var KEYS = {
    tasks: ['tasks', function (r) { return r.gtaskId; }],
    events: ['events', function (r) { return r.gcalId ? (r.gCal || 'primary') + '|' + r.gcalId : ''; }],
    videos: ['videos', function (r) { return r.ytId; }],
    dates: ['importantDates', function (r) { return r.gContact; }]
  };
  function markSeen(kind) {
    var os = LOS(), now = {}; os.get()[KEYS[kind][0]].forEach(function (r) { var k = KEYS[kind][1](r); if (k) now[k] = 1; });
    S.seen = S.seen || {}; S.seen[kind] = now; save();
  }
  function detectDeleted(kind) {
    S.seen = S.seen || {};
    var old = S.seen[kind] || {}, ks = Object.keys(old), os = LOS(), now = {}, gone = [];
    os.get()[KEYS[kind][0]].forEach(function (r) { var k = KEYS[kind][1](r); if (k) now[k] = 1; });
    ks.forEach(function (k) { if (!now[k]) gone.push(k); });
    if (gone.length > Math.max(3, Math.floor(ks.length / 2))) gone = []; // sumiu quase tudo de uma vez: parece erro de leitura, não age
    gone.forEach(function (k) { tomb(kind)[k] = 1; });
    return gone;
  }
  async function syncTasks() {
    var os = LOS(), st = { pulled: 0, done: 0, reopened: 0, pushed: 0, patched: 0, adopted: 0, skipped: 0, deleted: 0 }, t0 = today();
    var goneT = detectDeleted('tasks');
    for (var gi = 0; gi < goneT.length; gi++) {
      try { await gfetch('https://tasks.googleapis.com/tasks/v1/lists/@default/tasks/' + encodeURIComponent(goneT[gi]), { method: 'DELETE' }); st.deleted++; } catch (e) {}
    }
    var items = [], pageToken = '';
    do {
      var r = await gfetch('https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?showCompleted=true&showHidden=true&maxResults=100' + (pageToken ? '&pageToken=' + pageToken : ''));
      items = items.concat(r.items || []); pageToken = r.nextPageToken || '';
    } while (pageToken);
    var gIds = {}; items.forEach(function (g) { gIds[g.id] = g; });
    var dueOf = function (g) { return g.due ? g.due.slice(0, 10) : t0; };
    var tasks = function () { return os.get().tasks; };

    for (var i = 0; i < items.length; i++) {
      var g = items[i], ex = tasks().find(function (t) { return t.gtaskId === g.id; });
      if (!g.title && !ex) continue;
      if (!ex && tomb('tasks')[g.id]) continue; // foi apagada aqui: não volta
      var gDone = g.status === 'completed';
      if (!ex) {
        if (gDone) continue; // não traz o histórico de tarefas já concluídas
        var key = norm(g.title), gd = dueOf(g);
        // 1) já existe a mesma tarefa no app, sem vínculo (ou vinculada a uma tarefa do Google que sumiu): só liga
        var twin = tasks().find(function (t) { return !t.demo && norm(t.title) === key && t.date === gd && t.status !== 'feita' && (!t.gtaskId || !gIds[t.gtaskId]); });
        if (twin) {
          var a = os.upsert('tasks', Object.assign({}, twin, { gtaskId: g.id, gUpdated: g.updated }), twin.title);
          os.upsert('tasks', Object.assign({}, a, { gSyncedAt: a.updatedAt }), twin.title); st.adopted++; continue;
        }
        // 2) já existe a mesma tarefa ligada a OUTRA tarefa do Google: esta é uma cópia duplicada no Google, não importa de novo
        var dupe = tasks().find(function (t) { return norm(t.title) === key && t.date === gd && t.gtaskId && t.gtaskId !== g.id && gIds[t.gtaskId]; });
        if (dupe) { st.skipped++; continue; }
        var n = os.upsert('tasks', { id: os.id(), title: g.title, date: gd, status: 'a_fazer', notes: g.notes || undefined, gtaskId: g.id, gUpdated: g.updated, createdAt: os.now() }, g.title);
        os.upsert('tasks', Object.assign({}, n, { gSyncedAt: n.updatedAt }), g.title); st.pulled++;
      } else {
        var localChanged = chg(ex);
        if (g.updated > (ex.gUpdated || '') && !localChanged) {
          var wantDone = gDone, isDone = ex.status === 'feita';
          var patch = { gUpdated: g.updated, title: g.title || ex.title };
          if (wantDone && !isDone) { patch.status = 'feita'; patch.doneAt = os.now(); st.done++; }
          if (!wantDone && isDone) { patch.status = 'a_fazer'; patch.doneAt = undefined; st.reopened++; }
          if (g.due) patch.date = g.due.slice(0, 10);
          var u = os.upsert('tasks', Object.assign({}, ex, patch), patch.title);
          os.upsert('tasks', Object.assign({}, u, { gSyncedAt: u.updatedAt }), patch.title);
        }
      }
    }
    // app -> Google
    var all = tasks().slice();
    for (var k = 0; k < all.length; k++) {
      var t = all[k];
      if (t.demo) continue;
      if (!t.gtaskId) {
        if (t.status === 'feita') continue; // só envia o que está pendente
        // antes de criar, confere se o Google já tem essa tarefa (outro aparelho pode ter enviado primeiro)
        var linkedNow = {}; tasks().forEach(function (x) { if (x.gtaskId) linkedNow[x.gtaskId] = 1; });
        var tk = norm(t.title);
        var gt = items.find(function (g) { return g.status !== 'completed' && !linkedNow[g.id] && !tomb('tasks')[g.id] && norm(g.title) === tk && dueOf(g) === t.date; });
        if (gt) {
          var ad = os.upsert('tasks', Object.assign({}, t, { gtaskId: gt.id, gUpdated: gt.updated }), t.title);
          os.upsert('tasks', Object.assign({}, ad, { gSyncedAt: ad.updatedAt }), t.title); st.adopted++; continue;
        }
        var c = await gfetch('https://tasks.googleapis.com/tasks/v1/lists/@default/tasks', { method: 'POST', body: { title: t.title, notes: t.notes || undefined, due: t.date ? t.date + 'T00:00:00.000Z' : undefined } });
        items.push(c);
        var w = os.upsert('tasks', Object.assign({}, t, { gtaskId: c.id, gUpdated: c.updated }), t.title);
        os.upsert('tasks', Object.assign({}, w, { gSyncedAt: w.updatedAt }), t.title); st.pushed++;
      } else if (chg(t)) {
        var body = { title: t.title, notes: t.notes || undefined, status: t.status === 'feita' ? 'completed' : 'needsAction', due: t.date ? t.date + 'T00:00:00.000Z' : undefined };
        if (t.status !== 'feita') body.completed = null;
        var pr = await gfetch('https://tasks.googleapis.com/tasks/v1/lists/@default/tasks/' + encodeURIComponent(t.gtaskId), { method: 'PATCH', body: body });
        var w2 = os.upsert('tasks', Object.assign({}, t, { gUpdated: pr.updated }), t.title);
        os.upsert('tasks', Object.assign({}, w2, { gSyncedAt: w2.updatedAt }), t.title); st.patched++;
      }
    }
    markSeen('tasks');
    return 'Tarefas: ' + (st.deleted ? st.deleted + ' apagada(s) no Google (você apagou aqui), ' : '') + st.pulled + ' novas do Google, ' + st.adopted + ' ligadas a tarefas que já existiam, ' + st.done + ' concluídas lá, ' + st.reopened + ' reabertas, ' +
      st.pushed + ' enviadas, ' + st.patched + ' alteradas no Google' + (st.skipped ? ', ' + st.skipped + ' cópias duplicadas do Google ignoradas.' : '.');
  }

  // Limpa tarefas duplicadas (mesmo título e data, ainda pendentes), no app e no Google Tarefas. Fica a mais antiga.
  async function dedupeTasks() {
    var os = LOS(), groups = {}, removed = 0, removedG = 0;
    os.get().tasks.filter(function (t) { return !t.demo && t.status !== 'feita' && t.status !== 'cancelada'; }).forEach(function (t) {
      var k = norm(t.title) + '|' + t.date; (groups[k] = groups[k] || []).push(t);
    });
    var extras = [];
    Object.keys(groups).forEach(function (k) {
      var g = groups[k]; if (g.length < 2) return;
      g.sort(function (a, b) { return String(a.createdAt || '').localeCompare(String(b.createdAt || '')); });
      extras = extras.concat(g.slice(1));
    });
    if (!extras.length) return 'Nenhuma tarefa duplicada encontrada.';
    if (!window.confirm('Encontrei ' + extras.length + ' tarefa(s) duplicada(s) (mesmo título e data). Apagar as cópias, no Life OS e no Google Tarefas, e manter a mais antiga de cada grupo?')) return 'Limpeza cancelada.';
    for (var i = 0; i < extras.length; i++) {
      var t = extras[i];
      if (t.gtaskId && tokenOk()) { try { await gfetch('https://tasks.googleapis.com/tasks/v1/lists/@default/tasks/' + encodeURIComponent(t.gtaskId), { method: 'DELETE' }); removedG++; } catch (e) {} }
      os.remove('tasks', t.id, t.title); removed++;
    }
    return 'Limpeza: ' + removed + ' tarefa(s) duplicada(s) removida(s) do Life OS e ' + removedG + ' do Google Tarefas.';
  }

  /* ---------- CONTATOS (aniversários) ---------- */
  async function syncContacts() {
    var os = LOS(), added = 0, seen = 0, pageToken = '';
    detectDeleted('dates');
    do {
      var r = await gfetch('https://people.googleapis.com/v1/people/me/connections?personFields=names,birthdays&pageSize=500' + (pageToken ? '&pageToken=' + pageToken : ''));
      pageToken = r.nextPageToken || '';
      (r.connections || []).forEach(function (p) {
        var name = p.names && p.names[0] && p.names[0].displayName;
        var b = (p.birthdays || []).map(function (x) { return x.date; }).filter(function (d) { return d && d.month && d.day; })[0];
        if (!name || !b) return;
        seen++;
        if (tomb('dates')[p.resourceName]) return; // foi apagada aqui: não volta
        var date =(b.year ? b.year : '') ? (b.year + '-' + pad(b.month) + '-' + pad(b.day)) : ('--' + pad(b.month) + '-' + pad(b.day));
        var exists = os.get().importantDates.some(function (d) { return d.gContact === p.resourceName || (d.type === 'aniversario' && d.date === date && (d.title || '').toLowerCase().indexOf(name.toLowerCase()) >= 0); });
        if (exists) return;
        os.upsert('importantDates', { id: os.id(), title: 'Aniversário — ' + name, type: 'aniversario', date: date, remindDays: [0, 1, 7], gContact: p.resourceName }, 'Aniversário — ' + name);
        added++;
      });
    } while (pageToken);
    markSeen('dates');
    return 'Contatos: ' + seen + ' aniversários encontrados, ' + added + ' novos adicionados em Datas Importantes.';
  }

  /* ---------- YOUTUBE (espelha as suas playlists) ---------- */
  function iso8601Min(d) {
    var m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(d || ''); if (!m) return undefined;
    var mins = (+m[1] || 0) * 60 + (+m[2] || 0) + ((+m[3] || 0) >= 30 ? 1 : 0); return mins > 0 ? mins : undefined;
  }
  async function ytLists() {
    var out = [];
    var ch = await gfetch('https://www.googleapis.com/youtube/v3/channels?part=contentDetails&mine=true');
    var likes = ch && ch.items && ch.items[0] && ch.items[0].contentDetails && ch.items[0].contentDetails.relatedPlaylists && ch.items[0].contentDetails.relatedPlaylists.likes;
    if (likes) out.push({ id: likes, title: 'Vídeos que curti' });
    var pageToken = '';
    do {
      var r = await gfetch('https://www.googleapis.com/youtube/v3/playlists?part=snippet,contentDetails&mine=true&maxResults=50' + (pageToken ? '&pageToken=' + pageToken : ''));
      (r.items || []).forEach(function (p) { out.push({ id: p.id, title: p.snippet.title, count: p.contentDetails && p.contentDetails.itemCount }); });
      pageToken = r.nextPageToken || '';
    } while (pageToken);
    return out;
  }
  // todos os vídeos de uma playlist (sem limite de 200)
  async function ytItems(listId) {
    var vids = [], pageToken = '', guard = 0;
    do {
      var r = await gfetch('https://www.googleapis.com/youtube/v3/playlistItems?part=snippet,contentDetails&maxResults=50&playlistId=' + encodeURIComponent(listId) + (pageToken ? '&pageToken=' + pageToken : ''));
      (r.items || []).forEach(function (it) {
        var vid = it.contentDetails && it.contentDetails.videoId, sn = it.snippet || {};
        if (!vid || /^(Private video|Deleted video|Vídeo privado|Vídeo excluído)$/i.test(sn.title || '')) return;
        vids.push({ id: vid, title: sn.title, channel: sn.videoOwnerChannelTitle });
      });
      pageToken = r.nextPageToken || ''; guard++;
    } while (pageToken && guard < 60);
    return vids;
  }
  async function ytDurations(vids) {
    var durations = {};
    for (var i = 0; i < vids.length; i += 50) {
      var chunk = vids.slice(i, i + 50).map(function (v) { return v.id; }).join(',');
      var d = await gfetch('https://www.googleapis.com/youtube/v3/videos?part=contentDetails&id=' + chunk);
      (d.items || []).forEach(function (x) { durations[x.id] = iso8601Min(x.contentDetails && x.contentDetails.duration); });
    }
    return durations;
  }
  // Sincroniza TODAS as playlists + curtidos. Com "espelhar", o que saiu das playlists também sai da lista do app.
  async function ytSync() {
    var os = LOS(), added = 0, kept = 0, removed = 0, titles = 0;
    var lists = await ytLists();
    detectDeleted('videos');
    var present = {}, meta = {};
    for (var a = 0; a < lists.length; a++) {
      var vids = await ytItems(lists[a].id);
      vids.forEach(function (v, vi) { if (!present[v.id]) { present[v.id] = lists[a].title; meta[v.id] = v; v.pos = vi; v.ord = a; } });
    }
    var ids = Object.keys(present);
    var dur = await ytDurations(ids.map(function (i) { return { id: i }; }));
    ids.forEach(function (id) {
      var v = meta[id], cat = '📥 YouTube · ' + present[id], url = 'https://www.youtube.com/watch?v=' + id;
      var ex = os.get().videos.find(function (x) { return x.ytId === id || (x.url || '').indexOf(id) >= 0; });
      if (ex) {
        kept++;
        var want = Object.assign({}, ex, { ytId: id, plPos: v.pos, plOrd: v.ord, category: String(ex.category || '').indexOf('📥') === 0 ? cat : ex.category });
        if (v.title && ex.title !== v.title) { want.title = v.title; titles++; }
        if (JSON.stringify([want.ytId, want.category, want.title, want.plPos, want.plOrd]) !== JSON.stringify([ex.ytId, ex.category, ex.title, ex.plPos, ex.plOrd])) os.upsert('videos', want, want.title);
        return;
      }
      if (tomb('videos')[id]) return; // você apagou este vídeo aqui: não volta
      // entra só na biblioteca (por categoria); a fila "Roteiro / Para assistir" é você quem escolhe
      os.upsert('videos', { id: os.id(), url: url, kind: 'video', category: cat, lang: 'pt', title: v.title, notes: 'Importado do YouTube' + (v.channel ? ' · canal ' + v.channel : ''), minutes: dur[id], ytId: id, plPos: v.pos, plOrd: v.ord }, v.title);
      added++;
    });
    if (S.ytMirror !== false && ids.length) {
      var managed = os.get().videos.filter(function (x) { return x.ytId; });
      var gone = managed.filter(function (x) { return !present[x.ytId]; });
      if (gone.length <= Math.max(5, Math.floor(managed.length / 2))) { gone.forEach(function (x) { os.remove('videos', x.id, x.title); removed++; }); }
      else return 'YouTube: ' + added + ' novos. Não removi nada: ' + gone.length + ' vídeos sumiriam de uma vez (parece erro de leitura). Tente de novo em alguns minutos.';
    }
    markSeen('videos');
    return 'YouTube: ' + lists.length + ' lista(s) · ' + ids.length + ' vídeos · ' + added + ' novos, ' + titles + ' títulos atualizados, ' + removed + ' removidos por terem saído das playlists.';
  }

  /* ---------- orquestração ---------- */
  var busy = false, last = {};
  async function run(label, fn) {
    if (busy) return; busy = true; setMsg(label, 'Sincronizando…'); render();
    try { var m = await fn(); last[label] = m; S.lastSync = S.lastSync || {}; S.lastSync[label] = Date.now(); save(); setMsg(label, m); }
    catch (e) { setMsg(label, 'Erro: ' + (e && e.message || e), true); }
    busy = false; render();
  }
  function syncAll(silent) {
    return (async function () {
      if (!tokenOk()) return;
      if (has('calendar')) await run('agenda', syncCalendar);
      // Tarefas ficam só no Life OS: não sincronizam com o Google (nem aparecem na Google Agenda)
      if (has('contacts')) await run('contatos', syncContacts);
      if (has('youtube')) await run('youtube', ytSync);
      if (!silent) toast('Sincronização concluída.');
    })();
  }

  /* ---------- interface ---------- */
  var msgs = {};
  function setMsg(k, text, bad) { msgs[k] = { text: text, bad: !!bad }; }
  function toast(text, bad) {
    var t = document.createElement('div'); t.className = 'gi-toast' + (bad ? ' bad' : ''); t.textContent = text;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 5000);
  }
  var css = document.createElement('style');
  css.textContent =
    '#gi-fab{position:fixed;right:16px;bottom:64px;z-index:9998;border:1px solid var(--line,#33415588);background:var(--card,#1b2436);color:var(--text,#e6edf7);padding:9px 14px;border-radius:999px;font:600 13px system-ui,sans-serif;cursor:pointer;box-shadow:0 4px 18px #0006}' +
    '#gi-fab .dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:7px;background:#e25555}#gi-fab.on .dot{background:#2bb5a0}' +
    '#gi-ov{position:fixed;inset:0;background:#0009;z-index:9999;display:none;align-items:center;justify-content:center;padding:12px}#gi-ov.open{display:flex}' +
    '#gi-box{background:var(--card,#141c2c);color:var(--text,#e6edf7);border:1px solid var(--line,#33415588);border-radius:14px;max-width:640px;width:100%;max-height:92vh;overflow:auto;padding:18px;font:14px system-ui,sans-serif}' +
    '#gi-box h2{margin:0 0 4px;font-size:17px}#gi-box .sub{color:var(--muted,#93a1b8);font-size:12px;margin-bottom:12px}' +
    '.gi-card{border:1px solid var(--line,#33415566);border-radius:10px;padding:10px 12px;margin:10px 0}.gi-card h3{margin:0 0 4px;font-size:14px}' +
    '.gi-card .m{font-size:12px;color:var(--muted,#93a1b8);margin:4px 0 8px;min-height:15px}.gi-card .m.bad{color:#ff8a8a}' +
    '.gi-btn{border:1px solid var(--line,#33415588);background:var(--bg,#0f1420);color:inherit;padding:7px 12px;border-radius:8px;cursor:pointer;font:600 12.5px system-ui;margin-right:6px}' +
    '.gi-btn.p{background:#2bb5a0;border-color:#2bb5a0;color:#06201c}.gi-btn[disabled]{opacity:.5;cursor:default}' +
    '.gi-row{display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap}.gi-pl{display:block;font-size:13px;margin:5px 0}' +
    '.gi-toast{position:fixed;left:50%;transform:translateX(-50%);bottom:24px;background:#143a35;color:#d9fff7;border:1px solid #2bb5a0;padding:9px 14px;border-radius:10px;z-index:10000;font:13px system-ui}.gi-toast.bad{background:#40181c;color:#ffd9d9;border-color:#e25555}';
  css.textContent +=
    '.gi-m{position:fixed;inset:0;background:#0009;z-index:9999;display:flex;align-items:center;justify-content:center;padding:12px}' +
    '.gi-mb{background:var(--card,#141c2c);color:var(--text,#e6edf7);border:1px solid var(--line,#33415588);border-radius:14px;max-width:520px;width:100%;padding:18px;font:14px system-ui,sans-serif}' +
    '.gi-mb h2{margin:0 0 4px;font-size:17px}.gi-mb .sub{color:var(--muted,#93a1b8);font-size:12px;margin-bottom:12px}' +
    '.gi-f{display:flex;gap:10px;flex-wrap:wrap;margin:8px 0}.gi-f label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted,#93a1b8);flex:1;min-width:140px}' +
    '.gi-f input,.gi-f select{background:var(--bg,#0f1420);color:inherit;border:1px solid var(--line,#33415588);border-radius:8px;padding:8px;font:14px system-ui}';
  css.textContent += '.gi-top{position:sticky;top:-18px;z-index:3;display:flex;justify-content:space-between;gap:8px;margin:-18px -18px 10px;padding:12px 18px;background:var(--card,#141c2c);border-bottom:1px solid var(--line,#33415566)}';
  // Compras e desejos: tela única, compacta, em colunas (sem ficar descendo a barra)
  css.textContent += '.wish-kpis{grid-template-columns:repeat(4,minmax(0,1fr))!important;gap:8px!important;margin-bottom:6px}.wish-kpis .kpi{padding:8px 12px!important;min-height:0!important}.wish-kpis .kpi .value{font-size:20px!important;line-height:1.1}.wish-kpis .kpi .foot{font-size:11px!important}' +
    '[data-testid=wish-list]{padding:10px 12px!important}.wish-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:8px}' +
    '.wish{display:flex;flex-direction:column;gap:3px;padding:8px 10px;border:1px solid var(--line,#33415566);border-left:4px solid var(--accent,#3b82f6);border-radius:10px;background:var(--panel-2,transparent);font-size:12.5px;min-width:0}' +
    '.wish.prio-alta{border-left-color:var(--bad,#ef4444)}.wish.prio-media{border-left-color:var(--warn,#f59e0b)}.wish.prio-baixa{border-left-color:var(--ok,#22c55e)}.wish.done{opacity:.6}' +
    '.wish .title{font-size:13.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wish .stars svg{width:11px;height:11px}.wish>.small:not(.muted){display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden}' +
    '@media(max-width:700px){.wish-kpis{grid-template-columns:repeat(2,minmax(0,1fr))!important}.wish-grid{grid-template-columns:1fr}}';
  // Escudo do Cruzeiro: só o escudo, ampliado, sem círculo branco em volta
  css.textContent += '.fut-hero .fb-logo:not(.ph){background:transparent!important;border-radius:0!important;padding:0!important;width:76px!important;height:76px!important;object-fit:contain;filter:drop-shadow(0 2px 8px #0007)}';
  css.textContent += '@media(max-width:900px){#nl-badge-frame{display:none!important}#gi-fab{bottom:78px;padding:7px 11px;font-size:12px}#gi-ov{padding:0;align-items:stretch}#gi-box{max-width:none;max-height:none;height:100%;border-radius:0;padding-bottom:90px}}';
  document.head.appendChild(css);

  var fab = document.createElement('button'); fab.id = 'gi-fab'; fab.type = 'button'; fab.title = 'Integrações com o Google';
  var ov = document.createElement('div'); ov.id = 'gi-ov';
  var box = document.createElement('div'); box.id = 'gi-box'; ov.appendChild(box);
  // abrir/fechar: o botão "Voltar" do celular e a tecla Esc também fecham o painel
  var openedByHistory = false;
  function openPanel() { ov.classList.add('open'); try { history.pushState({ gi: 1 }, ''); openedByHistory = true; } catch (e) {} render(); }
  function closePanel() {
    if (!ov.classList.contains('open')) return;
    ov.classList.remove('open');
    if (openedByHistory) { openedByHistory = false; try { history.back(); } catch (e) {} }
  }
  window.addEventListener('popstate', function () { if (ov.classList.contains('open')) { openedByHistory = false; ov.classList.remove('open'); } });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closePanel(); });
  ov.addEventListener('click', function (e) { if (e.target === ov) closePanel(); });
  fab.addEventListener('click', openPanel);
  var ytState = { lists: null, sel: {} };
  var calState = { list: null, sel: {} };

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function ago(ts) { if (!ts) return ''; var m = Math.round((Date.now() - ts) / 60000); return m < 1 ? 'agora há pouco' : m < 60 ? 'há ' + m + ' min' : new Date(ts).toLocaleString('pt-BR'); }
  function card(key, icon, title, desc, btns) {
    var m = msgs[key]; var last = S.lastSync && S.lastSync[key];
    return '<div class="gi-card" data-k="' + key + '"><h3>' + icon + ' ' + title + '</h3><div class="sub">' + desc + '</div>' +
      '<div class="m' + (m && m.bad ? ' bad' : '') + '">' + (m ? esc(m.text) : (last ? 'Última sincronização ' + ago(last) : '')) + '</div>' + btns + '</div>';
  }
  function render() {
    var on = tokenOk();
    fab.className = on ? 'on' : ''; fab.innerHTML = '<span class="dot"></span>Google' + (on ? ' · conectado' : ' · entrar');
    if (!ov.classList.contains('open')) return;
    var dis = (!on || busy) ? ' disabled' : '';
    var h = '<div class="gi-top"><button class="gi-btn p" id="gi-x">← Voltar ao Life OS</button><button class="gi-btn" id="gi-x2" aria-label="Fechar">✕</button></div>' +
      '<div class="gi-row"><div><h2>Integrações com o Google</h2><div class="sub">' +
      (on ? 'Conectado' + (S.email ? ' como ' + esc(S.email) : '') + (S.server ? ' · acesso permanente: renova sozinho, sem pedir login' : ' · modo simples: o Google renova a cada 1 hora ao tocar na tela') : 'Entre com a sua conta Google para sincronizar Agenda, Tarefas, YouTube e Contatos') +
      '</div></div><div>' + (on ? (!S.server && cloudSession() ? '<button class="gi-btn p" id="gi-perm">Ativar acesso permanente</button> ' : '') + '<button class="gi-btn" id="gi-out">Desconectar</button>' : '<button class="gi-btn p" id="gi-in">Conectar com o Google</button>') + '</div></div>';
    if (on) h += '<div class="gi-row"><span class="sub">Sincronizar automaticamente ao conectar: <input type="checkbox" id="gi-auto"' + (S.auto !== false ? ' checked' : '') + '></span><button class="gi-btn p" id="gi-all"' + dis + '>Sincronizar tudo</button></div>';
    var calUi = '<button class="gi-btn p" data-a="agenda"' + dis + '>Sincronizar Agenda</button><button class="gi-btn" data-a="callist"' + dis + '>Escolher agendas</button>';
    if (calState.list) {
      calUi = calState.list.map(function (c) { return '<label class="gi-pl"><input type="checkbox" data-cal="' + esc(c.id) + '"' + (calState.sel[c.id] ? ' checked' : '') + '> ' + esc(c.name) + (c.primary ? ' <span class="sub">(principal)</span>' : '') + (c.junk ? ' <span class="sub">(feriados/aniversários)</span>' : '') + '</label>'; }).join('') +
        '<div style="margin-top:8px"><button class="gi-btn p" data-a="calsave"' + dis + '>Salvar e sincronizar</button></div>';
    }
    calUi += '<label class="gi-pl" style="margin-top:8px"><input type="checkbox" id="gi-push"' + (S.push === true ? ' checked' : '') + '> Enviar também os eventos criados no Life OS para o Google Agenda (agenda principal)</label>';
    h += card('agenda', '📅', 'Google Agenda', 'Importa os eventos das suas agendas (pessoal, família…) para o Calendário. Por padrão só lê; nada é criado no seu Google.', calUi);
    h += '<div class="gi-card"><h3>✅ Tarefas</h3><div class="sub">As tarefas ficam somente no Life OS (aba Tarefas). Não são enviadas ao Google Tarefas nem à Google Agenda.</div></div>';
    h += card('contatos', '🎂', 'Google Contatos', 'Aniversários dos seus contatos viram Datas Importantes (sem duplicar).', '<button class="gi-btn" data-a="contatos"' + dis + '>Importar aniversários</button>');
    var yt = '<button class="gi-btn p" data-a="ytsync"' + dis + '>Sincronizar todas as playlists</button>' +
      '<label class="gi-pl" style="margin-top:8px"><input type="checkbox" id="gi-ytm"' + (S.ytMirror !== false ? ' checked' : '') + '> Deixar a aba Vídeos igual ao YouTube (o que sair das playlists sai daqui)</label>';
    h += card('youtube', '▶️', 'YouTube', 'Traz TODAS as suas playlists e os vídeos curtidos para a aba Vídeos. O YouTube não permite que apps leiam o Histórico nem o "Assistir mais tarde".', yt);
    box.innerHTML = h; bind();
  }
  function bind() {
    var q = function (s) { return box.querySelector(s); };
    if (q('#gi-in')) q('#gi-in').onclick = connect;
    if (q('#gi-perm')) q('#gi-perm').onclick = connect;
    if (q('#gi-out')) q('#gi-out').onclick = disconnect;
    if (q('#gi-all')) q('#gi-all').onclick = function () { syncAll(false); };
    if (q('#gi-auto')) q('#gi-auto').onchange = function (e) { S.auto = e.target.checked; save(); };
    if (q('#gi-push')) q('#gi-push').onchange = function (e) { S.push = e.target.checked; save(); };
    box.querySelectorAll('[data-cal]').forEach(function (c) { c.onchange = function () { calState.sel[c.getAttribute('data-cal')] = c.checked; }; });
    if (q('#gi-x')) q('#gi-x').onclick = closePanel;
    if (q('#gi-x2')) q('#gi-x2').onclick = closePanel;
    if (q('#gi-ytm')) q('#gi-ytm').onchange = function (e) { S.ytMirror = e.target.checked; save(); };
    box.querySelectorAll('[data-a]').forEach(function (b) {
      b.onclick = function () {
        var a = b.getAttribute('data-a');
        if (a === 'agenda') run('agenda', syncCalendar);
        else if (a === 'callist') run('agenda', async function () {
          var all = await listCalendars(); calState.list = all; calState.sel = {};
          var sel = selectedCalendars(all); sel.forEach(function (c) { calState.sel[c.id] = true; });
          return all.length + ' agendas encontradas. Marque as que quer importar.';
        });
        else if (a === 'calsave') {
          S.calSel = Object.keys(calState.sel).filter(function (k) { return calState.sel[k]; }); save();
          if (!S.calSel.length) { setMsg('agenda', 'Marque ao menos uma agenda.', true); render(); return; }
          calState.list = null; run('agenda', syncCalendar);
        }
        else if (a === 'tarefas') run('tarefas', syncTasks);
        else if (a === 'tdedupe') run('tarefas', dedupeTasks);
        else if (a === 'contatos') run('contatos', syncContacts);
        else if (a === 'ytsync') run('youtube', ytSync);
      };
    });
  }

  /* ---------- Ciclo de hábitos em massa (botão "Ciclo (todos)" na Rotina diária) ---------- */
  function diffDays(a, b) { var p = a.split('-').map(Number), q = b.split('-').map(Number); return Math.round((new Date(q[0], q[1] - 1, q[2]) - new Date(p[0], p[1] - 1, p[2])) / 864e5); }
  function br(s) { return s ? s.split('-').reverse().join('/') : ''; }
  function openBulkCycle() {
    var os = LOS(); if (!os) return;
    var habits = os.get().habits.filter(function (h) { return h.active; });
    if (!habits.length) { toast('Cadastre ao menos um hábito antes.', true); return; }
    var t = today(), start = addDays(t, 1), end = '2026-12-31'; if (end < start) end = addDays(start, 13);
    var m = document.createElement('div'); m.className = 'gi-m';
    m.innerHTML = '<div class="gi-mb"><h2>🔁 Ciclo de todos os hábitos</h2><div class="sub">Define o período do ciclo para ' + habits.length + ' hábito(s) de uma vez. O início vale para todos.</div>' +
      '<div class="gi-f"><label>Início do ciclo<input type="date" id="gb-s" value="' + start + '"></label><label>Fim do ciclo (meta)<input type="date" id="gb-e" value="' + end + '"></label></div>' +
      '<div class="gi-f"><label>Meta de dias de cada hábito<select id="gb-m"><option value="prop">Manter a proporção atual de cada hábito</option><option value="todos">Todos os dias do ciclo</option><option value="num">Número fixo de dias…</option></select></label>' +
      '<label id="gb-nl" style="display:none">Dias<input type="number" id="gb-n" min="1" value="20"></label></div>' +
      '<div class="m" id="gb-p" style="margin:10px 0;font-size:13px"></div>' +
      '<div style="text-align:right"><button class="gi-btn" id="gb-c">Cancelar</button><button class="gi-btn p" id="gb-ok">Aplicar a todos</button></div></div>';
    document.body.appendChild(m);
    var $ = function (id) { return m.querySelector('#' + id); };
    function days() { return diffDays($('gb-s').value, $('gb-e').value) + 1; }
    function prev() { var d = days(); $('gb-p').textContent = d >= 1 ? 'Ciclo de ' + d + ' dia(s): ' + br($('gb-s').value) + ' → ' + br($('gb-e').value) + '. Depois dele, um novo ciclo do mesmo tamanho começa sozinho.' : 'A data final precisa ser depois do início.'; }
    ['gb-s', 'gb-e', 'gb-m', 'gb-n'].forEach(function (id) { $(id).addEventListener('input', function () { $('gb-nl').style.display = $('gb-m').value === 'num' ? '' : 'none'; prev(); }); });
    prev();
    $('gb-c').onclick = function () { m.remove(); };
    m.addEventListener('click', function (e) { if (e.target === m) m.remove(); });
    $('gb-ok').onclick = function () {
      var d = days(); if (!(d >= 1)) { toast('A data final precisa ser depois do início.', true); return; }
      var mode = $('gb-m').value, fixed = Math.max(1, Number($('gb-n').value) || 1), start2 = $('gb-s').value;
      habits.forEach(function (h) {
        var g = mode === 'todos' ? d : mode === 'num' ? Math.min(d, fixed) : Math.max(1, Math.min(d, Math.round((h.goalDays || d) / (h.cycleDays || d) * d)));
        os.upsert('habits', Object.assign({}, h, { cycleDays: d, goalDays: g }), h.name);
      });
      os.settings(function (s) { return Object.assign({}, s, { habitCycleStart: start2 }); });
      m.remove(); toast('Ciclo definido para ' + habits.length + ' hábitos: ' + br(start2) + ' → ' + br($('gb-e') ? $('gb-e').value : '') );
    };
  }
  window.addEventListener('plos:bulkcycle', openBulkCycle);

  // Vídeos que já vieram do YouTube ficam identificados na lista (uma vez só; não mexe nos que você cadastrou à mão)
  function migrateYT() {
    var os = LOS(); if (!os) return; var n = 0;
    os.get().videos.slice().forEach(function (v) {
      if (v.ytId && String(v.category || '').indexOf('📥') !== 0) {
        var note = /Importado do YouTube/.test(v.notes || '') ? v.notes : 'Importado do YouTube' + (v.notes ? ' · ' + v.notes : '');
        os.upsert('videos', Object.assign({}, v, { category: '📥 YouTube · ' + (v.category || 'importado'), notes: note }), v.title); n++;
      }
    });
    if (n) toast(n + ' vídeos do YouTube foram identificados com 📥 na lista.');
  }

  // Remove em qualquer aparelho os 17 vídeos de exemplo (sem ligação com o YouTube) que já foram apagados uma vez
  var SAMPLE_IDS = ['UF8uR6Z6KLc','8MST-xg1JOY','F7_HUZ3V_CU','v6Rkq08iY4c','rc8eO1eD4UA','qcdDdwOsfAU','FC5mwmCDJyU','dzRjOnJ0Ndw','dd1bsHYYqjg','8M_76P8KlpM','UZKNwP1YWBU','6GA0yttuHyw','ReVBLDyA_0E','AWmj3_iqa6Y','PRFfG2FcU88','t2h9GldaIdY','wH_fObg1j4k'];
  function cleanSamples() {
    var os = LOS(); if (!os) return;
    os.get().videos.slice().forEach(function (v) {
      if (v.ytId) return;
      var m = /[?&]v=([\w-]+)/.exec(v.url || '');
      if (m && SAMPLE_IDS.indexOf(m[1]) >= 0) os.remove('videos', v.id, v.title);
    });
  }

  // Objetivo "Não concluído": fica registrado no ano em que foi definido (não muda de ano) e pode levar as metas junto
  window.__closeObj = function (id, reopen) {
    var os = LOS(); if (!os) return;
    var all = os.get().goals, g = all.find(function (x) { return x.id === id; }); if (!g) return;
    var now = new Date().toISOString();
    if (reopen) {
      os.upsert('goals', Object.assign({}, g, { status: 'ativa', history: (g.history || []).concat([{ date: now, note: 'Status: Não concluída → Em andamento (reaberto)' }]) }), g.name);
      toast('Objetivo reaberto.'); return;
    }
    var reason = window.prompt('Por que "' + g.name + '" não foi concluído?\n(Fica registrado em ' + g.year + ' e o objetivo continua neste ano.)');
    if (reason === null) return; reason = reason.trim();
    if (!reason) { toast('Conte o motivo — ele ajuda a planejar o próximo ano.'); return; }
    var desc = [], ids = {}; ids[g.id] = 1;
    for (var ch = true; ch;) { ch = false; all.forEach(function (x) { if (x.parentId && ids[x.parentId] && !ids[x.id]) { ids[x.id] = 1; desc.push(x); ch = true; } }); }
    var pend = desc.filter(function (x) { return x.status === 'ativa' || x.status === 'pausada'; });
    var alsoMetas = pend.length && window.confirm('Marcar também as ' + pend.length + ' meta(s) deste objetivo que ainda estão em aberto como "Não concluída"?\n\nOK = sim, todas ficam registradas como não concluídas.\nCancelar = só o objetivo.');
    os.upsert('goals', Object.assign({}, g, { status: 'nao_concluida', notDoneReason: reason, history: (g.history || []).concat([{ date: now, note: 'Status: ' + ({ ativa: 'Em andamento', pausada: 'Pausada' }[g.status] || g.status) + ' → Não concluída · Motivo: ' + reason }]) }), g.name);
    if (alsoMetas) pend.forEach(function (x) { os.upsert('goals', Object.assign({}, x, { status: 'nao_concluida', notDoneReason: reason, history: (x.history || []).concat([{ date: now, note: 'Status: → Não concluída (objetivo encerrado) · Motivo: ' + reason }]) }), x.name); });
    toast('Registrado como não concluído em ' + g.year + (alsoMetas ? ' (com ' + pend.length + ' meta(s))' : '') + '.');
    if (window.confirm('Quer continuar este objetivo em ' + (Number(g.year) + 1) + '?\n\nCria uma cópia em ' + (Number(g.year) + 1) + ' com as metas que ficaram em aberto. O que ficou registrado em ' + g.year + ' continua igual.')) window.__carryObj(g.id, true);
  };

  // Continuar o objetivo no ano seguinte: copia o objetivo + metas em aberto; o ano atual fica como está
  window.__carryObj = function (id, silent) {
    var os = LOS(); if (!os) return;
    var all = os.get().goals, g = all.find(function (x) { return x.id === id; }); if (!g) return;
    var ny = Number(g.year) + 1, now = new Date().toISOString();
    if (!silent && g.carriedTo && !window.confirm('Este objetivo já foi continuado em ' + g.carriedTo + '. Criar outra cópia mesmo assim?')) return;
    var list = [g], ids = {}; ids[g.id] = 1;
    for (var ch = true; ch;) { ch = false; all.forEach(function (x) { if (x.parentId && ids[x.parentId] && !ids[x.id]) { ids[x.id] = 1; list.push(x); ch = true; } }); }
    var carry = list.filter(function (x) { return x.id === g.id || (x.status !== 'concluida' && x.status !== 'cancelada'); });
    var map = {}; carry.forEach(function (x) { map[x.id] = os.id(); });
    var shift = function (d) { return d ? String(ny + (Number(String(d).slice(0, 4)) - Number(g.year))) + String(d).slice(4) : d; };
    carry.forEach(function (x) {
      var n = Object.assign({}, x, {
        id: map[x.id], year: x.id === g.id ? ny : Number(x.year) + 1, status: 'ativa', notDoneReason: undefined, carriedTo: undefined,
        parentId: x.id === g.id ? x.parentId : (map[x.parentId] || map[g.id]),
        startDate: shift(x.startDate), dueDate: shift(x.dueDate), createdAt: now, updatedAt: now,
        history: [{ date: now, note: 'Continuação de ' + g.year + (x.status === 'nao_concluida' ? ' (não concluída lá)' : '') }]
      });
      os.upsert('goals', n, n.name);
    });
    os.upsert('goals', Object.assign({}, g, { carriedTo: ny, history: (g.history || []).concat([{ date: now, note: 'Continuado em ' + ny }]) }), g.name);
    toast('"' + g.name + '" continua em ' + ny + ' (' + carry.length + ' item(ns)). Veja na aba ' + ny + '.');
  };

  // Apagar objetivo macro (com escolha sobre as metas de dentro)
  window.__delObj = function (id) {
    var os = LOS(); if (!os) return; var all = os.get().goals, g = all.find(function (x) { return x.id === id; }); if (!g) return;
    var kids = all.filter(function (x) { return x.parentId === g.id; });
    var desc = [], ids = {}; ids[g.id] = 1;
    for (var ch = true; ch;) { ch = false; all.forEach(function (x) { if (x.parentId && ids[x.parentId] && !ids[x.id]) { ids[x.id] = 1; desc.push(x); ch = true; } }); }
    if (!window.confirm('Apagar o objetivo "' + g.name + '"?' + (desc.length ? '\n\nEle tem ' + desc.length + ' meta(s) dentro.' : ''))) return false;
    var delAll = false;
    if (desc.length) delAll = window.confirm('Apagar também as ' + desc.length + ' meta(s) de dentro?\n\nOK = apaga o objetivo E as metas.\nCancelar = apaga só o objetivo e as metas ficam soltas (sem objetivo).');
    if (delAll) desc.forEach(function (x) { os.remove('goals', x.id, x.name); });
    else kids.forEach(function (x) { var n = Object.assign({}, x); delete n.parentId; os.upsert('goals', n, x.name); });
    os.remove('goals', g.id, g.name);
    toast('Objetivo "' + g.name + '" apagado' + (delAll ? ' com as metas.' : '.'));
    return true;
  };

  // Recolher / expandir objetivos e metas (guardado neste aparelho)
  css.textContent += '.obj-card.col>:not(:first-child){display:none!important}.obj-card.col{padding-bottom:10px}';
  window.__gcolAll = function (collapse) {
    var os = LOS(); if (!os) return; var all = os.get().goals, m = {};
    if (collapse) all.forEach(function (g) { if (g.level === 'objetivo' || all.some(function (x) { return x.parentId === g.id; })) m[g.id] = true; });
    localStorage.setItem('los:gcol', JSON.stringify(m)); window.dispatchEvent(new Event('los:gcol'));
  };

  // Cartão do objetivo mostra as metas na tela; modo foco; ano arquivado (só consulta)
  css.textContent += '.obj-metas{margin-top:8px;border-top:1px solid var(--line,#33415566);padding-top:6px;display:flex;flex-direction:column;gap:3px;max-height:340px;overflow:auto}' +
    '.obj-meta{display:flex;gap:6px;align-items:baseline;font-size:12.5px;line-height:1.35}.obj-meta em{font-style:normal;color:var(--muted,#93a1b8);white-space:nowrap;font-size:11.5px}' +
    '.obj-tasks{margin-top:4px;font-size:12px;color:var(--muted,#93a1b8)}' +
    'body.gfoco .gkpi,body.gfoco .gbanner{display:none!important}' +
    'body.garch [data-testid=add-goal],body.garch [data-testid=objective-carry],body.garch [data-testid=objective-delete],body.garch [data-testid=objective-notdone],body.garch [aria-label="Subir meta"],body.garch [aria-label="Descer meta"],body.garch [data-testid=objective-detail] .od-actions,body.garch .obj-card .btn:not([data-testid=objective-collapse]),body.garch .goal-li .btn,body.garch .goal-li input,body.garch .goal-li select,body.garch .goal-li .icon-btn:not([aria-label="Histórico"]):not([aria-label="Recolher ou expandir"]){display:none!important}';
  css.textContent += '.obp{display:flex;flex-direction:column;gap:14px}' +
    '.obp-foco{border:1px solid var(--warn,#e0a93b);border-radius:14px;padding:12px 14px;background:var(--panel,#141c2c)}.obp-ft{font-weight:800;margin-bottom:8px}' +
    '.obp-fl{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(340px,100%),1fr));gap:4px 16px}.obp-fi{display:flex;gap:8px;align-items:center;font-size:13.5px;padding:4px 0;border-bottom:1px solid var(--line,#33415533)}.obp-fi i{width:10px;height:10px;border-radius:50%;flex:none}.obp-fi em{font-style:normal;color:var(--muted,#93a1b8);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:140px}' +
    '.obp-card{border:1px solid var(--line,#33415588);border-left:9px solid var(--oc);border-radius:16px;padding:14px 16px;background:var(--panel,#141c2c)}' +
    '.obp-h{display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-bottom:10px}.obp-ring{width:62px;height:62px;border-radius:50%;display:grid;place-items:center;flex:none}.obp-ring span{width:48px;height:48px;border-radius:50%;background:var(--panel,#141c2c);display:grid;place-items:center;font-weight:800;font-size:14px}' +
    '.obp-cat{font-size:11px;font-weight:800;letter-spacing:.04em;color:var(--oc)}.obp-name{font-size:20px;font-weight:800;line-height:1.2}.obp-act{display:flex;gap:6px;flex-wrap:wrap;align-items:center}' +
    '.obp-body{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(280px,100%),1fr));gap:14px}.obp-lv{background:var(--panel-2,#0f1626);border-radius:12px;padding:8px 10px}.obp-lvt{font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:.04em;color:var(--oc);margin-bottom:6px}' +
    '.obp-row{display:flex;gap:8px;align-items:center;padding:5px 0;border-bottom:1px solid var(--line,#33415522)}.obp-row:last-child{border-bottom:0}.obp-nm{font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.obp-nm.done{text-decoration:line-through;opacity:.6}' +
    '.obp-bar{height:5px;border-radius:3px;background:var(--line,#33415566);margin-top:3px;overflow:hidden}.obp-bar i{display:block;height:100%}.obp-pc{font-size:12px;font-weight:700;min-width:34px;text-align:right}.obp-dt{font-size:12px;color:var(--muted,#93a1b8);min-width:40px;text-align:right}.obp-dt.late{color:var(--bad,#e25555);font-weight:700}' +
    '.obp-chk{width:22px;height:22px;border-radius:6px;border:2px solid var(--oc,#7d93e0);background:transparent;color:#fff;font-weight:800;font-size:14px;line-height:1;display:grid;place-items:center;flex:none;cursor:pointer;padding:0}.obp-chk.on{background:var(--ok,#2bb5a0);border-color:var(--ok,#2bb5a0)}' +
    'body.garch .obp-card .btn,body.garch .obp-row .icon-btn{display:none!important}body.garch .obp-chk{pointer-events:none}';
  window.__gfoco = function () { var on = !document.body.classList.contains('gfoco'); document.body.classList.toggle('gfoco', on); localStorage.setItem('los:foco', on ? '1' : '0'); };
  if (localStorage.getItem('los:foco') !== '0') document.body.classList.add('gfoco');
  if (localStorage.getItem('los:gsort') === 'padrao' && !localStorage.getItem('los:gsort-mig')) { localStorage.setItem('los:gsort', 'manual'); localStorage.setItem('los:gsort-mig', '1'); }

  // Ordem manual das metas dentro do objetivo (campo ord)
  window.__goalMove = function (id, dir) {
    var os = LOS(); if (!os) return; var all = os.get().goals, g = all.find(function (x) { return x.id === id; }); if (!g) return;
    var isO = g.level === 'objetivo';
    var sib = all.filter(function (x) { return (x.parentId || '') === (g.parentId || '') && x.year === g.year && ((x.level === 'objetivo') === isO); })
      .map(function (x, i) { return { x: x, i: all.indexOf(x) }; })
      .sort(function (a, b) { return ((a.x.ord === undefined ? 1e9 : a.x.ord) - (b.x.ord === undefined ? 1e9 : b.x.ord)) || (isO ? 0 : String(a.x.dueDate || '9999').localeCompare(String(b.x.dueDate || '9999'))) || (a.i - b.i); })
      .map(function (o) { return o.x; });
    var i = sib.findIndex(function (x) { return x.id === id; }), j = i + dir; if (i < 0 || j < 0 || j >= sib.length) return;
    sib.splice(j, 0, sib.splice(i, 1)[0]);
    sib.forEach(function (x, k) { if (x.ord !== k + 1) os.upsert('goals', Object.assign({}, x, { ord: k + 1 }), x.name); });
  };

  // Playlist de cursos: entrar/sair e reordenar (campo plOrder em cada curso)
  function plList() { return LOS().get().courses.filter(function (c) { return c.plOrder !== undefined; }).sort(function (a, b) { return a.plOrder - b.plOrder; }); }
  window.__plToggle = function (id) {
    var os = LOS(); if (!os) return; var c = os.get().courses.find(function (x) { return x.id === id; }); if (!c) return;
    if (c.plOrder !== undefined) { var n = Object.assign({}, c); delete n.plOrder; os.upsert('courses', n, c.name); }
    else { var mx = plList().reduce(function (m, x) { return Math.max(m, x.plOrder); }, 0); os.upsert('courses', Object.assign({}, c, { plOrder: mx + 1 }), c.name); toast('"' + c.name + '" entrou na sua playlist.'); }
  };
  window.__plMove = function (id, dir) {
    var os = LOS(); if (!os) return;
    var l = os.get().courses.filter(function (c) { return c.status === 'planejado' || c.status === 'em_andamento'; }).sort(function (a, b) {
      return ((a.plOrder === undefined ? 1e9 : a.plOrder) - (b.plOrder === undefined ? 1e9 : b.plOrder)) || String(a.startDate || '9999').localeCompare(String(b.startDate || '9999')) || a.name.localeCompare(b.name);
    }), i = l.findIndex(function (x) { return x.id === id; }), j = i + dir;
    if (i < 0 || j < 0 || j >= l.length) return;
    l.splice(j, 0, l.splice(i, 1)[0]);
    l.forEach(function (c, k) { if (c.plOrder !== k + 1) os.upsert('courses', Object.assign({}, c, { plOrder: k + 1 }), c.name); });
  };

  // v25: tarefas (lista agrupada, dias marcados, form compacto), cabecalho maior, duplicar curso
  css.textContent += '.brand-name{font-size:1.35em!important;font-weight:800}.task-quick select{width:auto;min-width:96px}.task-quick select[name=quick-time]{min-width:128px}.task-quick select[name=quick-prio],.task-quick select[aria-label*=rioridade]{min-width:112px}.task-day.has{border-color:color-mix(in srgb,var(--accent) 70%,var(--line));background:color-mix(in srgb,var(--accent) 14%,var(--panel))}.task-day{position:relative}.task-day .td-n{position:absolute;top:-6px;right:-4px;font-style:normal;font-size:10px;font-weight:700;min-width:16px;height:16px;line-height:16px;text-align:center;border-radius:8px;background:var(--accent);color:#fff;padding:0 3px}.tk-sub{font-size:12px;font-weight:700;color:var(--muted,#94a3b8);text-transform:uppercase;letter-spacing:.04em;margin:10px 0 4px;padding-bottom:3px;border-bottom:1px solid var(--line)}.task-list{max-height:52vh;overflow:auto}';
  css.textContent += 'main:has(.task-quick) .grid.g4{grid-template-columns:repeat(4,minmax(0,1fr))!important;gap:8px}main:has(.task-quick) .grid.g4 .card.kpi{padding:8px 10px;min-height:0}main:has(.task-quick) .grid.g4 .card.kpi *{font-size:inherit}main:has(.task-quick) .grid.g4 .card.kpi .big,main:has(.task-quick) .grid.g4 .card.kpi .value{font-size:20px!important;line-height:1.1}main:has(.task-quick) .grid.g4 .card.kpi .small,main:has(.task-quick) .grid.g4 .card.kpi .foot{font-size:11px!important}.task-quick input[type=date]{width:140px;flex:0 0 auto}.task-quick{gap:6px}@media (max-width:700px){main:has(.task-quick) .grid.g4{grid-template-columns:repeat(2,minmax(0,1fr))!important}}';
  css.textContent += '.obp-nm.nd{text-decoration:line-through;color:var(--bad);opacity:.85}.obp-row.st-nao_concluida .obp-bar i{background:var(--bad)!important}.course-card .icon-btn{width:28px;height:28px;padding:0}';
  css.textContent += '.obp-chk.bad{background:var(--bad,#ef4444);border-color:var(--bad,#ef4444);color:#fff}.obp-row.st-concluida{background:color-mix(in srgb,var(--ok,#22c55e) 9%,transparent);border-radius:8px}.obp-row.st-nao_concluida{background:color-mix(in srgb,var(--bad,#ef4444) 11%,transparent);border-radius:8px}';
  window.__dupCourse = function (id) {
    var os = LOS(); if (!os) return;
    var c = os.get().courses.find(function (x) { return x.id === id; }); if (!c) return;
    var n = Object.assign({}, c, { id: os.id(), name: c.name + ' (cópia)', status: 'planejado', startDate: undefined, endDate: undefined, completedAt: undefined, plOrder: undefined, trailOrder: undefined });
    os.upsert('courses', n, n.name);
  };
  // Trilha Claude Academy (Biblioteca): ordem manual dos cursos (campo trailOrder)
  css.textContent += '.course-card .trail-n{width:32px;height:32px;font-size:16px;background:var(--accent);color:#fff;margin-right:8px;flex:none}';
  window.__trMove = function (id, dir) {
    var os = LOS(); if (!os) return;
    var l = os.get().courses.filter(function (c) { return /claude academy/i.test(c.institution || '') && c.status !== 'cancelado'; }).sort(function (a, b) {
      return ((a.trailOrder === undefined ? 1e9 : a.trailOrder) - (b.trailOrder === undefined ? 1e9 : b.trailOrder)) || String(a.notes || '').localeCompare(String(b.notes || ''), 'pt-BR', { numeric: true }) || String(a.startDate || '9999').localeCompare(String(b.startDate || '9999')) || a.name.localeCompare(b.name);
    }), i = l.findIndex(function (x) { return x.id === id; }), j = i + dir;
    if (i < 0 || j < 0 || j >= l.length) return;
    l.splice(j, 0, l.splice(i, 1)[0]);
    l.forEach(function (c, k) { if (c.trailOrder !== k + 1) os.upsert('courses', Object.assign({}, c, { trailOrder: k + 1 }), c.name); });
  };

  // Uma vez só: vídeos importados do YouTube saem da fila (a importação antiga colocava todos nela)
  function unqueueYT() {
    var os = LOS(); if (!os || S.ytUnqueued) return; var n = 0;
    os.get().videos.slice().forEach(function (v) {
      if (v.ytId && v.queue !== undefined && !v.watched) { os.upsert('videos', Object.assign({}, v, { queue: undefined }), v.title); n++; }
    });
    S.ytUnqueued = true; save();
    if (n) toast(n + ' vídeos do YouTube saíram da fila "Para assistir". Escolha o que entra pelo botão Roteiro.');
  }

  /* ---------- Folha de ações ao tocar numa linha (Compras e desejos / Passeios) ---------- */
  css.textContent += '.gi-sheet{position:fixed;inset:0;background:#0009;z-index:9999;display:flex;align-items:flex-end;justify-content:center}' +
    '.gi-sheet>div{background:var(--card,#141c2c);color:var(--text,#e6edf7);width:100%;max-width:520px;border-radius:16px 16px 0 0;padding:16px 16px calc(16px + env(safe-area-inset-bottom));font:15px system-ui,sans-serif}' +
    '.gi-sheet h3{margin:0 0 12px;font-size:16px}.gi-sheet button,.gi-sheet a{display:block;width:100%;box-sizing:border-box;text-align:left;margin:6px 0;padding:13px 14px;border-radius:10px;border:1px solid var(--line,#33415588);background:var(--bg,#0f1420);color:inherit;font:600 15px system-ui;text-decoration:none;cursor:pointer}' +
    '.gi-sheet .p{background:#2bb5a0;border-color:#2bb5a0;color:#06201c}.gi-sheet .d{color:#ff8a8a}';
  function openSheet(card) {
    var title = (card.querySelector('.title') || card.querySelector('h3,h2') || card).innerText.split('\n')[0].trim();
    var btns = [].slice.call(card.querySelectorAll('button')), link = card.querySelector('a[href]');
    var byLabel = function (re) { return btns.filter(function (b) { return re.test((b.getAttribute('aria-label') || '') + ' ' + b.innerText); })[0]; };
    var primary = byLabel(/Comprei|Fui em|Fui!|Voltar à lista|Voltar/), edit = byLabel(/^Editar/), del = byLabel(/^Excluir/);
    var s = document.createElement('div'); s.className = 'gi-sheet';
    var box = document.createElement('div'); box.innerHTML = '<h3>' + esc(title) + '</h3>'; s.appendChild(box);
    function add(txt, cls, fn) { var b = document.createElement('button'); b.textContent = txt; if (cls) b.className = cls; b.onclick = function () { s.remove(); setTimeout(fn, 50); }; box.appendChild(b); }
    if (primary) add((/Comprei/.test(primary.innerText) ? '🛍️ Comprei' : /Fui/.test(primary.innerText + primary.getAttribute('aria-label')) ? '✅ Fui! Avaliar' : '↩ Voltar para a lista'), 'p', function () { primary.click(); });
    if (edit) add('✏️ Editar', '', function () { edit.click(); });
    if (link) { var a = document.createElement('a'); a.href = link.href; a.target = '_blank'; a.rel = 'noreferrer'; a.textContent = '🔗 Abrir link'; a.onclick = function () { s.remove(); }; box.appendChild(a); }
    if (del) add('🗑️ Excluir', 'd', function () { del.click(); });
    add('Cancelar', '', function () {});
    s.addEventListener('click', function (e) { if (e.target === s) s.remove(); });
    document.body.appendChild(s);
  }
  document.addEventListener('click', function (e) {
    var t = e.target; if (!t || !t.closest || t.closest('button,a,input,select,textarea,label,.gi-sheet,.gi-m,#gi-ov,.modal,[role="dialog"]')) return;
    var card = t.closest('[data-testid="wish-item"]') || (t.closest('[data-testid="outing-list"]') && [].slice.call(t.closest('[data-testid="outing-list"]').children).filter(function (c) { return c.contains(t); })[0]);
    if (card) openSheet(card);
  });

  /* ---------- Cruzeiro: atualiza sozinho em segundo plano (30 min; 1 min com jogo ao vivo) ---------- */
  setInterval(function () {
    try {
      if (location.hash.replace(/^#\/?/, '') !== 'futebol' || document.visibilityState !== 'visible' || !navigator.onLine || !LOS()) return;
      var f = LOS().get().settings[0].football; var age = f && f.updatedAt ? Date.now() - new Date(f.updatedAt).getTime() : 1e12;
      var live = f && f.matches && f.matches.some(function (m) { return m.live; });
      if (age > (live ? 60000 : 30 * 60000)) { var b = document.querySelector('[data-testid="football-online"]'); if (b && !b.disabled) b.click(); }
    } catch (e) {}
  }, 60000);

  /* ---------- Detalhe dos cartões: mostra o que compõe o número (feitos, faltam, não feitos) ---------- */
  css.textContent += '.gi-dt h4{margin:12px 0 4px;font-size:13px}.gi-dt .r{display:flex;gap:8px;padding:6px 0;border-bottom:1px solid var(--line,#33415544);font-size:13.5px}.gi-dt .r .d{color:var(--muted,#93a1b8);min-width:42px}' +
    '.gi-sum{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}.gi-sum span{padding:4px 10px;border-radius:999px;border:1px solid var(--line,#33415588);font-size:12.5px;font-weight:600}';
  window.__detail = function (title, D) {
    D = D || {}; var rows = D.rows || [];
    var G = [
      { k: 'ok', ic: '✅', t: D.okLabel || 'Feitos', c: '#2bb5a0' },
      { k: 'pend', ic: '⬜', t: D.pendLabel || 'Faltam / sem marcar', c: '#e0a93b' },
      { k: 'late', ic: '⏭️', t: D.lateLabel || 'Adiados', c: '#93a1b8' },
      { k: 'bad', ic: '❌', t: D.badLabel || 'Não feitos', c: '#e25555' },
      { k: 'fut', ic: '🗓️', t: D.futLabel || 'Ainda por vir', c: '#7d93e0' }
    ];
    function dd(d) { return d ? d.slice(8, 10) + '/' + d.slice(5, 7) : ''; }
    var sum = '<div class="gi-sum">' + G.map(function (g) { var n = rows.filter(function (r) { return r.st === g.k; }).length; return n ? '<span style="color:' + g.c + '">' + g.ic + ' ' + n + ' ' + esc(g.t.toLowerCase()) + '</span>' : ''; }).join('') + '</div>';
    var body = G.map(function (g) {
      var rs = rows.filter(function (r) { return r.st === g.k; }); if (!rs.length) return '';
      return '<h4 style="color:' + g.c + '">' + g.ic + ' ' + esc(g.t) + ' (' + rs.length + ')</h4>' + rs.map(function (r) { return '<div class="r"><span class="d">' + esc(dd(r.d)) + '</span><span>' + esc(r.text) + '</span></div>'; }).join('');
    }).join('');
    var m = document.createElement('div'); m.className = 'gi-m';
    m.innerHTML = '<div class="gi-mb gi-dt" style="max-width:560px;max-height:88vh;overflow:auto"><h2>' + esc(title) + '</h2><div class="sub">O que compõe este número</div>' +
      (rows.length ? sum + body : '<div class="sub">' + esc(D.note || 'Nada para mostrar ainda.') + '</div>') +
      (D.explain ? '<div class="sub" style="margin-top:12px;line-height:1.45">' + esc(D.explain) + '</div>' : '') +
      '<div style="text-align:right;margin-top:12px"><button class="gi-btn p" id="gd-x">Fechar</button></div></div>';
    document.body.appendChild(m);
    m.querySelector('#gd-x').onclick = function () { m.remove(); };
    m.addEventListener('click', function (e) { if (e.target === m) m.remove(); });
  };

  /* ---------- Objetivos: passar o mouse mostra as metas a serem batidas (sem clicar) ---------- */
  css.textContent += '#gi-tip{position:fixed;z-index:10001;max-width:340px;max-height:60vh;overflow:auto;background:var(--card,#141c2c);color:var(--text,#e6edf7);border:1px solid var(--line,#33415588);border-radius:10px;padding:10px 12px;font:13px system-ui;box-shadow:0 8px 28px #0008;pointer-events:none;display:none}' +
    '#gi-tip b{display:block;margin-bottom:6px}#gi-tip .t{display:flex;gap:6px;padding:3px 0;align-items:baseline}#gi-tip .t i{font-style:normal;flex:none}#gi-tip .t em{margin-left:auto;font-style:normal;color:var(--muted,#93a1b8);white-space:nowrap;padding-left:8px}';
  var tip = document.createElement('div'); tip.id = 'gi-tip'; document.addEventListener('DOMContentLoaded', function () { document.body.appendChild(tip); });
  if (document.readyState !== 'loading') document.body.appendChild(tip);
  var ICON = { ok: '✅', late: '⚠️', bad: '❌', pend: '⬜' };
  document.addEventListener('mouseover', function (e) {
    var c = e.target && e.target.closest && e.target.closest('[data-testid="objective-card"]');
    if (!c || c.getAttribute('data-metas') === null) { tip.style.display = 'none'; return; }
    var lines = c.getAttribute('data-metas').split('\n').filter(Boolean);
    var name = (c.querySelector('.obj-name') || {}).textContent || 'Objetivo';
    tip.innerHTML = '<b>' + esc(name) + ' — metas a bater</b>' + (lines.length ? lines.map(function (l) {
      var p = l.split('|'); return '<div class="t"><i>' + (ICON[p[0]] || '⬜') + '</i><span>' + esc(p[1]) + '</span><em>' + esc(p[2] + (p[3] ? ' · ' + p[3] : '')) + '</em></div>';
    }).join('') : '<div class="t">Nenhuma meta ainda.</div>');
    tip.style.display = 'block';
    var r = c.getBoundingClientRect(), w = tip.offsetWidth, hgt = tip.offsetHeight;
    var x = Math.min(window.innerWidth - w - 8, Math.max(8, r.left + 12)), y = r.bottom + 6; if (y + hgt > window.innerHeight - 8) y = Math.max(8, r.top - hgt - 6);
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  });
  document.addEventListener('mouseout', function (e) { if (e.target && e.target.closest && e.target.closest('[data-testid="objective-card"]') && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('[data-testid="objective-card"]') === e.target.closest('[data-testid="objective-card"]'))) tip.style.display = 'none'; });
  document.addEventListener('scroll', function () { tip.style.display = 'none'; }, true);

  // Metas sempre no mesmo ano do objetivo (corrige as que ficaram em outro ano)
  function fixGoalYears() {
    var os = LOS(); if (!os) return; var goals = os.get().goals, byId = {}, n = 0;
    goals.forEach(function (g) { byId[g.id] = g; });
    goals.forEach(function (g) {
      var top = g, guard = 0; while (top.parentId && byId[top.parentId] && guard++ < 10) top = byId[top.parentId];
      if (top !== g && g.year !== top.year) { os.upsert('goals', Object.assign({}, g, { year: top.year }), g.name); n++; }
    });
    if (n) toast(n + ' meta(s) foram para o mesmo ano do objetivo.');
  }

  /* ---------- Edição em massa: escolha a lista, os itens e QUAIS campos preencher ---------- */
  css.textContent += '#gi-bulk{position:fixed;right:16px;bottom:108px;z-index:9998;border:1px solid var(--line,#33415588);background:var(--card,#1b2436);color:var(--text,#e6edf7);padding:9px 14px;border-radius:999px;font:600 13px system-ui,sans-serif;cursor:pointer;box-shadow:0 4px 18px #0006}' +
    '@media(max-width:900px){#gi-bulk{bottom:124px;padding:7px 11px;font-size:12px}}' +
    '.gi-bl{max-height:230px;overflow:auto;border:1px solid var(--line,#33415566);border-radius:8px;padding:6px 8px;margin:6px 0}.gi-bl label{display:flex;gap:8px;align-items:center;font-size:13px;margin:4px 0}' +
    '.gi-fr{display:grid;grid-template-columns:auto 1fr 1.4fr;gap:6px;align-items:center;margin:5px 0;font-size:13px}.gi-fr input[type=text],.gi-fr input[type=number],.gi-fr input[type=date],.gi-fr select{background:var(--bg,#0f1420);color:inherit;border:1px solid var(--line,#33415588);border-radius:6px;padding:6px;font:13px system-ui;min-width:0}';
  var BULK = { races: 'Corridas', wishlist: 'Compras e desejos', outings: 'Passeios', videos: 'Vídeos', tasks: 'Tarefas', importantDates: 'Datas importantes', habits: 'Hábitos', books: 'Livros', carRecords: 'Carro', goals: 'Metas', events: 'Eventos do calendário' };
  // a lista já abre na aba em que você está
  var ROUTE = { rotina: 'habits', tarefas: 'tasks', metas: 'goals', calendario: 'events', datas: 'importantDates', carro: 'carRecords', passeios: 'outings', compras: 'wishlist', videos: 'videos', saude: 'races', estudos: 'books' };
  var SKIP = /^(id|createdAt|updatedAt|demo|gcalId|gCal|gCalName|gUpdated|gSyncedAt|gtaskId|gContact|ytId|queue)$/;
  function recName(r) { return r.name || r.title || r.service || r.id; }
  function openBulk() {
    var os = LOS(); if (!os) return;
    var m = document.createElement('div'); m.className = 'gi-m';
    var opts = Object.keys(BULK).map(function (k) { return '<option value="' + k + '">' + BULK[k] + ' (' + os.get()[k].length + ')</option>'; }).join('');
    m.innerHTML = '<div class="gi-mb" style="max-width:640px;max-height:92vh;overflow:auto"><h2>✎ Edição em massa</h2><div class="sub">1) escolha a lista · 2) marque os itens · 3) marque só os campos que quer preencher · 4) aplicar</div>' +
      '<div class="gi-f"><label>Lista<select id="gb-c">' + opts + '</select></label><label>Buscar<input type="text" id="gb-q" placeholder="filtrar por nome"></label></div>' +
      '<div class="gi-bl" id="gb-items"></div><div class="sub"><a href="#" id="gb-all">marcar todos os visíveis</a> · <a href="#" id="gb-none">limpar</a> · <span id="gb-n"></span></div>' +
      '<h3 style="font-size:14px;margin:10px 0 4px">Campos a preencher (só os marcados serão alterados)</h3><div id="gb-fields"></div>' +
      '<div style="text-align:right;margin-top:12px"><button class="gi-btn" id="gb-x">Fechar</button><button class="gi-btn" id="gb-del" style="color:#ff8a8a;border-color:#ff8a8a">🗑️ Excluir selecionados</button><button class="gi-btn p" id="gb-go">Aplicar aos selecionados</button></div></div>';
    document.body.appendChild(m);
    var $ = function (id) { return m.querySelector('#' + id); }, sel = {};
    function coll() { return $('gb-c').value; }
    function rows() { var q = $('gb-q').value.trim().toLowerCase(); return os.get()[coll()].filter(function (r) { return !q || String(recName(r)).toLowerCase().indexOf(q) >= 0; }); }
    function drawItems() {
      $('gb-items').innerHTML = rows().map(function (r) { return '<label><input type="checkbox" data-id="' + esc(r.id) + '"' + (sel[r.id] ? ' checked' : '') + '> ' + esc(recName(r)) + '</label>'; }).join('') || '<span class="sub">Nada nesta lista.</span>';
      $('gb-items').querySelectorAll('input').forEach(function (c) { c.onchange = function () { sel[c.getAttribute('data-id')] = c.checked; cnt(); }; }); cnt();
    }
    function cnt() { $('gb-n').textContent = Object.keys(sel).filter(function (k) { return sel[k]; }).length + ' selecionado(s)'; }
    function drawFields() {
      var recs = os.get()[coll()], keys = {};
      recs.forEach(function (r) { Object.keys(r).forEach(function (k) { var v = r[k]; if (!SKIP.test(k) && (v === null || typeof v !== 'object')) keys[k] = keys[k] || typeof v; }); });
      $('gb-fields').innerHTML = Object.keys(keys).sort().map(function (k) {
        var vals = {}; recs.forEach(function (r) { if (r[k] !== undefined && r[k] !== '' && typeof r[k] !== 'object') vals[String(r[k])] = 1; });
        var list = Object.keys(vals).slice(0, 12), dateLike = /(date|At|Date|deadline|due)/.test(k) && list.every(function (v) { return /^\d{4}-\d\d-\d\d/.test(v); });
        var type = keys[k] === 'number' ? 'number' : keys[k] === 'boolean' ? 'bool' : dateLike ? 'date' : 'text';
        var input = type === 'bool' ? '<select data-v="' + k + '"><option value="true">sim</option><option value="false">não</option></select>' :
          '<input type="' + (type === 'text' ? 'text' : type) + '" data-v="' + k + '" list="gb-dl-' + k + '" placeholder="valor"><datalist id="gb-dl-' + k + '">' + list.map(function (v) { return '<option value="' + esc(v) + '">'; }).join('') + '</datalist>';
        return '<div class="gi-fr"><input type="checkbox" data-k="' + k + '" data-t="' + type + '"><span>' + esc(k) + '</span>' + input + '</div>';
      }).join('');
    }
    $('gb-c').onchange = function () { sel = {}; drawItems(); drawFields(); };
    $('gb-q').oninput = drawItems;
    $('gb-all').onclick = function (e) { e.preventDefault(); rows().forEach(function (r) { sel[r.id] = true; }); drawItems(); };
    $('gb-none').onclick = function (e) { e.preventDefault(); sel = {}; drawItems(); };
    $('gb-x').onclick = function () { m.remove(); };
    m.addEventListener('click', function (e) { if (e.target === m) m.remove(); });
    $('gb-go').onclick = function () {
      var ids = Object.keys(sel).filter(function (k) { return sel[k]; }), ch = {};
      m.querySelectorAll('input[data-k]:checked').forEach(function (c) {
        var k = c.getAttribute('data-k'), t = c.getAttribute('data-t'), el = m.querySelector('[data-v="' + k + '"]'), v = el.value;
        ch[k] = t === 'bool' ? v === 'true' : t === 'number' ? (v === '' ? undefined : Number(v)) : (v === '' ? undefined : v);
      });
      if (!ids.length) { toast('Marque ao menos um item.', true); return; }
      if (!Object.keys(ch).length) { toast('Marque ao menos um campo para preencher.', true); return; }
      if (!window.confirm('Alterar ' + Object.keys(ch).length + ' campo(s) em ' + ids.length + ' item(ns)?')) return;
      ids.forEach(function (id) { var r = os.get()[coll()].find(function (x) { return x.id === id; }); if (r) os.upsert(coll(), Object.assign({}, r, ch), recName(r)); });
      toast('Pronto: ' + ids.length + ' item(ns) atualizado(s).'); m.remove();
    };
    $('gb-del').onclick = function () {
      var ids = Object.keys(sel).filter(function (k) { return sel[k]; });
      if (!ids.length) { toast('Marque ao menos um item para excluir.', true); return; }
      if (!window.confirm('EXCLUIR ' + ids.length + ' item(ns) de "' + BULK[coll()] + '"? Não dá para desfazer.')) return;
      var n = 0; ids.forEach(function (id) { var r = os.get()[coll()].find(function (x) { return x.id === id; }); if (r) { os.remove(coll(), id, recName(r)); n++; } });
      sel = {}; toast(n + ' item(ns) excluído(s).'); drawItems(); drawFields();
    };
    var rt = ROUTE[location.hash.replace(/^#\/?/, '').split(/[/?]/)[0]]; if (rt && BULK[rt]) $('gb-c').value = rt;
    drawItems(); drawFields();
  }
  var bulkBtn = document.createElement('button'); bulkBtn.id = 'gi-bulk'; bulkBtn.type = 'button'; bulkBtn.textContent = '✎ Editar/excluir vários'; bulkBtn.title = 'Editar ou excluir vários itens de uma vez (abre na aba em que você está)';
  bulkBtn.addEventListener('click', openBulk);

  function ready(cb) { var n = 0; (function w() { if (LOS()) return cb(); if (++n > 200) return; setTimeout(w, 150); })(); }
  function boot() {
    document.body.appendChild(bulkBtn); document.body.appendChild(fab); document.body.appendChild(ov); render();
    if (S.connectedOnce && !S.server) ensureTC(function () {});
    ready(function () {
      setTimeout(migrateYT, 2500); setTimeout(unqueueYT, 4000); setTimeout(fixGoalYears, 5000); setTimeout(cleanSamples, 6000);
      // Futebol: já abre atualizado (sem precisar entrar na aba) e renova a cada 30 min enquanto o app está aberto
      setTimeout(function () { window.__fbAuto && window.__fbAuto(); }, 7000);
      setInterval(function () { window.__fbAuto && window.__fbAuto(); }, 30 * 60000);
      document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') window.__fbAuto && window.__fbAuto(); });
      setTimeout(async function () {
        if (S.server && !tokenOk()) { await serverRefresh(); render(); }
        if (tokenOk() && S.auto !== false) syncAll(true);
      }, 4000);
    });
    // mantém o acesso do Google sempre fresco (o servidor renova sem pedir nada)
    setInterval(function () { if (S.server && (!tokenOk() || S.exp - Date.now() < 10 * 60000)) serverRefresh().then(render); }, 5 * 60000);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible' && S.server && (!tokenOk() || S.exp - Date.now() < 10 * 60000)) serverRefresh().then(render); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();

  // para testes
  window.__GI = { S: S, syncCalendar: syncCalendar, syncTasks: syncTasks, dedupeTasks: dedupeTasks, syncContacts: syncContacts, ytSync: ytSync, ytLists: ytLists, tokenOk: tokenOk, setToken: function (t) { S.token = t; S.exp = Date.now() + 3600000; S.scopes = SCOPES; save(); render(); } };
})();
