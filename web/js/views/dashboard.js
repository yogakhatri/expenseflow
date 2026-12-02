import { localDate } from '../../api.js?v=9';
import {
  cashflowTrendChart,
  cumulativePaceChart,
  donutChart,
  horizontalBarChart,
  weekdayBarChart,
} from '../../charts.js?v=9';
import { cachedApi, reloadLookups, state } from '../state.js?v=9';
import {
  el,
  formatMonthLabel,
  KIND_META,
  money,
  monthRange,
  openQuickTransferDialog,
  openSettleDialog,
  pageTitle,
  progress,
  shiftMonth,
  signedMoney,
} from '../ui.js?v=9';

function statsDateForMonth(monthKey) {
  const today = localDate();
  if (monthKey === today.slice(0, 7)) return today;
  return monthRange(monthKey)[1];
}

function pctDelta(cur, prev) {
  if (!prev) return cur > 0 ? 'New this month' : 'No prior spend';
  const pct = Math.round(((cur - prev) / Math.abs(prev)) * 100);
  return `${pct > 0 ? '+' : ''}${pct}% vs last mo`;
}

function txFilterLink(params) {
  const q = new URLSearchParams(params);
  location.hash = `#/transactions?${q.toString()}`;
}

export async function renderDashboard(root, setViewCleanup) {
  const monthKey = state.dashboardMonth || localDate().slice(0, 7);
  const scope = state.dashboardScope || 'all';
  const months = state.dashboardMonths || 6;
  const queryDate = statsDateForMonth(monthKey);
  const data = await cachedApi(`/api/stats?date=${queryDate}&scope=${scope}&months=${months}`, 'dashboard');

  const prevBtn = el('button', { type: 'button', title: 'Previous month', 'aria-label': 'Previous month' }, '‹');
  const nextBtn = el('button', { type: 'button', title: 'Next month', 'aria-label': 'Next month' }, '›');
  const monthInput = el('input', { type: 'month', value: monthKey, 'aria-label': 'Select overview month' });
  prevBtn.onclick = () => { state.dashboardMonth = shiftMonth(monthKey, -1); renderDashboard(root, setViewCleanup); };
  nextBtn.onclick = () => { state.dashboardMonth = shiftMonth(monthKey, 1); renderDashboard(root, setViewCleanup); };
  monthInput.onchange = () => { if (monthInput.value) { state.dashboardMonth = monthInput.value; renderDashboard(root, setViewCleanup); } };

  const scopeSeg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'Spending scope' });
  for (const [val, label] of [['all', 'All'], ['direct', 'Bank / UPI'], ['credit_card', 'Credit Card']]) {
    const b = el('button', { type: 'button', class: scope === val ? 'active' : '' }, label);
    b.onclick = () => { state.dashboardScope = val; renderDashboard(root, setViewCleanup); };
    scopeSeg.append(b);
  }

  const addBtn = el('a', { class: 'btn primary', href: '#/add' }, '+ Add');
  const controls = [
    el('div', { class: 'month-stepper' }, prevBtn, monthInput, nextBtn),
    scopeSeg,
    addBtn,
  ];
  root.replaceChildren(pageTitle('Overview', `${formatMonthLabel(monthKey)} · Real cashflow, debt & card tracking`, controls));

  const planned = data.income_paise || data.expected_income_paise || data.spending_limit_paise || data.savings_target_paise;
  if (!planned) {
    root.append(el('section', { class: 'card mb-12' },
      el('div', { class: 'row between wrap' },
        el('div', {}, el('strong', {}, 'Set up your monthly plan'), el('div', { class: 'muted' }, 'Add expected income, a spending limit, and savings targets to see free-to-spend & carryover debt.')),
        el('a', { class: 'btn primary', href: '#/plan' }, 'Set up plan'),
      ),
    ));
  }

  const free = Number(data.free_to_spend_paise || 0);
  const inDebt = free < 0;
  const carryover = Number(data.opening_carryover_paise || 0);
  const saved = Number(data.net_savings_paise || 0);
  const savingsRate = data.income_paise > 0 ? Math.round((saved / data.income_paise) * 100) : null;
  const paceDiff = Number(data.this_month_paise || 0) - Number(data.previous_month_same_day_paise || 0);

  const kpis = el('div', { class: 'stats-grid' },
    el('div', { class: `stat ${inDebt ? 'debt-stat' : 'primary-stat'}` },
      el('span', { class: 'label' },
        el('span', {}, inDebt ? 'In debt / Over budget' : 'Free to spend'),
        data.carryover_enabled && carryover !== 0
          ? el('span', { class: `badge ${carryover < 0 ? 'danger' : 'positive'}` }, `Carry ${signedMoney(carryover)}`)
          : null,
      ),
      el('strong', { class: inDebt ? 'negative' : '' }, money(free)),
      el('small', {}, inDebt
        ? `Deficit of ${money(-free)} carries to next month`
        : (data.days_remaining ? `${money(data.safe_daily_paise)}/day safe · ${data.days_remaining}d left` : 'Month closed')),
    ),
    el('div', { class: 'stat' },
      el('span', { class: 'label' },
        el('span', {}, 'Spent this month'),
        el('span', { class: 'badge' }, pctDelta(data.this_month_paise, data.previous_month_paise)),
      ),
      el('strong', {}, money(data.this_month_paise)),
      el('small', {}, `Same day last mo: ${money(data.previous_month_same_day_paise)} (${paceDiff >= 0 ? '+' : ''}${money(paceDiff)})`),
    ),
    el('div', { class: 'stat' },
      el('span', { class: 'label' },
        el('span', {}, 'True net cash'),
        data.credit_card_debt_paise > 0 ? el('span', { class: 'badge warn' }, `CC ${money(data.credit_card_debt_paise)}`) : null,
      ),
      el('strong', { class: data.net_cash_paise >= 0 ? 'positive' : 'negative' }, money(data.net_cash_paise)),
      el('small', {}, `Cash/Bank ${money(data.liquid_cash_paise)} − CC Debt ${money(data.credit_card_debt_paise)}`),
    ),
    el('div', { class: 'stat' },
      el('span', { class: 'label' },
        el('span', {}, 'Monthly surplus / deficit'),
        savingsRate !== null ? el('span', { class: `badge ${savingsRate >= 0 ? 'positive' : 'danger'}` }, `${savingsRate}% saved`) : null,
      ),
      el('strong', { class: saved >= 0 ? 'positive' : 'negative' }, signedMoney(saved)),
      el('small', {}, `Income ${money(data.income_paise)}${data.expected_income_paise ? ` / Target ${money(data.expected_income_paise)}` : ''}`),
    ),
    el('div', { class: 'stat' },
      el('span', { class: 'label' },
        el('span', {}, 'Smart month-end proj.'),
        data.transfer_paise > 0 ? el('span', { class: 'badge info' }, `${money(data.transfer_paise)} bills excl.`) : null,
      ),
      el('strong', {}, money(data.smart_projected_paise ?? data.projected_month_end_paise)),
      el('small', {}, `Daily avg ${money(data.daily_average_paise)} · Upcoming ${money(data.upcoming_commitments_paise)}`),
    ),
    el('div', { class: 'stat' },
      el('span', { class: 'label' },
        el('span', {}, 'People (Lent / Owe)'),
        data.overdue_people_count > 0 ? el('span', { class: 'badge danger' }, `${data.overdue_people_count} overdue`) : null,
      ),
      el('strong', { class: data.net_people_paise >= 0 ? 'positive' : 'negative' }, signedMoney(data.net_people_paise)),
      el('small', {}, `Get ${money(data.receivable_paise)} · Pay ${money(data.payable_paise)}`),
    ),
  );
  root.append(kpis);

  // 1. Cumulative Spend Pace Chart (8 cols) + Monthly Plan & Key Insights (4 cols)
  const paceCard = el('section', { class: 'card span-8' },
    el('div', { class: 'row between wrap' },
      el('h2', {}, 'Spending pace vs last month'),
      el('div', { class: 'chart-legend' },
        el('span', {}, el('i', { class: 'legend-dot net' }), 'This month'),
        el('span', {}, el('i', { class: 'legend-dot prev' }), 'Last month'),
      ),
    ),
    el('div', { class: 'chart-wrap tall' }, el('canvas', { id: 'paceChart', role: 'img', 'aria-label': 'Cumulative daily spending pace' })),
  );

  const planCard = el('section', { class: 'card span-4' },
    el('div', { class: 'row between' }, el('h2', {}, 'Month snapshot'), el('a', { class: 'btn small', href: '#/plan' }, 'Plan')),
  );
  if (data.spending_limit_paise) planCard.append(progress('Spending limit', data.this_month_paise, data.spending_limit_paise));
  if (data.savings_target_paise) planCard.append(progress('Savings target', Math.max(0, saved), data.savings_target_paise));
  planCard.append(el('div', { class: 'insight-list mt-10' },
    el('div', { class: 'insight' }, el('span', { class: 'muted' }, 'Direct (Bank/UPI/Cash)'), el('strong', {}, money(data.direct_spend_paise))),
    el('div', { class: 'insight' }, el('span', { class: 'muted' }, 'Credit Card Spend'), el('strong', {}, money(data.credit_card_spend_paise))),
    el('div', { class: 'insight' }, el('span', { class: 'muted' }, 'Card Bill Transfers'), el('strong', {}, money(data.transfer_paise))),
    el('div', { class: 'insight' }, el('span', { class: 'muted' }, 'Top Category'), el('strong', {}, data.top_category ? `${data.top_category} (${money(data.top_category_paise)})` : '—')),
    el('div', { class: 'insight' }, el('span', { class: 'muted' }, 'Largest Expense'), el('strong', {}, data.largest_expense ? `${data.largest_expense} (${money(data.largest_expense_paise)})` : '—')),
    el('div', { class: 'insight' }, el('span', { class: 'muted' }, 'Net Worth (incl. loans)'), el('strong', { class: data.net_worth_paise >= 0 ? 'positive' : 'negative' }, money(data.net_worth_paise))),
  ));

  // 2. 6/12-Month Income vs Spending + Net Trend (8 cols) + Accounts & Credit Cards (4 cols)
  const monthsToggle = el('div', { class: 'segmented' });
  for (const m of [6, 12]) {
    const b = el('button', { type: 'button', class: months === m ? 'active' : '' }, `${m}M`);
    b.onclick = () => { state.dashboardMonths = m; renderDashboard(root, setViewCleanup); };
    monthsToggle.append(b);
  }
  const cashflowCard = el('section', { class: 'card span-8' },
    el('div', { class: 'row between wrap' },
      el('div', {}, el('h2', {}, 'Income vs spending & net trend'), el('div', { class: 'chart-legend' },
        el('span', {}, el('i', { class: 'legend-dot income' }), 'Income'),
        el('span', {}, el('i', { class: 'legend-dot expense' }), 'Spending'),
        el('span', {}, el('i', { class: 'legend-dot net' }), 'Net surplus'),
      )),
      monthsToggle,
    ),
    el('div', { class: 'chart-wrap tall mt-10' }, el('canvas', { id: 'cashChart', role: 'img', 'aria-label': 'Income versus spending trend' })),
  );

  const accountsCard = el('section', { class: 'card span-4' },
    el('div', { class: 'row between' }, el('h2', {}, 'Accounts & Credit Cards'), el('a', { class: 'btn small', href: '#/manage' }, 'Manage')),
  );
  const accList = el('div', { class: 'list-stack' });
  const visibleAccounts = (data.accounts || []).filter(a => a.enabled || a.balance_paise !== 0);
  if (!visibleAccounts.length) {
    accList.append(el('div', { class: 'empty' }, 'No accounts configured.'));
  } else {
    for (const acc of visibleAccounts) {
      const isCC = acc.account_type === 'credit_card';
      const right = el('div', { class: 'row' });
      if (isCC) {
        right.append(el('strong', { class: acc.outstanding_paise > 0 ? 'negative money' : 'positive money' }, acc.outstanding_paise > 0 ? `-${money(acc.outstanding_paise)}` : money(acc.balance_paise)));
        if (acc.outstanding_paise > 0) {
          const payBtn = el('button', { class: 'btn small primary', type: 'button' }, 'Pay');
          payBtn.onclick = e => {
            e.stopPropagation();
            openQuickTransferDialog({
              toId: acc.id,
              amountPaise: acc.billed_due_paise > 0 ? acc.billed_due_paise : acc.outstanding_paise,
              description: `${acc.name} bill payment`,
              onSaved: () => renderDashboard(root, setViewCleanup),
            });
          };
          right.append(payBtn);
        }
      } else {
        right.append(el('strong', { class: `money ${acc.balance_paise < 0 ? 'negative' : ''}` }, money(acc.balance_paise)));
      }
      const metaParts = [acc.account_type.replace('_', ' ')];
      if (isCC && acc.outstanding_paise > 0) {
        if (acc.billed_due_paise > 0) metaParts.push(`Due ${money(acc.billed_due_paise)}`);
        if (acc.unbilled_paise > 0) metaParts.push(`Unbilled ${money(acc.unbilled_paise)}`);
        if (acc.next_due_date) metaParts.push(`by ${acc.next_due_date.slice(5)}`);
        if (acc.utilization_pct > 0) metaParts.push(`${acc.utilization_pct}% limit`);
      }
      const row = el('div', { class: 'list-row clickable' },
        el('div', { class: 'grow' },
          el('strong', { class: 'truncate' }, acc.name),
          el('small', { class: acc.utilization_pct >= 30 ? 'warn-text' : '' }, metaParts.join(' · ')),
        ),
        right,
      );
      row.onclick = () => txFilterLink({ account: acc.id, month: monthKey });
      accList.append(row);
    }
  }
  accountsCard.append(accList);

  // 3. People Ledger Card (4 cols) + Category Donut (4 cols) + Weekday Pattern (4 cols)
  const peopleCard = el('section', { class: 'card span-4' },
    el('div', { class: 'row between' },
      el('h2', {}, 'People (Lent & Owed)'),
      el('div', { class: 'row' },
        el('a', { class: 'btn small', href: '#/add?kind=lend' }, '+ Loan'),
        el('a', { class: 'btn small', href: '#/people' }, 'All'),
      ),
    ),
  );
  const activePeople = data.people || [];
  if (!activePeople.length) {
    peopleCard.append(el('div', { class: 'empty' }, 'All settled! No pending money lent or owed.'));
  } else {
    const pList = el('div', { class: 'list-stack' });
    for (const p of activePeople.slice(0, 6)) {
      const owesYou = p.net_paise > 0;
      const settleBtn = el('button', { class: 'btn small', type: 'button' }, owesYou ? 'Got paid' : 'Pay back');
      settleBtn.onclick = e => {
        e.stopPropagation();
        openSettleDialog({ person: p, onSaved: () => { reloadLookups(); renderDashboard(root, setViewCleanup); } });
      };
      const row = el('div', { class: 'list-row clickable' },
        el('div', { class: 'grow' },
          el('div', { class: 'row' },
            el('strong', { class: 'truncate' }, p.name),
            p.overdue ? el('span', { class: 'badge danger' }, 'Overdue') : null,
          ),
          el('small', {}, owesYou
            ? `Owes you${p.next_due_date ? ` · due ${p.next_due_date}` : ''}`
            : `You have to give${p.next_due_date ? ` · due ${p.next_due_date}` : ''}`),
        ),
        el('div', { class: 'row' },
          el('strong', { class: `money ${owesYou ? 'positive' : 'negative'}` }, money(Math.abs(p.net_paise))),
          settleBtn,
        ),
      );
      row.onclick = () => txFilterLink({ contact: p.id });
      pList.append(row);
    }
    peopleCard.append(pList);
  }

  const categoryCard = el('section', { class: 'card span-4' },
    el('h2', {}, 'Category breakdown'),
    el('div', { class: 'chart-wrap' }, el('canvas', { id: 'categoryChart', role: 'img', 'aria-label': 'Spending by category' })),
  );

  const weekdayCard = el('section', { class: 'card span-4' },
    el('h2', {}, 'Spending by day of week'),
    el('div', { class: 'chart-wrap' }, el('canvas', { id: 'weekdayChart', role: 'img', 'aria-label': 'Spending by weekday' })),
  );

  // 4. Category MoM Comparison (6 cols) + Payment Methods & Top Expenses (6 cols)
  const momCard = el('section', { class: 'card span-6' },
    el('div', { class: 'row between' }, el('h2', {}, 'Categories vs last month'), el('small', { class: 'muted' }, 'Click a row to filter')),
  );
  const momList = el('div', { class: 'list-stack' });
  const cats = (data.categories || []).slice(0, 8);
  if (!cats.length) {
    momList.append(el('div', { class: 'empty' }, 'No category spending yet.'));
  } else {
    for (const c of cats) {
      const diff = Number(c.total_paise || 0) - Number(c.previous_paise || 0);
      const budgetTxt = c.budget_paise > 0 ? ` / ${money(c.budget_paise)} limit` : '';
      const row = el('div', { class: 'list-row clickable' },
        el('div', { class: 'grow' },
          el('strong', {}, c.name),
          el('small', {}, `Last mo: ${money(c.previous_paise)}${budgetTxt}`),
        ),
        el('div', { class: 'row' },
          diff !== 0 ? el('span', { class: `badge ${diff > 0 ? 'warn' : 'positive'}` }, `${diff > 0 ? '+' : ''}${money(diff)}`) : null,
          el('strong', { class: 'money' }, money(c.total_paise)),
        ),
      );
      row.onclick = () => txFilterLink({ category: c.id, month: monthKey, kind: 'expenses' });
      momList.append(row);
    }
  }
  momCard.append(momList);

  const paymentCard = el('section', { class: 'card span-6' },
    el('h2', {}, 'Payment methods'),
    el('div', { class: 'chart-wrap' }, el('canvas', { id: 'paymentChart', role: 'img', 'aria-label': 'Spending by payment method' })),
  );

  // 5. Top 5 Largest Expenses (6 cols) + Recent Transactions (6 cols)
  const topExpCard = el('section', { class: 'card span-6' },
    el('div', { class: 'row between' }, el('h2', {}, 'Top expenses'), el('a', { class: 'btn small', href: `#/transactions?month=${monthKey}&sort=amount_desc` }, 'See all')),
  );
  if (!(data.top_expenses || []).length) {
    topExpCard.append(el('div', { class: 'empty' }, 'No expenses this month.'));
  } else {
    const tList = el('div', { class: 'list-stack' });
    for (const item of data.top_expenses) {
      tList.append(el('div', { class: 'list-row' },
        el('div', { class: 'grow' },
          el('strong', { class: 'truncate' }, item.description),
          el('small', {}, `${item.transaction_date} · ${item.category_name} · ${item.payment_method_name}`),
        ),
        el('strong', { class: 'money' }, money(item.amount_paise)),
      ));
    }
    topExpCard.append(tList);
  }

  const recentCard = el('section', { class: 'card span-6' },
    el('div', { class: 'row between' }, el('h2', {}, 'Recent activity'), el('a', { class: 'btn small', href: `#/transactions?month=${monthKey}` }, 'History')),
  );
  if (!(data.recent_transactions || []).length) {
    recentCard.append(el('div', { class: 'empty' }, 'No activity yet this month.'));
  } else {
    const rList = el('div', { class: 'list-stack' });
    for (const item of data.recent_transactions) {
      const meta = KIND_META[item.kind || 'expense'] || KIND_META.expense;
      const sub = [item.transaction_date, item.account_name];
      if (item.to_account_name) sub.push(`→ ${item.to_account_name}`);
      if (item.contact_name) sub.push(`· ${item.contact_name}`);
      rList.append(el('div', { class: 'list-row' },
        el('div', { class: 'grow' },
          el('div', { class: 'row' },
            el('strong', { class: 'truncate' }, item.description),
            item.kind !== 'expense' ? el('span', { class: `badge ${meta.tone}` }, meta.short) : null,
          ),
          el('small', {}, sub.filter(Boolean).join(' ')),
        ),
        el('strong', { class: `money ${item.kind === 'refund' || item.kind === 'repay_in' ? 'positive' : ''}` }, money(item.amount_paise)),
      ));
    }
    recentCard.append(rList);
  }

  const grid = el('div', { class: 'dashboard-grid' },
    paceCard, planCard, cashflowCard, accountsCard, peopleCard, categoryCard, weekdayCard, momCard, paymentCard, topExpCard, recentCard,
  );
  if (data.category_budgets?.length) {
    const cbCard = el('section', { class: 'card span-12' }, el('h2', {}, 'Category budgets'));
    const cbGrid = el('div', { class: 'budget-category-grid' });
    data.category_budgets.forEach(item => {
      const over = item.spent_paise > item.limit_paise;
      cbGrid.append(progress(item.category_name, item.spent_paise, item.limit_paise, over ? `Over by ${money(item.spent_paise - item.limit_paise)}` : `${money(item.remaining_paise)} left`));
    });
    cbCard.append(cbGrid);
    grid.append(cbCard);
  }
  root.append(grid);

  const asOfDay = monthKey === localDate().slice(0, 7) ? Number(localDate().slice(8, 10)) : Number(monthRange(monthKey)[1].slice(8, 10));
  const draw = () => {
    cumulativePaceChart(document.querySelector('#paceChart'), {
      daily: data.daily,
      prevDaily: data.previous_daily,
      monthKey,
      asOfDay,
      limitPaise: data.spending_limit_paise,
      onSelectDate: dateStr => txFilterLink({ from: dateStr, to: dateStr, kind: 'expenses' }),
    });
    cashflowTrendChart(document.querySelector('#cashChart'), data.cashflow, m => txFilterLink({ month: m }));
    donutChart(document.querySelector('#categoryChart'), data.categories, c => txFilterLink({ category: c.id, month: monthKey, kind: 'expenses' }));
    weekdayBarChart(document.querySelector('#weekdayChart'), data.weekday);
    horizontalBarChart(document.querySelector('#paymentChart'), data.payments, p => txFilterLink({ payment: p.id, month: monthKey, kind: 'expenses' }));
  };
  let timer;
  let lastWidth = grid.clientWidth;
  const observer = new ResizeObserver(() => {
    if (grid.clientWidth === lastWidth) return;
    lastWidth = grid.clientWidth;
    clearTimeout(timer);
    timer = setTimeout(draw, 80);
  });
  observer.observe(grid);
  setViewCleanup(() => { clearTimeout(timer); observer.disconnect(); });
  requestAnimationFrame(draw);
}
