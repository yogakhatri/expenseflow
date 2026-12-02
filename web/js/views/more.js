import { api, clearBootstrapCache, localDate } from '../../api.js?v=9';
import { reloadLookups, state } from '../state.js?v=9';
import {
  el,
  field,
  money,
  pageTitle,
  selectFor,
  settingRow,
  toast,
  toPaise,
} from '../ui.js?v=9';

function navCard(href, title, subtitle) {
  return el('a', { class: 'nav-card', href },
    el('div', {}, el('strong', {}, title), el('small', {}, subtitle)),
    el('span', { class: 'arrow' }, '›'),
  );
}

export function renderMore(root) {
  root.replaceChildren(
    pageTitle('More', 'Accounts, people, recurring schedules, backups & settings.'),
    el('div', { class: 'section-links' },
      navCard('#/people', 'People & loans', 'Money lent to others and money you owe'),
      navCard('#/manage', 'Accounts, cards & labels', 'Bank/Cash/Credit Card cycles, categories, payments & rules'),
      navCard('#/recurring', 'Recurring expenses', 'Rent, subscriptions and scheduled bills'),
      navCard('#/favorites', 'Favorites', '1-tap templates shown on Quick Add'),
      navCard('#/pending', 'Pending inbox', 'Resume or clear parsed drafts'),
      navCard('#/backup', 'Import & backup', 'CSV import/export, snapshots and restore'),
      navCard('#/settings', 'Settings', 'Carryover behavior, appearance, backups and local AI'),
    ),
  );
}

