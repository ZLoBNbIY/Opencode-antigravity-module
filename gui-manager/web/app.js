// AI HUB - Frosted Glass Web Frontend Controller
let appState = {
  accounts: [],
  activeIndex: 0,
  openaiAccounts: [],
  claudeAccounts: [],
  routes: {},
  config: {},
  opencodeRunning: false,
  diagnostics: {}
};

// ============================================================================
// TAB NAVIGATION
// ============================================================================
let activeTab = 'dashboard';
let lastStateUpdatedAt = null;
const providerSettings = {
  google:{key:'antigravity',id:'google'}, openai:{key:'openai',id:'openai'},
  claude:{key:'claude',id:'claude-pro'}, xpiki:{key:'xpiki',id:'xpiki'},
  deepseek:{key:'deepseek',id:'deepseek-account'},
  openrouter:{key:'openrouter',id:'openrouter-free'},
  tokenlavka:{key:'tokenlavka',id:'tokenlavka'}, nvidia:{key:'nvidia',id:'nvidia-nim'}
};
function providerEnabled(tab) {
  const item = providerSettings[tab];
  return !item || appState.config?.providers_visibility?.[item.key] !== false;
}
function applyProviderVisibility() {
  const nav = [...document.querySelectorAll('.nav-item')];
  const focused = nav.find(el => el === document.activeElement);
  nav.forEach(el => { el.style.display = providerEnabled(el.dataset.tab) ? '' : 'none'; });
  document.querySelectorAll('[data-provider-card]').forEach(el => { el.style.display = providerEnabled(el.dataset.providerCard) ? '' : 'none'; });
  if (!providerEnabled(activeTab)) switchTab('dashboard');
  if (focused && !providerEnabled(focused.dataset.tab)) nav.find(el => el.dataset.tab === activeTab)?.focus();
}

function switchTab(tabId) {
  if (tabId === 'system') tabId = 'settings';
  if (!document.getElementById(`view-${tabId}`)) return;
  if (!providerEnabled(tabId)) tabId = 'dashboard';
  const changed = activeTab !== tabId;
  const focusWasInView = changed && document.getElementById(`view-${activeTab}`)?.contains?.(document.activeElement);
  activeTab = tabId;
  document.querySelectorAll('.nav-item').forEach(el => {
    const selected = el.dataset.tab === tabId;
    el.classList.toggle('active', selected);
    el.setAttribute('aria-current', selected ? 'page' : 'false');
    if (selected && focusWasInView) el.focus();
  });
  document.querySelectorAll('.view-tab').forEach(el => {
    el.style.display = (el.id === `view-${tabId}`) ? 'block' : 'none';
  });
  if (changed) document.getElementById('main-scroll').scrollTop = 0;
  if (changed && tabId === 'settings') {
    void refreshOpenCodePatchStatuses();
    void refreshStorageStats();
  }
  if (changed && tabId === 'google') void refreshOpenCodePatchStatuses();
  if (changed && tabId === 'nvidia') {
    nvidiaAutoLoadAttempted = false;
    maybeAutoLoadNvidiaCatalog();
  }
}

function handleSidebarKey(event) {
  const item = event.target.closest('.nav-item');
  if (!item) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    if (!event.repeat) switchTab(item.dataset.tab);
    return;
  }
  const steps = {ArrowUp:-1, ArrowDown:1};
  if (!(event.key in steps) && !['Home', 'End'].includes(event.key)) return;
  const visible = [...document.querySelectorAll('.nav-item')].filter(el => providerEnabled(el.dataset.tab));
  const index = visible.indexOf(item);
  if (index < 0) return;
  event.preventDefault();
  visible[event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1
    : (index + steps[event.key] + visible.length) % visible.length].focus();
}

function showDiagnostics(tab) {
  switchTab('diagnostics');
  const details = document.getElementById(`diag-details-${tab}`);
  if (details) details.open = true;
  document.getElementById(`diagnostics-${tab}`)?.scrollIntoView({behavior:'smooth', block:'start'});
}
async function runAllDiagnostics() {
  await Promise.all(Object.keys(providerTabs).filter(providerEnabled).map(tab => runDiagnostics(tab)));
}

// ============================================================================
// TOAST NOTIFICATIONS
// ============================================================================
function showToast(msg) {
  const container = document.getElementById('toasts');
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = msg;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// ============================================================================
// DATA FETCHING & RENDERING
// ============================================================================
let stateRefreshing = null;
let stateRefreshQueued = null;
let lastOpenAiNotice = null;
let networkFormInitialized = false;
let nvidiaAutoLoadAttempted = false;

function html(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
}

function refreshState() {
  if (!window.pywebview?.api?.get_state) return Promise.resolve();
  if (stateRefreshing) {
    // A mutation may have completed after the active request took its snapshot.
    // Everyone arriving during this fetch waits for the same follow-up fetch.
    if (!stateRefreshQueued) {
      let resolve;
      const promise = new Promise(done => { resolve = done; });
      stateRefreshQueued = {promise, resolve};
    }
    return stateRefreshQueued.promise;
  }
  stateRefreshing = Promise.resolve().then(fetchAndRenderState).finally(() => {
    stateRefreshing = null;
    const next = stateRefreshQueued;
    stateRefreshQueued = null;
    if (next) refreshState().then(next.resolve);
  });
  return stateRefreshing;
}

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

const renderedMarkup = new WeakMap();
function setMarkup(element, markup) {
  if (renderedMarkup.get(element) === markup) return false;
  const focused = document.activeElement;
  const focusKey = element.contains?.(focused) && focused?.dataset.focusKey;
  element.innerHTML = markup;
  renderedMarkup.set(element, markup);
  if (focusKey) [...element.querySelectorAll('[data-focus-key]')].find(el => el.dataset.focusKey === focusKey)?.focus();
  return true;
}

function syncListControlProperties(oldEl, newEl) {
  if (typeof oldEl.querySelectorAll !== 'function' || typeof newEl.querySelectorAll !== 'function') {
    return true;
  }
  const oldControls = oldEl.querySelectorAll('input, select, textarea, button');
  const newControls = newEl.querySelectorAll('input, select, textarea, button');
  if (oldControls.length !== newControls.length) return false;
  for (let i = 0; i < oldControls.length; i++) {
    const oldCtrl = oldControls[i];
    const newCtrl = newControls[i];
    if (oldCtrl.tagName !== newCtrl.tagName || oldCtrl.type !== newCtrl.type) return false;
    if (oldCtrl.type === 'checkbox' || oldCtrl.type === 'radio') {
      if (oldCtrl.checked !== newCtrl.checked) oldCtrl.checked = newCtrl.checked;
    } else if ('value' in newCtrl && oldCtrl.value !== newCtrl.value && oldCtrl !== document.activeElement) {
      oldCtrl.value = newCtrl.value;
    }
    if (oldCtrl.disabled !== newCtrl.disabled) oldCtrl.disabled = newCtrl.disabled;
  }
  return true;
}

// Never detach unchanged children on a poll. If a changed card contained
// focus, restore the same action (or another action when it disappeared).
const renderedLists = new WeakMap();
function renderList(container, rows, empty = '') {
  let oldRows = renderedLists.get(container);
  if (!rows.length) {
    renderedLists.delete(container);
    setMarkup(container, empty);
    return;
  }
  if (!oldRows) {
    container.innerHTML = '';
    renderedMarkup.delete(container);
    oldRows = new Map();
  }
  const focused = document.activeElement;
  let restore;
  const next = new Map(rows.map(([key, element]) => {
    const old = oldRows.get(key);
    if (!old) return [key, element];
    if (old.className === element.className && old.innerHTML === element.innerHTML && syncListControlProperties(old, element)) {
      return [key, old];
    }
    if (old === focused || old.contains?.(focused)) {
      const action = focused.dataset.action;
      restore = () => (old === focused ? element :
        [...element.querySelectorAll('button:not(:disabled), input:not(:disabled)')]
          .find(el => el.dataset.action === action) || element.querySelector('button:not(:disabled), input:not(:disabled)'))?.focus();
    }
    return [key, element];
  }));
  for (const [key, old] of oldRows) if (next.get(key) !== old) old.remove();
  [...next.values()].forEach((element, index) => {
    const current = container.children[index];
    if (!current) container.appendChild(element);
    else if (current !== element) container.insertBefore(element, current);
  });
  if (restore) restore();
  else if (focused && document.activeElement !== focused && container.contains?.(focused)) focused.focus();
  renderedLists.set(container, next);
}

async function fetchAndRenderState() {
  const statusLeft = document.getElementById('status-left');
  try {
    const data = await window.pywebview.api.get_state();
    if (!data) throw new Error('Нет данных от Hub');
    appState = data;
    lastStateUpdatedAt = Date.now();
    if (data.openaiNotice && data.openaiNotice !== lastOpenAiNotice) {
      showToast(data.openaiNotice);
    }
    lastOpenAiNotice = data.openaiNotice;
    if (statusLeft) setText(statusLeft, 'Готов к работе');
    renderAll();
    void refreshEnabledDiagnostics();
    void refreshDnsChecks();
    void refreshProxyChecks();
  } catch (e) {
    console.error("Failed to refresh state:", e);
    if (statusLeft) setText(statusLeft, 'Ошибка загрузки: ' + e);
  }
}

function renderAll() {
  renderSidebar();
  renderStatusbar();
  renderNetworkTab();
  renderGoogleTab();
  renderOpenAiTab();
  renderClaudeTab();
  renderSettingsTab();
  renderXpikiTab();
  renderDeepSeekTab();
  renderOpenRouterState();
  renderNvidiaState();
  renderTokenLavkaState();
  renderActiveAccounts();
  renderProviderDiagnostics();
  applyProviderVisibility();
}

function renderStatusbar() {
  const verEl = document.getElementById('status-version');
  if (verEl && appState.appVersion) {
    verEl.textContent = appState.appVersion;
  }
}

// --- Sidebar ---
function renderSidebar() {
  const opencodeBadge = document.getElementById('sidebar-opencode-status');
  if (opencodeBadge) {
    if (appState.opencodeRunning) {
      setMarkup(opencodeBadge, `<span class="dot" style="color:var(--accent-emerald);"></span><span>OpenCode: Окно открыто</span>`);
      opencodeBadge.style.color = "var(--accent-emerald)";
      opencodeBadge.style.background = "rgba(66, 214, 160, 0.10)";
    } else {
      setMarkup(opencodeBadge, `<span class="dot" style="color:var(--accent-red);"></span><span>OpenCode: Остановлен</span>`);
      opencodeBadge.style.color = "var(--accent-red)";
      opencodeBadge.style.background = "rgba(248, 113, 113, 0.10)";
    }
  }
  const activeAccount = accounts => (accounts || []).find(account => account.is_active === true);
  const providers = appState.providers || {};
  const connected = {
    google: !!activeAccount(appState.accounts),
    openai: !!activeAccount(appState.openaiAccounts),
    claude: !!activeAccount(appState.claudeAccounts),
    xpiki: !!providers.xpiki?.connected,
    deepseek: !!providers.deepseek?.connected,
    openrouter: !!providers.openrouter?.connected,
    tokenlavka: !!providers.tokenlavka?.connected,
    nvidia: !!providers.nvidia?.connected,
  };
  for (const [tab, isConnected] of Object.entries(connected)) {
    const dot = document.getElementById(`nav-status-${tab}`);
    if (!dot) continue;
    dot.className = `connection-indicator ${isConnected ? 'ok' : 'idle'}`;
    dot.setAttribute('aria-label', isConnected ? `${tab}: подключён` : `${tab}: не подключён`);
    dot.title = isConnected ? 'Подключён' : 'Не подключён';
  }
}

// --- Network Tab (Variant 3) ---
const routeNames = {default:'По настройкам Hub', direct:'Напрямую', dns:'DNS Hub', vless:'VLESS', proxy:'Внешний прокси'};
function autoRouteState(provider) {
  return appState.network?.autoRoutes?.[provider] || {selected:null, status:'pending', rows:[]};
}
function routeLabel(mode, provider = 'google') {
  if (!mode || mode === 'default' || mode === 'auto') {
    const state = autoRouteState(provider);
    return state.selected ? `Авто → ${routeNames[state.selected]}` : state.status === 'not-configured' ? 'Авто: нет маршрутов' : state.running ? 'Авто: проверка…' : state.status === 'unavailable' ? 'Авто: нет связи' : 'Авто: выбрать лучший';
  }
  return routeNames[mode] || mode;
}
function routeDescription(mode, provider = 'google') {
  const automatic = !mode || ['default','auto'].includes(mode);
  const state = autoRouteState(provider);
  if (automatic && !state.selected) return state.status === 'not-configured' ? 'Для Auto настройте VLESS, DNS или HTTP-прокси. Прямое подключение исключено.' : state.status === 'unavailable' ? 'Ни один настроенный маршрут не прошёл проверку HTTPS.' : 'Auto сравнивает настроенные маршруты по HTTPS-доступности и задержке…';
  const selected = automatic ? state.selected : mode;
  const cfg = appState.config || {};
  let detail = routeNames[selected] || selected;
  if (selected === 'dns') {
    const protocol = cfg.dns_mode || 'system';
    const server = protocol === 'standard' ? (cfg.custom_dns || ['143.20.64.55']).join(', ')
      : protocol === 'dot' ? cfg.dot_host : protocol === 'doh' ? cfg.doh_url : 'DNS операционной системы';
    detail += ` · ${dnsModeLabels[protocol]} · ${server || 'сервер не указан'}`;
  }
  if (selected === 'vless' && !appState.network?.vlessRunning) detail += ' · туннель остановлен';
  const measurement = state.rows?.find(row => row.mode === selected);
  return `${automatic ? 'Auto выбрал' : 'Используется'}: ${detail}${automatic && measurement?.latency_ms != null ? ` · HTTPS ${measurement.latency_ms} мс` : ''}`;
}
function renderAutoComparison(provider, tab) {
  const state = autoRouteState(provider);
  const automatic = ['default','auto'].includes(appState.routes?.[provider] || 'default');
  const container = document.getElementById(`auto-routes-${tab}`);
  const rows = (state.rows || []).map(row => {
    const div = document.createElement('div');
    div.className = 'auto-route-row';
    div.innerHTML = `<span>${html(routeNames[row.mode])}</span><span class="${row.available ? 'status-good' : 'quota-unknown'}">${row.available ? `${html(row.passed)}/${html(row.total)} · ${html(row.latency_ms ?? '—')} мс` : 'Недоступен'}</span>${state.selected === row.mode ? `<strong>${automatic ? 'Выбран Auto' : 'Рекомендуется'}</strong>` : ''}`;
    return [row.mode, div];
  });
  renderList(container, rows, state.status === 'not-configured' ? 'Нет настроенных маршрутов для сравнения' : state.running ? 'Проверяем HTTPS без API-ключей…' : 'Нажмите «Сравнить маршруты» или выберите Auto');
  const button = document.getElementById(`auto-check-${tab}`);
  button.disabled = !!state.running;
  button.textContent = state.running ? 'Сравнение…' : 'Сравнить маршруты';
}
async function refreshAutoRoutes(tab) {
  try {
    await window.pywebview.api.refresh_auto_routes(providerTabs[tab]);
    await refreshState();
    setTimeout(refreshState, 2000);
  } catch (e) { showToast(`Ошибка Auto: ${e}`); }
}

function renderNetworkTab() {
  const routes = appState.routes || {};
  for (const provider of ['google', 'claude', 'openai', 'xpiki', 'deepseek', 'openrouter', 'tokenlavka', 'nvidia']) {
    const key = provider === 'claude' ? 'claude-pro' : provider === 'openrouter' ? 'openrouter-free' : provider === 'deepseek' ? 'deepseek-account' : provider === 'nvidia' ? 'nvidia-nim' : provider;
    const options = ['auto', 'dns', 'vless', 'direct', 'proxy'];
    // "default" is the legacy storage value for Auto. Show and save it as
    // "auto" so the control, the tooltip and the config file agree.
    const isAuto = ['default', 'auto'].includes(routes[key] || 'default');
    const mode = isAuto ? 'auto' : routes[key];
    updateSegmentedGroup(`seg-group-${provider}`, mode,
      options.map(val => ({val, label:routeLabel(val, key)})));
    document.getElementById(`card-route-${provider}`).textContent = routeDescription(mode, key);
    const autoBtn = document.getElementById(`seg-group-${provider}`)?.children[0];
    if (autoBtn) autoBtn.title = 'Авто: сравнить VLESS, DNS и HTTP-прокси по HTTPS и выбрать лучший. ' +
      (isAuto && autoRouteState(key).selected ? `Сейчас выбран: ${routeNames[autoRouteState(key).selected]}.` : '');
    renderAutoComparison(key, provider);
  }
  document.getElementById('hub-auto-route').textContent = 'Auto проверяет HTTPS без API-ключей, выбирает маршрут с наибольшей доступностью и наименьшей задержкой. Прямое подключение в сравнении не участвует.';
  renderVlessPool();
  const net = appState.network || {};
  const badge = document.getElementById('vless-status');
  badge.textContent = net.vlessRunning ? '● Туннель запущен' : '● Остановлен';
  badge.className = `badge-pill ${net.vlessRunning ? 'badge-available' : 'badge-pool'}`;
  const coreRow = document.getElementById('vless-core-row');
  if (coreRow) {
    for (const [index, kind] of ['sing-box', 'xray'].entries()) {
      const core = net.cores?.[kind] || {};
      const btn = segmentButton(coreRow, index, kind, kind === 'xray' ? 'Xray' : 'Sing-box', !!core.selected);
      btn.title = core.selected ? 'Активное ядро'
        : core.installed ? 'Выбрать это ядро' : 'Ядро не установлено — нажмите, чтобы скачать';
      btn.onclick = () => selectVlessCore(kind, !!core.installed);
    }
  }
  const proxyPool = appState.config?.proxy_pool || (appState.config?.proxy ? [appState.config.proxy] : []);
  const proxyConfigured = proxyPool.length > 0;
  document.getElementById('http-proxy-indicator').className = `connection-indicator ${proxyConfigured ? 'ok' : 'idle'}`;
  document.getElementById('http-proxy-indicator').setAttribute('aria-label', proxyConfigured ? 'Прокси настроен' : 'Прокси не задан');
  document.getElementById('http-proxy-status').textContent = proxyConfigured
    ? `В пуле: ${proxyPool.length} узлов. Основной отмечен в списке. Failover ${appState.config?.proxy_failover === false ? 'выключен' : 'включён'}.`
    : 'Прокси не настроены';
  renderProxyPool();
  if (!networkFormInitialized) fillNetworkForm();
  const cfg = appState.config || {};
  // Show which pool config is active and which country/IP it currently exits from.
  const activePool = Array.isArray(cfg.vless_pool) ? cfg.vless_pool : [];
  const activeEntry = activePool.find(entry => entry.id === cfg.vless_url);
  const summary = document.getElementById('vless-active-summary');
  if (summary) {
    if (activeEntry) {
      const geoParts = [];
      if (activeEntry.country) geoParts.push(`${countryFlag(activeEntry.country)} ${activeEntry.country}`);
      if (activeEntry.ip) geoParts.push(activeEntry.ip);
      const geo = geoParts.length ? ` · ${geoParts.join(' · ')}` : '';
      summary.textContent = `Активный конфиг: ${activeEntry.label || 'без названия'}${geo}`;
    } else {
      summary.textContent = 'Активный конфиг: не выбран';
    }
  }
  const mode = cfg.dns_mode || 'system';
  const resolver = mode === 'standard' ? (cfg.custom_dns || ['143.20.64.55','31.58.216.201']).join(', ')
    : mode === 'dot' ? cfg.dot_host : mode === 'doh' ? cfg.doh_url : 'DNS операционной системы';
  document.getElementById('dns-active-summary').textContent = `Применяется сейчас: ${dnsModeLabels[mode]} · ${resolver || 'не задан'}.`;
  renderDnsStatus();

}

function fillNetworkForm() {
  const cfg = appState.config || {};
  const values = {'dns-mode':cfg.dns_mode || 'system', 'dns-primary':(cfg.custom_dns || ['143.20.64.55'])[0] || '',
    'dns-secondary':(cfg.custom_dns || ['143.20.64.55','31.58.216.201'])[1] || '',
    'dns-dot':cfg.dot_host || 'dns.bezmezhau.com', 'dns-doh':cfg.doh_url || 'https://dns.bezmezhau.com/dns-query',
    'network-proxy': ''};
  for (const [id, value] of Object.entries(values)) document.getElementById(id).value = value;
  document.getElementById('vless-kill-switch').checked = cfg.vless_kill_switch !== false;
  if (document.getElementById('switch-proxy-failover')) {
    document.getElementById('switch-proxy-failover').checked = cfg.proxy_failover !== false;
  }
  const mode = cfg.dns_mode || 'system';
  const standard = cfg.custom_dns || [];
  const presets = dnsPresets();
  let selectedPreset = 'custom';
  const matched = presets.findIndex(p => mode === 'standard'
    ? JSON.stringify(p.standard || []) === JSON.stringify(standard)
    : mode === 'dot' ? p.dot === cfg.dot_host : mode === 'doh' ? p.doh === cfg.doh_url : false);
  if (matched >= 0) selectedPreset = String(matched);
  renderDnsPresetOptions(selectedPreset);
  networkFormInitialized = true;
  updateDnsFields();
}

const proxyChecks = new Map();
const proxyPending = new Set();
let proxyAutoTimer = null;

function scheduleProxyChecks() {
  if (!window.pywebview?.api) return;
  if (proxyAutoTimer !== null) clearTimeout(proxyAutoTimer);
  proxyAutoTimer = setTimeout(() => { proxyAutoTimer = null; void refreshProxyChecks(); }, 800);
}

async function refreshProxyChecks(force = false) {
  if (!window.pywebview?.api?.test_proxy) return;
  const pool = (appState.config?.proxy_pool || (appState.config?.proxy ? [appState.config.proxy] : [])).filter(Boolean);
  if (!pool.length) return;

  const now = Date.now();
  const due = pool.filter(url => {
    const cached = proxyChecks.get(url);
    return proxyPending.has(url) || force || !cached?.checkedAt || now - cached.checkedAt >= 60000;
  });
  if (!due.length) return;

  await Promise.all(due.map(async url => {
    if (proxyPending.has(url)) return;
    proxyPending.add(url);
    try {
      const res = await window.pywebview.api.test_proxy(url);
      proxyChecks.set(url, { ...res, checkedAt: Date.now() });
    } catch (e) {
      proxyChecks.set(url, { ok: false, message: String(e), checkedAt: Date.now() });
    } finally {
      proxyPending.delete(url);
    }
  }));

  renderProxyPool();
  renderDashboard();
}

function dashboardProxyStatus() {
  const pool = (appState.config?.proxy_pool || (appState.config?.proxy ? [appState.config.proxy] : [])).filter(Boolean);
  if (!pool.length) {
    return { status: 'none', label: 'Не настроен', badge: 'badge-pool' };
  }
  const activeProxy = appState.config?.proxy || pool[0];
  const check = proxyChecks.get(activeProxy);
  if (!check) {
    return { status: 'checking', label: 'Проверка…', badge: 'badge-checking' };
  }
  if (check.ok) {
    const lat = check.latency_ms != null ? ` (${check.latency_ms} мс)` : '';
    return { status: 'ok', label: `Доступен${lat}`, badge: 'badge-available' };
  }
  return { status: 'error', label: 'Ошибка', badge: 'badge-error' };
}

function proxyLabel(id) {
  const saved = appState.config?.proxy_labels?.[id];
  if (saved) return saved;
  // Older state may still contain a URL; never render its userinfo or path.
  try { return new URL(id).host || 'Прокси'; } catch { return 'Прокси'; }
}

function updateProxyState(result) {
  for (const key of ['proxy_pool', 'proxy', 'proxy_labels']) appState.config[key] = result[key];
  renderProxyPool();
  renderDashboard();
  scheduleProxyChecks();
}

function renderProxyPool() {
  const container = document.getElementById('proxy-pool-container');
  if (!container) return;
  const pool = (appState.config?.proxy_pool || (appState.config?.proxy ? [appState.config.proxy] : [])).filter(Boolean);
  const rows = pool.map((proxyUrl, idx) => {
    const check = proxyChecks.get(proxyUrl);
    const statusText = check ? (check.ok ? `● ${check.latency_ms} мс` : '● Ошибка') : '● Проверка…';
    const statusClass = check ? (check.ok ? 'badge-available' : 'badge-error') : 'badge-checking';
    const row = document.createElement('div');
    row.style = 'display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 10px; background:rgba(255,255,255,0.03); border:1px solid var(--glass-border); border-radius:8px; font-size:11px;';
    row.innerHTML = `
      <div style="display:flex; align-items:center; gap:8px; flex:1; min-width:0;">
        <span class="badge-pill ${idx === 0 ? 'badge-available' : 'badge-pool'}" style="font-size:10px; padding:2px 6px; white-space:nowrap;">${idx === 0 ? 'Основной' : `Резерв ${idx + 1}`}</span>
        <span class="badge-pill ${statusClass}" style="font-size:10px; padding:2px 6px;">${html(statusText)}</span>
        <span style="font-family:Consolas, monospace; color:#fff; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${html(proxyLabel(proxyUrl))}</span>
      </div>
      <div style="display:flex; gap:6px;">
        <button class="btn-secondary" data-action="up" title="Повысить приоритет" ${idx === 0 ? 'disabled' : ''}>↑</button>
        <button class="btn-secondary" data-action="down" title="Понизить приоритет" ${idx === pool.length - 1 ? 'disabled' : ''}>↓</button>
        <button class="btn-secondary" data-action="test" aria-label="Проверить прокси">🩺</button>
        <button class="btn-secondary" style="color:var(--accent-red);" data-action="delete" aria-label="Удалить прокси">🗑</button>
      </div>
    `;
    row.querySelector('[data-action="test"]')?.addEventListener('click', () => testProxyItem(proxyUrl));
    row.querySelector('[data-action="delete"]')?.addEventListener('click', () => removeProxyItem(idx));
    row.querySelector('[data-action="up"]')?.addEventListener('click', () => moveProxyItem(idx, idx - 1));
    row.querySelector('[data-action="down"]')?.addEventListener('click', () => moveProxyItem(idx, idx + 1));
    return [proxyUrl, row];
  });
  renderList(container, rows, '<div style="color:var(--text-muted); font-size:11px; padding:6px 0;">Прокси ещё не добавлены. Введите URL выше и нажмите «＋ Добавить».</div>');
}

async function addProxyToPool() {
  const input = document.getElementById('network-proxy');
  const url = (input.value || '').trim();
  if (!url) {
    showToast('Введите адрес прокси (http://host:port)');
    return;
  }
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    showToast('Адрес прокси должен начинаться с http:// или https://');
    return;
  }
  if (window.pywebview?.api?.add_proxy_pool) {
    try {
      const res = await window.pywebview.api.add_proxy_pool(url);
      if (res && res.ok) {
        if (!appState.config) appState.config = {};
        updateProxyState(res);
        input.value = '';
        showToast('Прокси успешно добавлен в пул');
      } else {
        showToast(res?.message || 'Не удалось добавить прокси');
      }
    } catch (e) {
      showToast(`Ошибка добавления прокси: ${e}`);
    }
  }
}

