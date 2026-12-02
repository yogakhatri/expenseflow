import { api, localDate } from '../../api.js?v=9';
import { currentQuery } from '../../router.js?v=9';
import { cachedApi, reloadLookups, state } from '../state.js?v=9';
import {
  categoryName,
  compactField,
  el,
  field,
  KIND_META,
  kindSelect,
  money,
  openEditor,
  pageTitle,
  paymentName,
  selectFor,
  toast,
  toPaise,
  transactionPayload,
} from '../ui.js?v=9';

let activeRecognition = null;

function voiceButton(textarea, draftKey) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) return null;
  const button = el('button', { class: 'btn voice-btn', type: 'button', title: 'Speak expense', 'aria-label': 'Speak expense' }, '🎤 Speak');
  button.onclick = () => {
    if (activeRecognition) { activeRecognition.stop(); return; }
    const recognition = new Recognition();
    const base = textarea.value.trim();
    let finalText = '';
    recognition.lang = 'en-IN';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onstart = () => { activeRecognition = recognition; button.classList.add('listening'); button.textContent = '■ Stop'; };
    recognition.onresult = event => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const transcript = event.results[i][0]?.transcript?.trim() || '';
        if (event.results[i].isFinal) finalText += `${finalText ? ' ' : ''}${transcript}`;
        else interim += `${interim ? ' ' : ''}${transcript}`;
      }
      textarea.value = [base, finalText, interim].filter(Boolean).join(base ? '\n' : ' ').trim();
      localStorage.setItem(draftKey, textarea.value);
    };
    recognition.onerror = event => {
      if (event.error !== 'aborted' && event.error !== 'no-speech') toast(`Voice input: ${event.error}`);
    };
    recognition.onend = () => {
      if (activeRecognition === recognition) activeRecognition = null;
      button.classList.remove('listening');
      button.textContent = '🎤 Speak';
      textarea.focus();
    };
    recognition.start();
  };
  return button;
}

function defaultAccountForPayment(paymentId) {
  const pay = state.lookups.payments.find(p => String(p.id) === String(paymentId));
  if (pay?.default_account_id) return pay.default_account_id;
  if (pay && /credit/i.test(pay.name)) {
    const cc = state.lookups.accounts.find(a => a.enabled && a.account_type === 'credit_card');
    if (cc) return cc.id;
  }
  const bank = state.lookups.accounts.find(a => a.enabled && a.account_type === 'bank');
  if (pay && /upi|debit|bank|transfer/i.test(pay.name) && bank) return bank.id;
  return state.lookups.accounts.find(a => a.enabled)?.id || null;
}

