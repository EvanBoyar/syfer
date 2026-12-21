/* Syfer: how many points each violation added.
 *
 * The city publishes an inspection's total score but not each violation's share. The Health
 * Code's inspection worksheet (24 RCNY Chapter 23, Appendix 23-A) lists what each violation
 * code can add at each condition level, so the share can be worked out, or at least narrowed,
 * from the total: only some combinations add up to it.
 *
 * Two things learned from the city's own data, where the totals bear them out:
 *  - Pest findings (4K, 4L, 4M, 4N) are scored once together, not once each.
 *  - Codes outside the worksheet (signage, paperwork) add nothing to the score.
 */
(function () {
  'use strict';
  var T = {
    '2A': [10, 28], '2B': [7, 8, 9, 10, 28], '2C': [5, 6, 7, 8], '2D': [5, 6, 7, 8], '2E': [5, 6], '2F': [5], '2G': [7, 8, 9, 10, 28], '2H': [7, 8, 9, 10, 28],
    '2I': [5, 6, 7, 8], '2J': [7, 8, 9, 10, 28],
    '3A': [10, 28], '3B': [10, 28], '3C': [7, 8, 9, 10, 28], '3D': [7, 8, 9, 10, 28], '3E': [10, 28], '3F': [10, 28], '3G': [5, 6, 7, 8], '3I': [10, 28],
    '4A': [10], '4B': [10, 28], '4C': [7, 8, 9, 10, 28], '4D': [10, 28], '4E': [7, 8, 9, 10, 28], '4F': [10, 28], '4G': [10, 28], '4H': [7, 8, 9, 10, 28],
    '4I': [5, 6, 7, 8], '4J': [5], '4K': [5, 6, 7, 8, 28], '4L': [5, 6, 7, 8, 28], '4M': [5, 6, 7, 8, 28], '4N': [5, 6, 7, 8, 28], '4O': [5, 6, 7, 8], '4P': [10, 28],
    '5A': [10, 28], '5B': [10, 28], '5C': [7, 8, 9, 10, 28], '5D': [10, 28], '5E': [10, 28], '5F': [10, 28], '5G': [10, 28], '5H': [10, 28], '5I': [10, 28],
    '6A': [5, 6, 7, 8], '6B': [5, 6, 7, 8], '6C': [5, 6, 7, 8], '6D': [5, 6, 7, 8], '6E': [5, 6, 7, 8], '6F': [5, 6, 7], '6G': [10, 28], '6H': [28], '6I': [10, 28], '6J': [5, 6, 7, 8],
    '7A': [28], '8A': [4, 5], '8B': [2], '8C': [2, 3, 4, 5, 28], '9A': [2, 3, 4, 5], '9B': [2, 3, 4, 5], '9C': [2, 3, 4, 5], '9D': [2, 3, 4, 5], '9E': [2],
    '10A': [2, 3, 4, 5], '10B': [2, 3, 4, 5, 28], '10C': [2, 3, 4, 5], '10D': [2, 3, 4, 5], '10E': [2, 3, 4, 5], '10F': [2, 3, 4, 5], '10G': [5], '10H': [2, 3, 4, 5]
  };
  var PEST = { '4K': 1, '4L': 1, '4M': 1, '4N': 1 }, PEST_POINTS = [5, 6, 7, 8, 28];

  /** Give each violation v.pts = { lo, hi, shared } (shared: one figure for all pest findings),
   *  { none: true } when the code isn't scored, or null when the total can't be explained. */
  function split(viol, score) {
    viol.forEach(function (v) { v.pts = null; });
    if (score == null) return;
    var items = [], pest = null, seen = {};
    viol.forEach(function (v) {
      var code = String(v.code || '').replace(/^0+/, '');
      if (!T[code]) { v.pts = { none: true }; return; }
      if (PEST[code]) { if (!pest) { pest = { opts: PEST_POINTS, viol: [] }; items.push(pest); } pest.viol.push(v); return; }
      if (seen[code]) { seen[code].viol.push(v); return; }      // the same code worded twice still counts once
      items.push(seen[code] = { opts: T[code], viol: [v] });
    });
    // Which running totals are reachable from the front, and which from the back.
    var n = items.length, fwd = [{ 0: 1 }], bwd = [], i;
    var step = function (from, opts) { var to = {}; for (var a in from) opts.forEach(function (p) { if (+a + p <= score) to[+a + p] = 1; }); return to; };
    for (i = 0; i < n; i++) fwd.push(step(fwd[i], items[i].opts));
    if (!fwd[n][score]) { viol.forEach(function (v) { v.pts = null; }); return; }   // doesn't add up: say nothing
    bwd[n] = { 0: 1 };
    for (i = n - 1; i >= 0; i--) bwd[i] = step(bwd[i + 1], items[i].opts);
    items.forEach(function (it, j) {
      var ok = it.opts.filter(function (p) { for (var a in fwd[j]) if (bwd[j + 1][score - p - a]) return true; return false; });
      it.viol.forEach(function (v) { v.pts = { lo: ok[0], hi: ok[ok.length - 1], shared: it.viol.length > 1 }; });
    });
  }

  window.SyferPoints = { split: split, table: T };
})();
