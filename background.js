'use strict';
/* Serves the XLSX reference model to content scripts.
 * Priority: uploaded copy in chrome.storage.local, then bundled reference-freq.json. */
var VERSION_URL = 'https://raw.githubusercontent.com/juanpradana/rol-identifikasi-helper/main/manifest.json';
var VERSION_CACHE_MS = 6 * 60 * 60 * 1000;

/* Numeric dotted-version compare: >0 when a is newer than b. */
function cmpVersion(a, b) {
  var pa = String(a || '').split('.').map(function (n) { return parseInt(n, 10) || 0; });
  var pb = String(b || '').split('.').map(function (n) { return parseInt(n, 10) || 0; });
  var len = Math.max(pa.length, pb.length);
  for (var i = 0; i < len; i++) {
    var x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

function respondVersion(latest, cached) {
  var current = chrome.runtime.getManifest().version;
  return {
    ok: true,
    current: current,
    latest: latest || '',
    update: latest ? cmpVersion(latest, current) > 0 : false,
    cached: !!cached
  };
}

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg) return;

  if (msg.type === 'rolh:checkVersion') {
    chrome.storage.local.get('rolh_version_check', function (res) {
      var c = res && res.rolh_version_check;
      if (c && c.ts && (Date.now() - c.ts) < VERSION_CACHE_MS && c.latest) {
        sendResponse(respondVersion(c.latest, true));
        return;
      }
      fetch(VERSION_URL, { cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          var latest = j && j.version ? String(j.version) : '';
          chrome.storage.local.set({ rolh_version_check: { ts: Date.now(), latest: latest } });
          sendResponse(respondVersion(latest, false));
        })
        .catch(function (err) { sendResponse({ ok: false, error: String(err) }); });
    });
    return true;
  }

  if (msg.type === 'rolh:getReference') {
    chrome.storage.local.get('rolh_reference', function (res) {
      if (!chrome.runtime.lastError && res && res.rolh_reference && res.rolh_reference.freqs) {
        sendResponse({ ok: true, data: res.rolh_reference, source: 'uploaded' });
        return;
      }
      fetch(chrome.runtime.getURL('reference-freq.json'))
        .then(function (r) { return r.json(); })
        .then(function (data) { sendResponse({ ok: true, data: data, source: 'bundled' }); })
        .catch(function (err) { sendResponse({ ok: false, error: String(err) }); });
    });
    return true;
  }

  if (msg.type === 'rolh:setReference') {
    chrome.storage.local.set({ rolh_reference: msg.data }, function () {
      sendResponse({ ok: !chrome.runtime.lastError, error: chrome.runtime.lastError ? chrome.runtime.lastError.message : null });
    });
    return true;
  }

  if (msg.type === 'rolh:clearReference') {
    chrome.storage.local.remove('rolh_reference', function () {
      sendResponse({ ok: true });
    });
    return true;
  }
});
