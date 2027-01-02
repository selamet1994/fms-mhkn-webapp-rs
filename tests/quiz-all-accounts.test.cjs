// Audit semua kategori akun + regresi Lock timeout Eryputra (Rev.36).
// Mock Sheets/LockService lokal; tidak menyentuh data produksi.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const repo = path.join(__dirname, '..');
const gas = fs.readFileSync(path.join(repo, 'backend/Code.gs'), 'utf8');
const app = fs.readFileSync(path.join(repo, 'public/legacy/app.js'), 'utf8');
const sw = fs.readFileSync(path.join(repo, 'public/sw.js'), 'utf8');
const mainTs = fs.readFileSync(path.join(repo, 'src/main.ts'), 'utf8');
const panel = fs.readFileSync(path.join(repo, 'src/modules/SystemOpsPanel.tsx'), 'utf8');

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

const headers = ['id','weekKey','month','weekNumber','team','username','nama','nik','timUnit','correctCount','totalQuestions','score','answersJson','submittedAt','createdAt','rotationExpandedTopic','rotationRepeatedCount','rotationRemainingUnseen','rotationReason','feedbackJson'];
let submissionRows = [headers.slice()];
let lockMode = 'ok';
let lockWaitCalls = 0;
let onLockTimeout = null;

const submissionSheet = {
  getDataRange: () => ({ getValues: () => submissionRows.map((r) => r.slice()) }),
  appendRow: (row) => submissionRows.push(row.slice()),
  getRange: (row) => ({
    setValues: ([values]) => { submissionRows[row - 1] = values.slice(); },
  }),
};

const userRows = [
  ['id','nama','nik','username','pin','role','jabatan','status','updatedAt','tim','avatar'],
  ['1','Selamet Efendi','','selamet','','admin','Kepala Unit FMS','Aktif','','HVAC',''],
  ['2','Helen Distiana Fitri','','helen','','admin','Teknisi Lapangan','Aktif','','BIOMEDIS',''],
  ['3','Kanit User','','kanituser','','user','Kepala Unit FMS','Aktif','','',''],
  ['4','Hilman Sholeh','','hilman','','user','Teknisi Lapangan','Aktif','','HVAC',''],
  ['5','Ery Putra Ramadhan','','eryputra','','user','Teknisi Lapangan','Aktif','','',''],
  ['6','Eky Juniarzon','','eky','','user','Teknisi Lapangan','Aktif','','BIOMEDIS',''],
  ['7','Nonaktif Varian','','nonaktif','','user','Teknisi Lapangan','tidak aktif','','HVAC',''],
  ['8','Elektromedik User','','elektro','','user','Teknisi Elektromedik','Aktif','','',''],
];
const usersSheet = {
  getLastRow: () => userRows.length,
  getDataRange: () => ({ getValues: () => userRows.map((r) => r.slice()) }),
};
const ss = {
  getSheetByName: (name) => name === 'Users' ? usersSheet : name === 'Kuis_Mingguan' ? submissionSheet : null,
};

const sessions = {
  selamet: { username: 'selamet', role: 'ADMIN' },
  helen: { username: 'helen', role: 'ADMIN' },
  kanituser: { username: 'kanituser', role: 'USER' },
  hilman: { username: 'hilman', role: 'USER' },
  eryputra: { username: 'eryputra', role: 'USER' },
  eky: { username: 'eky', role: 'USER' },
  nonaktif: { username: 'nonaktif', role: 'USER' },
  elektro: { username: 'elektro', role: 'USER' },
  ghost: { username: 'ghost', role: 'USER' },
  tamu: { username: 'tamu', role: 'TAMU' },
};

const builtinTuples = Array.from({ length: 80 }, (_, i) => [
  `Soal ${i}?`, 'A1', 'B1', 'C1', 'D1', i % 4,
  `Jawaban benar ${'ABCD'[i % 4]}. Pembahasan ${i}. Pilihan A salah. Pilihan B salah. Pilihan C salah. Pilihan D salah.`,
]);
const disabled = JSON.parse(gas.match(/var QUIZ_DISABLED_QUESTION_IDS_ = (\[[^\]]*\]);/)[1]);