export function renderSettings(root, applySettings) {
  root.replaceChildren(pageTitle('Settings', 'Customize behavior, carryover, backups and optional AI.'));
  const layout = el('div', { class: 'settings-layout' });

  const start = el('select');
  [['dashboard', 'Overview'], ['add', 'Add entry'], ['transactions', 'Transactions'], ['plan', 'Budget & income'], ['people', 'People & loans'], ['last', 'Last visited']].forEach(([value, label]) => {
    const option = el('option', { value }, label);
    option.selected = state.settings.start_page === value;
    start.append(option);
  });
  const theme = el('select');
  ['system', 'light', 'dark'].forEach(value => {
    const option = el('option', { value }, value[0].toUpperCase() + value.slice(1));
    option.selected = (state.settings.theme || 'system') === value;
    theme.append(option);
  });
  const compact = el('input', { type: 'checkbox', checked: state.settings.compact_rows === 'true' });
  const carryover = el('input', { type: 'checkbox', checked: state.settings.carryover_enabled !== 'false' });

  layout.append(el('section', { class: 'setting-group' },
    el('h3', {}, 'General & Accounting'),
    settingRow('Start page', 'Choose what opens first.', start),
    settingRow('Theme', 'System, light or dark.', theme),
    settingRow('Compact transaction rows', 'Fit more rows on desktop.', compact, true),
    settingRow('Carry over prior deficit / surplus', 'Deduct last month debt (or add surplus) in Free-to-Spend.', carryover, true),
  ));

  let backupSchedule, backupDaily, backupWeekly, aiEnabled, aiModel, aiURL, aiUnload;
  if (state.mode === 'cloud') {
    const signOut = el('button', { class: 'btn danger', type: 'button' }, 'Sign out');
    signOut.onclick = async () => {
      signOut.disabled = true;
      try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
      clearBootstrapCache();
      navigator.serviceWorker?.controller?.postMessage({ type: 'CLEAR_PRIVATE_CACHE' });
      location.replace('/login');
    };
    layout.append(el('section', { class: 'setting-group' },
      el('h3', {}, 'Cloud security'),
      settingRow('Signed in', 'This browser has a secure HttpOnly session. Sign out on shared devices.', signOut),
    ));
  }

  if (state.mode === 'local') {
    backupSchedule = el('select');
    [['off', 'Off'], ['daily', 'Daily'], ['weekly', 'Weekly']].forEach(([value, label]) => {
      const option = el('option', { value }, label);
      option.selected = (state.settings.backup_schedule || 'off') === value;
      backupSchedule.append(option);
    });
    backupDaily = el('input', { type: 'number', min: '1', max: '90', value: state.settings.backup_retention_daily || '7' });
    backupWeekly = el('input', { type: 'number', min: '1', max: '52', value: state.settings.backup_retention_weekly || '4' });
    layout.append(el('section', { class: 'setting-group' },
      el('h3', {}, 'Backup'),
      settingRow('Automatic backup', 'Runs when the app opens and a backup is due.', backupSchedule),
      settingRow('Daily copies', 'Daily backups to retain.', backupDaily),
      settingRow('Weekly copies', 'Weekly backups to retain.', backupWeekly),
    ));

    aiEnabled = el('input', { type: 'checkbox', checked: state.settings.ai_enabled === 'true' });
    aiModel = el('input', { value: state.settings.ai_model || 'qwen3.5:4b', placeholder: 'qwen3.5:4b', list: 'recommendedAiModels' });
    const modelList = el('datalist', { id: 'recommendedAiModels' },
      el('option', { value: 'qwen3.5:2b' }),
      el('option', { value: 'qwen3.5:4b' }),
      el('option', { value: 'qwen3.5:9b' }),
    );
    aiURL = el('input', { value: state.settings.ai_url || 'http://127.0.0.1:11434' });
    aiUnload = el('input', { type: 'checkbox', checked: state.settings.ai_unload === 'true' });
    const details = el('div');
    details.hidden = !aiEnabled.checked;
    details.append(
      settingRow('Model', 'Recommended: qwen3.5:4b.', el('div', {}, aiModel, modelList)),
      settingRow('Ollama URL', 'Compose AI: http://ollama:11434 · Host: http://host.docker.internal:11434', aiURL),
      settingRow('Unload immediately', 'Off keeps the model warm for 5 minutes.', aiUnload, true),
    );
    const test = el('button', { class: 'btn small', type: 'button' }, 'Test connection');
    test.onclick = async () => {
      test.disabled = true;
      test.textContent = 'Testing…';
      try {
        const aiValues = { ai_enabled: String(aiEnabled.checked), ai_model: aiModel.value.trim(), ai_url: aiURL.value.trim(), ai_unload: String(aiUnload.checked) };
        await api('/api/settings', { method: 'PUT', body: aiValues });
        Object.assign(state.settings, aiValues);
        const result = await api('/api/ai/test', { method: 'POST' });
        toast(`${result.state || 'AI Ready'}${result.detail ? ` · ${result.detail}` : ''}`);
      } catch (error) {
        toast(error.message);
      } finally {
        test.disabled = false;
        test.textContent = 'Test connection';
      }
    };
    details.append(settingRow('Connection test', 'Runs a real schema-constrained JSON test.', test));
    aiEnabled.onchange = () => { details.hidden = !aiEnabled.checked; };
    layout.append(el('section', { class: 'setting-group' }, el('h3', {}, 'Optional local AI'), settingRow('Enable AI', 'Show natural-language parsing on Add.', aiEnabled, true), details));
  }

  root.append(layout);
  const save = el('button', { class: 'btn primary', type: 'button' }, 'Save settings');
  save.onclick = async () => {
    const values = {
      start_page: start.value,
      theme: theme.value,
      compact_rows: String(compact.checked),
      carryover_enabled: String(carryover.checked),
    };
    if (state.mode === 'local') Object.assign(values, {
      backup_schedule: backupSchedule.value,
      backup_retention_daily: String(backupDaily.value || 7),
      backup_retention_weekly: String(backupWeekly.value || 4),
      ai_enabled: String(aiEnabled.checked),
      ai_model: aiModel.value.trim(),
      ai_url: aiURL.value.trim(),
      ai_unload: String(aiUnload.checked),
    });
    try {
      await api('/api/settings', { method: 'PUT', body: values });
      Object.assign(state.settings, values);
      applySettings();
      toast('Settings saved');
    } catch (error) {
      toast(error.message);
    }
  };
  root.append(el('div', { class: 'settings-actions' }, save));
}

