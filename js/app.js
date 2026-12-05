import { ICONS } from './icons.js';
import { SECTIONS, ITEMS, QUICK_ITEMS, DOK_QUESTIONS, QUICK_REFERENCE } from './data.js';
import { generateAuditPdfBlob, blobToBase64 } from './pdf.js';

const POINTS = { CRITICAL: 5, MAJOR: 3, MINOR: 1 };
const STORE_EMAIL_RULES = {
  '82732': {
    email: 'us1699727@starbucks.com',
    webhookUrl: 'https://script.google.com/macros/s/AKfycbyB0gTbtyfGBgwSvDjiirPN4MIOz8x0ZLfmk8HuBe74SF8xNj1_4EyjoEts3bJmXE_i/exec',
  },
};
const STORAGE_KEYS = {
  results: 'sb_audit_results_v2',
  info: 'sb_audit_info_v2',
  quick: 'sb_quick_results_v2',
  mode: 'sb_audit_mode_v2',
  shift: 'sb_quick_shift_v2',
  history: 'sb_audit_history_v2',
  webhook82732: 'sb_82732_webhook_url',
  // Legacy keys from v1 for seamless migration if present
  legacyResults: 'sb_audit_results',
  legacyInfo: 'sb_audit_info',
  legacyQuick: 'sb_quick_results',
  legacyMode: 'sb_audit_mode',
  legacyHistory: 'sb_audit_history',
};

// ── STATE ────────────────────────────────────────────────────────────────────
let results = {};
let storeInfo = {};
let quickResults = {};
let auditMode = 'quick';
let quickShift = '';
let auditHistory = [];
let currentSectionId = null;
let summaryViewMode = 'quick';
let historyFilter = 'all';
let quickFilter = 'all';
let quickSearch = '';
let itemFilter = 'all';
let itemSearch = '';

// DoK Quiz state
let dokTarget = null; // 'QUICK' or stdId
let dokSelected = [];
let dokCurrent = 0;
let dokAnswered = [false, false];
let dokPassed = [false, false];

// Confirm modal callback
let confirmCallback = null;

// PWA Install prompt
let deferredInstallPrompt = null;

// ── HELPERS ──────────────────────────────────────────────────────────────────
function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeId(id) {
  return String(id).replace(/[^a-zA-Z0-9_-]/g, '_');
}

function getStdKey(stdId) {
  return `std_${stdId}`;
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.remove('show'), 2600);
}

function encodeSharePayload(obj) {
  const json = JSON.stringify(obj);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeSharePayload(hashStr) {
  const raw = hashStr.replace(/-/g, '+').replace(/_/g, '/');
  const padded = raw + '==='.slice((raw.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return JSON.parse(new TextDecoder().decode(bytes));
}

function getStandards(secId = null) {
  const map = new Map();
  ITEMS.forEach((it) => {
    if (secId && it[0] !== secId) return;
    const key = it[2];
    if (!map.has(key)) {
      map.set(key, { id: key, sec: it[0], risk: it[1], std: it[3], findings: [] });
    }
    map.get(key).findings.push(it[4]);
  });
  return Array.from(map.values());
}

function getAllStandards() {
  return getStandards(null);
}

function calcQuickScore(qRes = quickResults) {
  const critFails = QUICK_ITEMS.filter((i) => i.risk === 'CRITICAL' && qRes[i.id]?.result === 'FAIL');
  const majFails = QUICK_ITEMS.filter((i) => i.risk === 'MAJOR' && qRes[i.id]?.result === 'FAIL');
  const answered = QUICK_ITEMS.filter((i) => qRes[i.id]?.result).length;
  const passing = QUICK_ITEMS.filter((i) => qRes[i.id]?.result === 'PASS').length;
  const naCount = QUICK_ITEMS.filter((i) => qRes[i.id]?.result === 'NA' || qRes[i.id]?.result === 'NO').length;
  const deductions = critFails.length * 5 + majFails.length * 3;
  const score = Math.max(0, 100 - deductions);
  return { critFails, majFails, minFails: [], answered, total: QUICK_ITEMS.length, passing, naCount, deductions, score };
}

function calcFullScore(fRes = results) {
  const standards = getAllStandards();
  const failedStds = standards.filter((s) => fRes[getStdKey(s.id)]?.result === 'FAIL');
  const critFails = failedStds.filter((s) => s.risk === 'CRITICAL');
  const majFails = failedStds.filter((s) => s.risk === 'MAJOR');
  const minFails = failedStds.filter((s) => s.risk === 'MINOR');
  const answered = standards.filter((s) => fRes[getStdKey(s.id)]?.result).length;
  const passing = standards.filter((s) => fRes[getStdKey(s.id)]?.result === 'PASS').length;
  const deductions = failedStds.reduce((sum, s) => sum + (POINTS[s.risk] || 0), 0);
  const score = Math.max(0, 100 - deductions);
  return { failedStds, critFails, majFails, minFails, answered, total: standards.length, passing, deductions, score };
}

function getScoreMeta(score, critCount = 0) {
  if (critCount > 0) {
    return { label: 'CRITICAL FINDINGS', cls: 'status-fail', color: '#C62828' };
  }
  if (score >= 90) return { label: 'PASS', cls: 'status-pass', color: '#00754A' };
  if (score >= 75) return { label: 'NEEDS IMPROVEMENT', cls: 'status-warn', color: '#9A7200' };
  if (score >= 60) return { label: 'AT RISK', cls: 'status-risk', color: '#C86400' };
  return { label: 'FAIL', cls: 'status-fail', color: '#C62828' };
}

// ── PERSISTENCE ──────────────────────────────────────────────────────────────
function clearActiveAuditStorage() {
  [
    STORAGE_KEYS.results,
    STORAGE_KEYS.info,
    STORAGE_KEYS.quick,
    STORAGE_KEYS.mode,
    STORAGE_KEYS.shift,
    STORAGE_KEYS.legacyResults,
    STORAGE_KEYS.legacyInfo,
    STORAGE_KEYS.legacyQuick,
    STORAGE_KEYS.legacyMode,
  ].forEach((k) => localStorage.removeItem(k));
}

function saveState() {
  localStorage.setItem(STORAGE_KEYS.results, JSON.stringify(results));
  localStorage.setItem(STORAGE_KEYS.info, JSON.stringify(storeInfo));
  localStorage.setItem(STORAGE_KEYS.quick, JSON.stringify(quickResults));
  localStorage.setItem(STORAGE_KEYS.mode, auditMode);
  localStorage.setItem(STORAGE_KEYS.shift, quickShift);
}

function loadState({ clearActive = false } = {}) {
  try {
    const legacyHist = localStorage.getItem(STORAGE_KEYS.legacyHistory);
    if (!localStorage.getItem(STORAGE_KEYS.history) && legacyHist) {
      localStorage.setItem(STORAGE_KEYS.history, legacyHist);
    }
    if (legacyHist) localStorage.removeItem(STORAGE_KEYS.legacyHistory);

    if (clearActive) {
      clearActiveAuditStorage();
    }

    results = JSON.parse(localStorage.getItem(STORAGE_KEYS.results) || '{}');
    storeInfo = JSON.parse(localStorage.getItem(STORAGE_KEYS.info) || '{}');
    quickResults = JSON.parse(localStorage.getItem(STORAGE_KEYS.quick) || '{}');
    auditMode = localStorage.getItem(STORAGE_KEYS.mode) || 'quick';
    quickShift = localStorage.getItem(STORAGE_KEYS.shift) || '';
    auditHistory = JSON.parse(localStorage.getItem(STORAGE_KEYS.history) || '[]');
    summaryViewMode = auditMode;
  } catch {
    results = {};
    storeInfo = {};
    quickResults = {};
    auditMode = 'quick';
    quickShift = '';
    auditHistory = [];
  }
}

function saveHistoryStorage() {
  localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(auditHistory));
}

// ── STATIC ICON HYDRATION ────────────────────────────────────────────────────
function hydrateStaticIcons() {
  const map = {
    'brand-emblem': ICONS.sirenShield,
    'btn-ref': ICONS.book,
    'btn-share-app': ICONS.share,
    'install-banner-icon': ICONS.sirenShield,
    'btn-dismiss-install': ICONS.x,
    'info-card-icon': ICONS.clipboard,
    'mode-quick-icon': ICONS.bolt,
    'mode-full-icon': ICONS.clipboard,
    'mode-quick-check': ICONS.check,
    'mode-full-check': ICONS.check,
    'start-arrow-icon': ICONS.chevronRight,
    'reset-btn-icon': ICONS.refresh,
    'nav-icon-info': ICONS.info,
    'nav-icon-audit': ICONS.audit,
    'nav-icon-summary': ICONS.results,
    'nav-icon-history': ICONS.history,
    'confirm-modal-icon': ICONS.refresh,
    'dok-header-icon': ICONS.quiz,
    'dok-close-btn': ICONS.x,
    'ref-header-icon': ICONS.book,
    'ref-close-btn': ICONS.x,
    'share-app-icon': ICONS.share,
    'share-app-close': ICONS.x,
    'autoemail-banner-icon': ICONS.mail,
    'webhook-header-icon': ICONS.mail,
    'webhook-close-btn': ICONS.x,
  };
  Object.entries(map).forEach(([id, svg]) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = svg;
  });
}

// ── STORE INFO BINDINGS ──────────────────────────────────────────────────────
const INFO_FIELDS = [
  ['f-store', 'store'],
  ['f-manager', 'manager'],
  ['f-assessor', 'assessor'],
  ['f-role', 'role'],
  ['f-date', 'date'],
  ['f-start', 'start'],
  ['f-end', 'end'],
];

function syncStoreInfoToInputs() {
  INFO_FIELDS.forEach(([domId, key]) => {
    const el = document.getElementById(domId);
    if (el) el.value = storeInfo[key] || '';
  });
  updateHeaderSub();
}

function getAutoEmailConfig(storeNum = storeInfo.store) {
  const clean = String(storeNum || '').trim();
  const rule = STORE_EMAIL_RULES[clean];
  if (!rule) return null;
  const savedWebhook = (localStorage.getItem(STORAGE_KEYS.webhook82732) || '').trim();
  return {
    store: clean,
    email: rule.email,
    webhookUrl: rule.webhookUrl || savedWebhook || '',
  };
}

function updateHeaderSub() {
  const el = document.getElementById('header-sub');
  if (el) {
    el.textContent = storeInfo.store ? `Store #${storeInfo.store}${storeInfo.date ? ' · ' + storeInfo.date : ''}` : 'Store Self-Assessment';
  }
  const banner = document.getElementById('store-autoemail-banner');
  const sub = document.getElementById('autoemail-banner-sub');
  const setupBtn = document.getElementById('btn-setup-webhook');
  const cfg = getAutoEmailConfig(storeInfo.store);
  if (banner) {
    banner.classList.toggle('hidden', !cfg);
    if (cfg && sub) {
      sub.textContent = cfg.webhookUrl
        ? `Silent background PDF email ready → ${cfg.email}`
        : `PDF downloads + opens Mail/Share → ${cfg.email}`;
    }
    if (cfg && setupBtn) {
      setupBtn.textContent = cfg.webhookUrl ? 'Settings' : 'Setup';
    }
  }
}

function bindInfoInputs() {
  INFO_FIELDS.forEach(([domId, key]) => {
    const el = document.getElementById(domId);
    if (!el) return;
    el.addEventListener('input', () => {
      storeInfo[key] = el.value;
      saveState();
      if (key === 'store' || key === 'date') updateHeaderSub();
    });
  });

  document.getElementById('btn-fill-today')?.addEventListener('click', () => {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const val = `${yyyy}-${mm}-${dd}`;
    document.getElementById('f-date').value = val;
    storeInfo.date = val;
    saveState();
    updateHeaderSub();
  });

  const fillNowTime = (domId, key) => {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const min = String(now.getMinutes()).padStart(2, '0');
    const val = `${hh}:${min}`;
    document.getElementById(domId).value = val;
    storeInfo[key] = val;
    saveState();
  };

  document.getElementById('btn-fill-start')?.addEventListener('click', () => fillNowTime('f-start', 'start'));
  document.getElementById('btn-fill-end')?.addEventListener('click', () => fillNowTime('f-end', 'end'));

  document.getElementById('mode-quick-card')?.addEventListener('click', () => selectMode('quick'));
  document.getElementById('mode-full-card')?.addEventListener('click', () => selectMode('full'));

  document.getElementById('btn-start-audit')?.addEventListener('click', () => {
    saveState();
    summaryViewMode = auditMode;
    showScreen(auditMode === 'quick' ? 'quick' : 'sections');
  });

  document.getElementById('btn-reset-open')?.addEventListener('click', () => {
    openConfirmModal({
      title: 'Reset Active Audit?',
      message: 'This clears all active audit responses, notes, and store details. Your saved Audit History will remain intact.',
      okLabel: 'Reset Active Audit',
      onConfirm: confirmReset,
    });
  });
}

function selectMode(mode) {
  auditMode = mode;
  summaryViewMode = mode;
  document.getElementById('mode-quick-card')?.classList.toggle('selected', mode === 'quick');
  document.getElementById('mode-full-card')?.classList.toggle('selected', mode === 'full');
  saveState();
}

// ── NAVIGATION ───────────────────────────────────────────────────────────────
function showScreen(name) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
  document.querySelectorAll('.bottom-nav > button').forEach((b) => b.classList.remove('active'));
  document.getElementById('bottom-nav')?.classList.toggle('hidden', name === 'shared');

  const target = document.getElementById(`screen-${name}`);
  if (target) target.classList.add('active');

  if (name === 'info') document.getElementById('nav-info')?.classList.add('active');
  else if (name === 'quick' || name === 'sections' || name === 'items') document.getElementById('nav-audit')?.classList.add('active');
  else if (name === 'summary') document.getElementById('nav-summary')?.classList.add('active');
  else if (name === 'history') document.getElementById('nav-history')?.classList.add('active');

  if (name === 'quick') renderQuickAudit();
  if (name === 'sections') renderSections();
  if (name === 'summary') renderSummary();
  if (name === 'history') renderHistory();

  window.scrollTo({ top: 0, behavior: 'instant' });
}

