'use strict';

// Retain the application's query interface while binding all VALUES through
// mysql2's binary prepared-statement protocol, including transaction connections.
function secureDatabase(database) {
  const methods = new Map();
  return new Proxy(database, {
    get(target, key) {
      if (methods.has(key)) return methods.get(key);
      const member = target[key];
      if (typeof member !== 'function') return member;
      let method;
      if (key === 'query' || key === 'execute') {
        method = async (statement, parameters) => {
          const options = typeof statement === 'string' ? { sql: statement } : { ...statement };
          let values = parameters ?? options.values;
          delete options.values;
          try {
            if (typeof options.sql !== 'string') throw new TypeError('Invalid SQL statement');
            if (values !== undefined) {
              if (!Array.isArray(values)) throw new TypeError('Invalid SQL parameters');
              values = values.map(value => {
                // query() historically maps omitted optional fields to NULL.
                if (value == null) return null;
                if (typeof value === 'string' || typeof value === 'boolean' ||
                    (typeof value === 'number' && Number.isFinite(value)) ||
                    Buffer.isBuffer(value) || (value instanceof Date && Number.isFinite(value.getTime()))) return value;
                throw new TypeError('Invalid SQL parameter type');
              });
              // Sole identifier-placeholder query: identifiers come from the
              // information_schema FK allowlist, never from request fields.
              if (options.sql === 'SELECT 1 FROM ??.?? WHERE ?? = ? LIMIT 1') {
                const identifiers = values.slice(0, 3);
                if (values.length !== 4 || identifiers.some(v => typeof v !== 'string' || !/^[A-Za-z0-9_]+$/.test(v))) {
                  throw new TypeError('Invalid database identifier');
                }
                let index = 0;
                options.sql = options.sql.replace(/\?\?/g, () => '`' + identifiers[index++] + '`');
                values = values.slice(3);
              }
              return await target.execute(options, values);
            }
            // Static DDL/transaction statements and metadata-driven exports have
            // no values to bind. Multi-statement execution is disabled on pool.
            return await target.query(options);
          } catch (error) {
            throw databaseError(error);
          }
        };
      } else if (key === 'getConnection') {
        method = async (...args) => {
          try { return secureDatabase(await member.apply(target, args)); }
          catch (error) { throw databaseError(error); }
        };
      } else if (['beginTransaction', 'commit', 'rollback', 'ping'].includes(key)) {
        method = async (...args) => {
          try { return await member.apply(target, args); }
          catch (error) { throw databaseError(error); }
        };
      } else method = member.bind(target);
      methods.set(key, method);
      return method;
    }
  });
}

function databaseError(error) {
  // Preserve only codes used by existing conflict handling. Never retain SQL,
  // sqlMessage, connection details, original stacks, or a serializable cause.
  const safe = new Error('Unable to complete the database operation.');
  if (['ER_DUP_ENTRY', 'ER_ROW_IS_REFERENCED', 'ER_ROW_IS_REFERENCED_2', 'ER_NO_REFERENCED_ROW_2',
    'ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'ER_NO_SUCH_TABLE',
    'ER_BAD_FIELD_ERROR'].includes(error?.code)) safe.code = error.code;
  return safe;
}

module.exports = { secureDatabase };
