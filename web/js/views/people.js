import { api, localDate } from '../../api.js?v=9';
import { cachedApi, reloadLookups, state } from '../state.js?v=9';
import {
  el,
  field,
  money,
  openSettleDialog,
  pageTitle,
  selectFor,
  signedMoney,
  toast,
  toPaise,
} from '../ui.js?v=9';

function openNewLoanDialog(onSaved) {
  let kind = 'lend';
  const kindSeg = el('div', { class: 'segmented' });
  const person = el('input', { maxlength: '80', placeholder: 'e.g. Rahul, Amit', list: 'peopleListData' });
  const list = el('datalist', { id: 'peopleListData' }, ...state.lookups.contacts.filter(c => c.enabled !== false).map(c => el('option', { value: c.name })));
  const amount = el('input', { type: 'number', min: '0.01', step: '0.01', inputmode: 'decimal' });
  const defaultBank = state.lookups.accounts.find(a => a.enabled && a.account_type !== 'credit_card')?.id || '';
  const account = selectFor(state.lookups.accounts, defaultBank, 'No account (direct expense paid by them)');
  const date = el('input', { type: 'date', value: localDate() });
  const due = el('input', { type: 'date', value: '' });
  const notes = el('input', { maxlength: '300', placeholder: 'Reason (e.g. Trip advance, Split dinner)' });

  const syncKind = () => {
    kindSeg.replaceChildren(...[['lend', 'I gave (They owe me)'], ['borrow', 'I took (I owe them)']].map(([k, lbl]) => {
      const b = el('button', { type: 'button', class: kind === k ? 'active' : '' }, lbl);
      b.onclick = () => { kind = k; syncKind(); };
      return b;
    }));
  };
  syncKind();

  const dialog = el('dialog', { class: 'dialog' });
  const close = el('button', { class: 'icon-btn', type: 'button' }, '×');
  close.onclick = () => dialog.close();
  const save = el('button', { class: 'btn primary', type: 'button' }, 'Save loan');
  save.onclick = async () => {
    const amt = toPaise(amount.value);
    const name = person.value.trim();
    if (!name || amt <= 0) return toast('Enter person name and valid amount');
    if (kind === 'lend' && !account.value) return toast('Select which account you paid from');
    save.disabled = true;
    try {
      await api('/api/transactions', {
        method: 'POST',
        body: {
          kind,
          amount_paise: amt,
          description: notes.value.trim() || (kind === 'lend' ? `Lent to ${name}` : `Borrowed from ${name}`),
          account_id: account.value ? Number(account.value) : null,
          contact_name: name,
          due_date: due.value,
          transaction_date: date.value,
          notes: notes.value.trim(),
          source: 'manual',
        },
      });
      await reloadLookups();
      toast('Loan entry recorded');
      dialog.close();
      onSaved();
    } catch (e) {
      toast(e.message);
    } finally {
      save.disabled = false;
    }
  };
  dialog.append(
    el('div', { class: 'dialog-head' }, el('h2', {}, 'Record money lent or borrowed'), close),
    el('div', { class: 'dialog-body' },
      kindSeg,
      field('Person', el('div', {}, person, list)),
      field('Amount (₹)', amount),
      field('Account', account),
      field('Date', date),
      field('Due date (optional)', due),
      field('Note', notes),
    ),
    el('div', { class: 'dialog-actions' }, el('div'), el('div', { class: 'row' }, el('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'), save)),
  );
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
}

