import type { Env } from "./db";
import { bad, clampedDate, json, validDate } from "./db";
import { isValidKind, KIND_RULES } from "./ledger";
import { readJSON } from "./request";

export interface AccountSummary {
  id: number;
  name: string;
  account_type: string;
  opening_balance_paise: number;
  credit_limit_paise: number | null;
  statement_day: number | null;
  due_day: number | null;
  enabled: boolean;
  balance_paise: number;
  outstanding_paise: number;
  unbilled_paise: number;
  billed_due_paise: number;
  utilization_pct: number;
  last_statement_date?: string;
  next_statement_date?: string;
  next_due_date?: string;
}

const VALID_ACCOUNT_TYPES = new Set(["cash", "bank", "wallet", "credit_card"]);

function validateAccount(payload: any): string {
  if (!payload || typeof payload.name !== "string" || !payload.name.trim() || payload.name.trim().length > 80)
    return "Invalid account name";
  const type = typeof payload.account_type === "string" && payload.account_type.trim()
    ? payload.account_type.trim().toLowerCase()
    : "bank";
  if (!VALID_ACCOUNT_TYPES.has(type)) return "Invalid account type";
  payload.account_type = type;
  const opening = payload.opening_balance_paise ?? 0;
  if (!Number.isSafeInteger(opening) || opening < -10_000_000_000 || opening > 10_000_000_000)
    return "Invalid opening balance";
  payload.opening_balance_paise = opening;
  if (payload.credit_limit_paise != null && (!Number.isSafeInteger(payload.credit_limit_paise) || payload.credit_limit_paise <= 0))
    return "Credit limit must be positive";
  if (payload.statement_day != null && (!Number.isInteger(payload.statement_day) || payload.statement_day < 1 || payload.statement_day > 31))
    return "Statement day must be between 1 and 31";
  if (payload.due_day != null && (!Number.isInteger(payload.due_day) || payload.due_day < 1 || payload.due_day > 31))
    return "Due day must be between 1 and 31";
  if (type !== "credit_card") {
    payload.credit_limit_paise = null;
    payload.statement_day = null;
    payload.due_day = null;
  }
  return "";
}

export async function accountItems(env: Env): Promise<AccountSummary[]> {
  const result = await env.DB.prepare(
    "SELECT id,name,account_type,opening_balance_paise,credit_limit_paise,statement_day,due_day,enabled FROM accounts ORDER BY enabled DESC,name ASC",
  ).all<any>();
  return result.results.map((x) => ({
    id: Number(x.id),
    name: String(x.name),
    account_type: String(x.account_type || "bank"),
    opening_balance_paise: Number(x.opening_balance_paise || 0),
    credit_limit_paise: x.credit_limit_paise != null ? Number(x.credit_limit_paise) : null,
    statement_day: x.statement_day != null ? Number(x.statement_day) : null,
    due_day: x.due_day != null ? Number(x.due_day) : null,
    enabled: !!x.enabled,
    balance_paise: Number(x.opening_balance_paise || 0),
    outstanding_paise: 0,
    unbilled_paise: 0,
    billed_due_paise: 0,
    utilization_pct: 0,
  }));
}

function statementCycleDates(
  asOfDate: string,
  statementDay: number,
  dueDay: number | null,
): { lastStmt: string; nextStmt: string; nextDue: string } {
  const d = new Date(`${asOfDate}T00:00:00Z`);
  const curStmt = clampedDate(d.getUTCFullYear(), d.getUTCMonth(), statementDay);
  let prevStmt: Date;
  let upcomingStmt: Date;
  if (curStmt.getTime() <= d.getTime()) {
    prevStmt = curStmt;
    upcomingStmt = clampedDate(d.getUTCFullYear(), d.getUTCMonth() + 1, statementDay);
  } else {
    upcomingStmt = curStmt;
    prevStmt = clampedDate(d.getUTCFullYear(), d.getUTCMonth() - 1, statementDay);
  }
  const lastStmt = prevStmt.toISOString().slice(0, 10);
  const nextStmt = upcomingStmt.toISOString().slice(0, 10);
  let nextDue = "";
  if (dueDay && dueDay >= 1) {
    let due = clampedDate(prevStmt.getUTCFullYear(), prevStmt.getUTCMonth(), dueDay);
    if (due.getTime() <= prevStmt.getTime())
      due = clampedDate(prevStmt.getUTCFullYear(), prevStmt.getUTCMonth() + 1, dueDay);
    if (due.getTime() < d.getTime()) {
      due = clampedDate(upcomingStmt.getUTCFullYear(), upcomingStmt.getUTCMonth(), dueDay);
      if (due.getTime() <= upcomingStmt.getTime())
        due = clampedDate(upcomingStmt.getUTCFullYear(), upcomingStmt.getUTCMonth() + 1, dueDay);
    }
    nextDue = due.toISOString().slice(0, 10);
  }
  return { lastStmt, nextStmt, nextDue };
}