function renderQuickForm(root, rules, favorites, accountsWithBalances) {
  const qParams = currentQuery();
  const initialKind = KIND_META[qParams.get('kind')] ? qParams.get('kind') : 'expense';
  let kind = initialKind;

  const enabledCats = state.lookups.categories.filter(c => c.enabled !== false);
  const enabledPays = state.lookups.payments.filter(p => p.enabled !== false);
  const enabledAccounts = state.lookups.accounts.filter(a => a.enabled !== false);

  let selectedCatId = enabledCats[0]?.id || '';
  let selectedPayId = (enabledPays.find(p => /upi/i.test(p.name)) || enabledPays[0])?.id || '';
  let selectedAccId = defaultAccountForPayment(selectedPayId) || '';
  let selectedToAccId = enabledAccounts.find(a => a.account_type === 'credit_card')?.id || enabledAccounts[1]?.id || '';
  let splitEnabled = false;
  let categoryManuallyPicked = false;

  const card = el('section', { class: 'card' });

  // Favorites quick strip
  if (favorites.length) {
    const favBar = el('div', { class: 'mb-12' },
      el('small', { class: 'muted' }, '1-tap favorites:'),
      el('div', { class: 'chip-grid mt-10' },
        ...favorites.slice(0, 8).map(fav => {
          const btn = el('button', { type: 'button', class: 'chip' }, `${fav.description}${fav.amount_paise ? ` · ${money(fav.amount_paise)}` : ''}`);
          btn.onclick = () => {
            kind = 'expense';
            desc.value = fav.description;
            if (fav.amount_paise) amount.value = (fav.amount_paise / 100).toFixed(2);
            if (fav.category_id) { selectedCatId = fav.category_id; categoryManuallyPicked = true; }
            if (fav.payment_method_id) selectedPayId = fav.payment_method_id;
            if (fav.account_id) selectedAccId = fav.account_id;
            syncChips();
            syncKindVisibility();
            if (!fav.amount_paise) amount.focus();
          };
          return btn;
        }),
      ),
      el('hr'),
    );
    card.append(favBar);
  }

  // Kind selector pills
  const kindRow = el('div', { class: 'chip-grid' });
  const kindOptions = [
    ['expense', 'Expense'],
    ['transfer', 'Pay CC / Transfer'],
    ['lend', 'Lent (They owe)'],
    ['borrow', 'Borrowed (I owe)'],
    ['repay_in', 'Got Paid Back'],
    ['repay_out', 'Paid Back'],
    ['refund', 'Refund'],
  ];

  const amount = el('input', { class: 'quick-amount', type: 'number', min: '0.01', step: '0.01', inputmode: 'decimal', placeholder: '0.00' });
  const date = el('input', { type: 'date', value: localDate() });
  const desc = el('input', { maxlength: '300', placeholder: 'What was this for? (e.g. Swiggy, Petrol, HDFC CC bill)' });
  const notes = el('input', { maxlength: '2000', placeholder: 'Optional notes' });

  const personInput = el('input', { maxlength: '80', placeholder: 'Person name (e.g. Rahul)', list: 'quickContacts' });
  const personList = el('datalist', { id: 'quickContacts' }, ...state.lookups.contacts.filter(c => c.enabled !== false).map(c => el('option', { value: c.name })));
  const dueDate = el('input', { type: 'date', value: '' });

  const splitToggle = el('input', { type: 'checkbox' });
  const splitPerson = el('input', { maxlength: '80', placeholder: 'Friend name (50/50 split)', list: 'quickContacts' });
  const splitAmount = el('input', { type: 'number', min: '0.01', step: '0.01', inputmode: 'decimal', placeholder: 'Their share ₹ (defaults 50%)' });
  const splitBox = el('div', { class: 'form-grid mt-10', hidden: true },
    field('Split with person', splitPerson),
    field('Their share (₹)', splitAmount),
  );
  splitToggle.onchange = () => {
    splitEnabled = splitToggle.checked;
    splitBox.hidden = !splitEnabled;
  };
  amount.addEventListener('input', () => {
    if (splitEnabled && !splitAmount.dataset.manual && Number(amount.value) > 0) {
      splitAmount.placeholder = `Auto: ${(Number(amount.value) / 2).toFixed(2)}`;
    }
  });
  splitAmount.oninput = () => { splitAmount.dataset.manual = splitAmount.value ? '1' : ''; };

  // Payment, Account, To-Account, Category chip & select controls
  const paySelect = selectFor(enabledPays, selectedPayId);
  const accSelect = selectFor(enabledAccounts, selectedAccId, 'No account');
  const toAccSelect = selectFor(enabledAccounts, selectedToAccId, 'Select destination');
  const catChips = el('div', { class: 'chip-grid' });
  const payChips = el('div', { class: 'chip-grid' });

  // 1-tap CC bill pay helper pills when Transfer is active
  const dueCards = (accountsWithBalances || []).filter(a => a.account_type === 'credit_card' && a.outstanding_paise > 0);
  const ccShortcuts = el('div', { class: 'chip-grid' },
    ...dueCards.map(cc => {
      const due = cc.billed_due_paise > 0 ? cc.billed_due_paise : cc.outstanding_paise;
      const b = el('button', { type: 'button', class: 'chip info' }, `Pay ${cc.name} (${money(due)})`);
      b.onclick = () => {
        amount.value = (due / 100).toFixed(2);
        desc.value = `${cc.name} bill payment`;
        toAccSelect.value = String(cc.id);
        const bank = enabledAccounts.find(a => a.account_type !== 'credit_card' && a.id !== cc.id);
        if (bank) accSelect.value = String(bank.id);
      };
      return b;
    }),
  );

  function syncChips() {
    catChips.replaceChildren(...enabledCats.map(c => {
      const b = el('button', { type: 'button', class: `chip${String(c.id) === String(selectedCatId) ? ' active' : ''}` }, c.name);
      b.onclick = () => { selectedCatId = c.id; categoryManuallyPicked = true; syncChips(); };
      return b;
    }));
    payChips.replaceChildren(...enabledPays.map(p => {
      const b = el('button', { type: 'button', class: `chip${String(p.id) === String(selectedPayId) ? ' active' : ''}` }, p.name);
      b.onclick = () => {
        selectedPayId = p.id;
        paySelect.value = String(p.id);
        const def = defaultAccountForPayment(p.id);
        if (def) { selectedAccId = def; accSelect.value = String(def); }
        syncChips();
      };
      return b;
    }));
    paySelect.value = String(selectedPayId);
    accSelect.value = selectedAccId ? String(selectedAccId) : '';
  }

  paySelect.onchange = () => {
    selectedPayId = Number(paySelect.value);
    const def = defaultAccountForPayment(selectedPayId);
    if (def) { selectedAccId = def; accSelect.value = String(def); }
    syncChips();
  };
  accSelect.onchange = () => { selectedAccId = accSelect.value ? Number(accSelect.value) : null; };

  // Live auto-category prediction in JS using rules
  desc.oninput = () => {
    if (categoryManuallyPicked || (kind !== 'expense' && kind !== 'refund')) return;
    const normDesc = desc.value.trim().toLowerCase();
    if (!normDesc) return;
    const hit = rules.find(r => r.enabled && ((r.keyword && normDesc.includes(r.keyword.toLowerCase())) || (r.merchant && normDesc.includes(r.merchant.toLowerCase()))));
    if (hit && String(hit.category_id) !== String(selectedCatId)) {
      selectedCatId = hit.category_id;
      syncChips();
    }
  };

  const catBlock = field('Category', catChips);
  const payBlock = field('Payment method', payChips);
  const accBlock = field('Account', accSelect);
  const toAccBlock = field('To account (Credit card / Savings)', toAccSelect);
  const ccPresetBlock = dueCards.length ? field('Quick pay credit card', ccShortcuts) : el('div');
  const personBlock = field('Person', el('div', {}, personInput, personList));
  const dueBlock = field('Return due date (optional)', dueDate);
  const splitRow = el('div', {},
    el('label', { class: 'row' }, splitToggle, el('span', {}, 'Split this expense with someone (tracks their share under People)')),
    splitBox,
  );

  function syncKindVisibility() {
    kindRow.replaceChildren(...kindOptions.map(([k, label]) => {
      const b = el('button', { type: 'button', class: `chip${kind === k ? ' active' : ''}` }, label);
      b.onclick = () => { kind = k; syncKindVisibility(); };
      return b;
    }));
    const isExp = kind === 'expense' || kind === 'refund';
    const isTx = kind === 'transfer';
    const isLoan = ['lend', 'repay_in', 'borrow', 'repay_out'].includes(kind);

    catBlock.hidden = !isExp;
    payBlock.hidden = isTx || isLoan;
    toAccBlock.hidden = !isTx;
    ccPresetBlock.hidden = !isTx;
    personBlock.hidden = !isLoan;
    dueBlock.hidden = !(kind === 'lend' || kind === 'borrow');
    splitRow.hidden = kind !== 'expense';
    accBlock.querySelector('label').textContent = isTx
      ? 'From account'
      : kind === 'borrow'
        ? 'Deposited into account (optional)'
        : kind === 'repay_in'
          ? 'Received into account'
          : 'Account';
    if (isTx && !desc.value.trim()) desc.placeholder = 'e.g. HDFC CC bill payment';
    else if (isLoan) desc.placeholder = 'Optional note (e.g. Dinner split, Emergency loan)';
    else desc.placeholder = 'What was this for? (e.g. Swiggy, Petrol, Groceries)';
  }

  syncChips();
  syncKindVisibility();

  async function submitEntry(stayHere) {
    const amt = toPaise(amount.value);
    if (amt <= 0) return toast('Enter a valid amount');
    const isLoan = ['lend', 'repay_in', 'borrow', 'repay_out'].includes(kind);
    const personVal = personInput.value.trim();
    if (isLoan && !personVal) return toast('Enter the person name');
    let description = desc.value.trim();
    if (!description) {
      if (kind === 'transfer') description = 'Account transfer';
      else if (isLoan) description = `${KIND_META[kind].short} · ${personVal}`;
      else return toast('Enter a description');
    }

    if (kind === 'expense' && splitEnabled) {
      const friend = splitPerson.value.trim();
      if (!friend) return toast('Enter friend name to split with');
      const theirPaise = splitAmount.value ? toPaise(splitAmount.value) : Math.floor(amt / 2);
      const myPaise = amt - theirPaise;
      if (theirPaise <= 0 || myPaise <= 0) return toast('Split share must be less than total amount');
      const items = [
        {
          amount_paise: myPaise,
          description: `${description} (my share)`,
          kind: 'expense',
          category_id: Number(selectedCatId),
          payment_method_id: Number(selectedPayId),
          account_id: accSelect.value ? Number(accSelect.value) : null,
          transaction_date: date.value,
          notes: notes.value.trim(),
          source: 'manual',
        },
        {
          amount_paise: theirPaise,
          description: `${description} (split)`,
          kind: 'lend',
          payment_method_id: Number(selectedPayId),
          account_id: accSelect.value ? Number(accSelect.value) : null,
          contact_name: friend,
          transaction_date: date.value,
          notes: notes.value.trim(),
          source: 'manual',
        },
      ];
      await api('/api/transactions/bulk', { method: 'POST', body: { items, allow_duplicates: true } });
      await reloadLookups();
      toast(`Saved your ${money(myPaise)} + ${friend} owes ${money(theirPaise)}`);
    } else {
      const matchedContact = state.lookups.contacts.find(c => c.name.toLowerCase() === personVal.toLowerCase());
      const body = {
        amount_paise: amt,
        description,
        kind,
        category_id: Number(selectedCatId),
        payment_method_id: Number(selectedPayId),
        account_id: accSelect.value ? Number(accSelect.value) : null,
        to_account_id: kind === 'transfer' && toAccSelect.value ? Number(toAccSelect.value) : null,
        contact_id: isLoan && matchedContact ? matchedContact.id : null,
        contact_name: isLoan ? personVal : '',
        due_date: (kind === 'lend' || kind === 'borrow') ? dueDate.value : '',
        transaction_date: date.value,
        notes: notes.value.trim(),
        source: 'manual',
      };
      try {
        await api('/api/transactions', { method: 'POST', body });
      } catch (err) {
        if (err.status !== 409 || !confirm('Possible duplicate entry. Save anyway?')) throw err;
        await api('/api/transactions/bulk', { method: 'POST', body: { items: [body], allow_duplicates: true } });
      }
      if (isLoan) await reloadLookups();
      toast('Entry saved');
    }

    if (stayHere) {
      amount.value = '';
      desc.value = '';
      notes.value = '';
      splitAmount.value = '';
      splitAmount.dataset.manual = '';
      categoryManuallyPicked = false;
      amount.focus();
    } else {
      location.hash = '#/transactions';
    }
  }

  const saveStay = el('button', { type: 'button', class: 'btn' }, 'Save & add another');
  const saveDone = el('button', { type: 'button', class: 'btn primary' }, 'Save entry');
  saveStay.onclick = async () => { saveStay.disabled = true; try { await submitEntry(true); } catch (e) { toast(e.message); } finally { saveStay.disabled = false; } };
  saveDone.onclick = async () => { saveDone.disabled = true; try { await submitEntry(false); } catch (e) { toast(e.message); } finally { saveDone.disabled = false; } };

  card.append(
    el('div', { class: 'add-input' },
      field('Entry type', kindRow),
      el('div', { class: 'form-grid' }, field('Amount (₹)', amount), field('Date', date)),
      field('Description', desc),
      ccPresetBlock,
      el('div', { class: 'form-grid' }, accBlock, toAccBlock),
      personBlock,
      dueBlock,
      payBlock,
      catBlock,
      splitRow,
      field('Notes', notes),
      el('div', { class: 'row end wrap mt-10' }, saveStay, saveDone),
    ),
  );
  root.append(card);
  requestAnimationFrame(() => amount.focus());
}

