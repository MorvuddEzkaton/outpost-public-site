(() => {
  'use strict';
  const panel = document.querySelector('#demo-sale-help');
  const toggle = document.querySelector('#demo-sale-help-open');
  const sale = panel?.closest('[data-view-panel="sale"]');
  if (!panel || !toggle || !sale) return;
  const item = selector => panel.querySelector(selector);
  const start = item('[data-help-start]');
  const close = item('[data-help-close]');
  const tour = item('[data-help-tour]');
  const announcement = item('[data-help-step]');
  const back = item('[data-help-back]');
  const next = item('[data-help-next]');
  const show = item('[data-help-show]');
  const steps = [
    ['#sale-title', 'Це екран «Продаж». Тут знаходять товар і збирають навчальний чек.'],
    ['#product-search', 'Знайдіть демотовар за назвою, кодом або штрихкодом. Ви можете вибрати позицію самостійно.'],
    ['.check-header', 'Тут видно поточний чек. Якщо додали товар самостійно, звірте його назву, ціну й кількість.'],
    ['#cart-total', 'РАЗОМ показує суму поточного чека. На цьому показ завершується: оплату не проводимо.']
  ];
  let step = -1;
  let target = null;
  let trackedHeading = null;
  const clearTarget = () => {
    target?.classList.remove('demo-sale-help-target');
    if (trackedHeading) trackedHeading.removeAttribute('tabindex');
    trackedHeading = null;
    target = null;
  };
  const stop = (restoreFocus = true) => {
    clearTarget();
    step = -1;
    tour.hidden = true;
    start.hidden = false;
    panel.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) toggle.focus();
  };
  const render = () => {
    clearTarget();
    target = sale.querySelector(steps[step][0]);
    target?.classList.add('demo-sale-help-target');
    announcement.textContent = 'Крок ' + (step + 1) + ' із ' + steps.length + '. ' + steps[step][1]
      + (target ? '' : ' Цей елемент зараз недоступний; можна перейти далі або закрити показ.');
    back.disabled = step === 0;
    show.disabled = !target;
    next.textContent = step === steps.length - 1 ? 'Завершити' : 'Далі';
  };
  toggle.hidden = false;
  toggle.addEventListener('click', () => {
    if (!panel.hidden) return stop();
    panel.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    start.focus();
  });
  start.addEventListener('click', () => {
    step = 0;
    start.hidden = true;
    tour.hidden = false;
    render();
    next.focus();
  });
  close.addEventListener('click', () => stop());
  back.addEventListener('click', () => {
    if (step > 0) renderAfterChange(-1);
  });
  const renderAfterChange = delta => {
    step += delta;
    render();
    if (document.activeElement === back && back.disabled) next.focus();
  };
  next.addEventListener('click', () => {
    if (step >= steps.length - 1) stop();
    else if (step >= 0) renderAfterChange(1);
  });
  show.addEventListener('click', () => {
    if (!target?.isConnected) return render();
    if (!target.matches('input, button, a[href], [tabindex]')) {
      target.setAttribute('tabindex', '-1');
      trackedHeading = target;
    }
    target.focus();
    target.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  });
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.key !== 'Escape' || panel.hidden || document.querySelector('dialog[open]')) return;
    if (!sale.contains(document.activeElement)) return;
    event.preventDefault();
    stop();
  });
  new MutationObserver(() => {
    if (!panel.hidden && !sale.classList.contains('is-active')) stop(false);
  }).observe(sale, { attributes: true, attributeFilter: ['class'] });
})();
