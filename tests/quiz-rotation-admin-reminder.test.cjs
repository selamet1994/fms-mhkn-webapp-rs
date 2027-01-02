// Uji lokal rotasi soal bulanan anti-ulang + pengingat admin (2027-01-02).
// Mengekstrak fungsi asli backend (Code.gs) dan frontend (legacy/app.js),
// tanpa menyentuh data produksi/Sheets live.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const gas = fs.readFileSync(path.join(ROOT, 'backend/Code.gs'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'public/legacy/app.js'), 'utf8');

function extractFn(src, name, fromIndex = 0) {
  const start = src.indexOf('function ' + name + '(', fromIndex);
  assert(start !== -1, 'function not found: ' + name);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error('unbalanced: ' + name);
}

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log('PASS', name);
}

// ---------- Backend ----------
const backendCtx = {
  console,
  __catalog: [],
  __custom: [],
  __submissions: [],
  quizRotationCatalog_: () => backendCtx.__catalog,
  readWeeklyQuizQuestionsFromSheet_: () => backendCtx.__custom,
  readWeeklyQuizSubmissionsFromSheet_: () => backendCtx.__submissions,
  quizQuestionStatus_: (q) => {
    const s = String((q && q.status) || '').trim().toUpperCase();
    return s === '' ? 'APPROVED' : (['APPROVED', 'DRAFT', 'REJECTED'].includes(s) ? s : 'DRAFT');
  },
  quizQuestionActive_: (q) => !(q && (q.active === false || q.active === 0)),
};
vm.createContext(backendCtx);
vm.runInContext(
  [
    extractFn(gas, 'quizNormalizeTeam_'),
    extractFn(gas, 'quizClampWeekNumber_'),
    extractFn(gas, 'quizHashSeed_'),
    extractFn(gas, 'quizRotationHistory_'),
    extractFn(gas, 'quizRotationSelect_'),
    extractFn(gas, 'quizAdminReminderSummary_'),
  ].join('\n'),
  backendCtx
);

function catalog(team, perWeek) {
  const out = [];
  for (let w = 1; w <= 4; w++) {
    for (let q = 1; q <= perWeek[w - 1]; q++) {
      out.push({ id: `${team === 'FMS' ? 'fms' : 'bio'}-w${w}-q${q}`, team, weekNumber: w });
    }
  }
  return out;
}
const fmsCatalog = catalog('FMS', [7, 13, 10, 8]); // pool aktif FMS sesudah peta SPO = 38 (30 bawaan + 8 custom approved)
const bioCatalog = catalog('BIOMEDIS', [10, 10, 11, 11]); // pool aktif Biomedis sesudah peta SPO = 42 (39 bawaan + 3 custom approved)
const allCatalog = [...fmsCatalog, ...bioCatalog];

function historyFrom(idsByWeekKey, username = 'budi', team = 'FMS') {
  const subs = Object.entries(idsByWeekKey).map(([weekKey, ids]) => ({
    username, team, weekKey,
    answers: Object.fromEntries(ids.map((id) => [id, 0])),
  }));
  return subs;
}

check('peserta baru: 5 soal topik minggu ini, deterministik per akun/periode', () => {
  const opts = { username: 'budi', team: 'FMS', weekKey: '2027-01-W1', weekNumber: 1, count: 5 };
  const a = backendCtx.quizRotationSelect_(allCatalog, {}, opts);
  const b = backendCtx.quizRotationSelect_(allCatalog, {}, opts);
  assert.strictEqual(a.questionIds.join(','), b.questionIds.join(','));
  assert.strictEqual(a.questionIds.length, 5);
  assert.ok(a.questionIds.every((id) => id.startsWith('fms-w1-')));
  assert.strictEqual(a.expandedTopicCount, 0);
  assert.strictEqual(a.repeatedCount, 0);
  assert.strictEqual(a.poolActiveTotal, 38);
  assert.strictEqual(a.remainingUnseenAfter, 33);
});

