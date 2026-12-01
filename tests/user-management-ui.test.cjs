const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const puppeteer = require('puppeteer');
const { validateUser } = require('../services/user-management');

test('user management selection, filtering, toolbar workflows and responsive layout', async () => {
  let users = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, username: `user${i + 1}`, full_name: `User ${i + 1}`, role: i === 0 ? 'admin' : 'viewer', status: 'active', employee_id: null }));
  const requests = [];
  const app = express();
  app.use(express.json());
  app.get('/api/auth/me', (req, res) => res.json({ id: 1, role: 'admin' }));
  app.get('/api/users', (req, res) => res.json({ ok: true, users }));
  const save = (req, res) => {
    requests.push({ method: req.method, body: req.body });
    try {
      const { data } = validateUser(req.body, req.method === 'POST');
      const id = Number(req.params.id) || 41;
      if (users.some(user => user.username === data.username && user.id !== id)) return res.status(409).json({ message: 'Username already exists.' });
      if (data.employee_id && data.employee_id !== 'EMP-1') return res.status(400).json({ message: 'Employee does not exist.' });
      if (req.method === 'POST') users.push({ id, ...data });
      else users = users.map(user => user.id === id ? { ...user, ...data } : user);
      res.json({ ok: true, message: 'Account saved.' });
    } catch (error) { res.status(400).json({ message: error.message }); }
  };
  app.post('/api/users', save);
  app.put('/api/users/:id', save);
  app.delete('/api/users/:id', (req, res) => {
    requests.push({ method: 'DELETE', id: Number(req.params.id) });
    users = users.filter(user => user.id !== Number(req.params.id));
    res.json({ ok: true, message: 'Account deleted.' });
  });
  app.get('/settings', (req, res) => res.send(fs.readFileSync('public/settings.html', 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace('</body>', '<script src="/vendor/bootstrap/bootstrap.bundle.min.js"></script><script src="/js/settings-users.js"></script></body>')));
  app.use(express.static(path.resolve('public')));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  let browser;
  try {
    browser = await puppeteer.launch({ headless: true, pipe: true });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', request => request.url().startsWith('http://127.0.0.1') ? request.continue() : request.abort());
    await page.setViewport({ width: 1366, height: 900 });
    await page.goto(`http://127.0.0.1:${server.address().port}/settings`);
    await page.waitForFunction(() => !document.getElementById('addUserBtn').disabled);
    await page.click('#openUserManagementBtn');
    await page.waitForSelector('#userManagementModal.show');
    await page.waitForFunction(() => !bootstrap.Modal.getInstance(document.getElementById('userManagementModal'))._isTransitioning);
    await page.waitForSelector('#usersTableBody tr[data-user-id="2"]');
    assert.equal(await page.$eval('#viewUserBtn', el => el.disabled), true);
    assert.equal(await page.$$eval('#usersTableBody button', nodes => nodes.length), 0);
    await page.click('tr[data-user-id="2"]');
    assert.equal(await page.$eval('tr[data-user-id="2"]', el => el.getAttribute('aria-selected')), 'true');
    assert.equal(await page.$eval('tr[data-user-id="2"]', el => el.classList.contains('user-row-selected')), true);
    await page.click('tr[data-user-id="2"]');
    assert.equal(await page.$eval('#editUserBtn', el => el.disabled), true);
    await page.focus('tr[data-user-id="2"]');
    await page.keyboard.press('Enter');
    assert.equal(await page.$eval('#editUserBtn', el => el.disabled), false);
    await page.keyboard.press('Space');
    assert.equal(await page.$eval('#editUserBtn', el => el.disabled), true);
    await page.keyboard.press('Enter');
    await page.type('#userSearch', 'user39');
    assert.equal(await page.$eval('#editUserBtn', el => el.disabled), false);
    assert.match(await page.$eval('#userSelectionText', el => el.textContent), /user2.*hidden by filters/);
    await page.select('#userRoleFilter', 'admin');
    assert.match(await page.$eval('#userSelectionText', el => el.textContent), /user2/);
    await page.$eval('#userSearch', el => { el.value = ''; el.dispatchEvent(new Event('input')); });
    await page.select('#userRoleFilter', '');
    assert.equal(await page.$eval('tr[data-user-id="2"]', el => el.getAttribute('aria-selected')), 'true');
    await page.click('#refreshUsersBtn');
    await page.waitForFunction(() => !document.getElementById('refreshUsersBtn').disabled);
    assert.match(await page.$eval('#userSelectionText', el => el.textContent), /user2/);

    const child = async id => {
      await page.waitForSelector(`#${id}.show`);
      await page.waitForFunction(id => !bootstrap.Modal.getInstance(document.getElementById(id))._isTransitioning, {}, id);
      await page.waitForFunction(id => document.getElementById(id).getBoundingClientRect().height > 0 && !document.getElementById('userManagementModal').classList.contains('show'), {}, id);
    };
    const parent = async () => {
      await page.waitForSelector('#userManagementModal.show');
      await page.waitForFunction(() => !bootstrap.Modal.getInstance(document.getElementById('userManagementModal'))._isTransitioning);
      await page.waitForFunction(() => !document.getElementById('userAccountModal').classList.contains('show') && !document.getElementById('userDeleteModal').classList.contains('show'));
    };
    await page.click('#viewUserBtn');
    await child('userAccountModal');
    assert.equal(await page.$eval('#newUserUsername', el => el.value), 'user2');
    assert.equal(await page.$eval('#newUserUsername', el => el.disabled), true);
    assert.equal(await page.$eval('#userPasswordFields', el => el.hidden), true);
    await page.click('#userAccountModal .btn-close');
    await parent();
    await page.click('#editUserBtn');
    await child('userAccountModal');
    await page.$eval('#newUserFullName', el => { el.value = 'Edited User'; });
    await page.select('#newUserRole', 'it_staff');
    await page.select('#newUserStatus', 'inactive');
    await page.type('#newUserPassword', 'Reset-Password-123');
    await page.type('#newUserPasswordConfirm', 'Reset-Password-123');
    await page.click('#saveUserBtn');
    await parent();
    await page.waitForFunction(() => document.querySelector('tr[data-user-id="2"]').textContent.includes('Edited User'));
    assert.equal(requests.at(-1).method, 'PUT');
    assert.equal(requests.at(-1).body.password_confirm, 'Reset-Password-123');
    assert.equal(await page.$eval('tr[data-user-id="2"]', el => el.getAttribute('aria-selected')), 'true');
    await page.click('#addUserBtn');
    await child('userAccountModal');
    assert.equal(await page.$eval('#newUserPassword', el => el.value), '');
    await page.type('#newUserFullName', 'Added Account');
    await page.type('#newUserUsername', 'user1');
    await page.type('#newUserPassword', 'Temporary-123');
    await page.type('#newUserPasswordConfirm', 'Mismatch-123');
    const before = requests.length;
    await page.click('#saveUserBtn');
    await page.waitForFunction(() => document.getElementById('userAccountAlert').textContent.includes('Passwords do not match'));
    assert.equal(requests.length, before);
    await page.$eval('#newUserPasswordConfirm', el => { el.value = 'Temporary-123'; });
    await page.click('#saveUserBtn');
    await page.waitForFunction(() => document.getElementById('userAccountAlert').textContent.includes('Username already exists'));
    await page.$eval('#newUserUsername', el => { el.value = 'new.account'; });
    await page.type('#newUserEmployeeId', 'missing');
    await page.click('#saveUserBtn');
    await page.waitForFunction(() => document.getElementById('userAccountAlert').textContent.includes('Employee does not exist'));
    await page.$eval('#newUserEmployeeId', el => { el.value = 'EMP-1'; });
    await page.click('#saveUserBtn');
    await parent();
    await page.waitForFunction(() => document.getElementById('userCountText').textContent.includes('41 total'));
    assert.match(await page.$eval('#userSelectionText', el => el.textContent), /user2/);
    await page.click('#deleteUserBtn');
    await child('userDeleteModal');
    assert.match(await page.$eval('#userDeleteName', el => el.textContent), /user2/);
    await page.click('#confirmDeleteUserBtn');
    await parent();
    await page.waitForFunction(() => !document.querySelector('tr[data-user-id="2"]'));
    assert.equal(await page.$eval('#deleteUserBtn', el => el.disabled), true);
    await page.click('tr[data-user-id="1"]');
    await page.click('#deleteUserBtn');
    assert.match(await page.$eval('#userManagementAlert', el => el.textContent), /currently signed-in/);
    assert.equal(await page.$('#userDeleteModal.show'), null);
    users = users.filter(user => user.id !== 1);
    await page.click('#refreshUsersBtn');
    await page.waitForFunction(() => document.getElementById('userSelectionText').textContent === 'No account selected');
    for (const [width, height] of [[1366, 768], [768, 1024], [390, 844]]) {
      await page.setViewport({ width, height });
      const geometry = await page.evaluate(() => {
        const scroll = document.querySelector('.settings-user-table-wrap');
        const toolbar = document.querySelector('.user-action-toolbar').getBoundingClientRect();
        const header = document.querySelector('#usersTable th').getBoundingClientRect().top;
        scroll.scrollTop = scroll.scrollHeight;
        return { scrolls: scroll.scrollHeight > scroll.clientHeight && scroll.scrollTop > 0,
          toolbarVisible: toolbar.top >= 0 && toolbar.bottom < innerHeight,
          headerFixed: Math.abs(document.querySelector('#usersTable th').getBoundingClientRect().top - header) < 2,
          noPageOverflow: document.documentElement.scrollWidth <= innerWidth };
      });
      assert.ok(Object.values(geometry).every(Boolean), JSON.stringify({ width, height, geometry }));
      console.log(`User management layout passed: ${width}x${height}`);
    }
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
