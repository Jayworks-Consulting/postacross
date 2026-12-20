const input = document.getElementById('address'), status = document.getElementById('status');
chrome.storage.sync.get('address').then(({ address }) => { input.value = address || 'http://localhost:3611'; });
document.querySelector('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  let url;
  try { url = new URL(input.value.trim()); } catch { status.textContent = 'That is not an address.'; return; }
  if (!/^https?:$/.test(url.protocol)) { status.textContent = 'It must start with http or https.'; return; }
  await chrome.storage.sync.set({ address: url.origin });
  input.value = url.origin;
  status.textContent = 'Saved';
});