async function removeProxyItem(idx) {
  const pool = (appState.config?.proxy_pool || []).filter(Boolean);
  const targetUrl = pool[idx];
  if (!targetUrl) return;

  if (window.pywebview?.api?.delete_proxy_pool) {
    try {
      const res = await window.pywebview.api.delete_proxy_pool(targetUrl);
      if (res && res.ok) {
        proxyChecks.delete(targetUrl);
        updateProxyState(res);
        showToast('Прокси удалён из пула');
      } else {
        showToast(res?.message || 'Не удалось удалить прокси');
      }
    } catch (e) {
      showToast(`Ошибка удаления: ${e}`);
    }
  }
}

async function testProxyItem(proxyUrl) {
  if (!window.pywebview?.api?.test_proxy) return;
  showToast(`Проверка прокси ${proxyLabel(proxyUrl)}...`);
  try {
    const res = await window.pywebview.api.test_proxy(proxyUrl);
    proxyChecks.set(proxyUrl, { ...res, checkedAt: Date.now() });
    renderProxyPool();
    renderDashboard();
    showToast(res.message || (res.ok ? 'Прокси доступен' : 'Ошибка соединения'));
  } catch (e) {
    proxyChecks.set(proxyUrl, { ok: false, message: String(e), checkedAt: Date.now() });
    renderProxyPool();
    renderDashboard();
    showToast(`Ошибка проверки: ${e}`);
  }
}

const dnsModeLabels = {standard:'Обычный DNS',doh:'DNS-over-HTTPS (DoH)',dot:'DNS-over-TLS (DoT)',system:'Системный DNS'};
const DEFAULT_DNS_PRESETS = [
  {name:'DNS-AI (dns-ai.ru)',standard:['194.87.196.13','45.151.102.219'],dot:'dns.dns-ai.ru',doh:'https://dns.dns-ai.ru/dns-query'},
  {name:'MagicDNS (magicdns.ru)',standard:['109.120.132.43','94.249.177.102'],dot:'dns.magicdns.ru',doh:'https://dns.magicdns.ru/dns-query'},
  {name:'Bezmezhau',standard:['143.20.64.55','31.58.216.201'],dot:'dns.bezmezhau.com',doh:'https://dns.bezmezhau.com/dns-query'},
  {name:'Cloudflare',standard:['1.1.1.1','1.0.0.1'],dot:'cloudflare-dns.com',doh:'https://cloudflare-dns.com/dns-query'},
  {name:'Google',standard:['8.8.8.8','8.8.4.4'],dot:'dns.google',doh:'https://dns.google/dns-query'},
  {name:'Quad9',standard:['9.9.9.9','149.112.112.112'],dot:'dns.quad9.net',doh:'https://dns.quad9.net/dns-query'}
];
function dnsPresets() {
  const saved = appState.config?.dns_presets;
  return Array.isArray(saved) ? saved : DEFAULT_DNS_PRESETS;
}

async function moveProxyItem(fromIndex, toIndex) {
  const pool = (appState.config?.proxy_pool || []).filter(Boolean);
  if (toIndex < 0 || toIndex >= pool.length) return;
  if (window.pywebview?.api?.move_proxy_pool_item) {
    try {
      const result = await window.pywebview.api.move_proxy_pool_item(fromIndex, toIndex);
      if (!result?.ok) throw new Error(result?.message || 'Не удалось изменить порядок');
      updateProxyState(result);
      showToast('Приоритет прокси сохранён');
    } catch (error) {
      showToast(`Ошибка изменения приоритета: ${error}`);
    }
  }
}

function renderDnsPresetOptions(selected = 'custom') {
  const select = document.getElementById('dns-preset');
  const presets = dnsPresets();
  select.innerHTML = '<option value="custom">Свой / текущий</option>' + presets.map((p,i) =>
    `<option value="${i}">${html(p.name)}</option>`).join('');
  select.value = selected;
}
const dnsChecks = new Map();
const dnsPending = new Map();
let dnsAutoTimer = null;
function scheduleDnsChecks() {
  if (!window.pywebview?.api) return;
  if (dnsAutoTimer !== null) clearTimeout(dnsAutoTimer);
  dnsAutoTimer = setTimeout(() => { dnsAutoTimer = null; void refreshDnsChecks(); }, 800);
}
function onDnsInput() {
  document.getElementById('dns-result').textContent = '';
  renderDnsStatus();
  scheduleDnsChecks();
}
function selectDnsMode(mode) {
  if (!(mode in dnsModeLabels)) return;
  document.getElementById('dns-mode').value = mode;
  document.getElementById('dns-result').textContent = '';
  updateDnsFields();
}
function updateDnsFields() {
  const mode = document.getElementById('dns-mode').value;
  for (const key of Object.keys(dnsModeLabels)) {
    const button = document.getElementById(`dns-mode-${key}`);
    button.classList.toggle('active', mode === key);
    button.setAttribute('aria-pressed', String(mode === key));
  }
  for (const key of ['standard', 'dot', 'doh']) document.getElementById(`dns-${key}-fields`).style.display = mode === key ? (key === 'standard' ? 'grid' : 'block') : 'none';
  document.getElementById('dns-preset').disabled = mode === 'system';
  document.getElementById('btn-dns-test').disabled = mode === 'system';
  renderDnsStatus();
  scheduleDnsChecks();
}
function selectedDnsAddresses() {
  const mode = document.getElementById('dns-mode').value;
  const ids = mode === 'standard' ? ['dns-primary','dns-secondary'] : mode === 'dot' ? ['dns-dot'] : mode === 'doh' ? ['dns-doh'] : [];
  return ids.map(id => ({id, mode, value:document.getElementById(id).value.trim()}));
}
function dnsBadge(element, state, label) {
  element.className = `badge-pill ${state === 'ok' ? 'badge-available' : state === 'error' ? 'badge-error' : state === 'checking' ? 'badge-checking' : 'badge-pool'}${element.id === 'dns-status' ? '' : ' dns-address-status'}`;
  element.textContent = `● ${label}`;
}
function renderDnsStatus() {
  const mode = document.getElementById('dns-mode').value;
  const targets = selectedDnsAddresses();
  const states = [];
  for (const target of targets) {
    const result = dnsChecks.get(`${mode}:${target.value}`);
    const state = result?.state || 'idle';
    if (target.value) states.push(state);
    const label = !target.value ? 'Не задан' : state === 'ok' ? `Доступен${result.latency_ms == null ? '' : ` · ${result.latency_ms} мс`}` : state === 'error' ? 'Недоступен' : state === 'checking' ? 'Проверка…' : 'Не проверен';
    const badge = document.getElementById(`${target.id}-status`);
    dnsBadge(badge, state, label);
    badge.title = result?.message || (target.value ? `${dnsModeLabels[mode]}: ${target.value}` : 'Адрес не задан');
  }
  const overall = states.includes('checking') ? 'checking' : states.includes('error') ? 'error' : states.length && states.every(s=>s === 'ok') ? 'ok' : 'idle';
  dnsBadge(document.getElementById('dns-status'), overall, mode === 'system' ? 'Системный DNS' : overall === 'ok' ? 'DNS доступен' : overall === 'error' ? 'Есть недоступные DNS' : overall === 'checking' ? 'Проверка…' : 'Не проверен');
  document.getElementById('btn-dns-test').disabled = mode === 'system' || states.includes('checking');
  const cfg = appState.config || {};
  const savedValues = mode === 'standard' ? (cfg.custom_dns || ['143.20.64.55','31.58.216.201']) : mode === 'dot' ? [cfg.dot_host || 'dns.bezmezhau.com'] : mode === 'doh' ? [cfg.doh_url || 'https://dns.bezmezhau.com/dns-query'] : [];
  const changed = mode !== (cfg.dns_mode || 'system') || targets.some((t,i)=>t.value !== (savedValues[i] || ''));
  document.getElementById('dns-selection-summary').textContent = `Выбрано: ${dnsModeLabels[mode]}. ${changed ? 'Нажмите «Применить DNS», чтобы использовать этот вариант.' : 'Этот вариант уже сохранён.'}`;
}
async function saveDnsSettings() {
  const button = document.getElementById('btn-dns-apply');
  const output = document.getElementById('dns-result');
  button.disabled = true;
  try {
    const value = id => document.getElementById(id).value.trim();
    const result = await window.pywebview.api.save_network_settings({dns_mode:value('dns-mode'),
      custom_dns:[value('dns-primary'),value('dns-secondary')].filter(Boolean), dot_host:value('dns-dot'), doh_url:value('dns-doh')});
    if (!result.ok) throw new Error(result.message);
    await refreshState();
    output.textContent = `${dnsModeLabels[value('dns-mode')]} применяется к новым подключениям через DNS Hub.`;
    renderDnsStatus();
  } catch (e) { output.textContent = String(e); }
  finally { button.disabled = false; }
}

function applyDnsPreset() {
  const index = Number(document.getElementById('dns-preset').value);
  const preset = dnsPresets()[index];
  if (preset) {
    const values = [preset.standard?.[0] || '', preset.standard?.[1] || '', preset.dot || '', preset.doh || ''];
    ['dns-primary','dns-secondary','dns-dot','dns-doh'].forEach((id,i) => document.getElementById(id).value = values[i]);
  }
  document.getElementById('dns-result').textContent = '';
  renderDnsStatus();
  scheduleDnsChecks();
}

function openDnsPresetEditor() {
  renderDnsPresetEditor(dnsPresets());
  document.getElementById('dns-preset-editor-status').textContent = '';
  document.getElementById('dns-preset-modal').hidden = false;
}
function closeDnsPresetEditor() {
  document.getElementById('dns-preset-modal').hidden = true;
}
function renderDnsPresetEditor(presets) {
  const body = document.getElementById('dns-preset-rows');
  body.innerHTML = presets.map(p => `<tr>
    <td><input class="dns-preset-name" aria-label="Название DNS" value="${html(p.name || '')}"></td>
    <td><input aria-label="Обычный DNS IP-адреса через запятую" value="${html((p.standard || []).join(', '))}" placeholder="1.1.1.1, 1.0.0.1"></td>
    <td><input aria-label="DoT хост" value="${html(p.dot || '')}" placeholder="dns.example.net"></td>
    <td><input aria-label="DoH URL" value="${html(p.doh || '')}" placeholder="https://dns.example.net/dns-query"></td>
    <td><button class="btn-secondary dns-preset-delete" onclick="this.closest('tr').remove()">Удалить</button></td>
  </tr>`).join('');
}
function addDnsPresetRow() {
  const rows = document.getElementById('dns-preset-rows');
  const tr = document.createElement('tr');
  tr.innerHTML = '<td><input class="dns-preset-name" aria-label="Название DNS" placeholder="Мой DNS"></td><td><input aria-label="Обычный DNS IP-адреса через запятую" placeholder="1.1.1.1, 1.0.0.1"></td><td><input aria-label="DoT хост" placeholder="dns.example.net"></td><td><input aria-label="DoH URL" placeholder="https://dns.example.net/dns-query"></td><td><button class="btn-secondary dns-preset-delete" onclick="this.closest(\'tr\').remove()">Удалить</button></td>';
  rows.appendChild(tr);
  tr.querySelector('input').focus();
}
async function saveDnsPresetList() {
  const button = document.getElementById('dns-preset-save');
  const status = document.getElementById('dns-preset-editor-status');
  const presets = [];
  const names = new Set();
  for (const row of document.querySelectorAll('#dns-preset-rows tr')) {
    const inputs = [...row.querySelectorAll('input')];
    const name = inputs[0].value.trim();
    const standard = inputs[1].value.split(',').map(value => value.trim()).filter(Boolean);
    const dot = inputs[2].value.trim();
    const doh = inputs[3].value.trim();
    if (!name) { status.textContent = 'Укажите название каждой записи.'; return; }
    if (names.has(name.toLocaleLowerCase())) { status.textContent = `Название «${name}» повторяется.`; return; }
    names.add(name.toLocaleLowerCase());
    if (standard.length > 2 || standard.some(ip => !validDnsTarget({mode:'standard',value:ip}))) {
      status.textContent = `В записи «${name}» укажите не более двух корректных IPv4-адресов.`; return;
    }
    if (dot && !validDnsTarget({mode:'dot',value:dot})) { status.textContent = `Некорректный DoT-хост в записи «${name}».`; return; }
    if (doh && !validDnsTarget({mode:'doh',value:doh})) { status.textContent = `Некорректный HTTPS URL DoH в записи «${name}».`; return; }
    if (!standard.length && !dot && !doh) { status.textContent = `Добавьте хотя бы один адрес для «${name}».`; return; }
    presets.push({name,standard,dot,doh});
  }
  button.disabled = true;
  try {
    const result = await window.pywebview.api.save_network_settings({dns_presets:presets});
    if (!result.ok) throw new Error(result.message);
    await refreshState();
    renderDnsPresetOptions('custom');
    status.textContent = 'Список DNS сохранён.';
    setTimeout(closeDnsPresetEditor, 700);
  } catch (e) { status.textContent = `Не удалось сохранить: ${e?.message || e}`; }
  finally { button.disabled = false; }
}

async function saveNetworkSettings() {
  const value = id => document.getElementById(id).value.trim();
  const button = document.getElementById('btn-network-save');
  button.disabled = true;
  try {
    const primaryProxy = value('network-proxy');
    const result = await window.pywebview.api.save_network_settings({
      vless_kill_switch:document.getElementById('vless-kill-switch').checked,
      dns_mode:value('dns-mode'), custom_dns:[value('dns-primary'),value('dns-secondary')].filter(Boolean),
      dot_host:value('dns-dot'), doh_url:value('dns-doh'),
      ...(primaryProxy ? {proxy: primaryProxy} : {}),
      proxy_failover: document.getElementById('switch-proxy-failover')?.checked !== false
    });
    if (!result.ok) throw new Error(result.message);
    if (primaryProxy) document.getElementById('network-proxy').value = '';
    document.getElementById('network-save-result').textContent = result.message;
    await refreshState();
    return true;
  } catch (e) {
    document.getElementById('network-save-result').textContent = String(e);
    showToast(`Не удалось сохранить сеть: ${e}`);
    return false;
  } finally { button.disabled = false; }
}