function bindBottomNav() {
  document.getElementById('nav-info')?.addEventListener('click', () => showScreen('info'));
  document.getElementById('nav-audit')?.addEventListener('click', () => {
    showScreen(auditMode === 'quick' ? 'quick' : 'sections');
  });
  document.getElementById('nav-summary')?.addEventListener('click', () => {
    summaryViewMode = auditMode;
    showScreen('summary');
  });
  document.getElementById('nav-history')?.addEventListener('click', () => showScreen('history'));
}

// ── QUICK SELF-AUDIT ─────────────────────────────────────────────────────────
function renderQuickAudit() {
  const container = document.getElementById('quick-container');
  if (!container) return;
  container.innerHTML = '';

  const stats = calcQuickScore();
  const meta = getScoreMeta(stats.score, stats.critFails.length);
  const pct = stats.total ? Math.round((stats.answered / stats.total) * 100) : 0;

  // Sticky Summary & Search Bar
  const topBar = document.createElement('div');
  topBar.className = 'sub-sticky-bar';
  topBar.innerHTML = `
    <div class="sub-top-row">
      <div class="sub-title-wrap">
        <button type="button" class="back-circle-btn" id="quick-back-btn" aria-label="Back to Store Info">${ICONS.chevronLeft}</button>
        <div>
          <h2>Quick Self-Audit</h2>
          <p id="quick-sub-meta">${stats.answered}/${stats.total} checked${storeInfo.store ? ' · Store #' + esc(storeInfo.store) : ''}</p>
        </div>
      </div>
      <div class="live-score-pill ${meta.cls === 'status-fail' ? 'danger' : meta.cls === 'status-warn' || meta.cls === 'status-risk' ? 'warn' : ''}" id="quick-live-score">${stats.score} / 100</div>
    </div>
    <div class="progress-track"><div class="progress-fill" id="quick-progress-fill" style="width:${pct}%"></div></div>
    <div class="search-filter-wrap">
      <div class="search-input-box">
        ${ICONS.search}
        <input type="search" id="quick-search-input" placeholder="Search standards (e.g. milk, ice, sanitizer, 41°F)..." value="${esc(quickSearch)}">
      </div>
      <div class="filter-chips" id="quick-filter-chips"></div>
    </div>
  `;
  container.appendChild(topBar);
  topBar.querySelector('#quick-back-btn').addEventListener('click', () => showScreen('info'));

  const searchInput = topBar.querySelector('#quick-search-input');
  searchInput.addEventListener('input', (e) => {
    quickSearch = e.target.value;
    renderQuickListBody(listWrap);
  });

  const filterChips = topBar.querySelector('#quick-filter-chips');
  [
    ['all', `All (${QUICK_ITEMS.length})`],
    ['unanswered', 'Remaining'],
    ['fail', 'Failed'],
    ['CRITICAL', 'Critical (−5)'],
    ['MAJOR', 'Major (−3)'],
  ].forEach(([val, label]) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `filter-chip ${quickFilter === val ? 'active' : ''}`;
    chip.textContent = label;
    chip.addEventListener('click', () => {
      quickFilter = val;
      filterChips.querySelectorAll('.filter-chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      renderQuickListBody(listWrap);
    });
    filterChips.appendChild(chip);
  });

  // Shift Card
  const shiftCard = document.createElement('div');
  shiftCard.className = 'shift-card';
  shiftCard.innerHTML = `<div class="section-eyebrow" style="margin:0;">Select Shift</div><div class="shift-row"></div>`;
  const shiftRow = shiftCard.querySelector('.shift-row');
  ['Open', 'Mid', 'Close'].forEach((s) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `shift-btn ${quickShift === s ? 'selected' : ''}`;
    btn.textContent = s;
    btn.addEventListener('click', () => {
      quickShift = s;
      saveState();
      shiftRow.querySelectorAll('.shift-btn').forEach((b) => b.classList.remove('selected'));
      btn.classList.add('selected');
    });
    shiftRow.appendChild(btn);
  });
  container.appendChild(shiftCard);

  const listWrap = document.createElement('div');
  container.appendChild(listWrap);
  renderQuickListBody(listWrap);

  // Close the Gap Plan
  const gapCard = document.createElement('div');
  gapCard.className = 'card';
  gapCard.innerHTML = `
    <div class="card-header-dark">
      <span class="card-header-icon">${ICONS.note}</span>
      <span>Close the Gap Plan</span>
    </div>
    <textarea class="gap-textarea" id="close-gap-input" placeholder="Document immediate corrective actions, root causes, and follow-up owners...">${esc(storeInfo.closeGap || '')}</textarea>
  `;
  gapCard.querySelector('#close-gap-input').addEventListener('input', (e) => {
    storeInfo.closeGap = e.target.value;
    saveState();
  });
  container.appendChild(gapCard);

  // Sign-off Card
  const signCard = document.createElement('div');
  signCard.className = 'card';
  signCard.innerHTML = `
    <div class="card-header-dark">
      <span class="card-header-icon">${ICONS.checkCircle}</span>
      <span>Manager Sign-Off</span>
    </div>
    <div class="form-grid">
      <div class="field">
        <label for="sign-name">Manager Sign-Off Name</label>
        <input id="sign-name" type="text" placeholder="Full name" value="${esc(storeInfo.signName || '')}">
      </div>
      <div class="field">
        <label for="sign-date">Sign-Off Date</label>
        <input id="sign-date" type="date" value="${esc(storeInfo.signDate || '')}">
      </div>
    </div>
  `;
  signCard.querySelector('#sign-name').addEventListener('input', (e) => {
    storeInfo.signName = e.target.value;
    saveState();
  });
  signCard.querySelector('#sign-date').addEventListener('input', (e) => {
    storeInfo.signDate = e.target.value;
    saveState();
  });
  container.appendChild(signCard);

  // Quick Audit Actions
  const autoCfg = getAutoEmailConfig(storeInfo.store);
  const actions = document.createElement('div');
  actions.className = 'action-stack';
  actions.innerHTML = `
    <button type="button" class="btn-primary" id="q-complete-clear">
      <span class="btn-icon">${autoCfg ? ICONS.mail : ICONS.checkCircle}</span>
      <span>${autoCfg ? `Submit Audit &amp; Email PDF (${esc(autoCfg.email)})` : 'Submit &amp; Complete Audit'}</span>
    </button>
    <button type="button" class="btn-secondary" id="q-view-results">
      <span class="btn-icon">${ICONS.results}</span>
      <span>View Score &amp; Share Report</span>
    </button>
    <button type="button" class="btn-secondary" id="q-save-history">
      <span class="btn-icon">${ICONS.save}</span>
      <span>Save Audit to History</span>
    </button>
  `;
  actions.querySelector('#q-view-results').addEventListener('click', () => {
    summaryViewMode = 'quick';
    showScreen('summary');
  });
  actions.querySelector('#q-save-history').addEventListener('click', () => saveAuditToHistory('quick'));
  actions.querySelector('#q-complete-clear').addEventListener('click', (e) => submitAndCompleteAudit('quick', e.currentTarget));
  container.appendChild(actions);
}

function updateQuickLiveHeader() {
  const stats = calcQuickScore();
  const meta = getScoreMeta(stats.score, stats.critFails.length);
  const pct = stats.total ? Math.round((stats.answered / stats.total) * 100) : 0;
  const sub = document.getElementById('quick-sub-meta');
  const pill = document.getElementById('quick-live-score');
  const fill = document.getElementById('quick-progress-fill');
  if (sub) sub.textContent = `${stats.answered}/${stats.total} checked${storeInfo.store ? ' · Store #' + storeInfo.store : ''}`;
  if (fill) fill.style.width = `${pct}%`;
  if (pill) {
    pill.textContent = `${stats.score} / 100`;
    pill.className = `live-score-pill ${meta.cls === 'status-fail' ? 'danger' : meta.cls === 'status-warn' || meta.cls === 'status-risk' ? 'warn' : ''}`;
  }
}

