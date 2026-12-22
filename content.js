/* Just X — Lean content script for both X layouts (Chromium MV3) */
(() => {
  if (globalThis.__JUST_X_CONTENT_LOADED__) return;
  globalThis.__JUST_X_CONTENT_LOADED__ = true;

  const { STORAGE_KEY, mergeSettings, getBrowserApi, loadSettings } = globalThis.JustX;
  const api = getBrowserApi();

  let currentSettings;
  let filteredAdCount = 0;
  let countedAdNodes = new WeakSet();
  let checkedStretchNodes = new WeakSet();
  let scanScheduled = false;
  let lastPath = location.pathname;
  let domObserver = null;
  let cleanedUp = false;

  /* ------------------------------------------------------------------------
     0. Extension lifecycle guard (cleanly detach if extension is reloaded)
     ------------------------------------------------------------------------ */
  function isContextValid() {
    try {
      return Boolean(api?.runtime?.id);
    } catch {
      return false;
    }
  }

  function cleanup() {
    if (cleanedUp) return;
    cleanedUp = true;
    if (domObserver) {
      domObserver.disconnect();
      domObserver = null;
    }
    window.removeEventListener('resize', handleViewportOrRouteChange);
    window.removeEventListener('popstate', handleViewportOrRouteChange);
    if (window.navigation?.removeEventListener) {
      window.navigation.removeEventListener('currententrychange', handleViewportOrRouteChange);
    }
  }

  /* ------------------------------------------------------------------------
     1. Root attributes & CSS variables
     ------------------------------------------------------------------------ */
  const camelToKebab = (s) => s.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
  const isDmPath = () => location.pathname.startsWith('/messages') || location.pathname.startsWith('/i/chat');
  const isHomePath = () => location.pathname === '/' || /^\/home\/?$/.test(location.pathname);
  const isNotificationsPath = () => /^\/notifications(\/|$)/.test(location.pathname);

  function getPageType() {
    if (isDmPath()) return 'dm';
    if (isHomePath()) return 'home';
    if (isNotificationsPath()) return 'notifications';
    return 'main';
  }

  function syncPageAttribute() {
    const root = document.documentElement;
    if (!root) return;
    const page = getPageType();
    if (root.dataset.jxPage !== page) {
      root.dataset.jxPage = page;
    }
  }

  function applySettingsToRoot(settings) {
    const root = document.documentElement;
    if (!root) return;

    root.dataset.jxEnabled = settings.enabled ? '1' : '0';
    syncPageAttribute();
    root.style.setProperty('--jx-requested-width', `${settings.timelineWidth}px`);
    root.style.setProperty('--jx-width', 'var(--jx-requested-width)');
    root.dataset.jxHideBorders = settings.hideTimelineBorders ? '1' : '0';
    root.dataset.jxHideAds = settings.hideAds ? '1' : '0';
    root.dataset.jxHideComposer = settings.hideComposer ? '1' : '0';
    root.dataset.jxHideForyou = settings.hideForYouTab ? '1' : '0';
    root.dataset.jxHideNewPosts = settings.hideNewPostsPill ? '1' : '0';
    root.dataset.jxHideTweetGrok = settings.hideTweetGrok ? '1' : '0';
    root.dataset.jxLeft = settings.leftMode;
    root.dataset.jxLeftCenter = settings.centerLeftNav ? '1' : '0';
    root.dataset.jxHideRight = settings.hideRightSidebar ? '1' : '0';
    root.dataset.jxHideFloatGrok = settings.hideFloatingGrok ? '1' : '0';
    root.dataset.jxHideFloatChat = settings.hideFloatingChat ? '1' : '0';

    for (const [key, visible] of Object.entries(settings.nav)) {
      root.setAttribute(`data-jx-nav-${camelToKebab(key)}`, visible ? '1' : '0');
    }
  }

  function ensureHeadStylesheet() {
    const head = document.head || document.querySelector('head');
    if (!head || !isContextValid() || !api?.runtime?.getURL) return;
    const href = api.runtime.getURL('styles.css');
    const existing = document.getElementById('just-x-stylesheet');
    if (existing) {
      if (existing.getAttribute('href') !== href) {
        existing.setAttribute('href', href);
      }
      return;
    }
    const link = document.createElement('link');
    link.id = 'just-x-stylesheet';
    link.rel = 'stylesheet';
    link.href = href;
    head.appendChild(link);
  }

  /* ------------------------------------------------------------------------
     2. Shell detection (wrap + left nav column around <main>)
     ------------------------------------------------------------------------ */
  // X can replace the shell without reloading the document.
  const shellNodes = new Map();
  function markNode(key, node) {
    const old = shellNodes.get(key);
    if (old === node) return false;
    if (old) delete old.dataset[key];
    if (node) node.dataset[key] = '1';
    shellNodes.set(key, node);
    return true;
  }

  function findActiveMain() {
    const mains = document.querySelectorAll('main');
    if (mains.length === 0) return null;
    if (mains.length === 1) return mains[0];
    for (const m of mains) {
      if (m.hidden || m.getAttribute('aria-hidden') === 'true') continue;
      const r = m.getBoundingClientRect();
      if (r.width > 0 || r.height > 0) return m;
    }
    return mains[0];
  }

  function markShell() {
    const main = findActiveMain();
    if (!main) {
      // Preserve connected shell markers (especially jxNavcol) while React
      // temporarily swaps <main> during SPA route transitions.
      let changed = false;
      for (const [key, node] of shellNodes.entries()) {
        if (node && !node.isConnected) {
          delete node.dataset[key];
          shellNodes.set(key, null);
          changed = true;
        }
      }
      const existingNav = shellNodes.get('jxNavcol');
      return existingNav?.isConnected ? { main: null, navCol: existingNav, changed } : null;
    }

    const wrap = main.parentElement;
    const primary = main.querySelector('[data-testid="primaryColumn"]');
    const banner = wrap?.querySelector(':scope > header[role="banner"], :scope > header:has(nav)');
    // Classic X puts both columns inside main. Never resize the outer main
    // as a timeline, even while the columns are still mounting.
    const classic = primary || banner || main.querySelector('[data-testid="sidebarColumn"]');
    const next = !classic;
    const navCol = banner || (next ? wrap?.previousElementSibling : null) || null;
    let changed = false;
    if (navCol) changed = markNode('jxNavcol', navCol) || changed;
    changed = markNode('jxWrap', next && wrap && wrap !== document.body ? wrap : null) || changed;
    changed = markNode('jxShell', next && wrap && wrap !== document.body && wrap.parentElement !== document.body ? wrap.parentElement : null) || changed;
    changed = markNode('jxClassic', classic ? main : null) || changed;
    changed = markNode('jxColumns', primary && primary.parentElement !== main ? primary.parentElement : null) || changed;
    changed = markNode('jxTimeline', primary || (next ? main : null)) || changed;
    return { main: primary || (next ? main : null), navCol: navCol || shellNodes.get('jxNavcol') || null, changed };
  }

  /* ------------------------------------------------------------------------
     3. Left navigation item & compact label tagging
     ------------------------------------------------------------------------ */
  const NAV_RULES = [
    { key: 'postButton', hrefs: [/\/compose\/post/i, /\/compose\/tweet/i], icons: [], labels: [/^(帖子|发帖|post)$/i] },
    { key: 'home', hrefs: [/^\/home\/?$/], icons: [/^icon-home/i], labels: [/^(主页|home)$/i] },
    { key: 'explore', hrefs: [/^\/explore\/?$/], icons: [/^icon-search/i, /^icon-explore/i], labels: [/^(探索|explore)$/i] },
    { key: 'notifications', hrefs: [/^\/notifications\/?$/], icons: [/^icon-bell/i, /^icon-notif/i], labels: [/^(通知|notifications?)$/i] },
    { key: 'messages', hrefs: [/^\/messages\/?/, /^\/i\/chat\/?/], icons: [/^icon-(chat|envelope|mail|message)/i], labels: [/^(聊天|私信|chat|messages?)$/i] },
    { key: 'calls', hrefs: [/\/calls/i], icons: [/^icon-(phone|call)/i], labels: [/^(呼叫|通话|calls?)$/i] },
    { key: 'grok', hrefs: [/\/grok/i], icons: [/^icon-logo-grok/i], labels: [/^grok$/i] },
    { key: 'money', hrefs: [/\/money/i], icons: [/^icon-(xmoney|payments|money)/i], labels: [/^(money|x money)$/i] },
    { key: 'bookmarks', hrefs: [/\/bookmarks/i, /\/history/i], icons: [/^icon-(bookmark|history)/i], labels: [/^(书签|历史|bookmarks?|history)$/i] },
    { key: 'lists', hrefs: [/\/lists\/?$/], icons: [/^icon-list/i], labels: [/^(列表|lists?)$/i] },
    { key: 'communities', hrefs: [/\/communities\/?$/], icons: [/^icon-communit/i], labels: [/^(社群|communit(y|ies))$/i] },
    { key: 'creatorStudio', hrefs: [/studio\.x\.com/i, /creator/i, /monetization/i], icons: [/^icon-(creator|studio|rocket)/i], labels: [/^(创作者工作室|creator studio)$/i] },
    { key: 'articles', hrefs: [/\/articles/i], icons: [/^icon-article/i], labels: [/^(文章|articles?)$/i] },
    { key: 'premium', hrefs: [/\/premium/i], icons: [/^icon-premium/i, /^icon-verified-badge/i], labels: [/^premium$/i] },
    { key: 'verifiedOrgs', hrefs: [/\/verified-orgs/i], icons: [], labels: [/^(认证组织|verified orgs)$/i] },
    { key: 'following', hrefs: [/^\/i\/connect_people\b/], icons: [/^icon-person-follow/i], labels: [/^(关注|following|connect)$/i] },
    { key: 'profile', hrefs: [], icons: [/^icon-(person|profile|user)/i], labels: [/^(个人资料|profile)$/i] },
    { key: 'more', hrefs: [], icons: [/^icon-(more|ellipsis)/i], labels: [/^(更多|more)$/i] }
  ];

  function classifyNavControl(el) {
    if (el.dataset.testid === 'SideNav_AccountSwitcher_Button') return 'accountSwitcher';
    if (el.dataset.testid === 'AppTabBar_More_Menu') return 'more';
    const href = el.getAttribute('href') || '';
    const icon = el.querySelector('svg[data-icon]')?.getAttribute('data-icon') || '';
    const aria = (el.getAttribute('aria-label') || '').trim();
    const text = (el.textContent || '').trim();
    const cleanText = text.replace(/^\d+\+?\s*/, '').replace(/\s*\d+\+?$/, '').trim();

    // X brand logo link at the top of the sidebar
    if ((href === '/home' || href === '/') && !cleanText && (icon.includes('logo-x') || /^x$/i.test(aria) || el.closest('h1'))) {
      return 'logo';
    }

    // Bottom account switcher button (contains @handle or avatar image)
    if (el.tagName === 'BUTTON' && (/@[A-Za-z0-9_]+/.test(text) || el.querySelector('img'))) {
      return 'accountSwitcher';
    }

    for (const rule of NAV_RULES) {
      if (href && rule.hrefs.some((re) => re.test(href))) return rule.key;
      if (icon && rule.icons.some((re) => re.test(icon))) return rule.key;
      if (aria && rule.labels.some((re) => re.test(aria))) return rule.key;
      if (cleanText && rule.labels.some((re) => re.test(cleanText))) return rule.key;
    }

    return null;
  }

  function markCompactLabels(control) {
    // Tag text-bearing leaf elements (not pure unread badge digits) so compact mode hides them cleanly
    let tagged = false;
    const candidates = control.querySelectorAll('span, div');
    for (const node of candidates) {
      if (node.dataset.jxNavLabel === '1') continue;
      if (node.querySelector('svg, img')) continue;
      const txt = (node.textContent || '').trim();
      if (!txt || /^\d+\+?$/.test(txt)) continue;
      // Only tag the outermost text container that doesn't hold an icon
      if (node.parentElement && !node.parentElement.querySelector('svg, img') && node.parentElement !== control) continue;
      node.dataset.jxNavLabel = '1';
      tagged = true;
    }
    return tagged;
  }

  function updateLeftNavOffset(navCol, main) {
    const root = document.documentElement;
    if (!root || !currentSettings) return;

    if (!currentSettings.enabled || currentSettings.leftMode === 'hidden') {
      root.style.setProperty('--jx-left-x', '16px');
      root.style.setProperty('--jx-left-y', '0px');
      return;
    }

    if (!navCol || !navCol.isConnected) return;

    // X uses a full-height sticky flex column. Center its children in CSS
    // so the account button and scrollable menu stay inside the viewport.
    if (navCol.hasAttribute('data-app-frame-nav')) {
      const available = currentSettings.hideRightSidebar
        ? (root.clientWidth - currentSettings.timelineWidth) / 2
        : root.clientWidth - currentSettings.timelineWidth - 360;
      const expanded = currentSettings.leftMode === 'full' && available >= 256;
      const mode = expanded ? '1' : '0';
      if (navCol.dataset.jxExpanded !== mode) navCol.dataset.jxExpanded = mode;
      root.style.setProperty('--jx-left-x', Math.max(0, Math.round((available - (expanded ? 256 : 72)) / 2)) + 'px');
      root.style.setProperty('--jx-left-y', '0px');
      return;
    }

    const navRect = navCol.getBoundingClientRect();
    if (navRect.width === 0 && navRect.height === 0) return;

    let minRelTop = Infinity;
    let maxRelBottom = -Infinity;
    let minRelLeft = Infinity;
    let maxRelRight = -Infinity;

    for (const item of navCol.querySelectorAll('[data-jx-nav]')) {
      const r = item.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;

      const relTop = r.top - navRect.top;
      const relBottom = r.bottom - navRect.top;
      if (relTop < minRelTop) minRelTop = relTop;
      if (relBottom > maxRelBottom) maxRelBottom = relBottom;

      // Measure actual visible icons & text spans so full-width hover boxes don't skew horizontal centering
      const visualParts = item.querySelectorAll('svg, img, [data-jx-nav-label="1"]');
      let measuredPart = false;
      for (const part of visualParts) {
        const pr = part.getBoundingClientRect();
        if (pr.width === 0 || pr.height === 0) continue;
        measuredPart = true;
        const rl = pr.left - navRect.left;
        const rr = pr.right - navRect.left;
        if (rl < minRelLeft) minRelLeft = rl;
        if (rr > maxRelRight) maxRelRight = rr;
      }
      if (!measuredPart) {
        const rl = r.left - navRect.left;
        const rr = r.right - navRect.left;
        if (rl < minRelLeft) minRelLeft = rl;
        if (rr > maxRelRight) maxRelRight = rr;
      }
    }

    // Horizontal: optically center between viewport left edge (0) and timeline left edge.
    // Guard against transient <main> dimensions during SPA tab switches.
    if (!currentSettings.hideRightSidebar) {
      if (root.style.getPropertyValue('--jx-left-x') !== '16px') {
        root.style.setProperty('--jx-left-x', '16px');
      }
    } else if (Number.isFinite(minRelLeft) && Number.isFinite(maxRelRight)) {
      const vw = root.clientWidth || window.innerWidth;
      const expectedMainWidth = Math.min(vw, currentSettings.timelineWidth);
      const expectedMainLeft = Math.max(0, (vw - expectedMainWidth) / 2);

      let mainLeft = expectedMainLeft;
      if (main && main.isConnected) {
        const mr = main.getBoundingClientRect();
        if (mr.width >= 300 && Math.abs(mr.width - expectedMainWidth) <= 24 && mr.left >= 0) {
          mainLeft = mr.left;
        }
      }

      const visualWidth = maxRelRight - minRelLeft;
      const centeredX = Math.round((mainLeft - visualWidth) / 2 - minRelLeft);
      const minX = Math.round(12 - minRelLeft);
      const maxX = Math.round(mainLeft - visualWidth - 12 - minRelLeft);
      const offsetX = maxX >= minX ? Math.min(maxX, Math.max(minX, centeredX)) : minX;
      const nextX = `${offsetX}px`;
      if (root.style.getPropertyValue('--jx-left-x') !== nextX) {
        root.style.setProperty('--jx-left-x', nextX);
      }
    }

    // Vertical: center visible nav stack when enabled
    if (!currentSettings.centerLeftNav) {
      if (root.style.getPropertyValue('--jx-left-y') !== '0px') {
        root.style.setProperty('--jx-left-y', '0px');
      }
    } else if (Number.isFinite(minRelTop) && Number.isFinite(maxRelBottom)) {
      const contentHeight = maxRelBottom - minRelTop;
      const offsetY = Math.max(0, Math.round((window.innerHeight - contentHeight) / 2 - minRelTop));
      const nextY = `${offsetY}px`;
      if (root.style.getPropertyValue('--jx-left-y') !== nextY) {
        root.style.setProperty('--jx-left-y', nextY);
      }
    }
  }

  function tagLeftNavigation(navCol) {
    if (!navCol) return false;

    let changed = false;
    const controls = navCol.querySelectorAll('a, button, [role="button"]');
    for (const ctrl of controls) {
      const host = ctrl.closest('li') || ctrl;
      if (!host.dataset.jxNav || host.dataset.jxNav === 'profile') {
        const key = classifyNavControl(ctrl);
        if (key && key !== host.dataset.jxNav) {
          host.dataset.jxNav = key;
          changed = true;
        }
      }
      if (host.dataset.jxNav && host.dataset.jxNav !== 'logo') {
        if (markCompactLabels(ctrl)) changed = true;
      }
    }
    return changed;
  }

  /* ------------------------------------------------------------------------
     4. Ad / Promoted Post Filtering + New Posts Pill
     ------------------------------------------------------------------------ */
  const TEXT_SEL = '[data-testid="tweetText"], [dir="auto"].whitespace-pre-wrap';
  const EXACT_AD_WORDS = new Set(['ad', 'promoted', 'boosted', '广告', '推广', '赞助', 'プロモーション', 'anuncio', 'sponsorisé', '광고']);
  const FOOTER_AD_RE = /^(来自\s*.+\s*的广告|由\s*.+\s*推广|ad\s+by\s+.+|promoted\s+by\s+.+|sponsored\s+by\s+.+)$/i;

  function isPromotedArticle(article) {
    if (article.closest('[data-testid="placementTracking"]') || article.querySelector('[data-ad-disclosure]')) return true;

    for (const el of article.querySelectorAll('span, a, div')) {
      if (el.childElementCount > 0) continue;
      if (el.closest(TEXT_SEL)) continue;
      const txt = (el.textContent || '').trim();
      if (!txt || txt.length > 80) continue;
      if (EXACT_AD_WORDS.has(txt.toLowerCase())) return true;
      if (FOOTER_AD_RE.test(txt)) return true;
    }

    // Timestamps can be absent while X hydrates or recycles a normal row.
    return false;
  }

  function tagTimeline(main) {
    if (!main) return;

    const staleRows = new Set(main.querySelectorAll('[data-jx-ad]'));
    for (const article of main.querySelectorAll('article')) {
      // Skip nested quoted articles
      if (article.parentElement?.closest('article')) continue;
      const row = article.closest('li') || article;

      if (isPromotedArticle(article)) {
        staleRows.delete(row);
        if (row.dataset.jxAd !== '1') row.dataset.jxAd = '1';
        if (currentSettings.enabled && currentSettings.hideAds && !countedAdNodes.has(article)) {
          countedAdNodes.add(article);
          filteredAdCount += 1;
        }
      }
    }
    // A virtual row may be reused for a non-article, such as a suggestion.
    for (const row of staleRows) delete row.dataset.jxAd;

    // A recycled button or row can change purpose without being removed.
    const pills = new Set();
    for (const btn of main.querySelectorAll('button, [role="button"]')) {
      if (btn.closest('article, [role="dialog"]')) continue;
      const txt = (btn.textContent || btn.getAttribute('aria-label') || '').trim();
      if (!/^(Show (?:[\d,]+\+?|new) posts?|显示\s*(?:[\d,]+\+?\s*条|新)帖子)$/i.test(txt)) continue;
      const parent = btn.parentElement;
      pills.add(parent && parent !== main && parent.childElementCount === 1 && parent.matches('li, div')
        ? parent : btn);
    }
    for (const old of main.querySelectorAll('[data-jx-new-posts]')) {
      if (!pills.has(old)) delete old.dataset.jxNewPosts;
    }
    for (const pill of pills) {
      if (pill.dataset.jxNewPosts !== '1') pill.dataset.jxNewPosts = '1';
    }
  }

  /* ------------------------------------------------------------------------
     5. Inline Top Composer, "For You" Tab, Floating Bottom-Right Buttons
     ------------------------------------------------------------------------ */
  function findInlineComposer(main) {
    if (!main || !isHomePath()) return null;

    // X can mount the toolbar after the editor or keep only the collapsed row.
    // Lists inside the toolbar are controls, not timeline boundaries.
    const excluded = '[role="dialog"], article, [data-testid="sidebarColumn"]';
    const inline = main.querySelector(`[data-testid="tweetButtonInline"]:not(:is(${excluded}) *)`);
    const anchor = inline || main.querySelector(
      `:is([data-testid="toolBar"], [data-testid="tweetTextarea_0"], [contenteditable="true"], textarea):not(:is(${excluded}, [data-testid="cellInnerDiv"]) *)`
    );
    if (!anchor) return null;

    const boundary = 'article, [role="tablist"], [role="feed"], [role="dialog"], [data-testid="cellInnerDiv"]';
    let row = anchor;
    while (row.parentElement && row.parentElement !== main) {
      if (row.matches('[data-testid="cellInnerDiv"], section')) break;
      const parent = row.parentElement;
      if (parent.matches('[role="feed"], [role="tablist"]') || parent.querySelector(boundary)) break;
      if ([...parent.children].some(child => child !== row && child.matches('section, [role="region"]'))) break;
      row = parent;
    }
    return row;
  }

  function tagForYouTab(main) {
    if (!main || !isHomePath()) return;
    const tablist = main.querySelector('[role="tablist"]');
    if (!tablist) return;

    let forYouTab = tablist.querySelector('[data-pinned-timeline="for-you"]');
    let followingTab = tablist.querySelector('[data-pinned-timeline="following"]');

    for (const tab of tablist.querySelectorAll('[role="tab"]')) {
      const txt = (tab.textContent || '').trim();
      if (!forYouTab && /^(为你推荐|for you)$/i.test(txt)) forYouTab = tab;
      if (!followingTab && /^(正在关注|following)$/i.test(txt)) followingTab = tab;
    }

    if (forYouTab) {
      const target = forYouTab.closest('[role="tab"]') || forYouTab;
      target.dataset.jxForyouTab = '1';
      if (
        currentSettings.enabled &&
        currentSettings.hideForYouTab &&
        followingTab &&
        target.getAttribute('aria-selected') === 'true'
      ) {
        followingTab.click();
      }
    }
  }

  function hasFixedAncestor(el) {
    let cur = el;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (getComputedStyle(cur).position === 'fixed') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function findCompactButtonWrapper(btn) {
    // Walk up to the outermost circular bubble shell (<= 92px square),
    // even when it has sibling badge/overlay children so no empty white circle remains.
    let target = btn;
    let parent = btn.parentElement;
    while (parent && parent !== document.body && parent !== document.documentElement) {
      const r = parent.getBoundingClientRect();
      if (r.width > 0 && r.width <= 92 && r.height > 0 && r.height <= 92) {
        target = parent;
        parent = parent.parentElement;
      } else {
        break;
      }
    }
    return target;
  }

  function tagFloatingWidgets() {
    // Geometry + fixed-position detection: independent of Tailwind class names
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (vw < 400 || vh < 300) return;

    const candidates = document.querySelectorAll('button, a, [role="button"]');
    for (const el of candidates) {
      if (el.closest('main, [data-jx-navcol="1"], [role="dialog"], [role="menu"], [data-jx-float]')) continue;
      if (!el.querySelector('svg')) continue;

      const r = el.getBoundingClientRect();
      if (r.width < 28 || r.width > 100 || r.height < 28 || r.height > 100) continue;
      if (r.right < vw - 140 || r.bottom < vh - 240) continue;
      if (!hasFixedAncestor(el)) continue;

      const icon = el.querySelector('svg[data-icon]')?.getAttribute('data-icon') || '';
      const aria = (el.getAttribute('aria-label') || '').trim();
      const isGrok =
        /grok/i.test(icon) ||
        /grok/i.test(aria) ||
        Boolean(el.querySelector('svg[data-icon^="icon-logo-grok"]'));
      const isChat =
        /chat|message|dm|envelope/i.test(icon) ||
        /chat|message|私信|聊天/i.test(aria);

      // Unknown fixed buttons can belong to accessibility or other extensions.
      const kind = isGrok ? 'grok' : isChat ? 'chat' : null;
      if (kind) {
        const host = el.closest('[data-slot="xds-dock-window"]') || findCompactButtonWrapper(el);
        host.dataset.jxFloat = kind;
      }
    }
  }

  /* ------------------------------------------------------------------------
     6. Fast Microtask Layout Sync + Throttled Full Scan
     ------------------------------------------------------------------------ */
  const STRETCH_CANDIDATE_SEL = [
    'section',
    'ul',
    'ol',
    'li',
    '[role="feed"]',
    '[role="list"]',
    '[role="listitem"]',
    '[data-testid="cellInnerDiv"]',
    '[data-testid="notification"]',
    ':scope > div',
    ':scope > div > div',
    ':scope > div > div > div',
    ':scope > div > div > div > div',
    ':scope > div > div > div > div > div',
    ':scope > div > div > div > div > div > div'
  ].join(', ');

  function stretchCappedFeedContainers(timeline) {
    if (!timeline || !currentSettings?.enabled || isDmPath()) return;
    if (currentSettings.timelineWidth <= 600) return;

    const unseen = [];
    for (const el of timeline.querySelectorAll(STRETCH_CANDIDATE_SEL)) {
      if (el.dataset.jxStretch === '1' || checkedStretchNodes.has(el)) continue;
      if (el.closest('article, [role="dialog"], [role="menu"], [role="tablist"], header, nav, button, form')) {
        checkedStretchNodes.add(el);
        continue;
      }
      unseen.push(el);
    }
    if (unseen.length === 0) return;

    const timelineWidth = timeline.getBoundingClientRect().width;
    if (timelineWidth < 640) return;

    for (const el of unseen) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.display === 'inline') continue;

      const parent = el.parentElement;
      if (parent) {
        const pCs = getComputedStyle(parent);
        const isRowFlex = (pCs.display === 'flex' || pCs.display === 'inline-flex') && !pCs.flexDirection.startsWith('column');
        const isMultiColGrid = (pCs.display === 'grid' || pCs.display === 'inline-grid') && pCs.gridTemplateColumns.trim().split(/\s+/).length > 1;
        if (isRowFlex || isMultiColGrid) {
          checkedStretchNodes.add(el);
          continue;
        }
      }

      const maxW = parseFloat(cs.maxWidth);
      let shouldStretch = Number.isFinite(maxW) && maxW >= 540 && maxW <= 660 && maxW < timelineWidth - 20;

      if (!shouldStretch) {
        const rect = el.getBoundingClientRect();
        if (rect.width >= 540 && rect.width <= 660 && rect.width < timelineWidth - 20) {
          const pRect = parent?.getBoundingClientRect();
          if (pRect && pRect.width >= timelineWidth - 40) {
            shouldStretch = true;
          }
        }
      }

      if (shouldStretch) {
        el.dataset.jxStretch = '1';
      } else if (el.getBoundingClientRect().width > 0) {
        checkedStretchNodes.add(el);
      }
    }
  }

  function syncLayoutFast(forceNavOffset = false) {
    if (!currentSettings) return null;
    try {
      ensureHeadStylesheet();

      let routeChanged = false;
      if (location.pathname !== lastPath) {
        lastPath = location.pathname;
        filteredAdCount = 0;
        countedAdNodes = new WeakSet();
        checkedStretchNodes = new WeakSet();
        syncPageAttribute();
        routeChanged = true;
      }

      const shell = markShell();
      if (shell) {
        const navChanged = tagLeftNavigation(shell.navCol);
        if (shell.main) {
          markNode('jxComposer', findInlineComposer(shell.main));
          tagForYouTab(shell.main);
          stretchCappedFeedContainers(shell.main);
        }
        const missingLeftOffset = !document.documentElement?.style.getPropertyValue('--jx-left-x');
        if (forceNavOffset || routeChanged || shell.changed || navChanged || missingLeftOffset) {
          updateLeftNavOffset(shell.navCol, shell.main);
        }
      }
      return shell;
    } catch {
      return null;
    }
  }

  function runScan() {
    scanScheduled = false;
    if (!isContextValid()) {
      cleanup();
      return;
    }
    if (!currentSettings) return;
    try {
      const shell = syncLayoutFast(true);
      if (shell?.main) {
        tagTimeline(shell.main);
      }
      tagFloatingWidgets();
    } catch {
      // Never let an unexpected DOM state break future scans
    }
  }

  function scheduleScan() {
    if (scanScheduled || cleanedUp) return;
    scanScheduled = true;
    requestAnimationFrame(runScan);
  }

  function handleDomMutation() {
    if (!isContextValid()) {
      cleanup();
      return;
    }
    if (currentSettings) {
      syncLayoutFast(false);
    }
    scheduleScan();
  }

  function handleViewportOrRouteChange() {
    if (!isContextValid()) {
      cleanup();
      return;
    }
    if (currentSettings) {
      syncLayoutFast(true);
    }
    scheduleScan();
  }

  function startObserver() {
    if (cleanedUp) return;
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', startObserver, { once: true });
      return;
    }
    runScan();
    domObserver = new MutationObserver(handleDomMutation);
    domObserver.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', handleViewportOrRouteChange, { passive: true });
    window.addEventListener('popstate', handleViewportOrRouteChange, { passive: true });
    if (window.navigation?.addEventListener) {
      window.navigation.addEventListener('currententrychange', handleViewportOrRouteChange);
    }
  }

  function updateSettings(raw) {
    const prevWidth = currentSettings?.timelineWidth;
    currentSettings = mergeSettings(raw);
    if (prevWidth !== currentSettings.timelineWidth) {
      checkedStretchNodes = new WeakSet();
    }
    applySettingsToRoot(currentSettings);
    syncLayoutFast(true);
    // Recalculate after layout reflects the new timeline width
    scheduleScan();
    requestAnimationFrame(() => scheduleScan());
  }

  // A storage change may arrive before the initial read completes.
  loadSettings().then((saved) => {
    if (!currentSettings) updateSettings(saved);
  }).catch(() => {
    // Leave X untouched until storage becomes available.
  });

  if (api?.storage?.onChanged) {
    api.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[STORAGE_KEY]) return;
      updateSettings(changes[STORAGE_KEY].newValue);
    });
  }

  if (api?.runtime?.onMessage) {
    api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type === 'JUST_X_PING') {
        sendResponse({ ok: true, filteredAds: filteredAdCount });
        return false;
      }
      if (message?.type === 'JUST_X_GET_STATS') {
        sendResponse({ filteredAds: filteredAdCount });
        return false;
      }
      return false;
    });
  }

  startObserver();
})();