// --- VLESS config pool ---
const vlessRowBusy = new Set();
let vlessActivating = false;
function countryFlag(code) {
  if (!code || String(code).length !== 2) return '';
  return String.fromCodePoint(...[...String(code).toUpperCase()].map(c => 127397 + c.charCodeAt(0)));
}
function renderVlessPool() {
  const container = document.getElementById('vless-pool-container');
  if (!container) return;
  const cfg = appState.config || {};
  const pool = Array.isArray(cfg.vless_pool) ? cfg.vless_pool : [];
  const active = String(cfg.vless_url || '').trim();
  const badge = document.getElementById('vless-pool-count');
  if (badge) badge.textContent = `${pool.length} конфиг${pool.length === 1 ? '' : 'ов'}`;
  const rows = pool.map((entry, idx) => {
    const isActive = entry.id === active;
    const isBusy = vlessRowBusy.has(entry.id);
    const statusOk = entry.status === 'ok';
    const statusBadge = statusOk ? 'badge-available' : entry.status === 'error' ? 'badge-error' : 'badge-pool';
    const statusText = statusOk
      ? `● ${html(entry.ip || 'OK')}${entry.country ? ` · ${countryFlag(entry.country)} ${html(entry.country)}` : ''}${entry.latency_ms != null ? ` · ${html(entry.latency_ms)} мс` : ''}`
      : entry.status === 'error' ? '● Ошибка' : '● Не проверен';
    const row = document.createElement('div');
    row.style = 'display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 10px; background:rgba(255,255,255,0.03); border:1px solid var(--glass-border); border-radius:8px; font-size:11px;';
    row.innerHTML = `
      <div style="display:flex; align-items:center; gap:6px; flex:1; min-width:0;">
        <span class="badge-pill ${isActive ? 'badge-available' : 'badge-pool'}" style="font-size:10px; padding:2px 6px; white-space:nowrap;">${isActive ? 'Активен' : `№${idx + 1}`}</span>
        <span class="badge-pill ${statusBadge}" style="font-size:10px; padding:2px 6px; white-space:nowrap;">${statusText}</span>
        <span style="color:#fff; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${html(entry.label || 'VLESS')}</span>
      </div>
      <div style="display:flex; gap:6px;">
        <button class="btn-secondary" data-action="activate" title="${isActive ? 'Перезапустить и проверить' : 'Сделать активным и запустить'}" ${isBusy || vlessActivating ? 'disabled' : ''}>✔</button>
        <button class="btn-secondary" data-action="test" title="Проверить IP и страну" ${isBusy ? 'disabled' : ''}>🩺</button>
        <button class="btn-secondary" style="color:var(--accent-red);" data-action="delete" title="Удалить из пула" ${isBusy ? 'disabled' : ''}>🗑</button>
      </div>
    `;
    row.querySelector('[data-action="activate"]')?.addEventListener('click', () => activateVlessItem(entry.id));
    row.querySelector('[data-action="test"]')?.addEventListener('click', () => testVlessItem(entry.id));
    row.querySelector('[data-action="delete"]')?.addEventListener('click', () => removeVlessItem(entry.id));
    return [entry.id, row];
  });
  renderList(container, rows, '<div style="color:var(--text-muted); font-size:11px; padding:6px 0;">Пул пуст. Вставьте vless:// ссылку выше и нажмите «＋ Добавить».</div>');
}
function vlessPoolStatus(text) {
  const el = document.getElementById('vless-pool-status');
  if (el) el.textContent = text;
}
async function addVlessConfig() {
  const input = document.getElementById('vless-pool-input');
  const url = String(input?.value || '').trim();
  if (!url.startsWith('vless://')) { vlessPoolStatus('Ссылка должна начинаться с vless://'); return; }
  if (!window.pywebview?.api?.add_vless_config) return;
  vlessPoolStatus('Добавление конфига…');
  try {
    const res = await window.pywebview.api.add_vless_config(url);
    vlessPoolStatus(res.message || '');
    if (res.ok) {
      if (input) input.value = '';
      await refreshState();
      // Probe the new config right away so its exit IP/country is visible.
      if (res.id) await testVlessItem(res.id);
    }
  } catch (e) { vlessPoolStatus(String(e)); }
}
async function removeVlessItem(url) {
  if (!url || vlessRowBusy.has(url) || !window.pywebview?.api?.delete_vless_config) return;
  vlessRowBusy.add(url);
  renderVlessPool();
  vlessPoolStatus('Удаление конфига…');
  try {
    const res = await window.pywebview.api.delete_vless_config(url);
    vlessPoolStatus(res.message || '');
    if (res.ok) await refreshState();
  } catch (e) { vlessPoolStatus(String(e)); }
  finally {
    vlessRowBusy.delete(url);
    renderVlessPool();
  }
}
async function activateVlessItem(url) {
  if (!url || vlessActivating || vlessRowBusy.has(url) || !window.pywebview?.api?.activate_vless_config) return;
  vlessActivating = true;
  vlessRowBusy.add(url);
  renderVlessPool();
  vlessPoolStatus('Переключение на выбранный конфиг…');
  try {
    const res = await window.pywebview.api.activate_vless_config(url);
    vlessPoolStatus(res.message || '');
    if (res.ok) await refreshState();
  } catch (e) { vlessPoolStatus(String(e)); }
  finally {
    vlessActivating = false;
    vlessRowBusy.delete(url);
    renderVlessPool();
  }
}
async function testVlessItem(url) {
  if (!url || vlessRowBusy.has(url) || !window.pywebview?.api?.test_vless_config) return;
  vlessRowBusy.add(url);
  renderVlessPool();
  vlessPoolStatus('Проверка выходного IP и страны…');
  try {
    const res = await window.pywebview.api.test_vless_config(url);
    vlessPoolStatus(res.message || '');
    if (res.pool) appState.config.vless_pool = res.pool;
  } catch (e) { vlessPoolStatus(String(e)); }
  finally {
    vlessRowBusy.delete(url);
    renderVlessPool();
  }
}
async function testAllVlessConfigs() {
  if (!window.pywebview?.api?.test_all_vless_configs) return;
  const btn = document.getElementById('btn-vless-test-all');
  if (btn) btn.disabled = true;
  vlessPoolStatus('Проверка всех конфигов… это может занять до минуты');
  try {
    const res = await window.pywebview.api.test_all_vless_configs();
    vlessPoolStatus(res.message || '');
    if (res.pool) { appState.config.vless_pool = res.pool; renderVlessPool(); }
  } catch (e) { vlessPoolStatus(String(e)); }
  finally { if (btn) btn.disabled = false; }
}

async function selectVlessCore(kind, installed = true) {
  if (!window.pywebview?.api) return;
  const output = document.getElementById('vless-result');
  try {
    if (!installed && window.pywebview.api.download_vless_core) {
      if (output) output.textContent = `Скачивание ${kind}…`;
      const download = await window.pywebview.api.download_vless_core(kind);
      if (output) output.textContent = download.message || '';
      if (!download.ok) { showToast(download.message || 'Не удалось скачать ядро'); return; }
    }
    const res = await window.pywebview.api.set_vless_core(kind);
    if (output) output.textContent = res.message || '';
    showToast(res.message || (res.ok ? 'Ядро выбрано' : 'Не удалось выбрать ядро'));
    if (res.ok) await refreshState();
  } catch (e) {
    if (output) output.textContent = String(e);
    showToast(String(e));
  }
}

function validDnsTarget(target) {
  if (target.mode === 'standard') {
    const parts = target.value.split('.');
    return parts.length === 4 && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255);
  }
  if (target.mode === 'doh') {
    try { const url = new URL(target.value); return url.protocol === 'https:' && !!url.hostname; }
    catch { return false; }
  }
  return !!target.value && /^[a-zA-Z0-9.-]+(?::[0-9]+)?$/.test(target.value);
}
async function refreshDnsChecks(force = false) {
  if (!window.pywebview?.api) return;
  const targets = selectedDnsAddresses().filter(target => target.value && (force || validDnsTarget(target)));
  if (!targets.length) {
    if (force) document.getElementById('dns-result').textContent = 'Укажите адрес DNS-сервера';
    return;
  }
  const signature = JSON.stringify(selectedDnsAddresses());
  const now = Date.now();
  const due = targets.filter(target => {
    const cached = dnsChecks.get(`${target.mode}:${target.value}`);
    return dnsPending.has(`${target.mode}:${target.value}`) || force || !cached?.checkedAt || now - cached.checkedAt >= 60000;
  });
  if (!due.length) return;
  document.getElementById('dns-result').textContent = force ? 'Проверяем выбранные DNS-серверы…' : 'Автоматическая проверка DNS…';
  const jobs = due.map(target => {
    const key = `${target.mode}:${target.value}`;
    if (dnsPending.has(key)) return dnsPending.get(key);
    dnsChecks.set(key, {...dnsChecks.get(key), state:'checking'});
    const job = (async () => {
      // Register the shared job before calling a bridge method that may throw.
      await Promise.resolve();
      let result;
      try { result = await window.pywebview.api.test_dns(target.mode, target.value); }
      catch (e) { result = {ok:false,message:String(e)}; }
      result = {...result, state:result.ok ? 'ok' : 'error', checkedAt:Date.now()};
      dnsChecks.set(key, result);
      dnsPending.delete(key);
      renderDnsStatus();
      return result;
    })();
    dnsPending.set(key, job);
    return job;
  });
  renderDnsStatus();
  await Promise.all(jobs);
  renderDashboard();
  if (signature === JSON.stringify(selectedDnsAddresses())) {
    document.getElementById('dns-result').textContent = targets.map(target => {
      const result = dnsChecks.get(`${target.mode}:${target.value}`);
      return `${target.value}: ${result?.message || (result?.state === 'ok' ? 'Доступен' : 'Недоступен')}`;
    }).join(' · ');
  }
}
async function testDns() {
  if (dnsAutoTimer !== null) { clearTimeout(dnsAutoTimer); dnsAutoTimer = null; }
  await refreshDnsChecks(true);
}

function segmentButton(group, index, value, label, selected) {
  let button = group.children[index];
  if (!button) {
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'seg-btn';
    button.dataset.val = value;
    group.appendChild(button);
  }
  button.className = selected ? 'seg-btn active' : 'seg-btn';
  button.setAttribute('aria-pressed', String(selected));
  setText(button, label);
  return button;
}

function updateSegmentedGroup(groupId, currentVal, options) {
  const group = document.getElementById(groupId);
  if (!group) return;
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Маршрут подключения');
  const provider = groupId.replace('seg-group-', '');
  options.forEach((opt, index) => {
    const btn = segmentButton(group, index, opt.val, opt.label, opt.val === currentVal);
    btn.onclick = () => setProviderRoute(provider, opt.val);
  });
}

async function setProviderRoute(provider, route) {
  if (!window.pywebview || !window.pywebview.api) return;
  try {
    const ok = await window.pywebview.api.set_provider_route(provider, route);
    if (ok) {
      await refreshState();
      showToast(`Маршрут для ${provider} переключен на ${route}`);
    }
  } catch (e) {
    showToast(`Ошибка смены маршрута: ${e}`);
  }
}

const providerTabs = {google:'google', openai:'openai', claude:'claude-pro', xpiki:'xpiki', deepseek:'deepseek-account', openrouter:'openrouter-free', tokenlavka:'tokenlavka', nvidia:'nvidia-nim'};
const diagnosticDomains = {
  google:['daily-cloudcode-pa.googleapis.com','cloudcode-pa.googleapis.com','cloudaicompanion.googleapis.com','generativelanguage.googleapis.com','oauth2.googleapis.com','aiplatform.googleapis.com','clients6.google.com','www.googleapis.com'],
  openai:['chatgpt.com','auth.openai.com','api.openai.com'],
  claude:['claude.ai','api.anthropic.com','console.anthropic.com'],
  xpiki:['api.xpiki.com'], deepseek:['api.deepseek.com'], openrouter:['openrouter.ai'],
  tokenlavka:['tokenlavka.com'], nvidia:['integrate.api.nvidia.com']
};
const diagnosticBusy = new Set();
const diagnosticAttempts = new Map();
const diagnosticErrors = new Map();
function diagnosticSignature(tab) {
  const cfg = appState.config || {};
  return JSON.stringify([tab, appState.routes || {}, cfg.dns_mode, cfg.custom_dns, cfg.dot_host,
    cfg.doh_url, cfg.proxy, cfg.vless_enabled, cfg.vless_url,
    appState.network?.vlessRunning, appState.providers?.xpiki?.baseUrl, appState.network?.autoRoutes?.[providerTabs[tab]]?.selected]);
}
async function refreshEnabledDiagnostics() {
  const now = Date.now();
  const targets = Object.keys(providerTabs).filter(tab => {
    if (!providerEnabled(tab) || diagnosticBusy.has(tab)) return false;
    const previous = diagnosticAttempts.get(tab);
    return !previous || previous.signature !== diagnosticSignature(tab) || now - previous.time >= 60000;
  });
  await Promise.all(targets.map(tab => runDiagnostics(tab, true)));
}
async function runDiagnostics(tab = 'google', automatic = false) {
  if (diagnosticBusy.has(tab) || !providerEnabled(tab) || !window.pywebview?.api) return;
  const signature = diagnosticSignature(tab);
  diagnosticAttempts.set(tab, {signature, time:Date.now()});
  diagnosticErrors.delete(tab);
  diagnosticBusy.add(tab);
  renderProviderDiagnostics();
  try {
    const rows = await window.pywebview.api.run_provider_diagnostics(providerTabs[tab]);
    if (signature !== diagnosticSignature(tab)) return;
    if (!appState.diagnostics || Array.isArray(appState.diagnostics)) appState.diagnostics = {};
    appState.diagnostics[providerTabs[tab]] = {rows, running:false, checkedAt:Date.now()/1000};
  } catch (e) {
    diagnosticErrors.set(tab, String(e));
    if (!automatic) showToast(`Ошибка проверки доменов: ${e}`);
  } finally { diagnosticBusy.delete(tab); renderProviderDiagnostics(); }
}

const deepProbeBusy = new Set();
async function runDeepProbe(tab = 'google') {
  if (deepProbeBusy.has(tab) || !window.pywebview?.api) return;
  deepProbeBusy.add(tab);
  const cardBtn = document.getElementById(`btn-deep-probe-card-${tab}`);
  const diagBtn = document.getElementById(`btn-deep-diag-${tab}`);
  const origCard = cardBtn ? cardBtn.textContent : '';
  const origDiag = diagBtn ? diagBtn.textContent : '';
  if (cardBtn) { cardBtn.disabled = true; cardBtn.textContent = '⏳ Проверка…'; }
  if (diagBtn) { diagBtn.disabled = true; diagBtn.textContent = '⏳ Запрос модели…'; }
  showToast(`Запуск углубленной проверки API / генерации для ${tab}…`);
  try {
    const res = await window.pywebview.api.run_provider_deep_probe(providerTabs[tab]);
    if (res && res.ok) {
      showToast(`🟢 ${res.message || 'Связь и генерация работают!'}`);
    } else {
      showToast(`🔴 ${res?.message || 'Ошибка генерации модели'}`);
    }
  } catch (e) {
    showToast(`Ошибка проверки: ${e}`);
  } finally {
    deepProbeBusy.delete(tab);
    if (cardBtn) { cardBtn.disabled = false; cardBtn.textContent = origCard; }
    if (diagBtn) { diagBtn.disabled = false; diagBtn.textContent = origDiag; }
  }
}

function renderProviderDiagnostics() {
  for (const [tab, provider] of Object.entries(providerTabs)) {
    const state = appState.diagnostics?.[provider] || {};
    const running = !!state.running || diagnosticBusy.has(tab);
    const rows = state.rows?.length ? state.rows : diagnosticDomains[tab].map(domain => ({domain,status:'idle'}));
    const button = document.getElementById(`btn-diag-${tab}`);
    const enabled = providerEnabled(tab);
    button.disabled = running || !enabled;
    button.textContent = !enabled ? 'Провайдер отключён' : running ? 'Проверка…' : 'Проверить домены';
    const tbody = document.getElementById(`diag-tbody-${tab}`);
    renderList(tbody, rows.map((item, index) => {
      const status = running ? 'checking' : item.status;
      const label = status === 'ok' ? 'TCP доступен' : status === 'error' ? `Ошибка: ${item.error || 'нет соединения'}` : running ? 'Проверка' : 'Не проверялся';
      const tr = document.createElement('tr');
      tr.innerHTML = `<td class="domain-cell">${html(item.domain)}</td><td class="diagnostic-state"><span class="connection-indicator ${html(status)}" role="img" title="${html(label)}" aria-label="${html(label)}"></span></td><td>${item.latency_ms == null ? '—' : html(item.latency_ms) + ' мс'}</td><td>${html(item.route || routeLabel(appState.routes?.[provider] || 'default', provider))}</td><td>${html(item.ip || '—')}</td>`;
      return [index, tr];
    }));
    const count = state.rows?.length || 0;
    const available = (state.rows || []).filter(row => row.status === 'ok').length;
    const summary = running ? 'checking' : diagnosticErrors.has(tab) ? 'error' : !count ? 'idle' : available === count ? 'ok' : available ? 'warning' : 'error';
    const text = running ? 'Проверка…' : diagnosticErrors.has(tab) ? 'Ошибка проверки' : !count ? 'Не проверено' : available ? `Домены: ${available}/${count}` : 'Нет соединения';
    const badge = document.getElementById(`provider-status-${tab}`);
    badge.className = `badge-pill provider-status ${summary === 'ok' ? 'badge-available' : summary === 'error' ? 'badge-error' : ['warning','checking'].includes(summary) ? 'badge-checking' : 'badge-pool'}`;
    setMarkup(badge, `<span class="connection-indicator ${summary}"></span><span>${html(text)}</span>`);
    badge.setAttribute('aria-label', text);
    badge.title = diagnosticErrors.get(tab) || (count ? `TCP доступен для ${available} из ${count} доменов. Подробности во вкладке провайдера.` : 'Автоматическая проверка доменов');
    const diagBadge = document.getElementById(`diag-badge-${tab}`);
    if (diagBadge) {
      diagBadge.className = `badge-pill diag-status-badge ${summary === 'ok' ? 'badge-available' : summary === 'error' ? 'badge-error' : ['warning','checking'].includes(summary) ? 'badge-checking' : 'badge-pool'}`;
      diagBadge.textContent = running ? '⏳ Проверка…' : !count ? 'Развернуть список' : available === count ? `● Все ${count} доступны` : available ? `⚠ Доступны ${available}/${count}` : '🔴 Недоступны';
    }
    const checked = state.checkedAt;
    document.getElementById(`card-check-time-${tab}`).textContent = running ? 'Проверяем выбранный маршрут…' : checked ? `TCP · ${new Date(checked*1000).toLocaleTimeString('ru-RU')}` : 'Автопроверка каждую минуту';
    const retry = document.getElementById(`card-check-${tab}`);
    retry.disabled = false;
    retry.textContent = 'Диагностика →';
  }
  const all = document.getElementById('btn-diag-all');
  const running = Object.keys(providerTabs).some(tab => providerEnabled(tab) && (diagnosticBusy.has(tab) || appState.diagnostics?.[providerTabs[tab]]?.running));
  const enabledCount = Object.keys(providerTabs).filter(providerEnabled).length;
  all.disabled = running || !enabledCount;
  all.textContent = running ? 'Проверка…' : 'Проверить все';
  const latencies = Object.values(appState.diagnostics || {}).flatMap(d => d.rows || []).filter(r=>r.status === 'ok' && r.latency_ms != null).map(r=>r.latency_ms);
  document.getElementById('avg-latency-val').textContent = latencies.length ? `${Math.round(latencies.reduce((a,b)=>a+b,0)/latencies.length)} мс` : '—';
  renderDashboard();
}

function resetLabel(window) {
  const raw = window?.reset_at || window?.resetTime;
  if (raw) {
    const number = Number(raw);
    const date = Number.isFinite(number) ? new Date(number < 1e12 ? number * 1000 : number) : new Date(raw);
    if (!Number.isNaN(date.getTime())) return `Сброс: ${date.toLocaleString('ru-RU')}`;
  }
  return window?.reset_label ? `Сброс ${window.reset_label}` : 'Время сброса неизвестно';
}

function quotaMarkup(title, window, color, available = true) {
  const raw = window?.remaining_percent ?? window?.remainingPercent;
  const known = available && raw != null && Number.isFinite(Number(raw));
  const percent = known ? Math.max(0, Math.min(100, Number(raw))) : null;
  const fillClass = color === 'green' ? 'emerald' : color === 'cyan' ? 'cyan' : color === 'purple' ? 'purple' : 'amber';
  return `<div class="quota-row"><div class="quota-meta"><span class="quota-title">${html(title)}</span><span class="quota-percent ${known ? color : 'quota-unknown'}">${known ? `${percent}% осталось` : 'Нет данных'}</span></div><div class="progress-track"><div class="progress-fill-${fillClass}" style="width:${percent ?? 0}%"></div></div><div class="quota-reset">${known ? html(resetLabel(window)) : 'Обновите лимиты, чтобы получить данные'}</div></div>`;
}

const dashboardProviderInfo = {
  google:{name:'Google Antigravity',icon:'G',color:'#71a7ff'},
  openai:{name:'ChatGPT',icon:'◎',color:'#42d6a0'},
  claude:{name:'Claude Pro',icon:'✦',color:'#e6a36b'},
  xpiki:{name:'Claude API · Xpiki',icon:'ϟ',color:'#f0b257'},
  deepseek:{name:'DeepSeek API',icon:'🔷',color:'#5b8cff'},
  openrouter:{name:'OpenRouter Free',icon:'◉',color:'#b29aff'},
  tokenlavka:{name:'TokenLavka',icon:'🎟️',color:'#4fd1c5'},
  nvidia:{name:'NVIDIA NIM',icon:'▣',color:'#76b900'}
};
function dashboardVlessExit(net) {
  if (!net.vlessRunning) return 'Нет активного подключения';
  const exit = net.vlessExit || {};
  if (!exit.ip) return exit.status === 'unavailable' ? 'Не удалось определить IP' : 'Определяем страну и IP…';
  const code = exit.country;
  let country = 'Страна не определена';
  if (/^[A-Z]{2}$/.test(code || '')) {
    try { country = new Intl.DisplayNames(['ru'], {type:'region'}).of(code) || code; }
    catch { country = code; }
  }
  return `${country} · ${exit.ip}`;
}

