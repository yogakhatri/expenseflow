import type { Env } from "./db";
import {
  bad,
  json,
  monthDateRange,
  nextRecurringDate,
  validDate,
  validMonthKey,
} from "./db";
import { readJSON } from "./request";

export async function handleIncome(
  request: Request,
  env: Env,
  url: URL,
  id?: number,
): Promise<Response> {
  if (id && request.method === "DELETE") {
    const r = await env.DB.prepare("DELETE FROM income_entries WHERE id=?")
      .bind(id)
      .run();
    if (!r.meta.changes) return bad("Income not found", 404);
    return json({ ok: true });
  }
  if (id && request.method === "PUT") {
    const x: any = await readJSON(request);
    const cat =
      typeof x.category === "string" && x.category.trim()
        ? x.category.trim()
        : "Salary";
    if (
      !Number.isInteger(x.amount_paise) ||
      x.amount_paise <= 0 ||
      typeof x.source !== "string" ||
      !x.source.trim() ||
      x.source.length > 120 ||
      cat.length > 40 ||
      !validDate(x.income_date) ||
      !Number.isInteger(x.version) ||
      x.version < 1
    )
      return bad("Invalid income");
    if (
      x.account_id &&
      !(await env.DB.prepare("SELECT 1 FROM accounts WHERE id=?")
        .bind(x.account_id)
        .first())
    )
      return bad("Invalid account");
    const r = await env.DB.prepare(
      `UPDATE income_entries SET amount_paise=?,source=?,category=?,account_id=?,income_date=?,notes=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND version=?`,
    )
      .bind(
        x.amount_paise,
        x.source.trim(),
        cat,
        x.account_id || null,
        x.income_date,
        x.notes || "",
        id,
        x.version,
      )
      .run();
    if (!r.meta.changes)
      return bad("Income changed elsewhere; refresh and retry", 409);
    return json({ ok: true });
  }
  if (!id && request.method === "GET") {
    const month = url.searchParams.get("month") || "";
    if (month && !validMonthKey(month)) return bad("Invalid month");
    const clauses = ["1=1"];
    const args: any[] = [];
    if (month) {
      const [start, next] = monthDateRange(month);
      clauses.push("i.income_date>=? AND i.income_date<?");
      args.push(start, next);
    }
    const search = (url.searchParams.get("search") || "").trim();
    if (search) {
      clauses.push("(i.source LIKE ? OR i.notes LIKE ?)");
      args.push(`%${search}%`, `%${search}%`);
    }
    const cat = (url.searchParams.get("category") || "").trim();
    if (cat) {
      clauses.push("LOWER(i.category)=LOWER(?)");
      args.push(cat);
    }
    const r = await env.DB.prepare(
      `SELECT i.id,i.amount_paise,i.source,COALESCE(i.category,'Salary') category,i.account_id,COALESCE(a.name,'') account_name,i.income_date,i.notes,i.version,i.created_at,i.updated_at FROM income_entries i LEFT JOIN accounts a ON a.id=i.account_id WHERE ${clauses.join(" AND ")} ORDER BY i.income_date DESC,i.id DESC`,
    )
      .bind(...args)
      .all<any>();
    let total = 0;
    const byCategory: Record<string, number> = {};
    for (const x of r.results) {
      const amt = Number(x.amount_paise || 0);
      const c = String(x.category || "Salary");
      total += amt;
      byCategory[c] = (byCategory[c] || 0) + amt;
    }
    return json({ items: r.results, total_paise: total, by_category: byCategory });
  }
  if (!id && request.method === "POST") {
    const x: any = await readJSON(request);
    const cat =
      typeof x.category === "string" && x.category.trim()
        ? x.category.trim()
        : "Salary";
    if (
      !Number.isInteger(x.amount_paise) ||
      x.amount_paise <= 0 ||
      typeof x.source !== "string" ||
      !x.source.trim() ||
      x.source.length > 120 ||
      cat.length > 40 ||
      !validDate(x.income_date)
    )
      return bad("Invalid income");
    if (
      x.account_id &&
      !(await env.DB.prepare("SELECT 1 FROM accounts WHERE id=?")
        .bind(x.account_id)
        .first())
    )
      return bad("Invalid account");
    const r = await env.DB.prepare(
      "INSERT INTO income_entries(amount_paise,source,category,account_id,income_date,notes) VALUES(?,?,?,?,?,?)",
    )
      .bind(
        x.amount_paise,
        x.source.trim(),
        cat,
        x.account_id || null,
        x.income_date,
        x.notes || "",
      )
      .run();
    return json({ id: r.meta.last_row_id }, 201);
  }
  return bad("Method not allowed", 405);
}