check('riwayat sebagian: soal belum pernah didahulukan, tidak ada ulangan', () => {
  const jan = backendCtx.quizRotationSelect_(allCatalog, {}, {
    username: 'budi', team: 'FMS', weekKey: '2027-01-W1', weekNumber: 1, count: 5,
  });
  const subs = historyFrom({ '2027-01-W1': jan.questionIds });
  const hist = backendCtx.quizRotationHistory_(subs, 'budi', 'FMS', '2027-02-W1');
  const feb = backendCtx.quizRotationSelect_(allCatalog, hist, {
    username: 'budi', team: 'FMS', weekKey: '2027-02-W1', weekNumber: 1, count: 5,
  });
  // Topik W1 FMS aktif 7 soal: sisa belum pernah 2, lalu perluas topik lain.
  assert.strictEqual(feb.repeatedCount, 0);
  assert.ok(feb.questionIds.every((id) => !jan.questionIds.includes(id)));
  assert.strictEqual(feb.expandedTopicCount, 3);
  assert.match(feb.reason, /topik minggu lain/);
});

check('ganti minggu dan bulan: 7 minggu FMS tanpa ulangan, minggu ke-8 sisa 3 baru + 2 ulangan', () => {
  const subs = [];
  const seen = new Set();
  const periods = [
    ['2027-01-W1', 1], ['2027-01-W2', 2], ['2027-01-W3', 3], ['2027-01-W4', 4],
    ['2027-02-W1', 1], ['2027-02-W2', 2], ['2027-02-W3', 3],
  ];
  for (const [weekKey, weekNumber] of periods) {
    const hist = backendCtx.quizRotationHistory_(subs, 'budi', 'FMS', weekKey);
    const plan = backendCtx.quizRotationSelect_(allCatalog, hist, {
      username: 'budi', team: 'FMS', weekKey, weekNumber, count: 5,
    });
    assert.strictEqual(plan.repeatedCount, 0, weekKey);
    plan.questionIds.forEach((id) => { assert.ok(!seen.has(id), id); seen.add(id); });
    subs.push(...historyFrom({ [weekKey]: plan.questionIds }));
  }
  assert.strictEqual(seen.size, 35);
  // Minggu ke-8: sisa 3 soal baru lalu 2 ulangan siklus baru.
  const hist = backendCtx.quizRotationHistory_(subs, 'budi', 'FMS', '2027-02-W4');
  const cycle2 = backendCtx.quizRotationSelect_(allCatalog, hist, {
    username: 'budi', team: 'FMS', weekKey: '2027-02-W4', weekNumber: 4, count: 5,
  });
  assert.strictEqual(cycle2.repeatedCount, 2);
  assert.match(cycle2.reason, /siklus baru/);
  assert.strictEqual(cycle2.remainingUnseenAfter, 0);
});

check('Biomedis terpisah dari FMS dan pool 42', () => {
  const plan = backendCtx.quizRotationSelect_(allCatalog, {}, {
    username: 'rio', team: 'BIOMEDIS', weekKey: '2027-01-W3', weekNumber: 3, count: 5,
  });
  assert.strictEqual(plan.poolActiveTotal, 42);
  assert.ok(plan.questionIds.every((id) => id.startsWith('bio-w3-')));
});

check('paket periode berjalan stabil walau sudah submit periode itu', () => {
  const plan = backendCtx.quizRotationSelect_(allCatalog, {}, {
    username: 'budi', team: 'FMS', weekKey: '2027-01-W1', weekNumber: 1, count: 5,
  });
  const subs = historyFrom({ '2027-01-W1': plan.questionIds });
  const hist = backendCtx.quizRotationHistory_(subs, 'budi', 'FMS', '2027-01-W1');
  assert.strictEqual(Object.keys(hist).length, 0);
});

check('pengingat admin backend: draft per tim/minggu, pool, peringatan habis', () => {
  backendCtx.__catalog = allCatalog;
  backendCtx.__custom = [
    { id: 'd1', team: 'FMS', weekNumber: 1, status: 'DRAFT', active: true, createdAt: 1000 },
    { id: 'd2', team: 'FMS', weekNumber: 1, status: 'DRAFT', active: true, createdAt: 2000 },
    { id: 'd3', team: 'BIOMEDIS', weekNumber: 3, status: 'DRAFT', active: true, createdAt: 3000 },
    { id: 'r1', team: 'FMS', weekNumber: 2, status: 'REJECTED', active: true },
    { id: 'a1', team: 'FMS', weekNumber: 2, status: 'APPROVED', active: true },
  ];
  backendCtx.__submissions = historyFrom({
    '2027-01-W1': fmsCatalog.slice(0, 33).map((q) => q.id),
  });
  const s = backendCtx.quizAdminReminderSummary_();
  assert.strictEqual(s.draftTotal, 3);
  assert.strictEqual(s.teams.FMS.byWeek[1].draft, 2);
  assert.strictEqual(s.teams.BIOMEDIS.byWeek[3].draft, 1);
  assert.strictEqual(s.teams.FMS.activeTotal, 38);
  assert.strictEqual(s.teams.BIOMEDIS.activeTotal, 42);
  assert.strictEqual(s.teams.FMS.minRemainingUnseen, 5);
  assert.strictEqual(s.teams.FMS.poolLow, true);
  assert.strictEqual(s.needsReview, true);
  // Setelah approve/reject semua draft, pengingat draft hilang.
  backendCtx.__custom = backendCtx.__custom.map((q) =>
    q.status === 'DRAFT' ? { ...q, status: 'REJECTED' } : q);
  const s2 = backendCtx.quizAdminReminderSummary_();
  assert.strictEqual(s2.draftTotal, 0);
});