function openAccountDialog(existing, onSaved) {
  const isNew = !existing;
  const name = el('input', { maxlength: '80', placeholder: 'e.g. HDFC Bank or HDFC Millennia CC', value: existing?.name || '' });
  const type = el('select');
  [['bank', 'Bank account'], ['cash', 'Cash'], ['wallet', 'Wallet'], ['credit_card', 'Credit Card (Liability)']].forEach(([v, l]) => {
    const o = el('option', { value: v }, l);
    o.selected = (existing?.account_type || 'bank') === v;
    type.append(o);
  });
  const initOpen = existing
    ? (existing.account_type === 'credit_card' ? Math.max(0, -existing.opening_balance_paise) / 100 : existing.opening_balance_paise / 100)
    : 0;
  const opening = el('input', { type: 'number', step: '0.01', inputmode: 'decimal', value: initOpen ? String(initOpen) : '0' });
  const openLabel = el('label', {}, 'Opening balance (₹)');
  const creditLimit = el('input', { type: 'number', min: '0', step: '100', value: existing?.credit_limit_paise ? existing.credit_limit_paise / 100 : '' });
  const stmtDay = el('input', { type: 'number', min: '1', max: '31', placeholder: 'e.g. 15', value: existing?.statement_day ?? '' });
  const dueDay = el('input', { type: 'number', min: '1', max: '31', placeholder: 'e.g. 5', value: existing?.due_day ?? '' });
  const enabled = el('input', { type: 'checkbox', checked: existing ? existing.enabled !== false : true });

  const ccFields = el('div', { class: 'form-grid' },
    field('Credit limit (₹)', creditLimit),
    field('Statement day (1-31)', stmtDay),
    field('Payment due day (1-31)', dueDay),
  );
  const syncType = () => {
    const isCC = type.value === 'credit_card';
    ccFields.hidden = !isCC;
    openLabel.textContent = isCC ? 'Starting unpaid card bill (₹)' : 'Opening balance (₹)';
  };
  type.onchange = syncType;
  syncType();

  const dialog = el('dialog', { class: 'dialog' });
  const close = el('button', { class: 'icon-btn', type: 'button' }, '×');
  close.onclick = () => dialog.close();
  const save = el('button', { class: 'btn primary', type: 'button' }, isNew ? 'Add account' : 'Save account');
  save.onclick = async () => {
    if (!name.value.trim()) return toast('Enter an account name');
    const rawOpen = toPaise(opening.value);
    const body = {
      name: name.value.trim(),
      account_type: type.value,
      opening_balance_paise: type.value === 'credit_card' ? -Math.abs(rawOpen) : rawOpen,
      credit_limit_paise: type.value === 'credit_card' && toPaise(creditLimit.value) > 0 ? toPaise(creditLimit.value) : null,
      statement_day: type.value === 'credit_card' && stmtDay.value ? Number(stmtDay.value) : null,
      due_day: type.value === 'credit_card' && dueDay.value ? Number(dueDay.value) : null,
      enabled: enabled.checked,
    };
    save.disabled = true;
    try {
      await api(isNew ? '/api/accounts' : `/api/accounts/${existing.id}`, { method: isNew ? 'POST' : 'PUT', body });
      await reloadLookups();
      toast(isNew ? 'Account added' : 'Account updated');
      dialog.close();
      onSaved();
    } catch (e) {
      toast(e.message);
    } finally {
      save.disabled = false;
    }
  };
  dialog.append(
    el('div', { class: 'dialog-head' }, el('h2', {}, isNew ? 'New account / card' : `Edit ${existing.name}`), close),
    el('div', { class: 'dialog-body' },
      field('Account name', name),
      field('Type', type),
      el('div', { class: 'field' }, openLabel, opening, el('small', {}, 'Set your real bank cash or unpaid card balance when starting.')),
      ccFields,
      isNew ? null : settingRow('Active', 'Show in dropdowns and Overview.', enabled, true),
    ),
    el('div', { class: 'dialog-actions' }, el('div'), el('div', { class: 'row' }, el('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'), save)),
  );
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
}

