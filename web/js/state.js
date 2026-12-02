import { api, getBootstrapCacheKey, localDate, onApiMutate } from '../api.js?v=9';

const viewCache = new Map();
const activeControllers = new Map();
let bootstrapRefreshPromise = null;

onApiMutate(() => {
  viewCache.clear();
});

export const state = {
  mode: 'local',
  settings: null,
  lookups: null,
  dashboardMonth: localDate().slice(0, 7),
  dashboardScope: 'all',
  dashboardMonths: 6,
  inputMode: 'quick',
  preview: [],
  pendingID: null,
  planMonth: localDate().slice(0, 7),
  peopleFilter: 'active',
  tx: {
    search: '', kind: '', category: '', payment: '', account: '', contact: '',
    from: '', to: '', min: '', max: '', sort: '', preset: 'month', month: localDate().slice(0, 7),
    offset: 0, selected: new Set(), filtersOpen: false,
  },
};

export function invalidateViewCache() {
  viewCache.clear();
}

export function abortSlot(slot) {
  const prev = activeControllers.get(slot);
  if (prev) prev.abort();
  const ctrl = new AbortController();
  activeControllers.set(slot, ctrl);
  return ctrl.signal;
}

export async function cachedApi(path, slot = '') {
  if (viewCache.has(path)) return viewCache.get(path);
  const signal = slot ? abortSlot(slot) : undefined;
  const data = await api(path, signal ? { signal } : {});
  viewCache.set(path, data);
  return data;
}

function hydrateBase(data) {
  if (!data?.settings || !Array.isArray(data.categories) || !Array.isArray(data.payments) || !Array.isArray(data.accounts)) return false;
  state.mode = data.mode || state.mode || 'local';
  state.settings = data.settings;
  state.lookups = {
    categories: data.categories,
    payments: data.payments,
    accounts: data.accounts,
    contacts: Array.isArray(data.contacts) ? data.contacts : [],
  };
  const status = document.querySelector('#connectionStateDesktop');
  if (status) status.textContent = state.mode === 'cloud' ? 'Cloud · signed in' : 'Local & private';
  return true;
}

function cachedBase() {
  try {
    const cached = JSON.parse(localStorage.getItem(getBootstrapCacheKey()) || 'null');
    return cached?.version === 3 && hydrateBase(cached.data) ? cached.data : null;
  } catch {
    localStorage.removeItem(getBootstrapCacheKey());
    return null;
  }
}

function saveBase(data) {
  try {
    localStorage.setItem(getBootstrapCacheKey(), JSON.stringify({ version: 3, saved_at: Date.now(), data }));
  } catch {
    // Storage unavailable in private browsing; ignore safely.
  }
}

export async function refreshBase(onUpdate) {
  if (bootstrapRefreshPromise) return bootstrapRefreshPromise;
  bootstrapRefreshPromise = api('/api/bootstrap')
    .then(data => {
      if (!hydrateBase(data)) throw new Error('Invalid startup data');
      saveBase(data);
      if (onUpdate) onUpdate();
      return data;
    })
    .finally(() => { bootstrapRefreshPromise = null; });
  return bootstrapRefreshPromise;
}

export async function loadBase(onUpdate) {
  if (state.lookups && state.settings) return;
  const cached = cachedBase();
  if (!cached) {
    await refreshBase(onUpdate);
    return;
  }
  if (onUpdate) onUpdate();
  refreshBase(onUpdate).catch(() => {
    const status = document.querySelector('#connectionStateDesktop');
    if (status) status.textContent = 'Offline · cached UI';
  });
}

export async function reloadLookups() {
  state.lookups = null;
  localStorage.removeItem(getBootstrapCacheKey());
  await refreshBase();
}
