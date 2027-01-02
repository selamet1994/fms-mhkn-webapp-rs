// Test lokal logika murni Kuis Mingguan + Lock Aman (2027-01-02).
// Mengekstrak fungsi asli dari backend/Code.gs dan public/legacy/app.js,
// tanpa menyentuh data produksi / Apps Script.
// Jalankan: node tests/quiz-lock-feedback.test.cjs
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const repo = path.join(__dirname, '..');
const gas = fs.readFileSync(path.join(repo, 'backend/Code.gs'), 'utf8');
const app = fs.readFileSync(path.join(repo, 'public/legacy/app.js'), 'utf8');

function extractFn(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert(start >= 0, `fungsi ${name} tidak ditemukan`);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') {
      depth--;
      if (depth === 0) return src.slice(start, j + 1);
    }
  }
  throw new Error(`fungsi ${name} tidak tertutup`);
}

// --- Konteks backend dengan stub Apps Script minimal ---
const builtinTuples = Array.from({ length: 80 }, (_, i) => [
  `Soal bawaan nomor ${i} tentang operasional gedung rumah sakit?`,
  'Pilihan satu', 'Pilihan dua', 'Pilihan tiga', 'Pilihan empat',
  i % 4,
  `Pembahasan bawaan ${i} yang detail.`,
]);
let customSheetRows = [];
const gasCtx = {
  console,
  BUILTIN_WEEKLY_QUESTION_TUPLES_: builtinTuples,
  QUIZ_DISABLED_QUESTION_IDS_: ['fms-w1-q1'],
  APP_TIMEZONE_: 'Asia/Jakarta',
  Utilities: {
    formatDate: (d, tz, fmt) => {
      // Cukup untuk quizCurrentWeekKey_ pada tanggal uji WIB (UTC+7).
      const wib = new Date(d.getTime() + 7 * 3600000);
      if (fmt === 'yyyy-MM') return wib.toISOString().slice(0, 7);
      if (fmt === 'd') return String(wib.getUTCDate());
      return wib.toISOString();
    },
  },
  readWeeklyQuizQuestionsFromSheet_: () => customSheetRows,
};
vm.createContext(gasCtx);
const gasFns = [
  'quizBuiltinId_', 'quizBuiltinDisabled_', 'quizQuestionStatus_', 'quizQuestionActive_',
  'quizNormalizeStatusInput_', 'quizNormalizeTeam_', 'quizClampWeekNumber_', 'quizValidWeekKey_', 'quizAnswersEqual_', 'quizTeamForProfile_', 'quizNormalizeQuestionText_',
  'quizQuestionSimilarity_', 'quizFindSimilarQuestion_', 'sanitizeQuizQuestionsForSession_',
  'publicBuiltinQuizTuples_', 'quizHashSeed_', 'quizSeededRandom_', 'quizShuffledIndices_',
  'quizAnswerKeyMap_', 'quizLockDefaultConfig_', 'quizLockEffectiveAtMs_',
  'quizCurrentWeekKey_', 'quizIsKanitProfile_', 'quizLockEvaluate_', 'quizLockRpcAllowed_',
];
vm.runInContext(gasFns.map((n) => extractFn(gas, n)).join('\n'), gasCtx);
// Konstanta daftar RPC darurat diekstrak apa adanya.
const rpcListMatch = gas.match(/var QUIZ_LOCK_ALLOWED_RPC_ = \{[\s\S]*?\n\};/);
assert(rpcListMatch, 'QUIZ_LOCK_ALLOWED_RPC_ tidak ditemukan');
vm.runInContext(rpcListMatch[0], gasCtx);

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`PASS ${name}`);
}

