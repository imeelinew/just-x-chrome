/* Just X — Background service worker (Chromium MV3): auto-inject into already-open X tabs */
(() => {
  const api = typeof chrome !== 'undefined' ? chrome : browser;
  const TARGET_URLS = ['https://x.com/*', 'https://twitter.com/*'];

  async function injectIntoTab(tabId) {
    if (!tabId) return false;
    try {
      // Check if content script is already live on this tab
      const pong = await api.tabs.sendMessage(tabId, { type: 'JUST_X_PING' });
      if (pong?.ok) return true;
    } catch {
      // Not injected yet — proceed to inject
    }

    try {
      if (api.scripting?.insertCSS && api.scripting?.executeScript) {
        await api.scripting.insertCSS({
          target: { tabId },
          files: ['styles.css']
        });
        await api.scripting.executeScript({
          target: { tabId },
          files: ['defaults.js', 'content.js']
        });
        return true;
      }
    } catch {
      // Tab may not be permitted yet, discarded, or not scriptable
    }
    return false;
  }

  async function injectAllOpenTabs() {
    try {
      const tabs = await api.tabs.query({ url: TARGET_URLS });
      await Promise.all(
        (tabs || [])
          .filter((tab) => tab?.id && !tab.discarded)
          .map((tab) => injectIntoTab(tab.id))
      );
    } catch {
      // Ignore if tabs query fails before host permission is granted
    }
  }

  if (api.runtime?.onInstalled) {
    api.runtime.onInstalled.addListener(() => {
      injectAllOpenTabs();
    });
  }

  if (api.runtime?.onStartup) {
    api.runtime.onStartup.addListener(() => {
      injectAllOpenTabs();
    });
  }

  if (api.permissions?.onAdded) {
    api.permissions.onAdded.addListener(() => {
      injectAllOpenTabs();
    });
  }

  if (api.runtime?.onMessage) {
    api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type === 'JUST_X_ENSURE_INJECTED' && message.tabId) {
        injectIntoTab(message.tabId)
          .then((ok) => sendResponse({ ok }))
          .catch(() => sendResponse({ ok: false }));
        return true;
      }
      return false;
    });
  }
})();
