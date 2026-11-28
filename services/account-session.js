function publicAccount(account) {
  return Object.fromEntries(['id', 'employee_id', 'full_name', 'username', 'role'].map(key => [key, account[key]]));
}

async function validateAccountSession(pool, session) {
  if (!session?.user) return false;
  const [rows] = await pool.query(`SELECT id, employee_id, full_name, username, role, status, deleted_at, session_version
    FROM users WHERE id = ? LIMIT 1`, [session.user.id]);
  const account = rows[0];
  // Legacy sessions must sign in again after this security upgrade.
  if (!account || account.deleted_at || account.status !== 'active' ||
      session.accountVersion !== Number(account.session_version)) return false;
  session.user = publicAccount(account);
  return true;
}

module.exports = { publicAccount, validateAccountSession };