function renderQuickListBody(container) {
  container.innerHTML = '';
  const q = quickSearch.trim().toLowerCase();

  const matches = QUICK_ITEMS.filter((item) => {
    const res = quickResults[item.id]?.result;
    if (quickFilter === 'unanswered' && res) return false;
    if (quickFilter === 'fail' && res !== 'FAIL') return false;
    if ((quickFilter === 'CRITICAL' || quickFilter === 'MAJOR') && item.risk !== quickFilter) return false;
    if (q) {
      const hay = `${item.id} ${item.label} ${item.hint || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (matches.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="margin-bottom:14px;">
        <div class="empty-state-icon">${ICONS.search}</div>
        <p>No Quick Audit items match your current filter.</p>
      </div>`;
    return;
  }

  ['CRITICAL', 'MAJOR'].forEach((risk) => {
    const groupItems = matches.filter((i) => i.risk === risk);
    if (!groupItems.length) return;
    const grp = document.createElement('div');
    grp.className = 'risk-group';
    const isCrit = risk === 'CRITICAL';
    grp.innerHTML = `
      <div class="risk-header ${risk.toLowerCase()}">
        <span class="risk-header-left">${isCrit ? ICONS.critical : ICONS.major}<span>${risk} VIOLATIONS (${groupItems.length})</span></span>
        <span>${isCrit ? '−5 pts each' : '−3 pts each'}</span>
      </div>`;
    groupItems.forEach((item) => grp.appendChild(buildQuickItemCard(item)));
    container.appendChild(grp);
  });
}

function buildQuickItemCard(item) {
  const saved = quickResults[item.id] || {};
  const card = document.createElement('div');
  const sid = safeId(item.id);
  card.className = `audit-card ${item.risk.toLowerCase()} ${saved.result === 'FAIL' ? 'is-fail' : saved.result === 'PASS' ? 'is-pass' : ''}`;
  card.id = `qi-${sid}`;

  if (item.id === '1.2c') {
    const passed = saved.result === 'PASS';
    const failed = saved.result === 'FAIL';
    card.innerHTML = `
      <div class="item-meta-row">
        <span class="item-id-badge">${esc(item.id)}</span>
        <span class="item-risk-pill ${item.risk.toLowerCase()}">${item.risk}</span>
      </div>
      <div class="item-title">${esc(item.label)}</div>
      <div>
        <button type="button" class="dok-trigger-btn" id="dok-trigger-quick">${ICONS.quiz}<span>Start DoK Quiz</span></button>
      </div>
      <div>
        <span class="dok-status-pill ${passed ? 'pass' : failed ? 'fail' : 'pending'}">
          ${passed ? ICONS.checkCircle : failed ? ICONS.xCircle : ICONS.quiz}
          <span>${passed ? 'Passed DoK Quiz (2/2)' : failed ? 'Failed DoK Quiz' : 'Tap quiz to assess · result saves automatically'}</span>
        </span>
      </div>
      <textarea class="notes-field ${saved.notes ? 'visible' : ''}" id="qn-${sid}" placeholder="Add notes or coaching follow-up...">${esc(saved.notes || '')}</textarea>
    `;
    card.querySelector('#dok-trigger-quick').addEventListener('click', () => openDoK('QUICK'));
    card.querySelector(`#qn-${sid}`).addEventListener('input', (e) => {
      quickResults[item.id] = { ...quickResults[item.id], notes: e.target.value };
      saveState();
    });
    return card;
  }

  const showNotes = saved.result === 'FAIL' || Boolean(saved.notes);
  card.innerHTML = `
    <div class="item-meta-row">
      <span class="item-id-badge">${esc(item.id)}</span>
      <span class="item-risk-pill ${item.risk.toLowerCase()}">${item.risk}</span>
    </div>
    <div class="item-title">${esc(item.label)}</div>
    ${item.hint ? `<div class="item-hint">${ICONS.pin}<span>${esc(item.hint)}</span></div>` : ''}
    <div class="result-row" id="qbtns-${sid}"></div>
    <textarea class="notes-field ${showNotes ? 'visible' : ''}" id="qn-${sid}" placeholder="Add notes / corrective action...">${esc(saved.notes || '')}</textarea>
  `;

  const btnRow = card.querySelector(`#qbtns-${sid}`);
  [
    { label: 'Pass', val: 'PASS', cls: 'selected-pass', icon: ICONS.check },
    { label: 'Fail', val: 'FAIL', cls: 'selected-fail', icon: ICONS.x },
    { label: 'N/A', val: 'NA', cls: 'selected-na', icon: '' },
  ].forEach((b) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `result-btn ${saved.result === b.val ? b.cls : ''}`;
    btn.innerHTML = `${b.icon}<span>${b.label}</span>`;
    btn.addEventListener('click', () => {
      const current = quickResults[item.id]?.result;
      const nextVal = current === b.val ? '' : b.val;
      if (nextVal) {
        quickResults[item.id] = { ...quickResults[item.id], result: nextVal };
      } else {
        const copy = { ...(quickResults[item.id] || {}) };
        delete copy.result;
        if (Object.keys(copy).length === 0) delete quickResults[item.id];
        else quickResults[item.id] = copy;
      }
      saveState();
      btnRow.querySelectorAll('.result-btn').forEach((el) => el.classList.remove('selected-pass', 'selected-fail', 'selected-na'));
      if (nextVal === b.val) btn.classList.add(b.cls);
      card.classList.toggle('is-fail', nextVal === 'FAIL');
      card.classList.toggle('is-pass', nextVal === 'PASS');
      const notesEl = card.querySelector(`#qn-${sid}`);
      if (nextVal === 'FAIL') notesEl.classList.add('visible');
      updateQuickLiveHeader();
    });
    btnRow.appendChild(btn);
  });

  const noteBtn = document.createElement('button');
  noteBtn.type = 'button';
  noteBtn.className = 'note-toggle-btn';
  noteBtn.innerHTML = `${ICONS.note}<span>Note</span>`;
  noteBtn.addEventListener('click', () => {
    const notesEl = card.querySelector(`#qn-${sid}`);
    notesEl.classList.toggle('visible');
    if (notesEl.classList.contains('visible')) notesEl.focus();
  });
  btnRow.appendChild(noteBtn);

  card.querySelector(`#qn-${sid}`).addEventListener('input', (e) => {
    quickResults[item.id] = { ...quickResults[item.id], notes: e.target.value };
    saveState();
  });

  return card;
}

// ── FULL ASSESSMENT SECTIONS ─────────────────────────────────────────────────
function renderSections() {
  const container = document.getElementById('sections-container');
  if (!container) return;
  container.innerHTML = '';

  const stats = calcFullScore();
  const meta = getScoreMeta(stats.score, stats.critFails.length);
  const pct = stats.total ? Math.round((stats.answered / stats.total) * 100) : 0;

  const topBar = document.createElement('div');
  topBar.className = 'sub-sticky-bar';
  topBar.innerHTML = `
    <div class="sub-top-row">
      <div class="sub-title-wrap">
        <button type="button" class="back-circle-btn" id="sec-back-btn" aria-label="Back to Store Info">${ICONS.chevronLeft}</button>
        <div>
          <h2>Full Assessment</h2>
          <p>${stats.answered}/${stats.total} standards assessed${storeInfo.store ? ' · Store #' + esc(storeInfo.store) : ''}</p>
        </div>
      </div>
      <div class="live-score-pill ${meta.cls === 'status-fail' ? 'danger' : meta.cls === 'status-warn' || meta.cls === 'status-risk' ? 'warn' : ''}">${stats.score} / 100</div>
    </div>
    <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
  `;
  topBar.querySelector('#sec-back-btn').addEventListener('click', () => showScreen('info'));
  container.appendChild(topBar);

  const label = document.createElement('div');
  label.className = 'section-eyebrow';
  label.textContent = 'Tap a section to inspect standards';
  container.appendChild(label);

  SECTIONS.forEach((sec) => {
    const standards = getStandards(sec.id);
    const total = standards.length;
    const done = standards.filter((s) => results[getStdKey(s.id)]?.result).length;
    const fails = standards.filter((s) => results[getStdKey(s.id)]?.result === 'FAIL').length;
    const secPct = total > 0 ? Math.round((done / total) * 100) : 0;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'section-card';
    btn.innerHTML = `
      <div class="section-icon-box">${ICONS[sec.icon] || ICONS.clipboard}</div>
      <div class="section-info">
        <h3>${esc(sec.name)}</h3>
        <p>${esc(sec.subtitle)} · ${total} standards</p>
        <div class="section-progress-row">
          <div class="progress-track"><div class="progress-fill" style="width:${secPct}%"></div></div>
          <span class="section-count-txt">${done}/${total}</span>
          ${fails > 0 ? `<span class="fail-pill">${fails} failed</span>` : ''}
        </div>
      </div>
      <span class="chevron-icon">${ICONS.chevronRight}</span>
    `;
    btn.addEventListener('click', () => openSection(sec.id));
    container.appendChild(btn);
  });

  // Legend & Quick Actions
  const legend = document.createElement('div');
  legend.className = 'card';
  legend.style.padding = '13px 15px';
  legend.innerHTML = `
    <div class="section-eyebrow" style="margin:0 0 8px;">Scoring Weights</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      <span class="item-risk-pill critical">CRITICAL · −5 pts</span>
      <span class="item-risk-pill major">MAJOR · −3 pts</span>
      <span class="item-risk-pill minor">MINOR · −1 pt</span>
    </div>
  `;
  container.appendChild(legend);

  const autoCfg = getAutoEmailConfig(storeInfo.store);
  const actions = document.createElement('div');
  actions.className = 'action-stack';
  actions.innerHTML = `
    <button type="button" class="btn-primary" id="full-complete-clear">
      <span class="btn-icon">${autoCfg ? ICONS.mail : ICONS.checkCircle}</span>
      <span>${autoCfg ? `Submit Audit &amp; Email PDF (${esc(autoCfg.email)})` : 'Submit &amp; Complete Audit'}</span>
    </button>
    <button type="button" class="btn-secondary" id="full-view-results">
      <span class="btn-icon">${ICONS.results}</span>
      <span>View Results &amp; Share Report</span>
    </button>
    <button type="button" class="btn-secondary" id="full-save-history">
      <span class="btn-icon">${ICONS.save}</span>
      <span>Save Audit to History</span>
    </button>
  `;
  actions.querySelector('#full-view-results').addEventListener('click', () => {
    summaryViewMode = 'full';
    showScreen('summary');
  });
  actions.querySelector('#full-save-history').addEventListener('click', () => saveAuditToHistory('full'));
  actions.querySelector('#full-complete-clear').addEventListener('click', (e) => submitAndCompleteAudit('full', e.currentTarget));
  container.appendChild(actions);
}

// ── FULL ASSESSMENT ITEMS SCREEN ─────────────────────────────────────────────
function openSection(secId) {
  currentSectionId = secId;
  itemFilter = 'all';
  itemSearch = '';
  renderSectionItems();
  showScreen('items');
}

function renderSectionItems() {
  const container = document.getElementById('items-container');
  const sec = SECTIONS.find((s) => s.id === currentSectionId);
  if (!container || !sec) return;
  container.innerHTML = '';

  const standards = getStandards(sec.id);
  const done = standards.filter((s) => results[getStdKey(s.id)]?.result).length;
  const pct = standards.length ? Math.round((done / standards.length) * 100) : 0;
  const fullStats = calcFullScore();
  const meta = getScoreMeta(fullStats.score, fullStats.critFails.length);

  const topBar = document.createElement('div');
  topBar.className = 'sub-sticky-bar';
  topBar.innerHTML = `
    <div class="sub-top-row">
      <div class="sub-title-wrap">
        <button type="button" class="back-circle-btn" id="items-back-btn" aria-label="Back to Sections">${ICONS.chevronLeft}</button>
        <div>
          <h2>${esc(sec.name)}</h2>
          <p id="sec-progress-txt">${done}/${standards.length} standards assessed</p>
        </div>
      </div>
      <div class="live-score-pill ${meta.cls === 'status-fail' ? 'danger' : meta.cls === 'status-warn' || meta.cls === 'status-risk' ? 'warn' : ''}" id="items-live-score">${fullStats.score} / 100</div>
    </div>
    <div class="progress-track"><div class="progress-fill" id="items-progress-fill" style="width:${pct}%"></div></div>
    <div class="search-filter-wrap">
      <div class="search-input-box">
        ${ICONS.search}
        <input type="search" id="items-search-input" placeholder="Search ${esc(sec.name.toLowerCase())} standards or findings..." value="${esc(itemSearch)}">
      </div>
      <div class="filter-chips" id="items-filter-chips"></div>
    </div>
  `;
  container.appendChild(topBar);
  topBar.querySelector('#items-back-btn').addEventListener('click', () => showScreen('sections'));
  topBar.querySelector('#items-search-input').addEventListener('input', (e) => {
    itemSearch = e.target.value;
    renderSectionItemsList(listWrap, standards);
  });

  const chipsWrap = topBar.querySelector('#items-filter-chips');
  [
    ['all', `All (${standards.length})`],
    ['unanswered', 'Remaining'],
    ['fail', 'Failed'],
    ['CRITICAL', 'Critical'],
    ['MAJOR', 'Major'],
    ['MINOR', 'Minor'],
  ].forEach(([val, label]) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `filter-chip ${itemFilter === val ? 'active' : ''}`;
    chip.textContent = label;
    chip.addEventListener('click', () => {
      itemFilter = val;
      chipsWrap.querySelectorAll('.filter-chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      renderSectionItemsList(listWrap, standards);
    });
    chipsWrap.appendChild(chip);
  });

  const listWrap = document.createElement('div');
  container.appendChild(listWrap);
  renderSectionItemsList(listWrap, standards);

  // Bottom Next Section / Results Navigation
  const idx = SECTIONS.findIndex((s) => s.id === sec.id);
  const nextSec = idx < SECTIONS.length - 1 ? SECTIONS[idx + 1] : null;
  const navWrap = document.createElement('div');
  navWrap.style.cssText = 'display:flex;gap:10px;margin-top:8px;';
  navWrap.innerHTML = `
    <button type="button" class="btn-secondary" style="width:auto;padding:13px 18px;" id="sec-menu-btn">Sections</button>
    <button type="button" class="btn-primary" style="flex:1;" id="sec-next-btn">
      <span>${nextSec ? `Next: ${esc(nextSec.name)}` : 'View Results'}</span>
      <span class="btn-icon">${ICONS.chevronRight}</span>
    </button>
  `;
  navWrap.querySelector('#sec-menu-btn').addEventListener('click', () => showScreen('sections'));
  navWrap.querySelector('#sec-next-btn').addEventListener('click', () => {
    if (nextSec) openSection(nextSec.id);
    else {
      summaryViewMode = 'full';
      showScreen('summary');
    }
  });
  container.appendChild(navWrap);
}

function updateItemsLiveHeader() {
  const standards = getStandards(currentSectionId);
  const done = standards.filter((s) => results[getStdKey(s.id)]?.result).length;
  const pct = standards.length ? Math.round((done / standards.length) * 100) : 0;
  const fullStats = calcFullScore();
  const meta = getScoreMeta(fullStats.score, fullStats.critFails.length);
  const txt = document.getElementById('sec-progress-txt');
  const fill = document.getElementById('items-progress-fill');
  const pill = document.getElementById('items-live-score');
  if (txt) txt.textContent = `${done}/${standards.length} standards assessed`;
  if (fill) fill.style.width = `${pct}%`;
  if (pill) {
    pill.textContent = `${fullStats.score} / 100`;
    pill.className = `live-score-pill ${meta.cls === 'status-fail' ? 'danger' : meta.cls === 'status-warn' || meta.cls === 'status-risk' ? 'warn' : ''}`;
  }
}

function renderSectionItemsList(container, standards) {
  container.innerHTML = '';
  const q = itemSearch.trim().toLowerCase();

  const matches = standards.filter((std) => {
    const res = results[getStdKey(std.id)]?.result;
    if (itemFilter === 'unanswered' && res) return false;
    if (itemFilter === 'fail' && res !== 'FAIL') return false;
    if (['CRITICAL', 'MAJOR', 'MINOR'].includes(itemFilter) && std.risk !== itemFilter) return false;
    if (q) {
      const hay = `${std.id} ${std.std} ${std.findings.join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (matches.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="margin-bottom:14px;">
        <div class="empty-state-icon">${ICONS.search}</div>
        <p>No standards match your filter.</p>
      </div>`;
    return;
  }

  ['CRITICAL', 'MAJOR', 'MINOR'].forEach((risk) => {
    const items = matches.filter((s) => s.risk === risk);
    if (!items.length) return;
    const grp = document.createElement('div');
    grp.className = 'risk-group';
    const icon = risk === 'CRITICAL' ? ICONS.critical : risk === 'MAJOR' ? ICONS.major : ICONS.minor;
    const ptsTxt = risk === 'CRITICAL' ? '−5 pts each' : risk === 'MAJOR' ? '−3 pts each' : '−1 pt each';
    grp.innerHTML = `
      <div class="risk-header ${risk.toLowerCase()}">
        <span class="risk-header-left">${icon}<span>${risk} (${items.length})</span></span>
        <span>${ptsTxt}</span>
      </div>`;
    items.forEach((std) => grp.appendChild(buildStandardCard(std)));
    container.appendChild(grp);
  });
}

function buildStandardCard(std) {
  const sid = safeId(std.id);
  const key = getStdKey(std.id);
  const saved = results[key] || {};
  const card = document.createElement('div');
  card.className = `audit-card ${std.risk.toLowerCase()} ${saved.result === 'FAIL' ? 'is-fail' : saved.result === 'PASS' ? 'is-pass' : ''}`;
  card.id = `card-${sid}`;

  if (std.id === '1.2c') {
    const passed = saved.result === 'PASS';
    const failed = saved.result === 'FAIL';
    card.innerHTML = `
      <div class="item-meta-row">
        <span class="item-id-badge">${esc(std.id)}</span>
        <span class="item-risk-pill ${std.risk.toLowerCase()}">${std.risk}</span>
      </div>
      <div class="item-title">${esc(std.std)}</div>
      <div>
        <button type="button" class="dok-trigger-btn" id="dok-trigger-${sid}">${ICONS.quiz}<span>Start DoK Quiz</span></button>
      </div>
      <div>
        <span class="dok-status-pill ${passed ? 'pass' : failed ? 'fail' : 'pending'}">
          ${passed ? ICONS.checkCircle : failed ? ICONS.xCircle : ICONS.quiz}
          <span>${passed ? 'Passed DoK Quiz (2/2)' : failed ? 'Failed DoK Quiz' : 'Tap quiz to assess · result saves automatically'}</span>
        </span>
      </div>
      <textarea class="notes-field ${saved.notes ? 'visible' : ''}" id="notes-${sid}" placeholder="Add notes...">${esc(saved.notes || '')}</textarea>
    `;
    card.querySelector(`#dok-trigger-${sid}`).addEventListener('click', () => openDoK(std.id));
    card.querySelector(`#notes-${sid}`).addEventListener('input', (e) => {
      results[key] = { ...results[key], notes: e.target.value };
      saveState();
    });
    return card;
  }

  const checkedFindings = saved.checkedFindings || [];
  const expanded = saved.result === 'FAIL' || checkedFindings.length > 0;
  const showNotes = saved.result === 'FAIL' || Boolean(saved.notes);

  card.innerHTML = `
    <div class="item-meta-row">
      <span class="item-id-badge">${esc(std.id)}</span>
      <span class="item-risk-pill ${std.risk.toLowerCase()}">${std.risk}</span>
    </div>
    <div class="item-title">${esc(std.std)}</div>
    <button type="button" class="findings-toggle ${expanded ? 'open' : ''}" id="ftog-${sid}">
      <span class="findings-toggle-left" id="ftog-label-${sid}">
        <span>${std.findings.length} specific finding${std.findings.length !== 1 ? 's' : ''}${checkedFindings.length ? ` · <strong style="color:var(--crit);">${checkedFindings.length} noted</strong>` : ''}</span>
      </span>
      ${ICONS.chevronDown}
    </button>
    <div class="findings-list ${expanded ? '' : 'hidden'}" id="findings-${sid}"></div>
    <div class="result-row" id="btns-${sid}"></div>
    <textarea class="notes-field ${showNotes ? 'visible' : ''}" id="notes-${sid}" placeholder="Add notes / corrective action...">${esc(saved.notes || '')}</textarea>
  `;

  const findingsBox = card.querySelector(`#findings-${sid}`);
  const toggleBtn = card.querySelector(`#ftog-${sid}`);
  const renderFindingsList = () => {
    findingsBox.innerHTML = '';
    const currentChecked = results[key]?.checkedFindings || [];
    std.findings.forEach((f, fi) => {
      const isChecked = currentChecked.includes(fi);
      const row = document.createElement('div');
      row.className = `finding-check ${isChecked ? 'checked' : ''}`;
      row.innerHTML = `<span class="finding-box">${ICONS.check}</span><span>${esc(f)}</span>`;
      row.addEventListener('click', () => {
        const cur = results[key] || {};
        const next = [...(cur.checkedFindings || [])];
        const idx = next.indexOf(fi);
        if (idx >= 0) next.splice(idx, 1);
        else next.push(fi);
        results[key] = { ...cur, checkedFindings: next };
        saveState();
        row.classList.toggle('checked', next.includes(fi));
        const lbl = card.querySelector(`#ftog-label-${sid}`);
        if (lbl) {
          lbl.innerHTML = `<span>${std.findings.length} specific finding${std.findings.length !== 1 ? 's' : ''}${next.length ? ` · <strong style="color:var(--crit);">${next.length} noted</strong>` : ''}</span>`;
        }
      });
      findingsBox.appendChild(row);
    });
  };

  if (expanded) renderFindingsList();

  toggleBtn.addEventListener('click', () => {
    const isHidden = findingsBox.classList.contains('hidden');
    findingsBox.classList.toggle('hidden', !isHidden);
    toggleBtn.classList.toggle('open', isHidden);
    if (isHidden && findingsBox.children.length === 0) renderFindingsList();
  });

  const btnRow = card.querySelector(`#btns-${sid}`);
  [
    { label: 'Pass', val: 'PASS', cls: 'selected-pass', icon: ICONS.check },
    { label: 'Fail', val: 'FAIL', cls: 'selected-fail', icon: ICONS.x },
    { label: 'N/A', val: 'NA', cls: 'selected-na', icon: '' },
    { label: 'N/O', val: 'NO', cls: 'selected-no', icon: '' },
  ].forEach((b) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `result-btn ${saved.result === b.val ? b.cls : ''}`;
    btn.innerHTML = `${b.icon}<span>${b.label}</span>`;
    btn.addEventListener('click', () => {
      const current = results[key]?.result;
      const nextVal = current === b.val ? '' : b.val;
      if (nextVal) {
        results[key] = { ...results[key], result: nextVal };
      } else {
        const copy = { ...(results[key] || {}) };
        delete copy.result;
        if (Object.keys(copy).length === 0) delete results[key];
        else results[key] = copy;
      }
      saveState();

      btnRow.querySelectorAll('.result-btn').forEach((el) => el.classList.remove('selected-pass', 'selected-fail', 'selected-na', 'selected-no'));
      if (nextVal === b.val) btn.classList.add(b.cls);

      card.classList.toggle('is-fail', nextVal === 'FAIL');
      card.classList.toggle('is-pass', nextVal === 'PASS');

      if (nextVal === 'FAIL') {
        card.querySelector(`#notes-${sid}`).classList.add('visible');
        findingsBox.classList.remove('hidden');
        toggleBtn.classList.add('open');
        if (findingsBox.children.length === 0) renderFindingsList();
      }
      updateItemsLiveHeader();
    });
    btnRow.appendChild(btn);
  });

  const noteBtn = document.createElement('button');
  noteBtn.type = 'button';
  noteBtn.className = 'note-toggle-btn';
  noteBtn.innerHTML = `${ICONS.note}<span>Note</span>`;
  noteBtn.addEventListener('click', () => {
    const notesEl = card.querySelector(`#notes-${sid}`);
    notesEl.classList.toggle('visible');
    if (notesEl.classList.contains('visible')) notesEl.focus();
  });
  btnRow.appendChild(noteBtn);

  card.querySelector(`#notes-${sid}`).addEventListener('input', (e) => {
    results[key] = { ...results[key], notes: e.target.value };
    saveState();
  });

  return card;
}

// ── SUMMARY / RESULTS & SHARING ──────────────────────────────────────────────
function buildReportSnapshot(mode = summaryViewMode, info = storeInfo, shift = quickShift, qRes = quickResults, fRes = results) {
  if (mode === 'quick') {
    const stats = calcQuickScore(qRes);
    const failedItems = [...stats.critFails, ...stats.majFails].map((i) => ({
      id: i.id,
      risk: i.risk,
      title: i.label,
      hint: i.hint || '',
      notes: qRes[i.id]?.notes || '',
      findings: [],
      pts: POINTS[i.risk],
    }));
    return {
      v: 1,
      mode: 'quick',
      info: {
        store: info.store || '',
        manager: info.manager || '',
        assessor: info.assessor || '',
        role: info.role || '',
        date: info.date || '',
        start: info.start || '',
        end: info.end || '',
        shift: shift || '',
        closeGap: info.closeGap || '',
        signName: info.signName || '',
        signDate: info.signDate || '',
      },
      score: stats.score,
      deductions: stats.deductions,
      answered: stats.answered,
      total: stats.total,
      passing: stats.passing,
      critCount: stats.critFails.length,
      majCount: stats.majFails.length,
      minCount: 0,
      failed: failedItems,
      quickStatuses: QUICK_ITEMS.map((i) => [i.id, qRes[i.id]?.result || '', qRes[i.id]?.notes || '']),
    };
  }

  const stats = calcFullScore(fRes);
  const failedItems = stats.failedStds.map((s) => {
    const saved = fRes[getStdKey(s.id)] || {};
    const secName = SECTIONS.find((sec) => sec.id === s.sec)?.name || '';
    const checked = (saved.checkedFindings || []).map((fi) => s.findings[fi]).filter(Boolean);
    return {
      id: s.id,
      risk: s.risk,
      title: s.std,
      section: secName,
      notes: saved.notes || '',
      findings: checked,
      pts: POINTS[s.risk],
    };
  });
  return {
    v: 1,
    mode: 'full',
    info: {
      store: info.store || '',
      manager: info.manager || '',
      assessor: info.assessor || '',
      role: info.role || '',
      date: info.date || '',
      start: info.start || '',
      end: info.end || '',
      shift: '',
      closeGap: info.closeGap || '',
      signName: info.signName || '',
      signDate: info.signDate || '',
    },
    score: stats.score,
    deductions: stats.deductions,
    answered: stats.answered,
    total: stats.total,
    passing: stats.passing,
    critCount: stats.critFails.length,
    majCount: stats.majFails.length,
    minCount: stats.minFails.length,
    failed: failedItems,
  };
}

function renderScoreGaugeSvg(score) {
  const r = 36;
  const c = 2 * Math.PI * r;
  const dash = (Math.max(0, Math.min(100, score)) / 100) * c;
  return `
    <div class="score-gauge">
      <svg viewBox="0 0 88 88" aria-hidden="true">
        <circle cx="44" cy="44" r="${r}" fill="none" stroke="rgba(255,255,255,0.2)" stroke-width="8"/>
        <circle cx="44" cy="44" r="${r}" fill="none" stroke="#FFFFFF" stroke-width="8" stroke-linecap="round"
          stroke-dasharray="${dash.toFixed(1)} ${c.toFixed(1)}"/>
      </svg>
      <div class="score-gauge-num">
        <strong>${score}</strong>
        <span>/ 100</span>
      </div>
    </div>`;
}

function renderSummary() {
  const container = document.getElementById('summary-container');
  if (!container) return;
  container.innerHTML = '';

  // Mode switcher between Quick & Full
  const modeBar = document.createElement('div');
  modeBar.className = 'mode-switch-bar';
  modeBar.innerHTML = `
    <button type="button" class="mode-switch-btn ${summaryViewMode === 'quick' ? 'active' : ''}" data-m="quick">Quick Self-Audit</button>
    <button type="button" class="mode-switch-btn ${summaryViewMode === 'full' ? 'active' : ''}" data-m="full">Full Assessment</button>
  `;
  modeBar.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      summaryViewMode = btn.dataset.m;
      renderSummary();
    });
  });
  container.appendChild(modeBar);

  const snap = buildReportSnapshot(summaryViewMode);
  renderReportContent(container, snap, { isSharedView: false });
}

