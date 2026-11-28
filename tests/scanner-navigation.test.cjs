const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const puppeteer = require('puppeteer');

// Keep the real page shell, sidebar, scanner, Bootstrap and return integration.
// Replace page-specific API clients and physical camera hardware with fixtures.
const modules = ['dashboard', 'assets', 'asset-label-print', 'employees', 'maintenance', 'inventory', 'disposals', 'reports', 'custodian-forms', 'clearance', 'settings'];
const fakeCamera = `
window.camera = { starts: 0, stops: 0, clears: 0, active: 0, max: 0, tracksStopped: 0 };
window.Html5QrcodeSupportedFormats = { QR_CODE: 0, CODE_128: 1, CODE_39: 2, EAN_13: 3 };
Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async () => {
  if (camera.denied) throw new Error('Permission denied');
  if (camera.holdPermission) await new Promise(resolve => camera.releasePermission = resolve);
  return { getTracks: () => [{ stop: () => camera.tracksStopped++ }] };
}});
window.Html5Qrcode = class {
  static async getCameras() { return [{ id: 'fixture', label: 'Back camera' }]; }
  constructor(id, options) { camera.formats = options.formatsToSupport; }
  async start(device, config, decoded) {
    camera.starts++; camera.decode = decoded;
    if (camera.holdStart) await new Promise(resolve => camera.releaseStart = resolve);
    camera.active++; camera.max = Math.max(camera.max, camera.active);
  }
  async stop() { camera.stops++; camera.active--; }
  clear() { camera.clears++; }
};`;