export function applyBalanceAggregates(
  items: AccountSummary[],
  incomeRows: any[],
  txRows: any[],
  unbilledRows: any[],
  asOfDate: string,
): AccountSummary[] {
  const balances = new Map<number, number>();
  for (const acc of items) balances.set(acc.id, acc.opening_balance_paise);

  for (const row of incomeRows) {
    const aid = Number(row.account_id);
    if (aid) balances.set(aid, (balances.get(aid) || 0) + Number(row.total || 0));
  }
  for (const row of txRows) {
    const kind = String(row.kind || "expense");
    if (!isValidKind(kind)) continue;
    const rule = KIND_RULES[kind];
    const total = Number(row.total || 0);
    const fromId = Number(row.account_id || 0);
    const toId = Number(row.to_account_id || 0);
    if (fromId && rule.fromAccountSign)
      balances.set(fromId, (balances.get(fromId) || 0) + rule.fromAccountSign * total);
    if (toId && rule.toAccountSign)
      balances.set(toId, (balances.get(toId) || 0) + rule.toAccountSign * total);
  }

  const ccById = new Map<number, AccountSummary>();
  for (const acc of items) {
    acc.balance_paise = balances.get(acc.id) || 0;
    if (acc.account_type !== "credit_card") continue;
    acc.outstanding_paise = acc.balance_paise < 0 ? -acc.balance_paise : 0;
    if (acc.credit_limit_paise && acc.credit_limit_paise > 0 && acc.outstanding_paise > 0) {
      acc.utilization_pct = Math.floor((acc.outstanding_paise * 100) / acc.credit_limit_paise);
    }
    if (acc.statement_day) {
      const cycle = statementCycleDates(asOfDate, acc.statement_day, acc.due_day);
      acc.last_statement_date = cycle.lastStmt;
      acc.next_statement_date = cycle.nextStmt;
      if (cycle.nextDue) acc.next_due_date = cycle.nextDue;
      ccById.set(acc.id, acc);
    } else {
      acc.billed_due_paise = acc.outstanding_paise;
    }
  }

  if (ccById.size && unbilledRows.length) {
    const rawUnbilled = new Map<number, number>();
    for (const row of unbilledRows) {
      const aid = Number(row.account_id || 0);
      const card = ccById.get(aid);
      if (!card || !card.last_statement_date) continue;
      const txDate = String(row.transaction_date || "");
      if (txDate <= card.last_statement_date || txDate > asOfDate) continue;
      const total = Number(row.total || 0);
      const kind = String(row.kind || "");
      if (kind === "expense" || kind === "lend")
        rawUnbilled.set(aid, (rawUnbilled.get(aid) || 0) + total);
      else if (kind === "refund" || kind === "repay_in")
        rawUnbilled.set(aid, (rawUnbilled.get(aid) || 0) - total);
    }
    for (const [aid, card] of ccById.entries()) {
      const unbilled = Math.min(card.outstanding_paise, Math.max(0, rawUnbilled.get(aid) || 0));
      card.unbilled_paise = unbilled;
      card.billed_due_paise = card.outstanding_paise - unbilled;
    }
  }
  return items;
}

