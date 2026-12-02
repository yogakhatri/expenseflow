import { api, localDate } from '../../api.js?v=9';
import { currentQuery } from '../../router.js?v=9';
import { abortSlot, reloadLookups, state } from '../state.js?v=9';
import {
  accountName,
  categoryName,
  contactName,
  el,
  fmtDate,
  KIND_META,
  money,
  monthRange,
  openEditor,
  pageTitle,
  paymentName,
  selectFor,
  shiftMonth,
  toast,
  toPaise,
  transactionPayload,
  weekRange,
} from '../ui.js?v=9';

function applyPreset(name) {
  const f = state.tx;
  f.preset = name;
  f.offset = 0;
  f.selected.clear();
  const today = localDate();
  if (name === 'today') {
    f.from = f.to = today;
    f.month = today.slice(0, 7);
  } else if (name === 'week') {
    [f.from, f.to] = weekRange();
  } else if (name === 'month') {
    f.month = today.slice(0, 7);
    [f.from, f.to] = monthRange(f.month);
  } else if (name === 'prev_month') {
    f.month = shiftMonth(today.slice(0, 7), -1);
    [f.from, f.to] = monthRange(f.month);
  } else if (name === '3m') {
    const start = new Date();
    start.setMonth(start.getMonth() - 2, 1);
    f.from = fmtDate(start);
    f.to = today;
  } else if (name === 'year') {
    f.from = `${today.slice(0, 4)}-01-01`;
    f.to = today;
  } else if (name === 'picked_month') {
    [f.from, f.to] = monthRange(f.month);
  } else {
    f.from = f.to = '';
  }
}

function hydrateFiltersFromUrl() {
  const q = currentQuery();
  if (![...q.keys()].length) return;
  const f = state.tx;
  f.search = q.get('search') || '';
  f.kind = q.get('kind') || '';
  f.category = q.get('category') || '';
  f.payment = q.get('payment') || '';
  f.account = q.get('account') || '';
  f.contact = q.get('contact') || '';
  f.sort = q.get('sort') || '';
  f.min = q.get('min') ? String(Number(q.get('min')) / 100) : '';
  f.max = q.get('max') ? String(Number(q.get('max')) / 100) : '';
  f.offset = 0;
  f.selected.clear();
  if (q.get('month')) {
    f.month = q.get('month');
    f.preset = f.month === localDate().slice(0, 7) ? 'month' : f.month === shiftMonth(localDate().slice(0, 7), -1) ? 'prev_month' : 'picked_month';
    [f.from, f.to] = monthRange(f.month);
  } else if (q.get('from') || q.get('to')) {
    f.from = q.get('from') || '';
    f.to = q.get('to') || '';
    f.preset = 'custom';
  }
}

function transactionQuery(includeLimit = true) {
  const f = state.tx;
  const params = new URLSearchParams();
  if (includeLimit) {
    params.set('limit', '51');
    params.set('offset', String(f.offset));
  }
  if (f.search) params.set('search', f.search);
  if (f.kind) params.set('kind', f.kind);
  if (f.category) params.set('category', f.category);
  if (f.payment) params.set('payment', f.payment);
  if (f.account) params.set('account', f.account);
  if (f.contact) params.set('contact', f.contact);
  if (f.from) params.set('from', f.from);
  if (f.to) params.set('to', f.to);
  if (f.min) params.set('min', String(toPaise(f.min)));
  if (f.max) params.set('max', String(toPaise(f.max)));
  if (f.sort) params.set('sort', f.sort);
  return params;
}

