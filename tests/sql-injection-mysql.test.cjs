const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { secureDatabase } = require('../services/database-security');

test('read-only MySQL protocol: bound values, apostrophes, pagination and multi-statement refusal', {
  skip: process.env.RUN_SECURITY_MYSQL_TEST !== '1'
}, async () => {
  const env = require('dotenv').parse(fs.readFileSync('.env'));
  const host = env.DB_HOST || 'localhost';
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(host), 'Only local MySQL is permitted');
  // No application schema is selected. This test never reads or writes tables.
  const raw = await require('mysql2/promise').createConnection({
    host, user: env.DB_USER || 'root', password: env.DB_PASSWORD || '',
    multipleStatements: false, charset: 'utf8mb4', connectTimeout: 3000
  });
  const database = secureDatabase(raw);
  try {
    for (const value of ["' OR 1=1 --", "'; DROP TABLE assets; --", "x' UNION SELECT password_hash FROM users --", "O'Brien", '员工资产', 'a\\b']) {
      const [[row]] = await database.query('SELECT ? AS value', [value]);
      assert.equal(row.value, value);
      const [[comparison]] = await database.query('SELECT (? = ?) AS matches', ['admin', value]);
      assert.equal(comparison.matches, 0);
    }
    const [rows] = await database.query('SELECT 1 AS value UNION ALL SELECT 2 AS value LIMIT ? OFFSET ?', [1, 1]);
    assert.deepEqual(rows, [{ value: 2 }]);
    await assert.rejects(database.query('SELECT 1; SELECT 2'), /Unable to complete/);
    await assert.rejects(database.query('SELECT ? AS value', [{ toSqlString: '1 OR 1=1' }]), /Unable to complete/);
  } finally { await raw.end(); }
});