export async function renderManage(root) {
  const rules = await api('/api/rules');
  root.replaceChildren(pageTitle('Accounts, cards & labels', 'Configure Bank/Cash/Credit Card cycles, default payment accounts & auto-rules.'));
  const layout = el('div', { class: 'settings-layout' });

  // 1. Accounts & Credit Cards
  const accGroup = el('section', { class: 'setting-group' }, el('h3', {}, 'Accounts & Credit Cards'));
  for (const acc of state.lookups.accounts) {
    const edit = el('button', { class: 'btn small', type: 'button' }, 'Edit');
    edit.onclick = () => openAccountDialog(acc, () => renderManage(root));
    const sub = [acc.account_type.replace('_', ' ')];
    if (acc.opening_balance_paise) sub.push(`Open ${money(acc.opening_balance_paise)}`);
    if (acc.statement_day) sub.push(`Stmt ${acc.statement_day}`);
    if (acc.due_day) sub.push(`Due ${acc.due_day}`);
    if (!acc.enabled) sub.push('Disabled');
    accGroup.append(settingRow(acc.name, sub.join(' · '), edit));
  }
  const addAccBtn = el('button', { class: 'btn small primary', type: 'button' }, '+ New account / CC');
  addAccBtn.onclick = () => openAccountDialog(null, () => renderManage(root));
  accGroup.append(el('div', { class: 'setting-row' }, el('small', {}, 'Add Bank accounts, Wallets, or Credit Cards'), addAccBtn));
  layout.append(accGroup);

  // 2. Payment Methods (with Default Account mapping!)
  const payGroup = el('section', { class: 'setting-group' }, el('h3', {}, 'Payment methods → Default account'));
  for (const p of state.lookups.payments) {
    const defAcc = selectFor(state.lookups.accounts, p.default_account_id || '', 'Ask / Cash');
    const toggle = el('input', { type: 'checkbox', checked: p.enabled });
    const updatePay = async () => {
      try {
        await api(`/api/payment-methods/${p.id}`, {
          method: 'PUT',
          body: { name: p.name, enabled: toggle.checked, default_account_id: defAcc.value ? Number(defAcc.value) : null },
        });
        await reloadLookups();
        toast('Payment method updated');
      } catch (e) {
        toast(e.message);
      }
    };
    defAcc.onchange = updatePay;
    toggle.onchange = updatePay;
    payGroup.append(settingRow(p.name, p.enabled ? 'Default account for auto-fill' : 'Disabled', el('div', { class: 'row' }, defAcc, toggle)));
  }
  const payName = el('input', { placeholder: 'New payment method' });
  const addPay = el('button', { class: 'btn small primary', type: 'button' }, 'Add');
  addPay.onclick = async () => {
    if (!payName.value.trim()) return;
    await api('/api/payment-methods', { method: 'POST', body: { name: payName.value.trim() } });
    await reloadLookups();
    renderManage(root);
  };
  payGroup.append(el('div', { class: 'setting-row' }, payName, addPay));
  layout.append(payGroup);

  // 3. Categories
  const catGroup = el('section', { class: 'setting-group' }, el('h3', {}, 'Categories'));
  for (const item of state.lookups.categories) {
    const toggle = el('input', { type: 'checkbox', checked: item.enabled });
    toggle.onchange = async () => {
      try {
        await api(`/api/categories/${item.id}`, {
          method: 'PUT',
          body: { name: item.name, enabled: toggle.checked, icon: item.icon || 'tag', color: item.color || '#64748b' },
        });
        await reloadLookups();
        renderManage(root);
      } catch (error) {
        toggle.checked = !toggle.checked;
        toast(error.message);
      }
    };
    catGroup.append(settingRow(item.name, item.enabled ? 'Active' : 'Disabled', toggle, true));
  }
  const catName = el('input', { placeholder: 'New category' });
  const addCat = el('button', { class: 'btn small primary', type: 'button' }, 'Add');
  addCat.onclick = async () => {
    if (!catName.value.trim()) return;
    try {
      await api('/api/categories', { method: 'POST', body: { name: catName.value.trim() } });
      await reloadLookups();
      renderManage(root);
    } catch (error) { toast(error.message); }
  };
  catGroup.append(el('div', { class: 'setting-row' }, catName, addCat));
  layout.append(catGroup);

  // 4. People / Contacts + Categorization Rules
  const ruleGroup = el('section', { class: 'setting-group' }, el('h3', {}, 'Categorization rules'));
  for (const rule of rules.items) {
    const del = el('button', { class: 'btn small danger', type: 'button' }, 'Delete');
    del.onclick = async () => { await api(`/api/rules/${rule.id}`, { method: 'DELETE' }); renderManage(root); };
    ruleGroup.append(settingRow(rule.keyword || rule.merchant, `→ ${rule.category_name}`, del));
  }
  const keyword = el('input', { placeholder: 'Keyword e.g. petrol' });
  const category = selectFor(state.lookups.categories, '');
  const addRule = el('button', { class: 'btn small primary', type: 'button' }, 'Add rule');
  addRule.onclick = async () => {
    if (!keyword.value.trim()) return;
    await api('/api/rules', { method: 'POST', body: { keyword: keyword.value.trim(), merchant: '', category_id: Number(category.value), priority: 100, enabled: true } });
    renderManage(root);
  };
  ruleGroup.append(el('div', { class: 'setting-row' }, el('div', { class: 'row grow' }, keyword, category), addRule));
  layout.append(ruleGroup);

  const contactGroup = el('section', { class: 'setting-group' }, el('h3', {}, 'People / Contacts'));
  for (const c of state.lookups.contacts) {
    const toggle = el('input', { type: 'checkbox', checked: c.enabled !== false });
    toggle.onchange = async () => {
      await api(`/api/contacts/${c.id}`, { method: 'PUT', body: { name: c.name, note: c.note || '', enabled: toggle.checked } });
      await reloadLookups();
      renderManage(root);
    };
    contactGroup.append(settingRow(c.name, c.note || (c.enabled ? 'Active' : 'Disabled'), toggle, true));
  }
  const cName = el('input', { placeholder: 'Person name e.g. Rahul' });
  const addContact = el('button', { class: 'btn small primary', type: 'button' }, 'Add');
  addContact.onclick = async () => {
    if (!cName.value.trim()) return;
    try {
      await api('/api/contacts', { method: 'POST', body: { name: cName.value.trim(), note: '' } });
      await reloadLookups();
      renderManage(root);
    } catch (e) { toast(e.message); }
  };
  contactGroup.append(el('div', { class: 'setting-row' }, cName, addContact));
  layout.append(contactGroup);

  root.append(layout);
}

