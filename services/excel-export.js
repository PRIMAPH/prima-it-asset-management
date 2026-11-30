'use strict';
const XLSX = require('xlsx');
const definitions = {
  assets: {
    sheet: 'Assets', headers: ['Asset Name', 'Category', 'Brand', 'Model', 'Serial Number', 'Barcode', 'Purchase Date', 'Purchase Cost', 'Warranty Expiry', 'Condition', 'Location', 'Notes'],
    fields: ['asset_name', 'category', 'brand', 'model', 'serial_number', 'barcode', 'purchase_date', 'purchase_cost', 'warranty_expiry', 'condition_status', 'location', 'notes'],
    from: 'assets a LEFT JOIN asset_categories c ON c.id = a.category_id LEFT JOIN locations l ON l.id = a.location_id',
    select: "a.asset_name, c.name AS category, a.brand, a.model, a.serial_number, a.barcode, DATE_FORMAT(a.purchase_date, '%Y-%m-%d') AS purchase_date, a.purchase_cost, DATE_FORMAT(a.warranty_expiry, '%Y-%m-%d') AS warranty_expiry, a.condition_status, l.name AS location, a.notes", alias: 'a'
  },
  employees: {
    sheet: 'Employees', headers: ['Employee ID', 'Full Name', 'Email', 'Department', 'Position', 'Status'],
    fields: ['employee_id', 'full_name', 'email', 'department', 'position_title', 'status'],
    from: 'employees e LEFT JOIN departments d ON d.id = e.department_id',
    select: 'e.employee_id, e.full_name, e.email, d.name AS department, e.position_title, e.status', alias: 'e'
  }
};

// SheetJS CE preserves data types and filters. Its bundled ZIP utility lets us
// add the two unsupported presentation features without another dependency.
function styleWorkbook(buffer) {
  const zip = XLSX.CFB.read(buffer, { type: 'buffer' });
  function update(name, transform) {
    const entry = zip.FileIndex[zip.FullPaths.findIndex(path => path.endsWith('/' + name))];
    if (!entry) throw new Error('Missing workbook component');
    const content = Buffer.from(transform(Buffer.from(entry.content).toString('utf8')));
    entry.content = content; entry.size = content.length;
  }
  let styleIndex;
  update('xl/styles.xml', xml => {
    const fontIndex = Number(xml.match(/<fonts count="(\d+)"/)[1]);
    const fillIndex = Number(xml.match(/<fills count="(\d+)"/)[1]);
    styleIndex = Number(xml.match(/<cellXfs count="(\d+)"/)[1]);
    return xml.replace(/<fonts count="\d+"/, `<fonts count="${fontIndex + 1}"`)
      .replace('</fonts>', '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>')
      .replace(/<fills count="\d+"/, `<fills count="${fillIndex + 1}"`)
      .replace('</fills>', '<fill><patternFill patternType="solid"><fgColor rgb="FF243B53"/><bgColor indexed="64"/></patternFill></fill></fills>')
      .replace(/<cellXfs count="\d+"/, `<cellXfs count="${styleIndex + 1}"`)
      .replace('</cellXfs>', `<xf numFmtId="0" fontId="${fontIndex}" fillId="${fillIndex}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf></cellXfs>`);
  });
  update('xl/worksheets/sheet1.xml', xml => xml
    .replace(/<sheetView\b([^>]*)\/>/, '<sheetView$1><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView>')
    .replace(/<row r="1"[^>]*>[\s\S]*?<\/row>/, row => row.replace('<row r="1"', '<row ht="24" customHeight="1" r="1"').replace(/<c\b([^>]*)>/g, (_, attrs) => `<c${attrs.replace(/ s="\d+"/, '')} s="${styleIndex}">`)));
  return XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip', compression: true });
}

function buildWorkbook(type, records) {
  const definition = definitions[type];
  if (!definition) throw new Error('Unknown export type');
  if (records.length > 1048575) throw new Error('Dataset exceeds the Excel worksheet row limit.');
  const rows = records.map(record => definition.fields.map(field => {
    const value = record[field];
    if (value === null || value === undefined || value === '') return null;
    if (field === 'purchase_cost') {
      const number = Number(value);
      if (!Number.isFinite(number)) throw new Error('Invalid purchase cost in asset data.');
      return number;
    }
    // Explicit string cells, never formula cells: retain IDs and literal formula-like text.
    return String(value);
  }));
  const sheet = XLSX.utils.aoa_to_sheet([definition.headers, ...rows]);
  sheet['!cols'] = definition.headers.map(header => ({ wch: Math.min(60, Math.max(header.length, 10) + 2) }));
  rows.forEach(row => row.forEach((value, index) => {
    sheet['!cols'][index].wch = Math.min(60, Math.max(sheet['!cols'][index].wch, ...String(value ?? '').split(/\r?\n/).map(line => Math.min(60, line.length + 2))));
  }));
  sheet['!autofilter'] = { ref: sheet['!ref'] };
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, definition.sheet);
  return styleWorkbook(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx', compression: true }));
}

function registerExcelExportRoutes(app, { pool, requireAdmin }) {
  async function where(type) {
    // Existing assets are hard-deleted; support deleted_at if present without DDL.
    if (type === 'employees') return 'WHERE e.deleted_at IS NULL';
    const [columns] = await pool.query('SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?', ['assets', 'deleted_at']);
    return columns.length ? 'WHERE a.deleted_at IS NULL' : '';
  }
  app.get('/api/exports/counts', requireAdmin, async (req, res) => {
    try {
      const counts = {};
      for (const type of Object.keys(definitions)) {
        const definition = definitions[type];
        const [rows] = await pool.query(`SELECT COUNT(*) AS total FROM ${definition.from} ${await where(type)}`);
        counts[type] = Number(rows[0].total);
      }
      res.set('Cache-Control', 'no-store').json(counts);
    } catch { res.status(500).json({ message: 'Unable to load export counts.' }); }
  });
  for (const [type, definition] of Object.entries(definitions)) {
    app.get(`/api/exports/${type}`, requireAdmin, async (req, res) => {
      try {
        const [records] = await pool.query(`SELECT ${definition.select} FROM ${definition.from} ${await where(type)} ORDER BY ${definition.alias}.id`);
        const buffer = buildWorkbook(type, records);
        const now = new Date();
        const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
        await pool.query('INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details) VALUES (?, ?, ?, NULL, ?)',
          [req.session.user.id, 'EXCEL_DATA_EXPORT', type, JSON.stringify({ export_type: type, record_count: records.length, timestamp: now.toISOString() })]);
        res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="PRIMA_${definition.sheet}_${date}.xlsx"`, 'Cache-Control': 'no-store', 'X-Record-Count': String(records.length) });
        res.send(buffer);
      } catch { res.status(500).json({ message: 'Unable to generate Excel export. Please try again.' }); }
    });
  }
}
module.exports = { definitions, buildWorkbook, registerExcelExportRoutes };
