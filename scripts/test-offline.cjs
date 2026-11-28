const { spawnSync } = require('node:child_process');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const env = { ...process.env };
// Existing opt-in database/runtime suites remain disabled even if the caller's
// shell has enabled them. Two older integration tests need a name exclusion.
for (const key of Object.keys(env)) if (/^RUN_.*TEST$/.test(key)) delete env[key];
const files = readdirSync(path.join(root, 'tests')).filter(name => name.endsWith('.test.cjs')).map(name => 'tests/' + name);
const result = spawnSync(process.execPath, ['--require', './tests/helpers/no-database.cjs', '--test',
  '--test-concurrency=1', '--test-skip-pattern=^local MySQL:', ...files], { cwd: root, env, stdio: 'inherit' });
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