export async function renderTransactions(root) {
  hydrateFiltersFromUrl();
  if (!state.tx.from && !state.tx.to && state.tx.preset === 'month') applyPreset('month');

  const exportBtn = el('button', { class: 'btn', type: 'button' }, 'Export filtered CSV');
  exportBtn.onclick = () => { location.href = `/api/export?${transactionQuery(false).toString()}`; };
  root.replaceChildren(pageTitle('Transactions', 'Search, filter month-by-month, convert CC bills & export.', [exportBtn, el('a', { class: 'btn primary', href: '#/add' }, '+ Add')]));

  const f = state.tx;
  const search = el('input', { placeholder: 'Search description, notes or person…', value: f.search });
  const activeFilterCount = [f.search, f.kind, f.category, f.payment, f.account, f.contact, f.min, f.max, f.sort].filter(Boolean).length
    + (f.preset === 'custom' && (f.from || f.to) ? 1 : 0);
  const filterButton = el('button', { class: 'btn', type: 'button' }, activeFilterCount ? `Filters (${activeFilterCount})` : 'Filters');

  const monthPrev = el('button', { type: 'button', title: 'Previous month' }, '‹');
  const monthInput = el('input', { type: 'month', value: f.month || localDate().slice(0, 7) });
  const monthNext = el('button', { type: 'button', title: 'Next month' }, '›');
  const setPickedMonth = m => { f.month = m; applyPreset('picked_month'); renderTransactions(root); };
  monthPrev.onclick = () => setPickedMonth(shiftMonth(monthInput.value || localDate().slice(0, 7), -1));
  monthNext.onclick = () => setPickedMonth(shiftMonth(monthInput.value || localDate().slice(0, 7), 1));
  monthInput.onchange = () => { if (monthInput.value) setPickedMonth(monthInput.value); };

  const quick = el('div', { class: 'quick-filters' });
  const presets = [
    ['today', 'Today'],
    ['week', 'This week'],
    ['month', 'This month'],
    ['prev_month', 'Previous month'],
    ['3m', 'Last 3 months'],
    ['year', 'This year'],
    ['all', 'All time'],
  ];
  for (const [name, label] of presets) {
    const button = el('button', { class: `btn small${f.preset === name ? ' primary' : ''}`, type: 'button' }, label);
    button.onclick = () => { applyPreset(name); renderTransactions(root); };
    quick.append(button);
  }

  const kindSel = el('select');
  [['', 'All types'], ['expenses', 'Expenses & Refunds'], ['transfer', 'Card Bills / Transfers'], ['loans', 'Loans & Repayments'], ['lend', 'Only Lent'], ['borrow', 'Only Borrowed']].forEach(([val, label]) => {
    const o = el('option', { value: val }, label);
    o.selected = f.kind === val;
    kindSel.append(o);
  });
  const category = selectFor(state.lookups.categories, f.category, 'All categories');
  const payment = selectFor(state.lookups.payments, f.payment, 'All payments');
  const account = selectFor(state.lookups.accounts, f.account, 'All accounts');
  const contact = selectFor(state.lookups.contacts, f.contact, 'All people');
  const from = el('input', { type: 'date', value: f.from });
  const to = el('input', { type: 'date', value: f.to });
  const min = el('input', { type: 'number', min: '0', step: '0.01', placeholder: 'Min ₹', value: f.min });
  const max = el('input', { type: 'number', min: '0', step: '0.01', placeholder: 'Max ₹', value: f.max });
  const sort = el('select');
  [['', 'Newest first'], ['oldest', 'Oldest first'], ['amount_desc', 'Highest amount'], ['amount_asc', 'Lowest amount']].forEach(([value, label]) => {
    const option = el('option', { value }, label);
    option.selected = f.sort === value;
    sort.append(option);
  });

  const advanced = el('div', { class: `advanced-filters${f.filtersOpen ? ' open' : ''}` },
    kindSel, category, payment, account, contact, sort, from, to, min, max,
  );
  filterButton.onclick = () => {
    f.filtersOpen = !f.filtersOpen;
    advanced.classList.toggle('open', f.filtersOpen);
  };

  const active = el('div', { class: 'active-filters' });
  const labels = [];
  if (f.search) labels.push(`Search: ${f.search}`);
  if (f.kind) labels.push(`Type: ${f.kind}`);
  if (f.category) labels.push(categoryName(f.category));
  if (f.payment) labels.push(paymentName(f.payment));
  if (f.account) labels.push(accountName(f.account) || 'Account');
  if (f.contact) labels.push(contactName(f.contact) || 'Person');
  if (f.min) labels.push(`Min ${money(toPaise(f.min))}`);
  if (f.max) labels.push(`Max ${money(toPaise(f.max))}`);
  if (f.preset === 'custom' && (f.from || f.to)) labels.push(`${f.from || '…'} → ${f.to || '…'}`);
  labels.forEach(label => active.append(el('span', { class: 'chip' }, label)));
  if (labels.length || f.preset !== 'all') {
    const clear = el('button', { class: 'btn small', type: 'button' }, 'Clear filters');
    clear.onclick = () => {
      Object.assign(f, { search: '', kind: '', category: '', payment: '', account: '', contact: '', from: '', to: '', min: '', max: '', sort: '', preset: 'all', offset: 0, filtersOpen: false });
      f.selected.clear();
      location.hash = '#/transactions';
      renderTransactions(root);
    };
    active.append(clear);
  }

  const filterPanel = el('section', { class: 'panel filter-panel' },
    el('div', { class: 'filter-toolbar' }, search, el('div', { class: 'month-stepper' }, monthPrev, monthInput, monthNext), filterButton),
    quick,
    advanced,
    active,
  );
  root.append(filterPanel);

  let timer;
  search.oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { f.search = search.value.trim(); f.offset = 0; f.selected.clear(); loadTransactions(host, root); }, 200);
  };

  for (const ctrl of [kindSel, category, payment, account, contact, sort, min, max]) {
    ctrl.onchange = () => {
      f.kind = kindSel.value;
      f.category = category.value;
      f.payment = payment.value;
      f.account = account.value;
      f.contact = contact.value;
      f.sort = sort.value;
      f.min = min.value;
      f.max = max.value;
      f.offset = 0;
      f.selected.clear();
      renderTransactions(root);
    };
  }
  for (const dateCtrl of [from, to]) {
    dateCtrl.onchange = () => {
      f.from = from.value;
      f.to = to.value;
      f.preset = 'custom';
      f.offset = 0;
      f.selected.clear();
      renderTransactions(root);
    };
  }

  const host = el('div');
  root.append(host);
  await loadTransactions(host, root);
}