// 1. Feedback mapping shuffle: indeks tampilan <-> asal konsisten.
check('feedback shuffle mapping', () => {
  const order = gasCtx.quizShuffledIndices_(4, 'mhkn-quiz-opt::2027-01-W1::FMS::budi::fms-w1-q2');
  assert.strictEqual(order.length, 4);
  assert.deepStrictEqual([...order].sort(), [0, 1, 2, 3]);
  const correctOriginal = 2;
  const correctDisplay = order.indexOf(correctOriginal);
  assert.strictEqual(order[correctDisplay], correctOriginal);
  // Peserta memilih tampilan lain -> asal berbeda -> salah.
  const wrongDisplay = (correctDisplay + 1) % 4;
  assert.notStrictEqual(order[wrongDisplay], correctOriginal);
  // Deterministik: seed sama, urutan sama (server = frontend).
  assert.deepStrictEqual(
    gasCtx.quizShuffledIndices_(4, 'mhkn-quiz-opt::2027-01-W1::FMS::budi::fms-w1-q2'),
    order
  );
});

// 2. Sanitasi kunci sebelum submit.
check('sanitasi custom non-admin hanya APPROVED aktif tanpa kunci', () => {
  const list = [
    { id: 'a', status: 'APPROVED', active: true, correctIndex: 1, explanation: 'rahasia' },
    { id: 'b', status: 'DRAFT', active: true, correctIndex: 0, explanation: 'draft' },
    { id: 'c', status: 'REJECTED', active: true, correctIndex: 0, explanation: 'tolak' },
    { id: 'd', status: 'APPROVED', active: false, correctIndex: 2, explanation: 'nonaktif' },
    { id: 'e', status: '', active: '', correctIndex: 3, explanation: 'warisan' },
  ];
  const out = gasCtx.sanitizeQuizQuestionsForSession_(list, { role: 'USER', username: 'budi' });
  assert.strictEqual(out.map((q) => q.id).join(','), 'a,e');
  out.forEach((q) => {
    assert.strictEqual(q.correctIndex, undefined);
    assert.strictEqual(q.explanation, '');
  });
  const adminOut = gasCtx.sanitizeQuizQuestionsForSession_(list, { role: 'ADMIN', username: 'admin' });
  assert.strictEqual(adminOut.length, 5);
  assert.strictEqual(adminOut[0].correctIndex, 1);
});

check('tuple bawaan publik tanpa kunci/pembahasan + flag nonaktif', () => {
  const out = gasCtx.publicBuiltinQuizTuples_();
  assert.strictEqual(out.length, 80);
  out.forEach((t) => {
    assert.strictEqual(t[5], null);
    assert.strictEqual(t[6], '');
  });
  assert.strictEqual(out[0][7], false, 'fms-w1-q1 dibekukan');
  assert.strictEqual(out[1][7], true);
});

// 3. Draft tidak masuk key map; approved masuk; nonaktif approved tetap dinilai.
check('key map hanya APPROVED', () => {
  customSheetRows = [
    { id: 'cust-draft', weekNumber: 1, team: 'FMS', question: 'Draft?', options: ['a', 'b', 'c', 'd'], correctIndex: 1, explanation: 'x', status: 'DRAFT', active: true },
    { id: 'cust-ok', weekNumber: 1, team: 'FMS', question: 'Ok?', options: ['a', 'b', 'c', 'd'], correctIndex: 2, explanation: 'pembahasan ok', status: 'APPROVED', active: true },
    { id: 'cust-off', weekNumber: 1, team: 'FMS', question: 'Off?', options: ['a', 'b', 'c', 'd'], correctIndex: 0, explanation: 'pembahasan off', status: 'APPROVED', active: false },
    { id: 'cust-rej', weekNumber: 1, team: 'FMS', question: 'Rej?', options: ['a', 'b', 'c', 'd'], correctIndex: 0, explanation: 'x', status: 'REJECTED', active: true },
  ];
  const map = gasCtx.quizAnswerKeyMap_({});
  assert.strictEqual(map['cust-draft'], undefined);
  assert.strictEqual(map['cust-rej'], undefined);
  assert.strictEqual(map['cust-ok'].correctIndex, 2);
  assert.strictEqual(map['cust-ok'].explanation, 'pembahasan ok');
  assert.strictEqual(map['cust-off'].active, false);
  assert.strictEqual(map['fms-w1-q1'].active, false, 'bawaan nonaktif tetap dinilai server');
});