export async function computeAccountBalances(
  env: Env,
  asOfDate: string,
): Promise<AccountSummary[]> {
  const items = await accountItems(env);
  let minStmt = "";
  for (const acc of items) {
    if (acc.account_type === "credit_card" && acc.statement_day) {
      const { lastStmt } = statementCycleDates(asOfDate, acc.statement_day, acc.due_day);
      if (lastStmt && (!minStmt || lastStmt < minStmt)) minStmt = lastStmt;
    }
  }
  const results = await env.DB.batch([
    env.DB.prepare(
      "SELECT account_id, COALESCE(SUM(amount_paise),0) total FROM income_entries WHERE account_id IS NOT NULL AND income_date<=? GROUP BY account_id",
    ).bind(asOfDate),
    env.DB.prepare(
      "SELECT account_id, to_account_id, kind, COALESCE(SUM(amount_paise),0) total FROM transactions WHERE transaction_date<=? GROUP BY account_id, to_account_id, kind",
    ).bind(asOfDate),
    minStmt
      ? env.DB.prepare(
          "SELECT account_id, transaction_date, kind, COALESCE(SUM(amount_paise),0) total FROM transactions WHERE account_id IS NOT NULL AND transaction_date>? AND transaction_date<=? GROUP BY account_id, transaction_date, kind",
        ).bind(minStmt, asOfDate)
      : env.DB.prepare("SELECT 0 account_id, '' transaction_date, '' kind, 0 total WHERE 0"),
  ]);
  return applyBalanceAggregates(
    items,
    results[0]?.results || [],
    results[1]?.results || [],
    results[2]?.results || [],
    asOfDate,
  );
}

export async function handleAccounts(
  request: Request,
  env: Env,
  url: URL,
  id?: number,
): Promise<Response> {
  if (!id && request.method === "GET") {
    if (url.searchParams.get("with_balances") === "1") {
      const asOf = validDate(url.searchParams.get("date"))
        ? url.searchParams.get("date")!
        : new Date().toISOString().slice(0, 10);
      return json({ items: await computeAccountBalances(env, asOf) });
    }
    return json({ items: await accountItems(env) });
  }
  const payload: any =
    request.method === "POST" || request.method === "PUT"
      ? await readJSON(request)
      : null;
  if (!id && request.method === "POST") {
    const err = validateAccount(payload);
    if (err) return bad(err);
    try {
      const res = await env.DB.prepare(
        "INSERT INTO accounts(name,account_type,opening_balance_paise,credit_limit_paise,statement_day,due_day) VALUES(?,?,?,?,?,?)",
      )
        .bind(
          payload.name.trim(),
          payload.account_type,
          payload.opening_balance_paise,
          payload.credit_limit_paise ?? null,
          payload.statement_day ?? null,
          payload.due_day ?? null,
        )
        .run();
      return json({ id: res.meta.last_row_id }, 201);
    } catch {
      return bad("Account already exists or is invalid", 409);
    }
  }
  if (id && request.method === "PUT") {
    const err = validateAccount(payload);
    if (err) return bad(err);
    try {
      const res = await env.DB.prepare(
        "UPDATE accounts SET name=?,account_type=?,opening_balance_paise=?,credit_limit_paise=?,statement_day=?,due_day=?,enabled=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
      )
        .bind(
          payload.name.trim(),
          payload.account_type,
          payload.opening_balance_paise,
          payload.credit_limit_paise ?? null,
          payload.statement_day ?? null,
          payload.due_day ?? null,
          payload.enabled === false ? 0 : 1,
          id,
        )
        .run();
      if (!res.meta.changes) return bad("Account not found", 404);
      return json({ ok: true });
    } catch {
      return bad("Could not update account", 409);
    }
  }
  if (id && request.method === "DELETE") {
    const refs = await env.DB.batch([
      env.DB.prepare("SELECT id FROM transactions WHERE account_id=? OR to_account_id=? LIMIT 1").bind(id, id),
      env.DB.prepare("SELECT id FROM income_entries WHERE account_id=? LIMIT 1").bind(id),
      env.DB.prepare("SELECT id FROM payment_methods WHERE default_account_id=? LIMIT 1").bind(id),
      env.DB.prepare("SELECT id FROM recurring_expenses WHERE account_id=? LIMIT 1").bind(id),
      env.DB.prepare("SELECT id FROM recurring_income WHERE account_id=? LIMIT 1").bind(id),
    ]);
    if (refs.some((r) => (r.results || []).length > 0))
      return bad("Item is referenced; disable it instead", 409);
    await env.DB.prepare("DELETE FROM accounts WHERE id=?").bind(id).run();
    return json({ ok: true });
  }
  return bad("Method not allowed", 405);
}