function renderReportContent(container, snap, { isSharedView = false } = {}) {
  const meta = getScoreMeta(snap.score, snap.critCount);
  const modeLabel = snap.mode === 'quick' ? 'Quick Self-Audit' : 'Full Assessment';

  // Hero Score Card
  const hero = document.createElement('div');
  hero.className = `score-hero ${meta.cls}`;
  hero.innerHTML = `
    ${renderScoreGaugeSvg(snap.score)}
    <div class="score-hero-info">
      <span class="score-status-pill">${esc(meta.label)}</span>
      <h2>${modeLabel}</h2>
      <p>${snap.answered} of ${snap.total} assessed · −${snap.deductions} pts deducted</p>
      ${snap.info.store || snap.info.date ? `<p style="margin-top:4px;opacity:0.92;">${snap.info.store ? 'Store #' + esc(snap.info.store) : ''}${snap.info.shift ? ' · ' + esc(snap.info.shift) + ' Shift' : ''}${snap.info.date ? ' · ' + esc(snap.info.date) : ''}</p>` : ''}
    </div>
  `;
  container.appendChild(hero);

  // Breakdown Card
  const breakdown = document.createElement('div');
  breakdown.className = 'card';
  breakdown.innerHTML = `
    <div class="card-header-dark">
      <span class="card-header-icon">${ICONS.results}</span>
      <span>Score Breakdown</span>
    </div>
    <div class="summary-row">
      <div><div class="summary-row-title">Starting Score</div></div>
      <span class="summary-badge" style="background:var(--pass-bg);color:var(--sb-house);">100 pts</span>
    </div>
    <div class="summary-row">
      <div><div class="summary-row-title">Critical Violations</div><div class="summary-row-meta">${snap.critCount} × 5 pts each</div></div>
      <span class="summary-badge" style="background:var(--crit-bg);color:var(--crit);">−${snap.critCount * 5} pts</span>
    </div>
    <div class="summary-row">
      <div><div class="summary-row-title">Major Violations</div><div class="summary-row-meta">${snap.majCount} × 3 pts each</div></div>
      <span class="summary-badge" style="background:var(--maj-bg);color:var(--maj);">−${snap.majCount * 3} pts</span>
    </div>
    ${snap.mode === 'full' ? `
    <div class="summary-row">
      <div><div class="summary-row-title">Minor Violations</div><div class="summary-row-meta">${snap.minCount} × 1 pt each</div></div>
      <span class="summary-badge" style="background:var(--min-bg);color:var(--min);">−${snap.minCount} pts</span>
    </div>` : ''}
    <div class="summary-row" style="background:var(--sb-surface);">
      <div><div class="summary-row-title" style="font-weight:800;">Final Score</div></div>
      <span class="summary-badge" style="background:${meta.color};color:#fff;font-size:13.5px;">${snap.score} / 100</span>
    </div>
  `;
  container.appendChild(breakdown);

  // Export & Share Grid
  const expGrid = document.createElement('div');
  expGrid.className = 'export-grid';
  expGrid.innerHTML = `
    <button type="button" class="export-action-btn primary" id="rep-download-pdf">${ICONS.download}<span>Download PDF</span></button>
    <button type="button" class="export-action-btn accent" id="rep-print-pdf">${ICONS.printer}<span>Print / View PDF</span></button>
    <button type="button" class="export-action-btn" id="rep-share-link">${ICONS.link}<span>Share Report Link</span></button>
    <button type="button" class="export-action-btn" id="rep-copy-text">${ICONS.copy}<span>Copy Summary</span></button>
  `;
  expGrid.querySelector('#rep-download-pdf').addEventListener('click', () => downloadPdfReport(snap));
  expGrid.querySelector('#rep-print-pdf').addEventListener('click', () => openPrintableReport(snap));
  expGrid.querySelector('#rep-share-link').addEventListener('click', () => shareReportLink(snap));
  expGrid.querySelector('#rep-copy-text').addEventListener('click', () => copyTextSummary(snap));
  container.appendChild(expGrid);

  if (!isSharedView) {
    const autoCfg = getAutoEmailConfig(snap.info.store);
    const actionWrap = document.createElement('div');
    actionWrap.className = 'action-stack';
    actionWrap.style.marginBottom = '14px';
    actionWrap.innerHTML = `
      <button type="button" class="btn-primary" id="rep-complete-clear">
        <span class="btn-icon">${autoCfg ? ICONS.mail : ICONS.checkCircle}</span>
        <span>${autoCfg ? `Submit Audit &amp; Email PDF (${esc(autoCfg.email)})` : 'Submit Audit &amp; Clear Workspace'}</span>
      </button>
      <button type="button" class="btn-secondary" id="rep-email">
        <span class="btn-icon">${ICONS.mail}</span>
        <span>Email Report</span>
      </button>
      <button type="button" class="btn-secondary" id="rep-save-history">
        <span class="btn-icon">${ICONS.save}</span>
        <span>Save ${modeLabel} to History</span>
      </button>
    `;
    actionWrap.querySelector('#rep-email').addEventListener('click', () => emailReport(snap));
    actionWrap.querySelector('#rep-save-history').addEventListener('click', () => saveAuditToHistory(snap.mode));
    actionWrap.querySelector('#rep-complete-clear').addEventListener('click', (e) => submitAndCompleteAudit(snap.mode, e.currentTarget));
    container.appendChild(actionWrap);
  }

  // Findings List
  if (snap.failed.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.style.marginBottom = '14px';
    empty.innerHTML = `
      <div class="empty-state-icon">${ICONS.checkCircle}</div>
      <h3 style="color:var(--sb-house);font-size:16px;margin-bottom:4px;">No Findings Recorded</h3>
      <p>All assessed standards are currently in compliance.</p>
    `;
    container.appendChild(empty);
  } else {
    ['CRITICAL', 'MAJOR', 'MINOR'].forEach((risk) => {
      const rows = snap.failed.filter((f) => f.risk === risk);
      if (!rows.length) return;
      const card = document.createElement('div');
      card.className = 'card';
      const hdrIcon = risk === 'CRITICAL' ? ICONS.critical : risk === 'MAJOR' ? ICONS.major : ICONS.minor;
      card.innerHTML = `
        <div class="risk-header ${risk.toLowerCase()}" style="border-radius:0;">
          <span class="risk-header-left">${hdrIcon}<span>${risk} — ${rows.length} Failed</span></span>
          <span>−${rows.length * POINTS[risk]} pts</span>
        </div>`;
      rows.forEach((f) => {
        const row = document.createElement('div');
        row.className = 'summary-row';
        const findingsHtml = (f.findings || []).map((txt) => `<div style="font-size:11.5px;color:var(--crit);margin-top:3px;">• ${esc(txt)}</div>`).join('');
        row.innerHTML = `
          <div>
            <div class="summary-row-title">${esc(f.id)} — ${esc(f.title)}</div>
            ${f.section ? `<div class="summary-row-meta">${esc(f.section)}</div>` : ''}
            ${findingsHtml}
            ${f.notes ? `<div class="summary-row-meta" style="color:var(--sb-house);font-style:italic;margin-top:4px;">Note: ${esc(f.notes)}</div>` : ''}
          </div>
          <span class="summary-badge" style="background:var(--crit-bg);color:var(--crit);">−${f.pts} pts</span>
        `;
        card.appendChild(row);
      });
      container.appendChild(card);
    });
  }

  // Close the Gap & Sign-off Card (Summary / Shared view)
  if (snap.info.closeGap || snap.info.signName || snap.info.signDate) {
    const gapCard = document.createElement('div');
    gapCard.className = 'card';
    gapCard.innerHTML = `
      <div class="card-header-dark">
        <span class="card-header-icon">${ICONS.note}</span>
        <span>Close the Gap &amp; Sign-Off</span>
      </div>
      <div class="summary-row">
        <div>
          <div class="summary-row-title">Close the Gap Plan</div>
          <div class="summary-row-meta" style="white-space:pre-wrap;color:var(--sb-ink);margin-top:4px;">${snap.info.closeGap ? esc(snap.info.closeGap) : 'No corrective actions noted.'}</div>
        </div>
      </div>
      <div class="summary-row">
        <div><div class="summary-row-title">Manager Sign-Off</div><div class="summary-row-meta">${esc(snap.info.signName || '—')}</div></div>
        <span class="summary-badge" style="background:var(--sb-surface);color:var(--sb-muted);">${esc(snap.info.signDate || '—')}</span>
      </div>
    `;
    container.appendChild(gapCard);
  }
}

