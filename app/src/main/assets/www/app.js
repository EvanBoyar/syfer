/* Syfer: NYC restaurant grades and inspection results.
 * Screens and navigation. All restaurant data comes from data.js (SyferData),
 * which keeps the full list in memory, so everything here is instant and
 * works offline; only a restaurant's very latest inspections, map tiles and
 * shared-link lookups touch the network. */
(function () {
  'use strict';

  var V = window.SyferViolations;
  var D = window.SyferData;
  var NATIVE = window.SyferNative || null;
  var PAGE = 40;

  var $ = function (id) { return document.getElementById(id); };

  // ---------------------------------------------------------------- helpers

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  /** '2026-12-11...' -> 'Dec 11, 2026'. Parsed by hand so time zones can't shift the day. */
  function fmtDate(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
    if (!m || m[1] < '1901') return '';
    return MONTHS[+m[2] - 1] + ' ' + (+m[3]) + ', ' + m[1];
  }
  function fmtDist(ft) {
    if (ft < 500) return Math.max(50, Math.round(ft / 50) * 50) + ' ft';
    return (ft / 5280).toFixed(ft < 5280 ? 2 : 1).replace(/^0/, '') + ' mi';
  }
  function plural(n, one, many) { return n.toLocaleString('en-US') + ' ' + (n === 1 ? one : many); }
  function yearAgo() { return new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10); }

  /** How a restaurant's standing is drawn, from its status code (see SyferData.kind). */
  function view(k) {
    switch (k) {
      case 'X': return { cls: 'word closed', html: 'Closed', label: 'Closed by the Health Department' };
      case 'R': return { cls: 'word reopened', html: 'Was closed', label: 'Closed by the Health Department, reopened, not graded since' };
      case 'As': case 'Bs': case 'Cs': return { cls: 'g-' + k[0], html: '<span class="star">' + k[0] + '<sup>*</sup></span>', label: 'Scored in ' + k[0] + ' range, no posted grade' };
      case 'A': case 'B': case 'C': return { cls: 'g-' + k, html: k, label: 'Grade ' + k };
      case 'P': return { cls: 'word', html: 'Grade pending', label: 'Grade pending' };
      default: return { cls: 'word', html: 'Not inspected', label: 'Not inspected yet' };
    }
  }
  function placard(s, big) {
    var v = view(D.kind(s));
    if (big) {
      return '<div class="placard big ' + v.cls + '" role="img" aria-label="' + v.label + '">' +
        '<span class="cap">Sanitary inspection grade</span><span class="letter">' + v.html + '</span></div>';
    }
    return '<span class="placard ' + v.cls + '" role="img" aria-label="' + v.label + '">' + v.html + '</span>';
  }
  /** Small grade mark for one inspection in the history. */
  function gchip(grade, score) {
    var st = D.starGrade(grade, score);
    if (st) return '<span class="gchip g-' + st + '"><span class="star">' + st + '<sup>*</sup></span></span>';
    if (/^[ABC]$/.test(grade)) return '<span class="gchip g-' + grade + '">' + grade + '</span>';
    return '<span class="gchip word">' + (grade === 'Z' || grade === 'P' ? 'Pending' : 'None') + '</span>';
  }

  var ICONS = window.SyferIcons || {};
  var CAT_ICON = { pest: 'bug', temp: 'thermometer', food: 'shield-alert', hygiene: 'hand', facility: 'wrench', admin: 'file-text' };
  function icon(inner, cls) { return '<svg class="ic ' + (cls || '') + '" viewBox="0 0 24 24" aria-hidden="true">' + inner + '</svg>'; }
  var CHEV = icon('<path d="m6.5 9.5 5.5 5.5 5.5-5.5"/>', 'chev');
  var CHECK = icon('<path d="m5 12.5 4.5 4.5L19 7.5"/>');
  var CLOSE = icon('<path d="m7 7 10 10M17 7 7 17"/>');
  var WARN = icon('<path d="M12 4 3 19.5h18z"/><path d="M12 10v4.5M12 17.2v.1"/>');

  // --------------------------------------------------------------- location

  var here = { pos: null, at: 0 };
  /** Current position, reusing a recent fix. Rejects with {geo:true, code}. */
  function getPosition(maxAgeMs, fresh) {
    return new Promise(function (ok, fail) {
      if (!fresh && here.pos && Date.now() - here.at < maxAgeMs) return ok(here.pos);
      if (!navigator.geolocation) return fail({ geo: true, code: 0 });
      navigator.geolocation.getCurrentPosition(function (p) {
        here.pos = { lat: p.coords.latitude, lng: p.coords.longitude }; here.at = Date.now();
        ok(here.pos);
      }, function (err) { fail({ geo: true, code: err && err.code }); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: fresh ? 0 : 60000 });
    });
  }
  var loc = { ok: false, asked: false };
  /** True when the phone has already said yes to location, so there's nothing to ask. */
  function locationGranted() {
    if (NATIVE && NATIVE.hasLocation) { try { return Promise.resolve(!!NATIVE.hasLocation()); } catch (e) { /* older shell */ } }
    if (navigator.permissions && navigator.permissions.query) {
      return navigator.permissions.query({ name: 'geolocation' }).then(function (st) { return st.state === 'granted'; }, function () { return false; });
    }
    return Promise.resolve(false);
  }
  /** Where you are if Syfer may know it without asking; otherwise null. Never prompts. */
  function quietPosition() {
    if (here.pos && Date.now() - here.at < 120000) return Promise.resolve(here.pos);
    return locationGranted().then(function (ok) {
      loc.ok = ok;
      return ok ? getPosition(120000)['catch'](function () { return here.pos; }) : here.pos;
    });
  }
  function geoErrorText(e) {
    return e && e.code === 1
      ? 'Syfer needs permission to use your location. Allow it in your phone’s settings for Syfer, then try again.'
      : 'Your location isn’t available right now. Check that location is turned on, then try again.';
  }

  // ------------------------------------------------------------------- rows

  function closureFlag(s, k) {
    if (k === 'X') return '<span class="flag">Closed by the Health Department' + (s.last ? ' ' + fmtDate(s.last) : '') + '</span>';
    if (k === 'R') return '<span class="flag">Closed by Health Dept ' + fmtDate(s.lclosed) + '. Reopened, not graded since</span>';
    var h = '';
    if (s.lclosed && s.lclosed >= yearAgo()) h += '<span class="flag soft">Closed by Health Dept ' + fmtDate(s.lclosed) + ', since reopened</span>';
    if (D.newerScore(s) != null) h += '<span class="flag soft">Posted grade is still ' + s.grade + '. Scored ' + s.lscore + ' points on ' + fmtDate(s.ldate) + '</span>';
    return h;
  }
  function rowHTML(s, dist, showVegan) {
    var k = D.kind(s);
    var where = [s.addr, s.boro].filter(Boolean).join(', ');
    var meta = [s.cuisine, s.last ? 'inspected ' + fmtDate(s.last) : 'not inspected yet'].filter(Boolean).join(', ');
    meta = meta.charAt(0).toUpperCase() + meta.slice(1);
    return '<button class="row" data-camis="' + esc(s.camis) + '">' + placard(s) +
      '<span class="row-main"><span class="row-name">' + esc(s.name) + '</span>' +
      '<span class="row-addr">' + esc(where) + '</span>' +
      '<span class="row-meta">' + esc(meta) + '</span>' +
      (s.aka && filters.q && s.rel >= 3.5 ? '<span class="row-meta">Also known as ' + esc(s.aka) + '</span>' : '') +
      (showVegan && s.vegan ? '<span class="tag">' + (s.vegan === 2 ? 'Fully vegan' : 'Vegan options') + '</span>' : '') +
      closureFlag(s, k) + '</span>' +
      (dist ? '<span class="row-dist">' + esc(dist) + '</span>' : '<span></span>') + '</button>';
  }
  function skeleton(n) {
    var h = '';
    for (var i = 0; i < n; i++) h += '<div class="skel"><i class="p"></i><div><i class="l1"></i><i class="l2"></i></div></div>';
    return h;
  }
  function stateHTML(title, body, btnLabel, act) {
    return '<div class="state"><h3>' + esc(title) + '</h3><p>' + esc(body) + '</p>' +
      (btnLabel ? '<button class="btn" data-act="' + act + '">' + esc(btnLabel) + '</button>' : '') + '</div>';
  }

  // ----------------------------------------------------------------- search

  var BOROS = ['Manhattan', 'Brooklyn', 'Queens', 'Bronx', 'Staten Island'];
  var GRADES = [['perfect', 'Perfect: zero points'], ['A', 'Grade A'], ['B', 'Grade B'], ['C', 'Grade C'], ['pending', 'Starred: latest score, not the posted grade'], ['none', 'Not inspected yet']];
  var SORTS = [['near', 'Closest to me'], ['best', 'Best results first'], ['worst', 'Worst results first'], ['latest', 'Latest inspection'], ['name', 'Name, A to Z']];
  var SORT_LABEL = { near: 'Closest first', best: 'Best first', worst: 'Worst first', latest: 'Latest first', name: 'A to Z', match: 'Best match' };
  var VEGAN = [['any', 'Fully vegan or vegan options'], ['only', 'Fully vegan only'], ['options', 'Vegan options, but not fully vegan']];
  var CLOSURES = [['now', 'Closed right now'], ['year', 'Closed in the past 12 months']];

  // sort starts as "closest to me"; until you pick one yourself, typing a name ranks by best match instead.
  var filters = { q: '', sort: 'near', sortChosen: false, grade: '', boro: '', cuisine: '', vegan: '', closure: '' };
  // Filters and the sort are remembered between launches; the search text is not.
  var KEPT = ['sort', 'grade', 'boro', 'cuisine', 'vegan', 'closure'];
  try {
    var kept = JSON.parse(localStorage.getItem('syfer.filters') || 'null');
    if (kept) {
      KEPT.forEach(function (k) { if (typeof kept[k] === 'string') filters[k] = kept[k]; });
      filters.sortChosen = kept.sortChosen === true;
      if (!filters.sort) filters.sort = 'near';
    }
  } catch (e) { /* start fresh */ }
  function keepFilters() {
    var o = { sortChosen: filters.sortChosen };
    KEPT.forEach(function (k) { o[k] = filters[k]; });
    try { localStorage.setItem('syfer.filters', JSON.stringify(o)); } catch (e) { /* not kept */ }
  }
  var explore = { all: [], shown: 0, error: '', busy: true, token: 0, order: 'latest', noLoc: false };

  function anyFilter() { return filters.grade || filters.boro || filters.cuisine || filters.vegan || filters.closure; }

  function renderChips() {
    var caret = icon('<path d="m6.5 9.5 5.5 5.5 5.5-5.5"/>');
    function chip(act, label, on, toggle) {
      return '<button class="chip' + (on ? ' on' : '') + '" data-act="' + act + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(label) + (toggle ? '' : caret) + '</button>';
    }
    var sortLabel = SORT_LABEL[explore.order] || 'Sort';
    var gradeLabel = filters.grade === 'perfect' ? 'Perfect' : filters.grade === 'pending' ? 'Starred grades' : filters.grade === 'none' ? 'Not inspected' : filters.grade ? 'Grade ' + filters.grade : 'Grade';
    var closeLabel = filters.closure === 'now' ? 'Closed now' : filters.closure === 'year' ? 'Closed this year' : 'Closures';
    $('chips').innerHTML = chip('f-sort', sortLabel, filters.sortChosen) + chip('f-grade', gradeLabel, !!filters.grade) +
      chip('f-vegan', filters.vegan === 'only' ? 'Fully vegan' : filters.vegan === 'options' ? 'Vegan options' : filters.vegan ? 'Vegan-friendly' : 'Vegan', !!filters.vegan) + chip('f-cuisine', filters.cuisine || 'Cuisine', !!filters.cuisine) +
      chip('f-boro', filters.boro || 'Borough', !!filters.boro) + chip('f-closure', closeLabel, !!filters.closure);
    chipHint();
  }
  /** Fade the edge of the filter row, and show an arrow, whenever more filters sit off-screen. */
  function chipHint() {
    var el = $('chips'), room = el.scrollWidth - el.clientWidth;
    $('chipwrap').classList.toggle('more-r', room - el.scrollLeft > 6);
    $('chipwrap').classList.toggle('more-l', el.scrollLeft > 6);
  }
  $('chips').addEventListener('scroll', chipHint, { passive: true });
  window.addEventListener('resize', chipHint);

  function filterSpec() {
    return { q: filters.q, grade: filters.grade, boro: filters.boro, cuisine: filters.cuisine, vegan: filters.vegan, closure: filters.closure };
  }
  function exploreTitle() {
    var n = explore.all.length, q = filters.q.trim();
    if (explore.pinned) return plural(n, 'restaurant', 'restaurants') + ' at ' + q;
    var order = { near: ', closest first', best: ', best results first', worst: ', worst results first', latest: ', latest inspections first', name: ', A to Z', match: '' }[explore.order];
    if (/^\d{5}$/.test(q)) return plural(n, 'restaurant', 'restaurants') + ' in ' + q + order;
    if (q) return plural(n, 'result', 'results') + ' for “' + q + '”' + order;
    return plural(n, 'restaurant', 'restaurants') + order;
  }

  /** Recompute the Search results from the in-memory list. */
  function runExplore(keepScroll) {
    var token = ++explore.token;
    explore.error = '';
    if (explore.pinned) {   // a shared address with several restaurants: show exactly those
      explore.all = explore.pinned; explore.busy = false; explore.noLoc = false; explore.order = 'match';
      explore.shown = PAGE; renderChips(); renderExplore();
      return;
    }
    var first = explore.busy;
    quietPosition().then(function (pos) {
      if (token !== explore.token) return;
      var f = filterSpec();
      var typed = filters.q.trim() && !/^\d{5}$/.test(filters.q.trim());
      var want = !filters.sortChosen && typed ? 'match' : filters.sort;
      explore.noLoc = want === 'near' && !pos;
      explore.order = explore.noLoc ? 'latest' : want;
      f.sort = explore.order;
      if (pos) f.near = { lat: pos.lat, lng: pos.lng };
      explore.all = D.search(f);
      explore.busy = false;
      if (!keepScroll || first) { explore.shown = PAGE; $('view-explore').scrollTop = 0; }
      renderChips();
      renderExplore();
    });
  }
  /** Ask for location (this is the one place Search prompts), then sort by distance. */
  function useLocation() {
    getPosition(0).then(function () { loc.ok = true; runExplore(); }, function (e) {
      explore.error = geoErrorText(e); renderExplore();
    });
  }

  /** The refresh button: take a brand-new location fix, then sort again. */
  function refreshNear() {
    var btn = $('explore-refresh');
    if (btn.classList.contains('busy')) return;
    btn.classList.add('busy');
    getPosition(0, true).then(function () { loc.ok = true; btn.classList.remove('busy'); runExplore(); }, function (e) {
      btn.classList.remove('busy'); explore.error = geoErrorText(e); renderExplore();
    });
  }
  function setHead(text) {
    $('explore-head').textContent = text;
    $('explore-refresh').hidden = !(text && !explore.busy && !explore.error && explore.order === 'near');
  }

  function renderExplore() {
    var list = $('explore-list'), more = $('explore-more');
    if (explore.busy) { setHead('Loading…'); list.innerHTML = skeleton(7); more.innerHTML = ''; return; }
    if (explore.error) {
      setHead('');
      list.innerHTML = '';
      more.innerHTML = stateHTML(D.all().length ? 'Couldn’t sort by distance' : 'Something went wrong', explore.error, 'Try again', 'retry-explore');
      return;
    }
    setHead(exploreTitle());
    if (!explore.all.length) {
      list.innerHTML = '';
      more.innerHTML = stateHTML('No restaurants match', filters.vegan && filters.cuisine
        ? 'Vegan tags come from OpenStreetMap volunteers and don’t cover every restaurant. Try another cuisine or remove a filter.'
        : 'Try a shorter name, check the spelling, or remove a filter.', anyFilter() ? 'Clear filters' : '', 'clear-filters');
      return;
    }
    var near = !!here.pos;
    list.innerHTML = (explore.noLoc ? '<div class="locbar"><span>Turn on location to see the closest restaurants first.</span><button class="textbtn" data-act="use-location">Use my location</button></div>' : '') +
      explore.all.slice(0, explore.shown).map(function (s) { return rowHTML(s, near && s.dist != null && s.lat ? fmtDist(s.dist) : '', filters.vegan); }).join('');
    more.innerHTML = explore.shown < explore.all.length ? '<button class="btn quiet" data-act="more-explore">Show more</button>' : '';
  }
  function moreExplore() {
    if (explore.shown >= explore.all.length) return;
    explore.shown += PAGE;
    renderExplore();
  }

  // ------------------------------------------------------------------ saved

  var saved = loadSaved();
  function loadSaved() {
    try {
      var ids = JSON.parse(localStorage.getItem('syfer.saved2') || 'null');
      if (Array.isArray(ids)) return ids.map(String);
      // Versions before 2.0 stored whole records.
      var old = JSON.parse(localStorage.getItem('syfer.saved') || '[]');
      return Array.isArray(old) ? old.map(function (s) { return String(s.camis); }) : [];
    } catch (e) { return []; }
  }
  function storeSaved() {
    try { localStorage.setItem('syfer.saved2', JSON.stringify(saved)); } catch (e) { /* storage full or off */ }
    pushSaved();
  }
  // "Tell me when a saved restaurant gets a new result": the Android shell checks the city twice a day.
  var watchSaved = false;
  try { watchSaved = localStorage.getItem('syfer.watch') === '1'; } catch (e) { /* off */ }
  function pushSaved() {
    if (!(NATIVE && NATIVE.setSavedWatch)) return;
    var items = saved.map(D.get).filter(Boolean).map(function (r) { return [r.camis, r.name]; });
    try { NATIVE.setSavedWatch(JSON.stringify({ on: watchSaved, items: items })); } catch (e) { /* older shell */ }
  }
  function toggleWatch() {
    watchSaved = !watchSaved;
    try { localStorage.setItem('syfer.watch', watchSaved ? '1' : ''); } catch (e) { /* not kept */ }
    pushSaved();
    if (tab === 'saved') renderSaved();
    redrawAlerts();
    var st = watchSaved && alertStatus();
    if (st && !st.notifications && NATIVE.requestAlertPermission) { try { NATIVE.requestAlertPermission('notify'); } catch (e) { /* older shell */ } }
  }
  function isSaved(camis) { return saved.indexOf(camis) >= 0; }
  function renderSaved() {
    var body = $('saved-body');
    var rows = saved.map(D.get).filter(Boolean);
    if (!rows.length) {
      body.innerHTML = stateHTML('Nothing saved yet', 'Open a restaurant and tap Save to keep an eye on its grade here.', 'Search restaurants', 'go-explore');
      return;
    }
    var st = watchSaved ? alertStatus() : null;
    body.innerHTML = '<button class="opt nrow watch" role="switch" aria-checked="' + watchSaved + '" data-act="watch-saved"><span class="lab">Notify me of new grades</span><span class="switch"></span></button>' +
      (st && !st.notifications ? '<p class="watchnote"><button class="textbtn" data-act="alerts-perm" data-perm="notify" style="padding:0;min-height:0">Allow notifications</button></p>' : '') +
      '<div class="list">' + rows.map(function (s) { return rowHTML(s); }).join('') + '</div>';
  }

  // ------------------------------------------------------- restaurant page

  function isFoodSafety(type) { return /^(Cycle|Pre-permit)/i.test(type || ''); }
  var PROGRAMS = [
    [/^Cycle/i, 'Routine inspection'], [/^Pre-permit \(Non/i, 'Pre-opening inspection'], [/^Pre-permit/i, 'New restaurant inspection'],
    [/^Administrative/i, 'Paperwork and signage check'], [/^Smoke-Free/i, 'Smoking rules check'], [/^Calorie/i, 'Calorie posting check'],
    [/^Trans Fat/i, 'Trans fat check'], [/^Sodium/i, 'Sodium warning check'], [/^Inter-Agency/i, 'Task force inspection'],
    [/^Accelerated/i, 'Accelerated inspection']
  ];
  function typeLabel(type) {
    if (!type) return 'Inspection';
    var parts = type.split(' / '), prog = parts[0], kind = parts[1] || '', label = prog;
    for (var i = 0; i < PROGRAMS.length; i++) if (PROGRAMS[i][0].test(prog)) { label = PROGRAMS[i][1]; break; }
    if (/^Re-inspection/i.test(kind)) label += ', follow-up visit';
    else if (/Reopening/i.test(kind)) label += ', reopening visit';
    else if (/Second Compliance/i.test(kind)) label += ', second compliance visit';
    else if (/Compliance/i.test(kind)) label += ', compliance visit';
    return label;
  }

  /** Fold one restaurant's per-violation rows into inspections, newest first. */
  function buildDetail(rows, s, src) {
    var map = {}, list = [];
    rows.forEach(function (r) {
      var d = (r.inspection_date || '').slice(0, 10);
      if (!d || d < '1901') return;
      var key = d + '|' + (r.inspection_type || '');
      var insp = map[key];
      if (!insp) {
        insp = map[key] = { date: d, type: r.inspection_type || '', score: null, grade: '', action: r.action || '', viol: [], seen: {} };
        list.push(insp);
      }
      if (r.score != null && r.score !== '' && !isNaN(+r.score)) insp.score = +r.score;
      if (r.grade) insp.grade = r.grade;
      if (r.action && !insp.action) insp.action = r.action;
      var text = (r.violation_description || '').trim();
      if (text || r.violation_code) {
        var k = (r.violation_code || '') + '|' + text;
        if (!insp.seen[k]) {
          insp.seen[k] = 1;
          var sum = V.summarize(text);
          insp.viol.push({ code: r.violation_code || '', text: text, crit: r.critical_flag === 'Critical', title: sum.title, icon: ICONS[sum.icon] ? sum.icon : CAT_ICON[sum.cat] || 'file-text' });
        }
      }
    });
    list.sort(function (a, b) {
      return a.date < b.date ? 1 : a.date > b.date ? -1 : (isFoodSafety(b.type) ? 1 : 0) - (isFoodSafety(a.type) ? 1 : 0);
    });
    var graded = null, food = null, lastClosure = null, scored = null, nViol = 0;
    list.forEach(function (i) {
      i.viol.sort(function (a, b) { return (b.crit ? 1 : 0) - (a.crit ? 1 : 0); });
      i.nCrit = i.viol.filter(function (v) { return v.crit; }).length;
      nViol += i.viol.length;
      if (!graded && i.grade) graded = i;
      if (!scored && i.score != null) scored = i;
      if (!food && isFoodSafety(i.type)) food = i;
      if (!lastClosure && D.isClosure(i.action)) lastClosure = i;
      window.SyferPoints.split(i.viol, i.score);
    });
    // The page's own standing, computed from these rows, so it can be newer than the list.
    var now = {
      camis: s.camis, name: s.name, addr: s.addr, boro: s.boro, zip: s.zip, cuisine: s.cuisine, phone: s.phone, vegan: s.vegan, aka: s.aka,
      last: list[0] ? list[0].date : '', grade: graded ? graded.grade : '', gradeDate: graded ? graded.date : '',
      pscore: graded ? graded.score : null, lclosed: lastClosure ? lastClosure.date : '',
      lscore: scored ? scored.score : null, ldate: scored ? scored.date : '', lat: s.lat, lng: s.lng,
      closed: !!list[0] && list.some(function (i) { return i.date === list[0].date && D.isClosure(i.action); }) &&
        !list.some(function (i) { return i.date === list[0].date && /re-opened/i.test(i.action); })
    };
    return { s: now, inspections: list, graded: graded, focus: food || list[0] || null, source: src.source, at: src.at,
      stamp: list.length + '|' + (list[0] ? list[0].date : '') + '|' + nViol };
  }

  var detail = { camis: '', data: null, waiting: false, offline: false, token: 0 };

  /** "7 points", "5 to 8 points", or '' when the city's total doesn't say. */
  function ptsText(v) {
    var p = v.pts;
    if (!p) return '';
    if (p.none) return 'not scored';
    var n = p.lo === p.hi ? p.lo + (p.lo === 1 ? ' point' : ' points') : p.lo + ' to ' + p.hi + ' points';
    return n + (p.shared ? ' for all pest findings' : '');
  }
  function violHTML(list) {
    return '<ul class="vlist">' + list.map(function (v) {
      var pts = ptsText(v);
      return '<li class="viol' + (v.crit ? ' crit' : '') + '">' +
        '<button class="viol-head" data-act="toggle" aria-expanded="false">' +
        '<span class="vicon">' + icon(ICONS[v.icon] || '') + '</span>' +
        '<span><span class="vtitle">' + esc(v.title) + '</span><span class="vtag">' + (v.crit ? 'Critical' : 'General') + '</span>' +
        (pts ? '<span class="vpts">, ' + pts + '</span>' : '') + '</span>' + CHEV + '</button>' +
        '<div class="viol-full" hidden><p>' + esc(v.text || 'The city recorded this violation without a description.') + '</p>' +
        '<p class="src">Official wording' + (v.code ? ', violation code ' + esc(v.code) : '') + '</p>' +
        (v.pts && !v.pts.none ? '<p class="src">The city publishes only the visit’s total. Syfer works out each violation’s points from that total and the city’s scoring table' +
          (v.pts.lo === v.pts.hi ? '.' : ', and here more than one split fits.') + '</p>' : '') + '</div></li>';
    }).join('') + '</ul>';
  }
  function countsText(i) {
    if (!i.viol.length) return 'No violations';
    var gen = i.viol.length - i.nCrit, parts = [];
    if (i.nCrit) parts.push('<b>' + i.nCrit + ' critical</b>');
    if (gen) parts.push(gen + ' general');
    return parts.join(', ');
  }
  function scoreHTML(i) {
    var pct = Math.max(0.6, Math.min(i.score, 41.3) / 42 * 100);
    return '<div class="score"><div class="score-top"><span class="score-num">' + i.score + '</span>' +
      '<span class="score-unit">' + (i.score === 1 ? 'point' : 'points') + '</span>' +
      '<span class="score-counts">' + countsText(i) + '</span></div>' +
      '<div class="scale" aria-hidden="true"><span class="sa"></span><span class="sb"></span><span class="sc"></span><i class="mark" style="left:' + pct.toFixed(1) + '%"></i></div>' +
      '<div class="scale-lab" aria-hidden="true"><span>A, 0 to 13</span><span>B, 14 to 27</span><span>C, 28 or more</span></div>' +
      '<p class="scale-note">Each violation adds points, so fewer is better.</p></div>';
  }
  function actionNote(i) {
    if (D.isClosure(i.action)) return 'The Health Department ordered the restaurant closed at this visit.';
    if (/re-opened/i.test(i.action)) return 'The Health Department allowed the restaurant to reopen at this visit.';
    return '';
  }
  function inspectionBody(i, withTools) {
    var note = actionNote(i);
    var h = note ? '<p class="insp-note plain" style="padding-top:12px">' + note + '</p>' : '';
    if (!i.viol.length) return h + '<p class="noviol">No violations recorded at this visit.</p>';
    h += violHTML(i.viol);
    if (withTools && i.viol.length > 1) h += '<div class="vtools"><button class="textbtn" data-act="toggle-all" aria-pressed="false">Show all official wording</button></div>';
    return h;
  }

  function gradeLine(d) {
    var g = d.graded, f = d.focus, s = d.s, k = D.kind(s), pts = function (n) { return n + (n === 1 ? ' point' : ' points'); };
    if (!d.inspections.length) return '<strong>Not inspected yet.</strong><span class="note">The city lists this restaurant but has no inspection on record.</span>';
    var b = k.length === 2 ? D.basis(s) : null;
    if (b) {
      var lead = '<strong>Scored in ' + k[0] + ' range</strong> on ' + fmtDate(b.date) + ' with ' + pts(b.score) + '.<span class="note">* ';
      if (b.from === 'pending') return lead + 'The restaurant is contesting this result, so the card in its window reads “Grade Pending” until its hearing.</span>';
      if (b.from === 'later') return lead + 'The card in its window has read “Grade Pending” since ' + fmtDate(s.gradeDate) + (s.pscore != null ? ' (' + pts(s.pscore) + ')' : '') + '. This later visit scored worse.</span>';
      if (b.from === 'newer') return lead + 'The card in its window still says ' + s.grade + ', issued ' + fmtDate(s.gradeDate) + '. The city doesn’t issue a new grade until a follow-up visit, so this is what its latest score would earn.</span>';
      return lead + 'No grade is posted for this restaurant yet. The city sets one at a follow-up visit, so this is what its latest score would earn.</span>';
    }
    if (g && (g.grade === 'Z' || g.grade === 'P')) return '<strong>Grade pending</strong> since ' + fmtDate(g.date) + '.';
    if (!g || !/^[ABC]$/.test(g.grade)) return '<strong>No grade yet.</strong>';
    var h = '<strong>Grade ' + g.grade + '</strong>, issued ' + fmtDate(g.date) + '.';
    if (f && f.score != null && !f.grade && f.date > g.date) {
      h += '<span class="note">Inspected again ' + fmtDate(f.date) + ' and scored ' + pts(f.score) +
        (f.score >= 14 ? ' (' + D.letterFor(f.score) + ' range). No new grade is given until a follow-up visit.' : '.') + '</span>';
    }
    return h;
  }
  /** A short line under an inspection saying how it relates to the grade shown. */
  function inspNote(i, s) {
    var k = D.kind(s), b = k.length === 2 ? D.basis(s) : null;
    if (b && i.date === b.date && i.score === b.score) return '<span class="inote on">The ' + k[0] + '* comes from this visit</span>';
    if (/compliance/i.test(i.type)) return '<span class="inote">Doesn’t count toward the grade</span>';
    return '';
  }
  function bannerHTML(d) {
    var s = d.s, k = D.kind(s);
    if (k === 'X') return '<div class="banner" role="status">' + WARN + '<span>Ordered closed by the Health Department on ' + fmtDate(s.last) + '. No reopening is on record yet.</span></div>';
    if (k === 'R') return '<div class="banner" role="status">' + WARN + '<span>The Health Department closed this restaurant on ' + fmtDate(s.lclosed) + '. It was allowed to reopen on ' + fmtDate(s.gradeDate) + ' and has not been graded since.</span></div>';
    if (s.lclosed && s.lclosed >= yearAgo()) return '<div class="banner soft" role="status">' + WARN + '<span>The Health Department closed this restaurant on ' + fmtDate(s.lclosed) + '. It has since reopened.</span></div>';
    return '';
  }

  function mapsURL(s) {
    return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent([s.name, s.addr, s.boro, 'NY', s.zip].filter(Boolean).join(', '));
  }
  function barHTML(camis) {
    var on = isSaved(camis);
    return '<div class="bar"><button class="iconbtn" data-act="back" aria-label="Back">' + icon('<path d="M19 12H5.5M11 6l-6 6 6 6"/>') + '</button>' +
      '<button class="savebtn" data-act="save" aria-pressed="' + on + '">' + icon('<path d="M7 4h10v16l-5-3.6L7 20z"/>') + '<span>' + (on ? 'Saved' : 'Save') + '</span></button></div>';
  }
  function heroHTML(s) {
    return '<div class="hero">' + placard(s, true) + '<div><h2>' + esc(s.name) + '</h2>' +
      (s.aka ? '<p class="sub" style="margin-top:2px">Also known as ' + esc(s.aka) + '</p>' : '') +
      '<p class="sub">' + esc([s.addr, [s.boro, s.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')) + '</p>' +
      (s.cuisine || s.vegan ? '<p class="sub" style="margin-top:2px">' + esc([s.cuisine, s.vegan === 2 ? 'fully vegan' : s.vegan === 1 ? 'vegan options' : ''].filter(Boolean).join(', ')) + '</p>' : '') + '</div></div>';
  }

  function renderDetail() {
    var el = $('detail'), d = detail.data, base = D.get(detail.camis);
    var keep = el.scrollTop;
    if (!base) { el.innerHTML = barHTML(detail.camis) + stateHTML('Restaurant not found', 'This restaurant is no longer in the city records.', '', ''); return; }
    var h = barHTML(detail.camis) + heroHTML(d ? d.s : base);
    if (!d) {
      el.innerHTML = h + (detail.offline
        ? stateHTML('Inspections not on this phone yet', 'This restaurant was added after Syfer’s last full update. Connect to the internet and open it again.', 'Try again', 'retry-detail')
        : '<div class="sect"><div class="panel">' + skeleton(4) + '</div></div>');
      return;
    }
    var s = d.s;
    h += '<p class="gradeline">' + gradeLine(d) + '</p>' + bannerHTML(d);
    h += '<div class="actions"><a href="' + esc(mapsURL(s)) + '" target="_blank" rel="noopener">' + icon('<path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>') + 'Directions</a>' +
      (s.lat ? '<button data-act="show-on-map">' + icon(ICONS['map-pinned']) + 'Map</button>' : '') +
      (s.phone && s.phone.length === 10 ? '<a href="tel:+1' + s.phone + '">' + icon('<path d="M6.5 4h3l1.5 4-2 1.5a11 11 0 0 0 5.5 5.5l1.5-2 4 1.500v3a2 2 0 0 1-2 2A15.5 15.5 0 0 1 4.5 6a2 2 0 0 1 2-2z"/>') + 'Call</a>' : '') + '</div>';
    var f = d.focus;
    if (f) {
      h += '<section class="sect"><h3>Latest inspection</h3><div class="panel">' +
        '<div class="insp-head"><div class="insp-date">' + fmtDate(f.date) + '</div><div class="insp-type">' + esc(typeLabel(f.type)) + '</div>' + inspNote(f, s) + '</div>' +
        (f.score != null ? scoreHTML(f) : '<p class="plain" style="padding-top:8px">' + countsText(f).replace(/<\/?b>/g, '') + '. This kind of visit isn’t scored.</p>') +
        inspectionBody(f, true) + '</div></section>';
    }
    var rest = d.inspections.filter(function (i) { return i !== f; });
    if (rest.length) {
      h += '<section class="sect"><h3>Earlier inspections</h3><div class="panel">' + rest.map(function (i) {
        var res = (i.score != null ? i.score + (i.score === 1 ? ' pt' : ' pts') : '') + (i.grade ? gchip(i.grade, i.score) : '');
        return '<div class="hist"><button class="hist-head" data-act="toggle" aria-expanded="false">' +
          '<span><span class="hist-date">' + fmtDate(i.date) + '</span><br><span class="hist-sub">' + esc(typeLabel(i.type)) + '<br>' + countsText(i) + (inspNote(i, s) ? '<br>' + inspNote(i, s) : '') +
          (D.isClosure(i.action) ? ', <b>closed</b>' : '') + '</span></span>' +
          '<span class="hist-res">' + res + '</span>' + CHEV + '</button>' +
          '<div class="hist-body" hidden>' + inspectionBody(i, false) + '</div></div>';
      }).join('') + '</div></section>';
    }
    h += '<p class="foot">' + esc(footText(d)) + '</p>';
    el.innerHTML = h;
    el.scrollTop = keep;
  }

  function footText(d) {
    var fresh = d.source === 'live' ? 'checked with the city just now'
      : detail.waiting ? 'checking the city for anything newer…'
      : 'saved on this phone ' + fmtDate(new Date(d.at).toISOString()) + '; the city couldn’t be reached just now';
    return 'Source: NYC Department of Health and Mental Hygiene inspection results on NYC Open Data, ' + fresh + '. ' +
      'Headlines are Syfer’s plain-language summaries. Tap any violation for the city’s official wording.';
  }

  /** Show what's on the phone at once, then swap in the city's latest if it differs. */
  function loadDetail() {
    var token = ++detail.token, s = D.get(detail.camis);
    detail.data = null; detail.waiting = true; detail.offline = false;
    renderDetail();
    if (!s) return;
    var local = null, live = null, liveDone = false;
    function settle() {
      if (token !== detail.token) return;
      detail.waiting = !liveDone;
      var best = live && live.rows.length ? live : local && local.rows.length ? local : null;
      if (best) {
        var d = buildDetail(best.rows, s, best);
        if (detail.data && detail.data.stamp === d.stamp) {
          // Nothing new: leave the page alone (an open violation stays open) and just update the footnote.
          detail.data.source = d.source; detail.data.at = d.at;
          var foot = $('detail').querySelector('.foot');
          if (foot) foot.textContent = footText(detail.data);
          return;
        }
        detail.data = d;
      } else if (local && (liveDone || !s.last)) {   // never inspected: nothing to wait for
        // Nothing on the phone and nothing from the city.
        if (live || !s.last) detail.data = buildDetail([], s, { source: live ? 'live' : 'bundled', at: Date.now() });
        else detail.offline = true;
      } else return;
      renderDetail();
    }
    D.detail(detail.camis, function (res) { live = res; liveDone = true; settle(); }).then(function (res) { local = res; settle(); });
  }
  function openDetail(camis) {
    detail.camis = String(camis);
    var el = $('detail');
    el.hidden = false; el.scrollTop = 0;
    loadDetail();
    pushBack(closeDetail);
  }
  function closeDetail() {
    detail.token++;
    $('detail').hidden = true;
    $('detail').innerHTML = '';
    if (tab === 'saved') renderSaved();
  }

  // -------------------------------------------------------------------- map

  var map = null, meMarker = null, spots = [], mapBusy = false;
  var ms = { mode: 'free', heading: null, watchId: null, tracking: false, lastTurn: 0, transit: false, labels: false };
  var PIN_TEXT = { A: 'A', B: 'B', C: 'C', As: 'A*', Bs: 'B*', Cs: 'C*', X: '!', R: '!', P: '…', N: '?' };
  var spotAt = {}, pendingFocus = null, noteTimer = 0;
  var LINE_COLORS = ['match', ['get', 's'],
    ['A', 'C', 'E'], '#0039A6', ['B', 'D', 'F', 'M'], '#FF6319', 'G', '#6CBE45', ['J', 'Z'], '#996633', 'L', '#A7A9AC',
    ['N', 'Q', 'R', 'W'], '#FCCC0A', ['1', '2', '3'], '#EE352E', ['4', '5', '6', '5 Peak'], '#00933C', '7', '#B933AD', 'SIR', '#0F61A9', '#808183'];

  function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
  function isDark() { return cssVar('color-scheme') === 'dark'; }
  function mapNote(text, briefly) {
    clearTimeout(noteTimer);
    $('map-note').textContent = text; $('map-note').hidden = !text;
    if (text && briefly) noteTimer = setTimeout(function () { $('map-note').hidden = true; }, 2800);
  }

  /** One map point per building: the restaurants there, worst first. */
  function buildSpots() {
    var at = {}, feats = [];
    spots = [];
    // Either every restaurant, or only those matching what's set on the Search tab.
    var source = ms.filtered ? D.search(filterSpec()) : D.all();
    ms.shown = source.length;
    source.forEach(function (s) {
      if (!s.lat) return;
      var key = s.lat + ',' + s.lng, i = at[key];
      if (i == null) { i = at[key] = spots.length; spots.push([]); }
      spots[i].push(s);
    });
    spots.forEach(function (group, i) {
      var worst = group[0], sev = D.SEVERITY[D.kind(worst)];
      for (var j = 1; j < group.length; j++) { var v = D.SEVERITY[D.kind(group[j])]; if (v > sev) { sev = v; worst = group[j]; } }
      feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [worst.lng, worst.lat] },
        properties: { i: i, k: D.kind(worst), n: Math.min(group.length, 99), sev: sev } });
    });
    spotAt = at;
    return { type: 'FeatureCollection', features: feats };
  }

  /** Draw a pin (and its count badge) the first time the map asks for it. */
  function drawPin(id) {
    var m = /^pin-([A-Za-z]+)-(\d+)$/.exec(id);
    if (!m) return null;
    var k = m[1], n = +m[2], r = Math.min(window.devicePixelRatio || 1, 3), S = 46;
    var c = document.createElement('canvas'); c.width = c.height = S * r;
    var g = c.getContext('2d'); g.scale(r, r);
    var col = k[0] === 'A' ? cssVar('--a') : k[0] === 'B' ? cssVar('--b') : k[0] === 'C' ? cssVar('--c') : (k === 'X' || k === 'R') ? cssVar('--crit') : cssVar('--p');
    var solid = k !== 'P' && k !== 'N' && k !== 'R'; // every lettered pin is filled with its grade colour
    var w = 30, x = (S - w) / 2, y = x, rad = 8;
    g.shadowColor = 'rgba(0,0,0,0.35)'; g.shadowBlur = 3; g.shadowOffsetY = 1;
    g.beginPath(); g.roundRect(x, y, w, w, rad); g.fillStyle = solid ? col : cssVar('--card'); g.fill();
    g.shadowColor = 'transparent';
    g.lineWidth = k === 'R' ? 3.5 : 2; g.strokeStyle = col; g.beginPath(); g.roundRect(x + 1, y + 1, w - 2, w - 2, rad - 1); g.stroke();
    g.fillStyle = solid ? (isDark() ? '#10151B' : '#fff') : col;
    g.font = '800 ' + (PIN_TEXT[k].length > 1 ? 14 : 16) + 'px Bricolage, system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(PIN_TEXT[k], x + w / 2, y + w / 2 + 1);
    if (n > 1) {
      var label = n >= 99 ? '99+' : String(n), bw = Math.max(18, 8 + label.length * 6.5);
      g.beginPath(); g.roundRect(x + w + 7 - bw, y - 7, bw, 18, 9); g.fillStyle = cssVar('--ink'); g.fill();
      g.fillStyle = cssVar('--bg'); g.font = '700 11px system-ui, sans-serif';
      g.fillText(label, x + w + 7 - bw / 2, y + 2.5);
    }
    return { data: g.getImageData(0, 0, S * r, S * r), ratio: r };
  }

  function loadStyle() {
    // "bright" labels shops, landmarks and transit stops; the only dark style has none, so labels are added to it below.
    var name = isDark() ? 'dark' : 'bright', key = 'syfer.style.' + name;
    var ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, 6000);
    return fetch('https://tiles.openfreemap.org/styles/' + name, { signal: ctl.signal }).then(function (r) { return r.json(); }).then(function (style) {
      try { localStorage.setItem(key, JSON.stringify(style)); } catch (e) { /* too big to keep */ }
      return style;
    }).catch(function () {
      // Offline: reuse the last street style (tiles the phone has seen may still draw), or a plain backdrop.
      try { var kept = JSON.parse(localStorage.getItem(key) || 'null'); if (kept) return kept; } catch (e) { /* fall through */ }
      return { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': cssVar('--fill') } }], plain: true };
    }).finally(function () { clearTimeout(timer); });
  }

  /** Place names and building numbers, from the same OpenStreetMap data the streets come from. */
  function addBaseLabels(style, dark) {
    if (!style.glyphs || !style.sources || !style.sources.openmaptiles) return;
    var name = ['coalesce', ['get', 'name:latin'], ['get', 'name']];
    var paint = { 'text-color': cssVar('--muted'), 'text-halo-color': cssVar('--bg'), 'text-halo-width': 1.2 };
    if (dark) {
      map.addLayer({ id: 'syfer-places', type: 'symbol', source: 'openmaptiles', 'source-layer': 'poi', minzoom: 15.5,
        filter: ['<=', ['get', 'rank'], 12], layout: { 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': 11.5, 'text-max-width': 8, 'text-padding': 6 }, paint: paint });
      map.addLayer({ id: 'syfer-places-all', type: 'symbol', source: 'openmaptiles', 'source-layer': 'poi', minzoom: 17,
        filter: ['>', ['get', 'rank'], 12], layout: { 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-max-width': 8, 'text-padding': 6 }, paint: paint });
    }
    map.addLayer({ id: 'syfer-numbers', type: 'symbol', source: 'openmaptiles', 'source-layer': 'housenumber', minzoom: 17.5,
      layout: { 'text-field': ['get', 'housenumber'], 'text-font': ['Noto Sans Regular'], 'text-size': 10, 'text-padding': 4 }, paint: paint });
  }

  /** The stock styles draw buildings almost the same shade as the ground. Nudge them apart. */
  function liftBuildings(style, dark) {
    (style.layers || []).forEach(function (l) {
      if (l['source-layer'] !== 'building' || l.type !== 'fill' || !map.getLayer(l.id)) return;
      map.setPaintProperty(l.id, 'fill-color', dark ? '#252C36' : '#E2D6C6');
      map.setPaintProperty(l.id, 'fill-outline-color', dark ? '#3B4552' : '#C4B5A0');
      map.setPaintProperty(l.id, 'fill-opacity', 1);
    });
  }

  function addLayers(style) {
    ms.labels = !!style.glyphs;
    liftBuildings(style, isDark());
    addBaseLabels(style, isDark());
    map.addSource('rest', { type: 'geojson', data: buildSpots() });
    map.addLayer({ id: 'dots', type: 'circle', source: 'rest', maxzoom: 15.5,
      layout: { 'circle-sort-key': ['get', 'sev'] },
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 1.2, 13, 2.6, 15.5, 5.5],
        'circle-color': ['match', ['get', 'k'], ['A', 'As'], cssVar('--a'), ['B', 'Bs'], cssVar('--b'), ['C', 'Cs'], cssVar('--c'), ['X', 'R'], cssVar('--crit'), cssVar('--p')],
        'circle-stroke-color': cssVar('--card'), 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 12.5, 0, 15, 1]
      } });
    map.addLayer({ id: 'pins', type: 'symbol', source: 'rest', minzoom: 15.5,
      layout: { 'icon-image': ['concat', 'pin-', ['get', 'k'], '-', ['to-string', ['get', 'n']]], 'icon-allow-overlap': true,
        'icon-ignore-placement': true, 'symbol-sort-key': ['get', 'sev'] } });
    // A ring around whichever pin's card is open.
    map.addSource('picked', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    var ringSize = ['interpolate', ['linear'], ['zoom'], 11, 8, 15.5, 12, 15.6, 25];
    map.addLayer({ id: 'picked-glow', type: 'circle', source: 'picked',
      paint: { 'circle-radius': ringSize, 'circle-color': cssVar('--ink'), 'circle-opacity': 0.14, 'circle-stroke-color': cssVar('--surface'), 'circle-stroke-width': 7 } }, 'dots');
    map.addLayer({ id: 'picked-ring', type: 'circle', source: 'picked',
      paint: { 'circle-radius': ringSize, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': cssVar('--ink'), 'circle-stroke-width': 3.5 } });
    if (ms.transit) showTransit(true);
    if (pendingFocus) focusOnMap(pendingFocus);
  }

  var transitData = null;
  /** Subway lines and stations, drawn under the restaurant pins. */
  function showTransit(on) {
    ms.transit = on;
    try { localStorage.setItem('syfer.transit', on ? '1' : ''); } catch (e) { /* not kept */ }
    $('transit-btn').setAttribute('aria-pressed', String(on));
    if (!map || !map.getSource('rest')) return;
    if (!on) {
      ['transit-lines', 'transit-stops', 'transit-names'].forEach(function (id) { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none'); });
      return;
    }
    if (map.getLayer('transit-lines')) {
      ['transit-lines', 'transit-stops', 'transit-names'].forEach(function (id) { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible'); });
      return;
    }
    (transitData || (transitData = D.transit())).then(function (t) {
      if (map.getLayer('transit-lines')) return;
      map.addSource('subway', { type: 'geojson', data: { type: 'FeatureCollection', features: t.lines.map(function (l) {
        return { type: 'Feature', properties: { s: l[0] }, geometry: { type: 'LineString', coordinates: l[1] } };
      }) } });
      map.addSource('stations', { type: 'geojson', data: { type: 'FeatureCollection', features: t.stations.map(function (s) {
        return { type: 'Feature', properties: { n: s[0], r: s[1] }, geometry: { type: 'Point', coordinates: [s[3], s[2]] } };
      }) } });
      map.addLayer({ id: 'transit-lines', type: 'line', source: 'subway', layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': LINE_COLORS, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.5, 14, 3.5, 18, 7], 'line-opacity': 0.85 } }, 'dots');
      map.addLayer({ id: 'transit-stops', type: 'circle', source: 'stations', minzoom: 11.5,
        paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11.5, 2, 15, 5.5, 18, 8], 'circle-color': '#fff', 'circle-stroke-color': '#131820', 'circle-stroke-width': 2 } }, 'dots');
      if (ms.labels) {
        map.addLayer({ id: 'transit-names', type: 'symbol', source: 'stations', minzoom: 13.5,
          layout: { 'text-field': ['format', ['get', 'n'], {}, '\n', {}, ['get', 'r'], { 'font-scale': 0.9 }], 'text-font': ['Noto Sans Bold'],
            'text-size': 12, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-max-width': 9 },
          paint: { 'text-color': cssVar('--ink'), 'text-halo-color': cssVar('--surface'), 'text-halo-width': 1.6 } }, 'dots');
      }
      if (!ms.transit) showTransit(false);
    }).catch(function () { transitData = null; mapNote('Subway lines couldn’t be loaded.'); });
  }

  function showMap() {
    var gl = window.maplibregl;
    if (!gl) { mapNote('The map couldn’t load on this phone.'); return; }
    if (map) {
      setTimeout(function () { map.resize(); }, 0);
      if (ms.tracking) startTracking();
      if (ms.filtered) refreshPins(); // Search filters may have changed since the map was last shown
      return;
    }
    if (mapBusy) return;
    mapBusy = true;
    mapNote('Loading the map…');
    try { ms.transit = !!localStorage.getItem('syfer.transit'); } catch (e) { /* default off */ }
    $('transit-btn').setAttribute('aria-pressed', String(ms.transit));
    var fontReady = document.fonts && document.fonts.load ? document.fonts.load('800 16px Bricolage')['catch'](function () {}) : Promise.resolve();
    Promise.all([loadStyle(), fontReady]).then(function (r) {
      var style = r[0], plain = !!style.plain;
      delete style.plain;
      map = new gl.Map({ container: 'map', style: style, center: here.pos ? [here.pos.lng, here.pos.lat] : [-73.9866, 40.7306], zoom: 16,
        minZoom: 9.5, maxZoom: 19.5, maxBounds: [[-74.4, 40.38], [-73.55, 41.02]], attributionControl: false,
        pitchWithRotate: false, touchPitch: false, fadeDuration: 0 });
      if (!plain) map.addControl(new gl.AttributionControl({ compact: true }), 'bottom-right');
      map.on('styleimagemissing', function (e) {
        var pin = drawPin(e.id);
        if (pin && !map.hasImage(e.id)) map.addImage(e.id, pin.data, { pixelRatio: pin.ratio });
      });
      map.on('load', function () {
        // Start with the map credit folded to its (i) button; tapping it opens the full text.
        var credit = document.querySelector('.maplibregl-ctrl-attrib');
        if (credit) { credit.classList.remove('maplibregl-compact-show'); credit.removeAttribute('open'); }
        addLayers(style); mapNote(plain ? 'Street map needs a connection. Restaurants are still shown.' : '');
      });
      map.on('click', function (e) {
        var p = e.point, hits = map.getLayer('pins') ? map.queryRenderedFeatures([[p.x - 18, p.y - 18], [p.x + 18, p.y + 18]], { layers: ['pins', 'dots'] }) : [];
        if (!hits.length) return pickSpot(-1);
        var best = hits[0], bd = Infinity;
        hits.forEach(function (f) {
          var q = map.project(f.geometry.coordinates), d = Math.pow(q.x - p.x, 2) + Math.pow(q.y - p.y, 2) - f.properties.sev;
          if (d < bd) { bd = d; best = f; }
        });
        pickSpot(best.properties.i);
      });
      // Dragging or turning the map by hand hands control back to you.
      map.on('dragstart', function (e) { if (e.originalEvent && ms.mode !== 'free') setMode('free'); });
      map.on('rotatestart', function (e) { if (e.originalEvent && ms.mode === 'compass') setMode('follow'); });
      map.on('rotate', drawNeedle);
      mapBusy = false;
      if (ms.tracking) startTracking();
    })['catch'](function () { mapBusy = false; mapNote('The map couldn’t load on this phone.'); });
  }

  function refreshPins() {
    if (map && map.getSource('rest')) map.getSource('rest').setData(buildSpots());
    $('filter-btn').setAttribute('aria-pressed', String(!!ms.filtered));
  }
  function hasFilters() { return !!(filters.q.trim() || anyFilter()); }
  /** Show every restaurant, or only the ones matching the Search tab's filters. */
  function toggleMapFilter() {
    if (!ms.filtered && !hasFilters()) return mapNote('Set a filter or type a name on the Search tab first.', true);
    ms.filtered = !ms.filtered;
    pickSpot(-1);
    refreshPins();
    mapNote(ms.filtered ? 'Showing ' + plural(ms.shown, 'restaurant', 'restaurants') + ' that match your Search filters' : 'Showing all restaurants', true);
  }
  /** Jump the map to one restaurant and open its card. */
  function focusOnMap(s) {
    pendingFocus = s;
    if (!map || !map.getSource('rest')) return;
    pendingFocus = null;
    if (ms.filtered && D.search(filterSpec()).indexOf(s) < 0) { ms.filtered = false; refreshPins(); }
    if (ms.mode !== 'free') setMode('free');
    map.jumpTo({ center: [s.lng, s.lat], zoom: 17.5, bearing: 0 });
    var i = spotAt[s.lat + ',' + s.lng];
    if (i != null) pickSpot(i);
  }
  function showOnMap() {
    var s = D.get(detail.camis);
    if (!s || !s.lat) return;
    while (backStack.length) backStack.pop()();
    setTab('map');
    focusOnMap(s);
  }

  function pickSpot(i) {
    var card = $('map-card'), group = i >= 0 && spots[i];
    var picked = map && map.getSource('picked');
    if (picked) picked.setData({ type: 'FeatureCollection', features: group ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [group[0].lng, group[0].lat] } }] : [] });
    if (!group) { card.hidden = true; card.innerHTML = ''; return; }
    group = group.slice().sort(function (a, b) { return D.SEVERITY[D.kind(b)] - D.SEVERITY[D.kind(a)]; });
    card.innerHTML = '<div class="map-card-head"><span>' + (group.length === 1 ? '1 restaurant here' : group.length + (group.every(function (r) { return r.building === group[0].building && r.street === group[0].street; }) ? ' restaurants at this address' : ' restaurants at this spot')) + '</span>' +
      '<button class="iconbtn small" data-act="map-close" aria-label="Close">' + CLOSE + '</button></div>' +
      '<div class="map-card-list">' + group.map(function (s) { return rowHTML(s); }).join('') + '</div>';
    card.hidden = false;
  }

  // --- where you are and which way you're facing

  function drawNeedle() {
    var b = map ? map.getBearing() : 0;
    $('compass-needle').style.transform = 'rotate(' + (-b).toFixed(1) + 'deg)';
    $('compass-btn').hidden = Math.abs(b) < 0.5 && ms.mode !== 'compass';
  }
  function drawMe() {
    if (!map || !here.pos) return;
    if (!meMarker) {
      var el = document.createElement('div');
      el.className = 'me';
      el.innerHTML = '<i class="cone" hidden></i><b></b>';
      meMarker = new window.maplibregl.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([here.pos.lng, here.pos.lat]).addTo(map);
    } else meMarker.setLngLat([here.pos.lng, here.pos.lat]);
    meMarker.getElement().querySelector('.cone').hidden = ms.heading == null;
    if (ms.heading != null) meMarker.setRotation(ms.heading);
  }
  /** free: the map is yours. follow: it stays on you. compass: it also turns to face the way you face. */
  function setMode(mode) {
    ms.mode = mode;
    var btn = $('locate-btn');
    btn.setAttribute('aria-pressed', String(mode !== 'free'));
    btn.classList.toggle('compass', mode === 'compass');
    btn.setAttribute('aria-label', mode === 'free' ? 'Go to my location' : mode === 'follow' ? 'Turn the map to face the way I’m facing' : 'Stop turning the map');
    drawNeedle();
  }
  function onOrientation(e) {
    var h = null;
    if (typeof e.webkitCompassHeading === 'number') h = e.webkitCompassHeading;
    else if (e.absolute && e.alpha != null) h = 360 - e.alpha;
    if (h == null) return;
    h = (h + ((screen.orientation && screen.orientation.angle) || 0) + 360) % 360;
    var prev = ms.heading;
    // Ease toward the new reading the short way round, so it doesn't jitter.
    if (prev != null) { var d = ((h - prev + 540) % 360) - 180; h = (prev + d * 0.25 + 360) % 360; }
    ms.heading = h;
    var now = Date.now();
    if (now - ms.lastTurn < 50) return;
    ms.lastTurn = now;
    drawMe();
    if (ms.mode === 'compass' && map && here.pos) map.jumpTo({ bearing: h, center: [here.pos.lng, here.pos.lat] });
  }
  function startTracking() {
    ms.tracking = true;
    window.addEventListener('deviceorientationabsolute', onOrientation);
    window.addEventListener('deviceorientation', onOrientation);
    if (ms.watchId == null && navigator.geolocation) {
      ms.watchId = navigator.geolocation.watchPosition(function (p) {
        here.pos = { lat: p.coords.latitude, lng: p.coords.longitude }; here.at = Date.now();
        drawMe();
        if (ms.mode === 'follow' && map) map.easeTo({ center: [here.pos.lng, here.pos.lat], duration: 400 });
      }, function () { /* keep the last known spot */ }, { enableHighAccuracy: true, maximumAge: 5000 });
    }
  }
  /** Stop using the compass and GPS while another tab is showing. */
  function pauseMap() {
    window.removeEventListener('deviceorientationabsolute', onOrientation);
    window.removeEventListener('deviceorientation', onOrientation);
    if (ms.watchId != null && navigator.geolocation) { navigator.geolocation.clearWatch(ms.watchId); ms.watchId = null; }
  }
  /** The locate button steps through: find me -> face the way I'm facing -> back to north-up. */
  function mapLocate() {
    if (!map) return;
    if (ms.mode === 'follow') {
      setMode('compass');
      if (ms.heading != null) map.easeTo({ bearing: ms.heading, center: [here.pos.lng, here.pos.lat], duration: 300 });
      mapNote('Facing-up mode. Drag the map or tap again to stop.');
      setTimeout(function () { if (ms.mode === 'compass') mapNote(ms.heading == null ? 'This phone isn’t reporting a compass direction.' : ''); }, 3000);
      return;
    }
    if (ms.mode === 'compass') { setMode('follow'); map.easeTo({ bearing: 0, duration: 300 }); mapNote(''); return; }
    mapNote('Finding where you are…');
    getPosition(10000).then(function (pos) {
      mapNote('');
      startTracking(); drawMe(); setMode('follow');
      map.easeTo({ center: [pos.lng, pos.lat], zoom: Math.max(map.getZoom(), 16.5), duration: 500 });
    }, function (e) {
      mapNote(e && e.code === 1 ? 'Allow location for Syfer in your phone’s settings to use this.' : 'Your location isn’t available right now.');
    });
  }
  function mapNorth() {
    if (!map) return;
    if (ms.mode === 'compass') setMode('follow');
    map.easeTo({ bearing: 0, duration: 300 });
  }

  // ------------------------------------------ shared from Google Maps (or anywhere)

  var STOP = { THE: 1, AND: 1, OF: 1, NYC: 1, NY: 1, INC: 1, LLC: 1, CORP: 1, RESTAURANT: 1, NEW: 1, YORK: 1 };
  function nameTokens(s) {
    return D.norm(String(s || '').replace(/([A-Za-z])(\d)/g, '$1 $2')).split(' ').filter(function (t) { return t && !STOP[t]; });
  }
  /** 0..1: how much of the shorter name appears in the longer one. */
  function nameScore(a, b) {
    var A = nameTokens(a), B = nameTokens(b);
    if (!A.length || !B.length) return 0;
    var small = A.length <= B.length ? A : B, big = small === A ? B : A, hit = 0;
    small.forEach(function (t) { if (big.indexOf(t) >= 0) hit++; });
    return hit / small.length;
  }

  /** Pull what we can out of shared text: a name, phone, ZIP, street number, a Maps link. */
  function parseShare(payload) {
    var text = String((payload && payload.text) || ''), subject = String((payload && payload.subject) || '').trim();
    var urls = text.match(/https?:\/\/[^\s]+/g) || [];
    var body = text.replace(/https?:\/\/[^\s]+/g, ' ');
    var info = { name: '', phone: '', zip: '', building: '', street: '', lat: null, lng: null, link: '', atAddress: null };
    var ph = /(?:\+?1[\s.-]?)?\(?(\d{3})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})(?!\d)/.exec(body);
    if (ph) { info.phone = ph[1] + ph[2] + ph[3]; body = body.replace(ph[0], ' '); }
    var zip = /\bNY,?\s+(\d{5})\b/i.exec(body) || /\b(1[01]\d{3})\b(?!\s*(st|nd|rd|th|ave|street)\b)/i.exec(body);
    if (zip) info.zip = zip[1];
    var lines = body.split(/[\n\r]+/).map(function (l) { return l.trim(); }).filter(Boolean);
    lines.forEach(function (l) {
      var m = /^(\d+(?:-\d+)?)\s+[A-Za-z0-9]/.exec(l);
      if (m && /,|\b(st|street|ave|avenue|blvd|rd|road|pl|place|broadway|way|pkwy|dr)\b/i.test(l) && !info.building) info.building = m[1];
    });
    var nameLine = lines.filter(function (l) { return !/^\d+(?:-\d+)?\s+\S+.*(,|\bNY\b)/i.test(l); })[0] || '';
    lines.forEach(function (l) { var a = /^(\d+(?:-\d+)?[A-Za-z]?)\s+([^,]+)/.exec(l); if (a && info.building === a[1].replace(/[A-Za-z]$/, '') && !info.street) info.street = a[2]; });
    info.name = (subject || nameLine).replace(/^(check out|here'?s|look at)\s+/i, '').replace(/\s+on google maps$/i, '').trim();
    urls.forEach(function (u) {
      if (/google\.[a-z.]+\/maps|maps\.google\.|goo\.gl|g\.co\//i.test(u) && !info.link) info.link = u.replace(/[).,]+$/, '');
    });
    if (info.link) readMapsURL(info.link, info);
    return info;
  }
  /** A Google Maps place link names the place and usually its street address ("Name, 788 Nostrand Ave,
   *  Brooklyn, NY 11216"); some also carry exact coordinates. */
  function readMapsURL(u, info) {
    var m = /\/maps\/place\/([^/@?]+)/.exec(u);
    if (m) {
      var parts = [];
      try { parts = decodeURIComponent(m[1].replace(/\+/g, ' ')).split(',').map(function (p) { return p.trim(); }); } catch (e) { /* odd encoding */ }
      if (parts.length && !info.name && !/^\d/.test(parts[0])) info.name = parts[0];
      parts.forEach(function (p) {
        var a = /^(\d+(?:-\d+)?[A-Za-z]?)\s+(\S.*)$/.exec(p);
        if (a && !info.street) { info.building = a[1]; info.street = a[2]; }
        var z = /\bNY\s+(\d{5})\b/i.exec(p);
        if (z) info.zip = z[1];
      });
    }
    var c = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(u) || /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(u) || /[?&](?:q|query|ll|destination)=(-?\d+\.\d+)(?:,|%2C)(-?\d+\.\d+)/.exec(u);
    if (c) { info.lat = +c[1]; info.lng = +c[2]; }
  }
  /** "E 9th St", "EAST 9 STREET" and "East Ninth Street" all become "EAST 9 STREET". */
  var STREET_WORDS = { E: 'EAST', W: 'WEST', N: 'NORTH', S: 'SOUTH', ST: 'STREET', AVE: 'AVENUE', AV: 'AVENUE', BLVD: 'BOULEVARD', PL: 'PLACE', RD: 'ROAD', DR: 'DRIVE',
    PKWY: 'PARKWAY', HWY: 'HIGHWAY', TPKE: 'TURNPIKE', EXPY: 'EXPRESSWAY', LN: 'LANE', CT: 'COURT', TER: 'TERRACE', SQ: 'SQUARE', FT: 'FORT', MT: 'MOUNT',
    FIRST: '1', SECOND: '2', THIRD: '3', FOURTH: '4', FIFTH: '5', SIXTH: '6', SEVENTH: '7', EIGHTH: '8', NINTH: '9', TENTH: '10', ELEVENTH: '11', TWELFTH: '12' };
  function streetKey(street) {
    var w = D.norm(street).split(' ');
    return w.map(function (t, i) {
      if (t === 'ST' && i < w.length - 1) return 'SAINT';            // "St Johns Pl": a leading St is Saint
      return STREET_WORDS[t] || t.replace(/^(\d+)(ST|ND|RD|TH)$/, '$1');
    }).join(' ').replace(/^AVENUE OF THE AMERICAS$/, '6 AVENUE');
  }
  /** Every restaurant the city lists at the shared street address. */
  function atAddress(info) {
    if (!info.building || !info.street) return [];
    var house = info.building.replace(/-/g, '').toUpperCase(), key = streetKey(info.street);
    return D.all().filter(function (r) {
      return r.building.replace(/-/g, '').toUpperCase() === house && (!info.zip || !r.zip || r.zip === info.zip) && streetKey(r.street) === key;
    });
  }

  var resolving = {};
  window.__syferResolved = function (id, url, problem) { var fn = resolving[id]; delete resolving[id]; if (fn) fn(url || '', problem || ''); };
  /** Short maps.app.goo.gl links hide the place; the Android shell follows them for us. */
  function expandLink(info) {
    return new Promise(function (done) {
      if (info.lat != null || !info.link || !(NATIVE && NATIVE.resolveLink) || /\/maps\/place\//.test(info.link)) return done();
      var id = 'r' + Date.now();
      var timer = setTimeout(function () { delete resolving[id]; info.linkProblem = 'timeout'; done(); }, 15000);
      resolving[id] = function (url, problem) {
        clearTimeout(timer);
        if (url) readMapsURL(url, info);
        // Only a problem if the link gave us nothing to go on.
        if (!info.street && info.lat == null) info.linkProblem = problem || 'page', info.linkWas = url;
        done();
      };
      try { NATIVE.resolveLink(info.link, id); } catch (e) { clearTimeout(timer); delete resolving[id]; done(); }
    });
  }
  function rankMatches(list, info) {
    return list.map(function (s) {
      var sc = info.name ? nameScore(info.name, s.dba) : 0.5;
      if (info.building && s.building === info.building) sc += 0.5;
      if (info.zip && s.zip === info.zip) sc += 0.25;
      return { s: s, sc: sc };
    }).sort(function (a, b) { return b.sc - a.sc; });
  }
  function clearWinner(ranked, floor) {
    if (!ranked.length || ranked[0].sc < floor) return null;
    if (ranked.length > 1 && ranked[1].sc >= ranked[0].sc) return null;
    return ranked[0].s;
  }
  /** Find the shared restaurant: phone number first, then location, then name. */
  function findShared(info) {
    if (info.phone) {
      var byPhone = D.search({ phone: info.phone });
      var hit = byPhone.length === 1 ? byPhone[0] : clearWinner(rankMatches(byPhone, info), 0.5);
      if (hit) return Promise.resolve(hit);
    }
    return expandLink(info).then(function () {
      if (info.lat != null) {
        var near = clearWinner(rankMatches(D.search({ near: { lat: info.lat, lng: info.lng, r: 400 } }), info), 0.6);
        if (near) return near;
      }
      // The street address in the link is the most dependable clue: names often differ from the city's.
      var here = atAddress(info);
      if (here.length === 1) return here[0];
      if (here.length > 1) {
        var pick = info.name ? clearWinner(rankMatches(here, { name: info.name }), 0.3) : null;
        if (pick) return pick;
        info.atAddress = here;
        return null;
      }
      if (!info.name) return null;
      var byName = D.search({ q: info.zip ? info.name : info.name }).filter(function (s) { return !info.zip || s.zip === info.zip; });
      if (byName.length === 1) return byName[0];
      return clearWinner(rankMatches(byName.slice(0, 200), info), info.building || info.zip ? 1.2 : 2);
    });
  }

  /** Why the Google Maps link couldn't be read, in a sentence. */
  function linkProblemText(info) {
    var p = info.linkProblem || '', sorry = /\/sorry\//.test(info.linkWas || '');
    if (p === 'timeout') return 'Google took too long to answer.';
    if (p === 'network') return 'The connection to Google failed.';
    if (sorry || p === 'status 429') return 'Google asked for a robot check, which Syfer can’t pass.';
    if (/^status /.test(p)) return 'Google refused the request (error ' + p.slice(7) + ').';
    var host = '';
    try { host = new URL(info.linkWas).hostname; } catch (e) { /* none */ }
    return 'Google sent a page instead of the place' + (host ? ' (' + host + ')' : '') + '.';
  }
  function shareBar(info) {
    var bar = $('share-bar');
    bar.hidden = !info;
    if (info) bar.innerHTML = '<span>Couldn’t read the Google Maps link, so this is a search by name only. ' + esc(linkProblemText(info)) + '</span><button class="textbtn" data-act="share-retry">Try again</button>';
  }

  var share = { token: 0, last: null };
  function handleShare(payload) {
    var info = parseShare(payload);
    if (!info.name && !info.phone && !info.link) return;
    share.last = payload; shareBar(null);
    while (backStack.length) backStack.pop()();
    setTab('explore');
    var token = ++share.token;
    explore.token++; explore.busy = false; explore.all = [];
    $('explore-head').textContent = 'Shared with Syfer'; $('explore-refresh').hidden = true;
    $('explore-list').innerHTML = '';
    $('explore-more').innerHTML = '<div class="state"><div class="spinner" style="margin:0 auto 16px"></div><p>Looking up ' + (info.name ? '“' + esc(info.name) + '”' : 'that place') + ' in the city’s inspection records…</p></div>';
    D.ready.then(function () { return findShared(info); }).then(function (hit) {
      if (token !== share.token) return;
      // Leave the search screen showing the name, so Back lands somewhere useful.
      // Several restaurants at that address and no clear match: list them all.
      var name = !hit && info.atAddress ? info.atAddress[0].addr : info.name || (hit ? hit.name : '');
      explore.pinned = !hit && info.atAddress ? info.atAddress : null;
      $('q').value = name; $('q-clear').hidden = !name;
      filters.q = name; filters.sort = 'near'; filters.sortChosen = false;
      filters.grade = filters.boro = filters.cuisine = filters.closure = filters.vegan = '';
      renderChips();
      runExplore();
      if (hit) openDetail(hit.camis);
      else if (info.linkProblem && !info.atAddress) shareBar(info);
    });
  }
  window.__syferShare = function () {
    if (!(NATIVE && NATIVE.takeShare)) return;
    var raw = '';
    try { raw = NATIVE.takeShare(); } catch (e) { return; }
    if (!raw) return;
    try { handleShare(JSON.parse(raw)); } catch (e) { /* not something we can read */ }
  };

  // ----------------------------------------------------------------- sheets

  function openSheet(title, bodyHTML) {
    $('sheet').innerHTML = '<div class="sheet-head"><h3>' + esc(title) + '</h3><button class="iconbtn" data-act="close-sheet" aria-label="Close">' + CLOSE + '</button></div>' +
      '<div class="sheet-body">' + bodyHTML + '</div>';
    $('sheet').hidden = false; $('scrim').hidden = false;
    pushBack(hideSheet);
  }
  function hideSheet() { $('sheet').hidden = true; $('scrim').hidden = true; $('sheet').innerHTML = ''; }

  function optionSheet(title, key, anyLabel, options) {
    var cur = filters[key];
    var h = '<div role="radiogroup" aria-label="' + esc(title) + '">' + (anyLabel ? [['', anyLabel]] : []).concat(options).map(function (o) {
      var val = o[0], on = key === 'sort' ? explore.order === val : cur === val;
      var lead = key !== 'grade' || !val ? '' : val === 'perfect' ? gchip('A', null) : val === 'none' ? '<span style="visibility:hidden">' + gchip('A', null) + '</span>' : gchip(val === 'pending' ? 'Z' : val, val === 'pending' ? 20 : null);
      return '<button class="opt" role="radio" aria-checked="' + on + '" data-act="pick" data-key="' + key + '" data-val="' + esc(val) + '">' +
        lead + '<span class="lab">' + esc(o[1]) + '</span>' + CHECK + '</button>';
    }).join('') + '</div>';
    openSheet(title, h);
  }

  function dataStatus() {
    var i = D.info();
    var checked = i.checkedAt ? 'Last checked ' + new Date(i.checkedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + '.' : 'Not checked for updates yet.';
    return plural(i.count, 'restaurant', 'restaurants') + ' on this phone, from city records published ' + fmtDate(i.recordDate) + '. ' + checked;
  }
  // ------------------------------------------------------------ app updates
  // New versions come from the project's GitHub releases. Android checks that an update is
  // signed with the same key as this copy before it will install it.

  var APP_VERSION = '';
  try { APP_VERSION = NATIVE && NATIVE.version ? NATIVE.version() : ''; } catch (e) { /* older shell */ }
  var LATEST = 'https://api.github.com/repos/EvanBoyar/syfer/releases/latest';
  var update = { state: 'idle', version: '', url: '', detail: '' };
  function isNewer(a, b) {
    var x = String(a).split('.'), y = String(b).split('.');
    for (var i = 0; i < Math.max(x.length, y.length); i++) {
      var d = (parseInt(x[i], 10) || 0) - (parseInt(y[i], 10) || 0);
      if (d) return d > 0;
    }
    return false;
  }
  function setUpdate(state, detail) {
    update.state = state; update.detail = detail || '';
    var box = $('app-update'); if (box) box.innerHTML = updateHTML();
    var bar = $('update-bar'), show = /available|progress|confirm/.test(state) || (state === 'error' && update.version);
    bar.hidden = !show;
    if (show) bar.innerHTML = '<span>' + esc(updateText()) + '</span>' + (state === 'available' || state === 'error' ? '<button class="textbtn" data-act="app-install">Update</button>' : '');
  }
  function updateText() {
    return { idle: '', checking: 'Checking…', current: 'You have the latest version.', available: 'Version ' + update.version + ' is available.',
      progress: 'Downloading version ' + update.version + '… ' + (update.detail || 0) + '%', confirm: 'Android is installing it and may ask you to confirm.',
      error: update.detail }[update.state];
  }
  function updateHTML() {
    var st = update.state, can = !!(NATIVE && NATIVE.installUpdate), text = updateText();
    return '<p>Version ' + esc(APP_VERSION || 'unknown') + (text ? '. ' + esc(text) : '') + '</p>' +
      (!can ? '' : st === 'available' || (st === 'error' && update.version)
        ? '<button class="btn" data-act="app-install" style="margin-top:12px">Install version ' + esc(update.version) + '</button>'
        : st === 'idle' || st === 'current' || st === 'error'
          ? '<button class="btn quiet" data-act="app-check" style="margin-top:12px">Check for a new version</button>' : '');
  }
  function checkUpdate() {
    if (update.state === 'checking' || update.state === 'progress' || update.state === 'confirm') return;
    setUpdate('checking');
    fetch(LATEST, { headers: { Accept: 'application/vnd.github+json' } }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (rel) {
      try { localStorage.setItem('syfer.upcheck', String(Date.now())); } catch (e) { /* not kept */ }
      var v = String(rel.tag_name || '').replace(/^v/, '');
      var apk = (rel.assets || []).filter(function (a) { return /\.apk$/.test(a.name); })[0];
      if (v && apk && isNewer(v, APP_VERSION)) { update.version = v; update.url = apk.browser_download_url; setUpdate('available'); }
      else { update.version = ''; setUpdate('current'); }
    }, function () { update.version = ''; setUpdate('error', 'Couldn’t reach GitHub. Check your connection and try again.'); });
  }
  function installUpdate() {
    if (!update.url || !(NATIVE && NATIVE.installUpdate)) return;
    setUpdate('progress', '0');
    try { NATIVE.installUpdate(update.url); } catch (e) { setUpdate('error', 'This copy of Syfer can’t install updates.'); }
  }
  window.__syferUpdate = function (state, detail) { setUpdate(state, detail); };
  /** Once a week, when the app is opened, look for a new version without being asked. */
  function weeklyUpdateCheck() {
    if (!(NATIVE && NATIVE.installUpdate) || !APP_VERSION) return;
    var last = 0;
    try { last = +localStorage.getItem('syfer.upcheck') || 0; } catch (e) { /* off */ }
    if (Date.now() - last > 7 * 864e5) checkUpdate();
  }

  function infoSheet() {
    openSheet('How grades work',
      '<div class="info">' +
      '<p>City inspectors visit every restaurant without warning about once a year, and sooner after a poor result. Each violation they find adds points, and the total decides the grade. Fewer points is better.</p>' +
      '<div class="gkey">' + gchip('A') + '<span>0 to 13 points</span>' + gchip('B') + '<span>14 to 27 points</span>' + gchip('C') + '<span>28 points or more</span>' +
      gchip('Z', 20) + '<span>Scored in B range, no posted grade</span>' + gchip('Z', 30) + '<span>Scored in C range, no posted grade</span></div>' +
      '<h4>What the asterisk means</h4>' +
      '<p>An asterisk means the letter is not the card in the window: Syfer is showing what the latest inspection score would earn. That happens three ways. The restaurant earned a B or C and is contesting it, so it may post “Grade Pending” until its hearing. Or it was inspected and scored but has no grade yet, because the city only grades at a follow-up visit. Or it has a posted grade, but a newer inspection scored worse and the follow-up hasn’t happened. Either way a poor inspection isn’t hidden.</p>' +
      '<h4>Closed, and “Was closed”</h4>' +
      '<p>Inspectors can order a restaurant closed on the spot when a hazard can’t be fixed during the visit. “Closed” means that order is still in force. “Was closed” means it was allowed to reopen and its grade is pending because it hasn’t had a graded inspection since. Any restaurant closed in the past 12 months carries a note, whatever its grade now.</p>' +
      '<h4>Critical and general violations</h4>' +
      '<p>Critical violations are the ones most likely to make someone sick: food kept at unsafe temperatures, pests, bare hands on ready-to-eat food. General violations cover upkeep and cleanliness, like worn equipment or plumbing.</p>' +
      '<h4>A first visit is not always graded</h4>' +
      '<p>If a routine inspection scores 14 points or more, the city comes back for a follow-up visit, and that visit sets the grade. Until then the previous grade stays posted.</p>' +
      '<h4>The Vegan filter</h4>' +
      '<p>The city records one cuisine per restaurant, so it can’t say that a Caribbean place is also vegan. The Vegan filter adds tags written by OpenStreetMap volunteers, and lets you choose between fully vegan places and any place with vegan options. They cover a few hundred restaurants, not all of them, so treat the results as a starting list. Syfer re-reads the tags every two weeks.</p>' +
      '<h4>Where this comes from, and how fresh it is</h4>' +
      '<p>Inspection records are from the NYC Department of Health and Mental Hygiene on NYC Open Data. Syfer keeps the whole list on your phone so it works without a connection, and picks up each day’s changes when it’s online. Syfer is independent and not affiliated with the city.</p>' +
      '<p id="data-status">' + esc(dataStatus()) + '</p>' +
      '<button class="btn quiet" data-act="sync" style="margin-top:12px">Refresh the data now</button>' +
      '<p style="margin-top:14px">Map: © OpenStreetMap contributors, OpenFreeMap. Subway lines and stations: MTA open data, refreshed monthly.</p>' +
      '<h4>This app</h4><div id="app-update">' + updateHTML() + '</div>' +
      '</div>');
  }

  // ---------------------------------------------------------- dining alerts

  // A notification if you've been sitting at a poorly graded restaurant for a while.
  // The checking happens in the Android shell (a low-power location check about every
  // 15 minutes, only while this is switched on); this side keeps the settings, the list
  // of restaurants worth a warning, and the places you've said to ignore.
  var alerts = loadAlerts();
  function loadAlerts() {
    try {
      var a = JSON.parse(localStorage.getItem('syfer.alerts') || 'null');
      if (a && Array.isArray(a.zones)) return a;
    } catch (e) { /* start fresh */ }
    return { on: false, includeB: false, zones: [] };
  }
  function alertStatus() {
    if (!(NATIVE && NATIVE.alertStatus)) return null;
    try { return JSON.parse(NATIVE.alertStatus()); } catch (e) { return null; }
  }
  function storeAlerts() {
    try { localStorage.setItem('syfer.alerts', JSON.stringify(alerts)); } catch (e) { /* not kept */ }
    drawBell();
    if (NATIVE && NATIVE.setAlertConfig) { try { NATIVE.setAlertConfig(JSON.stringify({ on: alerts.on, zones: alerts.zones })); } catch (e) { /* older shell */ } }
    pushAlertData();
  }
  /** The bell in the Search header is filled in while either notification is on. */
  function drawBell() {
    var on = !!alerts.on || watchSaved;
    $('alerts-btn').classList.toggle('on', on);
    $('alerts-btn').setAttribute('aria-label', on ? 'Notifications, on' : 'Notifications, off');
  }
  /** Hand the shell the current list of restaurants to warn about. */
  function pushAlertData() {
    if (!alerts.on || !(NATIVE && NATIVE.setAlertData)) return;
    try { NATIVE.setAlertData(JSON.stringify(D.flagged(alerts.includeB))); } catch (e) { /* older shell */ }
  }
  var ZONE_SIZES = [[300, '300 ft'], [600, '600 ft'], [1320, '¼ mile']];
  var zoneForm = false;
  function switchRow(act, on, label, sub, cls) {
    return '<button class="opt nrow' + (cls ? ' ' + cls : '') + '" role="switch" aria-checked="' + !!on + '" data-act="' + act + '"><span class="lab">' + label +
      (sub ? '<span class="zsub">' + sub + '</span>' : '') + '</span><span class="switch"></span></button>';
  }
  /** The one permission still missing, if any: [what to ask for, button label]. */
  function alertNeed() {
    var st = alertStatus();
    if (!st) return null;
    if (alerts.on && !st.location) return ['location', 'Allow location'];
    if (alerts.on && !st.background) return ['background', 'Allow location all the time'];
    if ((alerts.on || watchSaved) && !st.notifications) return ['notify', 'Allow notifications'];
    return null;
  }
  function alertsBody() {
    var need = alertNeed(), h = '<div class="notif">';
    if (!NATIVE || !NATIVE.setAlertConfig) h += '<p class="zsub">Notifications only work in the Android app.</p>';
    if (need) h += '<button class="btn" data-act="alerts-perm" data-perm="' + need[0] + '">' + need[1] + '</button>';
    h += switchRow('alerts-toggle', alerts.on, 'I’ve spent 20 minutes at a C or worse');
    if (alerts.on) {
      h += '<div class="nsub">' + switchRow('alerts-b', alerts.includeB, 'B grades too') +
        '<div class="zchips"><span class="zsub">Except near</span>' + alerts.zones.map(function (z) {
          return '<button class="zchip" data-act="zone-del" data-id="' + esc(z.id) + '" aria-label="Remove ' + esc(z.name) + '">' + esc(z.name) + CLOSE + '</button>';
        }).join('') + (zoneForm ? '' : '<button class="zchip add" data-act="zone-form">' + icon(ICONS.plus || '<path d="M5 12h14"/><path d="M12 5v14"/>') + 'Add a place</button>') + '</div>';
      if (zoneForm) {
        h += '<div class="zform"><input id="zone-name" type="text" maxlength="30" placeholder="Name, like Home" aria-label="Name" autocomplete="off">' +
          '<div class="segment" id="zone-size" role="group" aria-label="Size">' + ZONE_SIZES.map(function (z, i) {
            return '<button data-act="zone-size" data-r="' + z[0] + '" aria-pressed="' + (i === 1) + '">' + z[1] + '</button>';
          }).join('') + '</div><div class="zgo"><button class="btn quiet" data-act="zone-here">Use where I am</button>' +
          '<button class="btn quiet" data-act="zone-map">Choose on map</button></div>' +
          '<p id="zone-msg" class="zsub"></p></div>';
      }
      h += '</div>';
    }
    h += switchRow('watch-saved', watchSaved, 'A saved restaurant gets a new grade');
    if (alerts.on) h += '<p class="zsub foot">Location is checked every 15 minutes without GPS, so it barely touches the battery.</p>';
    return h + '</div>';
  }
  function alertsSheet() { zoneForm = false; openSheet('Notify me when', alertsBody()); }
  function redrawAlerts() {
    var body = document.querySelector('#sheet .sheet-body');
    if (body && body.querySelector('.notif')) { var keep = body.scrollTop; body.innerHTML = alertsBody(); body.scrollTop = keep; }
    drawBell();
  }
  window.__syferPerm = function () { redrawAlerts(); if (tab === 'saved') renderSaved(); };
  function zoneDraft() {
    var pressed = document.querySelector('#zone-size [aria-pressed="true"]');
    return { name: ($('zone-name').value || '').trim(), r: pressed ? +pressed.dataset.r : 600 };
  }
  function addZone(pos, draft) {
    alerts.zones.push({ id: 'z' + Date.now(), name: draft.name || 'Place ' + (alerts.zones.length + 1), lat: +pos.lat.toFixed(5), lng: +pos.lng.toFixed(5), r: draft.r });
    zoneForm = false;
    storeAlerts(); redrawAlerts();
  }

  // Choosing a place on the map: the pin stays in the middle and you move the map under it.
  // The ring around the pin is the true size of the area that will be ignored.
  var zonePick = null, zoneRingBound = false;
  function drawZoneRing() {
    if (!zonePick || !map) return;
    var metersPerPx = 78271.517 * Math.cos(map.getCenter().lat * Math.PI / 180) / Math.pow(2, map.getZoom());
    var d = 2 * zonePick.r * 0.3048 / metersPerPx;
    $('zone-ring').style.width = $('zone-ring').style.height = d.toFixed(1) + 'px';
  }
  function drawZonePick() {
    $('zone-pick-size').innerHTML = ZONE_SIZES.map(function (z) {
      return '<button data-act="zone-pick-size" data-r="' + z[0] + '" aria-pressed="' + (zonePick.r === z[0]) + '">' + z[1] + '</button>';
    }).join('');
    fitZoneRing();
  }
  /** Zoom so the whole ring is on screen, at about two thirds of the map's width. */
  function fitZoneRing() {
    if (!zonePick || !map) return;
    var box = $('map').getBoundingClientRect(), want = 0.62 * Math.min(box.width, box.height);
    var zoom = Math.log(78271.517 * Math.cos(map.getCenter().lat * Math.PI / 180) * want / (2 * zonePick.r * 0.3048)) / Math.LN2;
    map.easeTo({ zoom: Math.max(12, Math.min(18, zoom)), duration: 250 });
    drawZoneRing();
  }
  function startZonePick() {
    zonePick = zoneDraft();
    goBack();                       // close the sheet
    setTab('map');
    pickSpot(-1);
    $('zone-pick').hidden = false;
    $('view-map').classList.add('picking');
    pushBack(function () { endZonePick(false); });
    drawZonePick();
    (function wait() {
      if (!zonePick) return;
      if (!map) return void setTimeout(wait, 200);
      if (!zoneRingBound) { zoneRingBound = true; map.on('move', drawZoneRing); }
      map.resize();
      fitZoneRing();
    })();
  }
  /** Leave the picker; with save, add the place under the pin. Either way, back to the notifications sheet. */
  function endZonePick(save) {
    var draft = zonePick;
    if (!draft) return;
    zonePick = null;
    $('zone-pick').hidden = true;
    $('view-map').classList.remove('picking');
    if (save && map) { var c = map.getCenter(); addZone({ lat: c.lat, lng: c.lng }, draft); }
    setTab('explore');
    alertsSheet();
  }
  /** Opened from an alert notification. */
  window.__syferOpen = function () {
    if (!(NATIVE && NATIVE.takeOpen)) return;
    var camis = '';
    try { camis = NATIVE.takeOpen(); } catch (e) { return; }
    if (!camis || !D.get(camis)) return;
    while (backStack.length) backStack.pop()();
    setTab('explore');
    openDetail(camis);
  };

  // ------------------------------------------------------------- navigation

  var tab = 'explore';
  var backStack = [];
  function syncBack() {
    if (NATIVE && NATIVE.setBackEnabled) { try { NATIVE.setBackEnabled(backStack.length > 0 || tab !== 'explore'); } catch (e) { /* older shell */ } }
  }
  function pushBack(fn) { backStack.push(fn); syncBack(); }
  function goBack() {
    var fn = backStack.pop();
    if (fn) fn(); else if (tab !== 'explore') setTab('explore');
    syncBack();
    return true;
  }
  window.__syferBack = goBack;

  function setTab(name) {
    tab = name;
    ['explore', 'map', 'saved'].forEach(function (t) { $('view-' + t).hidden = t !== name; });
    Array.prototype.forEach.call($('nav').children, function (b) {
      if (b.dataset.tab === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    if (name === 'map') showMap(); else pauseMap();
    if (name === 'saved') renderSaved();
    syncBack();
  }

  function toggle(btn, force) {
    var open = force != null ? force : btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', String(open));
    btn.nextElementSibling.hidden = !open;
  }

  var ACTIONS = {
    'info': infoSheet,
    'clear-q': function () { explore.pinned = null; shareBar(null); $('q').value = ''; onQuery(true); $('q').focus(); },
    'f-sort': function () { optionSheet('Sort', 'sort', '', SORTS); },
    'use-location': useLocation,
    'show-on-map': showOnMap,
    'map-filter': toggleMapFilter,
    'alerts': function () { alertsSheet(); },
    'f-grade': function () { optionSheet('Grade', 'grade', 'Any grade', GRADES); },
    'f-boro': function () { optionSheet('Borough', 'boro', 'All five boroughs', BOROS.map(function (b) { return [b, b]; })); },
    'f-cuisine': function () { optionSheet('Cuisine', 'cuisine', 'Any cuisine', D.cuisines().map(function (c) { return [c, c]; })); },
    'f-closure': function () { optionSheet('Closed by the Health Department', 'closure', 'Don’t filter', CLOSURES); },
    'f-vegan': function () { optionSheet('Vegan', 'vegan', 'Don’t filter', VEGAN); },
    'pick': function (el) {
      filters[el.dataset.key] = el.dataset.val;
      explore.pinned = null;
      if (el.dataset.key === 'sort') filters.sortChosen = true;
      keepFilters();
      goBack(); renderChips();
      if (el.dataset.key === 'sort' && el.dataset.val === 'near' && !here.pos) useLocation(); else runExplore();
    },
    'close-sheet': function () { goBack(); },
    'clear-filters': function () { filters.grade = filters.boro = filters.cuisine = filters.closure = filters.vegan = ''; keepFilters(); renderChips(); runExplore(); },
    'retry-explore': function () { runExplore(); },
    'share-retry': function () { if (share.last) handleShare(share.last); },
    'chips-more': function () { var el = $('chips'); el.scrollBy({ left: el.clientWidth * 0.7, behavior: 'smooth' }); },
    'refresh-near': refreshNear,
    'more-explore': moreExplore,
    'go-explore': function () { setTab('explore'); },
    'back': function () { goBack(); },
    'retry-detail': loadDetail,
    'toggle': function (el) { toggle(el); },
    'toggle-all': function (el) {
      var open = el.getAttribute('aria-pressed') !== 'true';
      el.setAttribute('aria-pressed', String(open));
      el.textContent = open ? 'Hide official wording' : 'Show all official wording';
      Array.prototype.forEach.call(el.closest('.panel').querySelectorAll('.viol-head'), function (b) { toggle(b, open); });
    },
    'map-locate': mapLocate,
    'map-north': mapNorth,
    'map-transit': function () { showTransit(!ms.transit); },
    'map-close': function () { pickSpot(-1); },
    'watch-saved': toggleWatch,
    'alerts-toggle': function () {
      alerts.on = !alerts.on; storeAlerts(); redrawAlerts();
      // Turning on: walk through the permissions it needs, one prompt at a time.
      var st = alerts.on && alertStatus();
      if (st && NATIVE.requestAlertPermission) { try { NATIVE.requestAlertPermission(!st.location ? 'location' : !st.background ? 'background' : !st.notifications ? 'notify' : ''); } catch (e) { /* older shell */ } }
    },
    'alerts-perm': function (el) { if (NATIVE && NATIVE.requestAlertPermission) { try { NATIVE.requestAlertPermission(el.dataset.perm); } catch (e) { /* older shell */ } } },
    'zone-form': function () { zoneForm = true; redrawAlerts(); var n = $('zone-name'); if (n) n.focus(); },
    'alerts-b': function () { alerts.includeB = !alerts.includeB; storeAlerts(); redrawAlerts(); },
    'zone-size': function (el) { Array.prototype.forEach.call(el.parentNode.children, function (b) { b.setAttribute('aria-pressed', String(b === el)); }); },
    'zone-del': function (el) { alerts.zones = alerts.zones.filter(function (z) { return z.id !== el.dataset.id; }); storeAlerts(); redrawAlerts(); },
    'zone-here': function () {
      var draft = zoneDraft();
      $('zone-msg').textContent = 'Finding where you are…';
      getPosition(60000).then(function (pos) { addZone(pos, draft); }, function (e) { if ($('zone-msg')) $('zone-msg').textContent = geoErrorText(e); });
    },
    'zone-map': startZonePick,
    'zone-pick-size': function (el) { zonePick.r = +el.dataset.r; drawZonePick(); },
    'zone-pick-ok': function () { backStack.pop(); endZonePick(true); syncBack(); },
    'zone-pick-cancel': function () { goBack(); },
    'app-check': checkUpdate,
    'app-install': installUpdate,
    'sync': function (el) {
      el.disabled = true; el.textContent = 'Checking…';
      D.sync(true).then(function (did) {
        el.disabled = false; el.textContent = did ? 'Updated' : 'Already up to date';
        var st = $('data-status'); if (st) st.textContent = dataStatus();
      });
    },
    'save': function () {
      var camis = detail.camis;
      if (isSaved(camis)) saved = saved.filter(function (x) { return x !== camis; }); else saved.unshift(camis);
      storeSaved();
      var btn = document.querySelector('.savebtn'), on = isSaved(camis);
      btn.setAttribute('aria-pressed', String(on));
      btn.lastElementChild.textContent = on ? 'Saved' : 'Save';
    }
  };

  document.addEventListener('click', function (ev) {
    var t = ev.target.closest('[data-act],[data-camis],[data-tab]');
    if (!t) return;
    if (t.dataset.act) { var fn = ACTIONS[t.dataset.act]; if (fn) fn(t); }
    else if (t.dataset.camis) { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); openDetail(t.dataset.camis); }
    else if (t.dataset.tab) { if (t.dataset.tab === tab && tab !== 'map') $('view-' + tab).scrollTo({ top: 0, behavior: 'smooth' }); else setTab(t.dataset.tab); }
  });
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && backStack.length) goBack(); });

  var qTimer = 0;
  function onQuery(now) {
    var v = $('q').value;
    $('q-clear').hidden = !v;
    clearTimeout(qTimer);
    qTimer = setTimeout(function () {
      if (v.trim() === filters.q.trim()) return;
      explore.pinned = null; shareBar(null);
      filters.q = v;
      runExplore();
    }, now ? 0 : 120);
  }
  $('q').addEventListener('input', function () { onQuery(false); });
  $('q').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { onQuery(true); $('q').blur(); } });

  // Show the next batch a little before the end of the list comes into view.
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) { if (entries[0].isIntersecting) moreExplore(); },
      { root: $('view-explore'), rootMargin: '800px' }).observe($('explore-more'));
  }

  // ------------------------------------------------- Android shell handshake

  /** Called by the Android shell with system bar sizes (CSS px) and theme. */
  window.__syferEnv = function (top, right, bottom, left, night, fontScale) {
    var st = document.documentElement.style;
    st.setProperty('--it', top + 'px'); st.setProperty('--ir', right + 'px');
    st.setProperty('--ib', bottom + 'px'); st.setProperty('--il', left + 'px');
    document.documentElement.dataset.theme = night ? 'dark' : 'light';
    // Fixed-size badges undo the phone's font scaling so their words still fit.
    if (fontScale) st.setProperty('--fs', String(fontScale));
  };
  if (NATIVE && NATIVE.env) {
    try { var env = JSON.parse(NATIVE.env()); window.__syferEnv(env.top, env.right, env.bottom, env.left, env.night, env.fontScale); } catch (err) { /* shell will push it */ }
  }

  // Exposed for tests only.
  window.__syferTest = {
    update: function () { return update; }, setVersion: function (v) { APP_VERSION = v; }, checkUpdate: checkUpdate, alerts: function () { return alerts; }, focusOnMap: focusOnMap, parseShare: parseShare, readMapsURL: readMapsURL, atAddress: atAddress, streetKey: streetKey, findShared: findShared, nameScore: nameScore, handleShare: handleShare, buildDetail: buildDetail, fmtDist: fmtDist,
    map: function () { return map; }, ms: ms, orient: onOrientation };

  // ------------------------------------------------------------------- boot

  renderChips();
  drawBell();
  setTab('explore');
  renderExplore();
  D.ready.then(function () {
    runExplore();
    window.__syferShare();
    window.__syferOpen();
    D.sync();
    D.refreshVegan();
    pushAlertData();
    pushSaved();
    weeklyUpdateCheck();
  }, function () {
    explore.busy = false; explore.error = 'Syfer’s restaurant list didn’t load. Close the app and open it again.';
    renderExplore();
  });
  // New data arrived: refresh whatever is on screen without moving it.
  D.onChange(function () {
    if (!explore.busy) runExplore(true);
    if (tab === 'saved') renderSaved();
    refreshPins();
    pushAlertData();
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    D.sync();
    // Back in the app after a while: you may have moved, so re-sort by where you are now.
    if (!explore.busy && explore.order === 'near' && Date.now() - here.at > 120000) runExplore(true);
  });
})();