export async function renderAdd(root) {
  if (state.settings.ai_enabled !== 'true' && state.inputMode === 'ai') state.inputMode = 'quick';
  root.replaceChildren(pageTitle('Add entry', 'Log fast in Quick Form, paste batches, or speak in AI mode.'));

  const modes = el('div', { class: 'segmented mb-12' });
  const modeDefs = [['quick', 'Quick form'], ['comma', 'Bulk paste']];
  if (state.mode === 'local' && state.settings.ai_enabled === 'true') modeDefs.push(['ai', 'AI / Voice']);
  for (const [m, label] of modeDefs) {
    const b = el('button', { type: 'button', class: state.inputMode === m ? 'active' : '' }, label);
    b.onclick = () => { state.inputMode = m; renderAdd(root); };
    modes.append(b);
  }
  root.append(el('div', { class: 'row mb-12' }, modes));

  if (state.inputMode === 'quick') {
    const [rulesRes, favRes, accRes] = await Promise.all([
      cachedApi('/api/rules', 'add-rules').catch(() => ({ items: [] })),
      cachedApi('/api/favorites', 'add-favs').catch(() => ({ items: [] })),
      cachedApi(`/api/accounts?with_balances=1&date=${localDate()}`, 'add-accs').catch(() => ({ items: [] })),
    ]);
    renderQuickForm(root, rulesRes.items || [], favRes.items || [], accRes.items || []);
    return;
  }

  const inputCard = el('section', { class: `card add-input${state.preview.length ? ' compact' : ''}` });
  const textarea = el('textarea', {
    placeholder: state.inputMode === 'comma'
      ? '500, petrol, upi\n2000, HDFC CC bill, transfer\n1000, Rahul, lend'
      : 'aaj petrol ke 500 lage\nrahul ko 1000 udhaar diye upi se\nhdfc credit card bill 15000 pay kiya',
  });
  const draftKey = `draft_${state.inputMode}`;
  textarea.value = localStorage.getItem(draftKey) || '';
  textarea.oninput = () => localStorage.setItem(draftKey, textarea.value);

  const parse = el('button', { class: 'btn primary', type: 'button' }, state.inputMode === 'comma' ? 'Parse batch' : 'Parse with AI');
  parse.onclick = async () => {
    const text = textarea.value.trim();
    if (!text) return toast('Enter at least one item');
    parse.disabled = true;
    parse.textContent = 'Parsing…';
    try {
      const endpoint = state.inputMode === 'comma' ? '/api/parse' : '/api/ai/parse';
      const result = await api(endpoint, { method: 'POST', body: { text, local_date: localDate() } });
      state.preview = result.items || [];
      const pending = await api('/api/pending', {
        method: 'PUT',
        body: {
          ...(state.pendingID ? { id: state.pendingID } : {}),
          status: state.preview.some(x => x.needs_review) ? 'REVIEW_NEEDED' : 'PARSED',
          raw_input: text,
          payload: state.preview,
        },
      });
      state.pendingID = pending.id;
      renderAdd(root);
    } catch (error) {
      toast(error.message);
    } finally {
      parse.disabled = false;
      parse.textContent = state.inputMode === 'comma' ? 'Parse batch' : 'Parse with AI';
    }
  };

  if (!state.preview.length) {
    const inputActions = el('div', { class: 'row wrap end' });
    if (state.inputMode === 'ai') {
      const voice = voiceButton(textarea, draftKey);
      if (voice) inputActions.append(voice);
    }
    inputActions.append(parse);
    inputCard.append(el('div', { class: 'add-body' },
      field(
        state.inputMode === 'comma' ? 'Batch lines' : 'Natural-language input',
        textarea,
        state.inputMode === 'comma'
          ? 'One per line: amount, description, payment/type[, date, category, account]. Types: transfer, lend, borrow, refund.'
          : 'English, Hindi, or Hinglish. Nothing is saved until you confirm in Preview.',
      ),
      el('div', { class: 'row between wrap mt-10' }, el('small', {}, 'You always review before saving.'), inputActions),
    ));
  } else {
    const editInput = el('button', { class: 'btn small', type: 'button' }, 'Edit original input');
    editInput.onclick = () => { state.preview = []; renderAdd(root); };
    inputCard.append(el('div', { class: 'row between wrap' }, el('small', {}, 'Review parsed entries below before saving.'), editInput));
  }
  root.append(inputCard);
  if (state.preview.length) renderPreview(root);
}

