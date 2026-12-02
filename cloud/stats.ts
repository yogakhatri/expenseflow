import { accountItems, applyBalanceAggregates } from "./accounts";
import type { Env } from "./db";
import { json, nextRecurringDate, nonNegative, validDate } from "./db";
import { buildPeopleSummaries, type ContactSummary } from "./people";

function scopeClause(scope: string): string {
  if (scope === "direct") return " AND COALESCE(a.account_type,'bank')<>'credit_card'";
  if (scope === "credit_card") return " AND COALESCE(a.account_type,'bank')='credit_card'";
  return "";
}

function upcomingTotal(rows: any[], afterDate: string, monthEnd: string): number {
  let total = 0;
  for (const item of rows) {
    let next = String(item.next_date);
    while (next <= monthEnd) {
      if (next > afterDate) total += Number(item.amount_paise || 0);
      const following = nextRecurringDate(
        next,
        String(item.frequency),
        Number(item.anchor_day),
      );
      if (following === next) break;
      next = following;
    }
  }
  return total;
}

export async function handleStats(env: Env, url: URL): Promise<Response> {
  const date = validDate(url.searchParams.get("date") || "")
    ? url.searchParams.get("date")!
    : new Date().toISOString().slice(0, 10);
  const rawScope = (url.searchParams.get("scope") || "all").toLowerCase();
  const scope = rawScope === "direct" || rawScope === "credit_card" ? rawScope : "all";
  const historyMonths = url.searchParams.get("months") === "12" ? 12 : 6;

  const d = new Date(`${date}T00:00:00Z`);
  const current = date.slice(0, 7);
  const monthStart = `${current}-01`;
  const nextMonthDate = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1),
  );
  const nextMonth = nextMonthDate.toISOString().slice(0, 10);
  const monthEnd = new Date(nextMonthDate.getTime() - 86400000)
    .toISOString()
    .slice(0, 10);
  const prevMonthStartDate = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1),
  );
  const prevMonthStart = prevMonthStartDate.toISOString().slice(0, 10);
  const prevMonthDays = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0),
  ).getUTCDate();
  const prevSameDayEnd = new Date(
    Date.UTC(
      prevMonthStartDate.getUTCFullYear(),
      prevMonthStartDate.getUTCMonth(),
      Math.min(d.getUTCDate(), prevMonthDays),
    ),
  )
    .toISOString()
    .slice(0, 10);
  const historyStartDate = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - (historyMonths - 1), 1),
  );
  const historyStart = historyStartDate.toISOString().slice(0, 10);
  const sc = scopeClause(scope);

  const accountDefs = await accountItems(env);
  let minStmt = "";
  for (const acc of accountDefs) {
    if (acc.account_type === "credit_card" && acc.statement_day) {
      const curStmt = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), Math.min(acc.statement_day, Number(monthEnd.slice(8, 10)))));
      const stmt = curStmt.getTime() <= d.getTime()
        ? curStmt
        : new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, Math.min(acc.statement_day, prevMonthDays)));
      const s = stmt.toISOString().slice(0, 10);
      if (!minStmt || s < minStmt) minStmt = s;
    }
  }

  const results = await env.DB.batch([
    env.DB.prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN t.kind='expense' THEN t.amount_paise WHEN t.kind='refund' THEN -t.amount_paise ELSE 0 END),0) this_month_paise,
        COALESCE(SUM(CASE WHEN t.kind='expense' THEN t.amount_paise ELSE 0 END),0) gross_expense_paise,
        COALESCE(SUM(CASE WHEN t.kind='refund' THEN t.amount_paise ELSE 0 END),0) refund_paise,
        COALESCE(SUM(CASE WHEN t.kind IN ('expense','refund') AND COALESCE(a.account_type,'bank')<>'credit_card' THEN (CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) ELSE 0 END),0) direct_spend_paise,
        COALESCE(SUM(CASE WHEN t.kind IN ('expense','refund') AND COALESCE(a.account_type,'bank')='credit_card' THEN (CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) ELSE 0 END),0) credit_card_spend_paise,
        COALESCE(SUM(CASE WHEN t.kind='transfer' THEN t.amount_paise ELSE 0 END),0) transfer_paise,
        COALESCE(SUM(CASE WHEN t.kind IN ('expense','refund') AND t.source='recurring' THEN (CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) ELSE 0 END),0) fixed_spend_paise,
        COALESCE(SUM(CASE WHEN t.transaction_date=? AND t.kind IN ('expense','refund') THEN (CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) ELSE 0 END),0) today_paise,
        COALESCE(SUM(CASE WHEN t.kind IN ('expense','refund') THEN 1 ELSE 0 END),0) transaction_count
      FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id
      WHERE t.transaction_date>=? AND t.transaction_date<?${sc}`,
    ).bind(date, monthStart, nextMonth),
    env.DB.prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN t.kind='expense' THEN t.amount_paise WHEN t.kind='refund' THEN -t.amount_paise ELSE 0 END),0) prev_total,
        COALESCE(SUM(CASE WHEN t.transaction_date<=? THEN (CASE WHEN t.kind='expense' THEN t.amount_paise WHEN t.kind='refund' THEN -t.amount_paise ELSE 0 END) ELSE 0 END),0) prev_same_day
      FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id
      WHERE t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')${sc}`,
    ).bind(prevSameDayEnd, prevMonthStart, monthStart),
    env.DB.prepare(
      "SELECT COALESCE(SUM(amount_paise),0) value FROM income_entries WHERE income_date>=? AND income_date<?",
    ).bind(monthStart, nextMonth),
    env.DB.prepare(
      "SELECT expected_income_paise,spending_limit_paise,savings_target_paise FROM monthly_budgets WHERE month_key=?",
    ).bind(current),
    env.DB.prepare(
      "SELECT value FROM settings WHERE key='carryover_enabled'",
    ),
    env.DB.prepare(
      "SELECT COALESCE(SUM(opening_balance_paise),0) opening FROM accounts WHERE enabled=1",
    ),
    env.DB.prepare(
      "SELECT COALESCE(SUM(amount_paise),0) total FROM income_entries WHERE income_date<?",
    ).bind(monthStart),
    env.DB.prepare(
      "SELECT COALESCE(SUM(CASE WHEN kind='expense' THEN amount_paise WHEN kind='refund' THEN -amount_paise ELSE 0 END),0) total FROM transactions WHERE transaction_date<? AND kind IN ('expense','refund')",
    ).bind(monthStart),
    env.DB.prepare(
      "SELECT COALESCE(SUM(amount_paise),0) total FROM income_entries WHERE income_date<?",
    ).bind(historyStart),
    env.DB.prepare(
      "SELECT COALESCE(SUM(CASE WHEN kind='expense' THEN amount_paise WHEN kind='refund' THEN -amount_paise ELSE 0 END),0) total FROM transactions WHERE transaction_date<? AND kind IN ('expense','refund')",
    ).bind(historyStart),
    env.DB.prepare(
      `SELECT t.transaction_date date,SUM(CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) total_paise
      FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id
      WHERE t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')${sc} GROUP BY t.transaction_date ORDER BY t.transaction_date`,
    ).bind(monthStart, nextMonth),
    env.DB.prepare(
      `SELECT CAST(substr(t.transaction_date,9,2) AS INTEGER) day,SUM(CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) total_paise
      FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id
      WHERE t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')${sc} GROUP BY day ORDER BY day`,
    ).bind(prevMonthStart, monthStart),
    env.DB.prepare(
      `SELECT c.id,c.name,c.color,
        COALESCE(SUM(CASE WHEN t.transaction_date>=? THEN (CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) ELSE 0 END),0) total_paise,
        COALESCE(SUM(CASE WHEN t.transaction_date<? THEN (CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) ELSE 0 END),0) previous_paise,
        COALESCE(cb.limit_paise,0) budget_paise
      FROM transactions t
      JOIN categories c ON c.id=t.category_id
      LEFT JOIN accounts a ON a.id=t.account_id
      LEFT JOIN category_budgets cb ON cb.category_id=c.id AND cb.month_key=?
      WHERE t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')${sc}
      GROUP BY c.id HAVING total_paise<>0 OR previous_paise<>0 ORDER BY total_paise DESC, previous_paise DESC`,
    ).bind(monthStart, monthStart, current, prevMonthStart, nextMonth),
    env.DB.prepare(
      `SELECT p.id,p.name,SUM(CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) total_paise
      FROM transactions t JOIN payment_methods p ON p.id=t.payment_method_id LEFT JOIN accounts a ON a.id=t.account_id
      WHERE t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')${sc} GROUP BY p.id ORDER BY total_paise DESC`,
    ).bind(monthStart, nextMonth),
    env.DB.prepare(
      `SELECT CAST(strftime('%w', t.transaction_date) AS INTEGER) day,
        SUM(CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) total_paise,COUNT(*) count
      FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id
      WHERE t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')${sc} GROUP BY day`,
    ).bind(monthStart, nextMonth),
    env.DB.prepare(
      `SELECT t.id,t.description,t.amount_paise,t.transaction_date,c.name category_name,p.name payment_method_name
      FROM transactions t JOIN categories c ON c.id=t.category_id JOIN payment_methods p ON p.id=t.payment_method_id LEFT JOIN accounts a ON a.id=t.account_id
      WHERE t.transaction_date>=? AND t.transaction_date<? AND t.kind='expense'${sc} ORDER BY t.amount_paise DESC,t.id DESC LIMIT 5`,
    ).bind(monthStart, nextMonth),
    env.DB.prepare(
      `SELECT t.id,t.description,t.kind,t.amount_paise,t.transaction_date,c.name category_name,p.name payment_method_name,
        COALESCE(a.name,'') account_name,COALESCE(ta.name,'') to_account_name,COALESCE(co.name,'') contact_name
      FROM transactions t JOIN categories c ON c.id=t.category_id JOIN payment_methods p ON p.id=t.payment_method_id
      LEFT JOIN accounts a ON a.id=t.account_id LEFT JOIN accounts ta ON ta.id=t.to_account_id LEFT JOIN contacts co ON co.id=t.contact_id
      WHERE t.transaction_date>=? AND t.transaction_date<?${sc} ORDER BY t.transaction_date DESC,t.id DESC LIMIT 6`,
    ).bind(monthStart, nextMonth),
    env.DB.prepare(
      "SELECT amount_paise,frequency,anchor_day,next_date FROM recurring_expenses WHERE enabled=1 AND next_date<=?",
    ).bind(monthEnd),
    env.DB.prepare(
      "SELECT amount_paise,frequency,anchor_day,next_date FROM recurring_income WHERE enabled=1 AND next_date<=?",
    ).bind(monthEnd),
    env.DB.prepare(
      `SELECT substr(t.transaction_date,1,7) month,SUM(CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) value
      FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id
      WHERE t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')${sc} GROUP BY month`,
    ).bind(historyStart, nextMonth),
    env.DB.prepare(
      "SELECT substr(income_date,1,7) month,SUM(amount_paise) value FROM income_entries WHERE income_date>=? AND income_date<? GROUP BY month",
    ).bind(historyStart, nextMonth),
    env.DB.prepare(
      `SELECT c.id category_id,c.name category_name,cb.limit_paise,
        COALESCE(SUM(CASE WHEN t.kind='expense' THEN t.amount_paise WHEN t.kind='refund' THEN -t.amount_paise ELSE 0 END),0) spent_paise
      FROM category_budgets cb JOIN categories c ON c.id=cb.category_id
      LEFT JOIN transactions t ON t.category_id=c.id AND t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')
      WHERE cb.month_key=? GROUP BY c.id ORDER BY c.name`,
    ).bind(monthStart, nextMonth, current),
    env.DB.prepare(
      "SELECT account_id, COALESCE(SUM(amount_paise),0) total FROM income_entries WHERE account_id IS NOT NULL AND income_date<=? GROUP BY account_id",
    ).bind(date),
    env.DB.prepare(
      "SELECT account_id, to_account_id, kind, COALESCE(SUM(amount_paise),0) total FROM transactions WHERE transaction_date<=? GROUP BY account_id, to_account_id, kind",
    ).bind(date),
    minStmt
      ? env.DB.prepare(
          "SELECT account_id, transaction_date, kind, COALESCE(SUM(amount_paise),0) total FROM transactions WHERE account_id IS NOT NULL AND transaction_date>? AND transaction_date<=? GROUP BY account_id, transaction_date, kind",
        ).bind(minStmt, date)
      : env.DB.prepare("SELECT 0 account_id, '' transaction_date, '' kind, 0 total WHERE 0"),
    env.DB.prepare(
      "SELECT id,name,note,enabled FROM contacts ORDER BY enabled DESC,name ASC",
    ),
    env.DB.prepare(
      "SELECT contact_id, kind, COALESCE(SUM(amount_paise),0) total, MAX(transaction_date) last_tx, MIN(NULLIF(due_date,'')) min_due FROM transactions WHERE contact_id IS NOT NULL AND transaction_date<=? GROUP BY contact_id, kind",
    ).bind(date),
  ]);

  const rows = <T = any>(idx: number): T[] =>
    (results[idx]?.results || []) as T[];
  const first = <T = any>(idx: number): T | null => rows<T>(idx)[0] || null;

  const totals: any = first(0);
  const prev: any = first(1);
  const income: any = first(2);
  const budget: any = first(3);
  const carryoverSetting = first<any>(4);
  const openingTotal = Number(first<any>(5)?.opening || 0);
  const priorInc = Number(first<any>(6)?.total || 0);
  const priorExp = Number(first<any>(7)?.total || 0);
  const histPriorInc = Number(first<any>(8)?.total || 0);
  const histPriorExp = Number(first<any>(9)?.total || 0);
  const daily = rows(10);
  const prevDaily = rows(11);
  const categories = rows<any>(12);
  const payments = rows(13);
  const weekdayRaw = rows<any>(14);
  const topExpenses = rows<any>(15);
  const recentTx = rows(16);
  const recExp = rows<any>(17);
  const recInc = rows<any>(18);
  const expenseMonths = new Map(
    rows<any>(19).map((x) => [String(x.month), Number(x.value || 0)]),
  );
  const incomeMonths = new Map(
    rows<any>(20).map((x) => [String(x.month), Number(x.value || 0)]),
  );
  const categoryBudgets = rows<any>(21);

  const accounts = applyBalanceAggregates(
    accountDefs,
    rows(22),
    rows(23),
    rows(24),
    date,
  );
  const contactDefs: ContactSummary[] = rows<any>(25).map((x) => ({
    id: Number(x.id),
    name: String(x.name),
    note: String(x.note || ""),
    enabled: !!x.enabled,
    lent_paise: 0,
    repaid_in_paise: 0,
    borrowed_paise: 0,
    repaid_out_paise: 0,
    net_paise: 0,
    overdue: false,
  }));
  const peopleData = buildPeopleSummaries(contactDefs, rows(26), date);

  const carryoverEnabled =
    String(carryoverSetting?.value ?? "true").toLowerCase() === "true";
  const openingCarryover = openingTotal + priorInc - priorExp;
  const carryApplied = carryoverEnabled ? openingCarryover : 0;

  const upcoming = upcomingTotal(recExp, date, monthEnd);
  const upcomingIncome = upcomingTotal(recInc, date, monthEnd);

  const expense = Number(totals?.this_month_paise || 0);
  const fixedSpend = Number(totals?.fixed_spend_paise || 0);
  const variableSpend = Math.max(0, expense - fixedSpend);
  const incomeTotal = Number(income?.value || 0);
  const expected = Number(budget?.expected_income_paise || 0);
  const limit = Number(budget?.spending_limit_paise || 0);
  const target = Number(budget?.savings_target_paise || 0);
  const net = incomeTotal - expense;
  const savingsGap = nonNegative(target - net);
  const effectiveAvailable = carryApplied + incomeTotal - expense;
  const effectivePool = effectiveAvailable - target - upcoming;
  const budgetRemaining = limit ? limit - expense : null;
  const free = limit
    ? Math.min(effectivePool, (budgetRemaining || 0) - upcoming)
    : effectivePool;

  const daysInMonth = Number(monthEnd.slice(8, 10));
  const daysElapsed = Math.max(1, Number(date.slice(8, 10)));
  const daysRemaining = Math.max(0, daysInMonth - daysElapsed + 1);
  const dailyAvg = Math.floor(expense / daysElapsed);
  const variableDaily = Math.floor(variableSpend / daysElapsed);
  const smartProjected = fixedSpend + upcoming + variableDaily * daysInMonth;
  const safeDaily =
    daysRemaining && free > 0 ? Math.floor(free / daysRemaining) : 0;

  const weekdayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const wdMap = new Map(
    weekdayRaw.map((x) => [
      Number(x.day),
      { total: Number(x.total_paise || 0), count: Number(x.count || 0) },
    ]),
  );
  const weekday = [1, 2, 3, 4, 5, 6, 0].map((wd) => ({
    day: wd,
    name: weekdayNames[wd],
    total_paise: wdMap.get(wd)?.total || 0,
    count: wdMap.get(wd)?.count || 0,
  }));

  let runningNet = openingTotal + histPriorInc - histPriorExp;
  const cashflow: any[] = [];
  for (let i = historyMonths - 1; i >= 0; i--) {
    const monthDate = new Date(
      Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1),
    );
    const month = monthDate.toISOString().slice(0, 7);
    const monthIncome = incomeMonths.get(month) || 0;
    const monthExpense = expenseMonths.get(month) || 0;
    const monthNet = monthIncome - monthExpense;
    runningNet += monthNet;
    cashflow.push({
      month,
      name: monthDate.toLocaleString("en", { month: "short", timeZone: "UTC" }),
      income_paise: monthIncome,
      expense_paise: monthExpense,
      net_paise: monthNet,
      cumulative_net_paise: runningNet,
    });
  }

  let liquidCash = 0;
  let ccDebt = 0;
  for (const acc of accounts) {
    if (!acc.enabled && acc.balance_paise === 0) continue;
    if (acc.account_type === "credit_card") {
      ccDebt += acc.outstanding_paise;
      if (acc.balance_paise > 0) liquidCash += acc.balance_paise;
    } else {
      liquidCash += acc.balance_paise;
    }
  }
  const netCash = liquidCash - ccDebt;
  const top = categories[0];
  const largest = topExpenses[0];

  return json({
    date,
    month: current,
    scope,
    this_month_paise: expense,
    gross_expense_paise: Number(totals?.gross_expense_paise || 0),
    refund_paise: Number(totals?.refund_paise || 0),
    direct_spend_paise: Number(totals?.direct_spend_paise || 0),
    credit_card_spend_paise: Number(totals?.credit_card_spend_paise || 0),
    transfer_paise: Number(totals?.transfer_paise || 0),
    fixed_spend_paise: fixedSpend,
    variable_spend_paise: variableSpend,
    today_paise: Number(totals?.today_paise || 0),
    daily_average_paise: dailyAvg,
    transaction_count: Number(totals?.transaction_count || 0),
    previous_month_paise: Number(prev?.prev_total || 0),
    previous_month_same_day_paise: Number(prev?.prev_same_day || 0),
    income_paise: incomeTotal,
    expected_income_paise: expected,
    spending_limit_paise: limit,
    savings_target_paise: target,
    net_savings_paise: net,
    savings_gap_paise: savingsGap,
    carryover_enabled: carryoverEnabled,
    opening_carryover_paise: openingCarryover,
    effective_available_paise: effectiveAvailable,
    budget_remaining_paise: budgetRemaining,
    upcoming_commitments_paise: upcoming,
    upcoming_income_paise: upcomingIncome,
    free_to_spend_paise: free,
    safe_daily_paise: safeDaily,
    days_remaining: daysRemaining,
    projected_month_end_paise: dailyAvg * daysInMonth,
    smart_projected_paise: smartProjected,
    liquid_cash_paise: liquidCash,
    credit_card_debt_paise: ccDebt,
    net_cash_paise: netCash,
    receivable_paise: peopleData.summary.receivable_paise,
    payable_paise: peopleData.summary.payable_paise,
    net_people_paise: peopleData.summary.net_paise,
    net_worth_paise: netCash + peopleData.summary.net_paise,
    overdue_people_count: peopleData.summary.overdue_count,
    top_category: top?.name || "",
    top_category_paise: Number(top?.total_paise || 0),
    largest_expense: largest?.description || "",
    largest_expense_paise: Number(largest?.amount_paise || 0),
    daily,
    previous_daily: prevDaily,
    categories,
    payments,
    weekday,
    top_expenses: topExpenses,
    recent_transactions: recentTx,
    cashflow,
    category_budgets: categoryBudgets.map((x) => ({
      ...x,
      remaining_paise: Number(x.limit_paise) - Number(x.spent_paise),
    })),
    accounts,
    people: peopleData.items.filter((x) => x.net_paise !== 0),
  });
}