function buildTextSummary(snap) {
  const meta = getScoreMeta(snap.score, snap.critCount);
  const modeName = snap.mode === 'quick' ? 'Quick Self-Audit' : 'Full Assessment';
  const lines = [
    `STARBUCKS FOOD SAFETY — ${modeName.toUpperCase()}`,
    `Store: #${snap.info.store || '—'}${snap.info.shift ? ' (' + snap.info.shift + ' Shift)' : ''}`,
    `Date: ${snap.info.date || '—'} | Assessor: ${snap.info.assessor || '—'}${snap.info.role ? ' (' + snap.info.role + ')' : ''}`,
    `Store Manager: ${snap.info.manager || '—'}`,
    `Score: ${snap.score}/100 (${meta.label}) | −${snap.deductions} pts deducted`,
    `Breakdown: Critical ${snap.critCount} (−${snap.critCount * 5}) · Major ${snap.majCount} (−${snap.majCount * 3})${snap.mode === 'full' ? ` · Minor ${snap.minCount} (−${snap.minCount})` : ''}`,
  ];
  if (snap.failed.length) {
    lines.push('', 'FINDINGS:');
    snap.failed.forEach((f) => {
      lines.push(`• [${f.risk}] ${f.id} ${f.title} (−${f.pts} pts)`);
      (f.findings || []).forEach((sub) => lines.push(`   - ${sub}`));
      if (f.notes) lines.push(`   Note: ${f.notes}`);
    });
  } else {
    lines.push('', 'No findings recorded — store in compliance.');
  }
  if (snap.info.closeGap) {
    lines.push('', `CLOSE THE GAP PLAN:\n${snap.info.closeGap}`);
  }
  if (snap.info.signName || snap.info.signDate) {
    lines.push('', `Manager Sign-Off: ${snap.info.signName || '—'} (${snap.info.signDate || '—'})`);
  }
  return lines.join('\n');
}

function getReportShareUrl(snap) {
  // Compact payload without redundant full status array if too long
  const compact = { ...snap };
  delete compact.quickStatuses;
  const encoded = encodeSharePayload(compact);
  const base = window.location.href.split('#')[0];
  return `${base}#r=${encoded}`;
}

