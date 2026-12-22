// Fills in prices and links from config.js. A button with nowhere to go says so and is not a link.
(() => {
  const shop = window.SHOP || {};
  for (const el of document.querySelectorAll('[data-price]')) {
    const price = shop.price?.[el.dataset.price];
    if (price) el.textContent = price;
  }
  const off = (el, text) => { el.setAttribute('aria-disabled', 'true'); if (text) el.textContent = text; };
  for (const el of document.querySelectorAll('[data-buy]')) {
    const url = shop.buy?.[el.dataset.buy] || '';
    if (url.startsWith('https://')) el.href = url; else off(el, 'Not on sale yet');
  }
  for (const el of document.querySelectorAll('[data-contact]')) {
    if (shop.email) {
      el.href = `mailto:${shop.email}?subject=${encodeURIComponent(el.dataset.contact)}`;
      if ('showEmail' in el.dataset) el.textContent = shop.email;
    }
    else off(el, el.classList.contains('btn') ? 'Contact details coming soon' : '');
  }
})();
