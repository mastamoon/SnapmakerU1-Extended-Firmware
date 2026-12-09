(() => {
  if (window.__thwUiLoaded) return;
  window.__thwUiLoaded = true;

  const LINK_ID = 'thw-sb-link';
  const CARD_ID = 'thw-dash-card';
  const STYLE_ID = 'thw-dash-style';
  const DROP_LINE_ID = 'thw-drop-line';
  const SETTINGS_ITEM_ID = 'thw-settings-item';
  const SETTINGS_DROP_ID = 'thw-settings-drop';
  const POS_KEY = 'thw_dash_pos_v1';
  const PREFS_KEY = 'thw_ui_prefs_v1';

  const NAMES = ['extruder', 'extruder1', 'extruder2', 'extruder3'];
  const RANKS = ['Lowest', 'Low', 'Moderate', 'Highest'];
  const KNOWN_WIDGETS = [
    'STATUS', 'TOOLHEAD', 'EXTRUDER', 'MACROS',
    'TEMPERATURES', 'WEBCAM', 'CONSOLE', 'MISCELLANEOUS', 'MACHINE'
  ];
  const ICON_PATH =
    'M12,3C10.73,3 9.6,3.8 9.18,5H3V7H4.95L2,14C1.53,16 3,17 5.5,17C8,17 9.56,16 9,14L6.05,7H9.17C9.5,7.85 10.15,8.5 11,8.83V19H2V21H22V19H13V8.82C13.85,8.5 14.5,7.85 14.82,7H17.95L15,14C14.53,16 16,17 18.5,17C21,17 22.56,16 22,14L19.05,7H21V5H14.83C14.4,3.8 13.27,3 12,3M12,5A1,1 0 0,1 13,6A1,1 0 0,1 12,7A1,1 0 0,1 11,6A1,1 0 0,1 12,5M5.5,10.25L7,14H4L5.5,10.25M18.5,10.25L20,14H17L18.5,10.25Z';
  const DRAG_PATH =
    'M9,3H11V5H9V3M13,3H15V5H13V3M9,7H11V9H9V7M13,7H15V9H13V7M9,11H11V13H9V11M13,11H15V13H13V11M9,15H11V17H9V15M13,15H15V17H13V15M9,19H11V21H9V19M13,19H15V21H13V19Z';
  const CHK_ON_PATH =
    'M19,3H5C3.89,3 3,3.89 3,5V19A2,2 0 0,0 5,21H19A2,2 0 0,0 21,19V5C21,3.89 20.1,3 19,3M10,17L5,12L6.41,10.59L10,14.17L17.59,6.58L19,8L10,17Z';
  const CHK_OFF_PATH =
    'M19,3H5C3.89,3 3,3.89 3,5V19A2,2 0 0,0 5,21H19A2,2 0 0,0 21,19V5C21,3.89 20.1,3 19,3M19,5V19H5V5H19Z';

  let rafPending = false;
  let isMutating = false;
  let isDraggingCard = false;
  let isDraggingSetting = false;
  let pendingDrop = null;
  let pendingSettingDrop = null;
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

  async function syncUiPrefsFromServer() {
    try {
      const res = await fetch('/toolhead-wear/api/sidebar');
      if (!res.ok) return;
      const data = await res.json();
      const next = {
        sidebar: Boolean(data.sidebar),
        card: Boolean(data.card)
      };
      const changed = next.sidebar !== uiPrefs.sidebar || next.card !== uiPrefs.card;
      saveUiPrefs(next);
      if (changed) scheduleTick();
    } catch (_e) {}
  }

  async function updateServerUiFlag(patch) {
    saveUiPrefs({ ...uiPrefs, ...patch });
    scheduleTick();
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
    } catch (_e) {}
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function getSavedPos() {
    try {
      const raw = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
      if (raw && typeof raw === 'object' && Number.isInteger(raw.col)) return raw;
    } catch (_e) {}
    return { col: 1, mode: 'top', target: '' };
  }

  function savePos(pos) {
    try {
      localStorage.setItem(POS_KEY, JSON.stringify(pos));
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
        transition: opacity 0.15s ease, box-shadow 0.15s ease;
      }
      #${CARD_ID}.thw-dragging {
        opacity: 0.45;
        box-shadow: 0 0 0 2px #3b82f6;
      }
      #${DROP_LINE_ID}, #${SETTINGS_DROP_ID} {
        height: 4px;
        border-radius: 999px;
        background: #3b82f6;
        box-shadow: 0 0 10px rgba(59,130,246,0.85);
        margin: 4px 12px;
        pointer-events: none;
      }
      #${DROP_LINE_ID} { margin: 4px 0 12px; }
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
      #${CARD_ID} .thw-grip {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: grab;
        color: rgba(255,255,255,0.45);
        padding: 2px;
        border-radius: 4px;
      }
      #${CARD_ID} .thw-grip:hover {
        color: #fff;
        background: rgba(255,255,255,0.08);
      }
      #${CARD_ID} .thw-grip:active { cursor: grabbing; }
      #${CARD_ID} .thw-grip svg {
        width: 17px;
        height: 17px;
        fill: currentColor;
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
      #${SETTINGS_ITEM_ID} {
        cursor: grab;
        user-select: none;
        width: 100%;
      }
      #${SETTINGS_ITEM_ID}:active { cursor: grabbing; }
      #${SETTINGS_ITEM_ID} .thw-chk-hit {
        cursor: pointer;
      }
    `;
    document.head.appendChild(st);
  }

  function injectSidebarLink() {
    const existing = document.getElementById(LINK_ID);
    if (!uiPrefs.sidebar) {
      if (existing) existing.remove();
      return;
    }
    if (existing) return;

    const links = Array.from(document.querySelectorAll('.v-navigation-drawer a'));
    if (!links.length) return;

    const anchor =
      links.find(a => a.textContent.trim().toUpperCase().includes('MACHINE')) ||
      links[links.length - 1];
    if (!anchor || !anchor.parentElement) return;

    const item = anchor.cloneNode(true);
    item.id = LINK_ID;
    item.setAttribute('href', '/toolhead-wear/');
    item.classList.remove('v-list-item--active', 'primary--text');

    const title = item.querySelector('.v-list-item__title');
    if (title) title.textContent = 'Toolhead Wear';
    else item.textContent = 'Toolhead Wear';

    const svg = item.querySelector('svg');
    if (svg) {
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.innerHTML = `<path d="${ICON_PATH}"></path>`;
    }

    anchor.parentElement.appendChild(item);
  }

  function isDashboardRoute() {
    const p = window.location.pathname || '/';
    if (p !== '/' && p !== '/index.html') return false;
    const h = window.location.hash || '';
    return !h || h === '#' || h === '#/' || h.startsWith('#/?');
  }

  function getDashboardColumns() {
    const main = document.querySelector('.v-main');
    if (!main) return [];
    const rows = Array.from(main.querySelectorAll('.row'));
    for (const row of rows) {
      const cols = Array.from(row.children).filter(
        el => el.className && /\bcol-/.test(el.className) && el.querySelector('.v-card')
      );
      if (cols.length >= 2) return cols;
    }
    const singleCol = main.querySelector('.row > [class*="col-"]');
    return singleCol && singleCol.querySelector('.v-card') ? [singleCol] : [];
  }

  function getCardTitle(cardEl) {
    if (!cardEl) return '';
    const hdr = cardEl.querySelector('.v-toolbar__title, .v-card__title, .card-title, header');
    const txt = (hdr ? hdr.textContent : cardEl.textContent || '').trim().split('\n')[0].trim();
    return txt.slice(0, 48);
  }

  function getColumnNativeCards(col) {
    return Array.from(col.children).filter(
      el => el.id !== CARD_ID && el.id !== DROP_LINE_ID && el.classList && el.classList.contains('v-card')
    );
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

  function setupColumnDropZones(cols) {
    cols.forEach((col, colIdx) => {
      if (col.dataset.thwDropBound === '1') return;
      col.dataset.thwDropBound = '1';

      col.addEventListener('dragover', e => {
        if (!isDraggingCard) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';

        const cards = getColumnNativeCards(col);
        const line = ensureLineEl(DROP_LINE_ID);
        let insertBeforeEl = null;
        let pos = { col: colIdx, mode: 'bottom', target: '' };

        for (let i = 0; i < cards.length; i++) {
          const rect = cards[i].getBoundingClientRect();
          const midY = rect.top + rect.height / 2;
          if (e.clientY < midY) {
            insertBeforeEl = cards[i];
            const t = getCardTitle(cards[i]);
            pos = i === 0
              ? { col: colIdx, mode: 'top', target: t }
              : { col: colIdx, mode: 'before', target: t };
            break;
          }
        }

        if (!insertBeforeEl && cards.length > 0) {
          pos = { col: colIdx, mode: 'after', target: getCardTitle(cards[cards.length - 1]) };
        } else if (cards.length === 0) {
          pos = { col: colIdx, mode: 'top', target: '' };
        }

        pendingDrop = pos;
        if (insertBeforeEl) col.insertBefore(line, insertBeforeEl);
        else col.appendChild(line);
      });

      col.addEventListener('drop', e => {
        if (!isDraggingCard) return;
        e.preventDefault();
        removeElById(DROP_LINE_ID);
        if (pendingDrop) {
          savePos(pendingDrop);
          pendingDrop = null;
          placeCardInColumns(getDashboardColumns());
        }
      });
    });
  }

  function placeCardInColumns(cols) {
    const card = document.getElementById(CARD_ID);
    if (!card || !cols.length) return;

    const pos = getSavedPos();
    const colIdx = Math.max(0, Math.min(Number(pos.col) || 0, cols.length - 1));
    const col = cols[colIdx];
    const nativeCards = getColumnNativeCards(col);

    let refEl = null;
    if (pos.mode === 'top') {
      refEl = nativeCards[0] || null;
    } else if (pos.mode === 'before' && pos.target) {
      refEl = nativeCards.find(c => getCardTitle(c) === pos.target) || null;
    } else if (pos.mode === 'after' && pos.target) {
      const match = nativeCards.find(c => getCardTitle(c) === pos.target);
      if (match) {
        let nxt = match.nextElementSibling;
        while (nxt && (nxt.id === CARD_ID || nxt.id === DROP_LINE_ID)) nxt = nxt.nextElementSibling;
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

      const ranked = [...items].sort((a, b) => a.score - b.score || a.i - b.i);
      const rankOf = {};
      ranked.forEach((it, r) => { rankOf[it.i] = r; });
      const maxScore = ranked.reduce((mx, it) => Math.max(mx, it.score), 0);

      const pick = ranked[0];
      const pickEl = card.querySelector('.thw-pick');
      if (pick && pickEl) {
        const mStr = (Number(pick.d.filament_mm || 0) / 1000).toFixed(1);
        const swStr = Number(pick.d.switch_count || 0);
        pickEl.innerHTML = `💡 Best Pick: <strong>T${pick.i} (${esc(pick.mat)})</strong> — ${pick.score.toFixed(2)} pts (${mStr} m, ${swStr} swaps)`;
      }

      const rowsEl = card.querySelector('.thw-rows');
      if (rowsEl) {
        rowsEl.innerHTML = items.map(it => {
          const r = rankOf[it.i];
          const pct = maxScore > 0 ? Math.round((it.score / maxScore) * 100) : 0;
          const mStr = (Number(it.d.filament_mm || 0) / 1000).toFixed(1);
          const swStr = Number(it.d.switch_count || 0);
          return `
            <div class="thw-row">
              <div class="thw-row-top">
                <span class="thw-left">
                  <span class="thw-dot thw-r${r}"></span>
                  <strong>T${it.i}</strong>
                  <span class="thw-mat">${esc(it.mat)}</span>
                  <span class="thw-badge thw-b${r}">${RANKS[r]}</span>
                </span>
                <span class="thw-right">
                  <span class="thw-meta">${mStr} m · ${swStr} swaps</span>
                  <strong>${it.score.toFixed(2)} pts</strong>
                </span>
              </div>
              <div class="thw-track"><div class="thw-fill thw-r${r}" style="width:${pct}%"></div></div>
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
    setupColumnDropZones(cols);

    if (existing && document.body.contains(existing)) {
      if (!isDraggingCard) placeCardInColumns(cols);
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
          <span class="thw-grip" title="Drag card to move anywhere on the dashboard"><svg viewBox="0 0 24 24"><path d="${DRAG_PATH}"></path></svg></span>
          <a class="thw-title" href="/toolhead-wear/">
            <svg viewBox="0 0 24 24"><path d="${ICON_PATH}"></path></svg>
            <span>Toolhead Wear</span>
          </a>
        </div>
        <div class="thw-actions">
          <div class="thw-modes" role="group" aria-label="Wear Score Mode">
            <button type="button" data-mode="filament">Filament</button>
            <button type="button" data-mode="swaps">Swaps</button>
            <button type="button" data-mode="hybrid">Hybrid</button>
          </div>
          <a class="thw-open" href="/toolhead-wear/">Full View ↗</a>
        </div>
      </div>
      <div class="thw-body">
        <div class="thw-pick">💡 Loading toolhead wear...</div>
        <div class="thw-rows"></div>
      </div>
    `;

    const grip = card.querySelector('.thw-grip');
    grip.addEventListener('pointerdown', () => { card.draggable = true; });
    window.addEventListener('pointerup', () => { if (!isDraggingCard) card.draggable = false; });

    card.addEventListener('dragstart', e => {
      isDraggingCard = true;
      card.classList.add('thw-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', CARD_ID);
      }
    });

    card.addEventListener('dragend', () => {
      isDraggingCard = false;
      card.draggable = false;
      card.classList.remove('thw-dragging');
      removeElById(DROP_LINE_ID);
      pendingDrop = null;
    });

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

  function getNativeListItems(listEl) {
    return Array.from(listEl.querySelectorAll('.v-list-item')).filter(
      el => el.id !== SETTINGS_ITEM_ID && !el.closest('#' + SETTINGS_ITEM_ID) && countWidgetMatches(el) === 1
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

  function buildClonedSettingsItem(templateRow) {
    const item = templateRow.cloneNode(true);
    item.id = SETTINGS_ITEM_ID;
    item.draggable = true;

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
      leaves[0].textContent = 'Toolhead Wear';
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
    if (chkSvg && chkSvg.parentElement) {
      chkSvg.parentElement.style.pointerEvents = 'auto';
      chkSvg.parentElement.style.cursor = 'pointer';
    }

    item.addEventListener('click', e => {
      const rect = item.getBoundingClientRect();
      const inAction = (actionWrap && actionWrap.contains(e.target)) || (e.clientX >= rect.right - 56);
      if (!inAction) return;
      e.stopPropagation();
      e.preventDefault();
      const next = !uiPrefs.card;
      syncClonedCheckboxVisual(item, next);
      updateServerUiFlag({ card: next });
    }, true);

    const gripSvg = svgs[0];
    let gripWrap = gripSvg && (gripSvg.closest('.handle, .v-list-item__icon, button, span, div') || gripSvg.parentElement);
    if (gripWrap === item) gripWrap = gripSvg ? gripSvg.parentElement : null;
    if (gripWrap) {
      gripWrap.style.cursor = 'grab';
      gripWrap.addEventListener('mousedown', e => e.stopPropagation());
      gripWrap.addEventListener('pointerdown', e => e.stopPropagation());
    }

    item.addEventListener('dragstart', e => {
      isDraggingSetting = true;
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', SETTINGS_ITEM_ID);
      }
    });

    item.addEventListener('dragend', () => {
      isDraggingSetting = false;
      removeElById(SETTINGS_DROP_ID);
      pendingSettingDrop = null;
    });

    syncClonedCheckboxVisual(item, uiPrefs.card);
    return item;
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
    const dialog = document.querySelector('.v-dialog--active');
    if (!dialog) return;

    const resetBtn = Array.from(dialog.querySelectorAll('button')).find(
      b => b.textContent.trim().toUpperCase().includes('RESET LAYOUT')
    );
    if (!resetBtn) return;

    if (resetBtn.dataset.thwResetBound !== '1') {
      resetBtn.dataset.thwResetBound = '1';
      resetBtn.addEventListener('click', () => {
        try {
          localStorage.removeItem(POS_KEY);
        } catch (_e) {}
        updateServerUiFlag({ card: true });
        setTimeout(() => {
          syncClonedCheckboxVisual(document.getElementById(SETTINGS_ITEM_ID), true);
        }, 80);
      });
    }

    const widgetLists = findDashboardWidgetLists(dialog);
    if (!widgetLists.length) return;

    const allRows = widgetLists.flatMap(l => getNativeListItems(l));
    const draggableTemplate =
      allRows.find(r => r.querySelectorAll('svg').length >= 3 && r.querySelector('.primary--text')) ||
      allRows.find(r => r.querySelectorAll('svg').length >= 3) ||
      allRows[0];
    if (!draggableTemplate) return;

    const pos = getSavedPos();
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
        const box = findColumnListContainer(listEl);
        const rows = Array.from(box.children).filter(
          r => r.id !== SETTINGS_ITEM_ID && r.id !== SETTINGS_DROP_ID && countWidgetMatches(r) >= 1
        );
        const line = ensureLineEl(SETTINGS_DROP_ID);
        let beforeRow = null;
        const effectiveCol = widgetLists.length === 1 ? (getSavedPos().col || 0) : cIdx;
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
        removeElById(SETTINGS_DROP_ID);
        if (pendingSettingDrop) {
          const { box, beforeRow, newPos } = pendingSettingDrop;
          pendingSettingDrop = null;
          if (beforeRow) box.insertBefore(item, beforeRow);
          else box.appendChild(item);
          savePos(newPos);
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
      injectDashboardCard();
      injectInterfaceSettingsOption();
    } finally {
      isMutating = false;
    }
  }

  function scheduleTick() {
    if (isMutating || rafPending) return;
    rafPending = true;
    requestAnimationFrame(tick);
  }

  const observer = new MutationObserver(() => {
    if (!isMutating) scheduleTick();
  });
  observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
  window.addEventListener('DOMContentLoaded', scheduleTick);
  window.addEventListener('hashchange', scheduleTick);
  window.addEventListener('popstate', scheduleTick);

  syncUiPrefsFromServer();
  setInterval(() => {
    if (!document.hidden) {
      syncUiPrefsFromServer();
      if (isDashboardRoute() && uiPrefs.card) refreshCardData();
    }
  }, 5000);

  scheduleTick();
})();