async function shareReportLink(snap) {
  const url = getReportShareUrl(snap);
  const title = `Starbucks Food Safety Audit — Store #${snap.info.store || '?'}`;
  const text = `Score: ${snap.score}/100 (${getScoreMeta(snap.score, snap.critCount).label})`;
  if (navigator.share) {
    try {
      await navigator.share({ title, text, url });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  await copyText(url, 'Shareable report link copied!');
}

async function copyTextSummary(snap) {
  await copyText(buildTextSummary(snap), 'Audit summary copied to clipboard!');
}

function emailReport(snap) {
  const subject = `Starbucks Food Safety Audit — Store #${snap.info.store || '?'} — Score ${snap.score}/100`;
  const body = `${buildTextSummary(snap)}\n\nInteractive Report Link:\n${getReportShareUrl(snap)}`;
  window.location.href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

async function copyText(text, successMsg) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    showToast(successMsg);
  } catch {
    showToast('Unable to copy automatically');
  }
}

function openPrintableReport(snap) {
  const meta = getScoreMeta(snap.score, snap.critCount);
  const modeTitle = snap.mode === 'quick' ? 'Quick Self-Audit — Critical & Major Violations' : 'Full Food Safety Assessment — All Sections';

  const findingsTable = snap.failed.length
    ? `<table>
        <thead><tr><th style="width:68px;">ID</th><th style="width:92px;">Severity</th><th>Standard &amp; Findings</th><th style="width:76px;text-align:right;">Points</th></tr></thead>
        <tbody>
          ${snap.failed.map((f) => {
            const sub = (f.findings || []).map((x) => `<div class="sub-finding">• ${esc(x)}</div>`).join('');
            const note = f.notes ? `<div class="sub-note">Note: ${esc(f.notes)}</div>` : '';
            const sec = f.section ? `<div class="sub-sec">${esc(f.section)}</div>` : '';
            return `<tr>
              <td class="mono">${esc(f.id)}</td>
              <td><span class="pill ${f.risk.toLowerCase()}">${esc(f.risk)}</span></td>
              <td><strong>${esc(f.title)}</strong>${sec}${sub}${note}</td>
              <td class="pts">−${f.pts}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>`
    : `<div class="pass-box"><strong>No Findings Recorded</strong><p>All assessed food safety standards are in compliance.</p></div>`;

  const quickChecklistHtml = snap.mode === 'quick' && Array.isArray(snap.quickStatuses)
    ? `<div class="section-hdr">Complete Quick Self-Audit Checklist</div>
       <table>
         <thead><tr><th style="width:68px;">ID</th><th>Standard</th><th style="width:88px;text-align:center;">Result</th></tr></thead>
         <tbody>
           ${QUICK_ITEMS.map((item, idx) => {
             const entry = snap.quickStatuses[idx] || [];
             const res = entry[1] || '';
             const note = entry[2] || '';
             const badge = res === 'PASS' ? '<span class="res pass">PASS</span>'
               : res === 'FAIL' ? '<span class="res fail">FAIL</span>'
               : res === 'NA' ? '<span class="res na">N/A</span>'
               : '<span class="res pending">—</span>';
             return `<tr class="${res === 'FAIL' ? 'row-fail' : ''}">
               <td class="mono">${esc(item.id)}</td>
               <td>${esc(item.label)}${item.hint ? `<div class="sub-sec">${esc(item.hint)}</div>` : ''}${note ? `<div class="sub-note">Note: ${esc(note)}</div>` : ''}</td>
               <td style="text-align:center;">${badge}</td>
             </tr>`;
           }).join('')}
         </tbody>
       </table>`
    : '';

  const reportHtml = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Starbucks Food Safety Report — Store #${esc(snap.info.store || '—')}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif; color: #1E2421; background: #fff; line-height: 1.45; }
  @media print {
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .no-print { display: none !important; }
    @page { margin: 14mm 12mm; }
  }
  .toolbar { background: #F2F0EB; border-bottom: 1px solid #E2DFD7; padding: 12px 16px; display: flex; justify-content: center; gap: 10px; flex-wrap: wrap; }
  .toolbar button { background: #006241; color: #fff; border: none; border-radius: 999px; padding: 10px 22px; font-size: 13px; font-weight: 700; cursor: pointer; }
  .toolbar button.sec { background: #fff; color: #1E3932; border: 1.5px solid #006241; }
  .page { max-width: 820px; margin: 0 auto; padding: 22px; }
  .banner { background: #1E3932; color: #fff; padding: 18px 22px; border-radius: 12px 12px 0 0; display: flex; align-items: center; justify-content: space-between; }
  .banner-left { display: flex; align-items: center; gap: 12px; }
  .banner svg { width: 38px; height: 38px; }
  .banner h1 { font-size: 18px; font-weight: 800; }
  .banner p { font-size: 12px; color: #D4E9E2; }
  .info-grid { display: grid; grid-template-columns: repeat(3, 1fr); border: 1px solid #E2DFD7; border-top: none; border-radius: 0 0 10px 10px; overflow: hidden; margin-bottom: 16px; }
  .cell { padding: 9px 12px; border-right: 1px solid #E2DFD7; border-bottom: 1px solid #E2DFD7; }
  .cell:nth-child(3n) { border-right: none; }
  .cell label { display: block; font-size: 9.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.6px; color: #5C6661; }
  .cell span { font-size: 13px; font-weight: 600; }
  .score-box { background: ${meta.color}; color: #fff; border-radius: 12px; padding: 16px 20px; display: flex; align-items: center; gap: 18px; margin-bottom: 14px; }
  .score-num { font-size: 46px; font-weight: 800; line-height: 1; font-variant-numeric: tabular-nums; }
  .score-box h2 { font-size: 18px; font-weight: 800; }
  .score-box p { font-size: 12.5px; opacity: 0.9; }
  .bd-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 16px; }
  .bd { border: 1px solid #E2DFD7; border-radius: 10px; padding: 10px 12px; text-align: center; background: #FAF9F6; }
  .bd strong { font-size: 22px; display: block; }
  .bd span { font-size: 11px; font-weight: 700; color: #5C6661; }
  .section-hdr { background: #1E3932; color: #fff; font-size: 12px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.7px; padding: 8px 12px; border-radius: 8px 8px 0 0; margin-top: 14px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 14px; border: 1px solid #E2DFD7; }
  th { background: #F2F0EB; font-size: 10px; text-transform: uppercase; letter-spacing: 0.5px; color: #5C6661; padding: 8px 10px; text-align: left; border-bottom: 1px solid #E2DFD7; }
  td { padding: 8px 10px; font-size: 12px; border-bottom: 1px solid #EEECE6; vertical-align: top; }
  tr.row-fail { background: #FFF7F6; }
  .mono { font-weight: 700; color: #006241; white-space: nowrap; }
  .pts { font-weight: 800; color: #C62828; text-align: right; white-space: nowrap; }
  .pill { display: inline-block; font-size: 10px; font-weight: 800; padding: 2px 7px; border-radius: 999px; }
  .pill.critical { background: #FDECEA; color: #C62828; }
  .pill.major { background: #FEF3E6; color: #C86400; }
  .pill.minor { background: #FDF8E4; color: #9A7200; }
  .res { font-size: 10.5px; font-weight: 800; padding: 2px 8px; border-radius: 999px; }
  .res.pass { background: #D4E9E2; color: #1E3932; }
  .res.fail { background: #FDECEA; color: #C62828; }
  .res.na { background: #EFECE6; color: #5C6661; }
  .res.pending { color: #999; }
  .sub-sec { font-size: 11px; color: #5C6661; margin-top: 2px; }
  .sub-finding { font-size: 11px; color: #C62828; margin-top: 2px; }
  .sub-note { font-size: 11px; color: #1E3932; font-style: italic; margin-top: 3px; }
  .pass-box { border: 1.5px solid #00754A; background: #ECF5F1; color: #1E3932; border-radius: 10px; padding: 16px; text-align: center; margin-bottom: 14px; }
  .gap-card { border: 1px solid #E2DFD7; border-radius: 10px; padding: 12px 14px; margin-bottom: 12px; background: #FAF9F6; }
  .gap-card h3 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.6px; color: #1E3932; margin-bottom: 6px; }
  .sign-row { display: grid; grid-template-columns: 2fr 1fr; gap: 12px; border: 1px solid #E2DFD7; border-radius: 10px; padding: 12px 14px; }
  .sign-row label { display: block; font-size: 10px; font-weight: 700; text-transform: uppercase; color: #5C6661; }
  .sign-row span { font-size: 13px; font-weight: 600; }
  .footer { text-align: center; font-size: 10.5px; color: #7C8480; margin-top: 18px; padding-top: 10px; border-top: 1px solid #E2DFD7; }
</style>
</head>
<body>
  <div class="toolbar no-print">
    <button onclick="window.print()">Print / Save as PDF</button>
    <button class="sec" onclick="window.close()">Close</button>
  </div>
  <div class="page">
    <div class="banner">
      <div class="banner-left">
        ${ICONS.sirenShield}
        <div><h1>Starbucks Food Safety</h1><p>${esc(modeTitle)}</p></div>
      </div>
      <div style="text-align:right;font-size:11px;color:#D4E9E2;">Store #${esc(snap.info.store || '—')}<br>${esc(snap.info.date || '')}</div>
    </div>
    <div class="info-grid">
      <div class="cell"><label>Store Number</label><span>${esc(snap.info.store || '—')}</span></div>
      <div class="cell"><label>Store Manager</label><span>${esc(snap.info.manager || '—')}</span></div>
      <div class="cell"><label>Assessor</label><span>${esc([snap.info.assessor, snap.info.role].filter(Boolean).join(' · ') || '—')}</span></div>
      <div class="cell"><label>Date</label><span>${esc(snap.info.date || '—')}</span></div>
      <div class="cell"><label>Time / Shift</label><span>${esc(snap.info.shift || [snap.info.start, snap.info.end].filter(Boolean).join(' – ') || '—')}</span></div>
      <div class="cell"><label>Assessed</label><span>${snap.answered} / ${snap.total}</span></div>
    </div>

    <div class="score-box">
      <div class="score-num">${snap.score}</div>
      <div>
        <h2>${esc(meta.label)}</h2>
        <p>Final Score: ${snap.score} / 100 · −${snap.deductions} points deducted</p>
      </div>
    </div>

    <div class="bd-grid">
      <div class="bd"><strong style="color:#C62828;">${snap.critCount}</strong><span>Critical (−${snap.critCount * 5} pts)</span></div>
      <div class="bd"><strong style="color:#C86400;">${snap.majCount}</strong><span>Major (−${snap.majCount * 3} pts)</span></div>
      <div class="bd"><strong style="color:#00754A;">${snap.mode === 'full' ? snap.minCount : snap.passing}</strong><span>${snap.mode === 'full' ? `Minor (−${snap.minCount} pts)` : 'Passing Items'}</span></div>
    </div>

    <div class="section-hdr">Failed Standards Summary</div>
    ${findingsTable}
    ${quickChecklistHtml}

    <div class="gap-card">
      <h3>Close the Gap Plan</h3>
      <p style="font-size:12.5px;white-space:pre-wrap;">${snap.info.closeGap ? esc(snap.info.closeGap) : 'No corrective actions noted.'}</p>
    </div>
    <div class="sign-row">
      <div><label>Manager Sign-Off</label><span>${esc(snap.info.signName || '—')}</span></div>
      <div><label>Sign-Off Date</label><span>${esc(snap.info.signDate || '—')}</span></div>
    </div>
    <div class="footer">Starbucks Food Safety Self-Assessment · Store Operations Tool</div>
  </div>
</body>
</html>`;

  const w = window.open('', '_blank');
  if (w) {
    w.document.write(reportHtml);
    w.document.close();
  } else {
    // Fallback download if popups are blocked
    const blob = new Blob([reportHtml], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `starbucks-audit-store-${snap.info.store || 'report'}.html`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Report downloaded (popup blocked)');
  }
}

// ── SHARED REPORT SCREEN ─────────────────────────────────────────────────────
function checkSharedHash() {
  const hash = window.location.hash || '';
  if (!hash.startsWith('#r=')) return false;
  try {
    const snap = decodeSharePayload(hash.slice(3));
    if (!snap || typeof snap.score !== 'number') return false;
    const container = document.getElementById('shared-container');
    container.innerHTML = '';

    const banner = document.createElement('div');
    banner.className = 'shared-banner';
    banner.innerHTML = `
      <div>
        <strong>Shared Audit Report</strong>
        <p>Read-only snapshot opened from a shared link.</p>
      </div>
      <button type="button" class="btn-pill-mint" id="shared-open-workspace">New Audit</button>
    `;
    banner.querySelector('#shared-open-workspace').addEventListener('click', () => {
      history.replaceState(null, '', window.location.pathname + window.location.search);
      showScreen('info');
    });
    container.appendChild(banner);

    renderReportContent(container, snap, { isSharedView: true });
    showScreen('shared');
    return true;
  } catch {
    return false;
  }
}

// ── AUDIT HISTORY ────────────────────────────────────────────────────────────
function saveAuditToHistory(mode = auditMode, { silent = false } = {}) {
  const snap = buildReportSnapshot(mode);
  const entry = {
    id: Date.now(),
    savedAt: new Date().toISOString(),
    mode,
    store: storeInfo.store || '',
    manager: storeInfo.manager || '',
    assessor: storeInfo.assessor || '',
    date: storeInfo.date || '',
    shift: mode === 'quick' ? quickShift : '',
    score: snap.score,
    critCount: snap.critCount,
    majCount: snap.majCount,
    minCount: snap.minCount,
    results: mode === 'quick' ? JSON.parse(JSON.stringify(quickResults)) : JSON.parse(JSON.stringify(results)),
    storeInfo: JSON.parse(JSON.stringify(storeInfo)),
  };
  auditHistory.unshift(entry);
  if (auditHistory.length > 100) auditHistory = auditHistory.slice(0, 100);
  saveHistoryStorage();
  if (!silent) showToast('Audit saved to History');
  if (document.getElementById('screen-history')?.classList.contains('active')) {
    renderHistory();
  }
}

function getPdfFilename(snap) {
  const storePart = String(snap.info.store || 'report').replace(/[^a-zA-Z0-9_-]/g, '');
  const datePart = String(snap.info.date || new Date().toISOString().slice(0, 10)).replace(/[^0-9-]/g, '');
  return `Starbucks-Audit-Store-${storePart || 'report'}-${datePart}.pdf`;
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function downloadPdfReport(snap) {
  const meta = getScoreMeta(snap.score, snap.critCount);
  const blob = generateAuditPdfBlob(snap, meta, QUICK_ITEMS);
  const filename = getPdfFilename(snap);
  triggerBlobDownload(blob, filename);
  showToast(`Downloaded ${filename}`);
}

async function fallbackPdfEmailHandoff(pdfBlob, filename, snap, recipientEmail) {
  const meta = getScoreMeta(snap.score, snap.critCount);
  const subject = `Starbucks Food Safety Audit - Store #${snap.info.store} - Score ${snap.score}/100 (${meta.label})`;
  const body = buildTextSummary(snap);

  // Always save the real .pdf file locally so partner has it immediately
  triggerBlobDownload(pdfBlob, filename);

  // Copy recipient address so pasting into Mail/Share sheet takes 1 tap
  await copyText(recipientEmail, `PDF saved! Recipient copied: ${recipientEmail}`);

  const pdfFile = new File([pdfBlob], filename, { type: 'application/pdf' });
  if (navigator.share && navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
    try {
      await navigator.share({
        files: [pdfFile],
        title: subject,
        text: `To: ${recipientEmail}\n\n${body}`,
      });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }

  // Desktop / browsers without file share fallback -> open pre-filled email
  window.location.href = `mailto:${encodeURIComponent(recipientEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(`(Attach downloaded ${filename})\n\n${body}`)}`;
}

async function submitAndCompleteAudit(mode = auditMode, triggerBtn = null) {
  const snap = buildReportSnapshot(mode);
  const hasAnswers = mode === 'quick'
    ? Object.keys(quickResults).length > 0
    : Object.keys(results).length > 0;
  const hasInfo = Object.values(storeInfo).some((v) => String(v || '').trim() !== '');

  if (hasAnswers || hasInfo) {
    saveAuditToHistory(mode, { silent: true });
  }

  const autoCfg = getAutoEmailConfig(snap.info.store);
  let customToast = hasAnswers || hasInfo ? 'Audit saved to History & cleared for next assessment' : 'Workspace cleared';

  if (autoCfg) {
    const meta = getScoreMeta(snap.score, snap.critCount);
    const pdfBlob = generateAuditPdfBlob(snap, meta, QUICK_ITEMS);
    const filename = getPdfFilename(snap);
    const subject = `Starbucks Food Safety Audit - Store #${autoCfg.store} - Score ${snap.score}/100 (${meta.label})`;

    if (autoCfg.webhookUrl) {
      const origHtml = triggerBtn ? triggerBtn.innerHTML : '';
      if (triggerBtn) {
        triggerBtn.disabled = true;
        triggerBtn.textContent = `Sending PDF to ${autoCfg.email}...`;
      }
      try {
        const pdfBase64 = await blobToBase64(pdfBlob);
        const res = await fetch(autoCfg.webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            store: autoCfg.store,
            recipient: autoCfg.email,
            filename,
            subject,
            body: buildTextSummary(snap),
            pdfBase64,
          }),
        });
        const rawText = await res.text();
        let data;
        try {
          data = JSON.parse(rawText);
        } catch {
          throw new Error('Unexpected non-JSON response from webhook');
        }
        if (!res.ok || data.ok !== true) {
          throw new Error(data.error || 'Webhook failed');
        }
        customToast = `PDF emailed automatically to ${autoCfg.email} & workspace cleared!`;
      } catch {
        await fallbackPdfEmailHandoff(pdfBlob, filename, snap, autoCfg.email);
        customToast = `Offline/webhook fallback: PDF saved for ${autoCfg.email} & workspace cleared`;
      } finally {
        if (triggerBtn) {
          triggerBtn.disabled = false;
          triggerBtn.innerHTML = origHtml;
        }
      }
    } else {
      await fallbackPdfEmailHandoff(pdfBlob, filename, snap, autoCfg.email);
      customToast = `PDF generated for ${autoCfg.email} & workspace cleared`;
    }
  }

  completeAndClearAudit(mode, { skipSave: true, toastMessage: customToast });
}

function completeAndClearAudit(mode = auditMode, { skipSave = false, toastMessage = null } = {}) {
  const hasAnswers = mode === 'quick'
    ? Object.keys(quickResults).length > 0
    : Object.keys(results).length > 0;
  const hasInfo = Object.values(storeInfo).some((v) => String(v || '').trim() !== '');

  if (!skipSave && (hasAnswers || hasInfo)) {
    saveAuditToHistory(mode, { silent: true });
  }

  results = {};
  storeInfo = {};
  quickResults = {};
  quickShift = '';
  auditMode = 'quick';
  summaryViewMode = 'quick';
  quickFilter = 'all';
  quickSearch = '';
  itemFilter = 'all';
  itemSearch = '';
  clearActiveAuditStorage();
  syncStoreInfoToInputs();
  selectMode('quick');
  showScreen('info');
  showToast(toastMessage || (hasAnswers || hasInfo ? 'Audit saved to History & cleared for next assessment' : 'Workspace cleared'));
}

function renderHistory() {
  const container = document.getElementById('history-container');
  if (!container) return;
  container.innerHTML = '';

  const filtered = historyFilter === 'all' ? auditHistory : auditHistory.filter((e) => e.mode === historyFilter);

  if (auditHistory.length > 0) {
    const avg = Math.round(auditHistory.reduce((sum, e) => sum + e.score, 0) / auditHistory.length);
    const best = Math.max(...auditHistory.map((e) => e.score));
    const stats = document.createElement('div');
    stats.className = 'stats-grid';
    stats.innerHTML = `
      <div class="stat-tile"><div class="num">${auditHistory.length}</div><div class="lbl">Saved Audits</div></div>
      <div class="stat-tile"><div class="num" style="color:${getScoreMeta(avg, 0).color};">${avg}</div><div class="lbl">Avg Score</div></div>
      <div class="stat-tile"><div class="num" style="color:#00754A;">${best}</div><div class="lbl">Best Score</div></div>
    `;
    container.appendChild(stats);
  }

  const hasActive = Object.keys(quickResults).length > 0 || Object.keys(results).length > 0;
  if (hasActive) {
    const banner = document.createElement('div');
    banner.className = 'save-banner';
    banner.innerHTML = `
      <div class="save-banner-text">Active ${auditMode === 'quick' ? 'Quick Audit' : 'Full Assessment'} in progress.</div>
      <button type="button" class="btn-pill-mint" id="hist-save-active">Save Now</button>
    `;
    banner.querySelector('#hist-save-active').addEventListener('click', () => saveAuditToHistory(auditMode));
    container.appendChild(banner);
  }

  // Filter chips
  const chips = document.createElement('div');
  chips.className = 'filter-chips';
  chips.style.marginBottom = '12px';
  [
    ['all', `All (${auditHistory.length})`],
    ['quick', 'Quick Audit'],
    ['full', 'Full Assessment'],
  ].forEach(([val, lbl]) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `filter-chip ${historyFilter === val ? 'active' : ''}`;
    btn.textContent = lbl;
    btn.addEventListener('click', () => {
      historyFilter = val;
      renderHistory();
    });
    chips.appendChild(btn);
  });
  container.appendChild(chips);

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.style.marginBottom = '14px';
    empty.innerHTML = `
      <div class="empty-state-icon">${ICONS.history}</div>
      <p>${auditHistory.length === 0 ? 'No saved audits yet. Complete an audit and tap Save to History.' : 'No audits match this filter.'}</p>
    `;
    container.appendChild(empty);
  } else {
    filtered.forEach((entry) => {
      const meta = getScoreMeta(entry.score, entry.critCount);
      const dateStr = entry.date || (entry.savedAt ? new Date(entry.savedAt).toLocaleDateString() : '—');
      const card = document.createElement('div');
      card.className = 'history-card';
      card.innerHTML = `
        <div class="history-card-top">
          <div class="history-badge" style="background:${meta.color};">${entry.score}</div>
          <div class="history-info">
            <h4>Store #${esc(entry.store || '?')} · ${esc(dateStr)}${entry.shift ? ' · ' + esc(entry.shift) : ''}</h4>
            <p>${esc(entry.assessor || '—')} · ${entry.mode === 'quick' ? 'Quick Self-Audit' : 'Full Assessment'}</p>
            <div class="history-tags">
              <span class="history-tag" style="background:var(--crit-bg);color:var(--crit);">${entry.critCount} Critical</span>
              <span class="history-tag" style="background:var(--maj-bg);color:var(--maj);">${entry.majCount} Major</span>
              ${entry.mode === 'full' ? `<span class="history-tag" style="background:var(--min-bg);color:var(--min);">${entry.minCount} Minor</span>` : ''}
              <span class="history-tag" style="background:${meta.color}1F;color:${meta.color};">${meta.label}</span>
            </div>
          </div>
        </div>
        <div class="history-actions">
          <button type="button" class="history-btn" data-act="load">${ICONS.note}<span>Open</span></button>
          <button type="button" class="history-btn" data-act="pdf">${ICONS.printer}<span>PDF</span></button>
          <button type="button" class="history-btn" data-act="share">${ICONS.link}<span>Link</span></button>
          <button type="button" class="history-btn" data-act="delete">${ICONS.trash}<span>Delete</span></button>
        </div>
      `;

      const snap = entry.mode === 'quick'
        ? buildReportSnapshot('quick', entry.storeInfo || {}, entry.shift || '', entry.results || {}, {})
        : buildReportSnapshot('full', entry.storeInfo || {}, '', {}, entry.results || {});

      card.querySelector('[data-act="load"]').addEventListener('click', () => {
        storeInfo = JSON.parse(JSON.stringify(entry.storeInfo || {}));
        auditMode = entry.mode;
        summaryViewMode = entry.mode;
        if (entry.mode === 'quick') {
          quickResults = JSON.parse(JSON.stringify(entry.results || {}));
          quickShift = entry.shift || '';
        } else {
          results = JSON.parse(JSON.stringify(entry.results || {}));
        }
        saveState();
        syncStoreInfoToInputs();
        selectMode(auditMode);
        showToast('Loaded audit into workspace');
        showScreen(auditMode === 'quick' ? 'quick' : 'sections');
      });
      card.querySelector('[data-act="pdf"]').addEventListener('click', () => openPrintableReport(snap));
      card.querySelector('[data-act="share"]').addEventListener('click', () => shareReportLink(snap));
      card.querySelector('[data-act="delete"]').addEventListener('click', () => {
        openConfirmModal({
          title: 'Delete Saved Audit?',
          message: `Remove Store #${entry.store || '?'} (${dateStr}) from history? This cannot be undone.`,
          okLabel: 'Delete',
          onConfirm: () => {
            auditHistory = auditHistory.filter((e) => e.id !== entry.id);
            saveHistoryStorage();
            renderHistory();
            showToast('Saved audit deleted');
          },
        });
      });

      container.appendChild(card);
    });
  }

  // History JSON Backup / Restore & Clear
  const backupCard = document.createElement('div');
  backupCard.className = 'card';
  backupCard.style.padding = '14px';
  backupCard.innerHTML = `
    <div class="section-eyebrow" style="margin:0 0 8px;">Backup &amp; Manage History</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
      <button type="button" class="export-action-btn" id="btn-export-json">${ICONS.download}<span>Export Backup</span></button>
      <button type="button" class="export-action-btn" id="btn-import-json">${ICONS.upload}<span>Import Backup</span></button>
    </div>
    ${auditHistory.length > 0 ? `<button type="button" class="btn-danger-outline" id="btn-clear-history" style="margin-top:10px;"><span class="btn-icon">${ICONS.trash}</span><span>Clear All History</span></button>` : ''}
    <input type="file" id="import-json-input" accept="application/json" class="hidden">
  `;
  backupCard.querySelector('#btn-clear-history')?.addEventListener('click', () => {
    openConfirmModal({
      title: 'Clear All Saved History?',
      message: `Delete all ${auditHistory.length} saved audit(s) from browser storage? This cannot be undone.`,
      okLabel: 'Clear History',
      onConfirm: () => {
        auditHistory = [];
        localStorage.removeItem(STORAGE_KEYS.history);
        localStorage.removeItem(STORAGE_KEYS.legacyHistory);
        renderHistory();
        showToast('Saved history cleared');
      },
    });
  });
  backupCard.querySelector('#btn-export-json').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(auditHistory, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sb-food-safety-history-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('History backup downloaded');
  });
  const fileIn = backupCard.querySelector('#import-json-input');
  backupCard.querySelector('#btn-import-json').addEventListener('click', () => fileIn.click());
  fileIn.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!Array.isArray(parsed)) throw new Error('Invalid');
        const existingIds = new Set(auditHistory.map((x) => x.id));
        const merged = [...auditHistory, ...parsed.filter((x) => x && x.id && !existingIds.has(x.id))];
        merged.sort((a, b) => (b.id || 0) - (a.id || 0));
        auditHistory = merged.slice(0, 100);
        saveHistoryStorage();
        renderHistory();
        showToast('History imported & merged');
      } catch {
        showToast('Invalid backup JSON file');
      }
    };
    reader.readAsText(file);
  });
  container.appendChild(backupCard);
}