async function openBulkConvertTransfer(ids, onDone) {
  const bankDefault = state.lookups.accounts.find(a => a.enabled && a.account_type !== 'credit_card')?.id || '';
  const ccDefault = state.lookups.accounts.find(a => a.enabled && a.account_type === 'credit_card')?.id || '';
  const from = selectFor(state.lookups.accounts, bankDefault);
  const to = selectFor(state.lookups.accounts, ccDefault);
  const dialog = el('dialog', { class: 'dialog' });
  const close = el('button', { class: 'icon-btn', type: 'button' }, '×');
  close.onclick = () => dialog.close();
  const apply = el('button', { class: 'btn primary', type: 'button' }, `Convert ${ids.length} to Transfer`);
  apply.onclick = async () => {
    if (!from.value || !to.value || from.value === to.value) return toast('Pick distinct source & destination accounts');
    apply.disabled = true;
    try {
      await api('/api/transactions/bulk-update', {
        method: 'POST',
        body: { ids, kind: 'transfer', account_id: Number(from.value), to_account_id: Number(to.value) },
      });
      toast('Converted to transfers (no longer double-counted)');
      dialog.close();
      onDone();
    } catch (e) {
      toast(e.message);
    } finally {
      apply.disabled = false;
    }
  };
  dialog.append(
    el('div', { class: 'dialog-head' }, el('h2', {}, 'Convert to Card Bill Transfer'), close),
    el('div', { class: 'dialog-body' },
      el('p', { class: 'muted' }, 'This moves the selected entries to Transfer so they adjust Bank & Credit Card balances without counting as double spending.'),
      el('div', { class: 'field' }, el('label', {}, 'From account'), from),
      el('div', { class: 'field' }, el('label', {}, 'To credit card / account'), to),
    ),
    el('div', { class: 'dialog-actions' }, el('div'), el('div', { class: 'row' }, el('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'), apply)),
  );
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
}

