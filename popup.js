/* Just X — Popup controller (Chromium MV3) with permission check, one-click grant, and live tab push */
(() => {
  const {
    NAV_ITEMS,
    clampWidth,
    getBrowserApi,
    loadSettings,
    saveSettings
  } = globalThis.JustX;

  const REQUIRED_ORIGINS = ['https://x.com/*', 'https://twitter.com/*'];

  let state;
  let activeXTabId = null;

  const appEl = document.getElementById('app');
  const adStatEl = document.getElementById('adStat');
  const enabledEl = document.getElementById('enabled');
  const statusBannerEl = document.getElementById('statusBanner');
  const statusTextEl = document.getElementById('statusText');
  const statusActionEl = document.getElementById('statusAction');
  const widthSlider = document.getElementById('timelineWidth');
  const widthValue = document.getElementById('widthValue');
  const leftOptionsEl = document.getElementById('leftOptions');
  const navGridEl = document.getElementById('navGrid');

  const leftBtns = Array.from(document.querySelectorAll('[data-left]'));
  const toggleInputs = Array.from(document.querySelectorAll('input[data-key]'));

  let currentBannerHandler = null;

  function showStatus(text, actionLabel, onAction) {
    statusTextEl.textContent = text;
    if (actionLabel && onAction) {
      statusActionEl.textContent = actionLabel;
      statusActionEl.hidden = false;
      currentBannerHandler = onAction;
    } else {
      statusActionEl.hidden = true;
      currentBannerHandler = null;
    }
    statusBannerEl.hidden = false;
  }

  function hideStatus() {
    statusBannerEl.hidden = true;
    currentBannerHandler = null;
  }

  statusActionEl.addEventListener('click', () => {
    if (currentBannerHandler) currentBannerHandler();
  });

  const navChipMap = new Map();
  for (const item of NAV_ITEMS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'nav-chip';
    btn.dataset.navKey = item.key;
    btn.innerHTML = `<span>${item.label}</span><span class="nav-dot"></span>`;
    btn.addEventListener('click', () => {
      state.nav[item.key] = !state.nav[item.key];
      commit();
    });
    navGridEl.appendChild(btn);
    navChipMap.set(item.key, btn);
  }

  function updateAdStat(count) {
    if (typeof count === 'number' && count > 0) {
      adStatEl.textContent = `已过滤 ${count} 条广告`;
      adStatEl.hidden = false;
    } else {
      adStatEl.hidden = true;
    }
  }

  function render() {
    appEl.dataset.disabled = state.enabled ? '0' : '1';
    enabledEl.checked = state.enabled;

    widthSlider.value = String(state.timelineWidth);
    widthValue.textContent = `${state.timelineWidth} px`;

    for (const input of toggleInputs) {
      input.checked = Boolean(state[input.dataset.key]);
    }

    for (const btn of leftBtns) {
      btn.setAttribute('aria-pressed', btn.dataset.left === state.leftMode ? 'true' : 'false');
    }

    const leftHidden = state.leftMode === 'hidden';
    leftOptionsEl.hidden = leftHidden;
    navGridEl.hidden = leftHidden;
    for (const [key, btn] of navChipMap.entries()) {
      btn.setAttribute('aria-pressed', state.nav[key] ? 'true' : 'false');
    }
  }

  function isXUrl(url) {
    return typeof url === 'string' && /^https:\/\/(x|twitter)\.com(\/|$)/.test(url);
  }

  async function hasXPermission(api) {
    if (!api?.permissions?.contains) return true;
    try {
      return await api.permissions.contains({ origins: ['https://x.com/*'] });
    } catch {
      return true;
    }
  }

  async function ensureInjectedAndSend(api, tabId, payload) {
    try {
      return await api.tabs.sendMessage(tabId, payload);
    } catch {
      try {
        if (api.scripting?.insertCSS && api.scripting?.executeScript) {
          await api.scripting.insertCSS({ target: { tabId }, files: ['styles.css'] });
          await api.scripting.executeScript({ target: { tabId }, files: ['defaults.js', 'content.js'] });
        } else if (api.runtime?.sendMessage) {
          await api.runtime.sendMessage({ type: 'JUST_X_ENSURE_INJECTED', tabId });
        }
        return await api.tabs.sendMessage(tabId, payload);
      } catch {
        return null;
      }
    }
  }

  async function connectOpenTabs() {
    const api = getBrowserApi();
    if (!api?.tabs?.query) return;

    const granted = await hasXPermission(api);
    if (!granted) {
      showStatus('需要授权访问 x.com 才能生效', '立即授权', async () => {
        try {
          const ok = await api.permissions.request({ origins: REQUIRED_ORIGINS });
          if (ok) {
            hideStatus();
            await connectOpenTabs();
          }
        } catch {
          showStatus('请在浏览器扩展管理页中允许访问 x.com', null, null);
        }
      });
      return;
    }

    const payload = { type: 'JUST_X_PING' };

    try {
      const [activeTabs, xTabs] = await Promise.all([
        api.tabs.query({ active: true, currentWindow: true }),
        api.tabs.query({ url: REQUIRED_ORIGINS }).catch(() => [])
      ]);

      const activeTab = activeTabs?.[0];
      const seen = new Set();

      if (activeTab?.id && isXUrl(activeTab.url)) {
        activeXTabId = activeTab.id;
        seen.add(activeTab.id);
        const res = await ensureInjectedAndSend(api, activeTab.id, payload);
        if (res?.ok) {
          hideStatus();
          if (typeof res.filteredAds === 'number') {
            updateAdStat(res.filteredAds);
          }
        } else {
          showStatus('尚未连接到当前页面', '刷新生效', async () => {
            if (activeXTabId) {
              await api.tabs.reload(activeXTabId);
              window.close();
            }
          });
        }
      } else {
        hideStatus();
      }

      for (const tab of xTabs || []) {
        if (!tab.id || tab.discarded || seen.has(tab.id)) continue;
        seen.add(tab.id);
        ensureInjectedAndSend(api, tab.id, payload);
      }
    } catch {
      // Ignore if tabs cannot be queried
    }
  }

  // Submit each change immediately, even if the popup closes during a drag.
  // Open tabs follow storage.onChanged instead of receiving stale snapshots.
  let edit = 0;
  async function commit() {
    const current = ++edit;
    render();
    try {
      await saveSettings(state);
    } catch {
      if (current === edit) showStatus('设置未保存', '重试', commit);
      return;
    }
    if (current === edit && currentBannerHandler === commit) hideStatus();
  }

  enabledEl.addEventListener('change', () => {
    state.enabled = enabledEl.checked;
    commit();
  });

  widthSlider.addEventListener('input', () => {
    state.timelineWidth = clampWidth(widthSlider.value);
    commit();
  });

  for (const input of toggleInputs) {
    input.addEventListener('change', () => {
      state[input.dataset.key] = input.checked;
      commit();
    });
  }

  for (const btn of leftBtns) {
    btn.addEventListener('click', () => {
      state.leftMode = btn.dataset.left;
      commit();
    });
  }

  async function initialize() {
    try {
      state = await loadSettings();
    } catch {
      showStatus('无法读取已保存的设置', '重试', initialize);
      return;
    }
    hideStatus();
    render();
    enabledEl.disabled = false;
    document.getElementById('controls').hidden = false;
    connectOpenTabs();
  }

  initialize();
})();
