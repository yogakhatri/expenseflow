import type { Env } from "./db";
import { bad, fingerprint, json, monthDateRange, validDate, validMonthKey } from "./db";
import { createTransaction, isValidKind, prepareTransaction } from "./ledger";
import { readJSON } from "./request";

const MAX_BULK = 500;

export function buildTransactionFilters(url: URL): {
  whereSQL: string;
  args: any[];
} {
  const clauses = ["1=1"];
  const args: any[] = [];
  const search = (url.searchParams.get("search") || "").trim();
  if (search) {
    clauses.push(
      "(t.description LIKE ? OR t.notes LIKE ? OR COALESCE(co.name,'') LIKE ?)",
    );
    args.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }
  const kind = (url.searchParams.get("kind") || "").trim();
  if (kind) {
    if (kind === "expenses") clauses.push("t.kind IN ('expense','refund')");
    else if (kind === "loans")
      clauses.push("t.kind IN ('lend','repay_in','borrow','repay_out')");
    else {
      const parts = kind
        .split(",")
        .map((x) => x.trim())
        .filter((x) => isValidKind(x));
      if (parts.length) {
        clauses.push(`t.kind IN (${parts.map(() => "?").join(",")})`);
        args.push(...parts);
      }
    }
  }
  for (const [key, column] of [
    ["category", "t.category_id"],
    ["payment", "t.payment_method_id"],
    ["contact", "t.contact_id"],
  ] as const) {
    const value = url.searchParams.get(key);
    if (value && Number.isSafeInteger(Number(value))) {
      clauses.push(`${column}=?`);
      args.push(Number(value));
    }
  }
  const account = url.searchParams.get("account");
  if (account && Number.isSafeInteger(Number(account))) {
    clauses.push("(t.account_id=? OR t.to_account_id=?)");
    args.push(Number(account), Number(account));
  }
  const month = url.searchParams.get("month") || "";
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (validMonthKey(month) && !from && !to) {
    const [start, next] = monthDateRange(month);
    clauses.push("t.transaction_date>=? AND t.transaction_date<?");
    args.push(start, next);
  } else {
    if (from && validDate(from)) {
      clauses.push("t.transaction_date>=?");
      args.push(from);
    }
    if (to && validDate(to)) {
      clauses.push("t.transaction_date<=?");
      args.push(to);
    }
  }
  const min = Number(url.searchParams.get("min"));
  const max = Number(url.searchParams.get("max"));
  if (Number.isSafeInteger(min) && min > 0) {
    clauses.push("t.amount_paise>=?");
    args.push(min);
  }
  if (Number.isSafeInteger(max) && max > 0) {
    clauses.push("t.amount_paise<=?");
    args.push(max);
  }
  return { whereSQL: clauses.join(" AND "), args };
}