// 4. Tim profil + mismatch.
check('pemetaan tim profil hati-hati', () => {
  assert.strictEqual(gasCtx.quizTeamForProfile_('BIOMEDIS', 'Teknisi'), 'BIOMEDIS');
  assert.strictEqual(gasCtx.quizTeamForProfile_('HVAC', ''), 'FMS');
  assert.strictEqual(gasCtx.quizTeamForProfile_('FMS', 'Kepala Unit FMS'), 'FMS');
  assert.strictEqual(gasCtx.quizTeamForProfile_('SHIFT', 'Teknisi'), 'FMS');
  assert.strictEqual(gasCtx.quizTeamForProfile_('', 'Teknisi Lapangan'), 'FMS');
  assert.strictEqual(gasCtx.quizTeamForProfile_('', 'Teknisi Umum'), 'FMS');
  assert.strictEqual(gasCtx.quizTeamForProfile_('BIOMEDIS', 'Teknisi Lapangan'), 'BIOMEDIS');
  // Bentuk profil live Ery Putra Ramadhan: tim kosong, Teknisi Lapangan, Aktif.
  assert.strictEqual(gasCtx.quizTeamForProfile_('', 'Teknisi Lapangan'), 'FMS');
  // Sesi lama/profil belum jelas tidak ditolak: teknisi umum masuk FMS.
  assert.strictEqual(gasCtx.quizTeamForProfile_('', ''), 'FMS');
  assert.strictEqual(gasCtx.quizTeamForProfile_('FMS BIOMEDIS', ''), 'BIOMEDIS');
  assert.strictEqual(gasCtx.quizTeamForProfile_('BIOMEDIK', ''), 'BIOMEDIS');
  assert.strictEqual(gasCtx.quizTeamForProfile_('ELEKTROMEDIK', ''), 'BIOMEDIS');
  assert.strictEqual(gasCtx.quizTeamForProfile_('', 'Teknisi Elektromedik'), 'BIOMEDIS');
  assert.strictEqual(gasCtx.quizTeamForProfile_('', 'Teknisi Biomedis'), 'BIOMEDIS');
});

// 5. Anti-duplikat.
check('anti-duplikat normalisasi + kemiripan', () => {
  assert.strictEqual(
    gasCtx.quizQuestionSimilarity_('Apa fungsi HEPA filter di ruang operasi?', 'apa fungsi hepa filter di ruang operasi'),
    1
  );
  assert(gasCtx.quizQuestionSimilarity_(
    'Apa fungsi utama HEPA filter pada suplai udara ruang operasi rumah sakit?',
    'Apa fungsi HEPA filter pada suplai udara ruang operasi rumah sakit?'
  ) >= 0.82);
  assert(gasCtx.quizQuestionSimilarity_(
    'Berapa tekanan gas medis oksigen pada outlet ruang perawatan?',
    'Bagaimana cara memeriksa baterai genset saat standby?'
  ) < 0.82);
  customSheetRows = [{ id: 'cust-1', question: 'Soal bawaan nomor 3 tentang operasional gedung rumah sakit?' }];
  const sim = gasCtx.quizFindSimilarQuestion_({}, 'Soal bawaan nomor 3 tentang operasional gedung rumah sakit?', '');
  assert(sim && sim.similarity >= 0.82);
  const simExcluded = gasCtx.quizFindSimilarQuestion_({}, 'Soal bawaan nomor 3 tentang operasional gedung rumah sakit?', 'fms-w1-q4');
  assert(!simExcluded || simExcluded.id !== 'fms-w1-q4');
});