const ctx = {
  console,
  BUILTIN_WEEKLY_QUESTION_TUPLES_: builtinTuples,
  QUIZ_DISABLED_QUESTION_IDS_: disabled,
  SHEET_USERS: 'Users',
  WEEKLY_QUIZ_SUBMISSIONS_SHEET_NAME: 'Kuis_Mingguan',
  WEEKLY_QUIZ_QUESTIONS_SHEET_NAME: 'Bank_Soal_Kuis',
  APP_TIMEZONE_: 'Asia/Jakarta',
  QUIZ_LOCK_PROP_KEY_: 'FMS_QUIZ_LOCK_CONFIG_V1',
  Utilities: {
    formatDate: (d, tz, fmt) => {
      const wib = new Date(d.getTime() + 7 * 3600000);
      if (fmt === 'yyyy-MM') return wib.toISOString().slice(0, 7);
      if (fmt === 'd') return String(wib.getUTCDate());
      return wib.toISOString();
    },
  },
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: () => JSON.stringify({ enabled: false, lockStartsAt: '', graceDays: 0 }),
    }),
  },
  LockService: {
    getScriptLock: () => ({
      waitLock: () => {
        lockWaitCalls++;
        if (lockMode === 'timeout') {
          if (onLockTimeout) onLockTimeout();
          throw new Error('Lock timeout');
        }
      },
      releaseLock: () => {},
    }),
  },
  SpreadsheetApp: { flush: () => {} },
  assertWritableActorRole_: (token) => {
    const session = sessions[token];
    if (!session) throw new Error('Sesi login tidak valid atau kedaluwarsa. Silakan login ulang.');
    if (session.role === 'TAMU') throw new Error('Akses Ditolak: Akun Tamu hanya dapat melihat data.');
    return session;
  },
  getSpreadsheet_: () => ss,
  ensureWeeklyQuizSubmissionsSheet_: () => submissionSheet,
  readWeeklyQuizQuestionsFromSheet_: () => [],
  stripLeadingQuote_: (v) => String(v == null ? '' : v).replace(/^'/, ''),
  sanitizeSheetText_: (v, max) => String(v || '').slice(0, max || 500),
};
vm.createContext(ctx);
const fns = [
  'normalizeUserStatus_', 'quizBuiltinId_', 'quizBuiltinDisabled_', 'quizQuestionStatus_',
  'quizQuestionActive_', 'quizNormalizeTeam_', 'quizClampWeekNumber_', 'quizValidWeekKey_',
  'quizAnswersEqual_', 'quizTeamForProfile_', 'readWeeklyQuizSubmissionsFromSheet_',
  'quizRotationCatalog_', 'quizRotationHistory_', 'quizHashSeed_', 'quizRotationSelect_',
  'quizCurrentWeekKey_', 'quizRotationPlan_', 'quizAdminReminderSummary_',
  'quizLockDefaultConfig_', 'readQuizLockConfig_', 'quizLockEffectiveAtMs_',
  'quizIsKanitProfile_', 'quizLockEvaluate_', 'quizSeededRandom_', 'quizShuffledIndices_',
  'quizAnswerKeyMap_', 'quizExplanationForDisplay_', 'quizFeedbackForSubmission_',
  'getQuizSubmitterProfile_', 'saveWeeklyQuizSubmission',
];
vm.runInContext(fns.map((n) => extractFn(gas, n)).join('\n'), ctx);

let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`PASS ${name}`); }
const weekKey = ctx.quizCurrentWeekKey_(Date.now());

function answersFor(username, team) {
  const plan = ctx.quizRotationPlan_(ss, username, team, weekKey, 5);
  return Object.fromEntries(plan.questionIds.map((id) => [id, 0]));
}
function submit(username, team, answers, extra = {}) {
  return ctx.saveWeeklyQuizSubmission({
    id: `quiz-${weekKey}-${team.toLowerCase()}-${username}`,
    weekKey, team, username, answers,
    totalQuestions: 5, submittedAt: new Date().toISOString(), createdAt: Date.now(),
    ...extra,
  }, username);
}

