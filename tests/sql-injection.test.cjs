const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const express = require('express');
const { secureDatabase } = require('../services/database-security');
const { securityHeaders, validateRequest, validateId, rateLimiter, errorHandler } = require('../services/http-security');

const payloads = ["' OR 1=1 --", "'; DROP TABLE assets; --", "x' UNION SELECT password_hash FROM users --", "x' AND SLEEP(5) --", "O'Brien", 'Laptop \\ Office', '员工资产'];

test('all supplied values use prepared execution unchanged, including transaction connections', async () => {
  const calls = [];
  const raw = { query() { throw new Error('Text query must not receive user values'); },
    async execute(options, values) { calls.push({ sql: options.sql, values }); return [[]]; },
    async getConnection() { return this; } };
  const database = secureDatabase(raw);
  for (const client of [database, await database.getConnection()]) {
    for (const value of payloads) {
      await client.query('SELECT id FROM employees WHERE full_name = ?', [value]);
      assert.equal(calls.at(-1).sql, 'SELECT id FROM employees WHERE full_name = ?');
      assert.equal(calls.at(-1).values[0], value);
    }
  }
  for (const value of [{ toSqlString: () => '1 OR 1=1' }, { password: 1 }, ['nested'], NaN, Infinity]) {
    await assert.rejects(database.query('SELECT id FROM users WHERE username = ?', [value]), /Unable to complete/);
  }
  assert.equal(calls.length, payloads.length * 2);
});

test('metadata identifier query keeps the business value bound; driver errors lose sensitive properties', async () => {
  let call;
  const database = secureDatabase({ async query() {}, async execute(options, values) { call = { options, values }; return [[]]; } });
  await database.query('SELECT 1 FROM ??.?? WHERE ?? = ? LIMIT 1', ['prima', 'users', 'employee_id', "O'Brien"]);
  assert.equal(call.options.sql, 'SELECT 1 FROM `prima`.`users` WHERE `employee_id` = ? LIMIT 1');
  assert.deepEqual(call.values, ["O'Brien"]);
  await assert.rejects(database.query('SELECT 1 FROM ??.?? WHERE ?? = ? LIMIT 1', ['prima', 'users; DROP TABLE users', 'id', 1]));
  const secret = Object.assign(new Error('password=secret SELECT * FROM users at db.internal'), { sql: 'SELECT secret', sqlMessage: 'secret', code: 'ER_DUP_ENTRY' });
  const failing = secureDatabase({ async query() { throw secret; }, async execute() { throw secret; }, async getConnection() { throw secret; } });
  for (const operation of [() => failing.query('SELECT 1'), () => failing.query('SELECT ?', [1]), () => failing.getConnection()]) {
    await assert.rejects(operation(), error => error.code === 'ER_DUP_ENTRY' && !/secret|db.internal|SELECT/.test(error.message) && !error.sql && !error.sqlMessage && !error.cause);
  }
});

test('restore allowlists match live metadata and reject object-shaped cells before any writes', () => {
  const source = fs.readFileSync('server.js', 'utf8');
  const context = {};
  vm.runInNewContext(source.slice(source.indexOf('const DATABASE_BACKUP_FORMAT ='), source.indexOf("app.post('/api/backup/export'")), context);
  const definitions = new Map([['employees', { name: 'employees', columns: [{ name: 'id' }, { name: 'full_name' }] }]]);
  const backup = { format: 'prima-it-asset-management-backup', version: 1, tables: {
    employees: { columns: ['id', 'full_name'], rows: [{ id: 1, full_name: "O'Brien" }] }
  } };
  assert.equal(context.validateDatabaseBackup(backup, definitions), 1);
  for (const value of [{ toSqlString: 'DROP TABLE users' }, ['bad']]) {
    const invalid = structuredClone(backup);
    invalid.tables.employees.rows[0].full_name = value;
    assert.throws(() => context.validateDatabaseBackup(invalid, definitions), /invalid cell/);
  }
  const invalid = structuredClone(backup);
  invalid.tables['users; DROP TABLE assets'] = invalid.tables.employees;
  assert.throws(() => context.validateDatabaseBackup(invalid, definitions), /database structure/);
  invalid.tables = { employees: { ...backup.tables.employees, columns: ['id', 'password_hash'] } };
  assert.throws(() => context.validateDatabaseBackup(invalid, definitions), /not compatible/);
});

