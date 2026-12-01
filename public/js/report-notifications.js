/* Temporary feedback shared by Reports operations; status panels are independent. */
(() => {
  'use strict';
  const states = new Map();
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  function isNotificationSlot(container) {
    return container instanceof HTMLElement &&
      ['excelExportMessage', 'reportEmailAlert'].includes(container.id) &&
      !container.querySelector('section, form, [data-excel-export]');
  }
  function clear(container) {
    const state = states.get(container);
    if (state) {
      clearTimeout(state.timer);
      state.animations.forEach(animation => animation.cancel());
      states.delete(container);
    }
    container.replaceChildren();
  }
  function dismiss(container) {
    const state = states.get(container);
    if (!state || state.closing) return;
    clearTimeout(state.timer);
    state.closing = true;
    const height = container.getBoundingClientRect().height;
    state.animations.forEach(animation => animation.cancel());
    if (reducedMotion.matches) { clear(container); return; }
    const collapse = container.animate([{ height: height + 'px' }, { height: '0px' }], { duration: 300, easing: 'ease-in-out' });
    const fade = state.alert.animate([{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(-4px)' }], { duration: 300, easing: 'ease-in-out' });
    state.animations = [collapse, fade];
    collapse.onfinish = () => { if (states.get(container) === state) clear(container); };
  }
  function show(container, message = '', type = 'danger', options = {}) {
    if (!isNotificationSlot(container)) return;
    const height = container.getBoundingClientRect().height;
    clear(container);
    if (!message) return;
    const temporary = options.persistent !== true && ['success', 'danger'].includes(type);
    if (temporary) for (const [other, state] of states) {
      if (other !== container && state.temporary) clear(other);
    }
    container.classList.add('report-notification');
    const alert = document.createElement('div');
    alert.className = `alert alert-${type} alert-dismissible excel-export-alert`;
    // The Reports helper owns dismissal. Keep the global alert observer out.
    alert.setAttribute('data-alert-persistent', '');
    const text = document.createElement('span'); text.textContent = message;
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'btn-close'; close.setAttribute('aria-label', 'Dismiss notification');
    close.onclick = () => dismiss(container);
    alert.append(text, close); container.append(alert);
    const state = { alert, temporary, animations: [], timer: null, closing: false };
    states.set(container, state);
    if (!reducedMotion.matches) state.animations.push(container.animate([{ height: height + 'px' }, { height: container.getBoundingClientRect().height + 'px' }], { duration: 180, easing: 'ease-out' }));
    if (temporary) state.timer = setTimeout(() => dismiss(container), type === 'success' ? 3000 : 5000);
  }
  document.getElementById('reportEmailSettingsModal')?.addEventListener('hidden.bs.modal', () => {
    for (const [container, state] of states) if (state.temporary) clear(container);
  });
  window.PRIMAReportNotification = { show, dismiss };
})();