function dashboardAccess(tab) {
  if (['google','openai','claude'].includes(tab)) {
    const accounts = (tab === 'google' ? appState.accounts : tab === 'openai' ? appState.openaiAccounts : appState.claudeAccounts) || [];
    const active = accounts.find(account => account.is_active === true);
    return {active, connected:!!active, count:accounts.length,
      label:active?.email || active?.name || (accounts.length ? 'Активный аккаунт не выбран' : 'Нет аккаунтов')};
  }
  const cfg = appState.providers?.[tab] || {};
  return {active:null, connected:!!cfg.connected, count:cfg.hasKey ? 1 : 0,
    label:cfg.hasKey ? `API-ключ ${cfg.keyLabel || 'сохранён'}` : 'Ключ не задан'};
}
function dashboardQuota(tab, active) {
  if (tab === 'google') {
    const gemini = active?.groups?.find(group => group.name === 'gemini');
    const windows = gemini?.windows || [];
    const val5h = windows.find(w => /5h|5.hour|5ч|short/i.test(String(w.window)))?.remainingPercent ?? gemini?.remainingPercent;
    const valWeekly = windows.find(w => /week|7d|нед/i.test(String(w.window)))?.remainingPercent ?? gemini?.remainingPercent;
    return [
      {label:'5 часов', value: val5h, variant:'5h'},
      {label:'Неделя', value: valWeekly, variant:'weekly'}
    ];
  }
  if (tab === 'deepseek') {
    // Balance is money, not a percentage — rendered by a dedicated card.
    return [];
  }
  if (tab === 'openai') {
    const quota = active?.quota || {};
    const valid = ['ok','stale'].includes(quota.status);
    return [
      {label:'5 часов', value:valid ? (quota.window_5h || quota.primary)?.remaining_percent : null, variant:'5h'},
      {label:'Неделя', value:valid ? (quota.window_weekly || quota.secondary)?.remaining_percent : null, variant:'weekly'}
    ];
  }
  return [];
}
function dashboardPercent(value) {
  return value != null && Number.isFinite(Number(value)) ? Math.max(0,Math.min(100,Number(value))) : null;
}
function dashboardQuotaHtml(item) {
  const value = dashboardPercent(item.value);
  let tone = value == null ? 'muted' : value === 0 ? 'error' : value <= 20 ? 'warning' : 'ok';
  if (item.variant === 'weekly' && tone === 'ok') {
    tone = 'weekly';
  }
  return `<div class="dashboard-quota"><div><span>${html(item.label)}</span><strong class="dashboard-tone-${tone}">${value == null ? 'Нет данных' : `${value}%`}</strong></div><div class="dashboard-quota-track"><span class="dashboard-fill-${tone}" style="width:${value ?? 0}%"></span></div></div>`;
}
function dashboardDns() {
  const cfg = appState.config || {};
  const mode = cfg.dns_mode || 'system';
  const values = mode === 'standard' ? (cfg.custom_dns || ['143.20.64.55','31.58.216.201'])
    : mode === 'dot' ? [cfg.dot_host || 'dns.bezmezhau.com'] : mode === 'doh' ? [cfg.doh_url || 'https://dns.bezmezhau.com/dns-query'] : [];
  const checks = values.filter(Boolean).map(value=>dnsChecks.get(`${mode}:${value}`));
  const fresh = check => check && check.checkedAt && Date.now()-check.checkedAt < 90000;
  const status = mode === 'system' ? 'idle' : checks.some(check=>check?.state === 'checking') ? 'checking'
    : checks.some(check=>fresh(check) && check.state === 'error') ? 'error'
    : checks.length && checks.every(check=>fresh(check) && check.state === 'ok') ? 'ok' : 'idle';
  let server = values.join(', ');
  if (mode === 'doh') { try { const url = new URL(values[0]); server=url.hostname+url.pathname; } catch { server='Сервер не задан'; } }
  return {mode,status,server:server || 'DNS операционной системы',
    label:mode === 'system' ? 'По настройкам ОС' : status === 'ok' ? 'Доступен' : status === 'error' ? 'Ошибка DNS' : status === 'checking' ? 'Проверка…' : 'Ожидает проверки'};
}
function dashboardTime(value) {
  return new Date(value).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'Europe/Moscow'});
}
function renderDashboard() {
  const tabs = Object.keys(dashboardProviderInfo).filter(providerEnabled);
  const connected = tabs.filter(tab=>dashboardAccess(tab).connected).length;
  const totalAccounts = tabs.reduce((sum,tab)=>sum+dashboardAccess(tab).count,0);
  const rows = tabs.flatMap(tab=>appState.diagnostics?.[providerTabs[tab]]?.rows || []);
  const passed = rows.filter(row=>row.status === 'ok').length;
  const running = tabs.some(tab=>diagnosticBusy.has(tab) || appState.diagnostics?.[providerTabs[tab]]?.running);
  const failed = rows.length-passed;
  const domainTone = failed ? 'warning' : rows.length ? 'ok' : 'muted';
  const metrics = [
    {title:'OpenCode',value:appState.opencodeRunning ? 'Запущен' : 'Остановлен',note:appState.opencodeRunning ? 'Процесс приложения работает' : 'Запуск доступен в настройках',tone:appState.opencodeRunning ? 'ok' : 'muted',icon:'⌘'},
    {title:'Провайдеры',value:`${connected} / ${tabs.length}`,note:`Подключено из включённых · всего ${Object.keys(dashboardProviderInfo).length}`,tone:connected === tabs.length && tabs.length ? 'ok' : 'warning',icon:'◈'},
    {title:'Аккаунты и ключи',value:String(totalAccounts),note:'Сохранённые доступы включённых провайдеров',tone:'neutral',icon:'◎'},
    {title:'Домены доступны',value:rows.length ? `${passed} / ${rows.length}` : '—',note:running ? 'Проверки выполняются…' : rows.length ? 'Результат TCP-проверки маршрутов' : 'Ожидаем результаты автопроверки',tone:domainTone,icon:'↗'}
  ];
  setMarkup(document.getElementById('dashboard-metrics'), metrics.map(metric=>`<div class="glass-card dashboard-metric"><div class="dashboard-metric-title"><span>${html(metric.title)}</span><span>${metric.icon}</span></div><strong class="dashboard-tone-${metric.tone}">${html(metric.value)}</strong><p>${html(metric.note)}</p></div>`).join(''));
  document.getElementById('dashboard-updated').textContent = lastStateUpdatedAt ? `Сводка: ${dashboardTime(lastStateUpdatedAt)} · 10 с` : 'Обновление каждые 10 с';
  const checkButton = document.getElementById('dashboard-check');
  checkButton.disabled = running || !tabs.length;
  checkButton.textContent = running ? 'Проверка…' : 'Проверить домены';
  const alerts = [];
  const providerGrid = document.getElementById('dashboard-providers');
  const cards = [];
  for (const tab of tabs) {
    const info = dashboardProviderInfo[tab];
    const access = dashboardAccess(tab);
    const state = appState.diagnostics?.[providerTabs[tab]] || {};
    const busy = diagnosticBusy.has(tab) || state.running;
    const domains = state.rows || [];
    const available = domains.filter(row=>row.status === 'ok').length;
    const domainText = busy ? 'Проверка…' : domains.length ? `Домены ${available}/${domains.length}` : 'Не проверено';
    const domainState = busy ? 'checking' : !domains.length ? 'idle' : available === domains.length ? 'ok' : available ? 'warning' : 'error';
    const badge = domainState === 'ok' ? 'badge-available' : domainState === 'error' ? 'badge-error' : ['checking','warning'].includes(domainState) ? 'badge-checking' : 'badge-pool';
    const quota = dashboardQuota(tab, access.active);
    let limits = quota.map(dashboardQuotaHtml).join('');
    const cfg = appState.providers?.[tab] || {};
    if (tab === 'xpiki') {
      const q = cfg.quota || {};
      const valid = ['ok','stale'].includes(q.status);
      const amount = value => value != null && Number.isFinite(Number(value)) ? Number(value).toLocaleString('ru-RU') : '—';
      let pct = null;
      if (valid) {
        if (q.remaining_percent != null && Number.isFinite(Number(q.remaining_percent))) {
          pct = dashboardPercent(q.remaining_percent);
        } else if (q.quota_limit > 0 && q.remaining_tokens != null) {
          pct = dashboardPercent((q.remaining_tokens / q.quota_limit) * 100);
        }
      }
      const tone = pct == null ? 'muted' : pct === 0 ? 'error' : pct <= 20 ? 'warning' : 'ok';
      limits = `<div class="dashboard-token-balance">
        <div style="display:flex; justify-content:space-between; align-items:baseline;">
          <span>Остаток токенов</span>
          <strong class="dashboard-tone-${tone}" style="font-size:11px; font-weight:700;">${pct != null ? `${pct}%` : ''}</strong>
        </div>
        <strong>${valid ? amount(q.remaining_tokens) : 'Нет данных'}</strong>
        <div class="dashboard-quota-track" style="margin:5px 0 6px 0;">
          <span class="dashboard-fill-${tone}" style="width:${pct ?? 0}%;"></span>
        </div>
        <small>${valid ? `из ${amount(q.quota_limit)}${q.status === 'stale' ? ' · сохранённые данные' : ''}` : 'Обновите квоту во вкладке Xpiki'}</small>
      </div>`;
      if (valid && pct != null && pct <= 20) alerts.push({priority:1,tab,text:`Xpiki: осталось ${pct}% квоты`});
    }
    if (tab === 'deepseek') {
      const q = cfg.balance || {};
      const valid = ['ok','stale'].includes(q.status);
      const amount = value => value != null && Number.isFinite(Number(value)) ? Number(value).toLocaleString('ru-RU',{maximumFractionDigits:2}) : '—';
      const low = valid && (q.is_available === false || (q.total_balance != null && Number(q.total_balance) <= 10));
      const tone = !valid ? 'muted' : q.is_available === false ? 'error' : q.is_available === true ? 'ok' : 'muted';
      limits = `<div class="dashboard-token-balance">
        <div style="display:flex; justify-content:space-between; align-items:baseline;">
          <span>Баланс DeepSeek</span>
          <strong class="dashboard-tone-${tone}" style="font-size:11px; font-weight:700;">${!valid || q.is_available == null ? 'Нет данных' : q.is_available ? 'Доступен' : 'Недоступен'}</strong>
        </div>
        <strong>${valid ? `${amount(q.total_balance)} ${html(q.currency || '')}` : 'Нет данных'}</strong>
        <small>${valid ? `Бонусы ${amount(q.granted_balance)} · пополнено ${amount(q.topped_up_balance)}${q.status === 'stale' ? ' · сохранённые данные' : ''}` : 'Обновите баланс во вкладке DeepSeek'}</small>
      </div>`;
      if (low) alerts.push({priority:1,tab,text:`DeepSeek: баланс почти исчерпан (${amount(q.total_balance)} ${q.currency || ''})`});
    }
    if (tab === 'openrouter') limits = `<div class="dashboard-token-balance"><span>Моделей в OpenCode</span><strong>${cfg.selectedModels?.length || 0}</strong><small>Выбор каталога во вкладке OpenRouter</small></div>`;
    if (tab === 'tokenlavka') {
      const b = cfg.balance || {};
      const valid = ['ok','stale'].includes(b.status);
      const pct = Number.isFinite(Number(b.remaining_percent)) ? Number(b.remaining_percent) : null;
      const amt = v => v != null && Number.isFinite(Number(v)) ? Number(v).toLocaleString('ru-RU',{maximumFractionDigits:2}) : '—';
      const tone = !valid || pct == null ? 'muted' : pct <= 10 ? 'error' : pct <= 25 ? 'warning' : 'ok';
      const fill = pct == null ? 0 : Math.max(0, Math.min(100, pct));
      limits = `<div class="dashboard-token-balance">
        <div style="display:flex;justify-content:space-between;align-items:baseline;"><span>Баланс TokenLavka</span><strong class="dashboard-tone-${tone}" style="font-size:11px;">${!valid ? 'Нет данных' : pct == null ? '—' : pct+'%'}</strong></div>
        <strong>${valid ? `${amt(b.balance)} ед.` : 'Нет данных'}</strong>
        <div class="dashboard-quota-track" style="margin:5px 0 6px 0;"><span class="dashboard-fill-${tone === 'warning' ? 'warning' : tone === 'error' ? 'error' : 'ok'}" style="width:${fill}%;"></span></div>
        <small>Выдано ${amt(b.issued)} · использовано ${amt(b.spent)}${b.status === 'stale' ? ' · сохранённые данные' : ''}</small>
      </div>`;
      if (valid && pct != null && pct <= 10) alerts.push({priority:1,tab,text:`TokenLavka: осталось ${pct}% баланса`});
    }
    if (tab === 'claude') limits = `<div class="dashboard-token-balance"><span>Тариф</span><strong>${html(access.active?.plan || '—')}</strong><small>Данные о лимитах сессии не получены</small></div>`;
    const activeQuota = access.active?.quota || {};
    const quotaNote = tab === 'openai' && activeQuota.last_checked ? `Лимиты: ${dashboardTime(activeQuota.last_checked*1000)}${activeQuota.status === 'stale' ? ' · сохранённые данные' : ''}` : 'Лимиты показаны по последним полученным данным';
    const route = appState.routes?.[providerTabs[tab]] || 'default';
    const card = document.createElement('div');
    card.className = 'glass-card dashboard-provider';
    card.innerHTML = `<div class="dashboard-provider-heading"><span class="dashboard-provider-icon" style="color:${info.color}">${info.icon}</span><h3>${html(info.name)}</h3><span class="badge-pill ${badge}"><span class="connection-indicator ${domainState}"></span>${html(domainText)}</span></div><div class="dashboard-access"><span>${access.connected ? 'Активный доступ' : 'Подключение не настроено'}</span><strong>${html(access.label)}</strong></div><div class="dashboard-provider-limits">${limits}</div>${quota.length ? `<p class="dashboard-quota-note">${html(quotaNote)}</p>` : ''}<div class="dashboard-provider-route"><span>Маршрут</span><strong>${html(routeLabel(route,providerTabs[tab]))}</strong></div><button class="btn-secondary dashboard-provider-open">Открыть ${['xpiki', 'openrouter', 'deepseek', 'tokenlavka'].includes(tab) ? 'провайдера' : 'аккаунты'} →</button>`;
    card.querySelector('button')?.addEventListener('click',()=>switchTab(tab));
    cards.push([tab, card]);
    if (!access.connected) alerts.push({priority:3,tab,text:`${info.name}: ${access.count ? 'активный доступ не подключён' : 'добавьте аккаунт или ключ'}`});
    for (const item of quota) {
      const value = dashboardPercent(item.value);
      if (value != null && value <= 20) alerts.push({priority:value === 0 ? 0 : 4,tab,text:`${info.name}: ${item.label.toLowerCase()} — ${value === 0 ? 'лимит исчерпан' : `осталось ${value}%`}`});
    }
    if (!busy && domains.some(row=>row.status !== 'ok')) alerts.push({priority:2,tab,diagnostics:true,text:`${info.name}: недоступны ${domains.length-available} из ${domains.length} доменов`});
    const auto = autoRouteState(providerTabs[tab]);
    if (['default','auto'].includes(route) && !auto.running && ['unavailable','not-configured'].includes(auto.status)) alerts.push({priority:1,tab,text:`${info.name}: Auto не нашёл доступный маршрут`});
  }
  renderList(providerGrid, cards, '<div class="glass-card dashboard-empty"><h3>Провайдеры выключены</h3><p class="help-text">Включите нужные провайдеры в разделе «Настройки и система».</p></div>');
  const dns = dashboardDns();
  const net = appState.network || {};
  const vlessExit = dashboardVlessExit(net);
  const proxy = appState.config?.proxy ? proxyLabel(appState.config.proxy) : 'Не настроен';
  const proxyStat = dashboardProxyStatus();
  setMarkup(document.getElementById('dashboard-network'), `<div class="dashboard-network-row"><div><strong>VLESS</strong><span>${html(vlessExit)}</span></div><span class="badge-pill ${net.vlessRunning ? 'badge-available' : 'badge-pool'}">● ${net.vlessRunning ? 'Работает' : 'Остановлен'}</span></div><div class="dashboard-network-row"><div><strong>${html(dnsModeLabels[dns.mode] || 'DNS')}</strong><span>${html(dns.server)}</span></div><span class="badge-pill ${dns.status === 'ok' ? 'badge-available' : dns.status === 'error' ? 'badge-error' : dns.status === 'checking' ? 'badge-checking' : 'badge-pool'}">● ${html(dns.label)}</span></div><div class="dashboard-network-row"><div><strong>HTTP(S)-прокси</strong><span>${html(proxy)}</span></div><span class="badge-pill ${proxyStat.badge}">● ${html(proxyStat.label)}</span></div><p class="dashboard-quota-note">Auto сравнивает настроенные маршруты по HTTPS. Прямое подключение исключено.</p>`);
  const usesVless = tabs.some(tab=>appState.routes?.[providerTabs[tab]] === 'vless' || (['default','auto'].includes(appState.routes?.[providerTabs[tab]] || 'default') && autoRouteState(providerTabs[tab]).selected === 'vless'));
  if (!net.vlessRunning && (usesVless || appState.config?.vless_enabled)) alerts.push({priority:0,network:true,text:'VLESS нужен для выбранного маршрута, но туннель остановлен'});
  if (dns.status === 'error') alerts.push({priority:2,network:true,text:'Сохранённый DNS-сервер не прошёл проверку доступности'});
  const attention = document.getElementById('dashboard-attention');
  alerts.sort((a,b)=>a.priority-b.priority);
  renderList(attention, alerts.map(alert => {
    const row = document.createElement('button');
    row.className = 'dashboard-alert';
    row.innerHTML = `<span class="dashboard-alert-dot ${alert.priority === 0 ? 'critical' : ''}"></span><span>${html(alert.text)}</span><span>→</span>`;
    row.addEventListener('click',()=>alert.network ? switchTab('network') : alert.diagnostics ? showDiagnostics(alert.tab) : switchTab(alert.tab));
    return [JSON.stringify([alert.tab, alert.network, alert.diagnostics, alert.text]), row];
  }), `<div class="dashboard-clear"><span>✓</span><strong>${running || !rows.length ? 'Собираем результаты проверок' : 'Нет обнаруженных проблем'}</strong><p>${tabs.length ? 'Статусы и лимиты обновляются автоматически.' : 'Обзор появится после включения провайдеров.'}</p></div>`);
}

// --- Google Tab (Accounts & Quotas) ---
function renderGoogleTab() {
  const container = document.getElementById("google-accounts-list");
  if (!container) return;

  const accounts = appState.accounts || [];


  if (accounts.length === 0) {
    renderList(container, [], `
      <div class="glass-card" style="text-align: center; padding: 40px;">
        <div style="font-size: 36px; margin-bottom: 12px;">📭</div>
        <div style="font-size: 16px; font-weight: 700; color: #fff;">Нет подключенных аккаунтов Google</div>
        <div style="font-size: 12px; color: var(--text-secondary); margin-top: 6px; margin-bottom: 20px;">
          Нажмите кнопку «＋ Добавить аккаунт» вверху для входа через браузер.
        </div>
        <button class="btn-primary" onclick="addGoogleAccount()">＋ Добавить аккаунт</button>
      </div>
    `);
    return;
  }

  // Sort: Active account first
  const sorted = accounts.map((acc, originalIndex) => ({ acc, originalIndex })).sort((a, b) => {
    const aIsActive = a.acc.is_active === true;
    const bIsActive = b.acc.is_active === true;
    return bIsActive - aIsActive;
  });

  renderList(container, sorted.map(({ acc, originalIndex }, index) => {
    const isAct = acc.is_active === true;
    const isEnabled = acc.enabled !== false;
    const isCandidate = acc.candidate !== false;
    const email = acc.email || "unknown@gmail.com";

    // Extract Gemini quotas
    const gemini = (acc.groups || []).find(g => g.name === "gemini") || {};
    const windows = gemini.windows || [];
    const fiveHour = windows.find(w => /5h|5.hour|5ч|short/i.test(String(w.window)))
      || (gemini.remainingPercent != null ? { remainingPercent: gemini.remainingPercent, resetTime: gemini.resetTime } : null);
    const weekly = windows.find(w => /week|7d|нед/i.test(String(w.window)))
      || (gemini.remainingPercent != null ? { remainingPercent: gemini.remainingPercent, resetTime: gemini.resetTime } : null);

    // Extract Claude (Opus / Sonnet) quotas from non-gemini group
    const claudeGroup = (acc.groups || []).find(g => g.name === "non-gemini") || {};
    const claudeWindows = claudeGroup.windows || [];
    const claude5h = claudeWindows.find(w => /5h|5.hour|5ч|short/i.test(String(w.window)))
      || (claudeGroup.remainingPercent != null ? { remainingPercent: claudeGroup.remainingPercent, resetTime: claudeGroup.resetTime } : null);
    const claudeWeekly = claudeWindows.find(w => /week|7d|нед/i.test(String(w.window)))
      || (claudeGroup.remainingPercent != null ? { remainingPercent: claudeGroup.remainingPercent, resetTime: claudeGroup.resetTime } : null);

    const card = document.createElement("div");
    card.className = `glass-card acc-card ${isAct ? 'is-active' : ''} ${!isEnabled ? 'is-disabled' : ''}`;
    if (isAct) {
      card.style.borderColor = "rgba(255, 255, 255, 0.18)";
      card.style.boxShadow = "0 6px 18px rgba(0, 0, 0, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.10)";
    }
    if (!isEnabled) {
      card.style.opacity = "0.75";
    }

    const roleText = !isEnabled
      ? "Аккаунт отключен"
      : isAct
      ? (isCandidate ? "Используется сейчас для Google" : "Используется сейчас (standalone)")
      : isCandidate
      ? "В пуле ротации"
      : "Standalone (ручной выбор)";

    const badgeMarkup = !isEnabled
      ? `<span class="badge-pill badge-pool" style="opacity:0.8;"><span class="dot" style="background:#8b949e"></span> Отключен</span>`
      : isAct
      ? `<span class="badge-pill badge-available"><span class="dot"></span> Активен${!isCandidate ? ' · standalone' : ''}</span>`
      : isCandidate
      ? `<span class="badge-pill badge-pool"><span class="dot"></span> В пуле</span>`
      : `<span class="badge-pill badge-pool"><span class="dot" style="background:#58a6ff"></span> Standalone</span>`;

    card.innerHTML = `
      <div class="acc-top">
        <div class="acc-identity">
          <div class="acc-avatar">G</div>
          <div>
            <div class="acc-email">${html(email)}</div>
            <div class="acc-role">${html(roleText)}</div>
          </div>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          ${badgeMarkup}
        </div>
      </div>

      <div class="quotas-box">
        ${quotaMarkup('Gemini · 5 часов', fiveHour, 'green')}
        ${quotaMarkup('Gemini · неделя', weekly, 'amber')}
        ${quotaMarkup('Claude (Opus / Sonnet) · 5 часов', claude5h, 'cyan')}
        ${quotaMarkup('Claude (Opus / Sonnet) · неделя', claudeWeekly, 'purple')}
      </div>

      <div class="acc-footer">
        <div class="acc-actions">
          ${!isAct && isEnabled ? `<button class="btn-primary" data-action="activate">⭐ Сделать активным</button>` : ''}
          <button class="btn-secondary" data-action="test">🩺 Проверить</button>
          <button class="btn-secondary" data-action="reconnect" title="Обновить OAuth-токены без сброса настроек">🔄 Переподключить</button>
          <button class="btn-secondary" style="color:var(--accent-red);" data-action="delete" aria-label="Удалить аккаунт">🗑</button>
        </div>
        <div class="acc-switches" style="display:flex; align-items:center; gap:14px; flex-wrap:wrap;">
          <label class="switch-label">
            <input type="checkbox" class="switch-input" ${isEnabled ? 'checked' : ''} data-action="toggle-enabled">
            <span>Включен</span>
          </label>
          <label class="switch-label ${!isEnabled ? 'switch-disabled' : ''}">
            <input type="checkbox" class="switch-input" ${isCandidate && isEnabled ? 'checked' : ''} ${!isEnabled ? 'disabled' : ''} data-action="candidate">
            <span>Авторотация</span>
          </label>
        </div>
      </div>
    `;
    const rowIndex = acc.index != null ? Number(acc.index) - 1 : originalIndex;
    card.querySelector('[data-action="activate"]')?.addEventListener('click', () => {
      const current = acc.index != null
        ? (appState.accounts || []).find(item => item.index === acc.index)
        : (appState.accounts || [])[originalIndex];
      const idx = current?.index != null ? Number(current.index) - 1 : rowIndex;
      if (Number.isInteger(idx) && idx >= 0) void activateGoogleAccount(idx);
    });
    card.querySelector('[data-action="test"]')?.addEventListener('click', () => testGoogleAccount(acc.id || acc.email));
    card.querySelector('[data-action="reconnect"]')?.addEventListener('click', () => reconnectGoogleAccount(acc.id || acc.email));
    card.querySelector('[data-action="delete"]')?.addEventListener('click', () => deleteGoogleAccount(acc.id || acc.email));
    card.querySelector('[data-action="toggle-enabled"]')?.addEventListener('change', event => toggleGoogleEnabled(acc.id || acc.email, event.target.checked, event.target));
    card.querySelector('[data-action="candidate"]')?.addEventListener('change', event => toggleCandidate(acc.id || acc.email, event.target.checked, event.target));
    return [acc.id || (acc.email ? `${acc.email}#${acc.index ?? index}` : `row#${acc.index ?? index}`), card];
  }));


}

