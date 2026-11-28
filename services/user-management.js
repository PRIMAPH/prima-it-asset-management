const bcrypt = require('bcryptjs');
const fail = (status, message) => Object.assign(new Error(message), { status });
const roles = ['admin', 'it_staff', 'viewer'];
const statuses = ['active', 'inactive', 'pending'];
const publicFields = ['id', 'employee_id', 'full_name', 'username', 'role', 'status'];
const publicUser = user => Object.fromEntries(publicFields.map(key => [key, user[key]]));

function validateUser(body, creating) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, 'Invalid account details.');
  if (Object.keys(body).some(key => !['full_name', 'username', 'employee_id', 'role', 'status', 'password', 'password_confirm'].includes(key))) {
    throw fail(400, 'Unsupported account field.');
  }
  for (const key of ['full_name', 'username', 'role', 'status']) {
    if (typeof body[key] !== 'string') throw fail(400, `Invalid ${key.replace('_', ' ')}.`);
  }
  const data = { full_name: body.full_name.trim(), username: body.username.trim(), role: body.role, status: body.status };
  if (data.full_name.length < 2 || data.full_name.length > 150) throw fail(400, 'Full name must contain 2 to 150 characters.');
  if (!/^[A-Za-z0-9._-]{3,50}$/.test(data.username)) throw fail(400, 'Username must contain 3 to 50 letters, numbers, dots, underscores or hyphens.');
  if (!roles.includes(data.role)) throw fail(400, 'Invalid user role.');
  if (!statuses.includes(data.status)) throw fail(400, 'Invalid account status.');
  if (body.employee_id != null && typeof body.employee_id !== 'string') throw fail(400, 'Invalid employee ID.');
  data.employee_id = body.employee_id?.trim() || null;
  if (data.employee_id?.length > 50) throw fail(400, 'Employee ID must not exceed 50 characters.');
  const password = body.password ?? '';
  const confirmation = body.password_confirm ?? '';
  if (typeof password !== 'string' || typeof confirmation !== 'string') throw fail(400, 'Invalid password.');
  if (creating || password || confirmation) {
    if (password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) throw fail(400, 'Password must contain at least 8 characters and at most 72 UTF-8 bytes.');
    if (password !== confirmation) throw fail(400, 'Passwords do not match.');
  }
  return { data, password };
}

