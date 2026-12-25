/* Node tests for logic.js + reference-freq.json sanity + XLSX builder. Run: node test_logic.js */
const assert = require('assert');
const fs = require('fs');
const L = require('./logic.js');

// normFreq
assert.strictEqual(L.normFreq('194.3'), '194.3');
assert.strictEqual(L.normFreq('167.325'), '167.325');
assert.strictEqual(L.normFreq('407,025'), '407.025');
assert.strictEqual(L.normFreq('0'), null);
assert.strictEqual(L.normFreq('abc'), null);

// canDelete mirrors jsGrid itemTemplate
assert.strictEqual(L.canDelete({ is_editable: 1, x: 160 }), true);
assert.strictEqual(L.canDelete({ is_editable: 0, x: 160 }), false);
assert.strictEqual(L.canDelete({ is_editable: 1, x: 100 }), false);          // FM band, no delete unless extra
assert.strictEqual(L.canDelete({ is_editable: 1, x: 100, sims_is_extra: 1 }), true);
assert.strictEqual(L.canDelete({ is_editable: 1, x: 500 }), false);          // 478-806
assert.strictEqual(L.canDelete({ is_editable: 1, x: 900 }), true);
assert.strictEqual(L.canDelete({ is_editable: 1, x: 160, is_deleted: true }), false);

// status/sub status labels
assert.strictEqual(L.statusName('9'), 'IDENTIFIKASI LEBIH LANJUT');
assert.strictEqual(L.statusName('1'), 'BERIZIN');
assert.strictEqual(L.statusName(''), '');
assert.strictEqual(L.subStatusName('3'), 'OFF AIR');
assert.strictEqual(L.subStatusName('7'), 'KADALUARSA');
assert.strictEqual(L.subStatusName('99'), '(99)');

// lookupRef exact + tolerance; 0 = exact only
const refFreqs = {
  '167.325': [{ client: 'KERETA API INDONESIA( PERSERO ), PT.', status: 'Granted' }],
  '407.025': [{ client: 'SINAR LAUT LAMPUNG PERMAI, PT.', status: 'Granted' }]
};
let lk = L.lookupRef(refFreqs, '167.325', 0.0125);
assert.strictEqual(lk.exact, true);
assert.strictEqual(lk.key, '167.325');
lk = L.lookupRef(refFreqs, '167.3265', 0.0125);
assert.strictEqual(lk.exact, false);
assert.strictEqual(lk.key, '167.325');
lk = L.lookupRef(refFreqs, '168.000', 0.0125);
assert.strictEqual(lk.key, null);
// tolerance 0 must NOT fall back to nearest
lk = L.lookupRef(refFreqs, '167.3265', 0);
assert.strictEqual(lk.key, null);
lk = L.lookupRef(refFreqs, '167.325', 0);
assert.strictEqual(lk.key, '167.325');

// classify
let c = L.classify({ nm: 'kereta api indonesia( persero ), pt.' }, { entries: refFreqs['167.325'] });
assert.strictEqual(c.state, 'match');
c = L.classify({ nm: 'PT LAIN' }, { entries: refFreqs['167.325'] });
assert.strictEqual(c.state, 'mismatch');
c = L.classify({ nm: '' }, { entries: refFreqs['167.325'] });
assert.strictEqual(c.state, 'missing_client');
c = L.classify({ nm: 'PT LAIN' }, { entries: [] });
assert.strictEqual(c.state, 'unregistered');
c = L.classify({ nm: 'PT LAIN' }, { entries: [{ client: 'X', status: 'Prelim. Canceled' }] });
assert.strictEqual(c.state, 'mismatch_expired');

// diffChartTable
const diff = L.diffChartTable(
  [{ x: '160.1', y: '20', marker: 1 }, { x: '160.2', y: '20', marker: 1 }, { x: '160.3', y: '20', marker: 0 }],
  [{ x: '160.1', y: 20 }, { x: '160.4', y: 20 }]
);
assert.strictEqual(diff.onlyChart.length, 1);
assert.strictEqual(diff.onlyChart[0], '160.2|20');
assert.strictEqual(diff.onlyTable.length, 1);
assert.strictEqual(diff.onlyTable[0], '160.4|20');
assert.strictEqual(diff.tableCount, 2);

// csv escaping + new status columns
const csv = L.buildCsv([{ x: '160.1', y: 20, iden_id: 9, iden_sub_status_id: 3, nm: 'A, B "C"', analysis: { refClient: 'X', refStatus: 'Granted', state: 'mismatch' }, canDelete: true, id: 9 }]);
assert.ok(csv.includes('"A, B ""C"""'));
assert.ok(csv.split('\n')[0].includes('status_name'));
assert.ok(csv.split('\n')[1].includes('IDENTIFIKASI LEBIH LANJUT'));
assert.ok(csv.split('\n')[1].includes('OFF AIR'));
assert.ok(csv.split('\n')[1].endsWith(',9'));