async function openBulkCategoryDialog(ids, onDone) {
  const cat = selectFor(state.lookups.categories, '');
  const dialog = el('dialog', { class: 'dialog' });
  const close = el('button', { class: 'icon-btn', type: 'button' }, '×');
  close.onclick = () => dialog.close();
  const apply = el('button', { class: 'btn primary', type: 'button' }, 'Update category');
  apply.onclick = async () => {
    apply.disabled = true;
    try {
      await api('/api/transactions/bulk-update', { method: 'POST', body: { ids, category_id: Number(cat.value) } });
      toast('Category updated');
      dialog.close();
      onDone();
    } catch (e) {
      toast(e.message);
    } finally {
      apply.disabled = false;
    }
  };
  dialog.append(
    el('div', { class: 'dialog-head' }, el('h2', {}, `Update ${ids.length} transactions`), close),
    el('div', { class: 'dialog-body' }, el('div', { class: 'field' }, el('label', {}, 'New category'), cat)),
    el('div', { class: 'dialog-actions' }, el('div'), el('div', { class: 'row' }, el('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'), apply)),
  );
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
}

async function loadTransactions(host, root) {
  host.replaceChildren(el('div', { class: 'card' }, 'Loading…'));
  try {
    const signal = abortSlot('tx-list');
    const data = await api(`/api/transactions?${transactionQuery().toString()}`, { signal });
    const hasNext = data.items.length > 50;
    const items = data.items.slice(0, 50);
    const s = data.summary || {};
    host.replaceChildren();

    // Filtered summary strip
    host.append(el('div', { class: 'summary-strip' },
      el('div', {}, el('small', { class: 'muted' }, 'Matching entries'), el('strong', {}, `${s.total_count ?? items.length}`)),
      el('div', {}, el('small', { class: 'muted' }, 'Net spending'), el('strong', {}, money(s.net_expense_paise)), el('small', {}, `Direct ${money(s.direct_expense_paise)} · CC ${money(s.credit_card_expense_paise)}`)),
      el('div', {}, el('small', { class: 'muted' }, 'Avg expense'), el('strong', {}, money(s.avg_expense_paise))),
      el('div', {}, el('small', { class: 'muted' }, 'Transfers & Loans'), el('strong', {}, money((s.transfer_paise || 0) + (s.lend_paise || 0))), el('small', {}, `Bill Pay ${money(s.transfer_paise)} · Lent ${money(s.lend_paise)}`)),
    ));

    const visibleIDs = items.map(item => item.id);
    const selectAllDesktop = el('input', { type: 'checkbox', 'aria-label': 'Select all visible' });
    const selectAllMobile = el('input', { type: 'checkbox', 'aria-label': 'Select all visible' });
    const info = el('span', { class: 'muted' }, items.length ? `Showing ${state.tx.offset + 1}–${state.tx.offset + items.length} of ${s.total_count ?? items.length}` : '0 entries');

    const selection = el('div', { class: `selection-bar${state.tx.selected.size ? ' show' : ''}` });
    const selectionCount = el('strong', {}, `${state.tx.selected.size} selected`);
    const bulkCat = el('button', { class: 'btn small', type: 'button' }, 'Set category');
    const bulkTransfer = el('button', { class: 'btn small', type: 'button' }, 'Convert to Transfer');
    const deleteSelected = el('button', { class: 'btn small danger', type: 'button' }, 'Delete');
    selection.append(selectionCount, bulkCat, bulkTransfer, deleteSelected);

    const mobileSelectAll = el('label', { class: 'mobile-select-all' }, selectAllMobile, el('span', {}, 'Select all'));
    const toolbar = el('div', { class: 'transaction-toolbar' }, info, el('div', { class: 'transaction-toolbar-right' }, mobileSelectAll, selection));
    host.append(toolbar);

    const updateSelection = () => {
      selectionCount.textContent = `${state.tx.selected.size} selected`;
      selection.classList.toggle('show', state.tx.selected.size > 0);
      const selectedVisible = visibleIDs.filter(id => state.tx.selected.has(id)).length;
      const allSelected = visibleIDs.length > 0 && selectedVisible === visibleIDs.length;
      const partlySelected = selectedVisible > 0 && selectedVisible < visibleIDs.length;
      for (const checkbox of [selectAllDesktop, selectAllMobile]) {
        checkbox.checked = allSelected;
        checkbox.indeterminate = partlySelected;
      }
    };
    const setVisibleSelection = checked => {
      visibleIDs.forEach(id => (checked ? state.tx.selected.add(id) : state.tx.selected.delete(id)));
      host.querySelectorAll('[data-tx-check]').forEach(cb => { cb.checked = checked; });
      updateSelection();
    };
    selectAllDesktop.onchange = () => setVisibleSelection(selectAllDesktop.checked);
    selectAllMobile.onchange = () => setVisibleSelection(selectAllMobile.checked);
    updateSelection();

    bulkCat.onclick = () => openBulkCategoryDialog([...state.tx.selected], () => { state.tx.selected.clear(); renderTransactions(root); });
    bulkTransfer.onclick = () => openBulkConvertTransfer([...state.tx.selected], () => { state.tx.selected.clear(); renderTransactions(root); });
    deleteSelected.onclick = async () => {
      const ids = [...state.tx.selected];
      if (!ids.length || !confirm(`Delete ${ids.length} selected entries?`)) return;
      await api('/api/transactions/bulk-delete', { method: 'POST', body: { ids } });
      await reloadLookups();
      state.tx.selected.clear();
      toast('Entries deleted');
      renderTransactions(root);
    };

    if (!items.length) {
      host.append(el('div', { class: 'card empty' }, 'No transactions match these filters.'));
      return;
    }

    const groupByDate = !state.tx.sort || state.tx.sort === 'oldest';
    const dayTotals = new Map();
    for (const item of items) {
      if (item.kind === 'expense' || item.kind === 'refund' || !item.kind) {
        const sign = item.kind === 'refund' ? -1 : 1;
        dayTotals.set(item.transaction_date, (dayTotals.get(item.transaction_date) || 0) + sign * item.amount_paise);
      }
    }

    const tableBody = el('tbody');
    const mobile = el('div', { class: 'tx-mobile-list' });
    let lastDate = '';
    const tFrag = document.createDocumentFragment();
    const mFrag = document.createDocumentFragment();

    for (const item of items) {
      if (groupByDate && item.transaction_date !== lastDate) {
        lastDate = item.transaction_date;
        const dSum = dayTotals.get(lastDate) || 0;
        tFrag.append(el('tr', { class: 'date-group-row' },
          el('td', { colspan: '7' }, `${lastDate}${dSum ? ` · Spend ${money(dSum)}` : ''}`),
        ));
        mFrag.append(el('div', { class: 'tx-mobile-date-head' },
          el('span', {}, lastDate),
          el('span', {}, dSum ? money(dSum) : ''),
        ));
      }
      tFrag.append(transactionTableRow(item, updateSelection, root));
      mFrag.append(transactionMobileRow(item, updateSelection, root));
    }
    tableBody.append(tFrag);
    mobile.append(mFrag);

    const table = el('table', {},
      el('thead', {}, el('tr', {},
        el('th', { class: 'check-cell' }, selectAllDesktop), el('th', {}, 'Date'), el('th', {}, 'Description'),
        el('th', {}, 'Category / Type'), el('th', {}, 'Account'), el('th', { class: 'amount-cell' }, 'Amount'),
        el('th', { class: 'action-cell' }, ''),
      )),
      tableBody,
    );
    host.append(el('div', { class: 'table-wrap transaction-table-wrap' }, table), mobile);

    const previous = el('button', { class: 'btn', type: 'button' }, '← Previous');
    const next = el('button', { class: 'btn', type: 'button' }, 'Next →');
    previous.disabled = state.tx.offset === 0;
    next.disabled = !hasNext;
    previous.onclick = () => { state.tx.selected.clear(); state.tx.offset = Math.max(0, state.tx.offset - 50); renderTransactions(root); };
    next.onclick = () => { state.tx.selected.clear(); state.tx.offset += 50; renderTransactions(root); };
    host.append(el('div', { class: 'pagination' }, previous, next));
  } catch (error) {
    if (error.name === 'AbortError') return;
    host.replaceChildren(el('div', { class: 'card error' }, error.message));
  }
}