// 6. Lock: default off, grace, locked, completed, exempt, minggu baru.
check('lock evaluasi periode/tenggang/peran', () => {
  const base = Date.parse('2027-01-04T00:00:00.000Z');
  const cfgOff = gasCtx.quizLockDefaultConfig_();
  assert.strictEqual(cfgOff.enabled, false);
  let st = gasCtx.quizLockEvaluate_({ config: cfgOff, nowMs: base, role: 'USER', profileTeam: 'FMS', completed: false, weekKey: '2027-01-W1' });
  assert.strictEqual(st.state, 'off');
  assert.strictEqual(st.locked, false);

  const cfg = { enabled: true, lockStartsAt: '2027-01-04T00:00:00.000Z', graceDays: 2, enabledAt: '2027-01-04T00:00:00.000Z' };
  st = gasCtx.quizLockEvaluate_({ config: cfg, nowMs: base + 86400000, role: 'USER', profileTeam: 'FMS', completed: false, weekKey: '2027-01-W1' });
  assert.strictEqual(st.state, 'grace');
  assert.strictEqual(st.locked, false);
  assert.strictEqual(st.grace, true);

  st = gasCtx.quizLockEvaluate_({ config: cfg, nowMs: base + 3 * 86400000, role: 'USER', profileTeam: 'FMS', completed: false, weekKey: '2027-01-W1' });
  assert.strictEqual(st.state, 'locked');
  assert.strictEqual(st.locked, true);

  st = gasCtx.quizLockEvaluate_({ config: cfg, nowMs: base + 3 * 86400000, role: 'USER', profileTeam: 'FMS', completed: true, weekKey: '2027-01-W1' });
  assert.strictEqual(st.state, 'completed');
  assert.strictEqual(st.locked, false);

  // Pergantian minggu: belum selesai periode baru -> terkunci lagi.
  st = gasCtx.quizLockEvaluate_({ config: cfg, nowMs: base + 10 * 86400000, role: 'USER', profileTeam: 'FMS', completed: false, weekKey: '2027-01-W2' });
  assert.strictEqual(st.locked, true);
  assert.strictEqual(st.weekKey, '2027-01-W2');

  for (const role of ['ADMIN', 'TAMU']) {
    st = gasCtx.quizLockEvaluate_({ config: cfg, nowMs: base + 3 * 86400000, role, profileTeam: 'FMS', completed: false, weekKey: '2027-01-W1' });
    assert.strictEqual(st.state, 'exempt', role);
    assert.strictEqual(st.locked, false);
  }
  st = gasCtx.quizLockEvaluate_({ config: cfg, nowMs: base + 3 * 86400000, role: 'USER', jabatan: 'Kepala Unit FMS', profileTeam: 'FMS', completed: false, weekKey: '2027-01-W1' });
  assert.strictEqual(st.state, 'exempt', 'Kanit berpenanda jabatan bebas');
  st = gasCtx.quizLockEvaluate_({ config: cfg, nowMs: base + 3 * 86400000, role: 'USER', jabatan: 'Teknisi', profileTeam: null, completed: false, weekKey: '2027-01-W1' });
  assert.strictEqual(st.state, 'unverified');
  assert.strictEqual(st.locked, true);
});

check('periode minggu server WIB', () => {
  // 2027-01-04 00:30 WIB = 2027-01-03 17:30 UTC -> W1
  assert.strictEqual(gasCtx.quizCurrentWeekKey_(Date.parse('2027-01-03T17:30:00.000Z')), '2027-01-W1');
  // 2027-01-08 WIB -> W2
  assert.strictEqual(gasCtx.quizCurrentWeekKey_(Date.parse('2027-01-07T17:30:00.000Z')), '2027-01-W2');
  // 2027-01-22 WIB -> W4
  assert.strictEqual(gasCtx.quizCurrentWeekKey_(Date.parse('2027-01-21T17:30:00.000Z')), '2027-01-W4');
});

