// Pengaman PLN Meter + hitung ulang rantai turunan + label abnormal konsisten.
// Kasus nyata 29 Des 2026: LWBP 28 Des malam terisi stand total 14609,01
// (seharusnya 12126,73), selisih 2483,44 / biaya Rp4,75 miliar lolos label
// Normal, dan turunan entri 29 pagi tidak terhitung ulang sesudah edit.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const backend = fs.readFileSync(path.join(root, 'backend/Code.gs'), 'utf8');
const legacy = fs.readFileSync(path.join(root, 'public/legacy/app.js'), 'utf8');

function extract(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `fungsi ${name} tidak ditemukan`);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`fungsi ${name} tidak tertutup`);
}

const ctx = {
  console,
  formatSheetDate_: (v) => String(v || '').replace(/^'+/, '').trim().slice(0, 10),
  formatSheetMonth_: (v) => String(v || ''),
  stripLeadingQuote_: (v) => String(v || '').replace(/^'+/, ''),
};
vm.createContext(ctx);
[
  'parseLocaleDecimalGas_',
  'dailyChecklistRowToObj_',
  'plnShiftOrderGas_',
  'plnSortKeyGas_',
  'plnRound2Gas_',
  'plnStandGas_',
  'plnDerivedDetailGas_',
  'plnGapDaysGas_',
  'plnFmtGas_',
  'plnGuardIssuesGas_',
  'plnGuardMessageGas_',
  'recomputePlnChainRowsGas_',
].forEach((name) => vm.runInContext(extract(backend, name), ctx));

const rec = (id, tanggal, shift, wbp, lwbp, kvarh, extra = {}) => ({
  id, tanggal, shift, kategori: 'PLN_METER', statusKondisi: 'Normal',
  pic: 'Petugas', createdAt: extra.createdAt || 1, jam: extra.jam || '07:00',
  isExample: false,
  detail: { kwh_wbp: wbp, kwh_lwbp: lwbp, kwh_kvarh: kvarh, ...(extra.detail || {}) },
  ...extra.top,
});

// --- 1. Guard: stand total masuk kolom LWBP harus terdeteksi + dugaan maksud
const siang = rec('a', '2026-12-28', 'Siang', 2480.97, 12125.57, 3280.85);
const malamSalah = rec('b', '2026-12-28', 'Malam', 2482.28, 14609.01, 3282.27);
const issues = ctx.plnGuardIssuesGas_(malamSalah, siang);
assert.ok(issues.length > 0, 'lonjakan LWBP 2483,44 harus terdeteksi guard');
const msg = ctx.plnGuardMessageGas_(malamSalah, siang, issues);
assert.match(msg, /12\.125,57|12125[.,]57/, 'pesan menampilkan angka sebelumnya');
assert.match(msg, /14\.609,01|14609[.,]01/, 'pesan menampilkan angka dimasukkan');
assert.match(msg, /12\.126,73|12126[.,]73/, 'pesan menampilkan dugaan maksud LWBP = total - WBP');

// --- 2. Guard: stand mundur terdeteksi; entri normal tidak terdeteksi
const pagi = rec('c', '2026-12-29', 'Pagi', 2482.28, 12128.93, 3283.21);
const malamBenar = rec('b', '2026-12-28', 'Malam', 2482.28, 12126.73, 3282.27);
assert.equal(ctx.plnGuardIssuesGas_(pagi, malamBenar).length, 0, 'entri normal pagi tidak boleh kena guard');
assert.ok(ctx.plnGuardIssuesGas_(pagi, malamSalah).length > 0, 'stand mundur terhadap referensi salah harus terdeteksi');
// Jarak beberapa hari kosong tidak boleh selalu ditolak (pemakaian wajar 4 hari)
const sesudahLibur = rec('d', '2027-01-02', 'Pagi', 2486.5, 12155.0, 3290.0);
assert.equal(ctx.plnGuardIssuesGas_(sesudahLibur, pagi).length, 0, 'lonjakan wajar sesudah 4 hari kosong lolos');

// --- 3. Turunan server sama dengan rumus pratinjau frontend
const derived = ctx.plnDerivedDetailGas_(pagi.detail, malamBenar);
assert.equal(derived.tot_kwh, 14611.21);
assert.equal(derived.selisih_wbp, 0);
assert.equal(derived.selisih_lwbp, 2.2);
assert.equal(derived.selisih_tot, 2.2);
assert.equal(derived.tot_biaya, 4204200);

// --- 4. Rantai: edit entri sebelumnya menghitung ulang entri berikutnya,
//        tanpa mengubah input stand/PIC/jam/createdAt entri lain.
function rowOf(r, detail, status) {
  return [r.id, "'Desember", 2026, `'${r.tanggal}`, r.shift, r.pic, 'PLN_METER',
    status || r.statusKondisi, '', '[]', '', '', JSON.stringify(detail || r.detail),
    'false', r.createdAt, r.createdAt, r.jam];
}
const stalePagi = { ...pagi.detail, selisih_wbp: 2.39, selisih_lwbp: 13.39, selisih_tot: 15.78, tot_biaya: 32439225 };
const rows = [
  ['id'],
  rowOf(siang, { ...siang.detail }),
  rowOf(malamBenar, { ...malamBenar.detail, selisih_lwbp: 2483.44, selisih_tot: 2484.75, tot_biaya: 4749608955 }),
  rowOf(pagi, stalePagi),
];
const changed = ctx.recomputePlnChainRowsGas_(rows);
const pagiRow = rows[3];
const pagiDetail = JSON.parse(pagiRow[12]);
assert.equal(pagiDetail.selisih_lwbp, 2.2, 'turunan entri berikutnya terhitung ulang');
assert.equal(pagiDetail.tot_biaya, 4204200);
assert.equal(pagiDetail.kwh_lwbp, 12128.93, 'input stand tidak diubah');
assert.equal(pagiRow[5], 'Petugas', 'PIC tidak diubah');
assert.equal(pagiRow[16], '07:00', 'jam beku tidak diubah');
assert.ok(changed.length >= 2, 'baris malam + pagi yang berubah dilaporkan');

// --- 5. Label abnormal: entri lonjakan yang tetap disimpan berlabel Abnormal
const rowsBad = [['id'], rowOf(siang), rowOf(malamSalah)];
ctx.recomputePlnChainRowsGas_(rowsBad);
assert.equal(rowsBad[2][7], 'Abnormal', 'entri lonjakan tidak boleh berlabel Normal');
// Sesudah dikoreksi dan dihitung ulang, label kembali Normal
const rowsFixed = [['id'], rowOf(siang),
  rowOf(malamBenar, { ...malamBenar.detail, pln_guard_reasons: 'Stand kWh LWBP lonjakan 2483.44' }, 'Abnormal')];
ctx.recomputePlnChainRowsGas_(rowsFixed);
assert.equal(rowsFixed[2][7], 'Normal', 'entri terkoreksi kembali Normal');

// --- 6. Urutan referensi: tanggal, urutan shift, lalu createdAt; contoh diabaikan
const dup1 = rec('x1', '2026-12-28', 'Malam', 1, 2, 3, { createdAt: 100 });
const dup2 = rec('x2', '2026-12-28', 'Malam', 1, 2, 3, { createdAt: 200 });
assert.ok(ctx.plnSortKeyGas_(dup1) < ctx.plnSortKeyGas_(dup2));

// --- 7. Backend: prevChecklistObj terdefinisi, guard menolak tanpa konfirmasi,
//        core membawa dailyChecklistRecords (panel Chiller/dashboard tidak 0)
assert.match(backend, /const prevChecklistObj = matchedIdx > -1 \? dailyChecklistRowToObj_\(data\[matchedIdx\]\) : null;/,
  'prevChecklistObj harus didefinisikan di saveDailyChecklistRecord');
assert.match(backend, /pln_guard_confirmed/, 'backend memeriksa konfirmasi guard');
assert.match(backend, /core\.dailyChecklistRecords = readDailyChecklistByDateRange_/,
  'getCoreData membawa dailyChecklistRecords agar panel Chiller tidak 0/87 saat modul belum termuat');

// --- 8. Frontend: konfirmasi guard saat submit, heatmap abnormal dari detail,
//        grafik mengurutkan titik menurut tanggal, referensi abaikan contoh
assert.match(legacy, /_fmsPlnGuard/, 'frontend punya pengaman PLN');
assert.match(legacy, /pln_guard_confirmed/, 'frontend menandai konfirmasi guard');
assert.match(legacy, /_fmsPlnAbnormal/, 'heatmap menurunkan abnormal dari detail PLN');
assert.match(legacy, /sort\(\(a,b\)=>String\(a\.sublabel\|\|a\.label\)\.localeCompare\(String\(b\.sublabel\|\|b\.label\)\)\)/,
  'grafik mengurutkan titik menurut tanggal sebelum digambar');

console.log('pln-meter-guard: OK');