export async function handleBudget(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  if (request.method === "GET") {
    const month = url.searchParams.get("month") || "";
    if (!validMonthKey(month)) return bad("Invalid month");
    const [start, next] = monthDateRange(month);
    const startDate = new Date(`${start}T00:00:00Z`);
    const monthEnd = new Date(new Date(`${next}T00:00:00Z`).getTime() - 86400000)
      .toISOString()
      .slice(0, 10);
    const threeMonthsAgo = new Date(
      Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth() - 3, 1),
    )
      .toISOString()
      .slice(0, 10);
    const headerDate = request.headers.get("X-Local-Date") || "";
    const today = validDate(headerDate)
      ? headerDate
      : new Date().toISOString().slice(0, 10);
    let afterDate = today;
    if (afterDate < start) afterDate = `${start.slice(0, 8)}00`;
    if (afterDate > monthEnd) afterDate = monthEnd;

    const results = await env.DB.batch([
      env.DB.prepare(
        "SELECT expected_income_paise,spending_limit_paise,savings_target_paise FROM monthly_budgets WHERE month_key=?",
      ).bind(month),
      env.DB.prepare(
        `SELECT c.id category_id,c.name category_name,COALESCE(cb.limit_paise,0) limit_paise,
          COALESCE(SUM(CASE WHEN t.kind='expense' THEN t.amount_paise WHEN t.kind='refund' THEN -t.amount_paise ELSE 0 END),0) spent_paise
        FROM categories c LEFT JOIN category_budgets cb ON cb.category_id=c.id AND cb.month_key=?
        LEFT JOIN transactions t ON t.category_id=c.id AND t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')
        WHERE c.enabled=1 GROUP BY c.id ORDER BY c.name`,
      ).bind(month, start, next),
      env.DB.prepare(
        `SELECT category_id, COALESCE(SUM(CASE WHEN kind='expense' THEN amount_paise WHEN kind='refund' THEN -amount_paise ELSE 0 END),0) total
        FROM transactions WHERE transaction_date>=? AND transaction_date<? AND kind IN ('expense','refund') GROUP BY category_id`,
      ).bind(threeMonthsAgo, start),
      env.DB.prepare(
        "SELECT COALESCE(SUM(amount_paise),0) total FROM income_entries WHERE income_date>=? AND income_date<?",
      ).bind(start, next),
      env.DB.prepare(
        "SELECT COALESCE(SUM(opening_balance_paise),0) opening FROM accounts WHERE enabled=1",
      ),
      env.DB.prepare(
        "SELECT COALESCE(SUM(amount_paise),0) total FROM income_entries WHERE income_date<?",
      ).bind(start),
      env.DB.prepare(
        "SELECT COALESCE(SUM(CASE WHEN kind='expense' THEN amount_paise WHEN kind='refund' THEN -amount_paise ELSE 0 END),0) total FROM transactions WHERE transaction_date<? AND kind IN ('expense','refund')",
      ).bind(start),
      env.DB.prepare("SELECT value FROM settings WHERE key='carryover_enabled'"),
      env.DB.prepare(
        "SELECT amount_paise,frequency,anchor_day,next_date FROM recurring_expenses WHERE enabled=1 AND next_date<=?",
      ).bind(monthEnd),
      env.DB.prepare(
        "SELECT amount_paise,frequency,anchor_day,next_date FROM recurring_income WHERE enabled=1 AND next_date<=?",
      ).bind(monthEnd),
    ]);

    const base: any = results[0]?.results?.[0] || null;
    const avgMap = new Map(
      (results[2]?.results || []).map((x: any) => [
        Number(x.category_id),
        Math.max(0, Math.floor(Number(x.total || 0) / 3)),
      ]),
    );
    const categories = (results[1]?.results || []).map((x: any) => ({
      ...x,
      avg_3m_paise: avgMap.get(Number(x.category_id)) || 0,
    }));
    const opening = Number((results[4]?.results?.[0] as any)?.opening || 0);
    const priorInc = Number((results[5]?.results?.[0] as any)?.total || 0);
    const priorExp = Number((results[6]?.results?.[0] as any)?.total || 0);
    const carryoverEnabled =
      String((results[7]?.results?.[0] as any)?.value ?? "true").toLowerCase() ===
      "true";

    const sumUpcoming = (list: any[]) => {
      let tot = 0;
      for (const item of list) {
        let cur = String(item.next_date);
        while (cur <= monthEnd) {
          if (cur > afterDate) tot += Number(item.amount_paise || 0);
          const n = nextRecurringDate(
            cur,
            String(item.frequency),
            Number(item.anchor_day),
          );
          if (n === cur) break;
          cur = n;
        }
      }
      return tot;
    };

    return json({
      month,
      expected_income_paise: Number(base?.expected_income_paise || 0),
      received_income_paise: Number(
        (results[3]?.results?.[0] as any)?.total || 0,
      ),
      spending_limit_paise: Number(base?.spending_limit_paise || 0),
      savings_target_paise: Number(base?.savings_target_paise || 0),
      carryover_enabled: carryoverEnabled,
      carryover_paise: opening + priorInc - priorExp,
      upcoming_recurring_paise: sumUpcoming(results[8]?.results || []),
      upcoming_recurring_income_paise: sumUpcoming(results[9]?.results || []),
      categories,
    });
  }
  if (request.method !== "PUT") return bad("Method not allowed", 405);
  const x: any = await readJSON(request);
  if (
    !validMonthKey(x.month) ||
    !Number.isInteger(x.expected_income_paise) ||
    x.expected_income_paise < 0 ||
    !Number.isInteger(x.spending_limit_paise) ||
    x.spending_limit_paise < 0 ||
    !Number.isInteger(x.savings_target_paise) ||
    x.savings_target_paise < 0 ||
    !Array.isArray(x.categories) ||
    x.categories.length > 200
  )
    return bad("Invalid budget");
  const statements = [
    env.DB.prepare(
      `INSERT INTO monthly_budgets(month_key,expected_income_paise,spending_limit_paise,savings_target_paise) VALUES(?,?,?,?) ON CONFLICT(month_key) DO UPDATE SET expected_income_paise=excluded.expected_income_paise,spending_limit_paise=excluded.spending_limit_paise,savings_target_paise=excluded.savings_target_paise,updated_at=CURRENT_TIMESTAMP`,
    ).bind(
      x.month,
      x.expected_income_paise,
      x.spending_limit_paise,
      x.savings_target_paise,
    ),
    env.DB.prepare("DELETE FROM category_budgets WHERE month_key=?").bind(
      x.month,
    ),
  ];
  for (const c of x.categories) {
    if (!c.limit_paise) continue;
    if (
      !Number.isInteger(c.category_id) ||
      c.category_id <= 0 ||
      !Number.isInteger(c.limit_paise) ||
      c.limit_paise < 0
    )
      return bad("Invalid category budget");
    statements.push(
      env.DB.prepare(
        "INSERT INTO category_budgets(month_key,category_id,limit_paise) VALUES(?,?,?)",
      ).bind(x.month, c.category_id, c.limit_paise),
    );
  }
  await env.DB.batch(statements);
  return json({ ok: true });
}

