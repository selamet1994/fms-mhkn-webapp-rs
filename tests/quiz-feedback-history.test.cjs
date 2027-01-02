// Test feedback riwayat + pool pengingat admin (Rev.34, 2027-01-02).
// Jalankan: node tests/quiz-feedback-history.test.cjs
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const repo = path.join(__dirname, '..');
const gas = fs.readFileSync(path.join(repo, 'backend/Code.gs'), 'utf8');
const app = fs.readFileSync(path.join(repo, 'public/legacy/app.js'), 'utf8');
const panel = fs.readFileSync(path.join(repo, 'src/modules/SystemOpsPanel.tsx'), 'utf8');
const sw = fs.readFileSync(path.join(repo, 'public/sw.js'), 'utf8');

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

const builtinTuples = Array.from({ length: 80 }, (_, i) => [
  `Soal bawaan nomor ${i} tentang operasional gedung rumah sakit?`,
  'Pilihan satu', 'Pilihan dua', 'Pilihan tiga', 'Pilihan empat',
  i % 4,
  `Pembahasan bawaan ${i} yang detail.`,
]);
// Custom seperti live sesudah peta SPO: APPROVED FMS 8 + Biomedis 3,
// DRAFT FMS 7 + Biomedis 12.
let customRows = [];
for (let i = 0; i < 8; i++) customRows.push({ id: `cust-fms-ok-${i}`, weekNumber: (i % 4) + 1, team: 'FMS', question: `Custom FMS ok ${i}?`, options: ['a', 'b', 'c', 'd'], correctIndex: 1, explanation: `Pembahasan custom FMS ${i}.`, status: 'APPROVED', active: true, createdAt: 1000 + i });
for (let i = 0; i < 3; i++) customRows.push({ id: `cust-bio-ok-${i}`, weekNumber: (i % 4) + 1, team: 'BIOMEDIS', question: `Custom Bio ok ${i}?`, options: ['a', 'b', 'c', 'd'], correctIndex: 2, explanation: `Pembahasan custom Bio ${i}.`, status: 'APPROVED', active: true, createdAt: 2000 + i });
for (let i = 0; i < 7; i++) customRows.push({ id: `cust-fms-draft-${i}`, weekNumber: (i % 4) + 1, team: 'FMS', question: `Draft FMS ${i}?`, options: ['a', 'b', 'c', 'd'], correctIndex: 0, explanation: 'draft', status: 'DRAFT', active: true, createdAt: 3000 + i });
for (let i = 0; i < 12; i++) customRows.push({ id: `cust-bio-draft-${i}`, weekNumber: (i % 4) + 1, team: 'BIOMEDIS', question: `Draft Bio ${i}?`, options: ['a', 'b', 'c', 'd'], correctIndex: 0, explanation: 'draft', status: 'DRAFT', active: true, createdAt: 4000 + i });

let submissionRows = [];
const disabledMatch = gas.match(/var QUIZ_DISABLED_QUESTION_IDS_ = (\[[^\]]*\]);/);
assert(disabledMatch, 'daftar soal nonaktif tidak ditemukan');

const ctx = {
  console,
  BUILTIN_WEEKLY_QUESTION_TUPLES_: builtinTuples,
  QUIZ_DISABLED_QUESTION_IDS_: JSON.parse(disabledMatch[1]),
  readWeeklyQuizQuestionsFromSheet_: () => customRows,
  readWeeklyQuizSubmissionsFromSheet_: () => submissionRows,
};
vm.createContext(ctx);
const fns = [
  'quizBuiltinId_', 'quizBuiltinDisabled_', 'quizQuestionStatus_', 'quizQuestionActive_',
  'quizHashSeed_', 'quizSeededRandom_', 'quizShuffledIndices_', 'quizAnswerKeyMap_',
  'quizFeedbackForSubmission_', 'filterQuizSubmissionsForSession_',
  'quizRotationCatalog_', 'quizAdminReminderSummary_',
];
vm.runInContext(fns.map((n) => extractFn(gas, n)).join('\n'), ctx);

let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`PASS ${name}`); }

check('pool aktif total pengingat: FMS 38, Biomedis 42, draft 19', () => {
  submissionRows = [];
  const r = ctx.quizAdminReminderSummary_({});
  assert.strictEqual(r.draftTotal, 19);
  assert.strictEqual(r.teams.FMS.draftTotal, 7);
  assert.strictEqual(r.teams.BIOMEDIS.draftTotal, 12);
  assert.strictEqual(r.teams.FMS.activeTotal, 38, 'FMS 30 bawaan aktif + 8 custom approved');
  assert.strictEqual(r.teams.BIOMEDIS.activeTotal, 42, 'Biomedis 39 bawaan aktif + 3 custom approved');
  assert.strictEqual(r.teams.BIOMEDIS.minRemainingUnseen, 42);
});

check('feedback riwayat dihitung ulang dari answers tersimpan', () => {
  // Jawaban tampilan untuk fms-w1-q2 (tuple idx 1, kunci asal 1) dan custom.
  const order = ctx.quizShuffledIndices_(4, 'mhkn-quiz-opt::2027-01-W1::FMS::selamet::fms-w1-q2');
  const correctDisplay = order.indexOf(1);
  const item = {
    id: 'quiz-2027-01-W1-fms-selamet', weekKey: '2027-01-W1', team: 'FMS',
    username: 'selamet', score: 60, correctCount: 3, totalQuestions: 5,
    answers: { 'fms-w1-q2': correctDisplay, 'cust-fms-ok-0': 0 },
  };
  const fb = ctx.quizFeedbackForSubmission_({}, item);
  assert.strictEqual(fb.length, 2);
  const first = fb.find((f) => f.id === 'fms-w1-q2');
  assert.strictEqual(first.isCorrect, true);
  assert.strictEqual(first.correctDisplayIndex, correctDisplay);
  assert.ok(first.explanation.includes('Pembahasan bawaan 1'));
  const second = fb.find((f) => f.id === 'cust-fms-ok-0');
  assert.ok(second.explanation.includes('Pembahasan custom FMS 0'));
});

