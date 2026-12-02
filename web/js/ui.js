import { api, localDate } from '../api.js?v=9';
import { state } from './state.js?v=9';

export const INCOME_CATEGORIES = ['Salary', 'Freelance', 'Bonus', 'Interest', 'Cashback', 'Other'];

export const KIND_META = {
  expense: { label: 'Expense', short: 'Expense', tone: 'neutral', sign: -1 },
  refund: { label: 'Refund / Cashback', short: 'Refund', tone: 'positive', sign: 1 },
  transfer: { label: 'Transfer / Bill Pay', short: 'Transfer', tone: 'info', sign: 0 },
  lend: { label: 'Lent (They owe me)', short: 'Lent', tone: 'positive', sign: -1 },
  repay_in: { label: 'Got Paid Back', short: 'Repay In', tone: 'positive', sign: 1 },
  borrow: { label: 'Borrowed (I owe)', short: 'Borrowed', tone: 'warn', sign: 1 },
  repay_out: { label: 'Paid Back Debt', short: 'Repay Out', tone: 'info', sign: -1 },
};

export const money = paise => new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', maximumFractionDigits: 0,
}).format((Number(paise) || 0) / 100);

export const moneyExact = paise => new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', maximumFractionDigits: 2,
}).format((Number(paise) || 0) / 100);

export const signedMoney = paise => {
  const n = Number(paise) || 0;
  return `${n > 0 ? '+' : ''}${money(n)}`;
};

export const toPaise = value => Math.round((Number(value) || 0) * 100);
export const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

export function fmtDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function monthRange(monthKey = localDate().slice(0, 7)) {
  const [y, m] = monthKey.split('-').map(Number);
  return [fmtDate(new Date(y, m - 1, 1)), fmtDate(new Date(y, m, 0))];
}

export function shiftMonth(monthKey, delta) {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function formatMonthLabel(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleString('en-IN', { month: 'short', year: 'numeric' });
}

export function weekRange() {
  const now = new Date();
  const start = new Date(now);
  start.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return [fmtDate(start), fmtDate(end)];
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value ?? '';
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'checked') node.checked = Boolean(value);
    else if (key === 'value') node.value = value ?? '';
    else if (value !== undefined && value !== null) node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child instanceof Node) node.append(child);
    else if (child !== undefined && child !== null) node.append(document.createTextNode(String(child)));
  }
  return node;
}

export function pageTitle(title, subtitle = '', actions = []) {
  const left = el('div', {}, el('h1', {}, title));
  if (subtitle) left.append(el('p', {}, subtitle));
  const box = el('div', { class: 'page-title' }, left);
  if (actions.length) box.append(el('div', { class: 'page-actions' }, ...actions));
  return box;
}

export function field(label, control, help = '') {
  const box = el('div', { class: 'field' }, el('label', {}, label), control);
  if (help) box.append(el('small', {}, help));
  return box;
}

export function compactField(label, control, className = '') {
  return el('label', { class: `compact-field${className ? ` ${className}` : ''}` },
    el('span', {}, label),
    control,
  );
}

export function settingRow(title, description, control, toggle = false) {
  return el('div', { class: `setting-row${toggle ? ' toggle' : ''}` },
    el('div', { class: 'setting-copy' },
      el('strong', {}, title),
      description ? el('small', {}, description) : null,
    ),
    control,
  );
}

export function selectFor(items, value, placeholder = '') {
  const select = el('select');
  if (placeholder) select.append(el('option', { value: '' }, placeholder));
  for (const item of items.filter(x => x.enabled !== false)) {
    const option = el('option', { value: item.id }, item.name);
    option.selected = String(item.id) === String(value ?? '');
    select.append(option);
  }
  return select;
}

export function kindSelect(value = 'expense') {
  const select = el('select');
  for (const [k, meta] of Object.entries(KIND_META)) {
    const opt = el('option', { value: k }, meta.label);
    opt.selected = k === (value || 'expense');
    select.append(opt);
  }
  return select;
}

