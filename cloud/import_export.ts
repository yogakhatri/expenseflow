import type { Env } from "./db";
import { bad, json, norm, validDate } from "./db";
import { isValidKind, normalizeKind } from "./ledger";
import { lookupMap, parsePaise, paymentAlias } from "./parse";
import { buildTransactionFilters } from "./transactions";

function formatPaise(paise: number): string {
  return `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, "0")}`;
}

function csvSafe(value: string): string {
  const trimmed = value.trimStart();
  const safe = trimmed && "=+-@".includes(trimmed[0]) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field.replace(/\r$/, ""));
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ""));
}

export async function handleExport(env: Env, url: URL): Promise<Response> {
  const { whereSQL, args } = buildTransactionFilters(url);
  const r = await env.DB.prepare(
    `SELECT t.transaction_date,t.amount_paise,t.kind,t.description,c.name category,p.name payment,COALESCE(a.name,'') account,COALESCE(ta.name,'') to_account,COALESCE(co.name,'') person,COALESCE(t.due_date,'') due_date,t.notes
    FROM transactions t
    JOIN categories c ON c.id=t.category_id
    JOIN payment_methods p ON p.id=t.payment_method_id
    LEFT JOIN accounts a ON a.id=t.account_id
    LEFT JOIN accounts ta ON ta.id=t.to_account_id
    LEFT JOIN contacts co ON co.id=t.contact_id
    WHERE ${whereSQL} ORDER BY t.transaction_date,t.id`,
  )
    .bind(...args)
    .all<any>();
  const lines = [
    "Date,Amount,Kind,Description,Category,Payment,Account,To Account,Person,Due Date,Notes",
  ];
  for (const x of r.results) {
    lines.push(
      [
        x.transaction_date,
        formatPaise(Number(x.amount_paise)),
        x.kind || "expense",
        x.description,
        x.category,
        x.payment,
        x.account,
        x.to_account,
        x.person,
        x.due_date,
        x.notes,
      ]
        .map((v: any) => csvSafe(String(v ?? "")))
        .join(","),
    );
  }
  return new Response(lines.join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "cache-control": "no-store",
      "content-disposition": 'attachment; filename="expenseflow.csv"',
    },
  });
}

export async function handleImport(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") return bad("Method not allowed", 405);
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return bad("CSV file is required");
  if (file.size > 2_097_152) return bad("Import file is too large", 413);
  const rows = parseCSV(await file.text());
  if (rows.length < 2) return bad("CSV has no data");
  const header = new Map(rows[0].map((v, i) => [norm(v), i]));
  for (const col of ["date", "amount", "description", "category", "payment"])
    if (!header.has(col)) return bad(`Missing CSV column: ${col}`);

  const [cats, pays, accounts, contacts] = await Promise.all([
    lookupMap(env, "categories"),
    lookupMap(env, "payment_methods"),
    lookupMap(env, "accounts"),
    lookupMap(env, "contacts"),
  ]);
  const other = cats.ids.get("other") || 0;
  const cash = pays.ids.get("cash") || 0;
  const fallbackAcct = accounts.ids.get("cash") || null;
  const items: any[] = [];
  const warnings: string[] = [];

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const get = (name: string) => {
      const idx = header.get(name);
      return idx != null ? String(row[idx] ?? "").trim() : "";
    };
    const amount = parsePaise(get("amount"));
    const date = get("date");
    if (!amount) {
      warnings.push(`Row ${i + 1} invalid amount`);
      continue;
    }
    if (!validDate(date)) {
      warnings.push(`Row ${i + 1} invalid date`);
      continue;
    }
    let kind = normalizeKind(get("kind"));
    if (!isValidKind(kind)) kind = "expense";
    const catName = get("category");
    const cat = cats.ids.get(norm(catName)) || other;
    if (!cats.ids.get(norm(catName)))
      warnings.push(`Row ${i + 1} unknown category; set to Other`);
    const payKey = paymentAlias(get("payment"));
    const pay = pays.ids.get(payKey) || cash;
    if (!pays.ids.get(payKey))
      warnings.push(`Row ${i + 1} unknown payment; set to Cash`);
    const acct =
      accounts.ids.get(norm(get("account"))) ||
      pays.defaultAccount.get(pay) ||
      fallbackAcct;
    const toAcct = accounts.ids.get(norm(get("to account"))) || null;
    const person = get("person");
    const contactId = person ? contacts.ids.get(norm(person)) || null : null;
    const due = get("due date");

    items.push({
      amount_paise: amount,
      description: get("description"),
      kind,
      category_id: cat,
      category_name: cats.names.get(cat) || "Other",
      payment_method_id: pay,
      payment_method_name: pays.names.get(pay) || "Cash",
      account_id: acct,
      to_account_id: toAcct,
      contact_id: contactId,
      contact_name: person,
      due_date: validDate(due) ? due : "",
      transaction_date: date,
      notes: get("notes"),
      raw_input: row.join(","),
      source: "csv",
    });
  }
  return json({ items, warnings, preview_only: true });
}