// ---------- Frontend ----------
const frontendCtx = {
  console,
  Bp: allCatalog.map((q) => ({
    ...q, topic: 'Topik', question: 'Soal ' + q.id,
    options: ['A', 'B', 'C', 'D'], correctIndex: null, explanation: '',
    status: 'APPROVED', active: true,
  })),
  Rp: { FMS: { 1: 'F1', 2: 'F2', 3: 'F3', 4: 'F4' }, BIOMEDIS: { 1: 'B1', 2: 'B2', 3: 'B3', 4: 'B4' } },
  Up: { critical: 0, warning: 1, info: 2 },
  Gp: () => '2027-01-02',
  Qf: () => 1,
  tp: (k) => k,
  xu: () => ({ state: 'aman' }),
  _fmsQuizIsDisabled: () => false, // Bp uji sudah hanya soal aktif
};
vm.createContext(frontendCtx);
vm.runInContext(
  [
    extractFn(app, '_fmsQuizStatus', 530000),
    extractFn(app, '_fmsQuizActive', 530000),
    extractFn(app, 'ap', 530000),
    extractFn(app, 'op', 530000),
    extractFn(app, 'sp', 530000),
    extractFn(app, 'ep', 530000),
    extractFn(app, '$f', 530000),
    extractFn(app, '_fmsQuizRotationCatalog', 530000),
    extractFn(app, '_fmsQuizRotationHistory', 530000),
    extractFn(app, '_fmsQuizRotationSelect', 530000),
    extractFn(app, '_fmsQuizAdminReminder', 530000),
    extractFn(app, 'rp', 530000),
    extractFn(app, 'lp', 530000),
    extractFn(app, 'Kp', 530000),
  ].join('\n'),
  frontendCtx
);

check('frontend lp sama persis dengan backend untuk akun/periode sama', () => {
  const pkg = frontendCtx.lp({
    weekKey: '2027-01-W1', team: 'FMS', technicianKey: 'budi', count: 5,
    customQuestions: [], submissions: [],
  });
  const plan = backendCtx.quizRotationSelect_(allCatalog, {}, {
    username: 'budi', team: 'FMS', weekKey: '2027-01-W1', weekNumber: 1, count: 5,
  });
  assert.strictEqual([...pkg.questions.map((q) => q.id)].sort().join(','), [...plan.questionIds].sort().join(','));
  assert.strictEqual(pkg.totalPoolCount, 38);
  assert.strictEqual(pkg.remainingUnseenAfter, 33);
  // Kunci tidak dibuka sebelum submit untuk soal bawaan tersanitasi.
  assert.ok(pkg.questions.every((q) => q.correctIndex === null));
});

check('frontend: draft/rejected/nonaktif tidak masuk pool rotasi', () => {
  const custom = [
    { id: 'draft1', team: 'FMS', weekNumber: 1, topic: 'T', question: 'Draft?', options: ['A','B','C','D'], correctIndex: 0, explanation: 'x', status: 'DRAFT', active: true },
    { id: 'rej1', team: 'FMS', weekNumber: 1, topic: 'T', question: 'Reject?', options: ['A','B','C','D'], correctIndex: 0, explanation: 'x', status: 'REJECTED', active: true },
    { id: 'off1', team: 'FMS', weekNumber: 1, topic: 'T', question: 'Off?', options: ['A','B','C','D'], correctIndex: 0, explanation: 'x', status: 'APPROVED', active: false },
    { id: 'ok1', team: 'FMS', weekNumber: 1, topic: 'T', question: 'OK?', options: ['A','B','C','D'], correctIndex: null, explanation: '', status: 'APPROVED', active: true },
  ];
  const catalogFe = frontendCtx._fmsQuizRotationCatalog(custom);
  const ids = catalogFe.map((q) => q.id);
  assert.ok(!ids.includes('draft1') && !ids.includes('rej1') && !ids.includes('off1'));
  assert.ok(ids.includes('ok1'));
});

