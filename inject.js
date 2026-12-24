/* MAIN-world bridge: exposes page globals (dataAll, filter state, gridtable URL)
 * to the isolated content script through postMessage. */
(function () {
  'use strict';
  var lastGridUrl = null;

  var origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      var u = String(url);
      if (u.indexOf('/api/identifikasi/freq') !== -1 && u.indexOf('channel=gridtable') !== -1) {
        lastGridUrl = u;
      }
    } catch (e) { /* ignore */ }
    return origOpen.apply(this, arguments);
  };

  function qs(name) {
    try { return new URLSearchParams(location.search).get(name); } catch (e) { return null; }
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window || !ev.data || ev.data.__rolHelper !== 'req') return;
    var payload = {
      gridUrl: lastGridUrl,
      dataAll: Array.isArray(window.dataAll) ? window.dataAll : [],
      selectedPita: window.selectedPita,
      selectedRadius: window.selectedRadius,
      selectedStatus: window.selectedStatus,
      selectedThreshold: window.selectedThreshold,
      selectedTitle: window.selectedTitle,
      scanLong: qs('scan_long'),
      scanLat: qs('scan_lat')
    };
    window.postMessage({ __rolHelper: 'res', id: ev.data.id, payload: payload }, '*');
  });
})();