export async function renderRecurring(root) {
  const data = await api('/api/recurring');
  root.replaceChildren(pageTitle('Recurring expenses', 'Scheduled bills are subtracted from your Free-to-Spend allowance.'));

  const list = el('section', { class: 'card' }, el('h2', {}, 'Scheduled expenses'));
  if (!data.items.length) list.append(el('div', { class: 'empty' }, 'No recurring expenses yet.'));
  for (const item of data.items) {
    const toggle = el('button', { class: 'btn small', type: 'button' }, item.enabled ? 'Pause' : 'Resume');
    toggle.onclick = async () => {
      await api(`/api/recurring/${item.id}`, {
        method: 'PUT',
        body: {
          description: item.description,
          amount_paise: item.amount_paise,
          category_id: item.category_id,
          payment_method_id: item.payment_method_id,
          account_id: item.account_id ?? null,
          frequency: item.frequency,
          anchor_day: item.anchor_day,
          next_date: item.next_date,
          enabled: !item.enabled,
        },
      });
      renderRecurring(root);
    };
    const del = el('button', { class: 'btn small danger', type: 'button' }, 'Delete');
    del.onclick = async () => {
      if (!confirm('Delete recurring expense?')) return;
      await api(`/api/recurring/${item.id}`, { method: 'DELETE' });
      renderRecurring(root);
    };
    list.append(el('div', { class: 'income-row' },
      el('div', { class: 'grow' },
        el('strong', { class: 'truncate', title: item.description }, item.description),
        el('small', {}, `${item.frequency} · next ${item.next_date} · ${item.category_name}${item.account_name ? ` · ${item.account_name}` : ''}${item.enabled ? '' : ' · Paused'}`),
      ),
      el('div', { class: 'row' }, el('strong', { class: 'money' }, money(item.amount_paise)), toggle, del),
    ));
  }
  root.append(list);

  const description = el('input', { placeholder: 'Rent, Netflix, Broadband…' });
  const amount = el('input', { type: 'number', min: '0.01', step: '0.01' });
  const category = selectFor(state.lookups.categories, '');
  const payment = selectFor(state.lookups.payments, '');
  const account = selectFor(state.lookups.accounts, '', 'No account');
  const frequency = el('select');
  ['monthly', 'weekly', 'yearly'].forEach(value => frequency.append(el('option', { value }, value[0].toUpperCase() + value.slice(1))));
  const nextDate = el('input', { type: 'date', value: localDate() });
  const add = el('button', { class: 'btn primary', type: 'button' }, 'Add recurring expense');
  add.onclick = async () => {
    const date = new Date(`${nextDate.value}T00:00:00`);
    try {
      await api('/api/recurring', {
        method: 'POST',
        body: {
          description: description.value.trim(), amount_paise: toPaise(amount.value), category_id: Number(category.value),
          payment_method_id: Number(payment.value), account_id: account.value ? Number(account.value) : null,
          frequency: frequency.value, anchor_day: date.getDate() || 1, next_date: nextDate.value, enabled: true,
        },
      });
      toast('Recurring expense added');
      renderRecurring(root);
    } catch (error) { toast(error.message); }
  };
  root.append(el('section', { class: 'card mt-12' },
    el('h2', {}, 'Add recurring expense'),
    el('div', { class: 'form-grid' }, field('Description', description), field('Amount (₹)', amount), field('Category', category), field('Payment', payment), field('Account', account), field('Frequency', frequency), field('Next date', nextDate)),
    el('div', { class: 'row end mt-14' }, add),
  ));
}

