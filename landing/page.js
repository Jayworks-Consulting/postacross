// Product tour tabs (arrow keys move between tabs) and a gentle reveal as sections scroll into view.
(() => {
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const show = (tab, focus) => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
    }
    if (focus) tab.focus();
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => show(t));
    t.addEventListener('keydown', (e) => {
      const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      show(tabs[(to + tabs.length) % tabs.length], true);
    });
  });

  const bill = [...document.querySelectorAll('[data-bill]')];
  for (const b of bill) b.addEventListener('click', () => {
    for (const o of bill) o.setAttribute('aria-pressed', String(o === b));
    for (const el of document.querySelectorAll('[data-m]')) el.textContent = b.dataset.bill === 'year' ? el.dataset.y : el.dataset.m;
    for (const el of document.querySelectorAll('.price small')) if (el.previousElementSibling) el.textContent = b.dataset.bill === 'year' ? ' a month, billed yearly' : ' a month';
  });

  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) return;
  const seen = new IntersectionObserver((list) => {
    for (const e of list) if (e.isIntersecting) { e.target.classList.add('in'); seen.unobserve(e.target); }
  }, { rootMargin: '0px 0px -8% 0px' });
  for (const el of document.querySelectorAll('.why, .included, .own, .dev, .pricing, .stats, .status, .secs, .compare')) {
    el.classList.add('reveal');
    seen.observe(el);
  }
})();
