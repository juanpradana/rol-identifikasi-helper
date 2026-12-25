/* Pure logic for ROL Identifikasi Helper.
 * Loaded before content.js in the same isolated world; require-able from Node tests. */
(function (root) {
  'use strict';

  function normFreq(v) {
    var f = parseFloat(String(v == null ? '' : v).replace(',', '.'));
    if (!isFinite(f) || f <= 0) return null;
    return f.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  }

  /* Delete button rule mirrored from the dashboard's jsGrid itemTemplate:
   * control (edit+delete) only when is_editable == 1; inside broadcast bands
   * (87.5-108 and 478-806) the delete button is dropped unless sims_is_extra == 1. */
  function canDelete(item) {
    if (!item) return false;
    if (Number(item.is_editable) !== 1) return false;
    if (item.is_deleted === true || item.is_deleted === 1 || item.is_deleted === '1') return false;
    var x = parseFloat(item.x);
    var broadcast = (x >= 87.5 && x <= 108) || (x >= 478 && x <= 806);
    if (broadcast && Number(item.sims_is_extra) !== 1) return false;
    return true;
  }

  /* Status / sub-status labels copied from the dashboard's own selects. */
  var STATUS_NAMES = {
    '1': 'BERIZIN',
    '4': 'INTERNASIONAL',
    '8': 'CLEAR',
    '9': 'IDENTIFIKASI LEBIH LANJUT',
    '10': 'NOISE'
  };
  var SUB_STATUS_NAMES = {
    '2': 'TANPA IZIN',
    '3': 'OFF AIR',
    '5': 'BELUM DIKETAHUI',
    '6': 'TIDAK SESUAI ISR',
    '7': 'KADALUARSA',
    '11': 'TIDAK SESUAI PARAMETER TEKNIS'
  };

  function statusName(v) { return v == null || v === '' ? '' : (STATUS_NAMES[String(v)] || '(' + String(v) + ')'); }
  function subStatusName(v) { return v == null || v === '' ? '' : (SUB_STATUS_NAMES[String(v)] || '(' + String(v) + ')'); }

  function nearestRef(refFreqs, freqStr, tol) {
    if (tol == null || tol <= 0) return null; // 0 = exact match only
    var f = parseFloat(freqStr);
    var best = null, bestD = Infinity;
    for (var k in refFreqs) {
      if (!Object.prototype.hasOwnProperty.call(refFreqs, k)) continue;
      var d = Math.abs(parseFloat(k) - f);
      if (d < bestD) { bestD = d; best = k; }
    }
    return best !== null && bestD <= tol ? best : null;
  }

  function lookupRef(refFreqs, freqStr, tol) {
    if (!refFreqs || !freqStr) return { key: null, entries: [], exact: false };
    if (Object.prototype.hasOwnProperty.call(refFreqs, freqStr)) {
      return { key: freqStr, entries: refFreqs[freqStr], exact: true };
    }
    var nk = nearestRef(refFreqs, freqStr, tol);
    return nk ? { key: nk, entries: refFreqs[nk], exact: false } : { key: null, entries: [], exact: false };
  }

  var STATUS_OK = { 'granted': 1, 'granted (under modification)': 1 };
  function isActiveStatus(s) { return !!STATUS_OK[String(s || '').toLowerCase()]; }

  /* Aturan status <-> sub status dari form edit dashboard:
   * - BERIZIN (1) & INTERNASIONAL (4): tidak punya sub status
   * - IDENTIFIKASI LEBIH LANJUT (9): sub status boleh KADALUARSA(7), OFF AIR(3), TANPA IZIN(2)
   * - Sub status OFF AIR (3): status off air boleh Tidak Digunakan Lagi/Dismantle(2),
   *   Tidak ada Informasi(3), Tidak Sedang Digunakan(1) */
  var SUB_STATUS_ALLOWED = {
    '1': [],        // BERIZIN
    '4': [],        // INTERNASIONAL
    '7': ['7'],     // CLEAR -> KADALUARSA (ngikuti aturan page kalau ada)
    '8': [],        // CLEAR
    '9': ['2', '3', '7'],
    '10': ['7']     // NOISE -> KADALUARSA
  };
  var STATUS_OFF_AIR_NAMES = {
    '1': 'Tidak Sedang Digunakan',
    '2': 'Tidak Digunakan Lagi/Dismantle',
    '3': 'Tidak ada Informasi'
  };
  var STATUS_OFF_AIR_ALLOWED = {
    '3': ['1', '2', '3']  // OFF AIR -> semua status off air
  };

  function subStatusAllowed(statusId) {
    var s = String(statusId);
    if (s === '1' || s === '4') return [];  // BERIZIN / INTERNASIONAL: tidak punya sub status
    return (SUB_STATUS_ALLOWED[s] || []).slice();
  }

  function statusOffAirAllowed(subStatusId) {
    var s = String(subStatusId);
    return (STATUS_OFF_AIR_ALLOWED[s] || []).slice();
  }

  /* ---- Client-name similarity -------------------------------------------
   * "salah tulis nama" is common in the dashboard (typos, missing PT, extra
   * punctuation). Normalize corporate boilerplate away, then score with a
   * token-based Dice / normalized edit-distance blend so a typo still counts
   * as the same client. View-only signal: it never changes eligibility. */
  var SIMILAR_THRESHOLD = 0.82;

  var CORP_TOKENS = {
    'PT': 1, 'CV': 1, 'TBK': 1, 'PERSERO': 1, 'PERUM': 1, 'PERUSDA': 1,
    'PT.': 1, 'CV.': 1, 'TBK.': 1, 'PERSERO.': 1
  };

  function normClientName(v) {
    var s = String(v == null ? '' : v).toUpperCase();
    s = s.replace(/[^A-Z0-9 ]+/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    var toks = s.split(' ').filter(function (t) { return t && !CORP_TOKENS[t]; });
    return toks.join(' ');
  }

  /* Levenshtein distance, two-row DP. */
  function editDistance(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur[0] = i;
      for (j = 1; j <= b.length; j++) {
        cur[j] = Math.min(
          prev[j] + 1,
          cur[j - 1] + 1,
          prev[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1)
        );
      }
      for (j = 0; j <= b.length; j++) prev[j] = cur[j];
    }
    return prev[b.length];
  }

  /* Dice coefficient over word tokens (order-insensitive). */
  function tokenDice(a, b) {
    var ta = a.split(' ').filter(Boolean), tb = b.split(' ').filter(Boolean);
    if (!ta.length || !tb.length) return 0;
    var counts = {}, inter = 0;
    ta.forEach(function (t) { counts[t] = (counts[t] || 0) + 1; });
    tb.forEach(function (t) {
      if (counts[t] > 0) { counts[t]--; inter++; }
    });
    return (2 * inter) / (ta.length + tb.length);
  }

  function similarity(a, b) {
    var na = normClientName(a), nb = normClientName(b);
    if (!na || !nb) return 0;
    if (na === nb) return 1;
    var maxLen = Math.max(na.length, nb.length);
    var editScore = maxLen ? 1 - (editDistance(na, nb) / maxLen) : 0;
    var dice = tokenDice(na, nb);
    /* Weighted toward token overlap: word order / punctuation noise matters
     * more than a single long-word typo. */
    var score = 0.6 * dice + 0.4 * editScore;
    return Math.max(0, Math.min(1, score));
  }

  /* OFF AIR rows: sub_status 3. Bulk delete still requires the dashboard's
   * own delete predicate — filter before offering the action. */
  function isOffAir(item) {
    return String(item && item.iden_sub_status_id) === '3';
  }

  function deletableOffAir(analysisRows) {
    return (analysisRows || []).filter(function (a) {
      return isOffAir(a.row) && a.canDelete;
    });
  }

  /* Chart order numbers. The page labels annotations 1..N in the order the
   * API returns marker==1 elements (see reloadDataGraph: `desc: "" + (i+1)`).
   * Reproducing that numbering here lets the panel's No column match the
   * numbers drawn on the plotter. */
  function numberChartRows(apiRows) {
    var n = 0;
    (apiRows || []).forEach(function (r) {
      r.__no = null;
      if (Number(r.marker) === 1) {
        n++;
        r.__no = n;
      }
    });
    return n;
  }

  /* Frequencies present in the gridtable (real occupancy in the scan table)
   * but missing from the plotter chart. Keyed by normalized frequency only:
   * chart and table may round the level differently, so a freq+level key
   * would produce false positives. */
  function tableOnlyFreqs(chartRows, gridRows) {
    var chartFreqs = {};
    (chartRows || []).forEach(function (r) {
      if (Number(r.marker) !== 1) return;
      var k = normFreq(r.x);
      if (k) chartFreqs[k] = 1;
    });
    var out = {};
    (gridRows || []).forEach(function (r) {
      var k = normFreq(r.x);
      if (k && !chartFreqs[k]) out[k] = 1;
    });
    return out;
  }

  /* Rows present in the chart response but absent from the gridtable response.
   * The dashboard's own table drops some auto-identified peaks; the operator
   * still needs to see and act on them, so they are merged into the panel as
   * synthetic rows carrying the same scan_detail id used by the delete
   * endpoint. */
  function chartOnlyRows(chartRows, gridRows) {
    /* Match on scan_detail id: chart and table responses can report a
     * different level for the same point (float vs rounded), so a freq+level
     * key silently drops markers like a plateau (22) or a dip (24). */
    var gridIds = {};
    var gridKeys = {};
    (gridRows || []).forEach(function (r) {
      if (r.id != null) gridIds[String(r.id)] = 1;
      gridKeys[freqKey(r)] = 1;
    });
    var seen = {};
    var out = [];
    (chartRows || []).forEach(function (r) {
      if (Number(r.marker) !== 1) return;
      if (r.id != null && gridIds[String(r.id)]) return;
      if (r.id == null && gridKeys[freqKey(r)]) return;
      var dedup = String(r.id != null ? r.id : freqKey(r));
      if (seen[dedup]) return;
      seen[dedup] = 1;
      out.push({
        id: r.id,
        x: r.x,
        y: r.y,
        iden_id: r.iden_id,
        iden_sub_status_id: r.iden_sub_status_id,
        status_offair: r.status_offair,
        nm: r.nm,
        sims_client_id: r.sims_client_id,
        sims_service_id: r.sims_service_id,
        sims_subservice_id: r.sims_subservice_id,
        sims_emisi_class_id: r.sims_emisi_class_id,
        sims_equip_type_id: r.sims_equip_type_id,
        scan_azimuth: r.scan_azimuth,
        is_editable: r.is_editable,
        sims_is_extra: r.sims_is_extra,
        scan_is_marker: r.scan_is_marker,
        is_deleted: r.is_deleted,
        fromChart: true
      });
    });
    return out;
  }

  /* Spike shape from the spectrum trace.
   *
   * A real occupancy normally spans several bins; false auto-markers show up
   * as very narrow peaks/valleys — one or two bins above the local baseline.
   * For every marker point we estimate the local baseline (20th percentile
   * inside +/-windowMHz), the prominence over that baseline, and the full
   * width at half prominence. A marker whose half-prominence width stays
   * under maxWidthMHz is flagged `narrow` (likely noise / not an occupancy).
   */
  function spikeMetrics(chartRows, opts) {
    var o = opts || {};
    var win = isFinite(o.windowMHz) && o.windowMHz > 0 ? o.windowMHz : 0.2;
    var maxWidth = isFinite(o.maxWidthMHz) && o.maxWidthMHz >= 0 ? o.maxWidthMHz : 0.02;
    var curve = (chartRows || []).map(function (r) {
      return { x: parseFloat(r.x), y: parseFloat(r.y), marker: Number(r.marker), raw: r };
    }).filter(function (p) { return isFinite(p.x) && isFinite(p.y); })
      .sort(function (a, b) { return a.x - b.x; });

    var out = {};
    for (var i = 0; i < curve.length; i++) {
      var p = curve[i];
      if (p.marker !== 1) continue;
      var key = normFreq(p.x) + '|' + Math.round(p.y);
      var neigh = [];
      for (var j = 0; j < curve.length; j++) {
        var q = curve[j];
        if (q.x === p.x) continue;
        if (q.x < p.x - win || q.x > p.x + win) continue;
        neigh.push(q.y);
      }
      if (!neigh.length) { out[key] = { width: null, prominence: null, narrow: false }; continue; }
      neigh.sort(function (a, b) { return a - b; });
      var base = neigh[Math.floor(neigh.length * 0.2)];
      var prom = p.y - base;
      if (Math.abs(prom) < 0.01) {
        out[key] = { width: 0, prominence: 0, narrow: true, direction: 'flat' };
        continue;
      }
      /* Both peaks and valleys: width is measured at half |prominence|, so a
       * narrow dip (marker 24) is flagged exactly like a narrow spike. */
      var dir = prom > 0 ? 1 : -1;
      var half = base + prom / 2;
      var l = i, rr = i;
      function beyond(v) { return dir > 0 ? v > half : v < half; }
      while (l > 0 && beyond(curve[l - 1].y)) l--;
      while (rr < curve.length - 1 && beyond(curve[rr + 1].y)) rr++;
      var width = Math.round((curve[rr].x - curve[l].x) * 10000) / 10000;
      out[key] = {
        width: width,
        prominence: Math.round(prom * 10) / 10,
        narrow: width <= maxWidth,
        direction: dir > 0 ? 'peak' : 'valley'
      };
    }
    return out;
  }

  /* Auto-identified = the dashboard renders it without a delete button
   * (is_editable != 1) or it only exists in the chart response. */
  function isAutoIdentified(row) {
    if (!row) return false;
    if (row.fromChart) return true;
    if (Number(row.scan_is_marker) === 1 && Number(row.is_editable) !== 1) return true;
    return Number(row.is_editable) !== 1;
  }

  /* Classify a scanned row against XLSX reference entries. */
  function classify(item, lookup) {
    var pageClient = String((item && item.nm) || '').trim();
    var entries = (lookup && lookup.entries) || [];
    if (!entries.length) {
      return { registered: false, state: 'unregistered', refClient: '', refStatus: '', similarity: 0 };
    }
    var active = entries.filter(function (e) { return isActiveStatus(e.status); });
    var pool = active.length ? active : entries;
    /* Best (highest-similarity) client among the candidate entries, so a
     * near-miss against one station is not compared only to the alphabetically
     * first entry. */
    var best = pool[0], bestScore = 0;
    if (pageClient) {
      pool.forEach(function (e) {
        var s = similarity(pageClient, e.client);
        if (s > bestScore) { bestScore = s; best = e; }
      });
    }
    var refClient = String(best.client || '');
    var refStatus = String(best.status || '');
    var state;
    if (pageClient && refClient) {
      if (bestScore >= 0.999) state = 'match';
      else if (bestScore >= SIMILAR_THRESHOLD) state = 'similar';
      else state = active.length ? 'mismatch' : 'mismatch_expired';
    } else if (!pageClient && refClient) {
      state = 'missing_client';
    } else {
      state = 'registered';
    }
    return {
      registered: true, state: state, refClient: refClient, refStatus: refStatus,
      active: active.length > 0, similarity: Math.round(bestScore * 1000) / 1000
    };
  }

  function freqKey(item) { return normFreq(item.x) + '|' + Math.round(parseFloat(item.y)); }

  function diffChartTable(chartSource, gridRows) {
    var chartSet = new Set();
    (chartSource || []).forEach(function (it) { if (Number(it.marker) === 1) chartSet.add(freqKey(it)); });
    var tableSet = new Set();
    (gridRows || []).forEach(function (it) { tableSet.add(freqKey(it)); });
    var onlyChart = [], onlyTable = [];
    chartSet.forEach(function (k) { if (!tableSet.has(k)) onlyChart.push(k); });
    tableSet.forEach(function (k) { if (!chartSet.has(k)) onlyTable.push(k); });
    return { chartCount: chartSet.size, tableCount: tableSet.size, onlyChart: onlyChart, onlyTable: onlyTable };
  }

  function csvCell(v) {
    var s = String(v == null ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /* Form-urlencoded body for POST /api/identifikasi/marker (type=UPD).
   * Mirrors the dashboard's own "simpan identifikasi" payload: every
   * identification field is carried over from the row as returned by the
   * server, and only client_name / client_id are replaced. */
  function buildUpdateBody(row, opts) {
    var o = opts || {};
    function sv(v) { return v == null ? '' : String(v); }
    var emisi = o.emisi != null ? o.emisi : (row.sims_emisi_class_id != null ? row.sims_emisi_class_id : row.emisi);
    var equip = o.equip != null ? o.equip : (row.sims_equip_type_id != null ? row.sims_equip_type_id : row.equip);
    var service = o.service != null ? o.service : (row.sims_service_id != null ? row.sims_service_id : row.service);
    var subservice = o.subservice != null ? o.subservice : (row.sims_subservice_id != null ? row.sims_subservice_id : row.subservice);
    var cid = o.clientId;
    if (cid == null || String(cid).trim() === '') {
      cid = row.sims_client_id != null ? row.sims_client_id : row.client_id;
    }
    var p = new URLSearchParams();
    p.set('type', 'UPD');
    p.set('scan_detail_id', sv(row.id));
    p.set('freq', sv(row.x));
    p.set('level', sv(row.y));
    p.set('status', sv(o.status != null ? o.status : row.iden_id));
    p.set('sub_status', sv(o.subStatus != null ? o.subStatus : row.iden_sub_status_id));
    p.set('status_offair', sv(o.statusOffair != null ? o.statusOffair : row.status_offair));
    p.set('emisi', sv(emisi));
    p.set('emisiname', sv(o.emisiname != null ? o.emisiname : row.emisiname));
    p.set('equip', sv(equip));
    p.set('scan_azimuth', sv(row.scan_azimuth));
    p.set('equipname', sv(o.equipname != null ? o.equipname : row.equipname));
    p.set('service', sv(service));
    p.set('servicename', sv(o.servicename != null ? o.servicename : row.servicename));
    p.set('subservice', sv(subservice));
    p.set('subservicename', sv(o.subservicename != null ? o.subservicename : row.subservicename));
    p.set('client_name', sv(o.clientName));
    p.set('client_id', sv(cid));
    p.set('long', sv(row.long != null ? row.long : o.long));
    p.set('lat', sv(row.lat != null ? row.lat : o.lat));
    p.set('keterangan', sv(row.keterangan != null ? row.keterangan : row.scan_detail_keterangan));
    p.set('is_marker', '1');
    p.set('nama_penindak', sv(row.nama_penindak != null ? row.nama_penindak : row.scan_detail_penindak));
    p.set('scan_id', sv(o.scanId));
    return p.toString();
  }

  function buildCsv(rows) {
    var head = ['no', 'freq', 'level', 'status', 'status_name', 'sub_status', 'sub_status_name', 'client_page', 'client_xlsx', 'xlsx_status', 'state', 'similarity', 'delete_eligible', 'scan_detail_id'];
    var lines = [head.join(',')];
    rows.forEach(function (r) {
      lines.push([r.no == null ? '' : r.no, r.x, r.y, r.iden_id, statusName(r.iden_id), r.iden_sub_status_id, subStatusName(r.iden_sub_status_id), r.nm || '', r.analysis.refClient, r.analysis.refStatus, r.analysis.state, r.analysis.similarity == null ? '' : r.analysis.similarity, r.canDelete ? 'yes' : 'no', r.id].map(csvCell).join(','));
    });
    return lines.join('\n');
  }

  /* Build the compact reference model from a SheetJS workbook object.
   * Mirrors the old Python converter: FREQ + FREQ_PAIR, active first, capped. */
  var FIELDS = {
    'CLNT_NAME': 'client', 'AD_NAME': 'contact', 'STATUS_SIMF': 'status', 'SERVICE': 'service',
    'SUBSERVICE': 'subservice', 'STN_NAME': 'station', 'CALLSIGN': 'callsign',
    'EMIS_CLASS_1': 'emission', 'BWIDTH': 'bwidth', 'PROVINCE': 'province', 'CITY': 'city',
    'VALIDITY_DATE': 'validity'
  };
  var MAX_PER_FREQ = 25;

  function buildReference(workbook) {
    if (typeof XLSX === 'undefined') throw new Error('SheetJS (XLSX) tidak termuat');
    var sheetName = workbook.SheetNames[0];
    if (!sheetName) throw new Error('XLSX tidak punya sheet');
    var aoa = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, raw: false, defval: '' });
    if (!aoa.length) throw new Error('Sheet kosong');
    var header = aoa[0].map(function (h) { return String(h || '').trim(); });
    var idx = {};
    header.forEach(function (h, i) { idx[h] = i; });
    if (idx['FREQ'] == null) throw new Error('Kolom FREQ tidak ditemukan');
    var pairIdx = header.indexOf('FREQ_PAIR');

    var freqs = {};
    var seen = {};
    var total = 0;

    function add(rawFreq, row) {
      var key = normFreq(rawFreq);
      if (!key) return;
      var entry = {};
      Object.keys(FIELDS).forEach(function (col) {
        var i = idx[col];
        if (i != null && row[i] != null && String(row[i]).trim() !== '') entry[FIELDS[col]] = String(row[i]).trim();
      });
      var dedupKey = key + '|' + (entry.client || '') + '|' + (entry.status || '') + '|' + (entry.station || '');
      if (seen[dedupKey]) return;
      seen[dedupKey] = 1;
      (freqs[key] = freqs[key] || []).push(entry);
    }

    for (var r = 1; r < aoa.length; r++) {
      var row = aoa[r];
      if (!row || row.length <= idx['FREQ']) continue;
      total++;
      add(row[idx['FREQ']], row);
      if (pairIdx > -1 && row[pairIdx] != null && String(row[pairIdx]).trim() !== '') {
        var pair = normFreq(row[pairIdx]);
        if (pair && pair !== normFreq(row[idx['FREQ']])) add(row[pairIdx], row);
      }
    }

    Object.keys(freqs).forEach(function (k) {
      var bucket = freqs[k];
      bucket.sort(function (a, b) {
        var aa = isActiveStatus(a.status) ? 0 : 1, bb = isActiveStatus(b.status) ? 0 : 1;
        if (aa !== bb) return aa - bb;
        var ca = String(a.client || ''), cb = String(b.client || '');
        if (ca !== cb) return ca < cb ? -1 : 1;
        var sa = String(a.station || ''), sb = String(b.station || '');
        return sa < sb ? -1 : (sa > sb ? 1 : 0);
      });
      if (bucket.length > MAX_PER_FREQ) {
        var extra = bucket.length - MAX_PER_FREQ;
        freqs[k] = bucket.slice(0, MAX_PER_FREQ);
        freqs[k].push({ truncated: extra });
      }
    });

    return {
      source: 'uploaded.xlsx',
      generated_at: new Date().toISOString(),
      total_rows: total,
      freq_count: Object.keys(freqs).length,
      freqs: freqs
    };
  }

  /* Extract demo rows for the "Identifikasi Lebih Lanjut" comparison view:
   * rows whose status is 9 (ILEBIH LANJUT) with the XLSX classification attached. */
  function compareFurtherIdentification(analysis) {
    return analysis.filter(function (a) { return String(a.row.iden_id) === '9'; });
  }

  var api = {
    normFreq: normFreq, canDelete: canDelete, lookupRef: lookupRef, classify: classify,
    diffChartTable: diffChartTable, buildCsv: buildCsv, freqKey: freqKey,
    statusName: statusName, subStatusName: subStatusName,
    STATUS_NAMES: STATUS_NAMES, SUB_STATUS_NAMES: SUB_STATUS_NAMES,
    buildReference: buildReference, compareFurtherIdentification: compareFurtherIdentification,
    similarity: similarity, normClientName: normClientName, editDistance: editDistance,
    SIMILAR_THRESHOLD: SIMILAR_THRESHOLD, isOffAir: isOffAir, deletableOffAir: deletableOffAir,
    numberChartRows: numberChartRows, spikeMetrics: spikeMetrics,
    chartOnlyRows: chartOnlyRows, isAutoIdentified: isAutoIdentified,
    tableOnlyFreqs: tableOnlyFreqs,
    buildUpdateBody: buildUpdateBody,
    STATUS_OFF_AIR_NAMES: STATUS_OFF_AIR_NAMES,
    subStatusAllowed: subStatusAllowed, statusOffAirAllowed: statusOffAirAllowed
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ROLH_LOGIC = api;
})(typeof window !== 'undefined' ? window : globalThis);