function renderActiveAccounts() {
  const pools = {google:appState.accounts || [], openai:appState.openaiAccounts || [], claude:appState.claudeAccounts || []};
  for (const [tab, accounts] of Object.entries(pools)) {
    const active = accounts.find(account => account.is_active === true);
    const google = tab === 'google';
    const identity = document.getElementById(google ? 'detail-active-email' : `active-account-${tab}`);
    const status = document.getElementById(google ? 'detail-auth-status' : `active-status-${tab}`);
    const count = document.getElementById(google ? 'detail-total-count' : `active-count-${tab}`);
    identity.textContent = active?.email || active?.name || (accounts.length ? 'Активный аккаунт не определён' : 'Нет аккаунтов');
    status.textContent = active ? '● Активен' : accounts.length ? 'Не выбран' : 'Не подключён';
    status.className = `detail-val ${active ? 'status-good' : ''}`;
    count.textContent = String(accounts.length);
  }
  for (const tab of ['xpiki','openrouter','tokenlavka']) {
    const cfg = appState.providers?.[tab] || {};
    document.getElementById(`active-account-${tab}`).textContent = cfg.hasKey ? `API-ключ ${cfg.keyLabel || 'сохранён'}` : 'Ключ не задан';
    const status = document.getElementById(`active-status-${tab}`);
    status.textContent = cfg.connected ? '● Подключён' : cfg.hasKey ? 'Ключ сохранён · не подключён' : 'Не подключён';
    status.className = `detail-val ${cfg.connected ? 'status-good' : ''}`;
    document.getElementById(`active-count-${tab}`).textContent = cfg.hasKey ? '1' : '0';
  }
}

// --- OpenAI Tab ---
function renderOpenAiTab() {
  const container = document.getElementById("openai-accounts-container");
  if (!container) return;
  const accs = appState.openaiAccounts || [];
  const refreshButton = document.getElementById('btn-openai-refresh');
  refreshButton.disabled = !!appState.openaiRefreshing;
  refreshButton.textContent = appState.openaiRefreshing ? 'Обновление…' : 'Обновить лимиты';
  document.getElementById('openai-refresh-status').textContent = appState.openaiError || appState.openaiNotice || (appState.openaiRefreshing ? 'Запрашиваем лимиты ChatGPT в фоне…' : 'Лимиты обновляются каждые 3 минуты.');

  if (accs.length === 0) {
    renderList(container, [], `
      <div class="glass-card" style="text-align: center; padding: 40px;">
        <div style="font-size: 36px; margin-bottom: 12px;">📭</div>
        <div style="font-size: 16px; font-weight: 700; color: #fff;">Нет подключенных аккаунтов ChatGPT</div>
        <div style="font-size: 12px; color: var(--text-secondary); margin-top: 6px; margin-bottom: 20px;">
          Авторизуйтесь через браузер для подключения GPT-4o и моделей OpenAI к OpenCode.
        </div>
        <button class="btn-primary" onclick="addOpenAiAccount()">＋ Добавить ChatGPT</button>
      </div>
    `);
    return;
  }

  renderList(container, accs.map((acc, index) => {
    const isAct = acc.is_active === true;
    const isEnabled = acc.enabled !== false;
    const isCandidate = acc.candidate !== false;
    const accId = acc.accountId || acc.id || acc.email;

    const card = document.createElement('div');
    card.className = `glass-card acc-card ${isAct ? 'is-active' : ''} ${!isEnabled ? 'is-disabled' : ''}`;
    if (isAct) {
      card.style.borderColor = "rgba(255, 255, 255, 0.18)";
      card.style.boxShadow = "0 6px 18px rgba(0, 0, 0, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.10)";
    }
    if (!isEnabled) {
      card.style.opacity = "0.75";
    }

    const quota = acc.quota || {};
    const valid = quota.status === 'ok' || quota.status === 'stale';
    const primary = quota.window_5h || quota.primary;
    const secondary = quota.window_weekly || quota.secondary;
    const checked = quota.last_checked ? new Date(quota.last_checked * 1000).toLocaleString('ru-RU') : 'ещё не обновлялись';

    const badgeMarkup = !isEnabled
      ? `<span class="badge-pill badge-pool" style="opacity:0.8;"><span class="dot" style="background:#8b949e"></span> Отключен</span>`
      : isAct
      ? `<span class="badge-pill badge-available"><span class="dot"></span> Активен${!isCandidate ? ' · standalone' : ''}</span>`
      : isCandidate
      ? `<span class="badge-pill badge-pool"><span class="dot"></span> В пуле</span>`
      : `<span class="badge-pill badge-pool"><span class="dot" style="background:#58a6ff"></span> Standalone</span>`;

    const planName = (acc.plan_type || quota.plan_type || 'Тариф неизвестен').toUpperCase();
    const roleText = !isEnabled
      ? "Аккаунт отключен"
      : isAct
      ? `${planName} · используется сейчас`
      : isCandidate
      ? `${planName} · в пуле ротации`
      : `${planName} · standalone (ручной выбор)`;

    card.innerHTML = `
      <div class="acc-top">
        <div class="acc-identity">
          <div class="acc-avatar" style="color:#10a37f">◎</div>
          <div>
            <div class="acc-email">${html(acc.email || 'ChatGPT Session')}</div>
            <div class="acc-role">${html(roleText)}</div>
          </div>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          ${badgeMarkup}
        </div>
      </div>
      <div class="quotas-box">
        ${quotaMarkup('ChatGPT · 5 часов', primary, 'green', valid)}
        ${quotaMarkup('ChatGPT · неделя', secondary, 'amber', valid)}
      </div>
      <div class="help-text">Проверено: ${html(checked)}${quota.status === 'stale' ? ' · сохранённые данные, обновление не удалось' : quota.status === 'error' ? ' · запрос лимитов не удался' : ''}${quota.limit_reached ? ' · Лимит исчерпан' : ''}</div>
      <div class="acc-footer">
        <div class="acc-actions">
          ${!isAct && isEnabled ? `<button class="btn-primary" data-action="activate">⭐ Сделать активным</button>` : ''}
          <button class="btn-secondary" data-action="test">⚡ Проверить</button>
          <button class="btn-secondary" data-action="reconnect" title="Обновить OAuth-токены без сброса настроек">🔄 Переподключить</button>
          <button class="btn-secondary" style="color:var(--accent-red);" data-action="delete" aria-label="Удалить аккаунт">🗑</button>
        </div>
        <div class="acc-switches" style="display:flex; align-items:center; gap:14px; flex-wrap:wrap;">
          <label class="switch-label">
            <input type="checkbox" class="switch-input" ${isEnabled ? 'checked' : ''} data-action="toggle-enabled">
            <span>Включен</span>
          </label>
          <label class="switch-label ${!isEnabled ? 'switch-disabled' : ''}">
            <input type="checkbox" class="switch-input" ${isCandidate && isEnabled ? 'checked' : ''} ${!isEnabled ? 'disabled' : ''} data-action="candidate">
            <span>Авторотация</span>
          </label>
        </div>
      </div>
    `;

    card.querySelector('[data-action="activate"]')?.addEventListener('click', () => activateOpenAiAccount(accId));
    card.querySelector('[data-action="test"]')?.addEventListener('click', () => testOpenAiAccount(accId));
    card.querySelector('[data-action="reconnect"]')?.addEventListener('click', () => reconnectOpenAiAccount(accId));
    card.querySelector('[data-action="delete"]')?.addEventListener('click', () => deleteOpenAiAccount(accId));
    card.querySelector('[data-action="toggle-enabled"]')?.addEventListener('change', event => toggleOpenAiEnabled(accId, event.target.checked, event.target));
    card.querySelector('[data-action="candidate"]')?.addEventListener('change', event => toggleOpenAiCandidate(accId, event.target.checked, event.target));
    return [accId || index, card];
  }));
}

async function refreshOpenAiQuotas() {
  try {
    await window.pywebview.api.refresh_openai_quotas();
    await refreshState();
    setTimeout(refreshState, 2000);
  } catch (e) { showToast(`Ошибка обновления лимитов: ${e}`); }
}

// --- Claude Tab ---
function renderClaudeTab() {
  const container = document.getElementById("claude-accounts-container");
  if (!container) return;
  const accs = appState.claudeAccounts || [];

  if (accs.length === 0) {
    renderList(container, [], `
      <div class="glass-card" style="text-align: center; padding: 40px;">
        <div style="font-size: 36px; margin-bottom: 12px;">📭</div>
        <div style="font-size: 16px; font-weight: 700; color: #fff;">Нет подключенных сессий Claude</div>
        <div style="font-size: 12px; color: var(--text-secondary); margin-top: 6px; margin-bottom: 20px;">
          Выполните вход на claude.ai в открывшемся браузере для связки аккаунта с Hub.
        </div>
        <button class="btn-primary" onclick="addClaudeAccount()">＋ Добавить Claude</button>
      </div>
    `);
    return;
  }

  renderList(container, accs.map((acc, index) => {
    const card = document.createElement("div");
    card.className = `glass-card acc-card ${acc.is_active ? 'is-active' : ''}`;
    card.innerHTML = `
      <div class="acc-top">
        <div class="acc-identity">
          <div class="acc-avatar" style="color: #d97706;">✦</div>
          <div>
            <div class="acc-email">${html(acc.email || acc.name || "Claude Session")}</div>
            <div class="acc-role">${html(acc.plan || "Claude Pro")}</div>
          </div>
        </div>
        <span class="badge-pill ${acc.is_active ? 'badge-available' : 'badge-pool'}"><span class="dot"></span> ${acc.is_active ? 'Активен' : 'В пуле'}</span>
      </div>
    `;
    return [acc.id || index, card];
  }));
}

let xpikiFormInitialized = false;
let deepseekFormInitialized = false;
let deepseekModelsInitialized = false;
let deepseekUsageDays = 14;
let openrouterModels = [];
function renderXpikiTab() {
  const cfg = appState.providers?.xpiki;
  if (!cfg) return;
  const badge = document.getElementById('xpiki-connection-status');
  badge.textContent = cfg.connected ? '● Подключён' : 'Не подключён';
  badge.className = `badge-pill ${cfg.connected ? 'badge-available' : 'badge-pool'}`;
  document.getElementById('xpiki-key').placeholder = cfg.hasKey ? 'Ключ сохранён · оставьте пустым для сохранения' : 'Введите API-ключ';
  if (!xpikiFormInitialized) {
    document.getElementById('xpiki-base-url').value = cfg.baseUrl;
    const picker = document.getElementById('xpiki-models');
    renderModelCards(picker, cfg.models || [], cfg.enabledModels || [],
      {hint:'xpiki', suffix:'provider', providerLabel:'Claude API · Xpiki'});
    xpikiFormInitialized = true;
  }
  const quota = cfg.quota || {};
  const valid = ['ok','stale'].includes(quota.status);
  const amount = value => value == null ? 'Нет данных' : Number(value).toLocaleString('ru-RU');
  let pct = null;
  if (valid) {
    if (quota.remaining_percent != null && Number.isFinite(Number(quota.remaining_percent))) {
      pct = dashboardPercent(quota.remaining_percent);
    } else if (quota.quota_limit > 0 && quota.remaining_tokens != null) {
      pct = dashboardPercent((quota.remaining_tokens / quota.quota_limit) * 100);
    }
  }
  const tone = pct == null ? 'muted' : pct === 0 ? 'error' : pct <= 20 ? 'warning' : 'ok';
  document.getElementById('xpiki-quota').innerHTML = `
    <h2>Квота Xpiki</h2>
    <div class="quota-summary">
      <div class="help-text">Осталось<strong>${valid ? amount(quota.remaining_tokens) : 'Нет данных'}</strong></div>
      <div class="help-text">Всего токенов<strong>${valid ? amount(quota.quota_limit) : '—'}</strong></div>
      <div class="help-text">Использовано<strong>${valid ? amount(quota.quota_used) : '—'}</strong></div>
    </div>
    ${valid && pct != null ? `
      <div class="dashboard-quota" style="margin: 14px 0 10px 0;">
        <div style="display:flex; justify-content:space-between; font-size:11px; margin-bottom:6px;">
          <span style="color:var(--text-secondary);">Остаток лимита</span>
          <strong class="dashboard-tone-${tone}">${pct}%</strong>
        </div>
        <div class="dashboard-quota-track">
          <span class="dashboard-fill-${tone}" style="width:${pct}%;"></span>
        </div>
      </div>
    ` : ''}
    <p class="help-text">RPM: ${amount(quota.effective_rpm)} · TPM: ${amount(quota.effective_tpm)}${quota.status === 'stale' ? ' · сохранённые данные' : ''}</p>
  `;
}

async function configureXpiki() {
  const result = document.getElementById('xpiki-result');
  result.textContent = 'Сохранение…';
  try {
    const models = [...document.querySelectorAll('#xpiki-models input:checked')].map(i=>i.value);
    const response = await window.pywebview.api.configure_xpiki(document.getElementById('xpiki-key').value, document.getElementById('xpiki-base-url').value.trim(), models);
    result.textContent = response.message;
    document.getElementById('xpiki-key').value = '';
    await refreshState();
    await refreshXpikiQuota(false);
  } catch (e) { result.textContent = String(e); }
}
async function refreshXpikiQuota(updateStatus = true) {
  const result = document.getElementById('xpiki-result');
  if (updateStatus) result.textContent = 'Обновление квоты…';
  try {
    const quota = await window.pywebview.api.refresh_xpiki_quota();
    if (appState.providers?.xpiki) appState.providers.xpiki.quota = quota;
    renderXpikiTab();
    if (updateStatus) {
      result.textContent = quota.status === 'ok' ? 'Квота обновлена' : quota.error || 'Не удалось получить квоту';
    }
  } catch (e) {
    if (updateStatus) result.textContent = String(e);
  }
}
async function disconnectXpiki() {
  if (!confirm('Отключить Xpiki в OpenCode?')) return;
  try {
    await window.pywebview.api.disconnect_xpiki();
    xpikiFormInitialized = false;
    await refreshState();
    document.getElementById('xpiki-result').textContent = 'Xpiki отключён';
  }
  catch (e) { showToast(String(e)); }
}

function renderDeepSeekTab() {
  const cfg = appState.providers?.deepseek;
  if (!cfg) return;
  const badge = document.getElementById('deepseek-connection-status');
  if (badge) {
    badge.textContent = cfg.connected ? '● Подключён' : cfg.hasKey ? 'Ключ сохранён' : 'Не подключён';
    badge.className = `badge-pill ${cfg.connected ? 'badge-available' : 'badge-pool'}`;
  }
  const keyInput = document.getElementById('deepseek-key');
  if (keyInput) keyInput.placeholder = cfg.hasKey ? 'Ключ сохранён · оставьте пустым для замены' : 'sk-…';
  if (!deepseekFormInitialized) {
    const urlInput = document.getElementById('deepseek-base-url');
    if (urlInput) urlInput.value = cfg.baseUrl || 'https://api.deepseek.com';
    deepseekFormInitialized = true;
  }
  renderDeepSeekModels(cfg);

  const balance = cfg.balance || {};
  const valid = ['ok','stale'].includes(balance.status);
  const amount = value => value != null && Number.isFinite(Number(value))
    ? Number(value).toLocaleString('ru-RU', {maximumFractionDigits: 2}) : 'Нет данных';
  const rawCurrency = balance.currency || '';
  const currency = html(rawCurrency);
  // DeepSeek returns one balance per currency in an unstable order; keep the
  // funded currencies visible even when one of them is zero.
  const otherBalances = valid && Array.isArray(balance.balances)
    ? balance.balances.filter(item => item && item.currency !== balance.currency
        && Number(item.total_balance) > 0)
        .map(item => `${amount(item.total_balance)} ${html(item.currency || '')}`.trim())
    : [];
  const statusText = !valid
    ? (balance.status === 'no_key' ? 'Ключ не задан' : 'Нет данных')
    : balance.is_available == null ? 'Нет данных'
      : balance.is_available ? 'Доступен' : 'Недоступен';
  const statusTone = !valid || balance.is_available == null ? 'muted' : balance.is_available ? 'ok' : 'error';
  const activeKey = document.getElementById('active-account-deepseek');
  if (activeKey) activeKey.textContent = cfg.hasKey ? `API-ключ ${cfg.keyLabel || 'сохранён'}` : 'Ключ не задан';
  const activeStatus = document.getElementById('active-status-deepseek');
  if (activeStatus) {
    activeStatus.textContent = cfg.connected ? '● Подключён' : cfg.hasKey ? 'Ключ сохранён · не подключён' : 'Не подключён';
    activeStatus.className = `detail-val ${cfg.connected ? 'status-good' : ''}`;
  }
  const activeBalance = document.getElementById('active-count-deepseek');
  if (activeBalance) activeBalance.textContent = valid ? `${amount(balance.total_balance)} ${rawCurrency}`.trim() : 'Нет данных';
  const box = document.getElementById('deepseek-balance');
  if (box) {
    setMarkup(box, `
      <h2>Баланс DeepSeek API</h2>
      <div class="quota-summary">
        <div class="help-text">Общий остаток<strong class="dashboard-tone-${statusTone}">${valid ? `${amount(balance.total_balance)} ${currency}` : 'Нет данных'}</strong></div>
        <div class="help-text">Бонусный баланс<strong>${valid ? `${amount(balance.granted_balance)} ${currency}` : '—'}</strong></div>
        <div class="help-text">Пополненный баланс<strong>${valid ? `${amount(balance.topped_up_balance)} ${currency}` : '—'}</strong></div>
      </div>
      <p class="help-text" style="margin-top:12px;">Статус: <strong class="dashboard-tone-${statusTone}">${html(statusText)}</strong>${balance.checked_at ? ` · обновлён ${dashboardTime(balance.checked_at * 1000)}` : ''}${balance.status === 'stale' ? ' · сохранённые данные' : ''}</p>
      ${otherBalances.length ? `<p class="help-text">Также на счету: ${otherBalances.join(' · ')}</p>` : ''}
      ${balance.error ? `<p class="help-text" style="color:var(--accent-red);">${html(balance.error)}</p>` : ''}
    `);
  }
  renderDeepSeekUsage(cfg.usage);
}