export function progress(label, current, target, hint = '') {
  const pct = target > 0 ? clamp((current / target) * 100, 0, 100) : 0;
  const klass = current > target && target > 0 ? 'danger' : pct >= 80 ? 'warn' : '';
  return el('div', { class: 'progress-line' },
    el('div', { class: 'meta' },
      el('span', {}, label),
      el('span', {}, hint ? `${money(current)} / ${money(target)} · ${hint}` : `${money(current)} / ${money(target)}`),
    ),
    el('progress', { class: klass, max: '100', value: String(pct), 'aria-label': `${label} ${Math.round(pct)} percent` }),
  );
}

export const categoryName = id => state.lookups.categories.find(x => String(x.id) === String(id))?.name || 'Category';
export const paymentName = id => state.lookups.payments.find(x => String(x.id) === String(id))?.name || 'Payment';
export const accountName = id => state.lookups.accounts.find(x => String(x.id) === String(id))?.name || '';
export const contactName = id => state.lookups.contacts.find(x => String(x.id) === String(id))?.name || '';

let toastTimer;
const toastEl = document.querySelector('#toast');
export function toast(message, undo) {
  clearTimeout(toastTimer);
  const children = [document.createTextNode(message)];
  if (undo) {
    const button = el('button', { type: 'button' }, 'Undo');
    button.onclick = async () => {
      clearTimeout(toastTimer);
      try {
        await undo();
        toast('Restored');
      } catch (error) {
        toast(error.message);
      }
    };
    children.push(button);
  }
  toastEl.replaceChildren(...children);
  toastEl.classList.add('show');
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), undo ? 5000 : 2800);
}

export function transactionPayload(item, overrides = {}) {
  return {
    amount_paise: item.amount_paise,
    description: item.description || '',
    kind: item.kind || 'expense',
    category_id: item.category_id,
    payment_method_id: item.payment_method_id,
    account_id: item.account_id ?? null,
    to_account_id: item.to_account_id ?? null,
    contact_id: item.contact_id ?? null,
    contact_name: item.contact_name || '',
    due_date: item.due_date || '',
    transaction_date: item.transaction_date || localDate(),
    notes: item.notes || '',
    raw_input: item.raw_input || '',
    source: item.source || 'manual',
    ai_confidence: item.ai_confidence ?? null,
    ai_model: item.ai_model || '',
    ai_processed: Boolean(item.ai_processed),
    ...(item.version ? { version: item.version } : {}),
    ...overrides,
  };
}

export function editorControls(item) {
  const kind = kindSelect(item.kind || 'expense');
  const amount = el('input', { type: 'number', min: '0.01', step: '0.01', inputmode: 'decimal', value: ((item.amount_paise || 0) / 100).toFixed(2) });
  const description = el('input', { maxlength: '300', value: item.description || '' });
  const category = selectFor(state.lookups.categories, item.category_id || state.lookups.categories[0]?.id);
  const payment = selectFor(state.lookups.payments, item.payment_method_id || state.lookups.payments[0]?.id);
  const account = selectFor(state.lookups.accounts, item.account_id, 'No account');
  const toAccount = selectFor(state.lookups.accounts, item.to_account_id, 'Select destination');
  const contactInput = el('input', { maxlength: '80', placeholder: 'Person name', list: 'editorContactsList', value: item.contact_name || contactName(item.contact_id) || '' });
  const contactList = el('datalist', { id: 'editorContactsList' }, ...state.lookups.contacts.filter(c => c.enabled !== false).map(c => el('option', { value: c.name })));
  const dueDate = el('input', { type: 'date', value: item.due_date || '' });
  const date = el('input', { type: 'date', value: item.transaction_date || localDate() });
  const notes = el('textarea', { maxlength: '2000', placeholder: 'Optional notes' });
  notes.value = item.notes || '';

  return {
    kind, amount, description, category, payment, account, toAccount, contactInput, contactList, dueDate, date, notes,
    values: () => {
      const k = kind.value || 'expense';
      const personText = contactInput.value.trim();
      const matchedContact = state.lookups.contacts.find(c => c.name.toLowerCase() === personText.toLowerCase());
      return transactionPayload(item, {
        kind: k,
        amount_paise: toPaise(amount.value),
        description: description.value.trim(),
        category_id: Number(category.value),
        payment_method_id: Number(payment.value),
        account_id: account.value ? Number(account.value) : null,
        to_account_id: k === 'transfer' && toAccount.value ? Number(toAccount.value) : null,
        contact_id: ['lend', 'repay_in', 'borrow', 'repay_out'].includes(k) && matchedContact ? matchedContact.id : null,
        contact_name: ['lend', 'repay_in', 'borrow', 'repay_out'].includes(k) ? personText : '',
        due_date: ['lend', 'borrow'].includes(k) ? dueDate.value : '',
        transaction_date: date.value,
        notes: notes.value.trim(),
      });
    },
  };
}

