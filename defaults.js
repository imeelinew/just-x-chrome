/* Shared defaults and storage helpers for Just X (Chromium MV3) */
(() => {
  const STORAGE_KEY = 'justXSettings';

  const DEFAULT_NAV = {
    logo: true,
    home: true,
    explore: true,
    notifications: true,
    following: true,
    messages: false,
    calls: false,
    grok: false,
    money: false,
    bookmarks: true,
    lists: false,
    communities: false,
    creatorStudio: false,
    articles: false,
    premium: false,
    verifiedOrgs: false,
    profile: true,
    more: false,
    postButton: false,
    accountSwitcher: true
  };

  const DEFAULT_SETTINGS = {
    enabled: true,
    timelineWidth: 680,
    hideTimelineBorders: false,
    hideAds: true,
    hideComposer: true,
    hideForYouTab: false,
    hideNewPostsPill: false,
    hideTweetGrok: true,
    leftMode: 'compact', // 'full' | 'compact' | 'hidden'
    centerLeftNav: true,
    nav: { ...DEFAULT_NAV },
    hideRightSidebar: true,
    hideFloatingGrok: true,
    hideFloatingChat: true
  };

  const NAV_ITEMS = [
    { key: 'logo', label: 'X 标志' },
    { key: 'home', label: '主页' },
    { key: 'explore', label: '探索 / 搜索' },
    { key: 'notifications', label: '通知' },
    { key: 'following', label: '关注' },
    { key: 'messages', label: '聊天' },
    { key: 'calls', label: '呼叫' },
    { key: 'grok', label: 'Grok' },
    { key: 'money', label: 'Money' },
    { key: 'bookmarks', label: '书签 / 历史' },
    { key: 'lists', label: '列表' },
    { key: 'communities', label: '社群' },
    { key: 'creatorStudio', label: '创作者工作室' },
    { key: 'articles', label: '文章' },
    { key: 'premium', label: 'Premium' },
    { key: 'verifiedOrgs', label: '认证组织' },
    { key: 'profile', label: '个人资料' },
    { key: 'more', label: '更多' },
    { key: 'postButton', label: '发帖按钮' },
    { key: 'accountSwitcher', label: '底部账号' }
  ];

  function mergeSettings(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      ...DEFAULT_SETTINGS,
      ...src,
      timelineWidth: clampWidth(src.timelineWidth ?? DEFAULT_SETTINGS.timelineWidth),
      leftMode: ['full', 'compact', 'hidden'].includes(src.leftMode)
        ? src.leftMode
        : DEFAULT_SETTINGS.leftMode,
      nav: {
        ...DEFAULT_NAV,
        ...(src.nav && typeof src.nav === 'object' ? src.nav : {})
      }
    };
  }

  function clampWidth(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return DEFAULT_SETTINGS.timelineWidth;
    return Math.min(1040, Math.max(520, Math.round(n)));
  }

  function getBrowserApi() {
    if (typeof chrome !== 'undefined' && chrome.storage) return chrome;
    if (typeof browser !== 'undefined' && browser.storage) return browser;
    return null;
  }

  async function loadSettings() {
    const api = getBrowserApi();
    if (!api?.storage?.local) {
      throw new Error('Extension storage API unavailable');
    }
    const result = await api.storage.local.get(STORAGE_KEY);
    return mergeSettings(result?.[STORAGE_KEY]);
  }

  async function saveSettings(settings) {
    const merged = mergeSettings(settings);
    const api = getBrowserApi();
    if (!api?.storage?.local) {
      throw new Error('Extension storage API unavailable');
    }
    await api.storage.local.set({ [STORAGE_KEY]: merged });
    return merged;
  }

  globalThis.JustX = {
    STORAGE_KEY,
    DEFAULT_NAV,
    DEFAULT_SETTINGS,
    NAV_ITEMS,
    mergeSettings,
    clampWidth,
    getBrowserApi,
    loadSettings,
    saveSettings
  };
})();