// ── DOK QUIZ ─────────────────────────────────────────────────────────────────
function openDoK(target) {
  dokTarget = target;
  dokCurrent = 0;
  dokAnswered = [false, false];
  dokPassed = [false, false];
  dokSelected = shuffle(DOK_QUESTIONS).slice(0, 2);
  document.getElementById('dok-overlay')?.classList.add('show');
  renderDokQuestion();
}

function closeDok() {
  document.getElementById('dok-overlay')?.classList.remove('show');
}

function renderDokQuestion() {
  const q = dokSelected[dokCurrent];
  const choices = shuffle([q.correct, ...q.wrong]);
  document.getElementById('dok-progress').innerHTML = [0, 1]
    .map((i) => `<div class="dok-pip ${i < dokCurrent ? 'done' : i === dokCurrent ? 'active' : ''}"></div>`)
    .join('');

  const body = document.getElementById('dok-body');
  body.innerHTML = `
    <div class="dok-question">
      <div class="dok-q-num">Question ${dokCurrent + 1} of 2</div>
      <div class="dok-q-text">${esc(q.q)}</div>
    </div>
    <div class="dok-choices">
      ${choices.map((c, i) => `<button type="button" class="dok-choice" data-idx="${i}">${esc(c)}</button>`).join('')}
    </div>
    <div class="dok-feedback" id="dok-feedback"></div>
    <button type="button" class="btn-primary dok-next-btn" id="dok-next-btn">
      <span>${dokCurrent < 1 ? 'Next Question' : 'See Results'}</span>
      <span class="btn-icon">${ICONS.chevronRight}</span>
    </button>
  `;

  body.querySelectorAll('.dok-choice').forEach((btn, i) => {
    btn.addEventListener('click', () => {
      if (dokAnswered[dokCurrent]) return;
      dokAnswered[dokCurrent] = true;
      const isCorrect = choices[i] === q.correct;
      dokPassed[dokCurrent] = isCorrect;

      body.querySelectorAll('.dok-choice').forEach((b, bi) => {
        b.disabled = true;
        if (bi === i) b.classList.add(isCorrect ? 'correct' : 'wrong');
        if (!isCorrect && choices[bi] === q.correct) b.classList.add('reveal-correct');
      });

      const fb = document.getElementById('dok-feedback');
      fb.className = `dok-feedback show ${isCorrect ? 'pass' : 'fail'}`;
      fb.textContent = isCorrect
        ? 'Correct — demonstrates strong food safety knowledge.'
        : `Incorrect. Correct answer: "${q.correct}"`;

      document.getElementById('dok-next-btn').classList.add('show');
    });
  });

  document.getElementById('dok-next-btn').addEventListener('click', () => {
    if (dokCurrent < 1) {
      dokCurrent = 1;
      renderDokQuestion();
    } else {
      finishDoK();
    }
  });
}