export async function handleBudgetCopy(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") return bad("Method not allowed", 405);
  const req = await readJSON<{ from_month: string; to_month: string }>(request);
  if (
    !validMonthKey(req.from_month) ||
    !validMonthKey(req.to_month) ||
    req.from_month === req.to_month
  )
    return bad("Invalid source or target month");
  const base = await env.DB.prepare(
    "SELECT expected_income_paise,spending_limit_paise,savings_target_paise FROM monthly_budgets WHERE month_key=?",
  )
    .bind(req.from_month)
    .first<any>();
  if (!base) return bad(`No saved plan found for ${req.from_month}`, 404);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO monthly_budgets(month_key,expected_income_paise,spending_limit_paise,savings_target_paise) VALUES(?,?,?,?) ON CONFLICT(month_key) DO UPDATE SET expected_income_paise=excluded.expected_income_paise,spending_limit_paise=excluded.spending_limit_paise,savings_target_paise=excluded.savings_target_paise,updated_at=CURRENT_TIMESTAMP`,
    ).bind(
      req.to_month,
      Number(base.expected_income_paise || 0),
      Number(base.spending_limit_paise || 0),
      Number(base.savings_target_paise || 0),
    ),
    env.DB.prepare("DELETE FROM category_budgets WHERE month_key=?").bind(
      req.to_month,
    ),
    env.DB.prepare(
      "INSERT INTO category_budgets(month_key,category_id,limit_paise) SELECT ?,category_id,limit_paise FROM category_budgets WHERE month_key=?",
    ).bind(req.to_month, req.from_month),
  ]);
  return json({ ok: true });
}