// buildReference from a fake workbook (needs SheetJS)
global.XLSX = require('./vendor/xlsx.full.min.js');
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
  ['CLNT_NAME', 'STATUS_SIMF', 'SERVICE', 'FREQ', 'FREQ_PAIR', 'STN_NAME'],
  ['PT ALPHA', 'Granted', 'Land Mobile (private)', '167.325', '171.175', 'BASE A'],
  ['PT ALPHA', 'Granted', 'Land Mobile (private)', '167.325', '171.175', 'BASE A'], // duplicate
  ['PT BETA', 'Prelim. Canceled', 'Broadcast', '90.1', '', 'FM B']
]), 'Sheet1');
const ref = L.buildReference(wb);
assert.strictEqual(ref.total_rows, 3);
assert.strictEqual(ref.freq_count, 3); // 167.325, 171.175, 90.1
assert.strictEqual(ref.freqs['167.325'].length, 1, 'duplicate row must be deduped');
assert.strictEqual(ref.freqs['167.325'][0].client, 'PT ALPHA');
assert.strictEqual(ref.freqs['171.175'][0].pair, undefined); // pair entries carry same fields; sanity only
assert.strictEqual(ref.freqs['90.1'][0].status, 'Prelim. Canceled');

// compareFurtherIdentification
const cmp = L.compareFurtherIdentification([
  { row: { iden_id: '9' }, analysis: {} },
  { row: { iden_id: '1' }, analysis: {} },
  { row: { iden_id: 9 }, analysis: {} }
]);
assert.strictEqual(cmp.length, 2);

// reference json sanity (bundled)
const bundled = JSON.parse(fs.readFileSync('reference-freq.json', 'utf8'));
assert.ok(bundled.freq_count > 800);
assert.ok(bundled.freqs['407.025'], 'sample freq from XLSX row 1 should exist');
assert.ok(bundled.freqs['407.025'].some(e => /SINAR LAUT LAMPUNG/.test(e.client)));
assert.ok(bundled.freqs['167.325'].some(e => /KERETA API/.test(e.client)));

// similarity / salah tulis nama
assert.ok(L.similarity('PT SINAR LAUT LAMPUNG PERMAI, PT.', 'SINAR LAUT LAMPUNG PERMAI') >= 0.999, 'corp boilerplate must not matter');
assert.ok(L.similarity('PT SINAR LAUT LAMPUNG PERMAI', 'SINAR LAUT LAMPUNG PERMAI, PT.') >= 0.999);
assert.ok(L.similarity('KERETA API INDONESIA( PERSERO ), PT.', 'KERETA API INDONESIA PERSERO') >= 0.999);
var simScore = L.similarity('SINAR LAUT LAMPUNG PERMAI', 'SINAR LAUT LAMPUNG PERMAY'); // typo last word
assert.ok(simScore >= L.SIMILAR_THRESHOLD && simScore < 0.999, 'typo should be similar, got ' + simScore);
assert.ok(L.similarity('SINAR LAUT LAMPUNG PERMAI', 'GRAND DAFAM MERAPI MERBABU HOTEL') < L.SIMILAR_THRESHOLD);
assert.strictEqual(L.similarity('', 'X'), 0);
// classify: typo -> similar
let simCl = L.classify({ nm: 'SINAR LAUT LAMPUNG PERMAY' }, { entries: [{ client: 'SINAR LAUT LAMPUNG PERMAI, PT.', status: 'Granted' }] });
assert.strictEqual(simCl.state, 'similar');
assert.ok(simCl.similarity >= L.SIMILAR_THRESHOLD);

// isOffAir / deletableOffAir
assert.strictEqual(L.isOffAir({ iden_sub_status_id: '3' }), true);
assert.strictEqual(L.isOffAir({ iden_sub_status_id: 3 }), true);
assert.strictEqual(L.isOffAir({ iden_sub_status_id: '2' }), false);
const offs = L.deletableOffAir([
  { row: { iden_sub_status_id: '3' }, canDelete: true },
  { row: { iden_sub_status_id: '3' }, canDelete: false },
  { row: { iden_sub_status_id: '2' }, canDelete: true }
]);
assert.strictEqual(offs.length, 1);

// chart numbering mirrors page: marker==1 rows numbered 1..N in response order
const chartRows = [
  { x: '160.1', y: '21', marker: 1 },
  { x: '160.2', y: '22', marker: 0 },
  { x: '160.3', y: '23', marker: 1 },
  { x: '160.4', y: '24', marker: 1 }
];
const chartN = L.numberChartRows(chartRows);
assert.strictEqual(chartN, 3);
assert.strictEqual(chartRows[0].__no, 1);
assert.strictEqual(chartRows[1].__no, null);
assert.strictEqual(chartRows[2].__no, 2);
assert.strictEqual(chartRows[3].__no, 3);