function finishDoK() {
  const passedCount = dokPassed.filter(Boolean).length;
  const allPassed = passedCount === 2;

  if (dokTarget === 'QUICK') {
    quickResults['1.2c'] = {
      ...quickResults['1.2c'],
      result: allPassed ? 'PASS' : 'FAIL',
      notes: `DoK Quiz: ${passedCount}/2 correct`,
    };
  } else {
    const key = getStdKey(dokTarget);
    results[key] = {
      ...results[key],
      result: allPassed ? 'PASS' : 'FAIL',
      notes: `DoK Quiz: ${passedCount}/2 correct`,
    };
  }
  saveState();

  document.getElementById('dok-progress').innerHTML = [0, 1].map(() => '<div class="dok-pip done"></div>').join('');
  const body = document.getElementById('dok-body');
  body.innerHTML = `
    <div class="dok-result">
      <div class="dok-result-badge ${allPassed ? 'pass' : 'fail'}">${allPassed ? ICONS.checkCircle : ICONS.xCircle}</div>
      <h3>${allPassed ? 'Passed!' : 'Needs Coaching'}</h3>
      <p>${passedCount} of 2 questions answered correctly.<br>${allPassed ? 'Partner demonstrates food safety knowledge.' : 'Review food safety standards with partner.'}</p>
      <button type="button" class="btn-primary" id="dok-finish-btn">Done — Back to Audit</button>
    </div>
  `;

  document.getElementById('dok-finish-btn').addEventListener('click', () => {
    closeDok();
    if (dokTarget === 'QUICK') {
      const item = QUICK_ITEMS.find((i) => i.id === '1.2c');
      const oldCard = document.getElementById('qi-1_2c');
      if (item && oldCard) oldCard.replaceWith(buildQuickItemCard(item));
      updateQuickLiveHeader();
    } else {
      const std = getAllStandards().find((s) => s.id === dokTarget);
      const oldCard = document.getElementById(`card-${safeId(dokTarget)}`);
      if (std && oldCard) oldCard.replaceWith(buildStandardCard(std));
      updateItemsLiveHeader();
    }
  });
}

// ── QUICK REFERENCE & SHARE APP SHEETS ───────────────────────────────────────
function renderQuickReferenceSheet() {
  const list = document.getElementById('ref-list');
  if (!list) return;
  list.innerHTML = QUICK_REFERENCE.map((r) => `
    <div class="ref-item">
      <div class="ref-item-top">
        <strong>${esc(r.title)}</strong>
        <span class="ref-val">${esc(r.value)}</span>
      </div>
      <p>${esc(r.detail)}</p>
    </div>
  `).join('');
}

function openShareAppSheet() {
  const body = document.getElementById('share-app-body');
  const appUrl = window.location.href.split('#')[0];
  const isFile = window.location.protocol === 'file:';
  body.innerHTML = `
    <div class="share-tip-box">
      <strong>Share App With Store Partners</strong>
      ${isFile
        ? 'You are opening a local file. Host this folder on Netlify Drop (app.netlify.com/drop) or GitHub Pages for free to get a shareable URL that anyone can open &amp; install.'
        : `Anyone with this link can run audits for free on iPhone, Android, or desktop:<br><code style="word-break:break-all;color:var(--sb-green);font-weight:700;">${esc(appUrl)}</code>`}
    </div>
    <button type="button" class="btn-primary" id="share-app-native">
      <span class="btn-icon">${ICONS.share}</span>
      <span>Share App Link</span>
    </button>
    <button type="button" class="btn-secondary" id="share-app-copy">
      <span class="btn-icon">${ICONS.copy}</span>
      <span>Copy App URL</span>
    </button>
    ${deferredInstallPrompt ? `<button type="button" class="btn-secondary" id="share-app-install">${ICONS.download}<span>Install App to Home Screen</span></button>` : ''}
    <div class="share-tip-box">
      <strong>Install on iPhone / iPad (Safari)</strong>
      Tap the <strong>Share</strong> icon in Safari, then choose <strong>Add to Home Screen</strong>.
    </div>
    <div class="share-tip-box">
      <strong>Install on Android (Chrome)</strong>
      Tap the browser menu (<strong>⋮</strong>) and choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.
    </div>
  `;

  body.querySelector('#share-app-native').addEventListener('click', async () => {
    if (navigator.share && !isFile) {
      try {
        await navigator.share({
          title: 'Starbucks Food Safety Self-Audit',
          text: 'Free store food safety self-audit & DoK quiz tool',
          url: appUrl,
        });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    copyText(appUrl, 'App URL copied!');
  });
  body.querySelector('#share-app-copy').addEventListener('click', () => copyText(appUrl, 'App URL copied!'));
  body.querySelector('#share-app-install')?.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    document.getElementById('share-app-overlay').classList.remove('show');
  });

  document.getElementById('share-app-overlay').classList.add('show');
}

function openWebhookSetupSheet() {
  const body = document.getElementById('webhook-modal-body');
  const current = localStorage.getItem(STORAGE_KEYS.webhook82732) || '';
  const builtin = STORE_EMAIL_RULES['82732']?.webhookUrl || '';

  body.innerHTML = `
    <div class="share-tip-box">
      <strong>How Store #82732 Auto-Email Works</strong>
      When Store Number is <strong>82732</strong> and a partner taps <strong>Submit Audit &amp; Email PDF</strong>:
      <br>1. A real binary <code>.pdf</code> report is generated automatically.
      <br>2. If a Google Apps Script Web App URL is set below, it emails the PDF silently in the background to <strong>us1699727@starbucks.com</strong>.
      <br>3. If no webhook URL is set (or offline), it downloads the PDF and launches Mail/Share addressed to <strong>us1699727@starbucks.com</strong>.
    </div>
    <div class="card" style="margin-bottom:0;">
      <div class="field" style="border-bottom:none;">
        <label for="webhook-url-input">Google Apps Script Web App URL</label>
        <input id="webhook-url-input" type="url" placeholder="https://script.google.com/macros/s/.../exec" value="${esc(current || builtin)}">
      </div>
    </div>
    <button type="button" class="btn-primary" id="btn-save-webhook">Save Webhook URL</button>
    <button type="button" class="btn-secondary" id="btn-test-webhook">Test Webhook Connection</button>
    <div class="share-tip-box">
      <strong>One-Time Setup (Free Google Apps Script)</strong>
      Copy <code>gas/Code.gs</code> from your GitHub repo into <a href="https://script.google.com" target="_blank" rel="noopener" style="color:var(--sb-green);font-weight:700;">script.google.com</a>, deploy as a <strong>Web app</strong> (Execute as: Me, Access: Anyone), and paste the <code>/exec</code> URL above.
    </div>
  `;

  const input = body.querySelector('#webhook-url-input');
  body.querySelector('#btn-save-webhook').addEventListener('click', () => {
    const val = input.value.trim();
    if (val) localStorage.setItem(STORAGE_KEYS.webhook82732, val);
    else localStorage.removeItem(STORAGE_KEYS.webhook82732);
    updateHeaderSub();
    document.getElementById('webhook-overlay').classList.remove('show');
    showToast(val ? 'Store #82732 webhook saved!' : 'Webhook cleared (using Mail/Share fallback)');
  });

  body.querySelector('#btn-test-webhook').addEventListener('click', async () => {
    const val = input.value.trim();
    if (!val) {
      showToast('Paste a Google Apps Script /exec URL first');
      return;
    }
    try {
      const r = await fetch(val);
      const data = await r.json().catch(() => ({}));
      if (r.ok && data.status === 'ok') showToast('Webhook connected (Store #82732 ready)!');
      else showToast('Responded, check Code.gs deployment');
    } catch {
      showToast('Could not reach webhook URL');
    }
  });

  document.getElementById('webhook-overlay').classList.add('show');
}

// ── CONFIRM MODAL & RESET ────────────────────────────────────────────────────
function openConfirmModal({ title, message, okLabel, onConfirm }) {
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-message').textContent = message;
  document.getElementById('confirm-ok').textContent = okLabel || 'Confirm';
  confirmCallback = onConfirm;
  document.getElementById('confirm-modal').classList.add('show');
}

function closeConfirmModal() {
  document.getElementById('confirm-modal').classList.remove('show');
  confirmCallback = null;
}

function confirmReset() {
  results = {};
  storeInfo = {};
  quickResults = {};
  quickShift = '';
  auditMode = 'quick';
  summaryViewMode = 'quick';
  clearActiveAuditStorage();
  syncStoreInfoToInputs();
  selectMode('quick');
  showScreen('info');
  showToast('Active audit cleared');
}

// ── PWA INSTALL & SERVICE WORKER ─────────────────────────────────────────────
function setupPwa() {
  if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    const banner = document.getElementById('install-banner');
    if (banner && !localStorage.getItem('sb_install_dismissed')) {
      banner.classList.remove('hidden');
    }
  });

  document.getElementById('btn-install-pwa')?.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    document.getElementById('install-banner')?.classList.add('hidden');
  });

  document.getElementById('btn-dismiss-install')?.addEventListener('click', () => {
    localStorage.setItem('sb_install_dismissed', '1');
    document.getElementById('install-banner')?.classList.add('hidden');
  });
}

// ── INIT ─────────────────────────────────────────────────────────────────────
function init() {
  // Always start with clean active audit storage on each site visit while keeping saved History
  loadState({ clearActive: true });
  hydrateStaticIcons();
  renderQuickReferenceSheet();
  bindInfoInputs();
  bindBottomNav();
  syncStoreInfoToInputs();
  selectMode(auditMode);

  // Header & Sheet bindings
  document.getElementById('btn-ref')?.addEventListener('click', () => document.getElementById('ref-overlay').classList.add('show'));
  document.getElementById('ref-close-btn')?.addEventListener('click', () => document.getElementById('ref-overlay').classList.remove('show'));
  document.getElementById('ref-overlay')?.addEventListener('click', (e) => {
    if (e.target.id === 'ref-overlay') e.target.classList.remove('show');
  });

  document.getElementById('btn-share-app')?.addEventListener('click', openShareAppSheet);
  document.getElementById('share-app-close')?.addEventListener('click', () => document.getElementById('share-app-overlay').classList.remove('show'));
  document.getElementById('share-app-overlay')?.addEventListener('click', (e) => {
    if (e.target.id === 'share-app-overlay') e.target.classList.remove('show');
  });

  document.getElementById('btn-setup-webhook')?.addEventListener('click', openWebhookSetupSheet);
  document.getElementById('webhook-close-btn')?.addEventListener('click', () => document.getElementById('webhook-overlay').classList.remove('show'));
  document.getElementById('webhook-overlay')?.addEventListener('click', (e) => {
    if (e.target.id === 'webhook-overlay') e.target.classList.remove('show');
  });

  document.getElementById('dok-close-btn')?.addEventListener('click', closeDok);
  document.getElementById('dok-overlay')?.addEventListener('click', (e) => {
    if (e.target.id === 'dok-overlay') closeDok();
  });

  document.getElementById('confirm-cancel')?.addEventListener('click', closeConfirmModal);
  document.getElementById('confirm-ok')?.addEventListener('click', () => {
    const cb = confirmCallback;
    closeConfirmModal();
    if (cb) cb();
  });
  document.getElementById('confirm-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'confirm-modal') closeConfirmModal();
  });

  window.addEventListener('hashchange', checkSharedHash);

  setupPwa();

  window.__sbApp = {
    goHome: () => {
      if (window.location.hash.startsWith('#r=')) {
        history.replaceState(null, '', window.location.pathname + window.location.search);
      }
      showScreen('info');
    },
  };

  if (!checkSharedHash()) {
    showScreen('info');
  }
}

init();