function usageMoney(value, currency) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return `${number.toLocaleString('ru-RU', {minimumFractionDigits: 2, maximumFractionDigits: 4})} ${currency || ''}`.trim();
}
function usageTokens(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return '0';
  if (number >= 1e9) return `${(number / 1e9).toLocaleString('ru-RU', {maximumFractionDigits: 2})} млрд`;
  if (number >= 1e6) return `${(number / 1e6).toLocaleString('ru-RU', {maximumFractionDigits: 2})} млн`;
  if (number >= 1e3) return `${(number / 1e3).toLocaleString('ru-RU', {maximumFractionDigits: 1})} тыс.`;
  return number.toLocaleString('ru-RU');
}
function setDeepseekUsagePeriod(days) {
  if (![7, 14, 30].includes(days)) return;
  deepseekUsageDays = days;
  renderDeepSeekUsage(appState.providers?.deepseek?.usage);
}
function renderDeepSeekUsage(usage) {
  const box = document.getElementById('deepseek-usage');
  if (!box) return;
  const periods = [7, 14, 30];
  const periodButtons = period => `<div class="segmented-group usage-period" role="group" aria-label="Период расхода">${periods.map(days =>
    `<button type="button" class="seg-btn ${days === period ? 'active' : ''}" aria-pressed="${String(days === period)}" data-focus-key="${days}" onclick="setDeepseekUsagePeriod(${days})">${days} дн.</button>`).join('')}</div>`;
  if (!usage) {
    setMarkup(box, `<h2>Расход токенов и денег</h2><p class="help-text">Нет данных о расходе DeepSeek в базе OpenCode.</p>`);
    return;
  }
  if (usage.status !== 'ok') {
    setMarkup(box, `<h2>Расход токенов и денег</h2><p class="help-text">${html(usage.error || 'Нет данных о расходе DeepSeek в базе OpenCode')}</p>`);
    return;
  }
  const all = Array.isArray(usage.days) ? usage.days : [];
  const period = deepseekUsageDays;
  const days = all.slice(-period);
  if (!days.length) {
    setMarkup(box, `<h2>Расход токенов и денег</h2><p class="help-text">Нет данных о расходе DeepSeek в базе OpenCode.</p>`);
    return;
  }
  const rawCurrency = usage.currency || 'CNY';
  const currency = html(rawCurrency);
  const sum = key => days.reduce((total, day) => total + (Number(day[key]) || 0), 0);
  const totalCost = sum('cost');
  const totalTokens = sum('tokens_total');
  const totalMessages = sum('messages');
  const unpriced = sum('unpriced_messages');
  const maxCost = Math.max(0, ...days.map(day => Number(day.cost) || 0));
  const maxTokens = Math.max(0, ...days.map(day => Number(day.tokens_total) || 0));
  const percent = (value, max) => max > 0 ? Math.max((Number(value) || 0) > 0 ? 3 : 0, Math.min(100, (Number(value) || 0) / max * 100)) : 0;
  const labelEvery = days.length <= 7 ? 1 : Math.ceil(days.length / 7);
  const dateLabel = iso => {
    const [, month, day] = String(iso).split('-');
    return `${day}.${month}`;
  };
  const columns = days.map((day, index) => {
    const moneyPercent = percent(day.cost, maxCost);
    const tokenPercent = percent(day.tokens_total, maxTokens);
    const tip = [
      dateLabel(day.date),
      `расход ${usageMoney(day.cost, rawCurrency)}${day.cost_usd ? ` (${usageMoney(day.cost_usd, 'USD')} по учёту OpenCode)` : ''}`,
      `токены ${usageTokens(day.tokens_total)}`,
      `вход ${usageTokens(day.tokens_input)} · кэш ${usageTokens(day.tokens_cache_read)}`,
      `выход ${usageTokens(day.tokens_output)} · reasoning ${usageTokens(day.tokens_reasoning)}`,
      `запросов ${day.messages}`,
    ].join(' · ');
    return `<div class="usage-col" title="${html(tip)}">
      <div class="usage-bars">
        <span class="usage-bar usage-bar-money" style="height:${moneyPercent.toFixed(2)}%"></span>
        <span class="usage-bar usage-bar-tokens" style="height:${tokenPercent.toFixed(2)}%"></span>
      </div>
      <span class="usage-day">${index % labelEvery === 0 ? html(dateLabel(day.date)) : ''}</span>
    </div>`;
  }).join('');
  setMarkup(box, `
    <div class="usage-head">
      <h2>Расход токенов и денег</h2>
      ${periodButtons(period)}
    </div>
    <div class="usage-summary">
      <div><span>Деньги</span><strong>${html(usageMoney(totalCost, rawCurrency))}</strong></div>
      <div><span>Токены</span><strong>${usageTokens(totalTokens)}</strong></div>
      <div><span>Запросов</span><strong>${totalMessages.toLocaleString('ru-RU')}</strong></div>
    </div>
    <div class="usage-chart">${columns}</div>
    <div class="usage-legend">
      <span><i class="usage-dot usage-dot-money"></i>Деньги, ${currency} (макс. ${html(usageMoney(maxCost, rawCurrency))})</span>
      <span><i class="usage-dot usage-dot-tokens"></i>Токены (макс. ${usageTokens(maxTokens)})</span>
      <span class="usage-source">По официальному тарифу DeepSeek в ${currency} · токены из базы ${html(usage.source || 'OpenCode')} · пиковые часы ×2</span>
    </div>
    ${unpriced > 0 ? `<p class="help-text usage-warning">Без тарифа DeepSeek: ${unpriced.toLocaleString('ru-RU')} сообщений — их стоимость в деньги не включена.</p>` : ''}
  `);
}

async function configureDeepSeekApi() {
  const result = document.getElementById('deepseek-result');
  if (!window.pywebview?.api) return;
  result.textContent = 'Сохранение ключа, баланс и добавление провайдера в OpenCode…';
  try {
    const key = document.getElementById('deepseek-key').value.trim();
    const baseUrl = document.getElementById('deepseek-base-url').value.trim();
    const response = await window.pywebview.api.configure_deepseek_api(key, baseUrl);
    result.textContent = response.message;
    document.getElementById('deepseek-key').value = '';
    deepseekModelsInitialized = false;
    await refreshState();
  } catch (e) { result.textContent = String(e); }
}
function renderDeepSeekModels(cfg) {
  const picker = document.getElementById('deepseek-models');
  if (!picker || deepseekModelsInitialized) return;
  const models = Array.isArray(cfg?.models) ? cfg.models : [];
  const selected = Array.isArray(cfg?.selectedModels) ? cfg.selectedModels : [];
  picker.innerHTML = '';
  if (!models.length) {
    picker.innerHTML = '<div class="help-text" style="grid-column:1/-1;">Каталог моделей ещё не загружен — сохраните ключ или нажмите «Загрузить каталог».</div>';
  } else {
    renderModelCards(picker, models, selected, {hint:'deepseek', suffix:'context', defaultAll:true});
  }
  const btn = document.getElementById('btn-apply-deepseek');
  if (btn) btn.disabled = !models.length;
  deepseekModelsInitialized = true;
}
async function loadDeepSeekModels() {
  const result = document.getElementById('deepseek-result');
  if (!window.pywebview?.api) return;
  result.textContent = 'Загрузка каталога моделей DeepSeek…';
  try {
    const models = await window.pywebview.api.load_deepseek_models('');
    if (appState.providers?.deepseek) {
      appState.providers.deepseek.models = models;
      appState.providers.deepseek.selectedModels = appState.providers.deepseek.selectedModels || [];
    }
    deepseekModelsInitialized = false;
    renderDeepSeekModels(appState.providers?.deepseek);
    result.textContent = `Каталог обновлён: ${models.length} модел(ей).`;
    await refreshState();
  } catch (e) { result.textContent = String(e); }
}
async function applyDeepSeekModels() {
  const result = document.getElementById('deepseek-result');
  if (!window.pywebview?.api) return;
  const ids = [...document.querySelectorAll('#deepseek-models input:checked')].map(input => input.value);
  if (!ids.length) { result.textContent = 'Выберите хотя бы одну модель DeepSeek'; return; }
  result.textContent = 'Добавление моделей DeepSeek в OpenCode…';
  try {
    const response = await window.pywebview.api.apply_deepseek_models(ids);
    result.textContent = response.message;
    await refreshState();
  } catch (e) { result.textContent = String(e); }
}
async function refreshDeepSeekBalance() {
  const result = document.getElementById('deepseek-result');
  if (!window.pywebview?.api) return;
  result.textContent = 'Обновление баланса…';
  try {
    const balance = await window.pywebview.api.refresh_deepseek_balance();
    if (appState.providers?.deepseek) appState.providers.deepseek.balance = balance;
    renderDeepSeekTab();
    result.textContent = balance.status === 'ok' ? 'Баланс обновлён' : balance.error || 'Не удалось получить баланс';
  } catch (e) { result.textContent = String(e); }
}
async function disconnectDeepSeekApi() {
  if (!confirm('Удалить сохранённый API-ключ DeepSeek?')) return;
  if (!window.pywebview?.api) return;
  try {
    await window.pywebview.api.disconnect_deepseek_api();
    document.getElementById('deepseek-key').value = '';
    deepseekFormInitialized = false;
    deepseekModelsInitialized = false;
    await refreshState();
    document.getElementById('deepseek-result').textContent = 'API-ключ DeepSeek удалён';
  } catch (e) { showToast(String(e)); }
}

let nvidiaBusy = false;
let nvidiaCatalogRevision = 0;
let nvidiaCatalogLoaded = false;
const nvidiaCatalogHint = 'Загрузка каталога не подтверждает, что ключ имеет доступ к генерации.';

function maybeAutoLoadNvidiaCatalog() {
  if (activeTab !== 'nvidia' || nvidiaBusy || nvidiaCatalogLoaded || nvidiaAutoLoadAttempted || !window.pywebview?.api?.load_nvidia_models) return;
  const cfg = appState.providers?.nvidia || {};
  const input = document.getElementById('nvidia-key-input');
  if (!cfg.hasKey || (input && input.value.trim())) return;
  void nvidiaAction('load');
}

const nvidiaVendorStyles = {
  nvidia:{label:'NVIDIA', glyph:'▣', color:'#76b900'},
  meta:{label:'Meta', glyph:'∞', color:'#4a8cff'},
  mistralai:{label:'Mistral AI', glyph:'M', color:'#ff8f3d'},
  google:{label:'Google', glyph:'G', color:'#71a7ff'},
  deepseek:{label:'DeepSeek', glyph:'◈', color:'#5b8cff'},
  'deepseek-ai':{label:'DeepSeek', glyph:'◈', color:'#5b8cff'},
  qwen:{label:'Qwen', glyph:'◆', color:'#a799ff'},
  openai:{label:'OpenAI', glyph:'◎', color:'#42d6a0'},
  microsoft:{label:'Microsoft', glyph:'⊞', color:'#5ab0ff'},
  stabilityai:{label:'Stability AI', glyph:'✦', color:'#d99a43'},
  bytedance:{label:'ByteDance', glyph:'瓣', color:'#f0728f'},
  blackforestlabs:{label:'Black Forest Labs', glyph:'❖', color:'#b29aff'},
};
function nvidiaVendor(modelId) {
  const vendor = String(modelId || '').split('/')[0].toLowerCase();
  return nvidiaVendorStyles[vendor] || {label: vendor || 'NVIDIA NIM', glyph:'◇', color:'#43c7d0'};
}
function nvidiaModelName(modelId) {
  return String(modelId || '').split('/').pop() || String(modelId || '');
}

const extraModelVendorStyles = {
  anthropic:{label:'Anthropic', glyph:'✦', color:'#e6a36b'},
  claude:{label:'Claude', glyph:'✦', color:'#e6a36b'},
  gpt:{label:'OpenAI', glyph:'◎', color:'#42d6a0'},
  gemini:{label:'Google', glyph:'G', color:'#71a7ff'},
  glm:{label:'GLM / Zhipu', glyph:'✧', color:'#5b8cff'},
  zhipu:{label:'GLM / Zhipu', glyph:'✧', color:'#5b8cff'},
  'z-ai':{label:'GLM / Zhipu', glyph:'✧', color:'#5b8cff'},
  grok:{label:'xAI', glyph:'𝕏', color:'#c9d1d9'},
  xai:{label:'xAI', glyph:'𝕏', color:'#c9d1d9'},
  cohere:{label:'Cohere', glyph:'◐', color:'#d99a43'},
  llama:{label:'Meta', glyph:'∞', color:'#4a8cff'},
};
const modelVendorStyles = Object.assign({}, nvidiaVendorStyles, extraModelVendorStyles);
function modelVendorRgb(color) {
  const match = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(String(color || ''));
  return match ? `${parseInt(match[1], 16)}, ${parseInt(match[2], 16)}, ${parseInt(match[3], 16)}` : '67, 199, 208';
}
function modelVendor(modelId, hint) {
  const segments = String(modelId || '').toLowerCase().split(/[/:._-]/).filter(Boolean);
  const candidates = [];
  if (hint) candidates.push(String(hint).toLowerCase());
  candidates.push(...segments);
  for (const candidate of candidates) {
    const key = candidate.replace(/[^a-z0-9-]/g, '');
    if (modelVendorStyles[key]) {
      const style = Object.assign({}, modelVendorStyles[key]);
      style.rgb = style.rgb || modelVendorRgb(style.color);
      return style;
    }
  }
  for (const [key, style] of Object.entries(modelVendorStyles)) {
    if (segments.some(segment => segment.includes(key))) {
      const copy = Object.assign({}, style);
      copy.rgb = copy.rgb || modelVendorRgb(copy.color);
      return copy;
    }
  }
  const fallback = {label: hint || 'Модель', glyph:'◇', color:'#43c7d0'};
  fallback.rgb = modelVendorRgb(fallback.color);
  return fallback;
}
function renderModelCards(list, models, selectedIds, options = {}) {
  if (!list) return;
  const selected = new Set(Array.isArray(selectedIds) ? selectedIds : []);
  const defaultIds = Array.isArray(options.defaultIds) ? options.defaultIds : [];
  const defaultAll = options.defaultAll !== false && !defaultIds.length;
  list.innerHTML = (models || []).map(model => {
    const id = typeof model === 'string' ? model : model.id;
    const name = typeof model === 'string' ? nvidiaModelName(model) : (model.name || nvidiaModelName(id));
    const vendor = modelVendor(id, options.hint);
    const checked = selected.size ? selected.has(id) : (defaultIds.length ? defaultIds.includes(id) : defaultAll);
    const context = model && model.context ? Number(model.context).toLocaleString('ru-RU') : '';
    let meta = '';
    if (options.suffix === 'context' && context) meta = `контекст ${context}`;
    else if (options.suffix === 'provider') meta = options.providerLabel || '';
    return `<label class="model-card${checked ? ' is-selected' : ''}" style="--vendor-color:${html(vendor.color)};--vendor-rgb:${html(vendor.rgb)}" title="${html(id)}">
      <input type="checkbox" class="switch-input card-switch" aria-label="${html(name)}" value="${html(id)}"${checked ? ' checked' : ''}>
      <span class="model-card-logo" aria-hidden="true">${html(vendor.glyph)}</span>
      <span class="model-card-info">
        <span class="model-card-name">${html(name)}</span>
        <span class="model-card-id">${html(id)}</span>
        <span class="model-card-vendor">${html(vendor.label)}</span>
        ${meta ? `<span class="model-card-meta">${html(meta)}</span>` : ''}
      </span>
    </label>`;
  }).join('');
  if (typeof list.querySelectorAll === 'function') {
    list.querySelectorAll('input').forEach(box => box.addEventListener('change', () => {
      if (box.closest) box.closest('.model-card')?.classList.toggle('is-selected', !!box.checked);
    }));
  }
}
function selectedNvidiaModels() {
  return [...document.querySelectorAll('#nvidia-models-list input:checked')].map(input => input.value);
}

function renderNvidiaState() {
  const cfg = appState.providers?.nvidia || {};
  const count = cfg.selectedModels?.length || 0;
  const connected = !!cfg.connected || (cfg.hasKey && count > 0);
  const input = document.getElementById('nvidia-key-input');
  const selected = selectedNvidiaModels();
  input.placeholder = cfg.hasKey ? 'Ключ сохранён · оставьте поле пустым' : 'nvapi-…';
  document.getElementById('nvidia-configured').textContent = cfg.error ||
    (cfg.hasKey ? `Ключ сохранён · моделей в OpenCode: ${count}` : 'Ключ не сохранён');
  document.getElementById('btn-nvidia-load').disabled = nvidiaBusy;
  document.getElementById('btn-nvidia-apply').disabled = nvidiaBusy || !selected.length;
  document.getElementById('btn-nvidia-probe').disabled = nvidiaBusy || selected.length !== 1;
  document.getElementById('btn-nvidia-disconnect').disabled = nvidiaBusy || !(cfg.hasKey || count);

  const badge = document.getElementById('nvidia-connection-status');
  if (badge) {
    const state = connected ? 'ok' : 'idle';
    const label = connected ? 'Подключён' : cfg.hasKey ? 'Ключ сохранён · нет моделей' : 'Не подключён';
    badge.className = `badge-pill ${connected ? 'badge-available' : 'badge-pool'}`;
    setMarkup(badge, `<span class="connection-indicator ${state}"></span> ${html(label)}`);
  }
  const access = document.getElementById('nvidia-access-status');
  if (access) {
    access.textContent = connected ? '● Подключён' : cfg.hasKey ? 'Ключ сохранён · модели не добавлены' : 'Не подключён';
    access.className = `detail-val ${connected ? 'status-good' : ''}`;
  }
  const keyStatus = document.getElementById('nvidia-key-status');
  if (keyStatus) keyStatus.textContent = cfg.hasKey ? 'Сохранён' : 'Не задан';
  const modelCount = document.getElementById('nvidia-model-count');
  if (modelCount) modelCount.textContent = String(count);

  document.querySelectorAll('#nvidia-models-list input').forEach(box => {
    box.disabled = nvidiaBusy;
    box.closest('.nvidia-model-card')?.classList.toggle('is-selected', !!box.checked);
  });
}

function clearNvidiaCatalog() {
  nvidiaCatalogLoaded = false;
  document.getElementById('nvidia-models-list').innerHTML = '';
  const badge = document.getElementById('nvidia-catalog-count');
  if (badge) { badge.textContent = 'Каталог не загружен'; badge.className = 'badge-pill badge-pool'; }
  renderNvidiaState();
}

function resetNvidiaCatalog() {
  nvidiaCatalogRevision++;
  nvidiaAutoLoadAttempted = false;
  clearNvidiaCatalog();
  setText(document.getElementById('nvidia-status'), nvidiaCatalogHint);
  maybeAutoLoadNvidiaCatalog();
}

async function nvidiaAction(action) {
  const api = window.pywebview?.api;
  if (!api || nvidiaBusy) return;
  if (action === 'disconnect' && !confirm('Удалить ключ NVIDIA NIM и отключить модели в обеих копиях Hub?')) return;
  const input = document.getElementById('nvidia-key-input');
  const status = document.getElementById('nvidia-status');
  const revision = nvidiaCatalogRevision;
  const key = input.value;
  const isCurrent = () => revision === nvidiaCatalogRevision && input.value === key;
  const selections = selectedNvidiaModels();
  if ((action === 'probe' && selections.length !== 1) || (action === 'apply' && !selections.length)) return;
  if (action === 'load') nvidiaAutoLoadAttempted = true;
  nvidiaBusy = true;
  renderNvidiaState();
  status.textContent = 'Выполняется…';
  try {
    if (action === 'load') {
      const models = await api.load_nvidia_models(key.trim());
      if (!isCurrent()) return;
      const list = document.getElementById('nvidia-models-list');
      const configured = new Set(nvidiaCatalogLoaded ? selections : appState.providers?.nvidia?.selectedModels || []);
      nvidiaCatalogLoaded = true;
      if (!models.length) {
        list.innerHTML = '<p class="help-text">Каталог NVIDIA NIM вернул только нечатные модели (embeddings, rerank, safety). Попробуйте другой ключ или обновите каталог позже.</p>';
      } else {
        list.innerHTML = models.map(model => {
          const vendor = nvidiaVendor(model);
          const checked = configured.has(model);
          return `<label class="nvidia-model-card${checked ? ' is-selected' : ''}" style="--nvidia-vendor:${html(vendor.color)}" title="${html(model)}">
            <input type="checkbox" class="switch-input nvidia-card-switch" aria-label="${html(model)}" value="${html(model)}"${checked ? ' checked' : ''}>
            <span class="nvidia-model-logo" aria-hidden="true">${html(vendor.glyph)}</span>
            <span class="nvidia-model-info">
              <span class="nvidia-model-name">${html(nvidiaModelName(model))}</span>
              <span class="nvidia-model-id">${html(model)}</span>
              <span class="nvidia-model-vendor">${html(vendor.label)} · NIM</span>
            </span>
          </label>`;
        }).join('');
        list.querySelectorAll('input').forEach(box => box.addEventListener('change', renderNvidiaState));
      }
      const badge = document.getElementById('nvidia-catalog-count');
      if (badge) { badge.textContent = `В каталоге: ${models.length}`; badge.className = 'badge-pill badge-available'; }
      status.textContent = `Загружено моделей: ${models.length}. Для проверки доступа запустите генерацию.`;
    } else if (action === 'probe') {
      const [model] = selections;
      if (await api.probe_nvidia_model(model) === false) throw new Error('Проверка генерации не удалась');
      if (isCurrent()) status.textContent = `${model}: NVIDIA вернула результат генерации.`;
    } else {
      const next = action === 'apply'
        ? await api.apply_nvidia_models(selections)
        : await api.disconnect_nvidia();
      (appState.providers ||= {}).nvidia = next;
      if (action === 'disconnect') {
        if (isCurrent()) input.value = '';
        clearNvidiaCatalog();
      }
      if (action === 'disconnect' || isCurrent()) status.textContent = action === 'apply'
        ? `Добавлено моделей: ${next.selectedModels.length}. Выберите NVIDIA NIM в OpenCode Desktop.`
        : 'NVIDIA NIM отключён.';
      if (action === 'apply' && isCurrent()) input.value = '';
      await refreshState();
    }
  } catch (e) {
    if (isCurrent()) {
      if (action === 'load') clearNvidiaCatalog();
      status.textContent = e?.message || String(e);
    }
  } finally {
    nvidiaBusy = false;
    renderNvidiaState();
    maybeAutoLoadNvidiaCatalog();
  }
}

