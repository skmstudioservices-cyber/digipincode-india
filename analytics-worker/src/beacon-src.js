// GENERATED — do not edit. Source: beacon-repo/beacon.js (scripts/sync-beacon.mjs).
// Served by this worker at /beacon.js so every site can load one file.
export const BEACON_SRC = `/* SKM first-party analytics beacon — canonical copy.
 * Served from https://skm-analytics.india-in.workers.dev/beacon.js
 * Repo: https://github.com/skmstudioservices-cyber/beacon
 *
 * WHAT IT SENDS: page path, referrer, an anonymous session id, dwell time,
 * max scroll depth, and the search keyword if the visitor searched on-site.
 * WHAT IT NEVER SENDS: name, email, phone, IP-as-a-field, precise location,
 * cookies, or anything typed into a form.
 *
 * ⛔ DO NOT TOUCH the payload field names below (site, path, ref, event, dwell,
 *    scroll, kw, sid, v). The collector reads these exact names; renaming one
 *    silently drops that column with no error. See docs/DO-NOT-TOUCH.md.
 */
(function () {
  var VERSION = 1;
  var ENDPOINT = 'https://skm-analytics.india-in.workers.dev/collect';
  if (navigator.doNotTrack === '1' || window.__skmBeacon) return;
  window.__skmBeacon = 1;

  var sid;
  try {
    sid = sessionStorage.getItem('skm_sid');
    if (!sid) { sid = Date.now().toString(36) + Math.random().toString(36).slice(2, 10); sessionStorage.setItem('skm_sid', sid); }
  } catch (e) { sid = 'na'; }

  var t0 = Date.now(), maxScroll = 0;
  window.addEventListener('scroll', function () {
    try {
      var h = document.documentElement.scrollHeight - window.innerHeight;
      var p = h > 0 ? Math.round((window.scrollY / h) * 100) : 0;
      if (p > maxScroll) maxScroll = p;
    } catch (e) {}
  }, { passive: true });

  function post(event, kw) {
    try {
      if (!navigator.sendBeacon) return false;
      var body = {
        site: location.hostname,
        path: location.pathname,
        ref: document.referrer || '',
        event: event,
        dwell: Math.round((Date.now() - t0) / 1000),
        scroll: maxScroll,
        kw: kw || '',
        sid: sid,
        v: VERSION
      };
      return navigator.sendBeacon(ENDPOINT, new Blob([JSON.stringify(body)], { type: 'application/json' }));
    } catch (e) { return false; }
  }

  // Search keyword — one row, the only place a visitor's words are recorded.
  try {
    var q = new URLSearchParams(location.search).get('q');
    if (q && location.pathname.indexOf('/search') === 0) post('search', q.slice(0, 120));
  } catch (e) {}

  var viewSent = false, leaveSent = false;
  function view() { if (viewSent) return; viewSent = true; post('view'); }
  function leave() { if (leaveSent) return; leaveSent = true; post('leave'); }

  // A 5s heartbeat guarantees a row on mobile, where pagehide often never fires.
  // It must NOT consume the leave event — that was the bug that pinned dwell at 5s.
  setTimeout(view, 5000);
  window.addEventListener('pagehide', function () { view(); leave(); }, { once: true });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') { view(); leave(); }
  });
})();
`;