function selectionCheckbox(item, updateSelection) {
  const checkbox = el('input', { type: 'checkbox', 'data-tx-check': '1', checked: state.tx.selected.has(item.id), 'aria-label': `Select ${item.description}` });
  checkbox.onchange = () => {
    if (checkbox.checked) state.tx.selected.add(item.id);
    else state.tx.selected.delete(item.id);
    updateSelection();
  };
  return checkbox;
}

function accountSummaryText(item) {
  if (item.kind === 'transfer') return `${item.account_name || '?'} → ${item.to_account_name || '?'}`;
  if (item.contact_name) return `${item.account_name || 'Direct'} · ${item.contact_name}`;
  return `${item.account_name || '—'} · ${item.payment_method_name}`;
}

function transactionTableRow(item, updateSelection, root) {
  const meta = KIND_META[item.kind || 'expense'] || KIND_META.expense;
  const repeat = el('button', { class: 'btn small', type: 'button' }, 'Repeat');
  const edit = el('button', { class: 'btn small', type: 'button' }, 'Edit');
  repeat.onclick = () => repeatTransaction(item);
  edit.onclick = () => editTransaction(item, root);

  const catCell = item.kind && item.kind !== 'expense'
    ? el('span', { class: `badge ${meta.tone}` }, meta.short)
    : el('span', {}, item.category_name);

  const descNode = el('div', { class: 'row' },
    el('span', { class: 'truncate', title: item.description }, item.description),
    item.notes ? el('span', { class: 'badge', title: item.notes }, 'Note') : null,
  );

  return el('tr', {},
    el('td', { class: 'check-cell' }, selectionCheckbox(item, updateSelection)),
    el('td', {}, item.transaction_date),
    el('td', {}, descNode),
    el('td', {}, catCell),
    el('td', {}, el('span', { class: 'truncate', title: accountSummaryText(item) }, accountSummaryText(item))),
    el('td', { class: `amount-cell ${item.kind === 'refund' || item.kind === 'repay_in' ? 'positive' : ''}` }, money(item.amount_paise)),
    el('td', { class: 'action-cell' }, el('div', { class: 'row end' }, repeat, edit)),
  );
}