async function mutateUser(pool, actor, id, body, deleting = false) {
  const creating = id == null;
  if (!actor || actor.role !== 'admin') throw fail(403, 'Admin access required.');
  if (!creating && (!Number.isSafeInteger(id) || id <= 0)) throw fail(400, 'Invalid user ID.');
  const { data, password } = deleting ? { data: null, password: '' } : validateUser(body, creating);
  const passwordHash = password ? await bcrypt.hash(password, 12) : null;
  const connection = await pool.getConnection();
  let transaction = false;
  try {
    await connection.beginTransaction();
    transaction = true;
    // Serialize account mutations and last-administrator checks in a consistent lock order.
    const [accounts] = await connection.query(`SELECT id, employee_id, full_name, username, role, status, deleted_at, session_version
      FROM users ORDER BY id FOR UPDATE`);
    const administrator = accounts.find(user => user.id === actor.id && !user.deleted_at && user.role === 'admin' && user.status === 'active');
    if (!administrator) throw fail(403, 'Your administrator access is no longer active.');
    const current = creating ? null : accounts.find(user => user.id === id && !user.deleted_at);
    if (!creating && !current) throw fail(404, 'User account not found.');
    if (deleting && id === actor.id) throw fail(409, 'You cannot delete your currently signed-in account.');
    if (current?.role === 'admin' && current.status === 'active' &&
        (deleting || data.role !== 'admin' || data.status !== 'active') &&
        accounts.filter(user => !user.deleted_at && user.role === 'admin' && user.status === 'active').length <= 1) {
      throw fail(409, 'The last active administrator cannot be deleted, deactivated or demoted.');
    }
    if (data?.employee_id) {
      const [employees] = await connection.query('SELECT id FROM employees WHERE employee_id = ? AND deleted_at IS NULL LIMIT 1 FOR UPDATE', [data.employee_id]);
      if (!employees.length) throw fail(400, 'The selected employee ID does not exist or is archived.');
    }
    if (data) {
      const [duplicates] = await connection.query('SELECT id FROM users WHERE username = ? AND id <> ? LIMIT 1', [data.username, id || 0]);
      if (duplicates.length) throw fail(409, 'Username already exists, including archived accounts.');
    }
    let revoked = false;
    if (creating) {
      const [result] = await connection.query(`INSERT INTO users (employee_id, full_name, username, password_hash, role, status)
        VALUES (?, ?, ?, ?, ?, ?)`, [data.employee_id, data.full_name, data.username, passwordHash, data.role, data.status]);
      id = result.insertId;
    } else if (deleting) {
      await connection.query("UPDATE users SET deleted_at = NOW(), status = 'inactive', session_version = session_version + 1 WHERE id = ?", [id]);
      revoked = true;
    } else {
      revoked = Boolean(passwordHash || current.role !== data.role || current.status !== data.status);
      await connection.query(`UPDATE users SET employee_id = ?, full_name = ?, username = ?, role = ?, status = ?,
        password_hash = COALESCE(?, password_hash), session_version = session_version + ? WHERE id = ?`,
      [data.employee_id, data.full_name, data.username, data.role, data.status, passwordHash, revoked ? 1 : 0, id]);
    }
    const audit = async (action, details) => connection.query(`INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details)
      VALUES (?, ?, 'user', ?, ?)`, [actor.id, action, String(id), JSON.stringify(details)]);
    if (creating) await audit('CREATE_USER', { ...data });
    else if (deleting) await audit('DELETE_USER', { archived: true, account: publicUser(current) });
    else {
      await audit('UPDATE_USER', { before: publicUser(current), after: { id, ...data } });
      if (current.role !== data.role) await audit('CHANGE_USER_ROLE', { from: current.role, to: data.role });
      if (passwordHash) await audit('RESET_USER_PASSWORD', { username: data.username });
    }
    await connection.commit();
    transaction = false;
    return { id, revoked, message: creating ? 'User account created successfully.' : deleting ? 'User account deleted. Audit history was preserved.' : 'User account updated successfully.' };
  } catch (error) {
    if (transaction) await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') throw fail(409, 'Username already exists.');
    if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error.code)) throw fail(409, 'Another account update is in progress. Refresh and try again.');
    throw error;
  } finally { connection.release(); }
}

function registerUserRoutes(app, { pool, requireAdmin, onRevoke = () => {} }) {
  app.get('/api/users', requireAdmin, async (req, res) => {
    try {
      const [users] = await pool.query(`SELECT u.id, u.employee_id, u.full_name, u.username, u.role, u.status, u.created_at,
        e.full_name AS employee_name, d.name AS department_name
        FROM users u LEFT JOIN employees e ON e.employee_id = u.employee_id
        LEFT JOIN departments d ON d.id = e.department_id WHERE u.deleted_at IS NULL
        ORDER BY u.full_name, u.username`);
      res.set('Cache-Control', 'no-store').json({ ok: true, users });
    } catch { res.status(500).json({ message: 'Unable to load system users.' }); }
  });
  const handler = (creating, deleting = false) => async (req, res) => {
    try {
      const id = creating ? null : /^\d+$/.test(req.params.id) ? Number(req.params.id) : NaN;
      const result = await mutateUser(pool, req.session.user, id, req.body, deleting);
      if (result.revoked) onRevoke(result.id);
      res.status(creating ? 201 : 200).json({ ok: true, id: result.id, message: result.message });
    } catch (error) {
      if (!error.status) console.error('User management operation failed:', error.code || 'internal error');
      res.status(error.status || 500).json({ message: error.status ? error.message : 'Unable to save account changes.' });
    }
  };
  app.post('/api/users', requireAdmin, handler(true));
  app.put('/api/users/:id', requireAdmin, handler(false));
  app.delete('/api/users/:id', requireAdmin, handler(false, true));
}

module.exports = { validateUser, mutateUser, registerUserRoutes };