export async function renderFavorites(root) {
  const data = await api('/api/favorites');
  root.replaceChildren(pageTitle('Favorites', 'Templates shown as 1-tap shortcuts on Quick Add.'));
  const list = el('section', { class: 'card' });
  if (!data.items.length) list.append(el('div', { class: 'empty' }, 'No favorites yet.'));
  for (const item of data.items) {
    const use = el('button', { class: 'btn small', type: 'button' }, 'Use');
    const del = el('button', { class: 'btn small danger', type: 'button' }, 'Delete');
    use.onclick = () => {
      state.inputMode = 'comma';
      state.preview = [{
        amount_paise: item.amount_paise || 0, description: item.description, kind: 'expense',
        category_id: item.category_id || state.lookups.categories.find(x => x.enabled)?.id,
        payment_method_id: item.payment_method_id || state.lookups.payments.find(x => x.enabled)?.id,
        account_id: item.account_id || null, transaction_date: localDate(),
        notes: '', raw_input: `favorite:${item.id}`, source: 'favorite', needs_review: !item.amount_paise,
      }];
      location.hash = '#/add';
    };
    del.onclick = async () => { await api(`/api/favorites/${item.id}`, { method: 'DELETE' }); renderFavorites(root); };
    list.append(el('div', { class: 'income-row' },
      el('div', { class: 'grow' }, el('strong', { class: 'truncate', title: item.description }, item.description), el('small', {}, `${item.category_name || 'No category'}${item.amount_paise ? ` · ${money(item.amount_paise)}` : ''}`)),
      el('div', { class: 'row' }, use, del),
    ));
  }
  root.append(list);

  const description = el('input', { placeholder: 'Petrol, Morning Chai' });
  const amount = el('input', { type: 'number', min: '0', step: '0.01', placeholder: 'Optional ₹' });
  const category = selectFor(state.lookups.categories, '');
  const payment = selectFor(state.lookups.payments, '');
  const account = selectFor(state.lookups.accounts, '', 'No account');
  const add = el('button', { class: 'btn primary', type: 'button' }, 'Add favorite');
  add.onclick = async () => {
    try {
      await api('/api/favorites', { method: 'POST', body: {
        description: description.value.trim(), amount_paise: amount.value ? toPaise(amount.value) : null,
        category_id: Number(category.value), payment_method_id: Number(payment.value), account_id: account.value ? Number(account.value) : null,
      } });
      toast('Favorite added');
      renderFavorites(root);
    } catch (error) { toast(error.message); }
  };
  root.append(el('section', { class: 'card mt-12' },
    el('h2', {}, 'Add favorite'),
    el('div', { class: 'form-grid' }, field('Description', description), field('Amount (₹)', amount), field('Category', category), field('Payment', payment), field('Account', account)),
    el('div', { class: 'row end mt-14' }, add),
  ));
}