export function openEditor(item, options = {}) {
  const c = editorControls(item);
  const dialog = el('dialog', { class: 'dialog' });
  const close = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close' }, '×');
  close.onclick = () => dialog.close();

  const catRow = field('Category', c.category);
  const payRow = field('Payment method', c.payment);
  const accRow = field('Account', c.account);
  const toAccRow = field('To account', c.toAccount);
  const contactRow = field('Person', el('div', {}, c.contactInput, c.contactList));
  const dueRow = field('Return due date', c.dueDate);

  const syncVisibility = () => {
    const k = c.kind.value;
    const isExp = k === 'expense' || k === 'refund';
    const isTx = k === 'transfer';
    const isLoan = ['lend', 'repay_in', 'borrow', 'repay_out'].includes(k);
    catRow.hidden = !isExp;
    payRow.hidden = isTx || isLoan;
    toAccRow.hidden = !isTx;
    contactRow.hidden = !isLoan;
    dueRow.hidden = !(k === 'lend' || k === 'borrow');
    accRow.querySelector('label').textContent = isTx ? 'From account' : k === 'borrow' ? 'Account (optional if friend paid directly)' : 'Account';
  };
  c.kind.onchange = syncVisibility;
  syncVisibility();

  const body = el('div', { class: 'dialog-body' },
    field('Type', c.kind),
    field('Amount', c.amount),
    field('Description', c.description),
    catRow, payRow, accRow, toAccRow, contactRow, dueRow,
    field('Date', c.date),
    field('Notes', c.notes),
  );
  const cancel = el('button', { class: 'btn', type: 'button' }, 'Cancel');
  const save = el('button', { class: 'btn primary', type: 'button' }, options.saveLabel || 'Save');
  cancel.onclick = () => dialog.close();
  save.onclick = async () => {
    const values = c.values();
    if (!values.description || values.amount_paise <= 0) return toast('Enter a valid amount and description');
    save.disabled = true;
    try {
      await options.onSave(values);
      dialog.close();
    } catch (error) {
      toast(error.message);
    } finally {
      save.disabled = false;
    }
  };
  const actions = el('div', { class: 'dialog-actions' }, el('div'), el('div', { class: 'row' }, cancel, save));
  if (options.onDelete) {
    const del = el('button', { class: 'btn danger', type: 'button' }, 'Delete');
    del.onclick = async () => {
      if (!confirm('Delete this entry?')) return;
      del.disabled = true;
      try {
        await options.onDelete();
        dialog.close();
      } catch (error) {
        toast(error.message);
      } finally {
        del.disabled = false;
      }
    };
    actions.firstChild.replaceWith(del);
  }
  dialog.append(
    el('div', { class: 'dialog-head' }, el('h2', {}, options.title || 'Edit entry'), close),
    body,
    actions,
  );
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
}