function repeatTransaction(item) {
  state.inputMode = 'comma';
  state.preview = [{ ...item, transaction_date: localDate(), source: 'repeat', raw_input: `repeat:${item.id}` }];
  location.hash = '#/add';
}

function transactionMobileRow(item, updateSelection, root) {
  const meta = KIND_META[item.kind || 'expense'] || KIND_META.expense;
  const edit = el('button', { class: 'btn small', type: 'button' }, 'Edit');
  const repeat = el('button', { class: 'btn small', type: 'button' }, 'Repeat');
  edit.onclick = () => editTransaction(item, root);
  repeat.onclick = () => repeatTransaction(item);

  return el('div', { class: 'tx-mobile-row' },
    el('label', { class: 'tx-mobile-select' }, selectionCheckbox(item, updateSelection)),
    el('div', { class: 'tx-mobile-main' },
      el('div', { class: 'tx-mobile-head' },
        el('div', { class: 'tx-mobile-title', title: item.description }, item.description),
        el('strong', { class: `money tx-mobile-amount ${item.kind === 'refund' || item.kind === 'repay_in' ? 'positive' : ''}` }, money(item.amount_paise)),
      ),
      el('div', { class: 'tx-mobile-meta' },
        item.kind && item.kind !== 'expense' ? el('span', { class: `badge ${meta.tone}` }, meta.short) : el('span', {}, item.category_name),
        el('span', {}, `· ${accountSummaryText(item)}`),
      ),
      el('div', { class: 'tx-mobile-actions' }, repeat, edit),
    ),
  );
}

function editTransaction(item, root) {
  openEditor(item, {
    title: 'Edit entry',
    onSave: async values => {
      await api(`/api/transactions/${item.id}`, { method: 'PUT', body: values });
      await reloadLookups();
      toast('Entry updated');
      renderTransactions(root);
    },
    onDelete: async () => {
      const backup = transactionPayload(item);
      delete backup.version;
      await api(`/api/transactions/${item.id}`, { method: 'DELETE' });
      await reloadLookups();
      renderTransactions(root);
      toast('Entry deleted', async () => {
        await api('/api/transactions', { method: 'POST', body: backup });
        await reloadLookups();
        renderTransactions(root);
      });
    },
  });
}