check('daftar RPC darurat lock', () => {
  for (const fn of ['healthCheck', 'getBootstrapConfig', 'authenticateUser', 'getQuizLockStatus',
    'saveWeeklyQuizSubmission', 'updateOwnProfile', 'saveReport', 'uploadPhotoToDrive',
    'updatePortalTicketAction', 'getCoreData']) {
    assert.strictEqual(gasCtx.quizLockRpcAllowed_(fn, []), true, fn);
  }
  for (const fn of ['saveDailyChecklistRecord', 'saveInventoryItem', 'savePpmCategoryYear',
    'deleteReport', 'saveWeeklyQuizQuestion', 'getHistoricalDailyChecklist', 'askFmsAiAgent', 'getHistoricalReports', 'appendAuditLog', 'importPortalTicketsBatch', 'syncTiketDariGmail']) {
    assert.strictEqual(gasCtx.quizLockRpcAllowed_(fn, []), false, fn);
  }
  assert.strictEqual(gasCtx.quizLockRpcAllowed_('getModuleData', ['sdm']), true);
  assert.strictEqual(gasCtx.quizLockRpcAllowed_('getModuleData', ['aset']), false);
  assert.strictEqual(gasCtx.quizLockRpcAllowed_('getModuleData', ['biomedis']), false);
});

// --- Frontend helpers + pool ---
const appCtx = { console, window: {} };
vm.createContext(appCtx);
vm.runInContext('var _fmsQuizDisabledIds=[];', appCtx);
for (const n of ['_fmsQuizIsDisabled', '_fmsQuizStatus', '_fmsQuizActive', '_fmsQuizTeamForProfile', '_fmsQuizNormText', '_fmsQuizSimilarity']) {
  vm.runInContext(extractFn(app, n), appCtx);
}
appCtx.Bp = [
  { id: 'fms-w1-q1', weekNumber: 1, team: 'FMS', question: 'Bawaan aktif?', status: 'APPROVED', active: true },
  { id: 'fms-w1-q2', weekNumber: 1, team: 'FMS', question: 'Bawaan nonaktif?', status: 'APPROVED', active: false },
];
vm.runInContext(extractFn(app.slice(app.indexOf('function ip(e,t,n=[],r=!1)')), 'ip'), appCtx);

check('pool frontend hanya APPROVED aktif (draft/nonaktif keluar)', () => {
  const custom = [
    { id: 'c1', weekNumber: 1, team: 'FMS', question: 'Custom approved?', status: 'APPROVED', active: true },
    { id: 'c2', weekNumber: 1, team: 'FMS', question: 'Custom draft?', status: 'DRAFT', active: true },
    { id: 'c3', weekNumber: 1, team: 'FMS', question: 'Custom rejected?', status: 'REJECTED', active: true },
    { id: 'c4', weekNumber: 1, team: 'FMS', question: 'Custom nonaktif?', status: 'APPROVED', active: false },
  ];
  const pool = appCtx.ip(1, 'FMS', custom);
  assert.strictEqual(pool.map((q) => q.id).join(','), 'fms-w1-q1,c1');
  const adminList = appCtx.ip(1, 'FMS', custom, true);
  assert.strictEqual(adminList.length, 6, 'admin melihat semua untuk approve/reject');
  assert.strictEqual(appCtx._fmsQuizTeamForProfile('BIOMEDIS', ''), 'BIOMEDIS');
  assert.strictEqual(appCtx._fmsQuizTeamForProfile('SHIFT', 'Teknisi Lapangan'), 'FMS');
  assert.strictEqual(appCtx._fmsQuizTeamForProfile('', 'Teknisi Lapangan'), 'FMS');
  assert.strictEqual(appCtx._fmsQuizTeamForProfile('BIOMEDIS', 'Teknisi Lapangan'), 'BIOMEDIS');
  assert.strictEqual(appCtx._fmsQuizTeamForProfile('', ''), 'FMS');
  assert.strictEqual(appCtx._fmsQuizTeamForProfile('', 'Teknisi Biomedis'), 'BIOMEDIS');
  // Pesan belum terverifikasi tidak dobel: banner halaman saja, tanpa toast submit.
  assert.ok(!app.includes('belum jelas). Hubungi admin untuk melengkapi profil sebelum mengirim kuis'), 'toast submit duplikat harus hilang');
});