function previewRowRefresh(item, cardOrRow) {
  item.needs_review = false;
  item.warning = '';
  cardOrRow?.classList.remove('needs-review');
  cardOrRow?.querySelector('.preview-warning')?.remove();
  refreshPreviewSummary();
}

function previewDesktopRow(item, index, onRefresh) {
  let tr;
  const amount = el('input', { type: 'number', min: '0.01', step: '0.01', value: ((item.amount_paise || 0) / 100).toFixed(2) });
  const description = el('input', { maxlength: '300', value: item.description || '' });
  const kind = kindSelect(item.kind || 'expense');
  const category = selectFor(state.lookups.categories, item.category_id);
  const payment = selectFor(state.lookups.payments, item.payment_method_id);
  const account = selectFor(state.lookups.accounts, item.account_id, 'No account');
  const date = el('input', { type: 'date', value: item.transaction_date || localDate() });

  const sync = () => {
    item.amount_paise = toPaise(amount.value);
    item.description = description.value.trim();
    item.kind = kind.value;
    item.category_id = Number(category.value);
    item.category_name = categoryName(item.category_id);
    item.payment_method_id = Number(payment.value);
    item.payment_method_name = paymentName(item.payment_method_id);
    item.account_id = account.value ? Number(account.value) : null;
    item.transaction_date = date.value;
    previewRowRefresh(item, tr);
  };
  for (const control of [amount, description, kind, category, payment, account, date]) {
    control.onchange = sync;
    control.oninput = sync;
  }

  const details = el('button', { class: 'btn small', type: 'button' }, 'Details');
  details.onclick = () => openEditor(item, {
    title: 'Entry details',
    onSave: async values => { Object.assign(item, values, { needs_review: false, warning: '' }); onRefresh(); },
  });
  const remove = el('button', { class: 'btn small danger', type: 'button', 'aria-label': 'Remove' }, '×');
  remove.onclick = () => { state.preview.splice(index, 1); onRefresh(); };

  const descWrap = el('div', {}, description);
  if (item.warning) {
    const warnEl = el('div', { class: 'preview-warning' }, el('span', {}, item.warning));
    if (item.kind === 'expense' && /transfer/i.test(item.warning)) {
      const fixBtn = el('button', { type: 'button', class: 'btn small' }, 'Switch to Transfer');
      fixBtn.onclick = () => {
        item.kind = 'transfer';
        item.needs_review = false;
        item.warning = '';
        onRefresh();
      };
      warnEl.append(fixBtn);
    }
    descWrap.append(warnEl);
  }

  tr = el('tr', { class: item.needs_review || item.warning ? 'needs-review' : '' },
    el('td', { class: 'amount-cell' }, amount),
    el('td', {}, descWrap),
    el('td', {}, kind),
    el('td', {}, category),
    el('td', {}, payment),
    el('td', {}, account),
    el('td', { class: 'date-cell' }, date),
    el('td', { class: 'action-cell' }, el('div', { class: 'row end' }, details, remove)),
  );
  return tr;
}