check('frontend pengingat admin: berkurang setelah approve, hilang setelah semua ditinjau', () => {
  let custom = [
    { id: 'd1', team: 'FMS', weekNumber: 2, status: 'DRAFT', active: true, createdAt: 1000 },
    { id: 'd2', team: 'BIOMEDIS', weekNumber: 4, status: 'DRAFT', active: true, createdAt: 2000 },
  ];
  let s = frontendCtx._fmsQuizAdminReminder(custom, frontendCtx.Bp, []);
  assert.strictEqual(s.draftTotal, 2);
  assert.strictEqual(s.teams.FMS.byWeek[2].draft, 1);
  assert.strictEqual(s.teams.BIOMEDIS.byWeek[4].draft, 1);
  assert.strictEqual(s.teams.FMS.activeTotal, 38);
  custom = [{ ...custom[0], status: 'APPROVED' }, custom[1]];
  s = frontendCtx._fmsQuizAdminReminder(custom, frontendCtx.Bp, []);
  assert.strictEqual(s.draftTotal, 1);
  assert.strictEqual(s.teams.FMS.activeTotal, 39);
  custom = [custom[0], { ...custom[1], status: 'REJECTED' }];
  s = frontendCtx._fmsQuizAdminReminder(custom, frontendCtx.Bp, []);
  assert.strictEqual(s.draftTotal, 0);
});

check('notifikasi web: admin melihat pengingat draft, teknisi tidak', () => {
  const base = {
    now: new Date(2027, 0, 2), inventory: [], reports: [],
    ppmHvacPlans: {}, ppmMepPlans: {}, ppmPanelPlans: {}, ppmSipilPlans: {},
    biomedisData: { assets: [], repairs: [] },
    weeklyQuizSubmissions: [],
    weeklyQuizQuestions: [
      { id: 'd1', team: 'FMS', weekNumber: 1, status: 'DRAFT', active: true, createdAt: 1000 },
    ],
  };
  const adminNotifs = frontendCtx.Kp({ ...base, session: { username: 'admin', role: 'admin' } });
  const draftNotif = adminNotifs.find((n) => n.id === 'notif-quiz-admin-draft');
  assert.ok(draftNotif, 'admin harus melihat notifikasi draft');
  assert.strictEqual(draftNotif.badgeCount, 1);
  assert.strictEqual(draftNotif.targetView, 'weekly-quiz');
  const techNotifs = frontendCtx.Kp({ ...base, session: { username: 'budi', role: 'user' } });
  assert.ok(!techNotifs.some((n) => n.id.startsWith('notif-quiz-admin')));
  // Sumber UI: banner hanya untuk admin (d) dan badge di tab Bank Soal.
  assert.ok(app.includes('d&&quizAdminReminder&&(quizAdminReminder.draftTotal>0||quizAdminReminder.poolLow)'));
  assert.ok(app.includes('quizAdminReminder.draftTotal,` draft`'));
  assert.ok(app.includes('notif-quiz-admin-draft'));
});

check('backend: RPC pengingat khusus admin, rotasi boleh saat lock, tanpa WA/email', () => {
  assert.ok(gas.includes('function getQuizAdminReminder(actorRole)'));
  assert.ok(gas.includes('assertAdminActorRole_(actorRole);\n  return { ok: true, reminder: quizAdminReminderSummary_'));
  assert.ok(gas.includes('getQuizRotationPlan: true'));
  assert.ok(gas.includes('getQuizAdminReminder: getQuizAdminReminder'));
  const rotationSection = gas.slice(gas.indexOf('ROTASI SOAL BULANAN ANTI-ULANG'),
    gas.indexOf('LOCK AMAN KUIS MINGGUAN'));
  assert.ok(!/MailApp|sendEmail|whatsapp|wa\.me/i.test(rotationSection));
});

console.log(`\n${passed} test rotasi+pengingat admin lulus.`);
