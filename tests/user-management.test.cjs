const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const bcrypt = require('bcryptjs');
const { mutateUser, validateUser, registerUserRoutes } = require('../services/user-management');
const { validateAccountSession } = require('../services/account-session');
const admin = { id: 1, role: 'admin' };
const input = { full_name: 'Test Account', username: 'test.account', employee_id: '', role: 'viewer', status: 'active', password: 'Temporary-123', password_confirm: 'Temporary-123' };

function fixture() {
  const state = { users: [
    { id: 1, full_name: 'Administrator', username: 'admin', employee_id: null, role: 'admin', status: 'active', session_version: 0 },
    { id: 2, full_name: 'Second Admin', username: 'admin2', employee_id: null, role: 'admin', status: 'active', session_version: 0 },
    { id: 3, full_name: 'Viewer', username: 'viewer', employee_id: 'EMP-1', role: 'viewer', status: 'active', session_version: 0 }
  ], audit: [], sql: [], failAudit: false };
  let queue = Promise.resolve();
  const query = async (sql, values = []) => {
    state.sql.push(sql);
    if (/SELECT .*FROM users WHERE id = \? LIMIT 1/s.test(sql)) return [[state.users.find(user => user.id === values[0])].filter(Boolean)];
    if (/FROM users ORDER BY id FOR UPDATE/.test(sql)) return [structuredClone(state.users)];
    if (/FROM employees/.test(sql)) return [values[0] === 'EMP-1' ? [{ id: 1 }] : []];
    if (/SELECT id FROM users WHERE username/.test(sql)) return [state.users.filter(user => user.username.toLowerCase() === values[0].toLowerCase() && user.id !== values[1])];
    if (/INSERT INTO users/.test(sql)) {
      const id = Math.max(...state.users.map(user => user.id)) + 1;
      const [employee_id, full_name, username, password_hash, role, status] = values;
      state.users.push({ id, employee_id, full_name, username, password_hash, role, status, session_version: 0 });
      return [{ insertId: id }];
    }
    if (/UPDATE users SET deleted_at/.test(sql)) {
      const user = state.users.find(user => user.id === values[0]);
      Object.assign(user, { deleted_at: '2026-11-11', status: 'inactive', session_version: user.session_version + 1 });
      return [{ affectedRows: 1 }];
    }
    if (/UPDATE users SET employee_id/.test(sql)) {
      const [employee_id, full_name, username, role, status, hash, increment, id] = values;
      const user = state.users.find(user => user.id === id);
      Object.assign(user, { employee_id, full_name, username, role, status, session_version: user.session_version + increment });
      if (hash) user.password_hash = hash;
      return [{ affectedRows: 1 }];
    }
    if (/INSERT INTO audit_logs/.test(sql)) {
      if (state.failAudit) throw new Error('Simulated audit failure');
      state.audit.push({ action: values[1], details: JSON.parse(values[3]) });
      return [{ insertId: state.audit.length }];
    }
    if (/FROM users u/.test(sql)) return [state.users.filter(user => !user.deleted_at).map(({ password_hash, session_version, ...user }) => user)];
    throw new Error('Unexpected query: ' + sql);
  };
  const pool = { query, async getConnection() {
    let release, snapshot;
    return {
      async beginTransaction() { const previous = queue; queue = new Promise(resolve => { release = resolve; }); await previous; snapshot = structuredClone({ users: state.users, audit: state.audit }); },
      query,
      async commit() { release(); },
      async rollback() { state.users = snapshot.users; state.audit = snapshot.audit; release(); },
      release() {}
    };
  } };
  return { state, pool };
}

test('create validates employee/username, hashes passwords and audits without secrets', async () => {
  const { pool, state } = fixture();
  const result = await mutateUser(pool, admin, null, { ...input, employee_id: 'EMP-1' });
  const user = state.users.find(user => user.id === result.id);
  assert.ok(await bcrypt.compare(input.password, user.password_hash));
  assert.equal(state.audit[0].action, 'CREATE_USER');
  assert.equal(JSON.stringify(state.audit).includes(input.password), false);
  assert.equal(JSON.stringify(state.audit).includes(user.password_hash), false);
  await assert.rejects(mutateUser(pool, admin, null, { ...input, username: 'ADMIN' }), { status: 409 });
  await assert.rejects(mutateUser(pool, admin, null, { ...input, username: 'unique', employee_id: 'missing' }), { status: 400 });
});