function previewMobileRow(item, index, onRefresh) {
  let card;
  const amount = el('input', { type: 'number', min: '0.01', step: '0.01', inputmode: 'decimal', value: ((item.amount_paise || 0) / 100).toFixed(2) });
  const desc = el('input', { maxlength: '300', value: item.description || '' });
  const kind = kindSelect(item.kind || 'expense');
  const category = selectFor(state.lookups.categories, item.category_id);
  const payment = selectFor(state.lookups.payments, item.payment_method_id);
  const account = selectFor(state.lookups.accounts, item.account_id, 'No account');
  const date = el('input', { type: 'date', value: item.transaction_date || localDate() });

  const markReviewed = () => {
    item.amount_paise = toPaise(amount.value);
    item.description = desc.value.trim();
    item.kind = kind.value;
    item.category_id = Number(category.value);
    item.category_name = categoryName(item.category_id);
    item.payment_method_id = Number(payment.value);
    item.payment_method_name = paymentName(item.payment_method_id);
    item.account_id = account.value ? Number(account.value) : null;
    item.transaction_date = date.value;
    previewRowRefresh(item, card);
  };
  for (const ctrl of [amount, desc, kind, category, payment, account, date]) {
    ctrl.onchange = markReviewed;
  }

  const edit = el('button', { class: 'btn small', type: 'button' }, 'More');
  edit.onclick = () => openEditor(item, {
    title: 'Entry details',
    onSave: async values => { Object.assign(item, values, { needs_review: false, warning: '' }); onRefresh(); },
  });
  const remove = el('button', { class: 'btn small danger', type: 'button' }, 'Remove');
  remove.onclick = () => { state.preview.splice(index, 1); onRefresh(); };

  let warnNode = null;
  if (item.warning) {
    warnNode = el('div', { class: 'preview-warning' }, el('span', {}, item.warning));
    if (item.kind === 'expense' && /transfer/i.test(item.warning)) {
      const fixBtn = el('button', { type: 'button', class: 'btn small' }, 'Switch to Transfer');
      fixBtn.onclick = () => { item.kind = 'transfer'; item.needs_review = false; item.warning = ''; onRefresh(); };
      warnNode.append(fixBtn);
    }
  }

  card = el('div', { class: `preview-item${item.needs_review || item.warning ? ' needs-review' : ''}` },
    el('div', { class: 'preview-mobile-fields' },
      compactField('Amount', amount),
      compactField('Date', date),
      compactField('Description', desc),
      compactField('Type', kind),
      compactField('Category', category),
      compactField('Payment', payment),
      compactField('Account', account),
    ),
    warnNode,
    el('div', { class: 'preview-item-footer' }, el('div', { class: 'row' }, edit, remove)),
  );
  return card;
}