export async function handleTransactions(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  if (request.method === "POST") {
    const input = await readJSON(request);
    try {
      return json({ id: await createTransaction(env, input) }, 201);
    } catch (error: any) {
      return json(
        { error: error.message, duplicate: !!error.duplicate },
        error.status || 500,
      );
    }
  }
  if (request.method !== "GET") return bad("Method not allowed", 405);

  const { whereSQL, args } = buildTransactionFilters(url);
  const sort = url.searchParams.get("sort");
  const order =
    sort === "oldest"
      ? "t.transaction_date ASC,t.id ASC"
      : sort === "amount_desc"
        ? "t.amount_paise DESC,t.id DESC"
        : sort === "amount_asc"
          ? "t.amount_paise ASC,t.id DESC"
          : "t.transaction_date DESC,t.id DESC";
  const limit = Math.min(
    200,
    Math.max(1, Number(url.searchParams.get("limit") || 100) || 100),
  );
  const offset = Math.max(0, Number(url.searchParams.get("offset") || 0) || 0);

  const results = await env.DB.batch([
    env.DB.prepare(
      `SELECT
        COUNT(*) total_count,
        COALESCE(SUM(CASE WHEN t.kind IN ('expense','refund') THEN 1 ELSE 0 END),0) expense_count,
        COALESCE(SUM(CASE WHEN t.kind='expense' THEN t.amount_paise WHEN t.kind='refund' THEN -t.amount_paise ELSE 0 END),0) net_expense_paise,
        COALESCE(SUM(CASE WHEN t.kind='transfer' THEN t.amount_paise ELSE 0 END),0) transfer_paise,
        COALESCE(SUM(CASE WHEN t.kind='lend' THEN t.amount_paise ELSE 0 END),0) lend_paise,
        COALESCE(SUM(CASE WHEN t.kind='borrow' THEN t.amount_paise ELSE 0 END),0) borrow_paise,
        COALESCE(SUM(CASE WHEN t.kind IN ('expense','refund') AND COALESCE(a.account_type,'bank')<>'credit_card' THEN (CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) ELSE 0 END),0) direct_expense_paise,
        COALESCE(SUM(CASE WHEN t.kind IN ('expense','refund') AND COALESCE(a.account_type,'bank')='credit_card' THEN (CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) ELSE 0 END),0) credit_card_expense_paise
      FROM transactions t
      LEFT JOIN accounts a ON a.id=t.account_id
      LEFT JOIN contacts co ON co.id=t.contact_id
      WHERE ${whereSQL}`,
    ).bind(...args),
    env.DB.prepare(
      `SELECT t.id,t.amount_paise,t.description,t.kind,t.category_id,c.name category_name,t.payment_method_id,p.name payment_method_name,
        t.account_id,COALESCE(a.name,'') account_name,t.to_account_id,COALESCE(ta.name,'') to_account_name,
        t.contact_id,COALESCE(co.name,'') contact_name,COALESCE(t.due_date,'') due_date,
        t.transaction_date,t.notes,t.raw_input,t.source,t.ai_confidence,COALESCE(t.ai_model,'') ai_model,
        t.ai_processed,t.version,t.created_at,t.updated_at
      FROM transactions t
      JOIN categories c ON c.id=t.category_id
      JOIN payment_methods p ON p.id=t.payment_method_id
      LEFT JOIN accounts a ON a.id=t.account_id
      LEFT JOIN accounts ta ON ta.id=t.to_account_id
      LEFT JOIN contacts co ON co.id=t.contact_id
      WHERE ${whereSQL} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ).bind(...args, limit, offset),
  ]);

  const sum: any = results[0]?.results?.[0] || {};
  const expenseCount = Number(sum.expense_count || 0);
  const netExpense = Number(sum.net_expense_paise || 0);
  const items = (results[1]?.results || []).map((x: any) => ({
    ...x,
    ai_processed: !!x.ai_processed,
  }));
  return json({
    items,
    limit,
    offset,
    summary: {
      total_count: Number(sum.total_count || 0),
      expense_count: expenseCount,
      net_expense_paise: netExpense,
      transfer_paise: Number(sum.transfer_paise || 0),
      lend_paise: Number(sum.lend_paise || 0),
      borrow_paise: Number(sum.borrow_paise || 0),
      avg_expense_paise: expenseCount > 0 ? Math.floor(netExpense / expenseCount) : 0,
      direct_expense_paise: Number(sum.direct_expense_paise || 0),
      credit_card_expense_paise: Number(sum.credit_card_expense_paise || 0),
    },
  });
}

export async function handleBulk(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return bad("Method not allowed", 405);
  const payload: any = await readJSON(request);
  if (
    !Array.isArray(payload.items) ||
    payload.items.length < 1 ||
    payload.items.length > MAX_BULK
  )
    return bad("Invalid bulk item count");
  const fingerprints: string[] = [];
  const seen = new Set<string>();
  for (const item of payload.items) {
    const validation = await prepareTransaction(env, item);
    if (validation) return bad(validation);
    const fp = await fingerprint(item);
    if (seen.has(fp) && payload.allow_duplicates !== true)
      return json(
        { error: "Possible duplicate transactions", duplicate: true },
        409,
      );
    seen.add(fp);
    fingerprints.push(fp);
  }
  const incoming = payload.items.map((item: any, index: number) => ({
    amount_paise: item.amount_paise,
    description: item.description.trim(),
    kind: item.kind,
    category_id: item.category_id,
    payment_method_id: item.payment_method_id,
    account_id: item.account_id ?? null,
    to_account_id: item.to_account_id ?? null,
    contact_id: item.contact_id ?? null,
    due_date: item.due_date || null,
    transaction_date: item.transaction_date,
    notes: item.notes || "",
    raw_input: item.raw_input || "",
    source: item.source || "manual",
    ai_confidence: item.ai_confidence ?? null,
    ai_model: item.ai_model || null,
    ai_processed: item.ai_processed ? 1 : 0,
    fingerprint: fingerprints[index],
  }));
  // One atomic SQL statement checks fingerprints and inserts all rows or zero.
  const result = await env.DB.prepare(
    `
    WITH incoming AS MATERIALIZED (
      SELECT
        json_extract(value,'$.amount_paise') amount_paise,
        json_extract(value,'$.description') description,
        json_extract(value,'$.kind') kind,
        json_extract(value,'$.category_id') category_id,
        json_extract(value,'$.payment_method_id') payment_method_id,
        json_extract(value,'$.account_id') account_id,
        json_extract(value,'$.to_account_id') to_account_id,
        json_extract(value,'$.contact_id') contact_id,
        json_extract(value,'$.due_date') due_date,
        json_extract(value,'$.transaction_date') transaction_date,
        json_extract(value,'$.notes') notes,
        json_extract(value,'$.raw_input') raw_input,
        json_extract(value,'$.source') source,
        json_extract(value,'$.ai_confidence') ai_confidence,
        json_extract(value,'$.ai_model') ai_model,
        json_extract(value,'$.ai_processed') ai_processed,
        json_extract(value,'$.fingerprint') fingerprint
      FROM json_each(?)
    )
    INSERT INTO transactions(amount_paise,description,kind,category_id,payment_method_id,account_id,to_account_id,contact_id,due_date,transaction_date,notes,raw_input,source,ai_confidence,ai_model,ai_processed,fingerprint)
    SELECT amount_paise,description,kind,category_id,payment_method_id,account_id,to_account_id,contact_id,due_date,transaction_date,notes,raw_input,source,ai_confidence,ai_model,ai_processed,fingerprint
    FROM incoming
    WHERE ? OR NOT EXISTS (
      SELECT 1 FROM transactions t JOIN incoming i ON i.fingerprint=t.fingerprint
    )
  `,
  )
    .bind(JSON.stringify(incoming), payload.allow_duplicates === true ? 1 : 0)
    .run();
  if (!result.meta.changes)
    return json(
      { error: "Possible duplicate transactions", duplicate: true },
      409,
    );
  return json({ created: result.meta.changes }, 201);
}

export async function handleBulkUpdate(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") return bad("Method not allowed", 405);
  const payload: any = await readJSON(request);
  if (
    !Array.isArray(payload.ids) ||
    payload.ids.length < 1 ||
    payload.ids.length > MAX_BULK
  )
    return bad("Invalid bulk item count");
  const ids = payload.ids.map(Number).filter((x: number) => Number.isInteger(x) && x > 0);
  if (ids.length !== payload.ids.length) return bad("Invalid ID");

  const existing = await env.DB.prepare(
    `SELECT * FROM transactions WHERE id IN (${ids.map(() => "?").join(",")})`,
  )
    .bind(...ids)
    .all<any>();

  const statements = [];
  for (const row of existing.results) {
    const merged: any = {
      amount_paise: Number(row.amount_paise),
      description: String(row.description),
      kind: payload.kind !== undefined ? payload.kind : row.kind,
      category_id:
        payload.category_id !== undefined
          ? payload.category_id
          : Number(row.category_id),
      payment_method_id:
        payload.payment_method_id !== undefined
          ? payload.payment_method_id
          : Number(row.payment_method_id),
      account_id:
        payload.account_id !== undefined
          ? payload.account_id
          : row.account_id != null
            ? Number(row.account_id)
            : null,
      to_account_id:
        payload.to_account_id !== undefined
          ? payload.to_account_id
          : row.to_account_id != null
            ? Number(row.to_account_id)
            : null,
      contact_id: row.contact_id != null ? Number(row.contact_id) : null,
      due_date: row.due_date || "",
      transaction_date: String(row.transaction_date),
      notes: String(row.notes || ""),
      raw_input: String(row.raw_input || ""),
      source: String(row.source || "manual"),
    };
    const err = await prepareTransaction(env, merged);
    if (err) return bad(err);
    const fp = await fingerprint(merged);
    statements.push(
      env.DB.prepare(
        "UPDATE transactions SET kind=?,category_id=?,payment_method_id=?,account_id=?,to_account_id=?,contact_id=?,due_date=?,fingerprint=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",
      ).bind(
        merged.kind,
        merged.category_id,
        merged.payment_method_id,
        merged.account_id,
        merged.to_account_id,
        merged.contact_id,
        merged.due_date || null,
        fp,
        row.id,
      ),
    );
  }
  if (statements.length) await env.DB.batch(statements);
  return json({ ok: true });
}

export async function handleBulkDelete(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") return bad("Method not allowed", 405);
  const payload = await readJSON<{ ids: number[] }>(request);
  if (
    !Array.isArray(payload.ids) ||
    payload.ids.length < 1 ||
    payload.ids.length > MAX_BULK
  )
    return bad("Invalid bulk item count");
  await env.DB.batch(
    payload.ids.map((id) =>
      env.DB.prepare("DELETE FROM transactions WHERE id=?").bind(id),
    ),
  );
  return json({ ok: true });
}

export async function handleTransactionByID(
  request: Request,
  env: Env,
  id: number,
): Promise<Response> {
  if (request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM transactions WHERE id=?").bind(id).run();
    return json({ ok: true });
  }
  if (request.method !== "PUT") return bad("Method not allowed", 405);
  const input: any = await readJSON(request);
  const validation = await prepareTransaction(env, input);
  if (validation) return bad(validation);
  if (!Number.isInteger(input.version) || input.version < 1)
    return bad("version is required");
  const fp = await fingerprint(input);
  const duplicate = await env.DB.prepare(
    "SELECT id FROM transactions WHERE fingerprint=? AND id<>? LIMIT 1",
  )
    .bind(fp, id)
    .first();
  if (duplicate)
    return json(
      { error: "Possible duplicate transaction", duplicate: true },
      409,
    );
  const result = await env.DB.prepare(
    `
    UPDATE transactions SET amount_paise=?,description=?,kind=?,category_id=?,payment_method_id=?,account_id=?,to_account_id=?,contact_id=?,due_date=?,transaction_date=?,notes=?,raw_input=?,source=?,fingerprint=?,version=version+1,updated_at=CURRENT_TIMESTAMP
    WHERE id=? AND version=?
      AND NOT EXISTS (SELECT 1 FROM transactions WHERE fingerprint=? AND id<>?)
  `,
  )
    .bind(
      input.amount_paise,
      input.description.trim(),
      input.kind,
      input.category_id,
      input.payment_method_id,
      input.account_id || null,
      input.to_account_id || null,
      input.contact_id || null,
      input.due_date || null,
      input.transaction_date,
      input.notes || "",
      input.raw_input || "",
      input.source || "manual",
      fp,
      id,
      input.version,
      fp,
      id,
    )
    .run();
  if (!result.meta.changes) {
    if (
      await env.DB.prepare(
        "SELECT id FROM transactions WHERE fingerprint=? AND id<>? LIMIT 1",
      )
        .bind(fp, id)
        .first()
    ) {
      return json(
        { error: "Possible duplicate transaction", duplicate: true },
        409,
      );
    }
    return bad("Transaction changed elsewhere; refresh and retry", 409);
  }
  return json({ ok: true });
}
