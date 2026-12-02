import { api, localDate } from './api.js?v=9';
import { initRouter, setActiveNav } from './router.js?v=9';
import { invalidateViewCache, loadBase, state } from './js/state.js?v=9';
import { el } from './js/ui.js?v=9';
import { renderDashboard } from './js/views/dashboard.js?v=9';
import { renderAdd } from './js/views/add.js?v=9';
import { renderTransactions } from './js/views/transactions.js?v=9';
import { renderPlan } from './js/views/plan.js?v=9';
import { renderPeople } from './js/views/people.js?v=9';
import {
  renderBackup,
  renderFavorites,
  renderManage,
  renderMore,
  renderPending,
  renderRecurring,
  renderSettings,
} from './js/views/more.js?v=9';

const root = document.querySelector('#app');
let viewCleanup = () => {};
const setViewCleanup = fn => { viewCleanup = fn; };

function resolvedTheme() {
  const saved = state.settings?.theme || 'system';
  if (saved === 'light' || saved === 'dark') return saved;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function syncThemeChrome() {
  const dark = resolvedTheme() === 'dark';
  const meta = document.querySelector('#themeColor');
  const toggle = document.querySelector('#themeToggle');
  if (meta) meta.setAttribute('content', dark ? '#000000' : '#f7f7f8');
  if (toggle) {
    const saved = state.settings?.theme || 'system';
    toggle.textContent = saved === 'system' ? '◐' : dark ? '☾' : '☀';
    toggle.setAttribute('title', `Theme: ${saved[0].toUpperCase()}${saved.slice(1)}`);
    toggle.setAttribute('aria-label', `Theme: ${saved}. Change theme`);
  }
}

function applySettings() {
  const theme = state.settings?.theme || 'system';
  if (theme === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.dataset.theme = theme;
  document.body.classList.toggle('compact', state.settings?.compact_rows === 'true');
  syncThemeChrome();
}

function showError(error) {
  if (error?.name === 'AbortError') return;
  root.replaceChildren(el('div', { class: 'card error' }, error?.message || 'Something went wrong.'));
}

async function render(route) {
  viewCleanup();
  viewCleanup = () => {};
  window.scrollTo(0, 0);
  const primary = ['dashboard', 'transactions', 'add', 'plan', 'people', 'more'].includes(route) ? route : 'more';
  setActiveNav(primary);
  root.replaceChildren(el('div', { class: 'card' }, 'Loading…'));
  try {
    await loadBase(applySettings);
    localStorage.setItem('expenseflow.last_route', route);
    if (route === 'dashboard') return await renderDashboard(root, setViewCleanup);
    if (route === 'add') return await renderAdd(root);
    if (route === 'transactions') return await renderTransactions(root);
    if (route === 'plan') return await renderPlan(root);
    if (route === 'people') return await renderPeople(root);
    if (route === 'more') return renderMore(root);
    if (route === 'settings') return renderSettings(root, applySettings);
    if (route === 'manage') return await renderManage(root);
    if (route === 'recurring') return await renderRecurring(root);
    if (route === 'favorites') return await renderFavorites(root);
    if (route === 'pending') return await renderPending(root);
    if (route === 'backup') return await renderBackup(root);
    location.hash = '#/dashboard';
  } catch (error) {
    showError(error);
  }
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  let reloading = false;
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading || sessionStorage.getItem('expenseflow.sw.reloaded') === '1') return;
    reloading = true;
    sessionStorage.setItem('expenseflow.sw.reloaded', '1');
    location.reload();
  });
  try {
    const registration = await navigator.serviceWorker.register('/sw.js?v=9', { updateViaCache: 'none' });
    registration.update().catch(() => {});
  } catch {
    // Service worker optional
  }
}

async function boot() {
  await loadBase(applySettings);
  applySettings();
  registerServiceWorker();

  const today = localDate();
  if (localStorage.getItem('expenseflow.recurring.processed') !== today) {
    try {
      const res = await api('/api/recurring/process', { method: 'POST', body: { until: today } });
      localStorage.setItem('expenseflow.recurring.processed', today);
      if (res?.created > 0) invalidateViewCache();
    } catch {
      // Retry next load
    }
  }

  document.querySelector('#themeToggle')?.addEventListener('click', () => {
    const current = state.settings.theme || 'system';
    const next = current === 'system' ? 'light' : current === 'light' ? 'dark' : 'system';
    state.settings.theme = next;
    applySettings();
    api('/api/settings', { method: 'PUT', body: { theme: next } }).catch(() => {});
  });

  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if ((state.settings?.theme || 'system') === 'system') syncThemeChrome();
  });

  if (!location.hash) {
    const start = state.settings.start_page || 'dashboard';
    location.hash = start === 'last' ? `#/${localStorage.getItem('expenseflow.last_route') || 'dashboard'}` : `#/${start}`;
  }
  initRouter(render);
}

boot().catch(showError);
