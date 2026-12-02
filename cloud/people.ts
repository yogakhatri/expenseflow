import type { Env } from "./db";
import { bad, json, validDate } from "./db";
import { readJSON } from "./request";

export interface ContactSummary {
  id: number;
  name: string;
  note: string;
  enabled: boolean;
  lent_paise: number;
  repaid_in_paise: number;
  borrowed_paise: number;
  repaid_out_paise: number;
  net_paise: number;
  next_due_date?: string;
  overdue: boolean;
  last_activity?: string;
}

export async function contactItems(env: Env): Promise<ContactSummary[]> {
  const result = await env.DB.prepare(
    "SELECT id,name,note,enabled FROM contacts ORDER BY enabled DESC,name ASC",
  ).all<any>();
  return result.results.map((x) => ({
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
}

export async function resolveOrCreateContact(
  env: Env,
  name: string,
): Promise<number> {
  const clean = name.trim();
  if (!clean || clean.length > 80) return 0;
  const existing = await env.DB.prepare(
    "SELECT id FROM contacts WHERE LOWER(name)=LOWER(?) LIMIT 1",
  )
    .bind(clean)
    .first<any>();
  if (existing?.id) return Number(existing.id);
  try {
    const res = await env.DB.prepare("INSERT INTO contacts(name) VALUES(?)")
      .bind(clean)
      .run();
    return Number(res.meta.last_row_id || 0);
  } catch {
    const retry = await env.DB.prepare(
      "SELECT id FROM contacts WHERE LOWER(name)=LOWER(?) LIMIT 1",
    )
      .bind(clean)
      .first<any>();
    return Number(retry?.id || 0);
  }
}

export function buildPeopleSummaries(
  contacts: ContactSummary[],
  txRows: any[],
  asOfDate: string,
): {
  items: ContactSummary[];
  summary: {
    receivable_paise: number;
    payable_paise: number;
    net_paise: number;
    overdue_count: number;
  };
} {
  const byId = new Map(contacts.map((c) => [c.id, c]));
  for (const row of txRows) {
    const c = byId.get(Number(row.contact_id));
    if (!c) continue;
    const total = Number(row.total || 0);
    const kind = String(row.kind || "");
    if (kind === "lend") c.lent_paise += total;
    else if (kind === "repay_in") c.repaid_in_paise += total;
    else if (kind === "borrow") c.borrowed_paise += total;
    else if (kind === "repay_out") c.repaid_out_paise += total;
    const lastTx = row.last_tx ? String(row.last_tx) : "";
    if (lastTx && (!c.last_activity || lastTx > c.last_activity))
      c.last_activity = lastTx;
    const minDue = row.min_due ? String(row.min_due) : "";
    if (minDue && (!c.next_due_date || minDue < c.next_due_date))
      c.next_due_date = minDue;
  }

  let receivable = 0;
  let payable = 0;
  let overdueCount = 0;
  for (const c of contacts) {
    c.net_paise =
      c.lent_paise - c.repaid_in_paise - (c.borrowed_paise - c.repaid_out_paise);
    if (c.net_paise > 0) receivable += c.net_paise;
    else if (c.net_paise < 0) payable += -c.net_paise;
    else c.next_due_date = undefined;
    if (c.net_paise !== 0 && c.next_due_date && c.next_due_date < asOfDate) {
      c.overdue = true;
      overdueCount++;
    }
  }
  contacts.sort(
    (a, b) =>
      Math.abs(b.net_paise) - Math.abs(a.net_paise) ||
      a.name.localeCompare(b.name),
  );
  return {
    items: contacts,
    summary: {
      receivable_paise: receivable,
      payable_paise: payable,
      net_paise: receivable - payable,
      overdue_count: overdueCount,
    },
  };
}

export async function computePeopleBalances(env: Env, asOfDate: string) {
  const results = await env.DB.batch([
    env.DB.prepare(
      "SELECT id,name,note,enabled FROM contacts ORDER BY enabled DESC,name ASC",
    ),
    env.DB.prepare(
      "SELECT contact_id, kind, COALESCE(SUM(amount_paise),0) total, MAX(transaction_date) last_tx, MIN(NULLIF(due_date,'')) min_due FROM transactions WHERE contact_id IS NOT NULL AND transaction_date<=? GROUP BY contact_id, kind",
    ).bind(asOfDate),
  ]);
  const contacts: ContactSummary[] = (results[0]?.results || []).map((x: any) => ({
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
  return buildPeopleSummaries(contacts, results[1]?.results || [], asOfDate);
}

export async function handlePeople(env: Env, url: URL): Promise<Response> {
  const asOf = validDate(url.searchParams.get("date"))
    ? url.searchParams.get("date")!
    : new Date().toISOString().slice(0, 10);
  return json(await computePeopleBalances(env, asOf));
}

export async function handleContacts(
  request: Request,
  env: Env,
  id?: number,
): Promise<Response> {
  if (!id && request.method === "GET") {
    return json({ items: await contactItems(env) });
  }
  const payload: any =
    request.method === "POST" || request.method === "PUT"
      ? await readJSON(request)
      : null;
  if (!id && request.method === "POST") {
    const name = typeof payload.name === "string" ? payload.name.trim() : "";
    const note = typeof payload.note === "string" ? payload.note.trim() : "";
    if (!name || name.length > 80 || note.length > 300)
      return bad("Invalid person name or note");
    try {
      const res = await env.DB.prepare(
        "INSERT INTO contacts(name,note) VALUES(?,?)",
      )
        .bind(name, note)
        .run();
      return json({ id: res.meta.last_row_id }, 201);
    } catch {
      return bad("Person already exists", 409);
    }
  }
  if (id && request.method === "PUT") {
    const name = typeof payload.name === "string" ? payload.name.trim() : "";
    const note = typeof payload.note === "string" ? payload.note.trim() : "";
    if (!name || name.length > 80 || note.length > 300)
      return bad("Invalid person name or note");
    try {
      await env.DB.prepare(
        "UPDATE contacts SET name=?,note=?,enabled=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
      )
        .bind(name, note, payload.enabled === false ? 0 : 1, id)
        .run();
      return json({ ok: true });
    } catch {
      return bad("Could not update person", 409);
    }
  }
  if (id && request.method === "DELETE") {
    if (
      await env.DB.prepare(
        "SELECT id FROM transactions WHERE contact_id=? LIMIT 1",
      )
        .bind(id)
        .first()
    )
      return bad("Person has transactions; disable them instead", 409);
    await env.DB.prepare("DELETE FROM contacts WHERE id=?").bind(id).run();
    return json({ ok: true });
  }
  return bad("Method not allowed", 405);
}
