const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { secureDatabase } = require('../services/database-security');

const source = fs.readFileSync('server.js', 'utf8');
const poolSource = source.slice(source.indexOf('const pool = secureDatabase('), source.indexOf('app.use(express.json())'));

test('pool uses configured MariaDB port and retains production default and security settings', async () => {
  for (const [port, expected] of [[undefined, 3306], ['', 3306], ['3307', 3307]]) {
    let config;
    const calls = [];
    const raw = {
      query() { throw new Error('Values must use prepared execution'); },
      async execute(sql, values) { calls.push({ sql, values }); return [[]]; }
    };
    const context = vm.createContext({
      process: { env: { DB_HOST: '127.0.0.1', DB_PORT: port, DB_USER: 'test-user', DB_PASSWORD: 'test-only', DB_NAME: 'test-db' } },
      mysql: { createPool(options) { config = options; return raw; } }, secureDatabase
    });
    vm.runInContext(poolSource, context);
    assert.equal(config.port, expected);
    assert.equal(config.host, '127.0.0.1');
    assert.equal(config.user, 'test-user');
    assert.equal(config.password, 'test-only');
    assert.equal(config.database, 'test-db');
    assert.equal(config.multipleStatements, false);
    assert.equal(config.charset, 'utf8mb4');
    await vm.runInContext("pool.query('SELECT id FROM assets WHERE asset_name = ?', [\"' OR 1=1 --\"])", context);
    assert.equal(calls[0].values[0], "' OR 1=1 --");
  }
});
