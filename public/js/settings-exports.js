(() => {
  'use strict';
  const modal = document.getElementById('reportEmailSettingsModal');
  if (!modal) return;
  let section = modal.querySelector('#excelDataExport');
  // Recover older/incomplete Settings markup instead of silently disabling exports.
  if (!section) {
    const body = modal.querySelector('.modal-body');
    if (!body) return;
    section = document.createElement('section');
    section.id = 'excelDataExport';
    section.className = 'settings-report-panel mb-4';
    section.setAttribute('aria-labelledby', 'excelDataExportTitle');
    section.innerHTML = '<h3 id="excelDataExportTitle">Excel Data Export</h3>' +
      '<p class="text-muted">Download asset and employee records in the import template format.</p>' +
      '<div id="excelExportMessage" data-report-notification role="status" aria-live="polite"></div>' +
      '<div class="row g-3">' + ['assets', 'employees'].map(type =>
        '<div class="col-md-6"><p id="excelCount-' + type + '" class="small text-muted">Loading record count...</p>' +
        '<button type="button" class="btn btn-outline-primary" data-excel-export="' + type + '" disabled>' +
        '<i class="bi bi-download me-1" aria-hidden="true"></i> Export ' + (type === 'assets' ? 'Assets' : 'Employees') + '</button></div>'
      ).join('') + '</div>';
    body.prepend(section);
  }
  let busy = false;
  const buttons = [...section.querySelectorAll('[data-excel-export]')];
  const message = document.getElementById('excelExportMessage');
  function notify(text, error = false) {
    window.PRIMAReportNotification.show(message, text, error ? 'danger' : 'success');
  }
  async function counts() {
    try {
      const response = await fetch('/api/exports/counts', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error(response.status === 403 || response.status === 401 ? 'Administrator access required.' : 'Unable to load export counts. Reopen Reports to retry.');
      const data = await response.json();
      for (const button of buttons) {
        const type = button.dataset.excelExport;
        document.getElementById('excelCount-' + type).textContent = Number(data[type]).toLocaleString() + ' records available';
        button.disabled = busy;
      }
    } catch (error) { buttons.forEach(button => { button.disabled = true; }); notify(error.message, true); }
  }
  for (const button of buttons) button.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    buttons.forEach(item => { item.disabled = true; });
    const original = button.innerHTML;
    button.setAttribute('aria-busy', 'true');
    button.innerHTML = '<span class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span> Generating Excel...';
    try {
      const response = await fetch('/api/exports/' + button.dataset.excelExport, { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.message || 'Unable to export records.');
      }
      const blob = await response.blob();
      const filename = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '')?.[1];
      if (!filename) throw new Error('Invalid export response.');
      const url = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = url; link.download = filename; document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      const count = Number(response.headers.get('X-Record-Count'));
      document.getElementById('excelCount-' + button.dataset.excelExport).textContent = count.toLocaleString() + ' records available';
      notify('Download started: ' + filename + ' (' + count.toLocaleString() + ' records).');
    } catch (error) { notify(error.message || 'Unable to export records.', true); }
    finally {
      busy = false; button.innerHTML = original; button.removeAttribute('aria-busy');
      buttons.forEach(item => { item.disabled = false; });
    }
  });
  document.getElementById('reportEmailSettingsModal').addEventListener('show.bs.modal', counts);
})();