function renderOpenRouterState() {
  const cfg = appState.providers?.openrouter;
  if (!cfg) return;
  document.getElementById('openrouter-key-input').placeholder = cfg.hasKey ? 'Ключ сохранён · можно загрузить каталог' : 'sk-or-v1-…';
}
async function loadOpenRouterModels() {
  const output = document.getElementById('openrouter-status-text');
  output.textContent = 'Проверка ключа и загрузка бесплатных моделей…';
  try {
    openrouterModels = await window.pywebview.api.load_openrouter_models(document.getElementById('openrouter-key-input').value);
    document.getElementById('openrouter-key-input').value = '';
    const list = document.getElementById('openrouter-models-list');
    list.innerHTML = '';
    const configured = appState.providers?.openrouter?.selectedModels || [];
    renderModelCards(list, openrouterModels, configured, {hint:'openrouter', suffix:'context', defaultAll:true});
    document.getElementById('btn-apply-openrouter').disabled = !openrouterModels.length;
    output.textContent = `Ключ проверен. Бесплатных моделей: ${openrouterModels.length}. Выберите нужные и добавьте в OpenCode.`;
    await refreshState();
  } catch (e) { output.textContent = String(e); }
}
async function applyOpenRouterModels() {
  const output = document.getElementById('openrouter-status-text');
  try {
    const ids = [...document.querySelectorAll('#openrouter-models-list input:checked')].map(i=>i.value);
    await window.pywebview.api.apply_openrouter_models(ids);
    output.textContent = `В OpenCode добавлено моделей: ${ids.length}`;
    await refreshState();
  } catch (e) { output.textContent = String(e); }
}
async function disconnectOpenRouter() {
  if (!confirm('Удалить сохранённый ключ OpenRouter из Hub и OpenCode?')) return;
  try {
    await window.pywebview.api.disconnect_openrouter();
    document.getElementById('openrouter-models-list').innerHTML = '';
    document.getElementById('btn-apply-openrouter').disabled = true;
    document.getElementById('openrouter-status-text').textContent = 'OpenRouter отключён';
    await refreshState();
  } catch (e) { showToast(String(e)); }
}

// --- TokenLavka Tab ---
function renderTokenLavkaState() {
  const cfg = appState.providers?.tokenlavka;
  if (!cfg) return;
  const balanceBox = document.getElementById('tokenlavka-balance');
  if (balanceBox) {
    const b = cfg.balance || {};
    const valid = ['ok','stale'].includes(b.status);
    const num = v => v != null && Number.isFinite(Number(v))
      ? Number(v).toLocaleString('ru-RU', {maximumFractionDigits: 2}) : '—';
    const pct = Number.isFinite(Number(b.remaining_percent)) ? Number(b.remaining_percent) : null;
    const tone = !valid ? 'muted' : pct == null ? 'muted' : pct <= 10 ? 'error' : pct <= 25 ? 'warning' : 'ok';
    const fill = pct == null ? 0 : Math.max(0, Math.min(100, pct));
    balanceBox.innerHTML = `
      <div class="progress-head" style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px;">
        <strong style="font-size:22px;color:var(--text-primary);">${valid ? num(b.balance) : '—'} <span class="muted small">ед. осталось</span></strong>
        <strong class="dashboard-tone-${tone}" style="font-size:13px;">${!valid ? 'Нет данных' : pct == null ? '—' : pct + '% доступно'}</strong>
      </div>
      <div class="progress-track"><div class="progress-fill-${tone === 'warning' ? 'amber' : tone === 'error' ? 'red' : 'emerald'}" style="width:${fill}%;"></div></div>
      <div class="kv-rows" style="margin-top:12px;">
        <div class="kv"><span class="muted">Выдано</span><b>${valid ? num(b.issued) : '—'}</b></div>
        <div class="kv"><span class="muted">Использовано</span><b>${valid ? num(b.spent) : '—'}</b></div>
        <div class="kv"><span class="muted">Зарезервировано</span><b>${valid && b.reserved ? num(b.reserved) : '—'}</b></div>
      </div>
      ${b.checked_at ? `<p class="help-text" style="margin-top:10px;">Обновлено ${new Date(b.checked_at*1000).toLocaleString('ru-RU')}${b.status === 'stale' ? ' · сохранённые данные' : ''}</p>` : ''}
      ${b.error ? `<p class="help-text" style="color:var(--accent-red);">${html(b.error)}</p>` : ''}
    `;
  }
  const keyInput = document.getElementById('tokenlavka-key-input');
  if (keyInput) keyInput.placeholder = cfg.hasKey ? 'Ключ сохранён · оставьте пустым для замены' : 'sk-…';
  const models = Array.isArray(cfg.models) ? cfg.models : [];
  const list = document.getElementById('tokenlavka-models-list');
  if (list && !list.dataset.ready) {
    if (models.length) {
      renderModelCards(list, models, cfg.selectedModels || [],
        {hint:'tokenlavka', suffix:'context', defaultIds:['gpt-6-luna']});
      list.dataset.ready = '1';
    } else {
      list.innerHTML = '<div class="help-text" style="grid-column:1/-1;">Каталог моделей пуст — проверьте ключ или обновите состояние.</div>';
    }
  }
  const btn = document.getElementById('btn-apply-tokenlavka');
  if (btn) btn.disabled = !models.length;
}
async function checkTokenLavkaKey() {
  const output = document.getElementById('tokenlavka-status-text');
  if (!window.pywebview?.api) return;
  output.textContent = 'Проверка ключа…';
  try {
    const res = await window.pywebview.api.check_tokenlavka_key(document.getElementById('tokenlavka-key-input').value);
    output.textContent = res.message;
    if (res.ok) await refreshState();
  } catch (e) { output.textContent = String(e); }
}
async function applyTokenLavkaModels() {
  const output = document.getElementById('tokenlavka-status-text');
  if (!window.pywebview?.api?.configure_tokenlavka_api) return;
  const models = Array.isArray(appState.providers?.tokenlavka?.models) ? appState.providers.tokenlavka.models : [];
  if (!models.length) {
    if (output) output.textContent = 'Каталог моделей TokenLavka пуст — невозможно применить выбор.';
    return;
  }
  const ids = [...document.querySelectorAll('#tokenlavka-models-list input:checked')].map(i => i.value);
  if (!ids.length) {
    if (output) output.textContent = 'Выберите хотя бы одну модель TokenLavka';
    return;
  }
  try {
    const key = document.getElementById('tokenlavka-key-input').value.trim();
    const res = await window.pywebview.api.configure_tokenlavka_api(key, ids);
    if (output) output.textContent = res.message;
    if (res.ok) {
      document.getElementById('tokenlavka-key-input').value = '';
      const list = document.getElementById('tokenlavka-models-list');
      if (list) delete list.dataset.ready;
      await refreshState();
    }
  } catch (e) { if (output) output.textContent = String(e); }
}
async function refreshTokenLavkaBalance() {
  const btn = document.getElementById('btn-refresh-tokenlavka-balance');
  if (btn) btn.disabled = true;
  try {
    const balance = await window.pywebview.api.refresh_tokenlavka_balance();
    if (appState.providers?.tokenlavka) appState.providers.tokenlavka.balance = balance;
    renderTokenLavkaState();
  } catch (e) { showToast(String(e)); }
  finally { if (btn) btn.disabled = false; }
}
async function disconnectTokenLavka() {
  if (!confirm('Удалить сохранённый ключ TokenLavka из Hub и OpenCode?')) return;
  try {
    await window.pywebview.api.disconnect_tokenlavka();
    const list = document.getElementById('tokenlavka-models-list');
    if (list) { list.innerHTML = ''; delete list.dataset.ready; }
    const btn = document.getElementById('btn-apply-tokenlavka');
    if (btn) btn.disabled = true;
    document.getElementById('tokenlavka-status-text').textContent = 'TokenLavka отключена';
    await refreshState();
  } catch (e) { showToast(String(e)); }
}

// --- Settings Tab ---
let settingsDirty = false;
function markSettingsDirty() { settingsDirty = true; }
function renderSettingsTab() {
  const cfg = appState.config || {};
  if (settingsDirty) return;
  const strat = cfg.account_selection_strategy || "hybrid";
  selectStrategy(strat, false);

  const swTray = document.getElementById("switch-close-to-tray");
  if (swTray) swTray.checked = cfg.close_to_tray !== false;
  const swAuto = document.getElementById("switch-autostart");
  if (swAuto) swAuto.checked = cfg.autostart_on_login === true;
  for (const item of Object.values(providerSettings)) document.getElementById(`provider-enabled-${item.key}`).checked = cfg.providers_visibility?.[item.key] !== false;
  if (activeTab === 'settings') void refreshStorageStats();
}

function selectStrategy(strat, save = true) {
  ["hybrid", "sticky", "round-robin"].forEach(s => {
    const btn = document.getElementById(`strat-${s}`);
    if (btn) {
      btn.classList.toggle("active", s === strat);
      btn.setAttribute("aria-pressed", String(s === strat));
    }
  });

  const descs = {
    hybrid: "⭐ Рекомендуется: сохраняет контекст сессии на одном аккаунте, но плавно ротирует при исчерпании лимитов.",
    sticky: "📌 Последовательная: работает с одним аккаунтом до полного отказа, затем переходит к следующему.",
    "round-robin": "🔄 Равномерная: распределяет каждый новый запрос по очереди между всеми аккаунтами."
  };
  const descEl = document.getElementById("strat-desc");
  if (descEl) descEl.textContent = descs[strat] || "";

  if (save && window.pywebview?.api?.set_strategy) {
    window.pywebview.api.set_strategy(strat).then(async res => {
      if (res === false || (res && res.ok === false)) {
        showToast(res?.message || 'Не удалось обновить стратегию выбора');
        await refreshState();
        return;
      }
      showToast(`Стратегия выбора обновлена: ${strat}`);
      await refreshState();
    }).catch(async e => {
      showToast(`Ошибка смены стратегии: ${e?.message || e}`);
      await refreshState();
    });
  }
}

async function saveSettings() {
  if (!window.pywebview?.api) return;
  try {
    const visibility = Object.fromEntries(Object.values(providerSettings).map(item=>[item.key, document.getElementById(`provider-enabled-${item.key}`).checked]));
    const swTray = document.getElementById("switch-close-to-tray");
    const swAuto = document.getElementById("switch-autostart");
    const ok = await window.pywebview.api.save_general_settings({
      close_to_tray: swTray ? swTray.checked : true,
      autostart_on_login: swAuto ? swAuto.checked : false,
      providers_visibility: visibility
    });
    if (!ok) throw new Error('Не удалось сохранить настройки');
    settingsDirty = false;
    await refreshState();
    document.getElementById('provider-settings-result').textContent = 'Настройки провайдеров сохранены. Для обновления выбора моделей в OpenCode может потребоваться его перезапуск.';
    showToast("Настройки успешно сохранены");
  } catch (e) {
    showToast(`Ошибка сохранения: ${e}`);
  }
}

// --- OpenCode system actions ---
let pluginInstallInProgress = false;

async function restartOpenCode() {
  if (pluginInstallInProgress || !window.pywebview?.api) return;
  const btn = document.getElementById('btn-restart-opencode');
  const label = btn ? btn.querySelector('span') : null;
  const originalText = label ? label.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.classList.toggle('is-restarting', true);
    if (label) label.textContent = 'Перезапуск…';
  }
  showToast("Перезапуск окна и фонового сервера OpenCode...");
  try {
    const ok = await runOpenCodePatchChange(() => window.pywebview.api.restart_opencode());
    if (!ok) throw new Error('Перезапуск не завершён');
    showToast('OpenCode и фоновый сервер перезапущены');
  } catch (e) {
    showToast(`Ошибка перезапуска OpenCode: ${e}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.toggle('is-restarting', false);
      if (label) label.textContent = originalText;
    }
    setTimeout(refreshState, 1500);
    void refreshOpenCodePatchStatuses();
  }
}

async function restartHub() {
  if (!window.pywebview?.api?.restart_hub) return;
  const btn = document.getElementById('btn-restart-hub');
  const originalText = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Перезапуск…';
  }
  showToast('Перезапуск AI HUB...');
  try {
    const res = await window.pywebview.api.restart_hub();
    if (!res?.ok) {
      throw new Error(res?.message || 'Не удалось перезапустить Hub');
    }
  } catch (e) {
    if (btn) {
      btn.disabled = false;
      btn.textContent = originalText;
    }
    showToast(`Ошибка перезапуска Hub: ${e?.message || e}`);
  }
}

async function addRouterPlans(button) {
  if (!window.pywebview?.api) return;
  button.disabled = true;
  const status = document.getElementById('router-plans-status');
  try {
    status.textContent = await window.pywebview.api.add_router_plans();
  } catch (e) {
    status.textContent = `Ошибка настройки 9router: ${e?.message || e}`;
  } finally {
    button.disabled = false;
  }
}

async function fixSessionTitle() {
  if (!window.pywebview?.api) return;
  showToast("Проверка подписи сессий opencode/big-pickle...");
  try {
    const res = await window.pywebview.api.fix_session_title();
    showToast(res || "Настройка проверена");
  } catch (e) { showToast(`Ошибка настройки подписи сессий: ${e?.message || e}`); }
}

async function installOpenCodePlugin() {
  if (pluginInstallInProgress || patchStatusBusy) return;
  const api = window.pywebview?.api;
  const btn = document.getElementById('btn-install-plugin');
  const statusEl = document.getElementById('plugin-install-status');
  const report = message => {
    if (statusEl) setText(statusEl, message);
    showToast(message);
  };
  if (typeof api?.install_opencode_plugin !== 'function') {
    report('Установка плагина недоступна в этой версии Hub. Обновите Hub и повторите попытку.');
    return;
  }

  const buttons = ['btn-install-plugin', 'btn-fix-plugin', 'btn-antigravity-patch', 'btn-restart-opencode']
    .map(id => document.getElementById(id)).filter(Boolean);
  if (buttons.some(button => button.disabled)) return;
  const originalHtml = btn?.innerHTML;
  pluginInstallInProgress = true;
  for (const button of buttons) button.disabled = true;
  if (btn) btn.textContent = 'Установка…';
  if (statusEl) setText(statusEl, 'Установка плагина OpenCode…');

  // Installation can replace a missing/older bundle, so do not reuse its
  // last confirmed state if the fresh syntax check is unavailable.
  confirmedPluginStatus = null;
  try {
    try {
      const res = await runOpenCodePatchChange(() => api.install_opencode_plugin());
      report(res?.message || (res?.ok ? 'Плагин OpenCode установлен.' : 'Не удалось установить плагин OpenCode.'));
    } catch (e) {
      report(`Ошибка установки плагина OpenCode: ${e?.message || e}`);
    }
    await refreshOpenCodePatchStatuses();
  } finally {
    if (btn) btn.innerHTML = originalHtml;
    for (const button of buttons) button.disabled = false;
    pluginInstallInProgress = false;
  }
}

async function fixOpenCodePlugin() {
  if (pluginInstallInProgress || !window.pywebview?.api?.fix_opencode_plugin) return;
  const btn = document.getElementById('btn-fix-plugin');
  const statusEl = document.getElementById('plugin-fix-status');
  const originalHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span>⏳</span> Применение...';
  }
  if (statusEl) statusEl.textContent = 'Применение патча к плагину OpenCode…';
  try {
    const res = await runOpenCodePatchChange(() => window.pywebview.api.fix_opencode_plugin());
    const message = res?.message || 'Не удалось получить результат применения патча.';
    if (statusEl) statusEl.textContent = message;
    showToast(message);
    await refreshOpenCodePatchStatuses();
    if (res?.ok && res?.changed?.length) {
      if (confirm(`${message}\n\nПерезапустить OpenCode сейчас, чтобы изменения вступили в силу?`)) {
        await restartOpenCode();
      }
    }
  } catch (e) {
    if (statusEl) statusEl.textContent = String(e);
    showToast(`Ошибка патча плагина: ${e}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  }
}

