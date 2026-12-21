/* Syfer's data store.
 *
 * Everything the lists, search, filters and map need lives in memory, loaded
 * from a snapshot that ships inside the app (see tools/build_data.py). That is
 * what makes the app instant and usable offline. When there is a connection it
 * keeps itself current from NYC Open Data:
 *
 *   - once the city publishes a new day's data, restaurants inspected in the
 *     last 30 days are re-fetched and merged in (a few hundred KB);
 *   - once a week the whole restaurant list is replaced (about 13 MB), which
 *     also drops restaurants the city has removed;
 *   - opening a restaurant fetches its latest inspections and keeps a copy;
 *   - every two weeks the vegan tags are re-read from OpenStreetMap, and every
 *     month the subway lines and stations from the MTA.
 *
 * Updates are stored in IndexedDB so they survive restarts.
 */
(function (root) {
  'use strict';

  var IN_APP = location.hostname === 'appassets.androidplatform.net';
  var DATA_HOST = 'https://data.cityofnewyork.us/resource/';
  var INSPECTIONS = '43nn-pn8j'; // DOHMH restaurant inspection results
  var DAY = 86400000;
  /** True on mobile data or any connection the phone counts as limited. Big refreshes wait for Wi-Fi. */
  function metered() {
    try {
      var n = window.SyferNative;
      if (n && n.isMetered) return !!n.isMetered();
      var c = navigator.connection;
      return !!c && (c.saveData === true || c.type === 'cellular');
    } catch (e) { return false; }
  }
  /** Is a refresh due? On Wi-Fi, after `days`. On mobile data, only once it is four times overdue. */
  function due(since, days) { return Date.now() - since > days * DAY * (metered() ? 4 : 1); }

  // ---------------------------------------------------------------- helpers

  var SMALL = { and: 1, of: 1, the: 1, 'in': 1, on: 1, at: 1, 'for': 1, a: 1, an: 1, de: 1, la: 1, el: 1, del: 1, y: 1, to: 1 };
  var KEEP = { st: 1, rd: 1, dr: 1, nd: 1, th: 1, mr: 1, mrs: 1, ms: 1, pl: 1, ft: 1, jr: 1, sr: 1, vs: 1, mt: 1 };
  var UPPER = { bbq: 1, nyc: 1, ny: 1, kfc: 1, ihop: 1, ii: 1, iii: 1, iv: 1, usa: 1, llc: 1, nyu: 1, jfk: 1, tgi: 1 };

  /** The city publishes names in capitals; make them readable. */
  function titleCase(s) {
    return String(s || '').toLowerCase().replace(/[a-z0-9\u00C0-\u00FF]+('[a-z]+)?/g, function (w, _a, i) {
      if (i > 0 && SMALL[w]) return w;
      if (UPPER[w]) return w.toUpperCase();
      if (w.length <= 3 && /^[a-z]+$/.test(w) && !/[aeiouy]/.test(w) && !KEEP[w]) return w.toUpperCase();
      if (/^mc[a-z]/.test(w)) return 'Mc' + w[2].toUpperCase() + w.slice(3);
      return w[0].toUpperCase() + w.slice(1);
    }).replace(/\s+/g, ' ').trim();
  }

  /** Text reduced to capital letters and digits, for forgiving matching: "Joe's" -> "JOES". */
  /** Upper case, with accents removed: "Taïm" -> "TAIM". */
  function fold(s) {
    s = String(s || '').toUpperCase();
    return s.normalize ? s.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : s;
  }
  function squash(s) { return fold(s).replace(/[^A-Z0-9]/g, ''); }
  function norm(s) {
    return fold(s).replace(/['’`]/g, '').replace(/[^A-Z0-9\u00C0-\u00FF]+/g, ' ').trim();
  }

  function isClosure(action) { return /closed by dohmh|re-closed/i.test(action || ''); }

  function distanceFt(a, b) {
    var R = 20902231, k = Math.PI / 180;
    var dLat = (b.lat - a.lat) * k, dLng = (b.lng - a.lng) * k;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * k) * Math.cos(b.lat * k) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  function getJSON(url, timeoutMs) {
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, timeoutMs || 25000);
    return fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (body) {
        if (!r.ok || body == null) { var e = new Error('HTTP ' + r.status); e.http = r.status; throw e; }
        return body;
      });
    }).finally(function () { clearTimeout(timer); });
  }

  /** A SoQL query against the city. In the app, falls back to the shell's same-origin relay. */
  function query(params, timeoutMs) {
    var qs = Object.keys(params).filter(function (k) { return params[k] != null && params[k] !== ''; })
      .map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
    return getJSON(DATA_HOST + INSPECTIONS + '.json?' + qs, timeoutMs).catch(function (e) {
      if (e.http || !IN_APP) throw e;
      return getJSON('/api?' + qs, timeoutMs);
    });
  }

  // Tiny key-value store on IndexedDB. Every failure is swallowed: the app
  // still works from the bundled snapshot if storage is unavailable.
  var idb = (function () {
    var opening = null;
    function open() {
      if (!opening) {
        opening = new Promise(function (ok, fail) {
          try {
            var r = indexedDB.open('syfer', 1);
            r.onupgradeneeded = function () { r.result.createObjectStore('kv'); };
            r.onsuccess = function () { ok(r.result); };
            r.onerror = function () { fail(r.error); };
          } catch (e) { fail(e); }
        });
      }
      return opening;
    }
    function run(mode, fn) {
      return open().then(function (db) {
        return new Promise(function (ok, fail) {
          var req = fn(db.transaction('kv', mode).objectStore('kv'));
          req.onsuccess = function () { ok(req.result); };
          req.onerror = function () { fail(req.error); };
        });
      }).catch(function () { return undefined; });
    }
    return {
      get: function (k) { return run('readonly', function (s) { return s.get(k); }); },
      set: function (k, v) { return run('readwrite', function (s) { return s.put(v, k); }); },
      del: function (k) { return run('readwrite', function (s) { return s['delete'](k); }); }
    };
  })();

  // ------------------------------------------------------------ restaurants

  function Rest(o) { for (var k in o) this[k] = o[k]; this.key = norm(this.dba); this.akey = norm(this.building + ' ' + this.street); this.kkey = norm(this.aka); this.words = null; }
  function lazy(name, make) {
    Object.defineProperty(Rest.prototype, name, {
      configurable: true,
      get: function () { var v = make(this); Object.defineProperty(this, name, { value: v, writable: true }); return v; }
    });
  }
  lazy('name', function (r) { return titleCase(r.dba) || 'Unnamed restaurant'; });
  lazy('addr', function (r) { return [r.building, titleCase(r.street)].filter(Boolean).join(' '); });

  var FIELDS = ['camis', 'dba', 'building', 'street', 'boro', 'zip', 'cuisine', 'lat', 'lng', 'last', 'grade', 'gradeDate',
    'pscore', 'closed', 'lclosed', 'phone', 'bbl', 'vegan', 'osm', 'lot', 'lscore', 'ldate', 'aka'];
  function plain(r) { var o = {}; FIELDS.forEach(function (f) { o[f] = r[f]; }); return o; }

  /** A row of the bundled snapshot -> restaurant. */
  function fromRow(r, b) {
    return new Rest({ camis: r[0], dba: r[1], building: r[2], street: r[3], boro: b.boros[r[4]], zip: r[5], cuisine: b.cuisines[r[6]],
      lat: r[7], lng: r[8], last: r[9], grade: r[10], gradeDate: r[11], pscore: r[12], closed: !!r[13], lclosed: r[14],
      phone: r[15], bbl: r[16], vegan: r[17], osm: r[18], lot: r[19], lscore: r[20] == null ? null : r[20], ldate: r[21] || '', aka: r[22] || '' });
  }

  function veganByName(o) { return o.cuisine === 'Vegan' || /\bVEGAN\b|PLANT[ -]?BASED/.test(o.dba.toUpperCase()); }

  // One row per restaurant from the live data. A restaurant's grade is the one
  // from its most recent graded inspection; max(date || grade) picks it out
  // because the date prefix sorts first. Same trick for score and action.
  var LIVE_COLS = 'camis,dba,boro,building,street,zipcode,phone,cuisine_description,latitude,longitude,bbl';
  var LIVE_SELECT = LIVE_COLS + ',max(inspection_date) as last_insp,max(grade_date::text || grade) as lg,' +
    'max(grade_date::text || score::text) as ls,max(inspection_date::text || score::text) as sc,max(inspection_date::text || action) as la,' +
    "max(case(action like '%Closed by DOHMH%' or action like '%re-closed%', inspection_date::text)) as lc";

  /** A live summary row -> restaurant, keeping what only the snapshot knows (lot position, vegan tags). */
  function fromLive(r, prev) {
    var lg = r.lg || '', ls = r.ls || '', sc = r.sc || '', la = r.la || '', last = (r.last_insp || '').slice(0, 10);
    if (last < '1901') last = '';
    var o = {
      camis: String(r.camis), dba: r.dba || '', building: (r.building || '').trim(), street: (r.street || '').replace(/\s+/g, ' ').trim(),
      boro: r.boro && r.boro !== '0' ? r.boro : '', zip: r.zipcode || '', cuisine: r.cuisine_description || '',
      lat: +r.latitude || 0, lng: +r.longitude || 0, last: last,
      grade: lg ? lg.slice(-1) : '', gradeDate: lg ? lg.slice(0, 10) : '',
      pscore: lg && ls.slice(0, 10) === lg.slice(0, 10) && ls.length > 23 && !isNaN(+ls.slice(23)) ? +ls.slice(23) : null,
      closed: !!last && la.slice(0, 10) === last && isClosure(la.slice(23)),
      lclosed: (r.lc || '').slice(0, 10), phone: String(r.phone || '').replace(/\D/g, '').slice(-10),
      bbl: /^\d{10}$/.test(r.bbl || '') ? r.bbl : '', vegan: 0, osm: '', lot: 0,
      lscore: sc.length > 23 && !isNaN(+sc.slice(23)) ? +sc.slice(23) : null, ldate: sc.length > 23 ? sc.slice(0, 10) : ''
    };
    if (prev) {
      o.vegan = prev.vegan; o.osm = prev.osm; o.aka = prev.aka || '';
      if (prev.lot && prev.bbl === o.bbl) { o.lat = prev.lat; o.lng = prev.lng; o.lot = 1; }
    }
    if (veganByName(o)) o.vegan = 2;
    return new Rest(o);
  }

  var list = [], index = {}, dict = { texts: [], types: [], actions: [] };
  var base = { recordDate: '', built: '', shards: 64 };
  var meta = { checkedAt: 0, recordDate: '', deltaFor: '', fullAt: 0 };
  var delta = {}; // camis -> plain restaurant, changes since the base list
  var listeners = [];

  function setList(items) {
    list = items; index = {};
    for (var i = 0; i < list.length; i++) index[list[i].camis] = list[i];
  }
  function put(r) {
    var old = index[r.camis];
    if (old) list[list.indexOf(old)] = r; else list.push(r);
    index[r.camis] = r;
  }
  function changed() { listeners.forEach(function (fn) { try { fn(); } catch (e) { /* a listener's problem */ } }); }

  var ready = Promise.all([
    getJSON('data/restaurants.json', 60000), getJSON('data/dict.json', 60000),
    idb.get('base'), idb.get('delta'), idb.get('meta')
  ]).then(function (r) {
    var bundled = r[0], stored = r[2];
    dict = r[1];
    base = { recordDate: bundled.recordDate, built: bundled.built, shards: bundled.shards };
    if (stored && stored.items && stored.recordDate > bundled.recordDate) {
      // A full refresh downloaded earlier is newer than what shipped with the app.
      setList(stored.items.map(function (o) { return new Rest(o); }));
      base.recordDate = stored.recordDate;
    } else {
      setList(bundled.rows.map(function (row) { return fromRow(row, bundled); }));
    }
    if (r[4]) meta = r[4];
    if (r[3] && r[3].baseDate === base.recordDate) {
      delta = r[3].items || {};
      Object.keys(delta).forEach(function (id) { put(new Rest(delta[id])); });
    }
    if (!meta.recordDate || meta.recordDate < base.recordDate) meta.recordDate = base.recordDate;
    // Nothing to fetch until the city publishes something newer than what's already here.
    if (!meta.deltaFor || meta.deltaFor < base.recordDate) meta.deltaFor = base.recordDate;
    return idb.get('vegan2');
  }).then(function (v) {
    veganAt = Date.parse(base.built) || 0;
    if (v && v.map && v.at > veganAt) { veganAt = v.at; applyVegan(v.map); }
    return idb.get('doors');
  }).then(function (saved) {
    if (saved && saved.map) {
      doors = saved.map; applyDoors();
      // Addresses the city had no point for are left alone for a month, then tried again.
      if (Date.now() - saved.triedAt < 30 * 864e5) { doorTried = saved.tried || {}; doorTriedAt = saved.triedAt; }
    }
  });

  // ------------------------------------------- vegan tags from OpenStreetMap

  var OVERPASS = ['https://overpass.openstreetmap.fr/api/interpreter', 'https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  var VEGAN_QUERY = '[out:json][timeout:90];nwr["diet:vegan"~"yes|only"](40.49,-74.26,40.92,-73.69);out center tags;';
  var STOP = { THE: 1, AND: 1, OF: 1, NYC: 1, NY: 1, INC: 1, LLC: 1, CORP: 1, RESTAURANT: 1, NEW: 1, YORK: 1 };
  var veganAt = 0, veganBusy = false;

  function nameTokens(s) {
    return norm(String(s || '').replace(/([A-Za-z])(\d)/g, '$1 $2')).split(' ').filter(function (t) { return t && !STOP[t]; });
  }
  /** 0..1: how much of the shorter name appears in the longer one. */
  function nameScore(a, b) {
    var A = nameTokens(a), B = nameTokens(b);
    if (!A.length || !B.length) return 0;
    var small = A.length <= B.length ? A : B, big = small === A ? B : A, hit = 0;
    small.forEach(function (t) { if (big.indexOf(t) >= 0) hit++; });
    return hit / small.length;
  }

  /** map: camis -> [1 = vegan options | 2 = fully vegan, OSM cuisine tag] */
  function applyVegan(map) {
    list.forEach(function (s) {
      var m = map[s.camis];
      s.vegan = Math.max(veganByName(s) ? 2 : 0, m ? m[0] : 0);
      s.osm = m ? m[1] : '';
      s.aka = m && m[2] ? m[2] : ''; s.kkey = norm(s.aka); s.words = null;
    });
  }

  /** Loosely the same name: "Tofubox" / "TOFU BOX", "Taïm" / "TAIM", "Bodhi" / "BODAI". */
  function similarName(a, b) {
    var A = squash(a), B = squash(b);
    if (Math.min(A.length, B.length) >= 3 && (A.indexOf(B) >= 0 || B.indexOf(A) >= 0)) return true;
    var ta = nameTokens(a), tb = nameTokens(b);
    return ta.some(function (t) { return tb.some(function (u) { return closeWord(t, u); }); });
  }

  // ---------------------------------------------------- exact street addresses
  // The bundled snapshot already has each restaurant at the city's point for its street address.
  // Restaurants that appear later arrive with only a point out in the street, so they are looked
  // up in the same city dataset (Address Points) as they turn up, and the answers are kept.

  var STREET_WORDS = { E: 'EAST', W: 'WEST', N: 'NORTH', S: 'SOUTH', ST: 'STREET', AVE: 'AVENUE', AV: 'AVENUE', BLVD: 'BOULEVARD', PL: 'PLACE', RD: 'ROAD', DR: 'DRIVE',
    PKWY: 'PARKWAY', HWY: 'HIGHWAY', TPKE: 'TURNPIKE', EXPY: 'EXPRESSWAY', LN: 'LANE', CT: 'COURT', TER: 'TERRACE', SQ: 'SQUARE', FT: 'FORT', MT: 'MOUNT', PLZ: 'PLAZA',
    FIRST: '1', SECOND: '2', THIRD: '3', FOURTH: '4', FIFTH: '5', SIXTH: '6', SEVENTH: '7', EIGHTH: '8', NINTH: '9', TENTH: '10', ELEVENTH: '11', TWELFTH: '12' };
  /** "E 9th St", "EAST 9 STREET" and "East Ninth Street" all become "EAST 9 STREET". */
  function streetKey(street) {
    var w = norm(street).split(' ');
    return w.map(function (t, i) {
      if (t === 'ST' && i < w.length - 1) return 'SAINT';            // "St Johns Pl": a leading St is Saint
      return STREET_WORDS[t] || t.replace(/^(\d+)(ST|ND|RD|TH)$/, '$1');
    }).join(' ').replace(/^AVENUE OF THE AMERICAS$/, '6 AVENUE');
  }
  function houseKey(n) { return String(n || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

  var ADDRESS_POINTS = 'uf93-f8nk', doors = {}, doorTried = {}, doorTriedAt = 0, placing = null;
  function applyDoors() {
    var n = 0;
    list.forEach(function (s) {
      var at = doors[s.camis];
      if (at && !s.lot && at[2] === s.building + '|' + s.street) { s.lat = at[0]; s.lng = at[1]; s.lot = 1; n++; }
    });
    return n;
  }
  /** Look up restaurants that have no exact position yet, a few at a time. Resolves true if any moved. */
  function placeNew() {
    if (placing) return placing;
    if (applyDoors()) changed();          // rows merged since last time get their saved position back
    var todo = list.filter(function (s) { return !s.lot && s.lat && /^\d/.test(s.building) && s.street && !doorTried[s.camis]; }).slice(0, 48);
    if (!todo.length || navigator.onLine === false) return Promise.resolve(false);
    var batches = [];
    for (var i = 0; i < todo.length; i += 12) batches.push(todo.slice(i, i + 12));
    placing = Promise.all(batches.map(function (batch) {
      var where = batch.map(function (s) {
        var digits = /^\d+(-\d+)?/.exec(s.building)[0];
        return "(house_number='" + digits + "' and within_circle(the_geom," + s.lat + ',' + s.lng + ',200))';
      }).join(' or ');
      var url = DATA_HOST + ADDRESS_POINTS + '.json?$select=house_number,house_number_suffix,full_street_name,the_geom&$limit=1000&$where=' + encodeURIComponent(where);
      return getJSON(url, 20000).then(function (rows) {
        batch.forEach(function (s) {
          doorTried[s.camis] = 1;
          var house = houseKey(s.building), key = streetKey(s.street), best = null, bestFt = Infinity;
          rows.forEach(function (r) {
            var g = r.the_geom && r.the_geom.coordinates;
            if (!g || streetKey(r.full_street_name) !== key) return;
            var h = houseKey(r.house_number + (r.house_number_suffix || ''));
            if (h !== house && h !== house.replace(/[A-Z]+$/, '')) return;
            var ft = distanceFt({ lat: g[1], lng: g[0] }, s) + (h === house ? 0 : 50);   // an exact suffix match wins
            if (ft < bestFt) { bestFt = ft; best = g; }
          });
          if (best && bestFt < 900) doors[s.camis] = [+best[1].toFixed(6), +best[0].toFixed(6), s.building + '|' + s.street];
        });
      }, function () { /* offline or refused: try again another time */ });
    })).then(function () {
      placing = null;
      idb.set('doors', { map: doors, tried: doorTried, triedAt: doorTriedAt || (doorTriedAt = Date.now()) });
      var moved = applyDoors();
      if (moved) changed();
      if (todo.length === 48) setTimeout(placeNew, 1500);     // more waiting: carry on in the background
      return moved > 0;
    });
    return placing;
  }

  /** Pair each vegan-tagged OpenStreetMap place with the city restaurant it is. The city often files a
   *  restaurant under a different name than the one on its sign, so a shared phone number, or being the
   *  only restaurant at the same street number, counts as well as a matching name. */
  function matchVegan(elements) {
    var grid = {}, map = {};
    list.forEach(function (s) {
      if (!s.lat) return;
      var k = Math.round(s.lat * 1000) + ',' + Math.round(s.lng * 1000);
      (grid[k] = grid[k] || []).push(s);
    });
    elements.forEach(function (el) {
      var tags = el.tags || {}, lat = el.lat || (el.center && el.center.lat), lng = el.lon || (el.center && el.center.lon);
      if (!lat || !lng || !tags.name) return;
      var phone = String(tags.phone || tags['contact:phone'] || '').replace(/\D/g, '').slice(-10);
      var house = String(tags['addr:housenumber'] || '').replace(/-/g, '');
      var gx = Math.round(lat * 1000), gy = Math.round(lng * 1000), best = null, bestScore = 0, sameHouse = [];
      for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) {
        (grid[(gx + dx) + ',' + (gy + dy)] || []).forEach(function (s) {
          var metres = distanceFt({ lat: lat, lng: lng }, s) / 3.28084;
          if (metres > 110) return;
          var sc = nameScore(tags.name, s.dba) - metres / 1000;
          if (phone.length === 10 && s.phone === phone) sc += 1;
          if (house && metres <= 70 && s.building.replace(/-/g, '') === house) sameHouse.push(s);
          if (sc > bestScore) { best = s; bestScore = sc; }
        });
      }
      if (bestScore < 0.6) {
        var alike = sameHouse.filter(function (s) { return similarName(tags.name, s.dba); });
        if (alike.length === 1) { best = alike[0]; bestScore = 0.6; }
      }
      if (best && bestScore >= 0.6) {
        var level = tags['diet:vegan'] === 'only' ? 2 : 1, prev = map[best.camis];
        var sa = squash(tags.name), sb = squash(best.dba);
        var aka = nameScore(tags.name, best.dba) < 1 && sa.indexOf(sb) < 0 && sb.indexOf(sa) < 0 ? String(tags.name).slice(0, 80) : (prev && prev[2]) || '';
        map[best.camis] = [prev ? Math.max(prev[0], level) : level, String(tags.cuisine || '').slice(0, 60), aka];
      }
    });
    return map;
  }

  /** Re-read OpenStreetMap's vegan tags every two weeks (about 400 KB). Keeps what it has if the servers are down. */
  function refreshVegan(force) {
    if (veganBusy || navigator.onLine === false) return Promise.resolve(false);
    if (!force && !due(veganAt, 14)) return Promise.resolve(false);
    veganBusy = true;
    var attempt = function (i) {
      if (i >= OVERPASS.length) return Promise.reject(new Error('no server answered'));
      var ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, 60000);
      return fetch(OVERPASS[i], { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(VEGAN_QUERY) })
        .then(function (r) { return r.json(); })
        .then(function (j) { if (!j.elements || j.elements.length < 100) throw new Error('implausible answer'); return j.elements; })
        .finally(function () { clearTimeout(timer); })['catch'](function () { return attempt(i + 1); });
    };
    return ready.then(function () { return attempt(0); }).then(function (elements) {
      var map = matchVegan(elements);
      applyVegan(map);
      veganAt = Date.now();
      idb.set('vegan2', { at: veganAt, map: map });
      changed();
      return true;
    })['catch'](function () { return false; }).then(function (ok) { veganBusy = false; return ok; });
  }

  // ---------------------------------------------- subway lines and stations

  var STATE_HOST = 'https://data.ny.gov/resource/'; // published by the MTA
  /** Drop points that barely bend the line (Douglas-Peucker), to keep it light to draw. */
  function thin(pts, tol) {
    if (pts.length < 3) return pts;
    var keep = [0, pts.length - 1], stack = [[0, pts.length - 1]];
    while (stack.length) {
      var seg = stack.pop(), a = pts[seg[0]], b = pts[seg[1]], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.sqrt(dx * dx + dy * dy) || 1e-12;
      var worst = 0, at = -1;
      for (var i = seg[0] + 1; i < seg[1]; i++) {
        var dist = Math.abs(dy * (pts[i][0] - a[0]) - dx * (pts[i][1] - a[1])) / len;
        if (dist > worst) { worst = dist; at = i; }
      }
      if (worst > tol) { keep.push(at); stack.push([seg[0], at], [at, seg[1]]); }
    }
    return keep.sort(function (x, y) { return x - y; }).map(function (i) { return pts[i]; });
  }
  function refreshTransit() {
    return Promise.all([
      getJSON(STATE_HOST + 's692-irgq.json?$select=service,geometry&$limit=5000', 60000),
      getJSON(STATE_HOST + '39hk-dx4f.json?$select=complex_id,stop_name,daytime_routes,gtfs_latitude,gtfs_longitude&$limit=5000', 60000)
    ]).then(function (r) {
      var lines = [], seen = {}, stations = [];
      r[0].forEach(function (row) {
        var g = row.geometry || {}, parts = g.type === 'MultiLineString' ? g.coordinates : [g.coordinates || []];
        parts.forEach(function (part) {
          var pts = thin(part.map(function (c) { return [+c[0].toFixed(5), +c[1].toFixed(5)]; }), 0.00004);
          if (pts.length > 1) lines.push([row.service || '', pts]);
        });
      });
      r[1].forEach(function (row) {
        var key = row.complex_id + '|' + row.stop_name, routes = String(row.daytime_routes || '').split(/\s+/).filter(Boolean);
        if (seen[key]) { routes.forEach(function (x) { if (seen[key][1].indexOf(x) < 0) seen[key][1].push(x); }); seen[key][1].sort(); return; }
        seen[key] = [row.stop_name || '', routes, +(+row.gtfs_latitude).toFixed(5), +(+row.gtfs_longitude).toFixed(5)];
        stations.push(seen[key]);
      });
      if (lines.length < 100 || stations.length < 300) throw new Error('implausible answer');
      var data = { lines: lines, stations: stations.map(function (s) { return [s[0], s[1].join(' '), s[2], s[3]]; }) };
      idb.set('transit', { at: Date.now(), data: data });
      return data;
    });
  }
  /** Subway lines and stations: the newest copy on the phone, refreshed from the MTA monthly in the background. */
  function transit() {
    return ready.then(function () { return idb.get('transit'); }).then(function (t) {
      var builtAt = Date.parse(base.built) || 0, have = t && t.data && t.at > builtAt;
      if (navigator.onLine !== false && due(have ? t.at : builtAt, 30)) refreshTransit()['catch'](function () {});
      return have ? t.data : getJSON('data/transit.json', 30000);
    });
  }

  // ------------------------------------------------------------------- sync

  function addDays(iso, n) { return new Date(Date.parse(iso + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10); }

  var syncing = null;
  /** Bring the list up to date. Resolves true when anything changed. */
  function sync(force) {
    if (syncing) return syncing;
    if (!force && (navigator.onLine === false || Date.now() - meta.checkedAt < 6 * 3600000)) return Promise.resolve(false);
    syncing = ready.then(function () {
      return query({ $select: 'max(record_date) as rd' }, 15000);
    }).then(function (rows) {
      var rd = ((rows[0] && rows[0].rd) || '').slice(0, 10);
      meta.checkedAt = Date.now();
      if (!rd) return false;
      // The full list (about 2.6 MB) is fetched weekly on Wi-Fi; on mobile data only if a month has gone by.
      var fullDue = due(Math.max(meta.fullAt, Date.parse(base.built) || 0), 7);
      if (rd <= meta.deltaFor && !fullDue) { meta.recordDate = rd; return false; } // the city hasn't published anything new
      var params = { $select: LIVE_SELECT, $group: LIVE_COLS, $limit: 50000 };
      if (!fullDue) params.$having = "max(inspection_date) >= '" + addDays(base.recordDate, -30) + "'";
      return query(params, 120000).then(function (live) {
        if (fullDue && live.length > 10000) {
          var fresh = live.map(function (row) { return fromLive(row, index[String(row.camis)]); });
          setList(fresh);
          base.recordDate = rd; delta = {}; meta.fullAt = Date.now();
          idb.set('base', { recordDate: rd, items: fresh.map(plain) });
          idb.del('delta');
        } else {
          live.forEach(function (row) {
            var r = fromLive(row, index[String(row.camis)]);
            put(r); delta[r.camis] = plain(r);
          });
          idb.set('delta', { baseDate: base.recordDate, items: delta });
        }
        meta.recordDate = rd; meta.deltaFor = rd;
        return true;
      });
    }).then(function (did) {
      idb.set('meta', meta);
      if (did) changed();
      return did;
    }).catch(function () { return false; }).finally(function () { syncing = null; });
    return syncing;
  }

  // ----------------------------------------------------------------- status

  /** A pending grade hides a B or C the restaurant is contesting. When the
   *  pending inspection scored 14+, return the letter that score earns. */
  function starGrade(grade, score) {
    if ((grade === 'Z' || grade === 'P') && score != null && score >= 14) return score >= 28 ? 'C' : 'B';
    return '';
  }

  function letterFor(score) { return score >= 28 ? 'C' : score >= 14 ? 'B' : 'A'; }

  /** One code for how a restaurant stands right now:
   *  X closed by the Health Department · R closed, reopened, not graded since ·
   *  A/B/C the posted grade · As/Bs/Cs what its latest score earns, where that isn't the posted grade
   *  (contesting a B or C; inspected and still waiting to be graded; or a posted grade overtaken by a
   *  newer, worse inspection that hasn't been graded yet) · P pending · N never inspected. */
  /** The inspection a starred letter comes from: { score, date, from }, or null when the posted
   *  grade stands. The worse result always wins: a pending grade's own score, or any later
   *  not-yet-graded visit that scored worse than it (or worse than a posted A/B/C).
   *  from: 'pending' | 'later' (pending, then a worse visit) | 'newer' (posted grade overtaken) | 'ungraded'. */
  function basis(s) {
    var later = s.lscore != null && s.lscore >= 14 && s.ldate > s.gradeDate;
    if (s.grade === 'Z' || s.grade === 'P') {
      var b = s.pscore != null && s.pscore >= 14 ? { score: s.pscore, date: s.gradeDate, from: 'pending' } : null;
      if (later && (!b || s.lscore > b.score)) b = { score: s.lscore, date: s.ldate, from: 'later' };
      return b;
    }
    if (/^[ABC]$/.test(s.grade)) return newerScore(s) != null ? { score: s.lscore, date: s.ldate, from: 'newer' } : null;
    return s.lscore != null ? { score: s.lscore, date: s.ldate, from: 'ungraded' } : null;
  }
  function kind(s) {
    if (s.closed) return 'X';
    var b = basis(s);
    if (s.grade === 'Z' || s.grade === 'P') {
      if (b && b.from === 'pending') return letterFor(b.score) + 's';
      if (s.lclosed) return 'R';
      return b ? letterFor(b.score) + 's' : 'P';
    }
    if (b) return letterFor(b.score) + 's';
    if (s.grade === 'A' || s.grade === 'B' || s.grade === 'C') return s.grade;
    return 'N';
  }
  var SEVERITY = { X: 9, R: 8.5, C: 8, Cs: 7, B: 6, Bs: 5, P: 4, As: 1.5, A: 1, N: 0.5 };

  /** A posted A/B/C can be older than the latest visit. If a newer, not-yet-graded
   *  inspection scored in B or C range, return that score; otherwise null. */
  function newerScore(s) {
    if (!/^[ABC]$/.test(s.grade) || s.lscore == null || s.lscore < 14 || !(s.ldate > s.gradeDate)) return null;
    return letterFor(s.lscore) > s.grade ? s.lscore : null;
  }
  /** How worrying a restaurant is, for "worst first": standing, then points. */
  /** The points that describe a restaurant now: the inspection its letter comes from, or else its most recent scored visit. */
  function points(s) {
    var b = basis(s);
    if (b) return b.score;
    if (s.lscore != null && s.ldate >= s.gradeDate) return s.lscore;
    return s.pscore != null ? s.pscore : s.lscore;
  }
  /** For "best first": lowest is best. Restaurants with no result at all go last. */
  function goodness(s) { return kind(s) === 'N' ? 1e9 : badness(s); }
  function badness(s) {
    var n = newerScore(s), sc = points(s) || 0;
    return SEVERITY[kind(s)] * 1000 + (n != null ? 500 : 0) + Math.min(sc, 400);
  }

  /** Restaurants worth a warning if you're sitting in one: [camis, name, lat, lng, why]. */
  function flagged(includeB) {
    var out = [];
    list.forEach(function (s) {
      if (!s.lat) return;
      var k = kind(s), n = newerScore(s), why = '';
      if (k === 'C') why = 'has a Grade C';
      else if (k === 'Cs') why = 'scored in C range at its last inspection';
      else if (k === 'R') why = 'was closed by the Health Department and has not been graded since';
      else if (n != null && n >= 28) why = 'scored in C range at its latest inspection';
      else if (includeB && k === 'B') why = 'has a Grade B';
      else if (includeB && k === 'Bs') why = 'scored in B range at its last inspection';
      if (why) out.push([s.camis, s.name, s.lat, s.lng, why]);
    });
    return out;
  }

  // ----------------------------------------------------------------- search

  // OpenStreetMap cuisine tags that count as each city cuisine, used only with
  // the Vegan filter, where the city's single cuisine field would hide matches.
  var OSM_CUISINE = {
    'Caribbean': /caribbean|jamaican|trinidad|haitian|dominican|cuban|puerto/, 'Chinese': /chinese|dim_sum|sichuan|cantonese|hotpot/,
    'Indian': /indian/, 'Mexican': /mexican|taco|burrito/, 'Tex-Mex': /tex-mex|mexican/, 'Italian': /italian|pasta/, 'Pizza': /pizza/,
    'Japanese': /japanese|sushi|ramen/, 'Thai': /thai/, 'Korean': /korean/, 'Middle Eastern': /middle_eastern|lebanese|falafel|arab|israeli/,
    'Mediterranean': /mediterranean|greek|turkish/, 'Coffee/Tea': /coffee|tea/, 'Hamburgers': /burger/, 'Sandwiches': /sandwich|deli/,
    'Juice, Smoothies, Fruit Salads': /juice|smoothie/, 'Asian/Asian Fusion': /asian/, 'Southeast Asian': /vietnamese|malaysian|indonesian|filipino/,
    'American': /american|diner/, 'Latin American': /latin_american|peruvian|colombian|brazilian|venezuelan|dominican/,
    'African': /african|ethiopian|nigerian/, 'Ethiopian': /ethiopian/, 'Bakery Products/Desserts': /bakery|dessert|pastry|cake/,
    'Frozen Desserts': /ice_cream|frozen_yogurt/, 'Donuts': /donut/, 'Bagels/Pretzels': /bagel/, 'Chicken': /chicken/, 'Salads': /salad/,
    'Greek': /greek/, 'Turkish': /turkish/, 'French': /french|crepe/, 'Spanish': /spanish|tapas/, 'Seafood': /seafood|fish/,
    'Soul Food': /soul_food/, 'Jewish/Kosher': /kosher|jewish/, 'Vegetarian': /vegetarian/
  };

  /** True when two words are one typo apart (two for long words): a wrong, missing, extra or swapped letter. */
  function closeWord(a, b) {
    var la = a.length, lb = b.length, max = la >= 8 ? 2 : 1;
    if (la < 4 || lb < 4 || a.charCodeAt(0) !== b.charCodeAt(0) || Math.abs(la - lb) > max) return false;
    var prev2 = null, prev = [], cur, i, j;
    for (j = 0; j <= lb; j++) prev[j] = j;
    for (i = 1; i <= la; i++) {
      cur = [i];
      var low = i;
      for (j = 1; j <= lb; j++) {
        var cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
        var v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        if (prev2 && i > 1 && j > 1 && a.charCodeAt(i - 1) === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) v = Math.min(v, prev2[j - 2] + 1);
        cur[j] = v;
        if (v < low) low = v;
      }
      if (low > max) return false;
      prev2 = prev; prev = cur;
    }
    return prev[lb] <= max;
  }

  /** How well a restaurant matches typed words. Lower is better; -1 is no match.
   *  0-3 the name itself · 3.5 the name it also goes by · 4 allowing for a possessive or plural s ·
   *  5 words found in the address · 6+ allowing for a typo. */
  function relevance(s, toks, q) {
    var k = s.key;
    if (k === q) return 0;
    if (k.indexOf(q) === 0) return 1;
    var padded = ' ' + k, inName = true, wordStart = true;
    for (var i = 0; i < toks.length; i++) {
      if (k.indexOf(toks[i]) < 0) { inName = false; break; }
      if (padded.indexOf(' ' + toks[i]) < 0) wordStart = false;
    }
    if (inName) return wordStart ? 2 : 3;
    var names = s.kkey ? k + ' ' + s.kkey : k, pad = ' ' + names, worst = s.kkey ? 3.5 : 4, typos = 0;
    for (var j = 0; j < toks.length; j++) {
      var t = toks[j];
      if (names.indexOf(t) >= 0) continue;                                          // in the name or the other name
      if (t.length > 3 && t.charAt(t.length - 1) === 'S' && pad.indexOf(' ' + t.slice(0, -1)) >= 0) { worst = Math.max(worst, 4); continue; }
      if (s.akey.indexOf(t) >= 0) { worst = Math.max(worst, 5); continue; }       // in the address
      var words = s.words || (s.words = names.split(' ')), hit = false;
      for (var w = 0; w < words.length && !hit; w++) hit = closeWord(t, words[w]);
      if (!hit) return -1;
      typos++;
    }
    return typos ? 6 + typos / 10 : worst;
  }

  /**
   * Filter and sort the list. f: { q, boro, cuisine, grade ('A'|'B'|'C'|'pending'), vegan ('any'|'only'|'options'), closure ('now'|'year'),
   * near {lat,lng,r (feet, optional)}, box {n,s,e,w}, phone, sort ('latest'|'near'|'worst'|'name'|'match') }
   */
  function search(f) {
    f = f || {};
    var raw = String(f.q || '').trim(), zip = /^\d{5}$/.test(raw) ? raw : '';
    var q = zip ? '' : norm(raw), toks = q ? q.split(' ') : [];
    var yearAgo = new Date(Date.now() - 365 * DAY).toISOString().slice(0, 10);
    var osmRe = f.vegan && f.cuisine ? OSM_CUISINE[f.cuisine] : null;
    var out = [], sure = 0;
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (zip && s.zip !== zip) continue;
      if (f.boro && s.boro !== f.boro) continue;
      if (f.vegan && (f.vegan === 'only' ? s.vegan !== 2 : f.vegan === 'options' ? s.vegan !== 1 : !s.vegan)) continue;
      if (f.cuisine && s.cuisine !== f.cuisine && !(osmRe && s.osm && osmRe.test(s.osm))) continue;
      if (f.phone && s.phone !== f.phone) continue;
      if (f.grade) {
        var k = kind(s);
        if (f.grade === 'perfect' ? !(k === 'A' && points(s) === 0) : f.grade === 'pending' ? k.length !== 2 : f.grade === 'none' ? k !== 'N' : k !== f.grade) continue;
      }
      if (f.closure === 'now' && !s.closed) continue;
      if (f.closure === 'year' && !(s.lclosed && s.lclosed >= yearAgo)) continue;
      if (f.box && !(s.lat && s.lat <= f.box.n && s.lat >= f.box.s && s.lng >= f.box.w && s.lng <= f.box.e)) continue;
      if (f.near) {
        // A few restaurants have no coordinates in the city data: keep them, at the end.
        s.dist = s.lat ? distanceFt(f.near, s) : Infinity;
        if (f.near.r && s.dist > f.near.r) continue;
      }
      if (toks.length) {
        s.rel = relevance(s, toks, q);
        if (s.rel < 0) continue;
        if (s.rel < 6) sure++;
      }
      out.push(s);
    }
    // Typo matches are there to rescue a search that found little; they don't pad one that found plenty.
    if (sure >= 8) out = out.filter(function (s) { return s.rel < 6; });
    var byLatest = function (a, b) { return a.last < b.last ? 1 : a.last > b.last ? -1 : a.camis < b.camis ? -1 : 1; };
    var tie = f.near ? function (a, b) { return a.dist - b.dist; } : byLatest;
    if (f.sort === 'near' && f.near) out.sort(function (a, b) { return a.dist - b.dist; });
    else if (f.sort === 'worst') out.sort(function (a, b) { return badness(b) - badness(a) || tie(a, b); });
    else if (f.sort === 'best') out.sort(function (a, b) { return goodness(a) - goodness(b) || tie(a, b); });
    else if (f.sort === 'name') out.sort(function (a, b) { return a.key < b.key ? -1 : a.key > b.key ? 1 : byLatest(a, b); });
    else if (toks.length && f.sort === 'match') out.sort(function (a, b) { return a.rel - b.rel || tie(a, b); });
    else out.sort(byLatest);
    return out;
  }

  // ----------------------------------------------------------------- detail

  var shardCache = {};
  function shardFor(camis) {
    var n = (+camis % base.shards), name = (n < 10 ? '0' : '') + n;
    if (!shardCache[name]) shardCache[name] = getJSON('data/d/' + name + '.json', 30000).catch(function () { delete shardCache[name]; return {}; });
    return shardCache[name];
  }
  var CRIT = ['Not Critical', 'Critical', 'Not Applicable'];
  /** Rebuild city-style rows for one restaurant from the bundled history. */
  function bundledRows(camis) {
    return shardFor(camis).then(function (shard) {
      var rows = [];
      (shard[camis] || []).forEach(function (i) {
        var common = { camis: camis, inspection_date: i[0], inspection_type: dict.types[i[1]], score: i[2], grade: i[3], action: dict.actions[i[4]] };
        if (!i[5].length) rows.push(common);
        i[5].forEach(function (v) {
          rows.push(Object.assign({ violation_description: dict.texts[v[0]], violation_code: v[1], critical_flag: CRIT[v[2]] }, common));
        });
      });
      return rows;
    });
  }

  /**
   * Inspection rows for one restaurant. Resolves straight away with what is on
   * the phone ({rows, source: 'saved'|'bundled'}); if there is a connection,
   * onLive is later called with fresh rows from the city, or null if that failed.
   */
  function detail(camis, onLive) {
    var builtAt = Date.parse(base.built) || 0;
    var local = idb.get('d:' + camis).then(function (c) {
      if (c && c.rows && c.at >= builtAt) return { rows: c.rows, source: 'saved', at: c.at };
      return bundledRows(camis).then(function (rows) { return { rows: rows, source: 'bundled', at: builtAt }; });
    });
    if (navigator.onLine === false) { local.then(function () { onLive(null); }); return local; }
    query({
      $select: 'camis,inspection_date,action,violation_code,violation_description,critical_flag,score,grade,inspection_type,record_date',
      $where: "camis='" + String(camis).replace(/'/g, "''") + "'", $order: 'inspection_date DESC', $limit: 3000
    }, 15000).then(function (rows) {
      if (rows.length) idb.set('d:' + camis, { rows: rows, at: Date.now() });
      onLive({ rows: rows, source: 'live', at: Date.now() });
    }, function () { onLive(null); });
    return local;
  }

  root.SyferData = {
    ready: ready, sync: sync, newerScore: newerScore, basis: basis, letterFor: letterFor, flagged: flagged, refreshVegan: refreshVegan, transit: transit, refreshTransit: refreshTransit, nameScore: nameScore, search: search, detail: detail, kind: kind, starGrade: starGrade, SEVERITY: SEVERITY,
    all: function () { return list; }, placeNew: placeNew, streetKey: streetKey,
    get: function (camis) { return index[camis] || null; },
    cuisines: function () {
      var seen = {};
      list.forEach(function (s) { if (s.cuisine) seen[s.cuisine] = 1; });
      return Object.keys(seen).sort();
    },
    info: function () { return { count: list.length, recordDate: meta.recordDate || base.recordDate, checkedAt: meta.checkedAt, built: base.built }; },
    onChange: function (fn) { listeners.push(fn); },
    isClosure: isClosure, distanceFt: distanceFt, norm: norm, titleCase: titleCase
  };
})(typeof self !== 'undefined' ? self : this);
