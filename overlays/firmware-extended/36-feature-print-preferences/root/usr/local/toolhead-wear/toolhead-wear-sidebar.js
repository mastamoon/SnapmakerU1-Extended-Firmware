(() => {
  if (window.__thwUiLoaded) return;
  window.__thwUiLoaded = true;

  const LINK_ID = 'thw-sb-link';
  const CARD_ID = 'thw-dash-card';
  const STYLE_ID = 'thw-dash-style';
  const SETTINGS_ITEM_ID = 'thw-settings-item';
  const NAV_SETTINGS_ITEM_ID = 'thw-nav-settings-item';
  const SETTINGS_DROP_ID = 'thw-settings-drop';
  const POS_KEY = 'thw_dash_pos_v2';
  const LEGACY_POS_KEY = 'thw_dash_pos_v1';
  const NAV_POS_KEY = 'thw_nav_pos_v1';
  const PREFS_KEY = 'thw_ui_prefs_v1';

  const NAMES = ['extruder', 'extruder1', 'extruder2', 'extruder3'];
  const RANKS = ['Lowest', 'Low', 'Moderate', 'Highest'];
  const KNOWN_WIDGETS = [
    'STATUS', 'TOOLHEAD', 'EXTRUDER', 'MACROS',
    'TEMPERATURES', 'WEBCAM', 'CONSOLE', 'MISCELLANEOUS', 'MACHINE'
  ];
  const KNOWN_NAV_ITEMS = [
    'DASHBOARD', 'WEBCAM', 'CONSOLE', 'HEIGHTMAP',
    'G-CODE FILES', 'G-CODE VIEWER', 'HISTORY', 'TIMELAPSE', 'MACHINE'
  ];
  const ICON_PATH =
    'M12,3C10.73,3 9.6,3.8 9.18,5H3V7H4.95L2,14C1.53,16 3,17 5.5,17C8,17 9.56,16 9,14L6.05,7H9.17C9.5,7.85 10.15,8.5 11,8.83V19H2V21H22V19H13V8.82C13.85,8.5 14.5,7.85 14.82,7H17.95L15,14C14.53,16 16,17 18.5,17C21,17 22.56,16 22,14L19.05,7H21V5H14.83C14.4,3.8 13.27,3 12,3M12,5A1,1 0 0,1 13,6A1,1 0 0,1 12,7A1,1 0 0,1 11,6A1,1 0 0,1 12,5M5.5,10.25L7,14H4L5.5,10.25M18.5,10.25L20,14H17L18.5,10.25Z';
  const CHK_ON_PATH =
    'M19,3H5C3.89,3 3,3.89 3,5V19A2,2 0 0,0 5,21H19A2,2 0 0,0 21,19V5C21,3.89 20.1,3 19,3M10,17L5,12L6.41,10.59L10,14.17L17.59,6.58L19,8L10,17Z';
  const CHK_OFF_PATH =
    'M19,3H5C3.89,3 3,3.89 3,5V19A2,2 0 0,0 5,21H19A2,2 0 0,0 21,19V5C21,3.89 20.1,3 19,3M19,5V19H5V5H19Z';

  let rafPending = false;
  let isMutating = false;
  let isDraggingSetting = false;
  let isDraggingNavSetting = false;
  let isNativeSettingsDrag = false;
  let nativeDragSafetyTimer = null;
  let pendingSettingDrop = null;
  let pendingNavDrop = null;
  let inFlightPrefUpdates = 0;
  let lastCheckboxToggleTs = 0;
  let suppressNextCheckboxClick = false;
  let uiPrefs = loadUiPrefs();

  function loadUiPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        return { sidebar: Boolean(raw.sidebar), card: Boolean(raw.card) };
      }
    } catch (_e) {}
    return { sidebar: false, card: false };
  }

  function saveUiPrefs(prefs) {
    uiPrefs = { sidebar: Boolean(prefs.sidebar), card: Boolean(prefs.card) };
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(uiPrefs));
    } catch (_e) {}
  }

  let serviceDisabled = false;
  let bootRetries = 0;

  function removeInjectedUi() {
    [LINK_ID, CARD_ID, 'thw-settings-opt', 'thw-interface-row'].forEach(id => {
      const el = id && document.getElementById(id);
      if (el) el.remove();
    });
  }

  async function syncUiPrefsFromServer() {
    try {
      const res = await fetch('/toolhead-wear/api/ui', { cache: 'no-store' });
      if (!res.ok) {
        serviceDisabled = true;
        saveUiPrefs({ sidebar: false, card: false });
        removeInjectedUi();
        if ((res.status === 502 || res.status === 503) && bootRetries < 6) {
          bootRetries += 1;
          setTimeout(syncUiPrefsFromServer, 1500);
        }
        return;
      }
      const data = await res.json();
      const wasDisabled = serviceDisabled;
      serviceDisabled = false;
      bootRetries = 0;
      saveUiPrefs({ sidebar: data.sidebar !== false, card: data.card !== false });
      scheduleTick();
      if (wasDisabled || uiPrefs.card) {
        setTimeout(() => { if (isDashboardRoute() && uiPrefs.card) refreshCardData(); }, 150);
      }
    } catch (_e) {
      serviceDisabled = true;
      saveUiPrefs({ sidebar: false, card: false });
      removeInjectedUi();
    }
  }

  async function updateServerUiFlag(patch) {
    saveUiPrefs({ ...uiPrefs, ...patch });
    scheduleTick();
    inFlightPrefUpdates++;
    try {
      const res = await fetch('/toolhead-wear/api/sidebar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      });
      if (res.ok) {
        const data = await res.json();
        saveUiPrefs({ sidebar: Boolean(data.sidebar), card: Boolean(data.card) });
        scheduleTick();
      }
    } catch (_e) {
    } finally {
      inFlightPrefUpdates = Math.max(0, inFlightPrefUpdates - 1);
    }
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  const BREAKPOINTS = ['mobile', 'tablet', 'desktop', 'widescreen'];

  function defaultPosForBreakpoint(bp) {
    if (bp === 'mobile') return { col: 0, mode: 'after', target: 'Status' };
    return { col: 1, mode: 'top', target: '' };
  }

  function getLiveBreakpoint(colCount) {
    const w = window.innerWidth || document.documentElement.clientWidth || 1280;
    if (colCount >= 3 || w >= 1904) return 'widescreen';
    if (w < 600 || colCount === 1) return 'mobile';
    if (w < 960) return 'tablet';
    return 'desktop';
  }

  function getSettingsDialogBreakpoint(dialog) {
    if (!dialog) return getLiveBreakpoint();
    const activeTabs = Array.from(dialog.querySelectorAll('.v-tab--active, [aria-selected="true"]'));
    for (const tab of activeTabs) {
      const t = (tab.textContent || '').trim().toLowerCase();
      for (const bp of BREAKPOINTS) {
        if (t.includes(bp)) return bp;
      }
    }
    return getLiveBreakpoint();
  }

  function loadAllPosMap() {
    try {
      const raw = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
      if (raw && typeof raw === 'object' && !Number.isInteger(raw.col)) {
        return raw;
      }
    } catch (_e) {}
    const migrated = {};
    try {
      const legacy = JSON.parse(localStorage.getItem(LEGACY_POS_KEY) || 'null');
      if (legacy && typeof legacy === 'object' && Number.isInteger(legacy.col)) {
        for (const bp of BREAKPOINTS) {
          migrated[bp] = bp === 'mobile'
            ? { col: 0, mode: legacy.mode || 'after', target: legacy.target || 'Status' }
            : { ...legacy };
        }
      }
    } catch (_e) {}
    return migrated;
  }

  function getSavedPos(bp) {
    const key = bp || getLiveBreakpoint();
    const map = loadAllPosMap();
    const entry = map[key];
    if (entry && typeof entry === 'object' && Number.isInteger(entry.col)) {
      return entry;
    }
    return defaultPosForBreakpoint(key);
  }

  function savePos(pos, bp) {
    const key = bp || getLiveBreakpoint();
    const map = loadAllPosMap();
    map[key] = pos;
    try {
      localStorage.setItem(POS_KEY, JSON.stringify(map));
    } catch (_e) {}
  }

  function getSavedNavPos() {
    try {
      const raw = JSON.parse(localStorage.getItem(NAV_POS_KEY) || 'null');
      if (raw && typeof raw === 'object' && raw.mode) return raw;
    } catch (_e) {}
    return { mode: 'after', target: 'Machine' };
  }

  function saveNavPos(pos) {
    try {
      localStorage.setItem(NAV_POS_KEY, JSON.stringify(pos));
    } catch (_e) {}
  }

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = `
      #${CARD_ID} {
        margin-bottom: 16px;
        border-radius: 6px;
        overflow: hidden;
        border: 1px solid rgba(255,255,255,0.08);
        color: #e6edf3;
        font-family: inherit;
      }
      #${SETTINGS_DROP_ID} {
        height: 4px;
        border-radius: 999px;
        background: #3b82f6;
        box-shadow: 0 0 10px rgba(59,130,246,0.85);
        margin: 4px 12px;
        pointer-events: none;
      }
      #${CARD_ID} .thw-hdr {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 10px 14px;
        background: rgba(255,255,255,0.03);
        border-bottom: 1px solid rgba(255,255,255,0.08);
        user-select: none;
      }
      #${CARD_ID} .thw-title-group {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      #${CARD_ID} .thw-title {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        font-size: 0.95rem;
        font-weight: 600;
        color: inherit;
        text-decoration: none;
      }
      #${CARD_ID} .thw-title svg {
        width: 19px;
        height: 19px;
        fill: currentColor;
        opacity: 0.9;
      }
      #${CARD_ID} .thw-actions {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      #${CARD_ID} .thw-modes {
        display: inline-flex;
        border: 1px solid rgba(255,255,255,0.12);
        border-radius: 5px;
        overflow: hidden;
      }
      #${CARD_ID} .thw-modes button {
        background: transparent;
        border: 0;
        border-right: 1px solid rgba(255,255,255,0.1);
        color: rgba(255,255,255,0.65);
        font-size: 0.72rem;
        padding: 3px 8px;
        cursor: pointer;
        line-height: 1.3;
      }
      #${CARD_ID} .thw-modes button:last-child { border-right: 0; }
      #${CARD_ID} .thw-modes button.active {
        background: rgba(255,255,255,0.14);
        color: #fff;
        font-weight: 600;
      }
      #${CARD_ID} .thw-open {
        font-size: 0.74rem;
        color: #93c5fd;
        text-decoration: none;
        padding: 3px 8px;
        border-radius: 5px;
        border: 1px solid rgba(147,197,253,0.28);
        background: rgba(59,130,246,0.1);
      }
      #${CARD_ID} .thw-open:hover { background: rgba(59,130,246,0.2); }
      #${CARD_ID} .thw-body {
        padding: 12px 14px;
        display: flex;
        flex-direction: column;
        gap: 9px;
      }
      #${CARD_ID} .thw-pick {
        font-size: 0.8rem;
        padding: 7px 10px;
        border-radius: 6px;
        background: rgba(34,197,94,0.11);
        border: 1px solid rgba(34,197,94,0.3);
        color: #d1fae5;
      }
      #${CARD_ID} .thw-rows {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      #${CARD_ID} .thw-row {
        background: rgba(0,0,0,0.2);
        border: 1px solid rgba(255,255,255,0.06);
        border-radius: 6px;
        padding: 7px 10px;
      }
      #${CARD_ID} .thw-row-top {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        font-size: 0.82rem;
        margin-bottom: 5px;
      }
      #${CARD_ID} .thw-left {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
      }
      #${CARD_ID} .thw-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
      }
      #${CARD_ID} .thw-r0 { background: #22c55e; }
      #${CARD_ID} .thw-r1 { background: #eab308; }
      #${CARD_ID} .thw-r2 { background: #f97316; }
      #${CARD_ID} .thw-r3 { background: #ef4444; }
      #${CARD_ID} .thw-mat {
        color: rgba(255,255,255,0.58);
        font-size: 0.76rem;
      }
      #${CARD_ID} .thw-badge {
        font-size: 0.65rem;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.03em;
        padding: 1px 6px;
        border-radius: 999px;
      }
      #${CARD_ID} .thw-b0 { background: rgba(34,197,94,0.16); color: #4ade80; }
      #${CARD_ID} .thw-b1 { background: rgba(234,179,8,0.16); color: #facc15; }
      #${CARD_ID} .thw-b2 { background: rgba(249,115,22,0.16); color: #fb923c; }
      #${CARD_ID} .thw-b3 { background: rgba(239,68,68,0.16); color: #f87171; }
      #${CARD_ID} .thw-right {
        display: inline-flex;
        align-items: baseline;
        gap: 8px;
        font-size: 0.78rem;
        white-space: nowrap;
      }
      #${CARD_ID} .thw-meta { color: rgba(255,255,255,0.58); }
      #${CARD_ID} .thw-track {
        height: 5px;
        background: rgba(255,255,255,0.09);
        border-radius: 999px;
        overflow: hidden;
      }
      #${CARD_ID} .thw-fill {
        height: 100%;
        border-radius: 999px;
        transition: width 0.25s ease;
      }
      #${SETTINGS_ITEM_ID},
      #${SETTINGS_ITEM_ID} *,
      #${NAV_SETTINGS_ITEM_ID},
      #${NAV_SETTINGS_ITEM_ID} * {
        pointer-events: auto !important;
      }
      #${SETTINGS_ITEM_ID},
      #${NAV_SETTINGS_ITEM_ID} {
        cursor: default;
        user-select: none;
        width: 100%;
      }
      #${SETTINGS_ITEM_ID} .thw-grip-hit,
      #${SETTINGS_ITEM_ID} .thw-grip-hit *,
      #${NAV_SETTINGS_ITEM_ID} .thw-grip-hit,
      #${NAV_SETTINGS_ITEM_ID} .thw-grip-hit * {
        cursor: move !important;
      }
      #${SETTINGS_ITEM_ID} .thw-chk-hit,
      #${SETTINGS_ITEM_ID} .thw-chk-hit *,
      #${NAV_SETTINGS_ITEM_ID} .thw-chk-hit,
      #${NAV_SETTINGS_ITEM_ID} .thw-chk-hit * {
        cursor: pointer !important;
      }
    `;
    document.head.appendChild(st);
  }

  function getCommonAncestor(a, b) {
    if (!a || !b) return (a && a.parentElement) || null;
    const seen = new Set();
    let cur = a.parentElement;
    while (cur) {
      seen.add(cur);
      cur = cur.parentElement;
    }
    cur = b.parentElement;
    while (cur) {
      if (seen.has(cur)) return cur;
      cur = cur.parentElement;
    }
    return a.parentElement;
  }

  function directChildOf(container, el) {
    let cur = el;
    while (cur && cur.parentElement && cur.parentElement !== container) {
      cur = cur.parentElement;
    }
    return cur && cur.parentElement === container ? cur : null;
  }

  function injectSidebarLink() {
    let item = document.getElementById(LINK_ID);
    if (!uiPrefs.sidebar) {
      if (item) item.remove();
      return;
    }

    let links = Array.from(document.querySelectorAll('.v-navigation-drawer a.v-list-item')).filter(
      a => a.id !== LINK_ID
    );
    if (!links.length) {
      links = Array.from(document.querySelectorAll('.v-navigation-drawer a')).filter(
        a => a.id !== LINK_ID
      );
    }
    if (!links.length) return;

    const container =
      links.length >= 2
        ? getCommonAncestor(links[0], links[links.length - 1])
        : links[0].parentElement;
    if (!container) return;

    const entries = links
      .map(a => ({ a, node: directChildOf(container, a), text: a.textContent.trim().toUpperCase() }))
      .filter(e => e.node);
    if (!entries.length) return;

    if (!item) {
      const anchor =
        (entries.find(e => e.text.includes('MACHINE')) || entries[entries.length - 1]).a;
      item = anchor.cloneNode(true);
      item.id = LINK_ID;
      item.setAttribute('href', '/toolhead-wear/');
      item.classList.remove('v-list-item--active', 'primary--text');

      const title = item.querySelector('.v-list-item__title');
      if (title) title.textContent = 'Toolhead Usage';
      else item.textContent = 'Toolhead Usage';

      const svg = item.querySelector('svg');
      if (svg) {
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.innerHTML = `<path d="${ICON_PATH}"></path>`;
      }
    }

    const navPos = getSavedNavPos();
    const targetUpper = (navPos.target || '').toUpperCase();
    const findMatch = () =>
      targetUpper ? entries.find(e => e.text.includes(targetUpper)) : null;

    let refNode = null;
    if (navPos.mode === 'top') {
      refNode = entries[0].node;
    } else if (navPos.mode === 'before') {
      const m = findMatch();
      refNode = m ? m.node : null;
    } else if (navPos.mode === 'after') {
      const m = findMatch();
      if (m) {
        let nxt = m.node.nextElementSibling;
        while (nxt && nxt.id === LINK_ID) nxt = nxt.nextElementSibling;
        refNode = nxt;
      }
    }

    if (item.parentElement === container && item.nextElementSibling === refNode) return;
    if (refNode && refNode.parentElement === container) container.insertBefore(item, refNode);
    else container.appendChild(item);
  }

  function isDashboardRoute() {
    const p = window.location.pathname || '/';
    if (p !== '/' && p !== '/index.html') return false;
    const h = window.location.hash || '';
    return !h || h === '#' || h === '#/' || h.startsWith('#/?');
  }

  const STATUS_TITLES = ['STATUS', 'STANDBY', 'PRINTING', 'PAUSED', 'COMPLETE', 'CANCELLED', 'ERROR', 'BUSY'];

  function matchesTargetTitle(cardTitle, target) {
    if (!cardTitle || !target) return false;
    const c = cardTitle.trim().toUpperCase();
    const t = target.trim().toUpperCase();
    if (c === t) return true;
    if (t === 'STATUS' && STATUS_TITLES.some(st => c === st || c.startsWith(st + ' '))) {
      return true;
    }
    return false;
  }

  function findCardGridCol(card, main) {
    let cur = card.parentElement;
    while (cur && cur !== main) {
      const cls = cur.className && typeof cur.className === 'string' ? cur.className : '';
      const tokens = cls.trim().split(/\s+/);
      const isCol = tokens.some(t => t === 'col' || t.startsWith('col-'));
      const isRow = tokens.includes('row');
      if (isCol && !isRow) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return card.parentElement;
  }

  function getDashboardColumns() {
    const main = document.querySelector('.v-main');
    if (!main) return [];
    const cards = Array.from(main.querySelectorAll('.v-card')).filter(
      c =>
        c.id !== CARD_ID &&
        !c.closest('.v-dialog') &&
        !c.parentElement.closest('.v-card') &&
        c.getClientRects().length > 0
    );
    if (!cards.length) return [];

    const byCol = new Map();
    for (const c of cards) {
      const col = findCardGridCol(c, main);
      if (!col) continue;
      if (!byCol.has(col)) byCol.set(col, []);
      byCol.get(col).push(c);
    }

    const allCols = Array.from(byCol.keys());
    const leafCols = allCols.filter(col => !allCols.some(other => other !== col && col.contains(other)));

    return leafCols.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      if (Math.abs(ra.left - rb.left) > 20) return ra.left - rb.left;
      return ra.top - rb.top;
    });
  }

  function getCardTitle(cardEl) {
    if (!cardEl) return '';
    const hdr = cardEl.querySelector('.v-toolbar__title, .v-card__title, .card-title, header');
    const nl = String.fromCharCode(10);
    const txt = (hdr ? hdr.textContent : cardEl.textContent || '').trim().split(nl)[0].trim();
    return txt.slice(0, 48);
  }

  function getColumnNativeCardEntries(col) {
    const cards = Array.from(col.querySelectorAll('.v-card')).filter(
      c => c.id !== CARD_ID && !c.parentElement.closest('.v-card') && c.getClientRects().length > 0
    );
    const entries = [];
    for (const card of cards) {
      let anchor = card;
      while (anchor && anchor.parentElement && anchor.parentElement !== col) {
        anchor = anchor.parentElement;
      }
      if (anchor && anchor.parentElement === col) {
        entries.push({ card, anchor, title: getCardTitle(card) });
      }
    }
    return entries;
  }

  function getColumnNativeCards(col) {
    return getColumnNativeCardEntries(col).map(e => e.card);
  }

  function removeElById(id) {
    const el = document.getElementById(id);
    if (el) el.remove();
  }

  function ensureLineEl(id) {
    let line = document.getElementById(id);
    if (!line) {
      line = document.createElement('div');
      line.id = id;
    }
    return line;
  }

  function placeCardInColumns(cols) {
    const card = document.getElementById(CARD_ID);
    if (!card || !cols.length) return;

    const bp = getLiveBreakpoint(cols.length);
    const pos = getSavedPos(bp);
    const colIdx = Math.max(0, Math.min(Number(pos.col) || 0, cols.length - 1));
    const col = cols[colIdx];
    const entries = getColumnNativeCardEntries(col);

    let refEl = null;
    if (pos.mode === 'top') {
      const matched = cols.length === 1 && pos.target
        ? entries.find(e => matchesTargetTitle(e.title, pos.target))
        : null;
      refEl = matched ? matched.anchor : (entries[0] ? entries[0].anchor : null);
    } else if (pos.mode === 'before' && pos.target) {
      const match = entries.find(e => matchesTargetTitle(e.title, pos.target));
      refEl = match ? match.anchor : null;
    } else if (pos.mode === 'after' && pos.target) {
      const match = entries.find(e => matchesTargetTitle(e.title, pos.target));
      if (match) {
        let nxt = match.anchor.nextElementSibling;
        while (nxt && nxt.id === CARD_ID) nxt = nxt.nextElementSibling;
        refEl = nxt;
      }
    }

    if (card.parentElement === col && card.nextElementSibling === refEl) return;
    if (refEl) col.insertBefore(card, refEl);
    else col.appendChild(card);
  }

  async function setMode(mode) {
    try {
      await fetch('/toolhead-wear/api/mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode })
      });
      await refreshCardData();
    } catch (_e) {}
  }

  async function refreshCardData() {
    const card = document.getElementById(CARD_ID);
    if (!card || !isDashboardRoute() || !uiPrefs.card) return;

    try {
      const [stRes, klRes] = await Promise.all([
        fetch('/toolhead-wear/api/status').then(r => r.json()),
        fetch('/printer/objects/query?print_task_config').then(r => r.json()).catch(() => ({}))
      ]);

      const tools = stRes.tools || {};
      const mode = stRes.score_mode || 'filament';
      card.querySelectorAll('.thw-modes button').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.mode === mode);
      });

      const ptc = ((klRes.result || {}).status || {}).print_task_config || {};
      const ftypes = ptc.filament_type || [];
      const fexist = ptc.filament_exist || [];

      const items = NAMES.map((n, i) => {
        const d = tools[n] || {};
        const mat = fexist[i] ? (ftypes[i] || 'Loaded') : 'Empty';
        return { i, d, mat, score: Number(d.score || 0) };
      });

      const totMm = items.reduce((s, it) => s + Number(it.d.filament_mm || 0), 0);
      const totSwaps = items.reduce((s, it) => s + Number(it.d.switch_count || 0), 0);
      items.forEach(it => {
        const fPct = totMm > 0 ? (Number(it.d.filament_mm || 0) / totMm) * 100 : 0;
        const sPct = totSwaps > 0 ? (Number(it.d.switch_count || 0) / totSwaps) * 100 : 0;
        it.sharePct = mode === "filament" ? fPct : mode === "swaps" ? sPct : (0.5 * fPct + 0.5 * sPct);
      });

      const conn = items.filter(it => it.d.connected !== false);
      const ranked = [...(conn.length ? conn : items)].sort((a, b) => a.sharePct - b.sharePct || a.i - b.i);
      const rankOf = {};
      ranked.forEach((it, r) => { rankOf[it.i] = r; });
      items.forEach(it => { if (rankOf[it.i] === undefined) rankOf[it.i] = 3; });
      const maxSharePct = ranked.reduce((mx, it) => Math.max(mx, it.sharePct), 0);

      const pick = ranked[0];
      const pickEl = card.querySelector('.thw-pick');
      if (pick && pickEl) {
        const mStr = (Number(pick.d.filament_mm || 0) / 1000).toFixed(2);
        const gStr = Number(pick.d.filament_g || 0).toFixed(2);
        const swStr = Number(pick.d.switch_count || 0);
        const pMeta = mode === "filament" ? `${mStr} m · ${gStr} g` : mode === "swaps" ? `${swStr} swaps` : `${mStr} m · ${gStr} g · ${swStr} swaps`;
        const totStr = mode === "filament" ? `${(totMm / 1000).toFixed(2)} m` : mode === "swaps" ? `${totSwaps} swaps` : `${(totMm / 1000).toFixed(2)} m · ${totSwaps} swaps`;
        pickEl.innerHTML = `💡 Best Pick: <strong>T${pick.i} (${esc(pick.mat)})</strong> — ${pick.sharePct.toFixed(1)}% (${pMeta}) · Total: ${totStr}`;
      }

      const rowsEl = card.querySelector('.thw-rows');
      if (rowsEl) {
        rowsEl.innerHTML = items.map(it => {
          const r = rankOf[it.i];
          const barPct = Math.max(0, Math.min(100, Number(it.sharePct.toFixed(1))));
          const mStr = (Number(it.d.filament_mm || 0) / 1000).toFixed(2);
          const gStr = Number(it.d.filament_g || 0).toFixed(2);
          const swStr = Number(it.d.switch_count || 0);
          const rMeta = mode === "filament" ? `${mStr} m · ${gStr} g` : mode === "swaps" ? `${swStr} swaps` : `${mStr} m · ${gStr} g · ${swStr} swaps`;
          return `
            <div class="thw-row">
              <div class="thw-row-top">
                <span class="thw-left">
                  <span class="thw-dot thw-r${r}"></span>
                  <strong>T${it.i}</strong>
                  <span class="thw-mat">${esc(it.mat)}</span>
                  <span class="thw-badge thw-b${r}">${it.d.connected === false ? 'Unplugged' : RANKS[r]}</span>
                </span>
                <span class="thw-right">
                  <span class="thw-meta">${rMeta}</span>
                  <strong>${it.sharePct.toFixed(1)}%</strong>
                </span>
              </div>
              <div class="thw-track" style="position:relative"><span style="position:absolute;left:25%;top:0;bottom:0;width:1.5px;background:rgba(255,255,255,.35);z-index:2;pointer-events:none" title="25% even split"></span><div class="thw-fill thw-r${r}" style="width:${barPct}%"></div></div>
            </div>`;
        }).join('');
      }
    } catch (_e) {}
  }

  function injectDashboardCard() {
    const existing = document.getElementById(CARD_ID);
    if (!isDashboardRoute() || !uiPrefs.card) {
      if (existing) existing.remove();
      return;
    }

    const cols = getDashboardColumns();
    if (!cols.length) return;

    if (existing && document.body.contains(existing)) {
      placeCardInColumns(cols);
      return;
    }

    injectStyles();
    const sampleCard = cols[0].querySelector('.v-card');
    const bg = sampleCard ? getComputedStyle(sampleCard).backgroundColor : '#1e1e20';

    const card = document.createElement('div');
    card.id = CARD_ID;
    card.className = 'v-card v-sheet theme--dark';
    if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
      card.style.backgroundColor = bg;
    }

    card.innerHTML = `
      <div class="thw-hdr">
        <div class="thw-title-group">
          <a class="thw-title" href="/toolhead-wear/">
            <svg viewBox="0 0 24 24"><path d="${ICON_PATH}"></path></svg>
            <span>Toolhead Usage Monitor</span>
          </a>
        </div>
        <div class="thw-actions">
          <div class="thw-modes" role="group" aria-label="Usage Score Mode">
            <button type="button" data-mode="filament">Filament</button>
            <button type="button" data-mode="swaps">Swaps</button>
            <button type="button" data-mode="hybrid">Hybrid</button>
          </div>
          <a class="thw-open" href="/toolhead-wear/">Full View ↗</a>
        </div>
      </div>
      <div class="thw-body">
        <div class="thw-pick">💡 Loading toolhead usage...</div>
        <div class="thw-rows"></div>
      </div>
    `;

    card.querySelectorAll('.thw-modes button').forEach(btn => {
      btn.addEventListener('click', () => setMode(btn.dataset.mode));
    });

    cols[0].appendChild(card);
    placeCardInColumns(cols);
    refreshCardData();
  }

  function countWidgetMatches(el) {
    const txt = (el.textContent || '').toUpperCase();
    let n = 0;
    for (const w of KNOWN_WIDGETS) {
      if (txt.includes(w)) n++;
    }
    return n;
  }

  function countNavMatches(el) {
    const txt = (el.textContent || '').toUpperCase();
    let n = 0;
    for (const w of KNOWN_NAV_ITEMS) {
      if (txt.includes(w)) n++;
    }
    return n;
  }

  function findDashboardWidgetLists(dialog) {
    const lists = Array.from(dialog.querySelectorAll('.v-list')).filter(el => {
      if (el.getClientRects().length === 0) return false;
      const upper = (el.textContent || '').toUpperCase();
      if (upper.includes('GENERAL') || upper.includes('HEIGHTMAP') || upper.includes('NAVIGATION')) {
        return false;
      }
      return KNOWN_WIDGETS.some(w => upper.includes(w));
    });
    return lists.filter(el => !lists.some(other => other !== el && el.contains(other)));
  }

  function findNavigationSettingsLists(dialog) {
    const rowCandidates = Array.from(dialog.querySelectorAll('.row.my-2.mx-0')).filter(el => {
      if (el.getClientRects().length === 0) return false;
      if (el.id === NAV_SETTINGS_ITEM_ID || el.closest('#' + NAV_SETTINGS_ITEM_ID)) return false;
      return countNavMatches(el) === 1;
    });
    const byParent = new Map();
    for (const r of rowCandidates) {
      const parent = r.parentElement;
      if (!parent) continue;
      if (!byParent.has(parent)) byParent.set(parent, []);
      byParent.get(parent).push(r);
    }
    return Array.from(byParent.entries())
      .filter(([_parent, rows]) => rows.length >= 3)
      .map(([parent]) => parent);
  }

  function getNativeListItems(listEl) {
    return Array.from(listEl.querySelectorAll('.v-list-item')).filter(
      el =>
        el.id !== SETTINGS_ITEM_ID &&
        el.id !== NAV_SETTINGS_ITEM_ID &&
        !el.closest('#' + SETTINGS_ITEM_ID) &&
        !el.closest('#' + NAV_SETTINGS_ITEM_ID) &&
        countWidgetMatches(el) === 1
    );
  }

  function getNativeNavItems(listEl) {
    return Array.from(listEl.children).filter(
      el =>
        el.id !== SETTINGS_ITEM_ID &&
        el.id !== NAV_SETTINGS_ITEM_ID &&
        el.classList &&
        el.classList.contains('row') &&
        countNavMatches(el) === 1
    );
  }

  function findColumnListContainer(listEl) {
    const items = getNativeListItems(listEl);
    if (items.length > 0 && items[0].parentElement) {
      return items[0].parentElement;
    }
    return listEl;
  }

  function getSettingsRowLabel(rowEl) {
    if (!rowEl) return '';
    const leafTexts = Array.from(rowEl.querySelectorAll('span, div, label'))
      .map(el => (el.children.length === 0 ? el.textContent.trim() : ''))
      .filter(Boolean);
    return (leafTexts[0] || rowEl.textContent || '').trim().split('\n')[0].trim();
  }

  function syncClonedCheckboxVisual(item, checked) {
    if (!item) return;
    const svgs = item.querySelectorAll('svg');
    const chkSvg = svgs[svgs.length - 1];
    if (!chkSvg) return;
    const path = chkSvg.querySelector('path');
    if (path) {
      const targetD = checked ? CHK_ON_PATH : CHK_OFF_PATH;
      if (path.getAttribute('d') !== targetD) path.setAttribute('d', targetD);
    }
    const iconWrap = chkSvg.closest('.v-icon') || chkSvg.parentElement;
    if (iconWrap) {
      iconWrap.classList.toggle('primary--text', Boolean(checked));
      iconWrap.style.color = checked ? '#2196f3' : '';
    }
  }

  function getEventCoords(e) {
    if (typeof e.clientX === 'number' && typeof e.clientY === 'number') {
      return { x: e.clientX, y: e.clientY };
    }
    const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
    if (t) return { x: t.clientX, y: t.clientY };
    return null;
  }

  function findVisibleSettingsRowHit(e) {
    const coords = getEventCoords(e);
    if (!coords) return null;

    const candidates = Array.from(
      document.querySelectorAll('#' + SETTINGS_ITEM_ID + ', #' + NAV_SETTINGS_ITEM_ID)
    );
    for (const item of candidates) {
      const rect = item.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (
        coords.x < rect.left ||
        coords.x > rect.right ||
        coords.y < rect.top ||
        coords.y > rect.bottom
      ) {
        continue;
      }

      const isNav = item.id === NAV_SETTINGS_ITEM_ID;
      const chkHit = item.querySelector('.thw-chk-hit');
      let inCheckboxZone = coords.x >= rect.right - 64;
      if (!inCheckboxZone && chkHit) {
        const cRect = chkHit.getBoundingClientRect();
        if (
          cRect.width > 0 &&
          coords.x >= cRect.left - 8 &&
          coords.x <= cRect.right + 8 &&
          coords.y >= cRect.top - 8 &&
          coords.y <= cRect.bottom + 8
        ) {
          inCheckboxZone = true;
        }
      }

      const gripHit = item.querySelector('.thw-grip-hit');
      let inGripZone = !inCheckboxZone && coords.x <= rect.left + 52;
      if (!inCheckboxZone && !inGripZone && gripHit) {
        const gRect = gripHit.getBoundingClientRect();
        if (
          gRect.width > 0 &&
          coords.x >= gRect.left - 6 &&
          coords.x <= gRect.right + 6 &&
          coords.y >= gRect.top - 6 &&
          coords.y <= gRect.bottom + 6
        ) {
          inGripZone = true;
        }
      }

      return { item, isNav, inCheckboxZone, inGripZone };
    }
    return null;
  }

  function beginNativeSettingsDrag() {
    if (isNativeSettingsDrag) return;
    isNativeSettingsDrag = true;
    isMutating = true;
    try {
      document.querySelectorAll('#' + SETTINGS_ITEM_ID + ', #' + NAV_SETTINGS_ITEM_ID).forEach(el => el.remove());
    } finally {
      isMutating = false;
    }
    clearTimeout(nativeDragSafetyTimer);
    nativeDragSafetyTimer = setTimeout(endNativeSettingsDrag, 8000);
  }

  function endNativeSettingsDrag() {
    if (!isNativeSettingsDrag) return;
    clearTimeout(nativeDragSafetyTimer);
    nativeDragSafetyTimer = null;
    setTimeout(() => {
      isNativeSettingsDrag = false;
      scheduleTick();
    }, 60);
  }

  function isPressOnNativeSettingsGrip(e) {
    const dialog = document.querySelector('.v-dialog--active');
    if (!dialog) return false;
    const target = e.target && e.target.nodeType === 1 ? e.target : (e.target && e.target.parentElement);
    if (!target || !dialog.contains(target)) return false;
    if (target.closest('#' + SETTINGS_ITEM_ID + ', #' + NAV_SETTINGS_ITEM_ID)) return false;

    const nativeRow = target.closest('.v-list-item, .row.my-2.mx-0');
    if (!nativeRow || (countWidgetMatches(nativeRow) !== 1 && countNavMatches(nativeRow) !== 1)) return false;

    const coords = getEventCoords(e);
    const rect = nativeRow.getBoundingClientRect();
    if (!coords || rect.width <= 0) return false;

    if (target.closest('.handle') || coords.x <= rect.left + 52) {
      return true;
    }
    return false;
  }

  function bindGlobalSettingsInterceptors() {
    const onPressCapture = e => {
      if (e.type === 'mousedown' && typeof e.button === 'number' && e.button !== 0) return;
      if (e.type === 'pointerdown' && typeof e.button === 'number' && e.button !== 0) return;

      const hit = findVisibleSettingsRowHit(e);
      if (hit) {
        if (hit.inCheckboxZone) {
          hit.item.draggable = false;
          e.stopImmediatePropagation();
          e.stopPropagation();
          e.preventDefault();

          const now = Date.now();
          if (now - lastCheckboxToggleTs < 250) return;
          lastCheckboxToggleTs = now;
          suppressNextCheckboxClick = true;

          if (hit.isNav) {
            const next = !uiPrefs.sidebar;
            document.querySelectorAll('#' + NAV_SETTINGS_ITEM_ID).forEach(el => {
              syncClonedCheckboxVisual(el, next);
            });
            updateServerUiFlag({ sidebar: next });
          } else {
            const next = !uiPrefs.card;
            document.querySelectorAll('#' + SETTINGS_ITEM_ID).forEach(el => {
              syncClonedCheckboxVisual(el, next);
            });
            updateServerUiFlag({ card: next });
          }
        } else {
          hit.item.draggable = Boolean(hit.inGripZone);
        }
        return;
      }

      if (isPressOnNativeSettingsGrip(e)) {
        beginNativeSettingsDrag();
      }
    };

    document.addEventListener('pointerdown', onPressCapture, true);
    document.addEventListener('mousedown', onPressCapture, true);
    document.addEventListener('touchstart', onPressCapture, { capture: true, passive: false });

    const onReleaseOrClickCapture = e => {
      const hit = findVisibleSettingsRowHit(e);
      if (suppressNextCheckboxClick || (hit && hit.inCheckboxZone)) {
        if (e.type === 'click') suppressNextCheckboxClick = false;
        e.stopImmediatePropagation();
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      if (hit && !isDraggingSetting && !isDraggingNavSetting) {
        hit.item.draggable = false;
      }
      if (isNativeSettingsDrag && (e.type === 'pointerup' || e.type === 'mouseup' || e.type === 'touchend')) {
        setTimeout(() => {
          if (isNativeSettingsDrag && !document.querySelector('.sortable-chosen, .sortable-ghost, .sortable-drag')) {
            endNativeSettingsDrag();
          }
        }, 80);
      }
    };

    document.addEventListener('pointerup', onReleaseOrClickCapture, true);
    document.addEventListener('mouseup', onReleaseOrClickCapture, true);
    document.addEventListener('touchend', onReleaseOrClickCapture, true);
    document.addEventListener('click', onReleaseOrClickCapture, true);

    document.addEventListener('dragend', () => {
      if (isNativeSettingsDrag) endNativeSettingsDrag();
    }, true);
    document.addEventListener('drop', () => {
      if (isNativeSettingsDrag) endNativeSettingsDrag();
    }, true);
  }

  function buildClonedSettingsItem(templateRow) {
    const item = templateRow.cloneNode(true);
    item.id = SETTINGS_ITEM_ID;
    item.draggable = false;

    item.classList.remove('sortable-chosen', 'sortable-ghost', 'sortable-drag');
    item.querySelectorAll('.handle').forEach(h => h.classList.remove('handle'));
    item.querySelectorAll('input').forEach(inp => inp.remove());

    const svgs = item.querySelectorAll('svg');
    if (svgs.length >= 2) {
      svgs[1].setAttribute('viewBox', '0 0 24 24');
      svgs[1].innerHTML = `<path d="${ICON_PATH}"></path>`;
    }

    const leaves = Array.from(item.querySelectorAll('span, div, label')).filter(
      el => el.children.length === 0 && el.textContent.trim().length > 0
    );
    if (leaves.length > 0) {
      leaves[0].textContent = 'Toolhead Usage';
      leaves[0].style.whiteSpace = 'nowrap';
      leaves[0].style.overflow = 'hidden';
      leaves[0].style.textOverflow = 'ellipsis';
      if (leaves[0].parentElement) {
        leaves[0].parentElement.style.minWidth = '0';
        leaves[0].parentElement.style.overflow = 'hidden';
      }
    }

    const chkSvg = svgs[svgs.length - 1];
    let actionWrap =
      chkSvg && (chkSvg.closest('.v-list-item__action, .v-simple-checkbox, .v-input, button') || chkSvg.parentElement);
    if (actionWrap === item) actionWrap = chkSvg ? chkSvg.parentElement : null;

    if (actionWrap) {
      actionWrap.classList.add('thw-chk-hit');
      actionWrap.style.pointerEvents = 'auto';
      actionWrap.style.cursor = 'pointer';
    }

    const gripSvg = svgs[0];
    let gripWrap = gripSvg && (gripSvg.closest('.v-list-item__icon, button, span, div') || gripSvg.parentElement);
    if (gripWrap === item) gripWrap = gripSvg ? gripSvg.parentElement : null;
    if (gripWrap) {
      gripWrap.classList.add('thw-grip-hit');
      gripWrap.style.cursor = 'move';
    }

    item.addEventListener('dragstart', e => {
      isDraggingSetting = true;
      e.stopPropagation();
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', SETTINGS_ITEM_ID);
      }
    });

    item.addEventListener('dragend', e => {
      e.stopPropagation();
      isDraggingSetting = false;
      item.draggable = false;
      removeElById(SETTINGS_DROP_ID);
      pendingSettingDrop = null;
    });

    syncClonedCheckboxVisual(item, uiPrefs.card);
    return item;
  }

  function buildClonedNavSettingsItem(templateRow) {
    const item = templateRow.cloneNode(true);
    item.id = NAV_SETTINGS_ITEM_ID;
    item.draggable = false;

    item.classList.remove('sortable-chosen', 'sortable-ghost', 'sortable-drag');
    item.querySelectorAll('.handle').forEach(h => h.classList.remove('handle'));
    item.querySelectorAll('input').forEach(inp => inp.remove());

    const svgs = item.querySelectorAll('svg');

    const leaves = Array.from(item.querySelectorAll('span, div, label')).filter(
      el => el.children.length === 0 && el.textContent.trim().length > 0
    );
    if (leaves.length > 0) {
      leaves[0].textContent = 'Toolhead Usage';
      leaves[0].style.whiteSpace = 'nowrap';
      leaves[0].style.overflow = 'hidden';
      leaves[0].style.textOverflow = 'ellipsis';
    }

    const chkSvg = svgs[svgs.length - 1];
    let actionWrap =
      chkSvg && (chkSvg.closest('.v-list-item__action, .v-simple-checkbox, .v-input, button') || chkSvg.parentElement);
    if (actionWrap === item) actionWrap = chkSvg ? chkSvg.parentElement : null;

    if (actionWrap) {
      actionWrap.classList.add('thw-chk-hit');
      actionWrap.style.pointerEvents = 'auto';
      actionWrap.style.cursor = 'pointer';
    }

    const gripSvg = svgs[0];
    let gripWrap = gripSvg && (gripSvg.closest('.v-icon, button, span, div') || gripSvg.parentElement);
    if (gripWrap === item) gripWrap = gripSvg ? gripSvg.parentElement : null;
    if (gripWrap) {
      gripWrap.classList.add('thw-grip-hit');
      gripWrap.style.cursor = 'move';
    }

    item.addEventListener('dragstart', e => {
      isDraggingNavSetting = true;
      e.stopPropagation();
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', NAV_SETTINGS_ITEM_ID);
      }
    });

    item.addEventListener('dragend', e => {
      e.stopPropagation();
      isDraggingNavSetting = false;
      item.draggable = false;
      removeElById(SETTINGS_DROP_ID);
      pendingNavDrop = null;
    });

    syncClonedCheckboxVisual(item, uiPrefs.sidebar);
    return item;
  }

  function placeNavItemInListBox(listBox, navItem, pos) {
    const nativeRows = getNativeNavItems(listBox);
    let refEl = null;
    if (pos.mode === 'top') {
      refEl = nativeRows[0] || null;
    } else if (pos.mode === 'before' && pos.target) {
      refEl = nativeRows.find(r => getSettingsRowLabel(r) === pos.target) || null;
    } else if (pos.mode === 'after' && pos.target) {
      const match = nativeRows.find(r => getSettingsRowLabel(r) === pos.target);
      if (match) {
        let nxt = match.nextElementSibling;
        while (nxt && (nxt.id === NAV_SETTINGS_ITEM_ID || nxt.id === SETTINGS_DROP_ID)) {
          nxt = nxt.nextElementSibling;
        }
        refEl = nxt;
      }
    }
    if (navItem.parentElement === listBox && navItem.nextElementSibling === refEl) return;
    if (refEl) listBox.insertBefore(navItem, refEl);
    else listBox.appendChild(navItem);
  }

  function injectNavigationSettingsOption(dialog) {
    const navLists = findNavigationSettingsLists(dialog);
    if (!navLists.length) return;

    Array.from(document.querySelectorAll('#' + NAV_SETTINGS_ITEM_ID)).forEach(oldEl => {
      const inActive = navLists.some(nl => nl.contains(oldEl));
      if (!inActive) oldEl.remove();
    });

    const listBox = navLists[0];
    const nativeRows = getNativeNavItems(listBox);
    const templateRow =
      nativeRows.find(r => r.querySelectorAll('svg').length >= 2) || nativeRows[0];
    if (!templateRow) return;

    let navItem = document.getElementById(NAV_SETTINGS_ITEM_ID);
    if (!navItem) {
      injectStyles();
      navItem = buildClonedNavSettingsItem(templateRow);
    } else {
      syncClonedCheckboxVisual(navItem, uiPrefs.sidebar);
    }

    if (listBox.dataset.thwNavDrop !== '1') {
      listBox.dataset.thwNavDrop = '1';

      listBox.addEventListener('dragover', e => {
        if (!isDraggingNavSetting) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';

        const rows = getNativeNavItems(listBox);
        const line = ensureLineEl(SETTINGS_DROP_ID);
        let beforeRow = null;
        let newPos = { mode: 'bottom', target: '' };

        for (let i = 0; i < rows.length; i++) {
          const rect = rows[i].getBoundingClientRect();
          if (e.clientY < rect.top + rect.height / 2) {
            beforeRow = rows[i];
            const label = getSettingsRowLabel(rows[i]);
            newPos = i === 0
              ? { mode: 'top', target: label }
              : { mode: 'before', target: label };
            break;
          }
        }
        if (!beforeRow && rows.length > 0) {
          newPos = { mode: 'after', target: getSettingsRowLabel(rows[rows.length - 1]) };
        }
        pendingNavDrop = { box: listBox, beforeRow, newPos };
        if (beforeRow) listBox.insertBefore(line, beforeRow);
        else listBox.appendChild(line);
      });

      listBox.addEventListener('drop', e => {
        if (!isDraggingNavSetting) return;
        e.preventDefault();
        e.stopPropagation();
        removeElById(SETTINGS_DROP_ID);
        const liveItem = document.getElementById(NAV_SETTINGS_ITEM_ID);
        if (pendingNavDrop && liveItem) {
          const { box, beforeRow, newPos } = pendingNavDrop;
          pendingNavDrop = null;
          if (beforeRow) box.insertBefore(liveItem, beforeRow);
          else box.appendChild(liveItem);
          saveNavPos(newPos);
          if (serviceDisabled) { removeInjectedUi(); return; }
        injectSidebarLink();
        }
      });
    }

    if (!isDraggingNavSetting) {
      placeNavItemInListBox(listBox, navItem, getSavedNavPos());
    }
  }

  function placeSettingItemInListBox(listBox, item, pos) {
    const nativeRows = Array.from(listBox.children).filter(
      el => el.id !== SETTINGS_ITEM_ID && el.id !== SETTINGS_DROP_ID && countWidgetMatches(el) >= 1
    );
    let refEl = null;
    if (pos.mode === 'top') {
      refEl = nativeRows[0] || null;
    } else if (pos.mode === 'before' && pos.target) {
      refEl = nativeRows.find(r => getSettingsRowLabel(r) === pos.target) || null;
    } else if (pos.mode === 'after' && pos.target) {
      const match = nativeRows.find(r => getSettingsRowLabel(r) === pos.target);
      if (match) {
        let nxt = match.nextElementSibling;
        while (nxt && (nxt.id === SETTINGS_ITEM_ID || nxt.id === SETTINGS_DROP_ID)) {
          nxt = nxt.nextElementSibling;
        }
        refEl = nxt;
      }
    }
    if (refEl && getSettingsRowLabel(refEl).toUpperCase().includes('STATUS')) {
      refEl = refEl.nextElementSibling;
    }
    if (item.parentElement === listBox && item.nextElementSibling === refEl) return;
    if (refEl) listBox.insertBefore(item, refEl);
    else listBox.appendChild(item);
  }

  function injectInterfaceSettingsOption() {
    if (isNativeSettingsDrag) return;

    const dialog = document.querySelector('.v-dialog--active');
    if (!dialog) return;

    injectNavigationSettingsOption(dialog);

    if (dialog.querySelector('.sortable-chosen, .sortable-ghost, .sortable-drag')) return;

    const resetBtn = Array.from(dialog.querySelectorAll('button')).find(
      b => b.textContent.trim().toUpperCase().includes('RESET LAYOUT')
    );
    if (!resetBtn) return;

    if (resetBtn.dataset.thwResetBound !== '1') {
      resetBtn.dataset.thwResetBound = '1';
      resetBtn.addEventListener('click', () => {
        const activeDialog = document.querySelector('.v-dialog--active');
        const bp = getSettingsDialogBreakpoint(activeDialog);
        const map = loadAllPosMap();
        delete map[bp];
        try {
          localStorage.setItem(POS_KEY, JSON.stringify(map));
        } catch (_e) {}
        updateServerUiFlag({ card: true });
        setTimeout(() => {
          syncClonedCheckboxVisual(document.getElementById(SETTINGS_ITEM_ID), true);
        }, 80);
      });
    }

    const widgetLists = findDashboardWidgetLists(dialog);
    if (!widgetLists.length) return;

    Array.from(document.querySelectorAll('#' + SETTINGS_ITEM_ID)).forEach(oldEl => {
      const inActiveLists = widgetLists.some(wl => wl.contains(oldEl));
      if (!inActiveLists) oldEl.remove();
    });

    const allRows = widgetLists.flatMap(l => getNativeListItems(l));
    const draggableTemplate =
      allRows.find(r => r.querySelectorAll('svg').length >= 3 && r.querySelector('.primary--text')) ||
      allRows.find(r => r.querySelectorAll('svg').length >= 3) ||
      allRows[0];
    if (!draggableTemplate) return;

    const activeBp = getSettingsDialogBreakpoint(dialog);
    const pos = getSavedPos(activeBp);
    const targetList = widgetLists[Math.max(0, Math.min(Number(pos.col) || 0, widgetLists.length - 1))];
    const listBox = findColumnListContainer(targetList);

    let item = document.getElementById(SETTINGS_ITEM_ID);
    if (!item) {
      injectStyles();
      item = buildClonedSettingsItem(draggableTemplate);
    } else {
      syncClonedCheckboxVisual(item, uiPrefs.card);
    }

    widgetLists.forEach((listEl, cIdx) => {
      if (listEl.dataset.thwSetDrop === '1') return;
      listEl.dataset.thwSetDrop = '1';

      listEl.addEventListener('dragover', e => {
        if (!isDraggingSetting) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        const box = findColumnListContainer(listEl);
        const rows = Array.from(box.children).filter(
          r => r.id !== SETTINGS_ITEM_ID && r.id !== SETTINGS_DROP_ID && countWidgetMatches(r) >= 1
        );
        const line = ensureLineEl(SETTINGS_DROP_ID);
        let beforeRow = null;
        const curBp = getSettingsDialogBreakpoint(dialog);
        const effectiveCol = cIdx;
        let newPos = { col: effectiveCol, mode: 'bottom', target: '' };

        for (let i = 0; i < rows.length; i++) {
          const rect = rows[i].getBoundingClientRect();
          if (e.clientY < rect.top + rect.height / 2) {
            beforeRow = rows[i];
            const label = getSettingsRowLabel(rows[i]);
            newPos = i === 0
              ? { col: effectiveCol, mode: 'top', target: label }
              : { col: effectiveCol, mode: 'before', target: label };
            break;
          }
        }
        if (beforeRow && getSettingsRowLabel(beforeRow).toUpperCase().includes('STATUS')) {
          beforeRow = beforeRow.nextElementSibling;
          newPos = { col: effectiveCol, mode: 'after', target: 'Status' };
        }
        if (!beforeRow && rows.length > 0) {
          newPos = { col: effectiveCol, mode: 'after', target: getSettingsRowLabel(rows[rows.length - 1]) };
        }
        pendingSettingDrop = { box, beforeRow, newPos };
        if (beforeRow) box.insertBefore(line, beforeRow);
        else box.appendChild(line);
      });

      listEl.addEventListener('drop', e => {
        if (!isDraggingSetting) return;
        e.preventDefault();
        e.stopPropagation();
        removeElById(SETTINGS_DROP_ID);
        const liveItem = document.getElementById(SETTINGS_ITEM_ID);
        if (pendingSettingDrop && liveItem) {
          const { box, beforeRow, newPos } = pendingSettingDrop;
          pendingSettingDrop = null;
          if (beforeRow) box.insertBefore(liveItem, beforeRow);
          else box.appendChild(liveItem);
          const dropBp = getSettingsDialogBreakpoint(dialog);
          savePos(newPos, dropBp);
          placeCardInColumns(getDashboardColumns());
        }
      });
    });

    if (!isDraggingSetting) {
      placeSettingItemInListBox(listBox, item, pos);
    }
  }

  function tick() {
    rafPending = false;
    if (isMutating) return;
    isMutating = true;
    try {
      injectSidebarLink();
      if (!isNativeSettingsDrag) {
        injectDashboardCard();
        injectInterfaceSettingsOption();
      }
    } finally {
      isMutating = false;
    }
  }

  function scheduleTick() {
    if (isMutating || rafPending || isNativeSettingsDrag) return;
    rafPending = true;
    requestAnimationFrame(tick);
  }

  bindGlobalSettingsInterceptors();
  window.addEventListener('resize', () => scheduleTick());

  const observer = new MutationObserver(() => {
    if (!isMutating && !isNativeSettingsDrag) scheduleTick();
  });
  observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
  window.addEventListener('DOMContentLoaded', scheduleTick);
  window.addEventListener('hashchange', scheduleTick);
  window.addEventListener('popstate', scheduleTick);

  syncUiPrefsFromServer();
  setInterval(() => {
    if (!document.hidden && !isNativeSettingsDrag) {
      syncUiPrefsFromServer();
      if (isDashboardRoute() && uiPrefs.card) refreshCardData();
    }
  }, 5000);

  scheduleTick();
})();