export async function renderPending(root) {
  const data = await api('/api/pending');
  root.replaceChildren(pageTitle('Pending inbox', 'Resume parsed drafts or dismiss old ones.'));
  const list = el('section', { class: 'card' });
  if (!data.items.length) list.append(el('div', { class: 'empty' }, 'No pending entries.'));
  for (const item of data.items) {
    const resume = el('button', { class: 'btn small', type: 'button' }, 'Resume');
    resume.onclick = () => {
      state.pendingID = item.id;
      state.inputMode = 'comma';
      state.preview = Array.isArray(item.payload) ? item.payload : [];
      location.hash = '#/add';
    };
    const del = el('button', { class: 'btn small danger', type: 'button' }, 'Dismiss');
    del.onclick = async () => {
      await api(`/api/pending/${item.id}`, { method: 'DELETE' });
      renderPending(root);
    };
    list.append(el('div', { class: 'income-row' },
      el('div', { class: 'grow' }, el('strong', {}, item.status), el('small', { class: 'truncate', title: item.raw_input || '' }, item.raw_input || '')),
      el('div', { class: 'row' },
        Array.isArray(item.payload) && item.payload.length ? resume : el('span', { class: 'muted' }, 'Empty'),
        del,
      ),
    ));
  }
  root.append(list);
}

export async function renderBackup(root) {
  root.replaceChildren(pageTitle('Import & backup', 'Move data safely without bypassing validation.'));
  const card = el('section', { class: 'card' });
  const actions = el('div', { class: 'row wrap' });
  if (state.mode === 'local') {
    const backup = el('button', { class: 'btn primary', type: 'button' }, 'Backup now');
    backup.onclick = async () => {
      try { await api('/api/backup', { method: 'POST' }); toast('Backup created'); renderBackup(root); }
      catch (error) { toast(error.message); }
    };
    actions.append(backup);
  }
  const exportCSV = el('button', { class: 'btn', type: 'button' }, 'Export all CSV');
  exportCSV.onclick = () => { location.href = '/api/export'; };
  actions.append(exportCSV);
  card.append(actions, el('hr'));

  const file = el('input', { type: 'file', accept: '.csv,text/csv' });
  const preview = el('button', { class: 'btn', type: 'button' }, 'Preview CSV import');
  preview.onclick = async () => {
    if (!file.files[0]) return toast('Choose a CSV file');
    const form = new FormData();
    form.append('file', file.files[0]);
    try {
      const result = await api('/api/import', { method: 'POST', body: form });
      state.inputMode = 'comma';
      state.preview = result.items || [];
      toast(`${state.preview.length} rows ready to review`);
      location.hash = '#/add';
    } catch (error) { toast(error.message); }
  };
  card.append(field('Import CSV', file, 'Nothing imports until you review and save.'), el('div', { class: 'mt-10' }, preview));
  root.append(card);

  if (state.mode === 'local') {
    const data = await api('/api/backup');
    const list = el('section', { class: 'card mt-12' }, el('h2', {}, 'Available backups'));
    if (!data.items.length) list.append(el('div', { class: 'empty' }, 'No backups yet.'));
    for (const name of data.items) {
      const restore = el('button', { class: 'btn small', type: 'button' }, 'Restore');
      restore.onclick = async () => {
        if (!confirm(`Restore ${name}? A safety backup is created first.`)) return;
        try { await api('/api/restore', { method: 'POST', body: { name } }); location.reload(); }
        catch (error) { toast(error.message); }
      };
      list.append(settingRow(name, '', restore));
    }
    root.append(list);
  }
}