export async function renderPeople(root) {
  const data = await cachedApi(`/api/people?date=${localDate()}`, 'people');
  const s = data.summary || {};

  const addLoanBtn = el('button', { class: 'btn primary', type: 'button' }, '+ Record lend / borrow');
  addLoanBtn.onclick = () => openNewLoanDialog(() => renderPeople(root));

  root.replaceChildren(pageTitle('People & loans', 'Track money you gave and money you have to give without distorting expenses.', [addLoanBtn]));

  root.append(el('div', { class: 'summary-strip' },
    el('div', {}, el('small', { class: 'muted' }, 'Money owed to you'), el('strong', { class: 'positive' }, money(s.receivable_paise))),
    el('div', {}, el('small', { class: 'muted' }, 'Money you owe'), el('strong', { class: 'negative' }, money(s.payable_paise))),
    el('div', {}, el('small', { class: 'muted' }, 'Net people balance'), el('strong', { class: (s.net_paise || 0) >= 0 ? 'positive' : 'negative' }, signedMoney(s.net_paise))),
    el('div', {}, el('small', { class: 'muted' }, 'Overdue balances'), el('strong', { class: s.overdue_count > 0 ? 'negative' : '' }, String(s.overdue_count || 0))),
  ));

  const tabs = el('div', { class: 'segmented mb-12' });
  const filterDefs = [
    ['active', 'Active'],
    ['receivable', 'They owe me'],
    ['payable', 'I owe them'],
    ['settled', 'Settled'],
    ['all', 'All'],
  ];
  for (const [key, label] of filterDefs) {
    const b = el('button', { type: 'button', class: state.peopleFilter === key ? 'active' : '' }, label);
    b.onclick = () => { state.peopleFilter = key; renderPeople(root); };
    tabs.append(b);
  }
  root.append(el('div', { class: 'row mb-12' }, tabs));

  const items = (data.items || []).filter(p => {
    if (state.peopleFilter === 'active') return p.net_paise !== 0;
    if (state.peopleFilter === 'receivable') return p.net_paise > 0;
    if (state.peopleFilter === 'payable') return p.net_paise < 0;
    if (state.peopleFilter === 'settled') return p.net_paise === 0;
    return true;
  });

  const card = el('section', { class: 'card' });
  if (!items.length) {
    card.append(el('div', { class: 'empty' }, 'No people match this filter.'));
  } else {
    const list = el('div', { class: 'list-stack' });
    for (const p of items) {
      const owesYou = p.net_paise > 0;
      const youOwe = p.net_paise < 0;
      const historyBtn = el('button', { class: 'btn small', type: 'button' }, 'History');
      historyBtn.onclick = () => { location.hash = `#/transactions?contact=${p.id}`; };
      const actions = el('div', { class: 'row' }, historyBtn);
      if (p.net_paise !== 0) {
        const settleBtn = el('button', { class: 'btn small primary', type: 'button' }, owesYou ? 'Got paid' : 'Pay back');
        settleBtn.onclick = () => openSettleDialog({
          person: p,
          onSaved: async () => { await reloadLookups(); renderPeople(root); },
        });
        actions.append(settleBtn);
      }

      const sub = [];
      if (owesYou) sub.push(`Owes you · Lent ${money(p.lent_paise)} / Returned ${money(p.repaid_in_paise)}`);
      else if (youOwe) sub.push(`You owe · Took ${money(p.borrowed_paise)} / Paid ${money(p.repaid_out_paise)}`);
      else sub.push('Settled');
      if (p.next_due_date) sub.push(`Due ${p.next_due_date}`);
      if (p.last_activity) sub.push(`Last ${p.last_activity}`);

      list.append(el('div', { class: 'list-row' },
        el('div', { class: 'grow' },
          el('div', { class: 'row' },
            el('strong', {}, p.name),
            p.overdue ? el('span', { class: 'badge danger' }, 'Overdue') : null,
            p.note ? el('span', { class: 'badge' }, p.note) : null,
          ),
          el('small', {}, sub.join(' · ')),
        ),
        el('div', { class: 'row' },
          el('strong', { class: `money ${owesYou ? 'positive' : youOwe ? 'negative' : ''}` }, p.net_paise === 0 ? '₹0' : money(Math.abs(p.net_paise))),
          actions,
        ),
      ));
    }
    card.append(list);
  }
  root.append(card);
}