check('builtin-quiz.json publik tanpa kunci', () => {
  const data = JSON.parse(fs.readFileSync(path.join(repo, 'public/legacy/builtin-quiz.json'), 'utf8'));
  assert.strictEqual(data.length, 80);
  data.forEach((t) => {
    assert.strictEqual(t[5], null);
    assert.strictEqual(t[6], '');
  });
});


// --- Mock status lock server-side (sheet/config disimulasikan) ---
check('mock status server: belum kuis terkunci, sudah kuis terbuka, admin bebas, grace terbuka', () => {
  const cfg = {
    enabled: true,
    lockStartsAt: new Date(Date.now() - 3 * 86400000).toISOString(),
    graceDays: 0,
    enabledAt: new Date(Date.now() - 3 * 86400000).toISOString(),
  };
  gasCtx.QUIZ_LOCK_PROP_KEY_ = 'FMS_QUIZ_LOCK_CONFIG_V1';
  gasCtx.PropertiesService = {
    getScriptProperties: () => ({ getProperty: () => JSON.stringify(cfg) }),
  };
  gasCtx.getSpreadsheet_ = () => ({});
  gasCtx.getQuizSubmitterProfile_ = (ss, username) =>
    username === 'bio1'
      ? { nama: 'Bio', nik: '', tim: 'BIOMEDIS', jabatan: 'Teknisi Biomedis' }
      : { nama: 'Budi', nik: '', tim: 'HVAC', jabatan: 'Teknisi FMS' };
  const weekKey = gasCtx.quizCurrentWeekKey_(Date.now());
  let subs = [];
  gasCtx.readWeeklyQuizSubmissionsFromSheet_ = () => subs;
  vm.runInContext(extractFn(gas, 'normalizeUserStatus_'), gasCtx);
  vm.runInContext(extractFn(gas, 'readQuizLockConfig_'), gasCtx);
  vm.runInContext(extractFn(gas, 'quizLockStatusForSession_'), gasCtx);
  const status = (session) => {
    return gasCtx.quizLockStatusForSession_(session, {});
  };

  let st = status({ username: 'budi', role: 'USER' });
  assert.strictEqual(st.locked, true, 'belum kuis terkunci');
  assert.strictEqual(st.team, 'FMS');

  // Submit periode berjalan SEBELUM lock diaktifkan tetap diakui selesai:
  // tidak dikunci dan tidak diminta mengulang pada periode yang sama.
  subs = [{ username: 'budi', weekKey, team: 'FMS', submittedAt: new Date(Date.now() - 86400000).toISOString() }];
  st = status({ username: 'budi', role: 'USER' });
  assert.strictEqual(st.locked, false, 'submit sebelum aktivasi tidak dikunci lagi');
  assert.strictEqual(st.state, 'completed');
  assert.strictEqual(st.completed, true);

  // Submission tim lain tidak membuka lock tim profil.
  subs = [{ username: 'bio1', weekKey, team: 'FMS' }];
  st = status({ username: 'bio1', role: 'USER' });
  assert.strictEqual(st.locked, true, 'skor tim lain tidak dihitung');
  assert.strictEqual(st.team, 'BIOMEDIS');

  subs = [{ username: 'budi', weekKey: '2026-12-W4', team: 'FMS', submittedAt: new Date(Date.now() - 7 * 86400000).toISOString() }];
  st = status({ username: 'budi', role: 'USER' });
  assert.strictEqual(st.locked, true, 'submit periode lama tidak membuka periode berikutnya');

  st = status({ username: 'admin', role: 'ADMIN' });
  assert.strictEqual(st.locked, false, 'admin bebas');

  cfg.lockStartsAt = new Date(Date.now() + 86400000).toISOString();
  subs = [];
  st = status({ username: 'budi', role: 'USER' });
  assert.strictEqual(st.state, 'grace', 'masa tenggang terbuka + pengingat');
  assert.strictEqual(st.locked, false);
  console.log(`\n${passed + 1} test lulus (termasuk mock status server).`);
});
