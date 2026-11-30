const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const XLSX = require('xlsx');
const express = require('express');
const { definitions, buildWorkbook, registerExcelExportRoutes } = require('../services/excel-export');
const source = fs.readFileSync('server.js', 'utf8');
const assets = [{ asset_name: 'Laptop', category: 'Laptop', brand: null, model: '', serial_number: '0000123', barcode: '000987', purchase_date: '2026-01-02', purchase_cost: '123.45', warranty_expiry: null, condition_status: 'Good', location: 'IT Room', notes: '=HYPERLINK("https://example.com")' }];
const employees = [{ employee_id: '000007', full_name: 'Jane Example', email: null, department: 'IT DEPT', position_title: null, status: 'inactive' }];
function xml(buffer, name) { const zip = XLSX.CFB.read(buffer, { type: 'buffer' }); return Buffer.from(zip.FileIndex[zip.FullPaths.findIndex(p => p.endsWith('/' + name))].content).toString(); }
function read(type, buffer) { return XLSX.read(buffer, { type: 'buffer', cellDates: true }).Sheets[definitions[type].sheet]; }

test('workbooks preserve exact import headers, values, text identifiers, dates, numeric costs and presentation', () => {
  for (const [type, records] of Object.entries({ assets, employees })) {
    const buffer = buildWorkbook(type, records), sheet = read(type, buffer);
    assert.deepEqual(XLSX.utils.sheet_to_json(sheet, { header: 1 })[0], definitions[type].headers);
    assert.deepEqual(XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null })[1], definitions[type].fields.map(f => records[0][f] == null || records[0][f] === '' ? null : f === 'purchase_cost' ? Number(records[0][f]) : records[0][f]));
    assert.ok(sheet['!autofilter']);
    assert.match(xml(buffer, 'xl/worksheets/sheet1.xml'), /ySplit="1".*state="frozen"/);
    assert.match(xml(buffer, 'xl/styles.xml'), /<font><b\/>/);
    assert.match(xml(buffer, 'xl/worksheets/sheet1.xml'), /<cols>/);
    assert.doesNotMatch(xml(buffer, 'xl/worksheets/sheet1.xml'), /<f[ >]/);
    assert.equal(sheet[type === 'assets' ? 'E2' : 'A2'].t, 's');
  }
  const sheet = read('assets', buildWorkbook('assets', assets));
  assert.equal(sheet.H2.t, 'n'); assert.equal(sheet.G2.v, '2026-01-02');
  // Execute the real template handler rather than copying its header list.
  let handler;
  const start = source.indexOf("app.get('/api/import/template/assets'");
  vm.runInNewContext(source.slice(start, source.indexOf("app.post(", start)), { XLSX, requireAdmin() {}, console, app: { get(path, guard, fn) { handler = fn; } } });
  handler({}, { setHeader() {}, send(buffer) { assert.deepEqual(XLSX.utils.sheet_to_json(read('assets', buffer), { header: 1 })[0], definitions.assets.headers); } });
  const employeeSource = fs.readFileSync('public/js/employees.js', 'utf8');
  const template = employeeSource.slice(employeeSource.indexOf('function downloadEmployeeTemplate()'));
  const headerLiteral = template.match(/const headers = (\[[\s\S]*?\]);/)[1];
  assert.deepEqual(Array.from(vm.runInNewContext(headerLiteral)), definitions.employees.headers);
});

test('empty, optional fields and 10000-row datasets remain valid and formula-like strings stay literal', () => {
  for (const type of Object.keys(definitions)) {
    assert.equal(XLSX.utils.sheet_to_json(read(type, buildWorkbook(type, []))).length, 0);
    const records = Array.from({ length: 10000 }, (_, i) => ({ ...employees[0], employee_id: String(i).padStart(8, '0'), full_name: ['=1+1', '+1', '-1', '@SUM(A1)', '\t=1'][i % 5] }));
    if (type === 'assets') {
      const data = Array.from({length:10000}, (_, i) => ({...assets[0], serial_number:String(i).padStart(8,'0'), purchase_cost:i}));
      const rows = XLSX.utils.sheet_to_json(read(type, buildWorkbook(type, data)));
      assert.equal(rows.length, data.length);
      rows.forEach((row, i) => { assert.equal(row['Serial Number'], data[i].serial_number); assert.equal(row['Purchase Cost'], i); });
    }
    if (type === 'employees') {
      const sheet = read(type, buildWorkbook(type, records));
      const rows = XLSX.utils.sheet_to_json(sheet);
      assert.equal(rows.length, records.length);
      rows.forEach((row, i) => { assert.equal(row['Employee ID'], records[i].employee_id); assert.equal(row['Full Name'], records[i].full_name); });
    }
  }
});

