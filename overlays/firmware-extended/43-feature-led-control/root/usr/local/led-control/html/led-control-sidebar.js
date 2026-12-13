(() => {
  if (window.__ledCtrlNavLoaded) return;
  window.__ledCtrlNavLoaded = true;
  const ID = 'led-ctrl-nav-link';
  const BULB_PATH = 'M9,21c0,0.55,0.45,1,1,1h4c0.55,0,1-0.45,1-1v-1H9V21z M12,2C8.14,2,5,5.14,5,9c0,2.38,1.19,4.47,3,5.74V17c0,0.55,0.45,1,1,1h6c0.55,0,1-0.45,1-1v-2.26c1.81-1.27,3-3.36,3-5.74C19,5.14,15.86,2,12,2z';

  function inject() {
    if (document.getElementById(ID)) return;
    const items = [...document.querySelectorAll('nav a, .v-navigation-drawer a, aside a')];
    const anchor = items.find(a => /toolhead/i.test(a.textContent || '')) || items.find(a => /machine/i.test(a.textContent || ''));
    if (!anchor || !anchor.parentElement) return;
    const a = anchor.cloneNode(true);
    a.id = ID;
    a.href = '/led-control/';
    a.classList.remove('router-link-active', 'router-link-exact-active', 'v-list-item--active');
    a.setAttribute('aria-current', 'false');
    a.addEventListener('click', e => { e.preventDefault(); window.location.assign('/led-control/'); });
    const path = a.querySelector('svg path');
    if (path) path.setAttribute('d', BULB_PATH);
    const titleEl = a.querySelector('.v-list-item__title, .v-list-item-title') || [...a.querySelectorAll('div, span')].find(el => el.children.length === 0 && el.textContent.trim().length > 0);
    if (titleEl) {
      titleEl.textContent = 'LED CONTROL';
      titleEl.style.fontSize = '';
      titleEl.style.letterSpacing = '';
    }
    anchor.parentElement.insertAdjacentElement('afterend', a);
  }

  const obs = new MutationObserver(inject);
  obs.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', inject);
  inject();
})();
