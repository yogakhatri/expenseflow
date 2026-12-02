import { api, localDate } from '../../api.js?v=9';
import { cachedApi, state } from '../state.js?v=9';
import {
  el,
  field,
  formatMonthLabel,
  INCOME_CATEGORIES,
  money,
  pageTitle,
  progress,
  selectFor,
  shiftMonth,
  signedMoney,
  toast,
  toPaise,
} from '../ui.js?v=9';

function openIncomeEditor(item, onSaved) {
  const source = el('input', { maxlength: '120', value: item.source || '' });
  const category = el('select');
  INCOME_CATEGORIES.forEach(c => {
    const o = el('option', { value: c }, c);
    o.selected = c.toLowerCase() === String(item.category || 'Salary').toLowerCase();
    category.append(o);
  });
  const amount = el('input', { type: 'number', min: '0.01', step: '0.01', inputmode: 'decimal', value: (item.amount_paise / 100).toFixed(2) });
  const account = selectFor(state.lookups.accounts, item.account_id, 'No account');
  const date = el('input', { type: 'date', value: item.income_date || localDate() });
  const notes = el('textarea', { maxlength: '2000', placeholder: 'Optional notes' });
  notes.value = item.notes || '';

  const dialog = el('dialog', { class: 'dialog' });
  const close = el('button', { class: 'icon-btn', type: 'button' }, '×');
  close.onclick = () => dialog.close();
  const save = el('button', { class: 'btn primary', type: 'button' }, 'Save income');
  save.onclick = async () => {
    const amt = toPaise(amount.value);
    if (!source.value.trim() || amt <= 0) return toast('Enter valid source and amount');
    save.disabled = true;
    try {
      await api(`/api/income/${item.id}`, {
        method: 'PUT',
        body: {
          amount_paise: amt,
          source: source.value.trim(),
          category: category.value,
          account_id: account.value ? Number(account.value) : null,
          income_date: date.value,
          notes: notes.value.trim(),
          version: item.version,
        },
      });
      toast('Income updated');
      dialog.close();
      onSaved();
    } catch (e) {
      toast(e.message);
    } finally {
      save.disabled = false;
    }
  };
  dialog.append(
    el('div', { class: 'dialog-head' }, el('h2', {}, 'Edit income'), close),
    el('div', { class: 'dialog-body' },
      field('Source', source),
      field('Category', category),
      field('Amount (₹)', amount),
      field('Deposited into account', account),
      field('Date', date),
      field('Notes', notes),
    ),
    el('div', { class: 'dialog-actions' }, el('div'), el('div', { class: 'row' }, el('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'), save)),
  );
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
}

