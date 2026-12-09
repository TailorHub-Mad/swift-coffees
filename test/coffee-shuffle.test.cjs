const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const handlerPath = require.resolve('../api/coffee-shuffle.ts');
const { outputText } = ts.transpileModule(fs.readFileSync(handlerPath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

async function invoke({ secret, authorization, method = 'GET' }) {
  const logs = [];
  const response = {
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
  };
  const exports = {};
  const capture = (...args) => logs.push(args);
  vm.runInNewContext(outputText, {
    exports,
    require: (id) => {
      if (['@slack/web-api', 'googleapis', '../src/utils', '../src/constants'].includes(id)) {
        return new Proxy({}, {
          get: () => { throw new Error('Unexpected access to shuffle dependencies'); },
        });
      }
      throw new Error('Unexpected import: ' + id);
    },
    process: { env: secret === undefined ? {} : { CRON_SECRET: secret } },
    // A valid request reaches the timing guard but never invokes real integrations.
    Date: class extends Date { toLocaleString() { return '11'; } },
    console: { log: capture, warn: capture, error: capture },
  }, { filename: handlerPath });
  await exports.default({ headers: { authorization }, method }, response);
  return { code: response.code, body: JSON.parse(JSON.stringify(response.body)), logs };
}

test('rejected authorization logs no credentials', async () => {
  const secret = 'configured-test-secret';
  for (const authorization of [undefined, 'Bearer caller-test-secret']) {
    assert.deepEqual(await invoke({ secret, authorization }), {
      code: 401, body: { error: 'Unauthorized' }, logs: [],
    });
  }
});

test('missing or blank secret fails closed', async () => {
  for (const secret of [undefined, '', '   ']) {
    const { code, logs } = await invoke({ secret, authorization: 'Bearer ' + secret });
    assert.equal(code, 401);
    assert.deepEqual(logs, []);
  }
});

test('valid authorization preserves the method and timing guards', async () => {
  const secret = 'configured-test-secret';
  const authorization = 'Bearer ' + secret;
  assert.equal((await invoke({ secret, authorization, method: 'POST' })).code, 405);
  const { code, body, logs } = await invoke({ secret, authorization });
  assert.equal(code, 200);
  assert.deepEqual(body, { skipped: true, reason: 'Not noon in Madrid' });
  assert.doesNotMatch(JSON.stringify(logs), /configured-test-secret/);
});