test('edit, role/status changes, confirmed reset and session invalidation', async () => {
  const { pool, state } = fixture();
  const body = { ...input, password: '', password_confirm: '', username: 'viewer.new', full_name: 'Updated Viewer' };
  await mutateUser(pool, admin, 3, body);
  assert.equal(state.users[2].username, 'viewer.new');
  assert.equal(state.users[2].session_version, 0);
  const session = { user: { id: 3, role: 'viewer' }, accountVersion: 0 };
  assert.equal(await validateAccountSession(pool, session), true);
  assert.equal(session.user.full_name, 'Updated Viewer');
  assert.equal('password_hash' in session.user, false);
  await mutateUser(pool, admin, 3, { ...body, role: 'it_staff' });
  assert.equal(await validateAccountSession(pool, session), false);
  await mutateUser(pool, admin, 3, { ...body, role: 'it_staff', status: 'inactive' });
  assert.equal(await validateAccountSession(pool, { user: { id: 3 }, accountVersion: 2 }), false);
  await mutateUser(pool, admin, 3, { ...body, password: input.password, password_confirm: input.password });
  assert.ok(await bcrypt.compare(input.password, state.users[2].password_hash));
  assert.ok(state.audit.some(entry => entry.action === 'CHANGE_USER_ROLE'));
  assert.ok(state.audit.some(entry => entry.action === 'RESET_USER_PASSWORD'));
  assert.equal(JSON.stringify(state.audit).includes('password'), false);
  assert.equal(await validateAccountSession(pool, { user: { id: 1 } }), false, 'Legacy sessions must log in again');
});

test('archive preserves records and audit references; current and last administrator safeguards', async () => {
  const { pool, state } = fixture();
  await assert.rejects(mutateUser(pool, admin, 1, null, true), { status: 409 });
  await mutateUser(pool, admin, 2, null, true);
  assert.equal(state.users.length, 3);
  assert.ok(state.users[1].deleted_at);
  assert.equal(state.users[1].status, 'inactive');
  await assert.rejects(mutateUser(pool, admin, 1, { ...input, username: 'admin', role: 'viewer', password: '', password_confirm: '' }), { status: 409 });
  await assert.rejects(mutateUser(pool, admin, 1, { ...input, username: 'admin', role: 'admin', status: 'inactive', password: '', password_confirm: '' }), { status: 409 });
  await assert.rejects(mutateUser(pool, admin, 2, null, true), { status: 404 });
  await assert.rejects(mutateUser(pool, { id: 2, role: 'admin' }, 3, null, true), { status: 403 });
  assert.ok(state.sql.every(sql => !/DELETE FROM|UPDATE employees|UPDATE assets|asset_assignments/.test(sql)));
  assert.equal(await validateAccountSession(pool, { user: { id: 2 }, accountVersion: 1 }), false);
});

test('concurrent demotions cannot remove the last active administrator; failed audit rolls back', async () => {
  const { pool, state } = fixture();
  const results = await Promise.allSettled([1, 2].map(id => mutateUser(pool, { id, role: 'admin' }, id,
    { ...input, username: 'admin' + id, role: 'viewer', password: '', password_confirm: '' })));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(state.users.filter(user => user.role === 'admin' && user.status === 'active').length, 1);
  const actor = state.users.find(user => user.role === 'admin');
  state.failAudit = true;
  await assert.rejects(mutateUser(pool, actor, 3, null, true));
  assert.equal(state.users[2].deleted_at, undefined);
});

test('request validation rejects malformed bodies, unsupported fields and unconfirmed passwords', () => {
  for (const patch of [{ full_name: ' ' }, { username: 'bad name' }, { role: 'superadmin' }, { status: 'deleted' },
    { password_confirm: 'different' }, { password: 'short', password_confirm: 'short' }, { employee_id: 1 },
    { password: '😀'.repeat(20), password_confirm: '😀'.repeat(20) }, { password_hash: 'injection' }]) {
    assert.throws(() => validateUser({ ...input, ...patch }, true), { status: 400 });
  }
});

test('HTTP account endpoints enforce admin authorization including resets and never expose password hashes', async () => {
  const { pool } = fixture();
  const app = express();
  app.use(express.json());
  // Fixture authentication: exercise every route's required permission middleware.
  const guard = (req, res, next) => {
    const role = req.get('x-test-role');
    if (!role) return res.status(401).json({ message: 'Login required.' });
    if (role !== 'admin') return res.status(403).json({ message: 'Admin access required.' });
    req.session = { user: admin }; next();
  };
  const revoked = [];
  registerUserRoutes(app, { pool, requireAdmin: guard, onRevoke: id => revoked.push(id) });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    for (const [method, endpoint] of [['GET', '/api/users'], ['POST', '/api/users'], ['PUT', '/api/users/3'], ['DELETE', '/api/users/3']]) {
      for (const role of ['', 'viewer', 'it_staff']) {
        const response = await fetch(origin + endpoint, { method, headers: { 'x-test-role': role, 'Content-Type': 'application/json' }, ...(method === 'GET' ? {} : { body: JSON.stringify(input) }) });
        assert.equal(response.status, role ? 403 : 401);
      }
    }
    const response = await fetch(origin + '/api/users', { headers: { 'x-test-role': 'admin' } });
    assert.equal(response.status, 200);
    assert.equal((await response.text()).includes('password'), false);
    const deleted = await fetch(origin + '/api/users/3', { method: 'DELETE', headers: { 'x-test-role': 'admin' } });
    assert.equal(deleted.status, 200);
    assert.deepEqual(revoked, [3]);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