export async function renderPlan(root) {
  const month = state.planMonth || localDate().slice(0, 7);
  const [budget, income, recIncome] = await Promise.all([
    cachedApi(`/api/budget?month=${month}`, 'plan-budget'),
    cachedApi(`/api/income?month=${month}`, 'plan-income'),
    cachedApi('/api/recurring-income', 'plan-rec-inc').catch(() => ({ items: [] })),
  ]);

  const prevBtn = el('button', { type: 'button', title: 'Previous month' }, '‹');
  const nextBtn = el('button', { type: 'button', title: 'Next month' }, '›');
  const monthInput = el('input', { type: 'month', value: month });
  prevBtn.onclick = () => { state.planMonth = shiftMonth(month, -1); renderPlan(root); };
  nextBtn.onclick = () => { state.planMonth = shiftMonth(month, 1); renderPlan(root); };
  monthInput.onchange = () => { if (monthInput.value) { state.planMonth = monthInput.value; renderPlan(root); } };

  const copyPrevBtn = el('button', { class: 'btn', type: 'button' }, `Copy ${formatMonthLabel(shiftMonth(month, -1))} limits`);
  copyPrevBtn.onclick = async () => {
    const prev = shiftMonth(month, -1);
    try {
      await api('/api/budget/copy', { method: 'POST', body: { from_month: prev, to_month: month } });
      toast(`Copied plan from ${prev}`);
      renderPlan(root);
    } catch (e) {
      toast(e.message);
    }
  };

  root.replaceChildren(pageTitle('Budget & income', `${formatMonthLabel(month)} · Plan spending limits, debt carryover & recurring income.`, [
    el('div', { class: 'month-stepper' }, prevBtn, monthInput, nextBtn),
    copyPrevBtn,
  ]));

  // Debt carryover & plan reality banner
  const carryover = Number(budget.carryover_paise || 0);
  const carryApplied = budget.carryover_enabled ? carryover : 0;
  const effectiveIn = carryApplied + Math.max(budget.expected_income_paise || 0, budget.received_income_paise || 0);
  const totalCatLimits = (budget.categories || []).reduce((s, c) => s + (Number(c.limit_paise) || 0), 0);
  const totalCatSpent = (budget.categories || []).reduce((s, c) => s + (Number(c.spent_paise) || 0), 0);

  root.append(el('div', { class: 'summary-strip' },
    el('div', {},
      el('small', { class: 'muted' }, budget.carryover_enabled ? 'Carryover from prior months' : 'Prior carryover (disabled)'),
      el('strong', { class: carryover < 0 ? 'negative' : 'positive' }, signedMoney(carryover)),
      el('small', {}, carryover < 0 ? 'Debt carried into this month' : 'Surplus carried forward'),
    ),
    el('div', {},
      el('small', { class: 'muted' }, 'Income (Received / Expected)'),
      el('strong', { class: 'positive' }, money(budget.received_income_paise)),
      el('small', {}, `Expected ${money(budget.expected_income_paise)} · Upcoming ${money(budget.upcoming_recurring_income_paise)}`),
    ),
    el('div', {},
      el('small', { class: 'muted' }, 'Effective spendable pool'),
      el('strong', { class: effectiveIn - (budget.savings_target_paise || 0) < 0 ? 'negative' : '' }, money(effectiveIn - (budget.savings_target_paise || 0))),
      el('small', {}, `After ${money(budget.savings_target_paise)} savings target`),
    ),
    el('div', {},
      el('small', { class: 'muted' }, 'Category limits sum'),
      el('strong', { class: budget.spending_limit_paise && totalCatLimits > budget.spending_limit_paise ? 'warn-text' : '' }, money(totalCatLimits)),
      el('small', {}, budget.spending_limit_paise && totalCatLimits > budget.spending_limit_paise
        ? `Exceeds limit by ${money(totalCatLimits - budget.spending_limit_paise)}`
        : `Spent so far ${money(totalCatSpent)}`),
    ),
  ));

  const expected = el('input', { type: 'number', min: '0', step: '0.01', value: budget.expected_income_paise ? budget.expected_income_paise / 100 : '' });
  const limit = el('input', { type: 'number', min: '0', step: '0.01', value: budget.spending_limit_paise ? budget.spending_limit_paise / 100 : '' });
  const savings = el('input', { type: 'number', min: '0', step: '0.01', value: budget.savings_target_paise ? budget.savings_target_paise / 100 : '' });

  const categoryInputs = budget.categories.map(category => {
    const input = el('input', { type: 'number', min: '0', step: '0.01', placeholder: 'No limit', value: category.limit_paise ? category.limit_paise / 100 : '' });
    return [category, input];
  });

  const doSavePlan = async btn => {
    btn.disabled = true;
    try {
      await api('/api/budget', {
        method: 'PUT',
        body: {
          month,
          expected_income_paise: toPaise(expected.value),
          spending_limit_paise: toPaise(limit.value),
          savings_target_paise: toPaise(savings.value),
          categories: categoryInputs.map(([category, input]) => ({ category_id: category.category_id, limit_paise: toPaise(input.value) })),
        },
      });
      toast('Monthly plan saved');
      renderPlan(root);
    } catch (error) {
      toast(error.message);
    } finally {
      btn.disabled = false;
    }
  };
  const savePlan = el('button', { class: 'btn primary', type: 'button' }, 'Save plan');
  savePlan.onclick = () => doSavePlan(savePlan);

  const planCard = el('section', { class: 'card' },
    el('h2', {}, 'Monthly targets'),
    el('div', { class: 'form-grid' },
      field('Expected income (₹)', expected),
      field('Overall spending limit (₹)', limit),
      field('Savings target (₹)', savings),
    ),
    el('div', { class: 'row between wrap mt-14' },
      el('small', { class: 'muted' }, `Upcoming recurring bills: ${money(budget.upcoming_recurring_paise)}`),
      savePlan,
    ),
  );

  // Income add + list + filter + category summary
  const source = el('input', { placeholder: 'Salary, freelance, cashback…' });
  const incCat = el('select');
  INCOME_CATEGORIES.forEach(c => incCat.append(el('option', { value: c }, c)));
  const amount = el('input', { type: 'number', min: '0.01', step: '0.01', inputmode: 'decimal', placeholder: 'Amount ₹' });
  const defaultBank = state.lookups.accounts.find(a => a.enabled && a.account_type === 'bank')?.id || '';
  const account = selectFor(state.lookups.accounts, defaultBank, 'No account');
  const date = el('input', { type: 'date', value: month === localDate().slice(0, 7) ? localDate() : `${month}-01` });
  const incNotes = el('input', { placeholder: 'Optional notes' });
  const addIncome = el('button', { class: 'btn primary', type: 'button' }, 'Add income');
  addIncome.onclick = async () => {
    if (!source.value.trim() || toPaise(amount.value) <= 0) return toast('Enter income source and amount');
    addIncome.disabled = true;
    try {
      await api('/api/income', {
        method: 'POST',
        body: {
          amount_paise: toPaise(amount.value),
          source: source.value.trim(),
          category: incCat.value,
          account_id: account.value ? Number(account.value) : null,
          income_date: date.value,
          notes: incNotes.value.trim(),
        },
      });
      toast('Income added');
      renderPlan(root);
    } catch (error) {
      toast(error.message);
    } finally {
      addIncome.disabled = false;
    }
  };

  const incomeCard = el('section', { class: 'card' },
    el('div', { class: 'row between' }, el('h2', {}, 'Income received'), el('strong', { class: 'positive' }, money(income.total_paise))),
    el('div', { class: 'form-grid' },
      field('Source', source),
      field('Category', incCat),
      field('Amount (₹)', amount),
      field('Account', account),
      field('Date', date),
      field('Notes', incNotes),
    ),
    el('div', { class: 'row end mt-14' }, addIncome),
  );

  if (income.items.length) {
    const byCatEntries = Object.entries(income.by_category || {});
    if (byCatEntries.length) {
      incomeCard.append(el('div', { class: 'chip-grid mt-12' },
        ...byCatEntries.map(([k, v]) => el('span', { class: 'chip positive' }, `${k}: ${money(v)}`)),
      ));
    }
    const incSearch = el('input', { placeholder: 'Filter income by source…', class: 'mt-12' });
    const list = el('div', { class: 'income-list mt-10' });
    const renderIncomeRows = q => {
      list.replaceChildren();
      const filtered = q ? income.items.filter(x => `${x.source} ${x.category} ${x.notes}`.toLowerCase().includes(q.toLowerCase())) : income.items;
      for (const item of filtered) {
        const edit = el('button', { class: 'btn small', type: 'button' }, 'Edit');
        const del = el('button', { class: 'btn small danger', type: 'button' }, 'Delete');
        edit.onclick = () => openIncomeEditor(item, () => renderPlan(root));
        del.onclick = async () => {
          if (!confirm(`Delete ${item.source} income?`)) return;
          await api(`/api/income/${item.id}`, { method: 'DELETE' });
          toast('Income deleted');
          renderPlan(root);
        };
        list.append(el('div', { class: 'income-row' },
          el('div', { class: 'grow' },
            el('div', { class: 'row' },
              el('strong', { class: 'truncate', title: item.source }, item.source),
              el('span', { class: 'badge' }, item.category || 'Salary'),
            ),
            el('small', {}, `${item.income_date}${item.account_name ? ` · ${item.account_name}` : ''}${item.notes ? ` · ${item.notes}` : ''}`),
          ),
          el('div', { class: 'row' }, el('strong', { class: 'money positive' }, money(item.amount_paise)), edit, del),
        ));
      }
    };
    incSearch.oninput = () => renderIncomeRows(incSearch.value.trim());
    renderIncomeRows('');
    incomeCard.append(el('hr'), incSearch, list);
  }

  root.append(el('div', { class: 'plan-grid' }, planCard, incomeCard));

  // Category limits with 3-month average + visual progress bars + Save button at bottom too
  const useAllAvg = el('button', { class: 'btn small', type: 'button' }, 'Fill from 3-mo averages');
  useAllAvg.onclick = () => {
    for (const [cat, input] of categoryInputs) {
      if (!input.value && cat.avg_3m_paise > 0) {
        input.value = Math.round(cat.avg_3m_paise / 100);
      }
    }
    toast('Filled empty limits from 3-month averages. Click Save plan to apply.');
  };
  const savePlanBottom = el('button', { class: 'btn primary', type: 'button' }, 'Save all limits');
  savePlanBottom.onclick = () => doSavePlan(savePlanBottom);

  const categoryCard = el('section', { class: 'card mt-12' },
    el('div', { class: 'row between wrap' },
      el('div', {}, el('h2', {}, 'Category limits'), el('p', { class: 'muted' }, 'Compare against your 3-month average and track live progress.')),
      el('div', { class: 'row' }, useAllAvg, savePlanBottom),
    ),
  );
  const categoryGrid = el('div', { class: 'budget-category-grid mt-12' });
  for (const [category, input] of categoryInputs) {
    const limitVal = Number(category.limit_paise) || 0;
    const spentVal = Number(category.spent_paise) || 0;
    const box = el('div', { class: 'budget-category' },
      el('div', { class: 'budget-category-top' },
        el('div', {},
          el('strong', {}, category.category_name),
          el('small', {}, `Spent ${money(spentVal)}${category.avg_3m_paise > 0 ? ` · 3m avg ${money(category.avg_3m_paise)}` : ''}`),
        ),
        input,
      ),
    );
    if (limitVal > 0) box.append(progress('Progress', spentVal, limitVal));
    categoryGrid.append(box);
  }
  categoryCard.append(categoryGrid);
  root.append(categoryCard);

  // Recurring Income card
  const recCard = el('section', { class: 'card mt-12' },
    el('div', { class: 'row between wrap' },
      el('div', {}, el('h2', {}, 'Recurring income (Salary, etc.)'), el('p', { class: 'muted' }, 'Auto-posts on due dates so monthly salary arrives automatically.')),
    ),
  );
  if ((recIncome.items || []).length) {
    const rList = el('div', { class: 'income-list' });
    for (const r of recIncome.items) {
      const toggle = el('button', { class: 'btn small', type: 'button' }, r.enabled ? 'Pause' : 'Resume');
      toggle.onclick = async () => {
        await api(`/api/recurring-income/${r.id}`, {
          method: 'PUT',
          body: {
            source: r.source,
            category: r.category || 'Salary',
            amount_paise: r.amount_paise,
            account_id: r.account_id ?? null,
            frequency: r.frequency,
            anchor_day: r.anchor_day,
            next_date: r.next_date,
            enabled: !r.enabled,
          },
        });
        renderPlan(root);
      };
      const del = el('button', { class: 'btn small danger', type: 'button' }, 'Delete');
      del.onclick = async () => {
        if (!confirm(`Delete recurring income ${r.source}?`)) return;
        await api(`/api/recurring-income/${r.id}`, { method: 'DELETE' });
        renderPlan(root);
      };
      rList.append(el('div', { class: 'income-row' },
        el('div', { class: 'grow' },
          el('strong', {}, `${r.source} (${r.category || 'Salary'})`),
          el('small', {}, `${r.frequency} · next ${r.next_date}${r.account_name ? ` · ${r.account_name}` : ''}${r.enabled ? '' : ' · Paused'}`),
        ),
        el('div', { class: 'row' }, el('strong', { class: 'money positive' }, money(r.amount_paise)), toggle, del),
      ));
    }
    recCard.append(rList, el('hr'));
  }
  const rSource = el('input', { placeholder: 'Monthly Salary' });
  const rCat = el('select');
  INCOME_CATEGORIES.forEach(c => rCat.append(el('option', { value: c }, c)));
  const rAmt = el('input', { type: 'number', min: '0.01', step: '0.01', placeholder: '40000' });
  const rAcc = selectFor(state.lookups.accounts, defaultBank, 'No account');
  const rFreq = el('select');
  ['monthly', 'weekly', 'yearly'].forEach(f => rFreq.append(el('option', { value: f }, f[0].toUpperCase() + f.slice(1))));
  const rNext = el('input', { type: 'date', value: localDate() });
  const addRecInc = el('button', { class: 'btn primary', type: 'button' }, 'Add recurring income');
  addRecInc.onclick = async () => {
    const amt = toPaise(rAmt.value);
    if (!rSource.value.trim() || amt <= 0) return toast('Enter valid source and amount');
    try {
      await api('/api/recurring-income', {
        method: 'POST',
        body: {
          source: rSource.value.trim(),
          category: rCat.value,
          amount_paise: amt,
          account_id: rAcc.value ? Number(rAcc.value) : null,
          frequency: rFreq.value,
          anchor_day: Number(rNext.value.slice(8, 10)) || 1,
          next_date: rNext.value,
          enabled: true,
        },
      });
      toast('Recurring income added');
      renderPlan(root);
    } catch (e) {
      toast(e.message);
    }
  };
  recCard.append(
    el('div', { class: 'form-grid-3 mt-10' },
      field('Source', rSource), field('Category', rCat), field('Amount (₹)', rAmt),
      field('Account', rAcc), field('Frequency', rFreq), field('Next date', rNext),
    ),
    el('div', { class: 'row end mt-12' }, addRecInc),
  );
  root.append(recCard);
}
