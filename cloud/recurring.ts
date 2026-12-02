import type { Env } from "./db";
import { bad, json, nextRecurringDate, validDate } from "./db";
import { createTransaction } from "./ledger";
import { readJSON } from "./request";

export async function handleRecurring(
  request: Request,
  env: Env,
  id?: number,
): Promise<Response> {
  if (!id && request.method === "GET") {
    const r = await env.DB.prepare(
      `SELECT r.*,c.name category_name,p.name payment_name,COALESCE(a.name,'') account_name FROM recurring_expenses r JOIN categories c ON c.id=r.category_id JOIN payment_methods p ON p.id=r.payment_method_id LEFT JOIN accounts a ON a.id=r.account_id ORDER BY r.enabled DESC,r.next_date`,
    ).all();
    return json({
      items: r.results.map((x: any) => ({ ...x, enabled: !!x.enabled })),
    });
  }
  const x: any =
    request.method === "POST" || request.method === "PUT"
      ? await readJSON(request)
      : null;
  if (
    (request.method === "POST" || request.method === "PUT") &&
    (!x.description?.trim() ||
      !Number.isInteger(x.amount_paise) ||
      x.amount_paise <= 0 ||
      !["weekly", "monthly", "yearly"].includes(x.frequency) ||
      !validDate(x.next_date))
  )
    return bad("Invalid recurring expense");
  const anchor = x
    ? Number(x.anchor_day || new Date(`${x.next_date}T00:00:00Z`).getUTCDate())
    : 0;
  if (!id && request.method === "POST") {
    const r = await env.DB.prepare(
      "INSERT INTO recurring_expenses(description,amount_paise,category_id,payment_method_id,account_id,frequency,anchor_day,next_date,enabled) VALUES(?,?,?,?,?,?,?,?,?)",
    )
      .bind(
        x.description.trim(),
        x.amount_paise,
        x.category_id,
        x.payment_method_id,
        x.account_id || null,
        x.frequency,
        anchor,
        x.next_date,
        x.enabled === false ? 0 : 1,
      )
      .run();
    return json({ id: r.meta.last_row_id }, 201);
  }
  if (id && request.method === "PUT") {
    await env.DB.prepare(
      "UPDATE recurring_expenses SET description=?,amount_paise=?,category_id=?,payment_method_id=?,account_id=?,frequency=?,anchor_day=?,next_date=?,enabled=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
    )
      .bind(
        x.description.trim(),
        x.amount_paise,
        x.category_id,
        x.payment_method_id,
        x.account_id || null,
        x.frequency,
        anchor,
        x.next_date,
        x.enabled === false ? 0 : 1,
        id,
      )
      .run();
    return json({ ok: true });
  }
  if (id && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM recurring_expenses WHERE id=?")
      .bind(id)
      .run();
    return json({ ok: true });
  }
  return bad("Method not allowed", 405);
}

