(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const roles = { admin: 'Administrator', it_staff: 'IT staff', viewer: 'Viewer' };
  let users = [], selectedId = null, administrator = null, available = false, loading = false;
  let requestNumber = 0, saving = false, mode = 'add', editingId = null, deletingId = null;
  const selected = () => users.find(user => user.id === selectedId);
  function message(id, text = '', type = 'danger') {
    const box = $(id);
    box.replaceChildren();
    if (!text) return;
    const alert = document.createElement('div');
    alert.className = `alert alert-${type} mb-0`;
    alert.textContent = text;
    box.appendChild(alert);
  }
  async function api(url, options = {}) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message || 'Unable to complete the account request.');
    return body;
  }
  function visibleUsers() {
    const search = $('userSearch').value.trim().toLowerCase();
    return users.filter(user => (!$('userRoleFilter').value || user.role === $('userRoleFilter').value) &&
      (!$('userStatusFilter').value || user.status === $('userStatusFilter').value) &&
      [user.username, user.full_name, user.employee_id, user.employee_name, user.department_name].some(value => String(value || '').toLowerCase().includes(search)));
  }
  function updateSelection() {
    const user = selected();
    document.querySelectorAll('#usersTableBody tr[data-user-id]').forEach(row => {
      const active = Number(row.dataset.userId) === selectedId;
      row.classList.toggle('user-row-selected', active);
      row.setAttribute('aria-selected', String(active));
    });
    for (const action of ['view', 'edit', 'delete']) $(action + 'UserBtn').disabled = !administrator || !available || loading || !user;
    $('addUserBtn').disabled = !administrator;
    $('refreshUsersBtn').disabled = !administrator || loading;
    $('userSelectionText').textContent = user ? `Selected: ${user.username}${visibleUsers().some(row => row.id === user.id) ? '' : ' (hidden by filters)'}` : 'No account selected';
  }
  function render() {
    const body = $('usersTableBody');
    body.replaceChildren();
    const rows = visibleUsers();
    $('userCountText').textContent = `${users.length} total account${users.length === 1 ? '' : 's'} · ${rows.length} shown`;
    for (const user of rows) {
      const row = body.insertRow();
      row.dataset.userId = user.id;
      row.tabIndex = 0;
      for (const value of [user.username, user.full_name, roles[user.role] || user.role, user.status, user.employee_id ? `${user.employee_id}${user.employee_name ? ' · ' + user.employee_name : ''}` : 'Not linked']) row.insertCell().textContent = value;
    }
    if (!rows.length) {
      const cell = body.insertRow().insertCell();
      cell.colSpan = 5;
      cell.className = 'text-muted text-center py-4';
      cell.textContent = 'No accounts match the current filters.';
    }
    updateSelection();
  }
  async function loadUsers() {
    const request = ++requestNumber;
    loading = true;
    updateSelection();
    try {
      const data = await api('/api/users');
      if (request !== requestNumber) return;
      if (!Array.isArray(data.users)) throw new Error('Invalid account list response.');
      users = data.users;
      available = true;
      if (!users.some(user => user.id === selectedId)) selectedId = null;
      render();
    } catch (error) {
      if (request !== requestNumber) return;
      available = false;
      message('userManagementAlert', error.message);
    } finally {
      if (request === requestNumber) { loading = false; updateSelection(); }
    }
  }
  function showChild(id) {
    const parent = $('userManagementModal');
    parent.addEventListener('hidden.bs.modal', () => bootstrap.Modal.getOrCreateInstance($(id)).show(), { once: true });
    bootstrap.Modal.getOrCreateInstance(parent).hide();
  }
  function openAccount(nextMode) {
    if (nextMode !== 'add' && !selected()) return;
    mode = nextMode;
    const user = nextMode === 'add' ? null : selected();
    editingId = user?.id || null;
    const form = $('userAccountForm');
    form.reset();
    message('userAccountAlert');
    $('userAccountTitle').textContent = ({ add: 'Add User', view: 'View User', edit: 'Edit User' })[mode];
    for (const [field, id] of [['full_name', 'newUserFullName'], ['username', 'newUserUsername'], ['employee_id', 'newUserEmployeeId'], ['role', 'newUserRole'], ['status', 'newUserStatus']]) {
      $(id).value = user?.[field] || (field === 'role' ? 'viewer' : field === 'status' ? 'active' : '');
      $(id).disabled = mode === 'view';
    }
    $('userPasswordFields').hidden = mode === 'view';
    $('userPasswordHint').hidden = mode === 'view';
    $('userPasswordHint').textContent = mode === 'edit' ? 'Leave both password fields empty to keep the password. Enter and confirm a new password to reset it and end existing sessions.' : 'Use at least 8 characters and at most 72 UTF-8 bytes.';
    for (const id of ['newUserPassword', 'newUserPasswordConfirm']) {
      $(id).required = mode === 'add';
      $(id).disabled = mode === 'view';
    }
    document.querySelector('label[for="newUserPassword"]').textContent = mode === 'edit' ? 'New password (optional reset)' : 'Temporary password';
    $('saveUserBtn').hidden = mode === 'view';
    showChild('userAccountModal');
  }
  async function saveUser(event) {
    event.preventDefault();
    if (saving || mode === 'view' || !$('userAccountForm').reportValidity()) return;
    const payload = Object.fromEntries(new FormData($('userAccountForm')));
    for (const key of ['full_name', 'username', 'employee_id']) payload[key] = payload[key].trim();
    if (payload.full_name.length < 2) return message('userAccountAlert', 'Full name must contain at least 2 characters.');
    if (payload.password !== payload.password_confirm) return message('userAccountAlert', 'Passwords do not match.');
    if (new TextEncoder().encode(payload.password).length > 72) return message('userAccountAlert', 'Password must not exceed 72 UTF-8 bytes.');
    saving = true;
    $('saveUserBtn').disabled = true;
    try {
      const result = await api(mode === 'add' ? '/api/users' : `/api/users/${editingId}`, {
        method: mode === 'add' ? 'POST' : 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      $('userAccountForm').reset();
      saving = false;
      bootstrap.Modal.getOrCreateInstance($('userAccountModal')).hide();
      message('userManagementAlert', result.message, 'success');
      await loadUsers();
    } catch (error) { message('userAccountAlert', error.message); }
    finally { saving = false; $('saveUserBtn').disabled = false; }
  }
  function confirmDelete() {
    const user = selected();
    if (!user) return;
    message('userManagementAlert');
    if (user.id === administrator.id) return message('userManagementAlert', 'You cannot delete your currently signed-in account.');
    deletingId = user.id;
    $('userDeleteName').textContent = `${user.username} (${user.full_name})`;
    message('userDeleteAlert');
    showChild('userDeleteModal');
  }
  async function deleteUser() {
    if (saving || !deletingId) return;
    saving = true;
    $('confirmDeleteUserBtn').disabled = true;
    try {
      const result = await api(`/api/users/${deletingId}`, { method: 'DELETE' });
      selectedId = null;
      saving = false;
      bootstrap.Modal.getOrCreateInstance($('userDeleteModal')).hide();
      message('userManagementAlert', result.message, 'success');
      await loadUsers();
    } catch (error) { message('userDeleteAlert', error.message); }
    finally { saving = false; $('confirmDeleteUserBtn').disabled = false; }
  }
  async function initialize() {
    if (!$('openUserManagementBtn')) return;
    try {
      const user = await api('/api/auth/me');
      if (user.role !== 'admin') throw new Error('Administrator access required');
      administrator = user;
      $('userManagementModal').addEventListener('show.bs.modal', () => { if (!available && !loading) loadUsers(); });
      for (const id of ['userAccountModal', 'userDeleteModal']) {
        $(id).addEventListener('hide.bs.modal', event => { if (saving) event.preventDefault(); });
        $(id).addEventListener('hidden.bs.modal', () => {
          $('newUserPassword').value = '';
          $('newUserPasswordConfirm').value = '';
          bootstrap.Modal.getOrCreateInstance($('userManagementModal')).show();
        });
      }
      $('usersTableBody').addEventListener('click', event => {
        const row = event.target.closest('tr[data-user-id]');
        if (!row || loading) return;
        selectedId = selectedId === Number(row.dataset.userId) ? null : Number(row.dataset.userId);
        updateSelection();
      });
      $('usersTableBody').addEventListener('keydown', event => {
        if (['Enter', ' '].includes(event.key) && event.target.matches('tr[data-user-id]')) { event.preventDefault(); event.target.click(); }
      });
      for (const id of ['userSearch', 'userRoleFilter', 'userStatusFilter']) $(id).addEventListener(id === 'userSearch' ? 'input' : 'change', render);
      $('addUserBtn').onclick = () => openAccount('add');
      $('viewUserBtn').onclick = () => openAccount('view');
      $('editUserBtn').onclick = () => openAccount('edit');
      $('deleteUserBtn').onclick = confirmDelete;
      $('refreshUsersBtn').onclick = () => { message('userManagementAlert'); loadUsers(); };
      $('userAccountForm').addEventListener('submit', saveUser);
      $('confirmDeleteUserBtn').onclick = deleteUser;
      updateSelection();
    } catch (error) {
      $('openUserManagementBtn').disabled = true;
      $('openUserManagementBtn').removeAttribute('data-bs-toggle');
      $('openUserManagementBtn').textContent = error.message;
    }
  }
  document.addEventListener('DOMContentLoaded', initialize);
})();
