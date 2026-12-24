'use strict';
/* Serves the XLSX reference model to content scripts.
 * Priority: uploaded copy in chrome.storage.local, then bundled reference-freq.json. */
chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg) return;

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