export async function handleRecurringIncome(
  request: Request,
  env: Env,
  id?: number,
): Promise<Response> {
  if (!id && request.method === "GET") {
    const r = await env.DB.prepare(
      `SELECT r.*,COALESCE(a.name,'') account_name FROM recurring_income r LEFT JOIN accounts a ON a.id=r.account_id ORDER BY r.enabled DESC,r.next_date`,
    ).all();
    return json({
      items: r.results.map((x: any) => ({ ...x, enabled: !!x.enabled })),
    });
  }
  const x: any =
    request.method === "POST" || request.method === "PUT"
      ? await readJSON(request)
      : null;
  if (
    (request.method === "POST" || request.method === "PUT") &&
    (!x.source?.trim() ||
      !Number.isInteger(x.amount_paise) ||
      x.amount_paise <= 0 ||
      !["weekly", "monthly", "yearly"].includes(x.frequency) ||
      !validDate(x.next_date))
  )
    return bad("Invalid recurring income");
  const cat =
    typeof x?.category === "string" && x.category.trim()
      ? x.category.trim()
      : "Salary";
  const anchor = x
    ? Number(x.anchor_day || new Date(`${x.next_date}T00:00:00Z`).getUTCDate())
    : 0;
  if (!id && request.method === "POST") {
    const r = await env.DB.prepare(
      "INSERT INTO recurring_income(source,category,amount_paise,account_id,frequency,anchor_day,next_date,enabled) VALUES(?,?,?,?,?,?,?,?)",
    )
      .bind(
        x.source.trim(),
        cat,
        x.amount_paise,
        x.account_id || null,
        x.frequency,
        anchor,
        x.next_date,
        x.enabled === false ? 0 : 1,
      )
      .run();
    return json({ id: r.meta.last_row_id }, 201);
  }
  if (id && request.method === "PUT") {
    await env.DB.prepare(
      "UPDATE recurring_income SET source=?,category=?,amount_paise=?,account_id=?,frequency=?,anchor_day=?,next_date=?,enabled=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
    )
      .bind(
        x.source.trim(),
        cat,
        x.amount_paise,
        x.account_id || null,
        x.frequency,
        anchor,
        x.next_date,
        x.enabled === false ? 0 : 1,
        id,
      )
      .run();
    return json({ ok: true });
  }
  if (id && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM recurring_income WHERE id=?")
      .bind(id)
      .run();
    return json({ ok: true });
  }
  return bad("Method not allowed", 405);
}

export async function processRecurring(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") return bad("Method not allowed", 405);
  const x = await readJSON<{ until: string }>(request);
  const until = validDate(x.until)
    ? x.until
    : new Date().toISOString().slice(0, 10);
  const [dueExp, dueInc] = await env.DB.batch([
    env.DB.prepare(
      "SELECT * FROM recurring_expenses WHERE enabled=1 AND next_date<=? ORDER BY next_date",
    ).bind(until),
    env.DB.prepare(
      "SELECT * FROM recurring_income WHERE enabled=1 AND next_date<=? ORDER BY next_date",
    ).bind(until),
  ]);

  let created = 0;
  for (const r of (dueExp?.results || []) as any[]) {
    let date = String(r.next_date);
    while (date <= until) {
      const tx = {
        amount_paise: Number(r.amount_paise),
        description: r.description,
        kind: "expense",
        category_id: Number(r.category_id),
        payment_method_id: Number(r.payment_method_id),
        account_id: r.account_id ? Number(r.account_id) : null,
        transaction_date: date,
        notes: "",
        raw_input: `recurring:${r.id}`,
        source: "recurring",
      };
      try {
        await createTransaction(env, tx, false);
        created++;
      } catch (e: any) {
        if (e.status !== 409) throw e;
      }
      date = nextRecurringDate(date, r.frequency, Number(r.anchor_day));
    }
    await env.DB.prepare(
      "UPDATE recurring_expenses SET next_date=?,last_generated_date=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
    )
      .bind(date, until, r.id)
      .run();
  }

  for (const r of (dueInc?.results || []) as any[]) {
    let date = String(r.next_date);
    while (date <= until) {
      const exists = await env.DB.prepare(
        "SELECT id FROM income_entries WHERE source=? AND amount_paise=? AND income_date=? LIMIT 1",
      )
        .bind(r.source, r.amount_paise, date)
        .first();
      if (!exists) {
        await env.DB.prepare(
          "INSERT INTO income_entries(amount_paise,source,category,account_id,income_date,notes) VALUES(?,?,?,?,?,?)",
        )
          .bind(
            r.amount_paise,
            r.source,
            r.category || "Salary",
            r.account_id || null,
            date,
            `recurring-income:${r.id}`,
          )
          .run();
        created++;
      }
      date = nextRecurringDate(date, r.frequency, Number(r.anchor_day));
    }
    await env.DB.prepare(
      "UPDATE recurring_income SET next_date=?,last_generated_date=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
    )
      .bind(date, until, r.id)
      .run();
  }

  return json({ created });
}
