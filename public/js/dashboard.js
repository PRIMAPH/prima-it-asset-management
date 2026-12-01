/* Summary and availability use one snapshot; all refresh triggers share one flight. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const fields = { totalAssets: 'total_assets', availableAssets: 'available', assignedAssets: 'assigned', repairAssets: 'for_repair', disposalAssets: 'for_disposal' };
  let ready = false, pending, frame;
  function renderSummary(summary) {
    cancelAnimationFrame(frame);
    const previous = new Map([...document.querySelectorAll('[data-category-count]')].map(el => [el.dataset.categoryCount, Number(el.dataset.count || 0)]));
    const rows = (summary.available_categories || []).filter(row => Number(row.count) > 0).sort((a,b) => b.count-a.count || a.name.localeCompare(b.name));
    const grid = $('availableCategoryGrid');
    grid.replaceChildren();
    const categoryCounts = [];
    const maximum = Math.max(1, ...rows.map(row => Number(row.count)));
    for (const row of rows) {
      const key = row.id == null ? 'none' : String(row.id);
      const card = document.createElement('a'); card.className = 'available-category-card';
      card.href = '/assets?' + new URLSearchParams({ status: 'Available', category_id: key });
      card.setAttribute('aria-label', row.name + ': ' + row.count + ' available assets');
      const icon = document.createElement('i'); icon.className = 'bi ' + (row.id == null ? 'bi-box' : 'bi-box-seam'); icon.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span'); name.className = 'available-category-name'; name.textContent = row.name;
      const count = document.createElement('strong'); count.dataset.categoryCount = key;
      const track = document.createElement('span'); track.className = 'available-category-track'; track.setAttribute('aria-hidden', 'true');
      const bar = document.createElement('span'); bar.style.width = (Number(row.count) / maximum * 100) + '%'; track.append(bar);
      card.append(icon, name, count, track); grid.append(card);
      categoryCounts.push({ el: count, from: previous.get(key) || 0, to: Number(row.count) });
    }
    $('availableCategoryEmpty').hidden = rows.length > 0;
    const summaryCounts = Object.entries(fields).filter(([id]) => id !== 'availableAssets').map(([id, key]) => ({ el: $(id), from: Number($(id).dataset.count || 0), to: Number(summary[key] || 0) }));
    const write = (el, value) => { el.dataset.count = value; el.textContent = value.toLocaleString('en-PH'); };
    const started = performance.now();
    const tick = now => {
      const progress = reducedMotion.matches ? 1 : Math.min(1, (now - started) / 450);
      const ease = 1 - (1 - progress) ** 3;
      let available = 0;
      for (const item of [...summaryCounts, ...categoryCounts]) {
        const value = Math.round(item.from + (item.to - item.from) * ease); write(item.el, value);
        if (item.el.hasAttribute('data-category-count')) available += value;
      }
      // The displayed available total remains equal to the category sum, even while animating.
      write($('availableAssets'), available); write($('availableCategoryTotal'), available);
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    tick(started);
    $('availableAssetsPanel').classList.remove('dashboard-loading');
    document.querySelector('.dashboard-summary').classList.remove('dashboard-loading');
  }
  async function loadSummary() {
    const response = await fetch('/api/dashboard/summary', { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) throw new Error('Unable to load asset availability. Use Refresh Analytics to retry.');
    renderSummary(await response.json());
    $('dashboardSummaryAlert').hidden = true;
  }
  function refresh() {
    if (!ready) return Promise.resolve();
    if (pending) return pending;
    const button = $('refreshAnalyticsBtn');
    button.disabled = true; button.setAttribute('aria-busy', 'true'); button.classList.add('is-loading');
    $('availableAssetsPanel').setAttribute('aria-busy', 'true');
    pending = Promise.allSettled([loadSummary(), window.PrimaDashboardAnalytics?.load()]).then(results => {
      if (results[0].status === 'rejected') {
        const alert = $('dashboardSummaryAlert'); alert.textContent = results[0].reason.message; alert.hidden = false;
        $('availableAssetsPanel').classList.remove('dashboard-loading');
        document.querySelector('.dashboard-summary').classList.remove('dashboard-loading');
        document.querySelectorAll('.category-skeleton').forEach(el => el.remove());
      }
    }).finally(() => {
      button.disabled = false; button.removeAttribute('aria-busy'); button.classList.remove('is-loading');
      $('availableAssetsPanel').setAttribute('aria-busy', 'false'); pending = null;
    });
    return pending;
  }
  async function init() {
    const response = await fetch('/api/auth/me');
    if (!response.ok) { window.location.href = '/'; return; }
    const user = await response.json();
    if ($('userName')) $('userName').textContent = `${user.full_name} \u00b7 ${user.role}`;
    ready = true; await refresh();
  }
  window.PrimaDashboard = { refresh };
  $('refreshAnalyticsBtn').addEventListener('click', refresh);
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  // Other users/tabs can change status while this dashboard remains visible.
  setInterval(() => { if (!document.hidden) refresh(); }, 30000);
  $('logoutBtn')?.addEventListener('click', async () => { await fetch('/api/auth/logout', { method: 'POST' }); window.location.href = '/'; });
  const start = () => init().catch(() => {
    const alert = $('dashboardSummaryAlert');
    alert.textContent = 'Unable to initialize the dashboard. Reload the page to retry.';
    alert.hidden = false;
    document.querySelectorAll('.dashboard-loading').forEach(el => el.classList.remove('dashboard-loading'));
    document.querySelectorAll('.category-skeleton').forEach(el => el.remove());
    $('availableAssetsPanel').setAttribute('aria-busy', 'false');
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