export function openQuickTransferDialog({ fromId = null, toId = null, amountPaise = 0, description = '', onSaved }) {
  const bankDefault = state.lookups.accounts.find(a => a.enabled && a.account_type !== 'credit_card' && a.id !== toId)?.id || '';
  const from = selectFor(state.lookups.accounts, fromId || bankDefault);
  const to = selectFor(state.lookups.accounts, toId || '');
  const amount = el('input', { type: 'number', min: '0.01', step: '0.01', inputmode: 'decimal', value: amountPaise ? (amountPaise / 100).toFixed(2) : '' });
  const desc = el('input', { value: description || 'Credit card bill payment', maxlength: '300' });
  const date = el('input', { type: 'date', value: localDate() });

  const dialog = el('dialog', { class: 'dialog' });
  const close = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close' }, '×');
  close.onclick = () => dialog.close();
  const cancel = el('button', { class: 'btn', type: 'button' }, 'Cancel');
  cancel.onclick = () => dialog.close();
  const save = el('button', { class: 'btn primary', type: 'button' }, 'Record transfer');
  save.onclick = async () => {
    const amt = toPaise(amount.value);
    if (amt <= 0 || !from.value || !to.value || from.value === to.value) {
      return toast('Choose distinct accounts and a valid amount');
    }
    save.disabled = true;
    try {
      await api('/api/transactions', {
        method: 'POST',
        body: {
          kind: 'transfer',
          amount_paise: amt,
          description: desc.value.trim() || 'Account transfer',
          account_id: Number(from.value),
          to_account_id: Number(to.value),
          transaction_date: date.value,
          source: 'manual',
        },
      });
      toast('Card bill / transfer recorded (excluded from spending)');
      dialog.close();
      if (onSaved) onSaved();
    } catch (err) {
      toast(err.message);
    } finally {
      save.disabled = false;
    }
  };
  dialog.append(
    el('div', { class: 'dialog-head' }, el('h2', {}, 'Pay card bill / Transfer'), close),
    el('div', { class: 'dialog-body' },
      el('p', { class: 'muted' }, 'Transfers update account balances and pay off credit card debt without double-counting expenses.'),
      field('From account', from),
      field('To account', to),
      field('Amount (₹)', amount),
      field('Description', desc),
      field('Date', date),
    ),
    el('div', { class: 'dialog-actions' }, el('div'), el('div', { class: 'row' }, cancel, save)),
  );
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
}

export function openSettleDialog({ person, onSaved }) {
  const isOwedToYou = person.net_paise > 0;
  const kind = isOwedToYou ? 'repay_in' : 'repay_out';
  const defaultAcc = state.lookups.accounts.find(a => a.enabled && a.account_type === 'bank')?.id
    || state.lookups.accounts.find(a => a.enabled)?.id || '';
  const account = selectFor(state.lookups.accounts, defaultAcc);
  const amount = el('input', { type: 'number', min: '0.01', step: '0.01', inputmode: 'decimal', value: (Math.abs(person.net_paise) / 100).toFixed(2) });
  const date = el('input', { type: 'date', value: localDate() });
  const notes = el('input', { placeholder: 'Optional note (e.g. UPI settlement)', maxlength: '300' });

  const dialog = el('dialog', { class: 'dialog' });
  const close = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close' }, '×');
  close.onclick = () => dialog.close();
  const cancel = el('button', { class: 'btn', type: 'button' }, 'Cancel');
  cancel.onclick = () => dialog.close();
  const save = el('button', { class: 'btn primary', type: 'button' }, isOwedToYou ? 'Record received' : 'Record paid back');
  save.onclick = async () => {
    const amt = toPaise(amount.value);
    if (amt <= 0 || !account.value) return toast('Enter a valid amount and account');
    save.disabled = true;
    try {
      await api('/api/transactions', {
        method: 'POST',
        body: {
          kind,
          amount_paise: amt,
          description: isOwedToYou ? `${person.name} settled` : `Paid back ${person.name}`,
          account_id: Number(account.value),
          contact_id: person.id,
          transaction_date: date.value,
          notes: notes.value.trim(),
          source: 'manual',
        },
      });
      toast('Settlement recorded');
      dialog.close();
      if (onSaved) onSaved();
    } catch (err) {
      toast(err.message);
    } finally {
      save.disabled = false;
    }
  };

  dialog.append(
    el('div', { class: 'dialog-head' }, el('h2', {}, isOwedToYou ? `Got paid by ${person.name}` : `Pay back ${person.name}`), close),
    el('div', { class: 'dialog-body' },
      el('p', { class: 'muted' }, isOwedToYou
        ? `${person.name} currently owes you ${money(person.net_paise)}. Enter full or partial amount received.`
        : `You currently owe ${person.name} ${money(-person.net_paise)}. Enter full or partial repayment.`),
      field('Amount (₹)', amount),
      field(isOwedToYou ? 'Received into account' : 'Paid from account', account),
      field('Date', date),
      field('Note', notes),
    ),
    el('div', { class: 'dialog-actions' }, el('div'), el('div', { class: 'row' }, cancel, save)),
  );
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
}