function refreshPreviewSummary() {
  const flagged = state.preview.filter(item => item.needs_review || item.warning).length;
  const warning = document.querySelector('[data-preview-warning]');
  if (warning) {
    warning.textContent = flagged ? `${flagged} need attention` : 'Ready to save';
    warning.classList.toggle('warn', flagged > 0);
  }
  const note = document.querySelector('[data-save-note]');
  if (note) note.textContent = flagged ? `${flagged} item(s) should be checked` : 'Everything is ready';
}

function renderPreview(root) {
  const refresh = () => renderAdd(root);
  const total = state.preview.reduce((sum, item) => sum + (Number(item.amount_paise) || 0), 0);
  const flagged = state.preview.filter(item => item.needs_review || item.warning).length;
  root.append(el('div', { class: 'preview-head' },
    el('h2', {}, `Review ${state.preview.length} entr${state.preview.length === 1 ? 'y' : 'ies'}`),
    el('div', { class: 'summary-chips' },
      el('span', { class: 'chip' }, money(total)),
      el('span', { class: `chip${flagged ? ' warn' : ''}`, 'data-preview-warning': '1' }, flagged ? `${flagged} need attention` : 'Ready to save'),
    ),
  ));

  const tbody = el('tbody');
  state.preview.forEach((item, index) => tbody.append(previewDesktopRow(item, index, refresh)));
  const table = el('table', {},
    el('thead', {}, el('tr', {},
      el('th', {}, 'Amount'), el('th', {}, 'Description'), el('th', {}, 'Type'), el('th', {}, 'Category'),
      el('th', {}, 'Payment'), el('th', {}, 'Account'), el('th', {}, 'Date'), el('th', {}, ''),
    )),
    tbody,
  );
  root.append(el('div', { class: 'table-wrap preview-desktop' }, table));

  const mobile = el('div', { class: 'preview-mobile' });
  state.preview.forEach((item, index) => mobile.append(previewMobileRow(item, index, refresh)));
  root.append(mobile);

  const save = el('button', { class: 'btn primary', type: 'button' }, `Save all ${state.preview.length}`);
  save.onclick = () => savePreview(save);
  root.append(el('div', { class: 'save-bar' },
    el('div', { class: 'save-bar-copy' },
      el('strong', {}, `${state.preview.length} items · ${money(total)}`),
      el('small', { 'data-save-note': '1' }, flagged ? `${flagged} item(s) should be checked` : 'Everything is ready'),
    ),
    save,
  ));
}

async function savePreview(button) {
  const items = state.preview.map(item => transactionPayload(item, {
    source: item.source || state.inputMode,
    ai_model: item.source === 'ai' ? (state.settings.ai_model || '') : (item.ai_model || ''),
    ai_processed: Boolean(item.ai_processed || item.source === 'ai'),
  }));
  if (!items.length) return;
  button.disabled = true;
  try {
    try {
      await api('/api/transactions/bulk', { method: 'POST', body: { items } });
    } catch (error) {
      if (error.status !== 409 || !confirm('Possible duplicate entry found. Save anyway?')) throw error;
      await api('/api/transactions/bulk', { method: 'POST', body: { items, allow_duplicates: true } });
    }
    if (state.pendingID) {
      api('/api/pending', { method: 'PUT', body: { id: state.pendingID, status: 'SAVED', raw_input: '', payload: [] } }).catch(() => {});
      state.pendingID = null;
    }
    state.preview = [];
    localStorage.removeItem(`draft_${state.inputMode}`);
    await reloadLookups();
    toast('Entries saved');
    location.hash = '#/transactions';
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
}