// buildUpdateBody mirrors the dashboard's POST /api/identifikasi/marker UPD body
const updRow = {
  id: '2033380316', x: '122.2', y: '52', iden_id: '1', iden_sub_status_id: null,
  status_offair: null, sims_emisi_class_id: '10', sims_equip_type_id: '6',
  scan_azimuth: '', sims_service_id: '9', sims_subservice_id: '33',
  sims_client_id: '13937', long: '105.226062', lat: '-5.362189',
  scan_detail_keterangan: 'ket lama', scan_detail_penindak: 'petugas',
  emisiname: '', equipname: '', servicename: '', subservicename: ''
};
const updBody = L.buildUpdateBody(updRow, {
  clientName: 'PERUM LPPNPI CABANG PALEMBANG', scanId: '26872',
  emisiname: 'F3E', equipname: 'FA', servicename: 'Aeronautical', subservicename: 'Ground-To-Air'
});
const updParams = new URLSearchParams(updBody);
assert.strictEqual(updParams.get('type'), 'UPD');
assert.strictEqual(updParams.get('scan_detail_id'), '2033380316');
assert.strictEqual(updParams.get('freq'), '122.2');
assert.strictEqual(updParams.get('level'), '52');
assert.strictEqual(updParams.get('status'), '1');
assert.strictEqual(updParams.get('sub_status'), '');
assert.strictEqual(updParams.get('emisi'), '10');
assert.strictEqual(updParams.get('emisiname'), 'F3E');
assert.strictEqual(updParams.get('equip'), '6');
assert.strictEqual(updParams.get('equipname'), 'FA');
assert.strictEqual(updParams.get('service'), '9');
assert.strictEqual(updParams.get('servicename'), 'Aeronautical');
assert.strictEqual(updParams.get('subservice'), '33');
assert.strictEqual(updParams.get('subservicename'), 'Ground-To-Air');
assert.strictEqual(updParams.get('client_name'), 'PERUM LPPNPI CABANG PALEMBANG');
assert.strictEqual(updParams.get('client_id'), '13937');
assert.strictEqual(updParams.get('long'), '105.226062');
assert.strictEqual(updParams.get('lat'), '-5.362189');
assert.strictEqual(updParams.get('keterangan'), 'ket lama');
assert.strictEqual(updParams.get('is_marker'), '1');
assert.strictEqual(updParams.get('nama_penindak'), 'petugas');
assert.strictEqual(updParams.get('scan_id'), '26872');
// empty opts.clientId falls back to row.sims_client_id
const updBody2 = new URLSearchParams(L.buildUpdateBody(updRow, { clientName: 'X', scanId: '1' }));
assert.strictEqual(updBody2.get('client_id'), '13937');
// explicit clientId wins over row value
const updBody3 = new URLSearchParams(L.buildUpdateBody(updRow, { clientName: 'X', clientId: '42', scanId: '1' }));
assert.strictEqual(updBody3.get('client_id'), '42');
// null names fall back to row-provided values
const updBody4 = new URLSearchParams(L.buildUpdateBody(updRow, { clientName: 'X', scanId: '1', emisiname: null }));
assert.strictEqual(updBody4.get('emisiname'), '');

// status <-> sub status rules (dashboard form constraints)
assert.deepStrictEqual(L.subStatusAllowed('1'), []);
assert.deepStrictEqual(L.subStatusAllowed('4'), []);
assert.deepStrictEqual(L.subStatusAllowed('9').sort(), ['2', '3', '7']);
assert.deepStrictEqual(L.subStatusAllowed('').sort(), []);
assert.deepStrictEqual(L.statusOffAirAllowed('3').sort(), ['1', '2', '3']);
assert.deepStrictEqual(L.statusOffAirAllowed('2'), []);
assert.strictEqual(L.STATUS_OFF_AIR_NAMES['2'], 'Tidak Digunakan Lagi/Dismantle');
assert.strictEqual(L.STATUS_OFF_AIR_NAMES['3'], 'Tidak ada Informasi');
assert.strictEqual(L.STATUS_OFF_AIR_NAMES['1'], 'Tidak Sedang Digunakan');
// buildUpdateBody can override status/sub status/status off air
const stBody = new URLSearchParams(L.buildUpdateBody(updRow, { clientName: 'X', scanId: '1', status: '9', subStatus: '3', statusOffair: '1' }));
assert.strictEqual(stBody.get('status'), '9');
assert.strictEqual(stBody.get('sub_status'), '3');
assert.strictEqual(stBody.get('status_offair'), '1');
// BERIZIN -> sub status dikosongkan
const stBody2 = new URLSearchParams(L.buildUpdateBody(updRow, { clientName: 'X', scanId: '1', status: '1', subStatus: '', statusOffair: '' }));
assert.strictEqual(stBody2.get('status'), '1');
assert.strictEqual(stBody2.get('sub_status'), '');
assert.strictEqual(stBody2.get('status_offair'), '');

