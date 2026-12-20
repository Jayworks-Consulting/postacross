// SPDX-License-Identifier: AGPL-3.0-only
// Opens PostAcross's Compose screen with the page's title and address filled in. Nothing is posted and nothing is sent
// anywhere else: the text travels after the "#", which browsers do not send to any server.
const DEFAULT = 'http://localhost:3611';

async function share(text) {
  const { address = DEFAULT } = await chrome.storage.sync.get('address');
  await chrome.tabs.create({ url: `${address}/#/compose?share=${encodeURIComponent(text.slice(0, 4000))}` });
}
const web = (u) => (/^https?:\/\//i.test(u || '') ? u : '');

chrome.action.onClicked.addListener((tab) => share([tab.title, web(tab.url)].filter(Boolean).join('\n\n')));

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'share', title: 'Share to PostAcross', contexts: ['page', 'selection', 'link'] });
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  const link = web(info.linkUrl) || web(info.pageUrl);
  const words = info.selectionText || (info.linkUrl ? '' : tab?.title || '');
  share([words, link].filter(Boolean).join('\n\n'));
});