test('shared scanner works on all modules, retains lookup, and releases camera resources', async () => {
  const app = express();
  for (const module of modules) {
    app.get('/' + module, (req, res) => {
      const html = fs.readFileSync(path.join('public', module + '.html'), 'utf8')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, tag => /src=["'][^"']*(?:bootstrap\.bundle|html5-qrcode|navbar\.js|asset-scanner\.js|asset-return\.js)/.test(tag) ? tag : '');
      res.send(html);
    });
  }
  app.get('/api/auth/me', (req, res) => res.json({ full_name: 'Test', role: 'admin' }));
  app.get('/api/version', (req, res) => res.json({ version: '1.0.0', releases: [] }));
  const lookups = [];
  app.get('/api/assets/scan/:code', (req, res) => { lookups.push(req.params.code); res.status(404).json({ message: 'Fixture asset not found' }); });
  app.use(express.static(path.resolve('public')));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  let browser;
  try {
    browser = await puppeteer.launch({ headless: true, pipe: true });
    const page = await browser.newPage();
    await page.setViewport({ width: 1366, height: 900 });
    await page.setRequestInterception(true);
    let failScanner = false;
    page.on('request', request => {
      if (request.url().includes('html5-qrcode')) return request.respond({ contentType: 'application/javascript', body: fakeCamera });
      if (failScanner && request.url().includes('/js/asset-scanner.js')) return request.abort();
      if (!request.url().startsWith('http://127.0.0.1')) return request.abort();
      request.continue();
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const open = async () => {
      await page.waitForFunction(() => document.getElementById('primaSidebar').getBoundingClientRect().left >= -1);
      await page.click('#primaNavScan');
      await page.waitForSelector('#scanAssetModal.show');
      await page.waitForFunction(() => window.camera?.active === 1);
    };
    const close = async () => {
      await page.click('#scanAssetModal [data-bs-dismiss="modal"]');
      await page.waitForFunction(() => camera.active === 0 && !document.querySelector('.modal-backdrop'));
    };
    for (const module of modules) {
      await page.goto(origin + '/' + module);
      await open();
      assert.equal(new URL(page.url()).pathname, '/' + module, 'Scanner must preserve the module URL');
      assert.equal(await page.$$eval('#scanAssetModal', nodes => nodes.length), 1);
      assert.equal(await page.evaluate(() => Boolean(window.PRIMAAssetReturn)), true);
      assert.deepEqual(await page.evaluate(() => camera.formats), [0, 1, 2, 3]);
      await page.evaluate(() => camera.decode('PRIMA-2026-000001'));
      await page.waitForFunction(() => document.getElementById('scannerMessage').textContent.includes('Fixture asset not found'));
      await page.type('#manualAssetSearch', 'BARCODE-123');
      await page.click('#manualAssetSearchBtn');
      await page.waitForFunction(() => document.getElementById('scannerMessage').textContent.includes('Fixture asset not found'));
      await close();
      assert.equal(await page.evaluate(() => camera.max), 1);
      assert.equal(await page.evaluate(() => camera.stops), 1);
      console.log('Scanner navigation and lookup passed: ' + module);
    }
    assert.ok(lookups.includes('PRIMA-2026-000001') && lookups.includes('BARCODE-123'));

    // Duplicate script execution and repeated opens must not register extra handlers.
    await page.addScriptTag({ url: origin + '/js/asset-scanner.js?v=8' });
    await open();
    await page.evaluate(() => { openScannerPage(); openScannerPage(); });
    await page.click('#retryAssetScannerBtn');
    await page.waitForFunction(() => camera.starts === 3 && camera.active === 1);
    await close();
    assert.equal(await page.evaluate(() => camera.max), 1);

    // Close while the permission prompt is pending: release its stream and do not start.
    await page.evaluate(() => { camera.holdPermission = true; });
    await page.click('#primaNavScan');
    await page.waitForFunction(() => Boolean(camera.releasePermission));
    await page.click('#scanAssetModal [data-bs-dismiss="modal"]');
    await page.evaluate(() => { camera.holdPermission = false; camera.releasePermission(); });
    await page.waitForFunction(() => !document.querySelector('.modal-backdrop'));
    assert.equal(await page.evaluate(() => camera.starts), 3);

    // Close while SDK startup is pending: late startup must be stopped and cleared.
    await page.evaluate(() => { camera.holdStart = true; });
    await page.click('#primaNavScan');
    await page.waitForFunction(() => Boolean(camera.releaseStart));
    await page.click('#scanAssetModal [data-bs-dismiss="modal"]');
    await page.evaluate(() => { camera.holdStart = false; camera.releaseStart(); });
    await page.waitForFunction(() => camera.stops === 4 && camera.active === 0 && !document.querySelector('.modal-backdrop'));
    await open();
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    await page.waitForFunction(() => camera.active === 0);
    await close();

    await page.evaluate(() => { camera.denied = true; });
    await page.click('#primaNavScan');
    await page.waitForFunction(() => document.getElementById('scannerMessage').textContent.includes('Camera permission was denied'));
    await page.$eval('#manualAssetSearch', input => { input.value = ''; });
    await page.type('#manualAssetSearch', 'DENIED-CAMERA-MANUAL');
    await page.click('#manualAssetSearchBtn');
    await page.waitForFunction(() => document.getElementById('scannerMessage').textContent.includes('Fixture asset not found'));
    await close();
    assert.ok(lookups.includes('DENIED-CAMERA-MANUAL'));

    // Failed lazy loading reports a visible error and can be retried on mobile.
    failScanner = true;
    await page.setViewport({ width: 390, height: 844 });
    await page.goto(origin + '/asset-label-print');
    await page.click('#primaNavToggle');
    await page.waitForFunction(() => document.getElementById('primaSidebar').getBoundingClientRect().left >= -1);
    await page.click('#primaNavScan');
    await page.waitForFunction(() => !document.getElementById('primaNavMessage').hidden);
    assert.match(await page.$eval('#primaNavMessage', el => el.textContent), /Unable to load/);
    assert.equal(await page.$eval('#primaNavToggle', el => el.getAttribute('aria-expanded')), 'true');
    failScanner = false;
    await open();
    assert.equal(await page.$eval('#primaNavToggle', el => el.getAttribute('aria-expanded')), 'false');
    await close();
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