test('real admin middleware protects counts and exports; selected columns and audit-only writes', async () => {
  const context = vm.createContext({ sendLoginRequired(req, res) { return res.status(401).json({message:'Login required.'}); } });
  vm.runInContext(source.slice(source.indexOf('function requireAdmin('), source.indexOf('function requireMaintenanceStaff(')), context);
  const calls = [], audit = [];
  const pool = { async query(sql, values) {
    calls.push(sql);
    if (sql.includes('information_schema')) return [[{ COLUMN_NAME: 'deleted_at' }]];
    if (sql.startsWith('INSERT INTO audit_logs')) { audit.push(values); return [{}]; }
    assert.match(sql, /^SELECT/);
    assert.match(sql, /deleted_at IS NULL/);
    assert.doesNotMatch(sql, /status\s*=|password|token|users/);
    const rows = sql.includes('FROM assets') ? assets : employees;
    return sql.includes('COUNT(*)') ? [[{ total: rows.length }]] : [structuredClone(rows)];
  } };
  const app = express(); app.use((req, res, next) => { req.session = { user: req.headers['x-role'] ? { id: 42, role: req.headers['x-role'] } : null }; next(); });
  registerExcelExportRoutes(app, { pool, requireAdmin: context.requireAdmin });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  try {
    const base = 'http://127.0.0.1:' + server.address().port;
    for (const endpoint of ['counts', 'assets', 'employees']) {
      assert.equal((await fetch(base + '/api/exports/' + endpoint)).status, 401);
      assert.equal((await fetch(base + '/api/exports/' + endpoint, { headers: { 'x-role': 'viewer' } })).status, 403);
    }
    assert.equal(calls.length, 0);
    assert.deepEqual(await (await fetch(base + '/api/exports/counts', { headers: { 'x-role': 'admin' } })).json(), { assets: 1, employees: 1 });
    for (const type of ['assets', 'employees']) {
      const response = await fetch(base + '/api/exports/' + type, { headers: { 'x-role': 'admin' } });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-disposition'), new RegExp('PRIMA_' + definitions[type].sheet + '_\\d{4}-\\d{2}-\\d{2}\\.xlsx'));
      const sheet = read(type, Buffer.from(await response.arrayBuffer()));
      assert.equal(XLSX.utils.sheet_to_json(sheet).length, 1);
      const entry = audit.at(-1), details = JSON.parse(entry[3]);
      assert.equal(entry[0], 42); assert.equal(details.export_type, type); assert.equal(details.record_count, 1); assert.ok(!isNaN(Date.parse(details.timestamp)));
    }
    pool.query = async () => { throw new Error('secret connection detail'); };
    const failure = await fetch(base + '/api/exports/assets', { headers: { 'x-role': 'admin' } });
    assert.equal(failure.status, 500); assert.doesNotMatch(await failure.text(), /secret/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('exported workbooks pass the existing asset and employee import handlers in an isolated database double', async () => {
  for (const type of ['assets', 'employees']) {
    let handler; const inserted = [];
    const connection = { async beginTransaction() {}, async commit() {}, async rollback() {}, release() {}, async query(sql, values) {
      if (/FROM (departments|asset_categories|locations)/.test(sql)) return [[{ id: 1, name: sql.includes('departments') ? 'IT DEPT' : sql.includes('asset_categories') ? 'Laptop' : 'IT Room' }]];
      if (/SELECT/.test(sql)) return [[]];
      if (/INSERT INTO (assets|employees)/.test(sql)) inserted.push(values);
      return [{ insertId: 1 }];
    } };
    const pool = { query: connection.query, async getConnection() { return connection; } };
    const start = type === 'employees' ? source.indexOf("app.post('/api/employees/import'") : source.indexOf("app.post(\n  '/api/assets/import'".replace(/\n/g, source.includes('\r\n') ? '\r\n' : '\n'));
    const end = type === 'employees' ? source.indexOf("app.get('/api/import/template/assets'", start) : source.indexOf('app.post(', start + 9);
    vm.runInNewContext(source.slice(start, end), { app: { post(...args) { handler = args.at(-1); } }, requireAdmin() {}, validateRequest() {}, upload: { single() {} }, pool, XLSX, console, allocateAssetId: async () => 'PRIMA-2026-000001' });
    let result, status = 200;
    await handler({ file: { buffer: buildWorkbook(type, type === 'assets' ? assets : employees), originalname: 'export.xlsx' }, session: { user: { id: 42 } } }, { status(code) { status = code; return this; }, json(value) { result = value; } });
    assert.equal(status, 200, JSON.stringify(result));
    assert.equal((result.results || result).imported, 1, JSON.stringify(result));
    assert.equal(inserted.length, 1);
  }
});
