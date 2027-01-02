// Regresi bug submit kuis 2027-01-02: runner Proxy tidak boleh terkirim
// sebagai argumen RPC (JSON.stringify lalu memanggil toJSON sebagai RPC).
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'public/legacy/app.js'), 'utf8');
const bridge = fs.readFileSync(path.join(root, 'src/services/gasBridge.ts'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');

assert.ok(
  app.includes('saveRemote:async(e,t)=>{let n=await zb(n=>n.saveWeeklyQuizSubmission(e,t))'),
  'submit kuis harus meneruskan actorRole/token t, bukan runner'
);
assert.ok(
  !app.includes('zb(t=>t.saveWeeklyQuizSubmission(e,t))'),
  'pola shadowing runner lama tidak boleh kembali'
);
assert.ok(
  bridge.includes("prop === 'toJSON' || prop === 'then' || prop === 'catch' || prop === 'finally'"),
  'Proxy runner harus menolak properti serialisasi/Promise'
);
assert.ok(sw.includes('v90-kuis-feedback-riwayat-pengingat'), 'cache harus naik ke v90');

function makeRunner(calls) {
  return new Proxy({}, {
    get(_target, prop) {
      if (typeof prop !== 'string') return undefined;
      if (['toJSON', 'then', 'catch', 'finally'].includes(prop)) return undefined;
      if (prop.startsWith('with')) return () => makeRunner(calls);
      return (...args) => calls.push({ fn: prop, args });
    },
  });
}

const calls = [];
const runner = makeRunner(calls);
const save = (submission, actorRole) => {
  const invoke = (n) => n.saveWeeklyQuizSubmission(submission, actorRole);
  invoke(runner);
};
save({ id: 'contoh' }, 'TOKEN');
assert.strictEqual(calls.length, 1);
assert.strictEqual(calls[0].fn, 'saveWeeklyQuizSubmission');
assert.strictEqual(calls[0].args[1], 'TOKEN');
JSON.stringify({ rpc: true, fn: 'saveWeeklyQuizSubmission', args: [{ id: 'contoh' }, 'TOKEN'] });
JSON.stringify({ runner });
assert.strictEqual(calls.length, 1, 'serialisasi tidak boleh memicu RPC toJSON');

console.log('PASS submit kuis tidak memicu RPC toJSON');