// buildUpdateBody: override service/subservice/emisi/equip (mass edit teknis)
const techBody = new URLSearchParams(L.buildUpdateBody(updRow, {
  clientName: 'X', scanId: '1',
  service: '7', subservice: '33', emisi: '5', equip: '8',
  servicename: 'Aeronautical Mobile', subservicename: 'Ground-To-Air', emisiname: 'C7W', equipname: 'FB'
}));
assert.strictEqual(techBody.get('service'), '7');
assert.strictEqual(techBody.get('servicename'), 'Aeronautical Mobile');
assert.strictEqual(techBody.get('subservice'), '33');
assert.strictEqual(techBody.get('subservicename'), 'Ground-To-Air');
assert.strictEqual(techBody.get('emisi'), '5');
assert.strictEqual(techBody.get('emisiname'), 'C7W');
assert.strictEqual(techBody.get('equip'), '8');
assert.strictEqual(techBody.get('equipname'), 'FB');
// no override -> row values survive
const techBody2 = new URLSearchParams(L.buildUpdateBody(updRow, { clientName: 'X', scanId: '1' }));
assert.strictEqual(techBody2.get('service'), '9');
assert.strictEqual(techBody2.get('emisi'), '10');
// service changed, subservice explicitly cleared
const techBody3 = new URLSearchParams(L.buildUpdateBody(updRow, {
  clientName: 'X', scanId: '1', service: '7', subservice: '', servicename: 'Aeronautical Mobile'
}));
assert.strictEqual(techBody3.get('service'), '7');
assert.strictEqual(techBody3.get('subservice'), '');

// tableOnlyFreqs: table occupancy with no marker on the chart (freq-only match)
const tOnly = L.tableOnlyFreqs(
  [{ x: '160.1000', y: '21.6', marker: 1 }, { x: '167.3250', y: '30', marker: 1 }],
  [{ x: '160.1', y: '21', marker: '1' }, { x: '150.5', y: '22', marker: '1' }, { x: '167.325', y: '30', marker: '1' }]
);
assert.deepStrictEqual(Object.keys(tOnly), ['150.5']);

// chartOnlyRows: join by scan_detail id, never by freq+level
const gridRows = [
  { id: 1, x: '160.1000', y: '21', marker: '1' },
  { id: 2, x: '167.3250', y: '30', marker: '1' }
];
const cRows = [
  { id: 1, x: '160.1000', y: '21.6', marker: 1 },   // same id, different level rounding
  { id: 22, x: '158.4000', y: '26', marker: 1 },   // plateau, absent from grid
  { id: 24, x: '165.7000', y: '12', marker: 1 },   // dip, absent from grid
  { id: 2, x: '167.3250', y: '30', marker: 1 },
  { id: 99, x: '188.8000', y: '28', marker: 0 }    // not a marker
];
const chartOnly = L.chartOnlyRows(cRows, gridRows);
assert.strictEqual(chartOnly.length, 2);
assert.deepStrictEqual(chartOnly.map(r => r.id).sort((a, b) => a - b), [22, 24]);
assert.ok(chartOnly.every(r => r.fromChart === true));

// spikeMetrics: narrow dip (valley) flagged like a narrow peak
const trace = [];
for (let i = 0; i < 40; i++) trace.push({ x: (160 + i * 0.025).toFixed(4), y: i === 10 || i === 28 ? '45' : (i === 20 ? '12' : '20'), marker: i === 10 || i === 20 || i === 28 ? 1 : 0 });
const sm = L.spikeMetrics(trace, { windowMHz: 0.2, maxWidthMHz: 0.05 });
assert.ok(Object.keys(sm).length === 3, 'three markers measured, got ' + Object.keys(sm).length);
const dirs = Object.keys(sm).map(k => sm[k].direction).sort();
assert.deepStrictEqual(dirs, ['peak', 'peak', 'valley']);
const valleyKey = Object.keys(sm).find(k => sm[k].direction === 'valley');
assert.strictEqual(sm[valleyKey].narrow, true, 'narrow dip must be flagged narrow');
assert.ok(sm[valleyKey].prominence < 0);

console.log('logic tests OK; bundled ref freqs:', bundled.freq_count, 'rows:', bundled.total_rows);