check('matriks akun: admin/Kanit/FMS/teknisi umum/Biomedis/Elektromedik submit diterima tim profil', () => {
  const cases = [
    ['selamet', 'FMS'], ['helen', 'BIOMEDIS'], ['kanituser', 'FMS'],
    ['hilman', 'FMS'], ['eryputra', 'FMS'], ['eky', 'BIOMEDIS'], ['elektro', 'BIOMEDIS'],
  ];
  for (const [username, team] of cases) {
    const res = submit(username, team, answersFor(username, team));
    assert.strictEqual(res.ok, true, username);
    assert.strictEqual(res.team, team, username);
    assert.strictEqual(res.quizFeedback.length, 5, username);
    assert.strictEqual(res.quizLock.completed, true, username);
    assert.strictEqual(res.quizLock.enabled, false, 'lock tetap nonaktif');
    res.quizFeedback.forEach((f) => {
      assert.ok(f.explanation.includes(`Jawaban benar ${'ABCD'[f.correctDisplayIndex]}`), `${username} huruf pembahasan`);
    });
  }
  assert.strictEqual(submissionRows.length, 1 + cases.length);
});

check('retry Eryputra sesudah tersimpan idempoten walau lock sibuk, tidak dobel', () => {
  const before = submissionRows.length;
  lockMode = 'timeout';
  const res = submit('eryputra', 'FMS', answersFor('eryputra', 'FMS'));
  lockMode = 'ok';
  assert.strictEqual(res.alreadySaved, true);
  assert.strictEqual(res.quizLock.completed, true);
  assert.strictEqual(submissionRows.length, before);
});

check('submit ulang jawaban berbeda ditolak, skor lama tidak berubah', () => {
  const answers = answersFor('eryputra', 'FMS');
  const firstId = Object.keys(answers)[0];
  answers[firstId] = 1;
  const before = submissionRows.map((r) => r.slice());
  assert.throws(() => submit('eryputra', 'FMS', answers), /sudah tersimpan/);
  assert.deepStrictEqual(submissionRows, before);
});

check('lock timeout saat request kembar menyimpan: status selesai terbaca', () => {
  const username = 'hilman';
  // Hapus hasil hilman agar jalur tulis baru teruji.
  submissionRows = submissionRows.filter((r, i) => i === 0 || r[5] !== `'${username}`);
  const answers = answersFor(username, 'FMS');
  lockMode = 'timeout';
  onLockTimeout = () => {
    submissionRows.push([
      `'quiz-${weekKey}-fms-${username}`, `'${weekKey}`, `'${weekKey.slice(0, 7)}`,
      Number(weekKey.slice(-1)), 'FMS', `'${username}`, 'Hilman Sholeh', '', 'HVAC',
      3, 5, 60, JSON.stringify(answers), new Date().toISOString(), Date.now(), 0, 0, 30, '', '[]',
    ]);
  };
  const res = submit(username, 'FMS', answers);
  lockMode = 'ok'; onLockTimeout = null;
  assert.strictEqual(res.alreadySaved, true);
  assert.strictEqual(res.score, 60);
  assert.strictEqual(res.quizLock.completed, true);
});

check('lock timeout tanpa simpanan: pesan jelas, tidak ada baris baru', () => {
  submissionRows = submissionRows.filter((r, i) => i === 0 || r[5] !== `'kanituser`);
  const before = submissionRows.length;
  lockMode = 'timeout';
  assert.throws(
    () => submit('kanituser', 'FMS', answersFor('kanituser', 'FMS')),
    /Server sedang sibuk.*belum tersimpan.*Kirim lagi/
  );
  lockMode = 'ok';
  assert.strictEqual(submissionRows.length, before);
});

check('penolakan aman: tim salah, periode salah, 1 jawaban, ID asing, nonaktif, ghost, tamu', () => {
  assert.throws(() => submit('eky', 'FMS', answersFor('eky', 'FMS')), /terkunci ke Tim BIOMEDIS/);
  assert.throws(() => submit('hilman', 'FMS', answersFor('hilman', 'FMS'), { weekKey: '2027-13-W1' }), /periode kuis tidak dikenal/);
  assert.throws(() => submit('hilman', 'FMS', answersFor('hilman', 'FMS'), { weekKey: '2026-12-W4' }), /periode berjalan/);
  const one = answersFor('kanituser', 'FMS');
  delete one[Object.keys(one)[0]];
  assert.throws(() => submit('kanituser', 'FMS', one), /Paket soal berubah atau belum lengkap/);
  const foreign = answersFor('kanituser', 'FMS');
  foreign['soal-asing'] = foreign[Object.keys(foreign)[0]];
  delete foreign[Object.keys(foreign)[0]];
  assert.throws(() => submit('kanituser', 'FMS', foreign), /Paket soal berubah atau belum lengkap/);
  assert.throws(() => submit('nonaktif', 'FMS', answersFor('nonaktif', 'FMS')), /Nonaktif/);
  assert.throws(() => submit('ghost', 'FMS', answersFor('ghost', 'FMS')), /tidak ditemukan/);
  assert.throws(() => submit('tamu', 'FMS', answersFor('tamu', 'FMS')), /Tamu/);
});

