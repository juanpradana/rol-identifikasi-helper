'use strict';
/* ROL Identifikasi Helper - content script (isolated world).
 * Panel on https://rol.postel.go.id/identifikasi*:
 *  1. Analyze gridtable rows against the XLSX reference (bundled JSON or user upload).
 *  2. Dedicated comparison block for status IDENTIFIKASI LEBIH LANJUT (9).
 *  3. Bulk-select + delete only rows where the dashboard renders a delete button.
 *  4. Export CSV; diff chart response vs table response.
 *  5. "Perbarui XLSX" uploads a new master file into chrome.storage.local. */
(function () {
  var L = window.ROLH_LOGIC;
  if (!L) return;

  var DEFAULT_TOL = 0.0125; // half a 25 kHz channel
  var state = {
    ref: null,
    refSource: '',      // 'bundled' | 'uploaded'
    rows: [],           // gridtable rows
    analysis: [],       // [{row, analysis, canDelete}]
    chartDiff: null,
    gridUrl: null,
    scanId: null,
    scanLong: null,
    scanLat: null,
    busy: false,
    chartNoByKey: {},
    chartNoById: {},
    chartRows: [],
    chartCount: 0,
    chartOnlyCount: 0,
    tableOnlyByKey: {},
    selected: {},
    version: null,
    spikeByKey: {},
    spikeById: {},
    ui: {
      tol: String(DEFAULT_TOL),
      spikeWin: '0.2',
      spikeMaxWidth: '0.02',
      clientName: '',
      clientId: '',
      clientOptions: [],
      subserviceCache: {},
      tech: { service: '', subservice: '', emisi: '', equip: '' },
      techOptions: { service: [], subservice: [], emisi: [], equip: [] },
      newStatus: '',
      newSubStatus: '',
      newStatusOffAir: '',
      filters: { all: false, unregistered: true, mismatch: true, similar: true, missing_client: true, match: true, chartOnly: true, narrowOnly: false }
    }
  };

  // ---------------------------------------------------------------- page state
  function bridgeRequest() {
    return new Promise(function (resolve) {
      var id = 'r' + Date.now() + Math.random();
      var onMsg = function (ev) {
        if (ev.source !== window || !ev.data || ev.data.__rolHelper !== 'res' || ev.data.id !== id) return;
        window.removeEventListener('message', onMsg);
        resolve(ev.data.payload || {});
      };
      window.addEventListener('message', onMsg);
      window.postMessage({ __rolHelper: 'req', id: id }, '*');
      setTimeout(function () { window.removeEventListener('message', onMsg); resolve({}); }, 2000);
    });
  }

  function getRef() {
    if (state.ref) return Promise.resolve(state.ref);
    return new Promise(function (resolve) {
      chrome.runtime.sendMessage({ type: 'rolh:getReference' }, function (resp) {
        if (resp && resp.ok) {
          state.ref = resp.data;
          state.refSource = resp.source || 'bundled';
          resolve(resp.data);
        } else resolve(null);
      });
    });
  }

  function fetchJson(url) {
    return fetch(url, { credentials: 'include', headers: { 'x-requested-with': 'XMLHttpRequest' } })
      .then(function (r) { return r.json(); });
  }

  function scanIdFromUrl(url) {
    var m = /[?&]scan_id=(\d+)/.exec(url || '');
    return m ? m[1] : null;
  }

  function fetchGrid(gridUrl) {
    var sep = gridUrl.indexOf('?') === -1 ? '?' : '&';
    // jsGrid virtualizes rows; ask the endpoint for everything.
    return fetchJson(gridUrl + sep + 'pageIndex=1&pageSize=100000').then(function (j) {
      return (j && j.data) || [];
    });
  }

  function chartUrlFrom(gridUrl) {
    /* Mirror reloadDataGraph(): the chart query is scan_id + pita_frekuensi_id
     * + radius (+ freq_start/freq_end for LAINNYA). Threshold, status and the
     * column filters belong to the table channel only — including them here
     * would renumber the chart points. */
    try {
      var u = new URL(gridUrl, location.origin);
      var keep = ['scan_id', 'pita_frekuensi_id', 'radius', 'freq_start', 'freq_end'];
      var p = new URLSearchParams();
      keep.forEach(function (k) { if (u.searchParams.has(k)) p.set(k, u.searchParams.get(k)); });
      return u.pathname + '?' + p.toString();
    } catch (e) {
      return gridUrl.replace(/([?&])channel=gridtable(?=&|$)/, '$1').replace(/[?&]$/, '');
    }
  }

  /* Frequency range of the current plotter chart (freq_start/freq_end query
   * params, MHz). null when the dashboard does not scope the chart to a range
   * (some pita pass only pita_frekuensi_id). */
  function chartRange() {
    try {
      var u = new URL(state.gridUrl, location.origin);
      var a = parseFloat(u.searchParams.get('freq_start'));
      var b = parseFloat(u.searchParams.get('freq_end'));
      if (isFinite(a) && isFinite(b) && b > a) return { min: a, max: b };
    } catch (e) { /* fall through */ }
    /* Fallback: the range the chart actually drew, from its data. */
    var rows = state.chartRows || [];
    var xs = rows.map(function (r) { return parseFloat(r.x); }).filter(isFinite);
    if (xs.length) return { min: Math.min.apply(null, xs), max: Math.max.apply(null, xs) };
    return null;
  }

  function inChartRange(freq) {
    var rg = chartRange();
    if (!rg) return true; /* unscoped chart: nothing to exclude */
    var f = parseFloat(freq);
    return isFinite(f) && f >= rg.min && f <= rg.max;
  }

  // ------------------------------------------------------------------ analysis
  /* Blank input -> default tolerance; 0 is valid and means exact match only. */
  function tolerance() {
    var raw = String(state.ui.tol == null ? '' : state.ui.tol).trim();
    if (raw === '') return DEFAULT_TOL;
    var v = parseFloat(raw.replace(',', '.'));
    return isFinite(v) && v >= 0 ? v : DEFAULT_TOL;
  }

  function spikeWindow() {
    var raw = String(state.ui.spikeWin == null ? '' : state.ui.spikeWin).trim();
    var v = parseFloat(raw.replace(',', '.'));
    return isFinite(v) && v > 0 ? v : 0.2;
  }

  function spikeMaxWidth() {
    var raw = String(state.ui.spikeMaxWidth == null ? '' : state.ui.spikeMaxWidth).trim();
    var v = parseFloat(raw.replace(',', '.'));
    return isFinite(v) && v >= 0 ? v : 0.02;
  }

  function recomputeSpikes() {
    var rows = state.chartRows || [];
    state.spikeByKey = L.spikeMetrics(rows, { windowMHz: spikeWindow(), maxWidthMHz: spikeMaxWidth() });
    state.spikeById = {};
    rows.forEach(function (r) {
      var sk = L.freqKey(r);
      if (r.id != null && state.spikeByKey[sk]) state.spikeById[String(r.id)] = state.spikeByKey[sk];
    });
  }

  function analyze() {
    var refFreqs = state.ref && state.ref.freqs ? state.ref.freqs : {};
    var tol = tolerance();
    state.analysis = state.rows.map(function (row) {
      var fk = L.normFreq(row.x);
      var lk = L.lookupRef(refFreqs, fk, tol);
      var an = L.classify(row, lk);
      an.xlsxKey = lk.key;
      an.exact = lk.exact;
      var no = state.chartNoByKey[L.freqKey(row)];
      if (no == null && row.id != null && state.chartNoById) no = state.chartNoById[String(row.id)];
      var spike = state.spikeByKey[L.freqKey(row)] || (row.id != null && state.spikeById ? state.spikeById[String(row.id)] : null) || null;
      /* Rows that only exist in the chart response have no rendered delete
       * button, but the user's workflow is precisely to remove wrong
       * auto-identifications, so they stay selectable (clearly flagged). */
      var canDelete = row.fromChart ? true : L.canDelete(row);
      return { row: row, analysis: an, canDelete: canDelete, no: no == null ? null : no, spike: spike, chartOnly: !!row.fromChart };
    });
  }

  /* Frequencies that exist in the XLSX reference but were not detected in this
   * scan. They are synthetic rows: no scan_detail id, so they can be listed
   * and inspected but never deleted. */
  function referenceOnlyRows() {
    var ref = state.ref && state.ref.freqs ? state.ref.freqs : {};
    var have = {};
    state.analysis.forEach(function (a) { have[L.normFreq(a.row.x)] = 1; });
    var out = [];
    Object.keys(ref).forEach(function (freq) {
      if (have[freq]) return;
      if (!inChartRange(freq)) return; /* only frequencies in the plotted range */
      var entries = ref[freq] || [];
      var active = entries.filter(function (e) { return e && e.client && /granted/i.test(e.status || ''); });
      var pick = active[0] || entries[0] || {};
      out.push({
        row: { x: freq, y: null, id: null, nm: '', iden_id: null, iden_sub_status_id: null, fromRef: true },
        analysis: { state: 'ref_only', refClient: pick.client || '', refStatus: pick.status || '' },
        canDelete: false, no: null, spike: null, chartOnly: false, refOnly: true
      });
    });
    out.sort(function (a, b) { return parseFloat(a.row.x) - parseFloat(b.row.x); });
    return out;
  }

  function filteredAnalysis() {
    var f = state.ui.filters;
    /* "Tampilkan semua" wins over every other filter and adds reference
     * frequencies absent from the scan — both restricted to the plotted range. */
    if (f.all) {
      return state.analysis.filter(function (a) { return inChartRange(a.row.x); })
        .concat(referenceOnlyRows());
    }
    return state.analysis.filter(function (a) {
      if (a.chartOnly && !f.chartOnly) return false;
      if (f.narrowOnly && !(a.spike && a.spike.narrow)) return false;
      var st = a.analysis.state;
      if (st === 'unregistered') return f.unregistered;
      if (st === 'mismatch' || st === 'mismatch_expired') return f.mismatch;
      if (st === 'similar') return f.similar;
      if (st === 'missing_client') return f.missing_client;
      if (st === 'match') return f.match;
      return true;
    });
  }

  // ----------------------------------------------------------------------- UI
  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (k === 'text') e.textContent = v;
      else if (k === 'cls') e.className = v;
      else if (k === 'style') e.setAttribute('style', v);
      else if (k === 'on' && v && typeof v === 'object') {
        Object.keys(v).forEach(function (evt) { e.addEventListener(evt, v[evt]); });
      } else if (v !== false && v != null) e.setAttribute(k, v);
    });
    (children || []).forEach(function (c) { if (c) e.appendChild(c); });
    return e;
  }

  function showPanel(show) {
    var panel = document.getElementById('rolh-panel');
    var launcher = document.getElementById('rolh-launcher');
    if (panel) panel.style.display = show ? 'block' : 'none';
    if (launcher) launcher.style.display = show ? 'none' : 'block';
  }

  // ------------------------------------------------------------ drag the panel
  var PANEL_POS_KEY = 'rolh_panel_pos';

  function applyPanelPos(p) {
    var panel = document.getElementById('rolh-panel');
    if (!panel || !p) return;
    var w = panel.offsetWidth || 720;
    var h = panel.offsetHeight || 400;
    var x = Math.max(0, Math.min(p.x, window.innerWidth - Math.min(w, window.innerWidth)));
    var y = Math.max(0, Math.min(p.y, window.innerHeight - 40));
    panel.style.left = x + 'px';
    panel.style.top = y + 'px';
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
  }

  function savePanelPos(x, y) {
    try { chrome.storage.local.set({ rolh_panel_pos: { x: x, y: y } }); } catch (e) { /* bg unavailable */ }
  }

  function restorePanelPos() {
    try {
      chrome.storage.local.get(PANEL_POS_KEY, function (res) {
        var p = res && res[PANEL_POS_KEY];
        if (p && isFinite(p.x) && isFinite(p.y)) applyPanelPos(p);
      });
    } catch (e) { /* background unavailable */ }
  }

  function resetPanelPos() {
    var panel = document.getElementById('rolh-panel');
    if (panel) {
      panel.style.left = 'auto';
      panel.style.top = 'auto';
      panel.style.right = '12px';
      panel.style.bottom = '12px';
    }
    try { chrome.storage.local.remove(PANEL_POS_KEY); } catch (e) { /* ignore */ }
  }

  function startDrag(ev, panel) {
    if (ev.button !== 0) return;
    var target = ev.target;
    if (target && (target.tagName === 'BUTTON' || target.tagName === 'A' || target.tagName === 'INPUT' || target.tagName === 'SELECT')) return;
    ev.preventDefault();
    var rect = panel.getBoundingClientRect();
    var offX = ev.clientX - rect.left;
    var offY = ev.clientY - rect.top;
    panel.style.left = rect.left + 'px';
    panel.style.top = rect.top + 'px';
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
    panel.style.cursor = 'grabbing';

    function onMove(e) {
      var x = e.clientX - offX;
      var y = e.clientY - offY;
      x = Math.max(0, Math.min(x, window.innerWidth - 80));
      y = Math.max(0, Math.min(y, window.innerHeight - 40));
      panel.style.left = x + 'px';
      panel.style.top = y + 'px';
    }
    function onUp(e) {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      panel.style.cursor = '';
      var r = panel.getBoundingClientRect();
      savePanelPos(Math.round(r.left), Math.round(r.top));
    }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  function ensureLauncher() {
    if (document.getElementById('rolh-launcher')) return;
    var upd = state.version && state.version.update ? ' • update v' + state.version.latest : '';
    document.body.appendChild(el('button', {
      id: 'rolh-launcher',
      text: 'ROL Helper' + upd,
      style: 'position:fixed;right:12px;bottom:12px;z-index:2147483600;background:#1f6feb;color:#fff;border:0;border-radius:6px;padding:8px 12px;font:12px system-ui,sans-serif;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.35);display:none;',
      on: { click: function () { showPanel(true); } }
    }));
  }

  function btn(label, handler) {
    return el('button', {
      text: label,
      style: 'background:#1f6feb;color:#fff;border:0;border-radius:4px;padding:4px 8px;cursor:pointer;font-size:11px;',
      on: { click: handler }
    });
  }

  function refLabel() {
    if (!state.ref) return 'Memuat referensi XLSX ...';
    var d = '';
    if (state.ref.generated_at) {
      var dt = new Date(state.ref.generated_at);
      if (!isNaN(dt.getTime())) d = ' — ' + dt.toLocaleString();
    }
    var src = state.refSource === 'uploaded' ? 'XLSX upload' : 'XLSX bawaan';
    return 'Referensi: ' + src + ' (' + (state.ref.source || '-') + ') — ' +
      state.ref.freq_count + ' frekuensi unik, ' + state.ref.total_rows + ' baris' + d;
  }

  function versionBadge() {
    var v = state.version;
    if (!v || !v.update) return null;
    return el('a', {
      href: 'https://github.com/juanpradana/rol-identifikasi-helper',
      target: '_blank', rel: 'noopener noreferrer',
      text: 'Update v' + v.latest + ' tersedia (terpasang v' + v.current + ')',
      title: 'Versi extension beda dengan repository GitHub — klik untuk buka repo',
      style: 'background:#3d2c05;color:#f0b429;border:1px solid #f0b429;border-radius:10px;padding:0 8px;font-size:10px;text-decoration:none;'
    });
  }

  function render() {
    ensureLauncher();
    var panel = document.getElementById('rolh-panel');
    if (!panel) {
      panel = el('div', { id: 'rolh-panel', style: 'position:fixed;right:12px;bottom:12px;width:720px;max-height:80vh;overflow:auto;background:#111b2e;color:#e6edf7;font:12px/1.45 system-ui,sans-serif;border:1px solid #2b4a75;border-radius:8px;box-shadow:0 6px 24px rgba(0,0,0,.45);z-index:2147483600;padding:10px 12px;' });
      document.body.appendChild(panel);
      restorePanelPos();
    }
    panel.textContent = '';

    var hdr = el('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:8px;cursor:move;user-select:none;' });
    hdr.onmousedown = function (e) { startDrag(e, panel); };
    hdr.appendChild(el('div', { style: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, [
      el('strong', { text: 'ROL Identifikasi Helper' }),
      el('span', { text: '(geser)', style: 'color:#9fb7d4;font-size:10px;' }),
      versionBadge()
    ]));
    hdr.appendChild(el('button', {
      text: 'Tutup',
      style: 'background:#2b4a75;color:#fff;border:0;border-radius:4px;padding:2px 8px;cursor:pointer;',
      on: { click: function (e) { e.stopPropagation(); showPanel(false); } }
    }));
    hdr.appendChild(el('button', {
      text: '↺',
      title: 'Reset posisi ke pojok',
      style: 'background:#2b4a75;color:#fff;border:0;border-radius:4px;padding:2px 8px;cursor:pointer;',
      on: { click: function (e) { e.stopPropagation(); resetPanelPos(); } }
    }));
    panel.appendChild(hdr);

    panel.appendChild(el('div', { text: refLabel(), style: 'color:' + (state.ref ? '#9fb7d4' : '#f0b429') + ';margin-bottom:6px;' }));

    var controls = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin:8px 0;' });
    controls.appendChild(btn('Muat & Analisa', runAnalyze));
    controls.appendChild(btn('Export CSV', exportCsv));
    controls.appendChild(btn('Hapus terpilih', confirmDeleteSelected));
    controls.appendChild(btn('Hapus semua OFF AIR', confirmDeleteAllOffAir));
    controls.appendChild(btn('Perbarui XLSX', updateXlsx));
    controls.appendChild(el('button', {
      text: 'Reset ke bawaan',
      style: 'background:#6b7280;color:#fff;border:0;border-radius:4px;padding:4px 8px;cursor:pointer;font-size:11px;',
      on: { click: resetXlsx }
    }));
    panel.appendChild(controls);

    // ---- mass change client name -------------------------------------------
    var updRow = el('div', { style: 'margin-bottom:6px;display:flex;align-items:center;gap:6px;font-size:11px;flex-wrap:wrap;' });
    updRow.appendChild(el('label', { text: 'Client name baru:' }));
    updRow.appendChild(el('input', {
      id: 'rolh-client-name', type: 'text', list: 'rolh-client-list',
      placeholder: 'ketik min. 2 huruf (cari dari SIMS)',
      value: state.ui.clientName,
      style: 'flex:1;min-width:210px;background:#0b1220;color:#e6edf7;border:1px solid #2b4a75;border-radius:4px;padding:2px 6px;',
      on: {
        input: function (e) {
          state.ui.clientName = e.target.value;
          state.ui.clientId = '';
          onClientInput(e.target.value);
        }
      }
    }));
    var dl = el('datalist', { id: 'rolh-client-list' });
    (state.ui.clientOptions || []).forEach(function (o) {
      dl.appendChild(el('option', { value: o.label, 'data-id': o.id }));
    });
    updRow.appendChild(dl);
    updRow.appendChild(el('button', {
      text: 'Ganti client name terpilih',
      style: 'background:#1f6feb;color:#fff;border:0;border-radius:4px;padding:4px 8px;cursor:pointer;font-size:11px;',
      on: { click: confirmMassUpdateClient }
    }));
    updRow.appendChild(el('span', {
      id: 'rolh-client-id-label',
      text: state.ui.clientId ? ('client_id: ' + state.ui.clientId) : '',
      style: 'color:#9fb7d4;'
    }));
    panel.appendChild(updRow);

    // ---- mass edit status / sub status ------------------------------------
    var selStyle = 'background:#0b1220;color:#e6edf7;border:1px solid #2b4a75;border-radius:4px;padding:1px 4px;font-size:11px;';
    var stRow = el('div', { style: 'margin-bottom:6px;display:flex;align-items:center;gap:6px;font-size:11px;flex-wrap:wrap;' });
    stRow.appendChild(el('label', { text: 'Status baru:' }));
    var stSel = el('select', {
      id: 'rolh-new-status', style: selStyle,
      on: { change: function (e) { state.ui.newStatus = e.target.value; state.ui.newSubStatus = ''; state.ui.newStatusOffAir = ''; render(); } }
    });
    stSel.appendChild(el('option', { value: '', text: 'Pilih...' }));
    [['9', 'IDENTIFIKASI LEBIH LANJUT'], ['1', 'BERIZIN'], ['4', 'INTERNASIONAL'], ['8', 'CLEAR'], ['10', 'NOISE']].forEach(function (o) {
      stSel.appendChild(el('option', { value: o[0], text: o[1] }));
    });
    stSel.value = state.ui.newStatus || '';
    stRow.appendChild(stSel);

    var allowedSubs = L.subStatusAllowed(state.ui.newStatus || '');
    var subSel = el('select', {
      id: 'rolh-new-substatus', style: selStyle,
      on: { change: function (e) { state.ui.newSubStatus = e.target.value; state.ui.newStatusOffAir = ''; render(); } }
    });
    subSel.appendChild(el('option', { value: '', text: 'Sub status...' }));
    allowedSubs.forEach(function (k) { subSel.appendChild(el('option', { value: k, text: L.subStatusName(k) })); });
    subSel.value = allowedSubs.indexOf(state.ui.newSubStatus) >= 0 ? state.ui.newSubStatus : '';
    subSel.disabled = allowedSubs.length === 0;
    if (allowedSubs.length === 0) subSel.title = 'Status ini tidak punya sub status';
    stRow.appendChild(subSel);

    var offSel = el('select', {
      id: 'rolh-new-statusoffair', style: selStyle,
      on: { change: function (e) { state.ui.newStatusOffAir = e.target.value; } }
    });
    offSel.appendChild(el('option', { value: '', text: 'Status off air...' }));
    L.statusOffAirAllowed('3').forEach(function (k) {
      offSel.appendChild(el('option', { value: k, text: L.STATUS_OFF_AIR_NAMES[k] || k }));
    });
    offSel.value = state.ui.newStatusOffAir || '';
    offSel.disabled = state.ui.newSubStatus !== '3';
    if (offSel.disabled) offSel.title = 'Pilih sub status OFF AIR dulu';
    stRow.appendChild(offSel);

    stRow.appendChild(el('button', {
      text: 'Ganti status terpilih',
      style: 'background:#1f6feb;color:#fff;border:0;border-radius:4px;padding:4px 8px;cursor:pointer;font-size:11px;',
      on: { click: confirmMassEditStatus }
    }));
    stRow.appendChild(el('span', { text: 'BERIZIN/INTERNASIONAL tanpa sub status', style: 'color:#9fb7d4;' }));
    panel.appendChild(stRow);

    // ---- mass edit Service / Sub Service / Kelas Emisi / Kelas Stasiun ----
    var techRow = el('div', { style: 'margin-bottom:6px;display:flex;align-items:center;gap:6px;font-size:11px;flex-wrap:wrap;' });
    techRow.appendChild(el('label', { text: 'Teknis baru:' }));

    function techSelect(id, key, placeholder, opts, onChange) {
      var s = el('select', {
        id: id, style: selStyle,
        on: {
          change: function (e) {
            state.ui.tech[key] = e.target.value;
            if (key === 'service') { state.ui.tech.subservice = ''; }
            if (onChange) onChange(e.target.value);
            render();
          }
        }
      });
      s.appendChild(el('option', { value: '', text: placeholder }));
      (opts || []).forEach(function (o) {
        s.appendChild(el('option', { value: o.value, text: o.text }));
      });
      s.value = state.ui.tech[key] || '';
      return s;
    }

    var svcOpts = (state.ui.techOptions.service || []).map(function (o) { return { value: o.id, text: o.label }; });
    var svcSel = techSelect('rolh-tech-service', 'service', 'Service...', svcOpts, function (v) {
      if (v) fetchTechOptions('service', v);
    });
    techRow.appendChild(svcSel);

    var subOpts = (state.ui.techOptions.subservice || []).map(function (o) { return { value: o.id, text: o.label }; });
    var subTechSel = techSelect('rolh-tech-subservice', 'subservice', 'Sub Service...', subOpts, function (v) {
      if (v) fetchTechOptions('subservice', v);
    });
    subTechSel.disabled = !state.ui.tech.service;
    if (!state.ui.tech.service) subTechSel.title = 'Pilih Service dulu';
    techRow.appendChild(subTechSel);

    var emiOpts = (state.ui.techOptions.emisi || []).map(function (o) { return { value: o.id, text: o.label }; });
    techRow.appendChild(techSelect('rolh-tech-emisi', 'emisi', 'Kelas Emisi...', emiOpts));

    var eqOpts = (state.ui.techOptions.equip || []).map(function (o) { return { value: o.id, text: o.label }; });
    techRow.appendChild(techSelect('rolh-tech-equip', 'equip', 'Kelas Stasiun...', eqOpts));

    techRow.appendChild(el('button', {
      text: 'Ganti teknis terpilih',
      style: 'background:#1f6feb;color:#fff;border:0;border-radius:4px;padding:4px 8px;cursor:pointer;font-size:11px;',
      on: { click: confirmMassEditTech }
    }));
    techRow.appendChild(el('span', { text: 'kosong = ikut nilai asli baris', style: 'color:#9fb7d4;' }));
    panel.appendChild(techRow);

    var tolRow = el('div', { style: 'margin-bottom:6px;display:flex;align-items:center;gap:6px;' });
    tolRow.appendChild(el('label', { text: 'Toleransi match (MHz):' }));
    tolRow.appendChild(el('input', {
      id: 'rolh-tol', type: 'number', step: '0.0001', value: state.ui.tol,
      style: 'width:90px;background:#0b1220;color:#e6edf7;border:1px solid #2b4a75;border-radius:4px;padding:1px 4px;',
      on: {
        input: function (e) { state.ui.tol = e.target.value; },
        change: function () { if (state.rows.length) { analyze(); render(); } }
      }
    }));
    tolRow.appendChild(el('span', { text: '0 = exact saja, kosong = 0.0125', style: 'color:#9fb7d4;font-size:11px;' }));
    panel.appendChild(tolRow);

    var spikeRow = el('div', { style: 'margin-bottom:6px;display:flex;align-items:center;gap:6px;font-size:11px;' });
    spikeRow.appendChild(el('label', { text: 'Baseline ±(MHz):' }));
    spikeRow.appendChild(el('input', {
      id: 'rolh-spike-win', type: 'number', step: '0.01', value: state.ui.spikeWin,
      style: 'width:70px;background:#0b1220;color:#e6edf7;border:1px solid #2b4a75;border-radius:4px;padding:1px 4px;',
      on: {
        input: function (e) { state.ui.spikeWin = e.target.value; },
        change: function () { if (state.rows.length) { recomputeSpikes(); analyze(); render(); } }
      }
    }));
    spikeRow.appendChild(el('label', { text: 'lebar maks (MHz):' }));
    spikeRow.appendChild(el('input', {
      id: 'rolh-spike-max', type: 'number', step: '0.001', value: state.ui.spikeMaxWidth,
      style: 'width:70px;background:#0b1220;color:#e6edf7;border:1px solid #2b4a75;border-radius:4px;padding:1px 4px;',
      on: {
        input: function (e) { state.ui.spikeMaxWidth = e.target.value; },
        change: function () { if (state.rows.length) { recomputeSpikes(); analyze(); render(); } }
      }
    }));
    spikeRow.appendChild(el('span', { text: '≤ lebar = puncak/lembah sempit', style: 'color:#9fb7d4;' }));
    panel.appendChild(spikeRow);

    var filters = el('div', { style: 'display:flex;gap:10px;flex-wrap:wrap;margin-bottom:6px;font-size:11px;' });
    [
      ['rolh-f-all', 'all', 'semua frekuensi'],
      ['rolh-f-unreg', 'unregistered', 'tidak terdaftar'],
      ['rolh-f-mis', 'mismatch', 'client beda'],
      ['rolh-f-sim', 'similar', 'similar (salah tulis)'],
      ['rolh-f-noclient', 'missing_client', 'client kosong'],
      ['rolh-f-match', 'match', 'cocok'],
      ['rolh-f-chartonly', 'chartOnly', 'chart-only'],
      ['rolh-f-narrow', 'narrowOnly', 'puncak sempit']
    ].forEach(function (f) {
      var cb = el('input', {
        type: 'checkbox', id: f[0],
        on: { change: function (e) { state.ui.filters[f[1]] = e.target.checked; render(); } }
      });
      cb.checked = !!state.ui.filters[f[1]];
      /* While "semua frekuensi" is active the individual filters do nothing,
       * so grey them out instead of letting the user think they apply. */
      if (f[1] !== 'all' && state.ui.filters.all) cb.disabled = true;
      var lbl = el('label', {}, [cb, document.createTextNode(' ' + f[2])]);
      if (f[1] === 'all') {
        lbl.style.fontWeight = '600';
        lbl.title = 'Tampilkan seluruh baris tanpa filter apa pun';
      }
      filters.appendChild(lbl);
    });
    panel.appendChild(filters);

    // ---- Identifikasi Lebih Lanjut comparison block -----------------------
    var further = state.analysis.filter(function (a) { return String(a.row.iden_id) === '9'; });
    if (state.analysis.length) {
      var reg = further.filter(function (a) { return a.analysis.registered; }).length;
      var box = el('div', { style: 'margin-bottom:6px;padding:6px;border:1px solid #fc9505;border-radius:6px;background:#251a08;' });
      var bh = el('div', {});
      bh.innerHTML = '<b style="color:#fc9505;">Identifikasi Lebih Lanjut (status 9)</b>: ' +
        further.length + ' baris — terdaftar di XLSX: ' + reg + ', tidak terdaftar: ' + (further.length - reg);
      box.appendChild(bh);
      if (further.length) {
        var lst = el('div', { style: 'margin-top:4px;max-height:110px;overflow:auto;font-size:11px;' });
        further.slice(0, 40).forEach(function (a) {
          var color = a.analysis.state === 'match' ? '#7ee787' :
            (a.analysis.state === 'unregistered' ? '#ff7b72' : '#f0b429');
          var line = el('div', { style: 'color:' + color + ';white-space:nowrap;' });
          line.textContent = a.row.x + ' MHz (lvl ' + a.row.y + ') — ' +
            (L.subStatusName(a.row.iden_sub_status_id) || '-') + ' — ' +
            a.analysis.state + ' — XLSX: ' + (a.analysis.refClient || '-');
          lst.appendChild(line);
        });
        box.appendChild(lst);
      }
      panel.appendChild(box);
    }

    var summary = el('div', { id: 'rolh-summary', style: 'margin-bottom:6px;color:#9fb7d4;' });
    panel.appendChild(summary);

    if (state.chartDiff) {
      var d = state.chartDiff;
      var diffBox = el('div', { style: 'margin-bottom:6px;padding:6px;border:1px solid #2b4a75;border-radius:6px;background:#0b1220;' });
      diffBox.innerHTML =
        '<b>Chart vs Table</b>: chart=' + d.chartCount + ' titik, table=' + d.tableCount + ' baris; ' +
        '<span style="color:#ff7b72">hanya chart: ' + d.onlyChart.length + '</span>, ' +
        '<span style="color:#7ee787">hanya table: ' + d.onlyTable.length + '</span>' +
        ((d.onlyChart.length || d.onlyTable.length)
          ? '<div style="margin-top:4px;max-height:90px;overflow:auto;color:#f0b429;">' +
            d.onlyChart.slice(0, 30).map(function (k) { return 'chart: ' + k.replace('|', ' MHz @ ') + ' dBuV/m'; }).join('<br>') +
            (d.onlyTable.length ? '<br>' + d.onlyTable.slice(0, 30).map(function (k) { return 'table: ' + k.replace('|', ' MHz @ ') + ' dBuV/m'; }).join('<br>') : '') +
            '</div>'
          : '');
      panel.appendChild(diffBox);
    }

    var rows = filteredAnalysis();
    var techOpts = collectTechOptionsFromRows(rows);
    state.ui.techOptions.service = dedupById((state.ui.techOptions.service || []).concat(techOpts.service));
    state.ui.techOptions.subservice = dedupById((state.ui.techOptions.subservice || []).concat(techOpts.subservice));
    state.ui.techOptions.emisi = dedupById((state.ui.techOptions.emisi || []).concat(techOpts.emisi));
    state.ui.techOptions.equip = dedupById((state.ui.techOptions.equip || []).concat(techOpts.equip));
    renderTechSelects();
    if (!state.analysis.length) {
      panel.appendChild(el('div', { text: 'Belum ada data. Pilih pita + klik Filter di dashboard, lalu tekan "Muat & Analisa".', style: 'color:#9fb7d4;' }));
    } else {
      var refOnlyCount = rows.filter(function (r) { return r.refOnly; }).length;
      var tableOnlyCount = rows.filter(function (r) { return !r.refOnly && state.tableOnlyByKey && state.tableOnlyByKey[L.normFreq(r.row.x)]; }).length;
      summary.textContent = 'Baris table: ' + state.analysis.length + ' | ditampilkan: ' + rows.length +
        ' | bisa dihapus: ' + state.analysis.filter(function (r) { return r.canDelete; }).length +
        ' | OFF AIR bisa dihapus: ' + L.deletableOffAir(state.analysis).length +
        (tableOnlyCount ? ' | table-only (tidak ada di chart): ' + tableOnlyCount : '') +
        (refOnlyCount ? ' | di XLSX tapi tidak terdeteksi: ' + refOnlyCount : '');
      var selAllRow = el('div', { style: 'display:flex;gap:6px;margin-bottom:4px;align-items:center;' });
      selAllRow.appendChild(el('button', {
        text: 'Select all', style: 'background:#2b4a75;color:#fff;border:0;border-radius:4px;padding:2px 8px;cursor:pointer;font-size:11px;',
        on: { click: selectAllVisible }
      }));
      selAllRow.appendChild(el('button', {
        text: 'Unselect all', style: 'background:#2b4a75;color:#fff;border:0;border-radius:4px;padding:2px 8px;cursor:pointer;font-size:11px;',
        on: { click: unselectAllVisible }
      }));
      selAllRow.appendChild(el('span', {
        text: 'terpilih: 0',
        id: 'rolh-sel-count',
        style: 'color:#9fb7d4;font-size:11px;'
      }));
      panel.appendChild(selAllRow);

      var tbl = el('table', { style: 'width:100%;border-collapse:collapse;font-size:11px;' });
      tbl.innerHTML = '<thead><tr style="text-align:left;color:#9fb7d4;">' +
        '<th></th><th>No</th><th>Freq</th><th>Level</th><th>Status</th><th>Sub Status</th><th>Client (halaman)</th><th>Client (XLSX)</th><th>Ket</th></tr></thead>';
      var tb = el('tbody');
      rows.forEach(function (a) {
        var tr = el('tr', { style: 'border-top:1px solid #223352;' });
        var st = a.analysis.state;
        var color = st === 'match' ? '#7ee787' :
          (st === 'unregistered' ? '#ff7b72' :
            (st === 'similar' ? '#b48ef7' : '#f0b429'));
        var cbIdx = String(state.analysis.indexOf(a));
        var cb = el('input', {
          type: 'checkbox', class: 'rolh-sel', 'data-idx': cbIdx,
          on: { change: function (e) { if (e.target.checked) state.selected[cbIdx] = true; else delete state.selected[cbIdx]; updateSelCount(); } }
        });
        cb.checked = !!state.selected[cbIdx];
        if (a.refOnly) { cb.disabled = true; cb.title = 'Baris referensi XLSX (tidak ada scan_detail_id).'; }
        tr.appendChild(el('td', {}, [cb]));
        tr.appendChild(el('td', { text: a.no == null ? '-' : String(a.no), style: 'white-space:nowrap;' }));
        tr.appendChild(el('td', { text: String(a.row.x), style: 'white-space:nowrap;' }));
        tr.appendChild(el('td', { text: a.row.y == null ? '-' : String(a.row.y), style: 'white-space:nowrap;' }));
        tr.appendChild(el('td', { text: L.statusName(a.row.iden_id) || '-', style: 'white-space:nowrap;' }));
        tr.appendChild(el('td', { text: L.subStatusName(a.row.iden_sub_status_id) || '-', style: 'white-space:nowrap;' }));
        tr.appendChild(el('td', { text: String(a.row.nm || '-'), style: 'max-width:115px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }));
        var xlsxTd = el('td', { text: String(a.analysis.refClient || '-'), style: 'max-width:115px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' });
        if (st === 'similar') {
          xlsxTd.title = 'Skor similar: ' + a.analysis.similarity + ' (threshold ' + L.SIMILAR_THRESHOLD + ')';
          xlsxTd.style.color = '#b48ef7';
        }
        tr.appendChild(xlsxTd);
        var ket = (String(a.row.iden_id) === '9' ? 'ILEBIH: ' : '') + st;
        if (st === 'similar') ket += ' (' + a.analysis.similarity + ')';
        if (a.chartOnly) ket = 'chart-only' + (ket ? ' ' + ket : '');
        if (!a.canDelete) ket += ' (no-del)';
        if (a.row.fromChart) {
          color = '#38bdf8';
          tr.style.background = 'rgba(56,189,248,0.08)';
        }
        if (a.refOnly) {
          ket = 'ref-only (tidak terdeteksi di scan)';
          color = '#8b949e';
          tr.style.background = 'rgba(139,148,158,0.08)';
        }
        if (!a.refOnly && state.tableOnlyByKey && state.tableOnlyByKey[L.normFreq(a.row.x)]) {
          ket = 'table-only (tidak ada di chart)' + (ket ? ' — ' + ket : '');
          color = '#ffa657';
          tr.style.background = 'rgba(255,166,87,0.08)';
        }
        tr.title = '';
        tr.appendChild(el('td', { text: ket, style: 'color:' + color + ';white-space:nowrap;' }));
        tb.appendChild(tr);
      });
      tbl.appendChild(tb);
      panel.appendChild(tbl);
    }
    panel.appendChild(el('div', {
      style: 'margin-top:8px;padding-top:6px;border-top:1px solid #223352;font-size:11px;color:#9fb7d4;display:flex;justify-content:space-between;gap:8px;'
    }, [
      el('span', { text: 'Dibuat oleh' }),
      el('a', {
        href: 'https://github.com/juanpradana',
        target: '_blank',
        rel: 'noopener noreferrer',
        text: 'github.com/juanpradana',
        style: 'color:#58a6ff;text-decoration:none;'
      })
    ]));
    panel.style.display = 'block';
    var launcher = document.getElementById('rolh-launcher');
    if (launcher) launcher.style.display = 'none';
  }

  // -------------------------------------------------------------------- actions
  function setLoading(on, label) {
    var old = document.getElementById('rolh-loading');
    if (on && !old) {
      old = el('div', {
        id: 'rolh-loading',
        style: 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(2,6,23,.55);z-index:2147483647;'
      });
      old.appendChild(el('div', {
        style: 'display:flex;flex-direction:column;align-items:center;gap:10px;color:#e6edf7;font:13px system-ui,sans-serif;background:#111b2e;border:1px solid #2b4a75;border-radius:10px;padding:18px 28px;'
      }, [
        el('div', { style: 'width:30px;height:30px;border:3px solid #2b4a75;border-top-color:#1f6feb;border-radius:50%;animation:rolh-spin .8s linear infinite;' }),
        el('span', { text: label || 'Memproses...' })
      ]));
      var st = el('style', { text: '@keyframes rolh-spin { to { transform: rotate(360deg); } }' });
      document.head.appendChild(st);
      document.body.appendChild(old);
    } else if (!on && old) {
      old.remove();
    }
  }

  function runAnalyze() {
    if (state.busy) return;
    state.busy = true;
    setLoading(true, 'Muat & Analisa...');
    render();
    Promise.resolve().then(getRef).then(function (ref) {
      if (!ref) throw new Error('reference XLSX tidak bisa dibaca');
      return bridgeRequest();
    }).then(function (page) {
      var gridUrl = page.gridUrl;
      if (!gridUrl) throw new Error('URL gridtable belum terdeteksi. Klik Filter pita di dashboard dulu.');
      state.gridUrl = gridUrl;
      state.scanId = scanIdFromUrl(gridUrl);
      state.scanLong = page.scanLong || null;
      state.scanLat = page.scanLat || null;
      return fetchGrid(gridUrl).then(function (rows) {
        state.rows = rows;
        // chart numbering must exist before analyze()
        return fetchJson(chartUrlFrom(gridUrl)).then(function (chartResp) {
          var chartRows = (chartResp && chartResp.data) || [];
          /* reloadDataGraph only labels points with marker==1 that also match
           * the active status filter (if any). */
          var statusFilter = page.selectedStatus || '';
          var chartEligible = chartRows.filter(function (r) {
            return Number(r.marker) === 1 && (!statusFilter || String(r.iden_id) === String(statusFilter));
          });
          var count = L.numberChartRows(chartEligible);
          state.chartNoByKey = {};
          state.chartNoById = {};
          chartEligible.forEach(function (r) {
            if (r.__no == null) return;
            state.chartNoByKey[L.freqKey(r)] = r.__no;
            if (r.id != null) state.chartNoById[String(r.id)] = r.__no;
          });
          state.chartCount = count;
          state.chartDiff = L.diffChartTable(chartEligible, rows);
          /* Real occupancy in the table that the plotter never drew. */
          state.tableOnlyByKey = L.tableOnlyFreqs(chartEligible, rows);
          /* Keep the full trace: the spike window/width inputs recompute
           * narrow-peak metrics without re-fetching. */
          state.chartRows = chartRows;
          /* Narrow spike/valley metrics over the full trace (not only markers),
           * so the baseline is the real local noise floor. */
          state.spikeByKey = L.spikeMetrics(chartRows, {
            windowMHz: spikeWindow(),
            maxWidthMHz: spikeMaxWidth()
          });
          /* Same metric keyed by scan_detail id: grid rows may carry a rounded
           * level, so their freqKey won't match the chart point. */
          state.spikeById = {};
          chartRows.forEach(function (r) {
            var sk = L.freqKey(r);
            if (r.id != null && state.spikeByKey[sk]) state.spikeById[String(r.id)] = state.spikeByKey[sk];
          });
          /* The dashboard table omits some auto-identified markers; merge them
           * in so they can be inspected and removed here. */
          var extra = L.chartOnlyRows(chartEligible, rows);
          state.rows = rows.concat(extra);
          state.chartOnlyCount = extra.length;
        }, function () {
          state.chartNoByKey = {};
          state.spikeByKey = {};
          state.tableOnlyByKey = {};
          state.chartRows = [];
          state.chartCount = 0;
          state.chartOnlyCount = 0;
          state.chartDiff = null;
        }).then(function () { analyze(); });
      });
    }).catch(function (e) {
      alert('ROL Helper: ' + e.message);
    }).then(function () {
      state.busy = false;
      setLoading(false);
      render();
    });
  }

  function updateXlsx() {
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = '.xlsx,.xls,.csv';
    input.onchange = function () {
      var f = input.files && input.files[0];
      if (!f) return;
      var reader = new FileReader();
      setLoading(true, 'Membaca XLSX...');
      reader.onload = function () {
        try {
          var wb = XLSX.read(new Uint8Array(reader.result), { type: 'array' });
          var ref = L.buildReference(wb);
          ref.source = f.name;
          ref.generated_at = new Date().toISOString();
          chrome.runtime.sendMessage({ type: 'rolh:setReference', data: ref }, function (resp) {
            if (!resp || !resp.ok) { alert('Gagal menyimpan XLSX ke storage: ' + ((resp && resp.error) || 'unknown')); return; }
            state.ref = ref;
            state.refSource = 'uploaded';
            if (state.rows.length) analyze();
            render();
            alert('XLSX diperbarui: ' + ref.freq_count + ' frekuensi unik dari ' + ref.total_rows + ' baris.');
          });
        } catch (e) {
          alert('Gagal membaca XLSX: ' + e.message);
        }
      };
      reader.readAsArrayBuffer(f);
    };
    input.click();
  }

  function resetXlsx() {
    if (!confirm('Kembali ke XLSX bawaan (reference-freq.json)?')) return;
    chrome.runtime.sendMessage({ type: 'rolh:clearReference' }, function () {
      state.ref = null;
      state.refSource = '';
      getRef().then(function () {
        if (state.rows.length) analyze();
        render();
      });
    });
  }

  function selectAllVisible() {
    document.querySelectorAll('.rolh-sel').forEach(function (cb) {
      if (cb.disabled) return;
      cb.checked = true;
      state.selected[cb.getAttribute('data-idx')] = true;
    });
    updateSelCount();
  }
  function unselectAllVisible() {
    document.querySelectorAll('.rolh-sel').forEach(function (cb) { cb.checked = false; });
    state.selected = {};
    updateSelCount();
  }
  function updateSelCount() {
    var n = document.querySelectorAll('.rolh-sel:checked').length;
    var elc = document.getElementById('rolh-sel-count');
    if (elc) elc.textContent = 'terpilih: ' + n;
  }

  function selectedRows() {
    var out = [];
    document.querySelectorAll('.rolh-sel:checked').forEach(function (cb) {
      var a = state.analysis[Number(cb.getAttribute('data-idx'))];
      if (a && a.canDelete) out.push(a);
    });
    return out;
  }

  /* Any checked scan row (used by mass update client — not limited to rows
   * that show a delete button). */
  function selectedAnyRows() {
    var out = [];
    document.querySelectorAll('.rolh-sel:checked').forEach(function (cb) {
      var a = state.analysis[Number(cb.getAttribute('data-idx'))];
      if (a && !a.refOnly && a.row && a.row.id != null) out.push(a);
    });
    return out;
  }

  function exportCsv() {
    if (!state.analysis.length) { alert('Belum ada hasil analisa.'); return; }
    /* Scan rows + XLSX frequencies that were never detected in this scan
     * (state 'ref_only'), so the CSV is a complete coverage report. */
    var allRows = state.analysis.concat(referenceOnlyRows());
    var csv = L.buildCsv(allRows.map(function (a) {
      return { no: a.no, x: a.row.x, y: a.row.y, iden_id: a.row.iden_id, iden_sub_status_id: a.row.iden_sub_status_id, nm: a.row.nm, analysis: a.analysis, canDelete: a.canDelete, id: a.row.id };
    }));
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'rol-identifikasi-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  }

  // ---------------------------------------------------- client lookup & update
  function selectedLabelId() {
    var v = String(state.ui.clientName || '').trim();
    if (!v) return { label: '', id: null };
    var hit = (state.ui.clientOptions || []).find(function (o) { return o.label === v; });
    if (hit) return { label: hit.label, id: hit.id };
    return { label: v, id: null };
  }

  var clientDebounce = null;
  function onClientInput(v) {
    clearTimeout(clientDebounce);
    if (!v || String(v).trim().length < 2) return;
    clientDebounce = setTimeout(function () { fetchClientOptions(v); }, 350);
  }

  function fetchClientOptions(q) {
    var url = '/api/identifikasi/listclient?q=' + encodeURIComponent(q);
    fetchJson(url).then(function (j) {
      var data = (j && j.data) || j || [];
      if (!Array.isArray(data)) data = [];
      state.ui.clientOptions = data.slice(0, 20).map(function (d) {
        var id = d.id != null ? d.id : (d.client_id != null ? d.client_id : (d.sims_client_id != null ? d.sims_client_id : ''));
        var label = d.value || d.label || d.client_name || d.name || d.nm || '';
        return { id: id, label: label };
      }).filter(function (o) { return o.label; });
      var lbl = document.getElementById('rolh-client-id-label');
      if (lbl) lbl.textContent = state.ui.clientId ? ('client_id: ' + state.ui.clientId) : '';
      render();
    }).catch(function () { /* endpoint may not exist; manual input still works */ });
  }

  function fetchSubserviceName(serviceId, subserviceId) {
    var key = String(serviceId) + '|' + String(subserviceId);
    if (state.ui.subserviceCache[key] != null) return Promise.resolve(state.ui.subserviceCache[key]);
    return fetchJson('/api/identifikasi/subservice?sims_service_id=' + encodeURIComponent(serviceId))
      .then(function (j) {
        var data = (j && j.data) || [];
        var hit = data.find(function (d) { return String(d.sims_subservice_id) === String(subserviceId); });
        var name = hit ? hit.sims_subservice_name : '';
        state.ui.subserviceCache[key] = name;
        return name;
      }).catch(function () { return ''; });
  }

  function confirmMassUpdateClient() {
    if (state.busy) { alert('Proses lain masih berjalan.'); return; }
    var sel = selectedAnyRows();
    if (!sel.length) { alert('Pilih minimal satu baris dulu (checkbox).'); return; }
    if (!state.scanId) { alert('scan_id tidak terdeteksi.'); return; }
    var pick = selectedLabelId();
    if (!pick.label) { alert('Isi dulu Client name baru.'); return; }
    var list = sel.slice(0, 10).map(function (a) {
      return a.row.x + ' MHz (id ' + a.row.id + ')' + (a.row.nm ? ' — ' + a.row.nm : '');
    }).join('\n');
    var idInfo = pick.id != null && pick.id !== '' ? ('client_id: ' + pick.id) : 'client_id: diambil dari sims_client_id tiap baris';
    if (!confirm('Ganti Client Name menjadi:\n\n' + pick.label + '\n(' + idInfo + ')\n\npada ' + sel.length + ' baris:\n\n' + list +
      (sel.length > 10 ? '\n...' : '') + '\n\nField identifikasi lain (freq, level, status, emisi, service, dsb.) tetap dipertahankan dari nilai asli baris.')) return;
    massUpdateClient(sel, pick);
  }

  function optText(selId, val) {
    try {
      var selEl = document.getElementById(selId);
      if (!selEl || val == null) return '';
      var opt = selEl.querySelector('option[value="' + String(val).replace(/"/g, '\\"') + '"]');
      return opt ? opt.textContent.trim() : '';
    } catch (e) { return ''; }
  }

  /* Base payload opts for a row (names resolved from the dashboard's own
   * selects / subservice API so a partial update never blanks them out). */
  function rowUpdateOpts(row) {
    var svcId = row.sims_service_id != null ? row.sims_service_id : row.service;
    var subId = row.sims_subservice_id != null ? row.sims_subservice_id : row.subservice;
    return fetchSubserviceName(svcId, subId).then(function (subName) {
      return {
        scanId: state.scanId,
        long: state.scanLong,
        lat: state.scanLat,
        clientName: row.nm != null ? row.nm : '',
        emisiname: optText('emisi', row.sims_emisi_class_id != null ? row.sims_emisi_class_id : row.emisi),
        equipname: optText('equip', row.sims_equip_type_id != null ? row.sims_equip_type_id : row.equip),
        servicename: optText('service', svcId),
        subservicename: subName
      };
    });
  }

  /* Shared driver for mass updates (client name, status, sub status). */
  function runMassUpdate(sel, optsFor, label) {
    state.busy = true;
    setLoading(true, label);
    var done = 0, failed = [];
    var chain = Promise.resolve();
    sel.forEach(function (a) {
      chain = chain.then(function () {
        return rowUpdateOpts(a.row).then(function (base) {
          var opts = Object.assign({}, base, optsFor(a));
          return fetch('/api/identifikasi/marker', {
            method: 'POST', credentials: 'include',
            headers: {
              'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
              'x-requested-with': 'XMLHttpRequest'
            },
            body: L.buildUpdateBody(a.row, opts)
          }).then(function (r) {
            if (r.status === 200) done++; else failed.push(a.row.x + ' (HTTP ' + r.status + ')');
          }).catch(function () { failed.push(a.row.x + ' (network)'); });
        });
      });
    });
    chain.then(function () {
      setLoading(false);
      alert('Update selesai. Berhasil: ' + done + ', gagal: ' + failed.length +
        (failed.length ? '\n' + failed.join('\n') : ''));
      state.busy = false;
      var filterBtn = document.getElementById('button-filter');
      if (filterBtn) filterBtn.click(); else window.location.reload();
      setTimeout(function () { runAnalyze(); }, 1500);
    });
  }

  function massUpdateClient(sel, pick) {
    runMassUpdate(sel, function () {
      return {
        clientName: pick.label,
        clientId: (pick.id != null && pick.id !== '') ? pick.id : null
      };
    }, 'Update client name...');
  }

  /* Status/sub-status edit resolved against the dashboard's own rules. */
  function massUpdateStatus(sel, st) {
    runMassUpdate(sel, function () {
      return { status: st.status, subStatus: st.subStatus, statusOffair: st.statusOffair };
    }, 'Update status (' + sel.length + ' baris)...');
  }

  function confirmMassEditStatus() {
    if (state.busy) { alert('Proses lain masih berjalan.'); return; }
    var sel = selectedAnyRows();
    if (!sel.length) { alert('Pilih minimal satu baris dulu (checkbox).'); return; }
    if (!state.scanId) { alert('scan_id tidak terdeteksi.'); return; }
    var st = state.ui.newStatus;
    if (!st) { alert('Pilih Status baru dulu.'); return; }

    var allowed = L.subStatusAllowed(st);
    var sub = allowed.indexOf(state.ui.newSubStatus) >= 0 ? state.ui.newSubStatus : '';
    var offair = '';
    if (sub === '3') {
      var allowedOff = L.statusOffAirAllowed('3');
      offair = allowedOff.indexOf(state.ui.newStatusOffAir) >= 0 ? state.ui.newStatusOffAir : '';
      if (!offair) { alert('Status OFF AIR butuh pilihan Status Off Air.'); return; }
    }

    var label = L.statusName(st) + (sub ? ' / ' + L.subStatusName(sub) : '') +
      (offair ? ' / ' + (L.STATUS_OFF_AIR_NAMES[offair] || offair) : '');
    var list = sel.slice(0, 10).map(function (a) {
      return a.row.x + ' MHz (id ' + a.row.id + ')';
    }).join('\n');
    var note = (st === '1' || st === '4')
      ? '\n\n(BERIZIN / INTERNASIONAL tidak punya sub status — sub_status dikosongkan)'
      : '';
    if (!confirm('Ganti Status/Sub Status ' + sel.length + ' baris menjadi:\n\n' + label + note +
      '\n\n' + list + (sel.length > 10 ? '\n...' : ''))) return;
    massUpdateStatus(sel, { status: st, subStatus: sub, statusOffair: offair });
  }

  /* ---------- mass edit Service / Sub Service / Kelas Emisi / Kelas Stasiun ---------- */
  var techDebounce = null;
  function fetchTechOptions(kind, id) {
    clearTimeout(techDebounce);
    techDebounce = setTimeout(function () {
      if (kind === 'service' && id) {
        fetchJson('/api/identifikasi/subservice?sims_service_id=' + encodeURIComponent(id))
          .then(function (j) {
            var data = (j && j.data) || [];
            var opts = data.map(function (d) {
              var nm = d.sims_subservice_name || '';
              return { id: d.sims_subservice_id, label: nm || ('#' + d.sims_subservice_id), name: nm };
            }).filter(function (o) { return o.label; });
            var extra = collectTechOptionsFromRows(filteredAnalysis()).subservice;
            opts = dedupById(opts.concat(extra));
            state.ui.techOptions.subservice = opts;
            var sel = document.getElementById('rolh-tech-subservice');
            if (sel) { sel.disabled = false; renderTechSelects(); }
          }).catch(function () { /* subservice list may be unavailable */ });
      } else if (kind === 'subservice' && id) {
        fetchJson('/api/identifikasi/emisiequip?sims_subservice_id=' + encodeURIComponent(id))
          .then(function (j) {
            var d = j && j.data ? j.data : {};
            var em = (d.emisi || []).map(function (e) {
              var nm = e.emisi_name_sims || '';
              return { id: e.emisi_id, label: nm || ('#' + e.emisi_id), name: nm };
            });
            var eq = (d.equip || []).map(function (e) {
              var nm = e.equip_name_sims || '';
              return { id: e.equip_id, label: nm || ('#' + e.equip_id), name: nm };
            });
            var extra = collectTechOptionsFromRows(filteredAnalysis());
            em = dedupById(em.concat(extra.emisi));
            eq = dedupById(eq.concat(extra.equip));
            state.ui.techOptions.emisi = em;
            state.ui.techOptions.equip = eq;
            renderTechSelects();
          }).catch(function () { /* emisi/equip list may be unavailable */ });
      }
    }, 350);
  }

  function dedupById(arr) {
    var seen = {}, out = [];
    arr.forEach(function (o) {
      if (o && o.id != null && !seen[String(o.id)]) { seen[String(o.id)] = 1; out.push(o); }
    });
    return out;
  }

  function collectTechOptionsFromRows(rows) {
    var out = { service: [], subservice: [], emisi: [], equip: [] };
    var seenS = {}, seenSub = {}, seenE = {}, seenQ = {};
    rows.forEach(function (a) {
      var r = a.row;
      var svcId = r.sims_service_id != null ? r.sims_service_id : r.service;
      var svcName = (r.servicename && String(r.servicename).trim()) || optText('service', svcId) || '';
      if (svcId && !seenS[String(svcId)]) { seenS[String(svcId)] = 1; out.service.push({ id: svcId, label: svcName || ('#' + svcId), name: svcName }); }
      var subId = r.sims_subservice_id != null ? r.sims_subservice_id : r.subservice;
      var subName = (r.subservicename && String(r.subservicename).trim()) || optText('subservice', subId) || '';
      if (subId && !seenSub[String(subId)]) { seenSub[String(subId)] = 1; out.subservice.push({ id: subId, label: subName || ('#' + subId), name: subName }); }
      var eid = r.sims_emisi_class_id != null ? r.sims_emisi_class_id : r.emisi;
      var eName = (r.emisiname && String(r.emisiname).trim()) || optText('emisi', eid) || '';
      if (eid && !seenE[String(eid)]) { seenE[String(eid)] = 1; out.emisi.push({ id: eid, label: eName || ('#' + eid), name: eName }); }
      var qid = r.sims_equip_type_id != null ? r.sims_equip_type_id : r.equip;
      var qName = (r.equipname && String(r.equipname).trim()) || optText('equip', qid) || '';
      if (qid && !seenQ[String(qid)]) { seenQ[String(qid)] = 1; out.equip.push({ id: qid, label: qName || ('#' + qid), name: qName }); }
    });
    return out;
  }

  function renderTechSelects() {
    var svcSel = document.getElementById('rolh-tech-service');
    if (svcSel) {
      var curSvc = svcSel.value;
      svcSel.innerHTML = '<option value="">Service...</option>';
      (state.ui.techOptions.service || []).forEach(function (o) {
        svcSel.appendChild(el('option', { value: o.id, text: o.label, selected: o.id === curSvc ? '' : null }));
      });
      svcSel.value = curSvc;
    }
    var subSel = document.getElementById('rolh-tech-subservice');
    var emiSel = document.getElementById('rolh-tech-emisi');
    var eqSel = document.getElementById('rolh-tech-equip');
    if (!subSel || !emiSel || !eqSel) return;
    var curSub = subSel.value, curEmi = emiSel.value, curEq = eqSel.value;
    subSel.innerHTML = '<option value="">Sub Service...</option>';
    (state.ui.techOptions.subservice || []).forEach(function (o) {
      subSel.appendChild(el('option', { value: o.id, text: o.label, selected: o.id === curSub ? '' : null }));
    });
    emiSel.innerHTML = '<option value="">Kelas Emisi...</option>';
    (state.ui.techOptions.emisi || []).forEach(function (o) {
      emiSel.appendChild(el('option', { value: o.id, text: o.label, selected: o.id === curEmi ? '' : null }));
    });
    eqSel.innerHTML = '<option value="">Kelas Stasiun...</option>';
    (state.ui.techOptions.equip || []).forEach(function (o) {
      eqSel.appendChild(el('option', { value: o.id, text: o.label, selected: o.id === curEq ? '' : null }));
    });
    subSel.disabled = !state.ui.tech.service;
    if (!state.ui.tech.service) subSel.title = 'Pilih Service dulu';
  }

  function confirmMassEditTech() {
    if (state.busy) { alert('Proses lain masih berjalan.'); return; }
    var sel = selectedAnyRows();
    if (!sel.length) { alert('Pilih minimal satu baris dulu (checkbox).'); return; }
    if (!state.scanId) { alert('scan_id tidak terdeteksi.'); return; }
    var t = state.ui.tech;
    if (!t.service && !t.subservice && !t.emisi && !t.equip) {
      alert('Pilih paling tidak satu field teknis baru.'); return;
    }
    var list = sel.slice(0, 10).map(function (a) {
      return a.row.x + ' MHz (id ' + a.row.id + ')';
    }).join('\n');
    var fields = [];
    if (t.service) fields.push('Service: ' + t.service);
    if (t.subservice) fields.push('Sub Service: ' + t.subservice);
    if (t.emisi) fields.push('Kelas Emisi: ' + t.emisi);
    if (t.equip) fields.push('Kelas Stasiun: ' + t.equip);
    if (!confirm('Ganti ' + fields.join(', ') + ' pada ' + sel.length + ' baris:\n\n' + list +
      (sel.length > 10 ? '\n...' : '') + '\n\nField lain (client, status, dsb.) tetap dipertahankan.')) return;
    /* Service diganti tanpa memilih Sub Service baru -> sub service lama
     * dikosongkan (sub service lama belum tentu valid untuk service baru). */
    var clearSub = !!t.service && !t.subservice;
    runMassUpdate(sel, function () {
      return {
        service: t.service || null,
        subservice: clearSub ? '' : (t.subservice || null),
        emisi: t.emisi || null,
        equip: t.equip || null,
        servicename: t.service ? (findLabel(state.ui.techOptions.service, t.service) || '') : null,
        subservicename: clearSub ? '' : (t.subservice ? (findLabel(state.ui.techOptions.subservice, t.subservice) || '') : null),
        emisiname: t.emisi ? (findLabel(state.ui.techOptions.emisi, t.emisi) || '') : null,
        equipname: t.equip ? (findLabel(state.ui.techOptions.equip, t.equip) || '') : null
      };
    }, 'Update teknis (' + sel.length + ' baris)...');
  }

  /* Real name of the selected option (never the '#' placeholder label). */
  function findLabel(opts, id) {
    var hit = (opts || []).find(function (o) { return String(o.id) === String(id); });
    return hit ? (hit.name || '') : '';
  }

  function confirmDeleteAllOffAir() {
    if (!state.analysis.length) { alert('Belum ada hasil analisa. Jalankan "Muat & Analisa" dulu.'); return; }
    var targets = L.deletableOffAir(state.analysis);
    var allOffAir = state.analysis.filter(function (a) { return L.isOffAir(a.row); });
    if (!targets.length) {
      alert('Tidak ada baris OFF AIR yang bisa dihapus (total OFF AIR: ' + allOffAir.length +
        ', semuanya tanpa tombol delete / auto-identifikasi).');
      return;
    }
    var skipped = allOffAir.length - targets.length;
    var list = targets.slice(0, 15).map(function (a) { return a.row.x + ' MHz (id ' + a.row.id + ')'; }).join('\n');
    if (!confirm('Hapus SEMUA ' + targets.length + ' marker OFF AIR yang bisa dihapus?' +
      (skipped ? '\n(' + skipped + ' baris OFF AIR lain dilewati karena tidak punya tombol delete)' : '') +
      '\n\n' + list + (targets.length > 15 ? '\n...' : '') +
      '\n\nAksi ini memanggil endpoint delete dashboard yang sama.')) return;
    deleteRows(targets, 'Menghapus semua OFF AIR...');
  }

  function deleteRows(sel, label) {
    if (state.busy) { alert('Proses lain masih berjalan.'); return; }
    if (!state.scanId) { alert('scan_id tidak terdeteksi.'); return; }
    state.busy = true;
    setLoading(true, label || 'Menghapus...');

    var done = 0, failed = [];
    var chain = Promise.resolve();
    sel.forEach(function (a) {
      chain = chain.then(function () {
        var url = '/api/identifikasi/marker?type=DEL&scan_detail_id=' + encodeURIComponent(a.row.id) + '&scan_id=' + encodeURIComponent(state.scanId);
        return fetch(url, { method: 'DELETE', credentials: 'include', headers: { 'x-requested-with': 'XMLHttpRequest' } })
          .then(function (r) { if (r.status === 200) done++; else failed.push(a.row.x + ' (HTTP ' + r.status + ')'); })
          .catch(function () { failed.push(a.row.x + ' (network)'); });
      });
    });
    chain.then(function () {
      setLoading(false);
      alert('Hapus selesai. Berhasil: ' + done + ', gagal: ' + failed.length + (failed.length ? '\n' + failed.join('\n') : ''));
      state.busy = false;
      var filterBtn = document.getElementById('button-filter');
      if (filterBtn) filterBtn.click(); else window.location.reload();
      setTimeout(function () { runAnalyze(); }, 1500);
    });
  }

  function confirmDeleteSelected() {
    var sel = selectedRows();
    if (!sel.length) { alert('Pilih minimal satu baris yang bisa dihapus.'); return; }
    if (!state.scanId) { alert('scan_id tidak terdeteksi.'); return; }
    var list = sel.slice(0, 10).map(function (a) { return a.row.x + ' MHz (id ' + a.row.id + ')'; }).join('\n');
    if (!confirm('Hapus ' + sel.length + ' marker dari dashboard?\n\n' + list + (sel.length > 10 ? '\n...' : '') + '\n\nAksi ini memanggil endpoint delete dashboard yang sama.')) return;
    deleteRows(sel, 'Menghapus ' + sel.length + ' marker...');
  }

  // ------------------------------------------------------------------- startup
  function checkVersion() {
    try {
      chrome.runtime.sendMessage({ type: 'rolh:checkVersion' }, function (resp) {
        if (!resp || !resp.ok) return;
        state.version = resp;
        var l = document.getElementById('rolh-launcher');
        if (l) l.textContent = 'ROL Helper' + (resp.update ? ' • update v' + resp.latest : '');
        try { render(); } catch (e) { /* ignore */ }
      });
    } catch (e) { /* background unavailable */ }
  }

  function start() {
    if (!document.getElementById('gridPerangkat')) return;
    getRef().then(function () { render(); });
    checkVersion();
  }

  var tries = 0;
  (function waitForGrid() {
    tries++;
    if (document.getElementById('gridPerangkat')) { start(); return; }
    if (tries < 60) setTimeout(waitForGrid, 1000);
  })();
})();