async function listen(app, work) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try { await work('http://127.0.0.1:' + server.address().port); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

test('HTTP validation rejects malformed IDs, nested values, pagination and sorting while preserving text', async () => {
  const app = express();
  app.use(securityHeaders, express.json(), validateRequest);
  app.param('id', validateId);
  app.all('/api/assets/:id', (req, res) => res.json({ body: req.body, query: req.query }));
  app.post('/api/auth/login', (req, res) => res.json({ ok: true }));
  app.use(errorHandler);
  await listen(app, async origin => {
    for (const suffix of ['/1%20OR%201=1', '/1.5', '/1e2', '/0', '/-1', '/9007199254740992', '/1?limit=1;DROP', '/1?page=NaN', '/1?search=a&search=b', '/1?sort_by=password_hash']) {
      assert.equal((await fetch(origin + '/api/assets' + suffix)).status, 400, suffix);
    }
    for (const body of [{ asset_name: { toSqlString: 'DROP TABLE assets' } }, { asset_ids: ['1 OR 1=1'] }, { category_id: true }, []]) {
      assert.equal((await fetch(origin + '/api/assets/1', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status, 400);
    }
    for (const value of payloads) {
      const response = await fetch(origin + '/api/assets/1?search=' + encodeURIComponent(value), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ asset_name: value }) });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).body.asset_name, value);
    }
    assert.equal((await fetch(origin + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: ['admin'], password: { value: 'x' } }) })).status, 400);
    const malformed = await fetch(origin + '/api/assets/1', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"secret":' });
    assert.equal(malformed.status, 400);
    assert.doesNotMatch(await malformed.text(), /secret|SyntaxError|stack/);
  });
});

test('headers, error boundary and bounded rate limiting preserve normal responses and reset', async () => {
  let now = 0;
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders, rateLimiter({ limit: 2, windowMs: 1000, now: () => now }));
  app.get('/ok', (req, res) => res.json({ ok: true }));
  app.get('/fail', () => { throw new Error('SELECT password FROM users on private-host'); });
  app.use(errorHandler);
  await listen(app, async origin => {
    const ok = await fetch(origin + '/ok');
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(ok.headers.get('x-powered-by'), null);
    assert.match(ok.headers.get('content-security-policy'), /frame-ancestors 'self'/);
    const failure = await fetch(origin + '/fail');
    assert.equal(failure.status, 500);
    assert.doesNotMatch(await failure.text(), /SELECT|password|private-host|stack/);
    const limited = await fetch(origin + '/ok', { headers: { 'X-Forwarded-For': '203.0.113.9' } });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '1');
    now = 1001;
    assert.equal((await fetch(origin + '/ok')).status, 200);
  });
});

test('real server routes bind malicious searches and login values; all infrastructure is stubbed', async () => {
  const filename = path.resolve('server.js');
  const sourceRequire = createRequire(filename);
  const calls = [];
  let app, config;
  const raw = {
    async query(options) {
      // Prevent the report-email scheduler from starting in this test.
      if (/CREATE TABLE/.test(options.sql)) throw new Error('Scheduler disabled');
      calls.push({ sql: options.sql, values: [] });
      return [[]];
    },
    async execute(options, values) { calls.push({ sql: options.sql, values }); return [[]]; }
  };
  const infrastructure = {
    dotenv: { config() {} },
    fs: { ...fs, existsSync: () => true, readFileSync: () => Buffer.from('test certificate'), mkdirSync() { throw Error('Unexpected write'); } },
    https: { createServer(options, application) { app = application; return { listen() {} }; } },
    'mysql2/promise': { createPool(options) { config = options; return raw; } },
    'express-session': () => (req, res, next) => { req.session = { user: { id: 1, role: 'admin' } }; next(); },
    './services/account-session': { publicAccount: x => x, validateAccountSession: async () => true },
    'socket.io': { Server: class { engine = { use() {} }; use() {} on() {} } }
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: name => infrastructure[name] || sourceRequire(name), __dirname: path.dirname(filename), __filename: filename,
    process: { env: {}, exit() { throw Error('Unexpected exit'); } }, console: { log() {}, warn() {}, error() {} }, Buffer, URL,
    setInterval() { throw Error('Unexpected scheduler'); }, setTimeout, clearTimeout
  }, { filename });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(config.multipleStatements, false);
  await listen(app, async origin => {
    for (const endpoint of ['/api/employees', '/api/custodians', '/api/assets', '/api/maintenance/assets', '/api/repairs', '/api/disposals', '/api/reports/assets']) {
      for (const value of payloads) {
        const before = calls.length;
        const response = await fetch(origin + endpoint + '?search=' + encodeURIComponent(value));
        assert.equal(response.status, 200, endpoint + ' ' + await response.text());
        const statements = calls.slice(before);
        const expected = endpoint === '/api/assets'
          ? [...new Set(value.trim().split(/\s+/).map(term => '%' + term.toLowerCase().replace(/[!%_]/g, '!$&') + '%'))]
          : ['%' + value + '%'];
        assert.ok(statements.some(call => expected.every(term => call.values.includes(term))), endpoint);
        assert.ok(statements.every(call => !call.sql.includes(value)), endpoint);
      }
    }
    for (const username of payloads) {
      const response = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: 'test-password' }) });
      assert.equal(response.status, 401);
      assert.equal(calls.at(-1).values[0], username);
      assert.match(calls.at(-1).sql, /username = \?/);
    }
  });
});