check('payload submission: hanya milik sendiri yang diberi feedback', () => {
  const list = [
    { id: 'a', weekKey: '2027-01-W1', team: 'FMS', username: 'selamet', answers: { 'fms-w1-q2': 0 } },
    { id: 'b', weekKey: '2027-01-W1', team: 'FMS', username: 'budi', answers: { 'fms-w1-q2': 1 }, nik: '123' },
  ];
  const asAdmin = ctx.filterQuizSubmissionsForSession_(list, { role: 'ADMIN', username: 'selamet' }, {});
  assert.ok(Array.isArray(asAdmin[0].quizFeedback) && asAdmin[0].quizFeedback.length === 1, 'admin riwayat sendiri dapat pembahasan');
  assert.strictEqual(asAdmin[1].quizFeedback, undefined, 'riwayat orang lain tanpa kunci');
  const asUser = ctx.filterQuizSubmissionsForSession_(list, { role: 'USER', username: 'budi' }, {});
  assert.strictEqual(asUser[0].answers, undefined, 'jawaban orang lain disaring');
  assert.ok(Array.isArray(asUser[1].quizFeedback) && asUser[1].quizFeedback.length === 1, 'teknisi riwayat sendiri dapat pembahasan');
});

check('frontend memakai quizFeedback riwayat dan label pool total jelas', () => {
  assert.ok(app.includes('Me.quizFeedback'), 'Fb fallback dari Me.quizFeedback');
  assert.ok(app.includes('pool aktif total (bawaan+custom)'), 'label pool total di halaman kuis');
});

check('normalizer frontend mempertahankan quizFeedback payload server (riwayat live)', () => {
  // Reproduksi persis hidrasi live: payload server -> pp() -> state Me.
  // Sebelum fix, pp() membuang quizFeedback sehingga pembahasan kosong
  // walau server Rev.34 sudah mengirimnya.
  const start = app.indexOf('function pp(e){let t=e');
  assert(start >= 0, 'normalizer submission pp tidak ditemukan');
  let i = app.indexOf('{', start);
  let depth = 0;
  let ppSrc = '';
  for (let j = i; j < app.length; j++) {
    if (app[j] === '{') depth++;
    else if (app[j] === '}') {
      depth--;
      if (depth === 0) { ppSrc = app.slice(start, j + 1); break; }
    }
  }
  const feCtx = {
    ep: (w) => ({ month: w.slice(0, 7), weekNumber: Number(w.slice(-1)) }),
    $f: (m, w) => `${m}-W${w}`,
  };
  vm.createContext(feCtx);
  vm.runInContext(ppSrc, feCtx);
  const live = {
    id: 'quiz-2027-01-W1-fms-selamet', weekKey: '2027-01-W1', month: '2027-01',
    weekNumber: 1, team: 'FMS', username: 'selamet', nama: 'Selamet Efendi',
    correctCount: 3, totalQuestions: 5, score: 60,
    answers: { 'fms-w1-q3': 2, 'fms-w1-q4': 3 },
    submittedAt: '2027-01-02T07:43:00.000Z', createdAt: 1798875780000,
    quizFeedback: [
      { id: 'fms-w1-q3', selectedDisplayIndex: 2, selectedOriginalIndex: 1, correctDisplayIndex: 2, correctOriginalIndex: 1, isCorrect: true, explanation: 'Pembahasan resmi server soal 3.' },
      { id: 'fms-w1-q4', selectedDisplayIndex: 3, selectedOriginalIndex: 0, correctDisplayIndex: 1, correctOriginalIndex: 2, isCorrect: false, explanation: 'Pembahasan resmi server soal 4.' },
    ],
  };
  const normalized = feCtx.pp(live);
  assert.ok(Array.isArray(normalized.quizFeedback), 'quizFeedback tidak boleh dibuang normalizer');
  assert.strictEqual(normalized.quizFeedback.length, 2);
  assert.strictEqual(normalized.quizFeedback[0].explanation, 'Pembahasan resmi server soal 3.');
  assert.strictEqual(normalized.quizFeedback[1].isCorrect, false);
  // Fallback komponen membaca Me.quizFeedback hasil normalisasi ini.
  const byId = Object.fromEntries(normalized.quizFeedback.map((f) => [f.id, f]));
  assert.ok(byId['fms-w1-q4'].explanation.includes('soal 4'));
});

check('System Ops menampilkan pengingat atau error-nya, bukan diam', () => {
  assert.ok(panel.includes('Pengingat approve kuis'));
  assert.ok(panel.includes('quizReminderError'));
  assert.ok(panel.includes('gagal dimuat'));
  assert.ok(panel.includes('Pool aktif total (bawaan+custom)'));
  assert.ok(panel.includes('minRemainingUnseen'));
});

check('backend Rev.34, RPC feedback terdaftar, cache v91', () => {
  assert.ok(gas.includes("const BACKEND_API_VERSION_ = 'Rev.34';"));
  assert.ok(gas.includes('getWeeklyQuizFeedback: getWeeklyQuizFeedback'));
  assert.ok(sw.includes('v91-kuis-feedback-normalizer'));
});

console.log(`\n${passed} test feedback riwayat lulus.`);