async function applyAntigravityPatch() {
  if (pluginInstallInProgress || !window.pywebview?.api?.apply_antigravity_patch) return;
  const btn = document.getElementById('btn-antigravity-patch');
  const statusEl = document.getElementById('antigravity-patch-status');
  const originalHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span>⏳</span> Применение...';
  }
  if (statusEl) statusEl.textContent = 'Применение патча совместимости Antigravity…';
  try {
    const res = await runOpenCodePatchChange(() => window.pywebview.api.apply_antigravity_patch());
    const message = res?.message || 'Не удалось получить результат применения патча Antigravity.';
    if (statusEl) statusEl.textContent = message;
    showToast(message);
    await refreshOpenCodePatchStatuses();
    if (res?.ok && res?.changed?.length) {
      if (confirm(`${message}\n\nПерезапустить OpenCode сейчас, чтобы изменения вступили в силу?`)) {
        await restartOpenCode();
      }
    }
  } catch (e) {
    if (statusEl) statusEl.textContent = String(e);
    showToast(`Ошибка патча Antigravity: ${e}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  }
}

function renderPatchBadge(id, label, state) {
  const badge = document.getElementById(id);
  if (!badge) return;
  const badgeClass = state === 'patched' ? 'badge-available'
    : state === 'pending' ? 'badge-checking'
    : state === 'unavailable' ? 'badge-pool'
    : 'badge-error';
  const className = `badge-pill ${badgeClass}`;
  if (badge.className !== className) badge.className = className;
  setMarkup(badge, `<span class="dot"></span> ${label}`);
}

let confirmedPluginStatus = null;
const missingPluginHint = 'Плагин не найден. Сначала нажмите «Установить плагин».';

function renderPluginFixStatus(res) {
  if (!res) return;
  const state = res.state || 'error';
  if (state === 'unavailable' && confirmedPluginStatus) res = confirmedPluginStatus;
  else if (state !== 'unavailable') confirmedPluginStatus = res;
  const displayState = res.state || 'error';
  const label = displayState === 'patched' ? 'Фикс активен'
    : displayState === 'unsupported' ? 'Структура не подтверждена'
    : displayState === 'pending' ? 'Требуется фикс'
    : displayState === 'syntax_error' ? 'Ошибка синтаксиса JS'
    : displayState === 'unavailable' ? 'Проверка недоступна'
    : displayState === 'missing' ? 'Плагин не найден'
    : 'Ошибка проверки';
  renderPatchBadge('plugin-fix-badge', label, displayState);
  const statusEl = document.getElementById('plugin-fix-status');
  if (statusEl) setText(statusEl, displayState === 'missing' ? missingPluginHint : res.message || '');
  const warningEl = document.getElementById('plugin-fix-warning');
  if (!warningEl) return;
  const detail = [res.installed_version && `установлена ${res.installed_version}`,
    res.expected_version && `ранее проверена ${res.expected_version}`,
    res.reason].filter(Boolean).join(' · ');
  const show = !['patched', 'unavailable', 'missing'].includes(displayState)
    && res.found !== 0 && (displayState === 'unsupported' || res.degraded);
  const display = show ? '' : 'none';
  if (warningEl.style.display !== display) warningEl.style.display = display;
  setText(warningEl, show
    ? `Внимание: работа патча плагина не подтверждена${detail ? ` (${detail})` : ''}. Google-запросы могут получать 429 при живой квоте. Обновите Hub и нажмите «Применить фикс плагина».`
    : '');
}

function renderAntigravityPatchStatus(res) {
  if (!res) return;
  const state = res.state || 'error';
  const label = state === 'patched' ? 'Идентичность настроена'
    : state === 'pending' ? 'Требуется фикс идентичности'
    : state === 'missing' ? 'Плагин не найден'
    : 'Ошибка проверки идентичности';
  renderPatchBadge('antigravity-patch-badge', label, state);
  const statusEl = document.getElementById('antigravity-patch-status');
  if (statusEl) setText(statusEl, state === 'missing' ? missingPluginHint : res.message || '');
}

let patchStatusFlight = null;
let patchStatusRevision = 0;
let patchStatusBusy = 0;
async function runOpenCodePatchChange(action) {
  patchStatusRevision++;
  patchStatusBusy++;
  try {
    return await action();
  } finally {
    patchStatusBusy--;
  }
}

async function readPatchStatus(api, method, label) {
  if (!api[method]) return null;
  try {
    const result = await api[method]();
    return result?.state ? result : {state: 'error', message: label};
  } catch (e) {
    return {state: 'error', message: `${label}: ${e?.message || e}`};
  }
}

function openCodePatchesApplied(plugin, identity) {
  const states = [plugin, identity];
  if (states.every(state => state === 'patched')) return true;
  if (states.some(state => state && state !== 'patched' && state !== 'unavailable')) return false;
  return null;
}

// Share one snapshot across settings, the timer and Google account actions.
// A mutation invalidates any in-flight reply and waits for a fresh check.
function refreshOpenCodePatchStatuses() {
  const api = window.pywebview?.api;
  if (!api || patchStatusBusy) return Promise.resolve(null);
  const revision = patchStatusRevision;
  if (patchStatusFlight) {
    return patchStatusFlight.revision === revision
      ? patchStatusFlight.promise
      : patchStatusFlight.promise.then(refreshOpenCodePatchStatuses);
  }
  const promise = Promise.all([
    readPatchStatus(api, 'get_opencode_plugin_status', 'Ошибка проверки плагина'),
    readPatchStatus(api, 'get_antigravity_patch_status', 'Ошибка проверки идентичности Antigravity'),
  ]).then(([plugin, identity]) => {
    if (revision !== patchStatusRevision) return null;
    renderPluginFixStatus(plugin);
    renderAntigravityPatchStatus(identity);
    const shownPluginState = plugin?.state === 'unavailable' ? confirmedPluginStatus?.state : plugin?.state;
    const showDisclaimer = openCodePatchesApplied(shownPluginState, identity?.state) === false;
    const disclaimer = document.getElementById('google-patch-disclaimer');
    const display = showDisclaimer ? '' : 'none';
    if (showDisclaimer) {
      const missing = shownPluginState === 'missing' || (!shownPluginState && identity?.state === 'missing');
      const title = document.getElementById('google-patch-disclaimer-title');
      const text = document.getElementById('google-patch-disclaimer-text');
      if (title) setText(title, missing ? 'Плагин OpenCode не установлен' : 'Работа патчей OpenCode не подтверждена');
      if (text) setText(text, missing
        ? 'Для работы Google-аккаунта в OpenCode откройте «Настройки → OpenCode и система» и нажмите «Установить плагин».'
        : 'Добавленный Google-аккаунт может не заработать: OpenCode может обновляться сам и сбрасывать патчи. Откройте «Настройки → OpenCode и система» и примените фикс плагина и патч Antigravity.');
    }
    if (disclaimer && disclaimer.style.display !== display) disclaimer.style.display = display;
    // Keep the prior display during a syntax-check outage, but do not use an
    // old failure to warn about the just-completed Google login.
    return openCodePatchesApplied(plugin?.state, identity?.state);
  }).finally(() => { patchStatusFlight = null; });
  patchStatusFlight = {revision, promise};
  return promise;
}

async function openFolder(type) {
  if (!window.pywebview?.api?.open_folder) return;
  try {
    const ok = await window.pywebview.api.open_folder(type);
    if (ok === false) showToast('Папка не найдена или недоступна');
  } catch (e) {
    showToast(`Не удалось открыть папку: ${e?.message || e}`);
  }
}

// --- Storage & System Cleanup Center ---
async function refreshStorageStats() {
  if (!window.pywebview?.api?.get_storage_stats) return;
  try {
    const stats = await window.pywebview.api.get_storage_stats();
    if (!stats) return;
    const rootEl = document.getElementById('storage-root-path');
    if (rootEl) rootEl.textContent = stats.root_path;
    const binEl = document.getElementById('storage-bin-size');
    if (binEl) binEl.textContent = stats.bin_size_str;
    const browserEl = document.getElementById('storage-browser-size');
    if (browserEl) browserEl.textContent = stats.browser_size_str;
    const logEl = document.getElementById('storage-log-size');
    if (logEl) logEl.textContent = stats.log_size_str;
    const totalEl = document.getElementById('storage-total-size');
    if (totalEl) totalEl.textContent = stats.total_size_str;
  } catch {}
}

async function openHubDataDir() {
  if (!window.pywebview?.api?.open_hub_data_dir) return;
  try {
    const ok = await window.pywebview.api.open_hub_data_dir();
    if (ok === false) showToast('Директория данных недоступна');
  } catch (e) {
    showToast(`Не удалось открыть директорию данных: ${e?.message || e}`);
  }
}

async function cleanLogsAndCache() {
  if (!window.pywebview?.api?.clean_logs_and_cache) return;
  const statusEl = document.getElementById('storage-status-text');
  if (statusEl) statusEl.textContent = 'Очистка логов и кэша...';
  try {
    const res = await window.pywebview.api.clean_logs_and_cache();
    if (statusEl) statusEl.textContent = res.message;
    showToast(res.message);
    await refreshStorageStats();
  } catch (e) {
    if (statusEl) statusEl.textContent = String(e);
    showToast(`Ошибка очистки: ${e}`);
  }
}

async function cleanBrowserProfiles() {
  if (!window.pywebview?.api?.clean_browser_profiles) return;
  if (!confirm('Сбросить сохранённые профили браузеров (сессии Claude)?\nПотребуется повторный вход в веб-сессию.')) return;
  const statusEl = document.getElementById('storage-status-text');
  if (statusEl) statusEl.textContent = 'Очистка профилей браузера...';
  try {
    const res = await window.pywebview.api.clean_browser_profiles();
    if (statusEl) statusEl.textContent = res.message;
    showToast(res.message);
    await refreshStorageStats();
  } catch (e) {
    if (statusEl) statusEl.textContent = String(e);
    showToast(`Ошибка очистки профилей: ${e}`);
  }
}

async function uninstallHubCompletely() {
  if (!window.pywebview?.api?.uninstall_hub_completely) return;
  if (appState.desktopInstaller) {
    try {
      const result = await window.pywebview.api.uninstall_hub_completely();
      showToast(result?.message || 'Используйте «Установленные приложения» Windows.');
    } catch (e) {
      showToast(`Не удалось открыть настройки Windows: ${e}`);
    }
    return;
  }
  const answer = prompt('Удалить известные локальные файлы Hub и настройки его плагина? Нестандартные хранилища, история и общие учётные данные OpenCode сохранятся.\n\nДля подтверждения введите DELETE:');
  if (answer !== 'DELETE') {
    showToast('Удаление отменено');
    return;
  }
  showToast('Удаление AI HUB из системы...');
  try {
    const res = await window.pywebview.api.uninstall_hub_completely(answer);
    alert(res?.message || 'Не удалось завершить очистку.');
    if (res?.ok) {
      window.close();
    }
  } catch (e) {
    alert(`Ошибка деинсталляции: ${e}`);
  }
}

// --- Account Actions ---
const accountLogins = new Set();
async function loginAccount(provider, method, label) {
  if (!window.pywebview?.api) return;
  if (accountLogins.has(provider)) {
    showToast(`Вход в ${label} уже выполняется — завершите его в браузере или подождите таймаут`);
    return;
  }
  accountLogins.add(provider);
  showToast(`Ожидание входа в ${label} через браузер...`);
  try {
    const result = await window.pywebview.api[method]();
    showToast((result.status === 'error' ? 'Ошибка входа: ' : '') + result.message);
    await refreshState();
    return result;
  } catch (e) {
    showToast(`Ошибка входа: ${e}`);
    return null;
  } finally {
    accountLogins.delete(provider);
  }
}

async function addGoogleAccount() {
  // Check immediately: an OpenCode self-update may have removed the patches.
  void refreshOpenCodePatchStatuses();
  const result = await loginAccount('google', 'add_google_account', 'Google');
  if (!result || result.status === 'error') return;
  const applied = await refreshOpenCodePatchStatuses();
  if (applied === false) {
    showToast(confirmedPluginStatus?.state === 'missing'
      ? 'Плагин OpenCode не найден — нажмите «Установить плагин» в «Настройки → OpenCode и система»'
      : '⚠️ Патчи OpenCode не активны — примените их в «Настройки → OpenCode и система»');
  }
}

async function reconnectGoogleAccount(id) {
  if (!window.pywebview?.api || accountLogins.has('google')) {
    if (accountLogins.has('google')) showToast('Вход в Google уже выполняется в браузере');
    return;
  }
  accountLogins.add('google');
  showToast('Открываем браузер для переподключения Google...');
  try {
    const res = await window.pywebview.api.reconnect_google_account(id);
    if (!res || res.status === 'error') {
      showToast(res?.message || 'Ошибка переподключения Google');
      return;
    }
    showToast(res.message || 'Google аккаунт переподключён');
    await refreshState();
  } catch (e) {
    showToast(`Ошибка переподключения Google: ${e?.message || e}`);
  } finally {
    accountLogins.delete('google');
  }
}

async function activateGoogleAccount(idx) {
  if (!window.pywebview?.api) return;
  try {
    const ok = await window.pywebview.api.activate_google_account(idx);
    if (!ok) throw new Error('Не удалось сохранить выбор');
    await refreshState();
    showToast('Активный Google-аккаунт переключён');
  } catch (e) { showToast(`Ошибка переключения: ${e}`); }
}

async function deleteGoogleAccount(id) {
  if (!confirm("Удалить этот Google аккаунт из пула?")) return;
  if (!window.pywebview?.api) return;
  try {
    await window.pywebview.api.delete_google_account(id);
    showToast("Аккаунт удален");
    await refreshState();
  } catch (e) { showToast(`Ошибка удаления: ${e?.message || e}`); }
}

async function testGoogleAccount(id) {
  if (!window.pywebview?.api) return;
  showToast("Тестирование токена и квот...");
  try {
    const res = await window.pywebview.api.test_google_account(id);
    showToast(res || "Аккаунт активен и отвечает");
    await refreshState();
  } catch (e) { showToast(`Ошибка проверки: ${e?.message || e}`); }
}

async function toggleGoogleEnabled(id, enabled, input = null) {
  if (!window.pywebview?.api) {
    if (input) input.checked = !enabled;
    return;
  }
  if (input) input.disabled = true;
  try {
    const res = await window.pywebview.api.toggle_google_enabled(id, enabled);
    if (res === false || (res && res.ok === false)) {
      if (input) input.checked = !enabled;
      showToast(res?.message || `Не удалось ${enabled ? 'включить' : 'отключить'} Google аккаунт`);
      await refreshState();
      return;
    }
    showToast(`Google аккаунт ${enabled ? "включен" : "отключен"}`);
    await refreshState();
  } catch (e) {
    if (input) input.checked = !enabled;
    showToast(`Ошибка переключения: ${e?.message || e}`);
  } finally {
    if (input) input.disabled = false;
  }
}

async function toggleCandidate(id, enabled, input = null) {
  if (!window.pywebview?.api) {
    if (input) input.checked = !enabled;
    return;
  }
  if (input) input.disabled = true;
  try {
    const res = await window.pywebview.api.toggle_google_candidate(id, enabled);
    if (res === false || (res && res.ok === false)) {
      if (input) input.checked = !enabled;
      showToast(res?.message || `Не удалось ${enabled ? 'включить' : 'отключить'} авторотацию`);
      await refreshState();
      return;
    }
    showToast(`Авторотация ${enabled ? "включена" : "отключена"}`);
    await refreshState();
  } catch (e) {
    if (input) input.checked = !enabled;
    showToast(`Ошибка переключения: ${e?.message || e}`);
  } finally {
    if (input) input.disabled = false;
  }
}

async function activateOpenAiAccount(id) {
  if (!window.pywebview?.api) return;
  try {
    const activated = await window.pywebview.api.activate_openai_account(id);
    if (activated === false) {
      showToast("Не удалось переключить ChatGPT в OpenCode");
      await refreshState();
      return;
    }
    showToast("Активный аккаунт ChatGPT переключен");
    await refreshState();
  } catch (e) { showToast(`Ошибка переключения ChatGPT: ${e?.message || e}`); }
}

async function testOpenAiAccount(id) {
  if (!window.pywebview?.api) return;
  showToast("Проверка генерации ChatGPT модели...");
  try {
    const res = await window.pywebview.api.test_openai_account(id);
    showToast(res || "Аккаунт отвечает");
    await refreshState();
  } catch (e) { showToast(`Ошибка проверки ChatGPT: ${e?.message || e}`); }
}

async function deleteOpenAiAccount(id) {
  if (!confirm("Удалить этот ChatGPT аккаунт из пула?")) return;
  if (!window.pywebview?.api) return;
  try {
    await window.pywebview.api.delete_openai_account(id);
    showToast("ChatGPT аккаунт удалён");
    await refreshState();
  } catch (e) { showToast(`Ошибка удаления ChatGPT: ${e?.message || e}`); }
}

async function toggleOpenAiEnabled(id, enabled, input = null) {
  if (!window.pywebview?.api) {
    if (input) input.checked = !enabled;
    return;
  }
  if (input) input.disabled = true;
  try {
    const res = await window.pywebview.api.toggle_openai_enabled(id, enabled);
    if (res === false || (res && res.ok === false)) {
      if (input) input.checked = !enabled;
      showToast(res?.message || `Не удалось ${enabled ? 'включить' : 'отключить'} ChatGPT аккаунт`);
      await refreshState();
      return;
    }
    showToast(`ChatGPT аккаунт ${enabled ? "включен" : "отключен"}`);
    await refreshState();
  } catch (e) {
    if (input) input.checked = !enabled;
    showToast(`Ошибка переключения ChatGPT: ${e?.message || e}`);
  } finally {
    if (input) input.disabled = false;
  }
}

async function toggleOpenAiCandidate(id, enabled, input = null) {
  if (!window.pywebview?.api) {
    if (input) input.checked = !enabled;
    return;
  }
  if (input) input.disabled = true;
  try {
    const res = await window.pywebview.api.toggle_openai_candidate(id, enabled);
    if (res === false || (res && res.ok === false)) {
      if (input) input.checked = !enabled;
      showToast(res?.message || `Не удалось ${enabled ? 'включить' : 'отключить'} авторотацию ChatGPT`);
      await refreshState();
      return;
    }
    showToast(`Авторотация ChatGPT ${enabled ? "включена" : "отключена"}`);
    await refreshState();
  } catch (e) {
    if (input) input.checked = !enabled;
    showToast(`Ошибка переключения ChatGPT: ${e?.message || e}`);
  } finally {
    if (input) input.disabled = false;
  }
}

async function addOpenAiAccount() {
  await loginAccount('openai', 'add_openai_account', 'ChatGPT');
}

async function reconnectOpenAiAccount(id) {
  if (!window.pywebview?.api || accountLogins.has('openai')) {
    if (accountLogins.has('openai')) showToast('Вход в ChatGPT уже выполняется в браузере');
    return;
  }
  accountLogins.add('openai');
  showToast('Открываем браузер для переподключения ChatGPT...');
  try {
    const res = await window.pywebview.api.reconnect_openai_account(id);
    if (!res || res.status === 'error') {
      showToast(res?.message || 'Ошибка переподключения ChatGPT');
      return;
    }
    showToast(res.message || 'ChatGPT аккаунт переподключён');
    await refreshState();
  } catch (e) {
    showToast(`Ошибка переподключения ChatGPT: ${e?.message || e}`);
  } finally {
    accountLogins.delete('openai');
  }
}

async function addClaudeAccount() {
  await loginAccount('claude', 'add_claude_account', 'Claude');
}

let updateCheckInFlight = false;
let pendingUpdateCommit = '';
let dismissedUpdateCommit = '';

function setUpdateStatusText(text, isHighlight = false) {
  const statusEl = document.getElementById('hub-update-status');
  if (!statusEl) return;
  statusEl.textContent = text || '';
  statusEl.style.color = isHighlight ? 'var(--accent-cyan)' : 'var(--text-muted)';
}

function showUpdateBanner(message, commit) {
  pendingUpdateCommit = commit || '';
  const banner = document.getElementById('hub-update-banner');
  const msgEl = document.getElementById('hub-update-banner-message');
  if (!banner || !msgEl) return;
  msgEl.textContent = message || 'Доступно обновление AI HUB';
  banner.style.display = 'flex';
}

function hideUpdateBanner() {
  const banner = document.getElementById('hub-update-banner');
  if (banner) banner.style.display = 'none';
}

function dismissUpdateBanner() {
  if (pendingUpdateCommit) dismissedUpdateCommit = pendingUpdateCommit;
  hideUpdateBanner();
}

async function applyAvailableUpdate() {
  if (!window.pywebview?.api || !pendingUpdateCommit) return;
  const applyBtn = document.getElementById('btn-apply-update-banner');
  const originalText = applyBtn ? applyBtn.textContent : '';
  if (applyBtn) {
    applyBtn.disabled = true;
    applyBtn.textContent = 'Загрузка...';
  }
  showToast("Загрузка и установка обновления с GitHub...");
  try {
    const updateRes = await window.pywebview.api.apply_update(pendingUpdateCommit);
    if (updateRes && updateRes.ok) {
      hideUpdateBanner();
      if (updateRes.closing) {
        showToast(updateRes.message || "Установщик запущен, AI HUB закрывается...");
      } else {
        alert(updateRes.message || "Проверьте изменения перед перезапуском AI HUB.");
      }
    } else {
      alert(`Не удалось установить обновление:\n${updateRes?.message || 'Ошибка обновления'}`);
    }
  } catch (e) {
    alert(`Не удалось установить обновление:\n${e?.message || e}`);
  } finally {
    if (applyBtn) {
      applyBtn.disabled = false;
      applyBtn.textContent = originalText || 'Обновить сейчас';
    }
  }
}

async function checkUpdates(options = {}) {
  const silent = Boolean(options && options.silent);
  if (!window.pywebview?.api || updateCheckInFlight) return;
  updateCheckInFlight = true;
  const btn = document.getElementById('btn-check-updates');
  const originalHtml = btn ? btn.innerHTML : '';
  if (btn && !silent) {
    btn.disabled = true;
    btn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block; vertical-align:middle; margin-right:6px; animation: spin 1s linear infinite;"><path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2"/></svg><span>Проверка...</span>`;
  }
  if (!silent) showToast("Проверка обновлений с GitHub...");
  try {
    const res = await window.pywebview.api.check_updates();
    if (res && res.has_update) {
      setUpdateStatusText(res.message, true);
      if (!silent || res.remote_commit !== dismissedUpdateCommit) {
        showUpdateBanner(res.message, res.remote_commit);
      }
      if (!silent && confirm(`${res.message}\n\nЗагрузить и применить обновление сейчас?`)) {
        pendingUpdateCommit = res.remote_commit || '';
        await applyAvailableUpdate();
      }
    } else if (res && res.status === 'error') {
      setUpdateStatusText(res.message || 'Ошибка проверки обновлений', false);
      if (!silent) showToast(res.message || "Не удалось проверить обновления");
    } else {
      pendingUpdateCommit = '';
      hideUpdateBanner();
      const upToDateMsg = res?.message || "У вас установлена последняя версия";
      setUpdateStatusText(upToDateMsg, false);
      if (!silent) showToast(upToDateMsg);
    }
  } catch (e) {
    if (!silent) showToast(`Ошибка проверки обновлений: ${e}`);
  } finally {
    updateCheckInFlight = false;
    if (btn && !silent) {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  }
}

// --- Backup & Profile Transfer ---
function requestBackupPassword(exporting) {
  const dialog = document.getElementById('backup-password-dialog');
  const input = document.getElementById('backup-password');
  if (dialog.open) return Promise.resolve(null);
  document.getElementById('backup-password-title').textContent = exporting
    ? 'Пароль для новой резервной копии' : 'Пароль резервной копии';
  input.autocomplete = exporting ? 'new-password' : 'current-password';
  dialog.returnValue = '';
  input.value = '';
  return new Promise(resolve => {
    const form = document.getElementById('backup-password-form');
    let password = null;
    function onSubmit(event) {
      event.preventDefault();
      password = input.value;
      dialog.close();
    }
    dialog.addEventListener('close', () => {
      input.value = '';
      form.removeEventListener('submit', onSubmit);
      resolve(password);
    }, {once: true});
    form.addEventListener('submit', onSubmit);
    dialog.showModal();
  });
}

async function exportBackup() {
  if (!window.pywebview?.api?.export_backup) return;
  const statusEl = document.getElementById('backup-status-text');
  const pwd = await requestBackupPassword(true);
  if (pwd === null) {
    if (statusEl) statusEl.textContent = 'Экспорт отменён';
    return;
  }
  if (statusEl) statusEl.textContent = 'Сохранение резервной копии…';
  showToast('Экспорт профилей и настроек…');
  try {
    const res = await window.pywebview.api.export_backup(pwd);
    if (res && res.ok) {
      if (statusEl) statusEl.textContent = res.message;
      showToast(res.message);
    } else if (res && res.cancelled) {
      if (statusEl) statusEl.textContent = 'Экспорт отменён';
    } else {
      if (statusEl) statusEl.textContent = res?.message || 'Ошибка экспорта';
      showToast(res?.message || 'Ошибка экспорта');
    }
  } catch (e) {
    if (statusEl) statusEl.textContent = String(e);
    showToast(`Ошибка экспорта: ${e}`);
  }
}

async function importBackup() {
  if (!window.pywebview?.api?.import_backup) return;
  const statusEl = document.getElementById('backup-status-text');
  if (statusEl) statusEl.textContent = 'Чтение файла резервной копии…';
  try {
    let res = await window.pywebview.api.import_backup();
    if (res && res.requires_password) {
      const pwd = await requestBackupPassword(false);
      if (!pwd) {
        if (statusEl) statusEl.textContent = 'Импорт отменён (не указан пароль)';
        showToast('Импорт отменён: не указан пароль');
        return;
      }
      res = await window.pywebview.api.import_backup(res.import_token, pwd);
    }
    if (res && (res.ok || res.partial)) {
      if (statusEl) statusEl.textContent = res.message;
      showToast(res.message);
      settingsDirty = false;
      const providerSettingsResult = document.getElementById('provider-settings-result');
      if (providerSettingsResult) providerSettingsResult.textContent = '';
      networkFormInitialized = false;
      xpikiFormInitialized = false;
      deepseekFormInitialized = false;
      deepseekModelsInitialized = false;
      const tlList = document.getElementById('tokenlavka-models-list');
      if (tlList) delete tlList.dataset.ready;
      await refreshState();
    } else if (res && res.cancelled) {
      if (statusEl) statusEl.textContent = 'Импорт отменён';
    } else {
      if (statusEl) statusEl.textContent = res?.message || 'Ошибка импорта';
      showToast(res?.message || 'Ошибка импорта');
    }
  } catch (e) {
    if (statusEl) statusEl.textContent = String(e);
    showToast(`Ошибка импорта: ${e}`);
  }
}

// ============================================================================
// INITIALIZATION
// ============================================================================
let hubInitialized = false;
function initializeHub() {
  if (hubInitialized || !window.pywebview?.api) return;
  hubInitialized = true;
  console.log("PyWebView bridge ready");
  document.getElementById('network-settings')?.addEventListener('input', renderDnsStatus);
  refreshState();
  void refreshOpenCodePatchStatuses();
  // Auto refresh loop every 10 seconds. Include the plugin patch status so a
  // successful startup self-heal is reflected without reloading the page.
  setInterval(() => {
    void refreshState();
    void refreshOpenCodePatchStatuses();
  }, 10000);
  // Automatic background update check shortly after launch and every 6 hours.
  setTimeout(() => void checkUpdates({ silent: true }), 4000);
  setInterval(() => void checkUpdates({ silent: true }), 6 * 60 * 60 * 1000);
}
window.addEventListener('pywebviewready', initializeHub);
initializeHub();