check('lock hanya untuk cek race + tulis, bukan pembacaan berat', () => {
  const fn = extractFn(gas, 'saveWeeklyQuizSubmission');
  const lockAt = fn.indexOf('lock.waitLock');
  assert.ok(lockAt > fn.indexOf('quizRotationPlan_'));
  assert.ok(lockAt > fn.indexOf('quizAnswerKeyMap_'));
  const inside = fn.slice(lockAt, fn.indexOf('} catch (err)'));
  assert.ok(!inside.includes('getQuizSubmitterProfile_'));
  assert.ok(!inside.includes('quizAnswerKeyMap_'));
  assert.ok(!inside.includes('quizRotationPlan_'));
  assert.ok(!inside.includes('filterQuizSubmissionsForSession_'));
  assert.ok(app.includes('server sedang sibuk'));
  assert.ok(app.includes('timeoutMs:6e4'));
});

check('snapshot feedback, huruf E/F, reminder week rusak tidak crash', () => {
  const item = {
    username: 'eryputra', team: 'FMS', weekKey,
    answers: { hilang: 0 },
    feedbackSnapshot: [{ id: 'hilang', selectedDisplayIndex: 0, selectedOriginalIndex: 2, correctDisplayIndex: 1, correctOriginalIndex: 3, isCorrect: false, explanation: 'Jawaban benar B. Snapshot.' }],
  };
  assert.strictEqual(ctx.quizFeedbackForSubmission_(ss, item)[0].explanation, 'Jawaban benar B. Snapshot.');
  assert.strictEqual(
    ctx.quizExplanationForDisplay_('Jawaban yang benar adalah e. pilihan a salah. Opsi F salah.', [5, 4, 3, 2, 1, 0]),
    'Jawaban yang benar adalah B. pilihan F salah. Opsi A salah.'
  );
  ctx.readWeeklyQuizQuestionsFromSheet_ = () => [
    { id: 'draft-aneh', team: 'Biomedis', weekNumber: 99, status: 'DRAFT', active: true, createdAt: 1 },
  ];
  const reminder = ctx.quizAdminReminderSummary_(ss);
  assert.strictEqual(reminder.teams.BIOMEDIS.byWeek[4].draft, 1);
  ctx.readWeeklyQuizQuestionsFromSheet_ = () => [];
});

check('lock config rusak fail-open, Wakil Kepala Unit tidak bebas, Kanit bebas', () => {
  const cfg = { enabled: true, lockStartsAt: '', graceDays: 0, enabledAt: '' };
  let st = ctx.quizLockEvaluate_({ config: cfg, nowMs: Date.now(), role: 'USER', profileTeam: 'FMS', completed: false, weekKey });
  assert.strictEqual(st.state, 'config-error');
  assert.strictEqual(st.locked, false);
  assert.strictEqual(ctx.quizIsKanitProfile_('Wakil Kepala Unit FMS'), false);
  assert.strictEqual(ctx.quizIsKanitProfile_('Kepala Unit FMS'), true);
  assert.strictEqual(ctx.quizIsKanitProfile_('KANIT FMS'), true);
});

check('SW/panel/main: update aman, cache FMS saja, WIB eksplisit, simpan terkunci sebelum termuat', () => {
  assert.ok(sw.includes('v93-kuis-semua-akun-lock-timeout'));
  assert.ok(sw.includes("key.startsWith(CACHE_PREFIX)"));
  assert.ok(sw.includes('event.waitUntil'));
  assert.ok(mainTs.includes('hadController'));
  assert.ok(mainTs.includes('fms-sw-update-banner'));
  assert.ok(panel.includes('isoToWibInput'));
  assert.ok(panel.includes('wibInputToIso'));
  assert.ok(panel.includes('quizLockLoaded'));
  assert.ok(panel.includes('confirmImmediate'));
  assert.ok(!app.includes('e.tim||Oe?.tim'));
});

console.log(`\n${passed} test semua akun + lock timeout lulus.`);
