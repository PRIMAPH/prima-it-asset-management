const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const puppeteer = require('puppeteer');

test('Settings exports: counts, downloads, loading lock, feedback, authorization and both themes', async () => {
  const browser = await puppeteer.launch({ headless: true, pipe: true });
  try {
    const page = await browser.newPage();
    await page.setContent(fs.readFileSync('public/settings.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<link\b[^>]*>/gi, ''));
    for (const css of ['public/vendor/bootstrap/bootstrap.min.css','public/css/dark-theme.css','public/css/settings.css']) await page.addStyleTag({ content: fs.readFileSync(css, 'utf8') });
    await page.evaluate(() => {
      window.exportRequests = []; window.downloads = []; window.denied = false; window.fail = false;
      HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
      window.fetch = async url => {
        if (url.endsWith('/counts')) return { ok: !denied, status: denied ? 403 : 200, json: async () => ({assets:12, employees:7}) };
        exportRequests.push(url);
        await new Promise(resolve => setTimeout(resolve, 50));
        const type = url.endsWith('/assets') ? 'Assets' : 'Employees';
        return { ok: !fail, json: async () => ({message:'Please try again.'}), blob: async () => new Blob(['fixture']), headers: new Headers({'Content-Disposition':'attachment; filename="PRIMA_' + type + '_2026-11-30.xlsx"','X-Record-Count':'12'}) };
      };
    });
    await page.addScriptTag({ content: fs.readFileSync('public/js/report-notifications.js', 'utf8') });
    await page.addScriptTag({ content: fs.readFileSync('public/js/settings-exports.js', 'utf8') });
    await page.evaluate(() => document.getElementById('reportEmailSettingsModal').dispatchEvent(new Event('show.bs.modal')));
    await page.waitForFunction(() => !document.querySelector('[data-excel-export]').disabled);
    assert.equal(await page.$eval('#excelCount-assets', el => el.textContent), '12 records available');
    assert.equal(await page.$eval('#excelCount-employees', el => el.textContent), '7 records available');
    await page.evaluate(() => { const button = document.querySelector('[data-excel-export="assets"]'); button.click(); button.dispatchEvent(new Event('click')); });
    assert.equal(await page.$$eval('[data-excel-export]', els => els.every(el => el.disabled)), true);
    assert.ok(await page.$('[aria-busy="true"] .spinner-border'));
    await page.waitForFunction(() => !document.querySelector('[data-excel-export]').disabled);
    assert.deepEqual(await page.evaluate(() => exportRequests), ['/api/exports/assets']);
    assert.deepEqual(await page.evaluate(() => downloads), ['PRIMA_Assets_2026-11-30.xlsx']);
    assert.ok(await page.$('#excelExportMessage .alert-success'));
    for (const theme of ['light','dark']) {
      await page.evaluate(theme => document.documentElement.setAttribute('data-bs-theme', theme), theme);
      await page.evaluate(() => document.querySelector('[data-excel-export="employees"]').click());
      await page.waitForFunction(() => !document.querySelector('[data-excel-export]').disabled);
      assert.equal(await page.$eval('#excelExportMessage .alert', el => getComputedStyle(el).animationName), 'excel-export-in');
    }
    await page.evaluate(() => { fail = true; document.querySelector('[data-excel-export]').click(); });
    await page.waitForSelector('#excelExportMessage .alert-danger');
    assert.equal(await page.$eval('#excelExportMessage', el => el.textContent), 'Please try again.');
    await page.evaluate(() => { denied = true; document.getElementById('reportEmailSettingsModal').dispatchEvent(new Event('show.bs.modal')); });
    await page.waitForFunction(() => document.getElementById('excelExportMessage').textContent.includes('Administrator'));
    assert.equal(await page.$$eval('[data-excel-export]', els => els.every(el => el.disabled)), true);
  } finally { await browser.close(); }
});
