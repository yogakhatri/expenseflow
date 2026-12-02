import type { Env } from "./db";
import { bad, json, norm, validDate } from "./db";
import { readJSON } from "./request";

export interface LookupMap {
  ids: Map<string, number>;
  names: Map<number, string>;
  defaultAccount: Map<number, number | null>;
}

export async function lookupMap(
  env: Env,
  table: "categories" | "payment_methods" | "accounts" | "contacts",
): Promise<LookupMap> {
  const cols =
    table === "payment_methods"
      ? "id,name,default_account_id"
      : "id,name";
  const result = await env.DB.prepare(
    `SELECT ${cols} FROM ${table} WHERE enabled=1`,
  ).all<any>();
  const ids = new Map<string, number>();
  const names = new Map<number, string>();
  const defaultAccount = new Map<number, number | null>();
  for (const x of result.results) {
    const id = Number(x.id);
    const name = String(x.name);
    ids.set(norm(name), id);
    names.set(id, name);
    if (table === "payment_methods") {
      defaultAccount.set(
        id,
        x.default_account_id != null ? Number(x.default_account_id) : null,
      );
    }
  }
  return { ids, names, defaultAccount };
}

export function parsePaise(value: string): number | null {
  const cleaned = value.trim().replace(/^₹/, "").trim();
  if (!/^\+?\d+(?:\.\d{0,2})?$/.test(cleaned)) return null;
  const [whole, frac = ""] = cleaned.replace(/^\+/, "").split(".");
  const paise = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  return Number.isSafeInteger(paise) && paise > 0 ? paise : null;
}

export function paymentAlias(value: string): string {
  const v = norm(value);
  if (["card", "credit", "creditcard", "credit card", "cc"].includes(v))
    return "credit card";
  if (["debit", "debitcard", "debit card"].includes(v)) return "debit card";
  if (["bank", "transfer", "bank transfer", "neft", "imps"].includes(v))
    return "bank transfer";
  return v;
}

export function looksLikeCardBillPayment(desc: string): boolean {
  const d = norm(desc);
  return [
    "credit card bill",
    "cc bill",
    "cc payment",
    "card bill",
    "card payment",
    "credit card payment",
  ].some((p) => d.includes(p));
}

export async function handleParse(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") return bad("Method not allowed", 405);
  const input = await readJSON<{ text: string; local_date: string }>(request);
  if (!input.text?.trim()) return bad("Input is empty");
  const localDate = validDate(input.local_date)
    ? input.local_date
    : new Date().toISOString().slice(0, 10);
  const [categories, payments, accounts, contacts, rules] = await Promise.all([
    lookupMap(env, "categories"),
    lookupMap(env, "payment_methods"),
    lookupMap(env, "accounts"),
    lookupMap(env, "contacts"),
    env.DB.prepare(
      `SELECT r.category_id,c.name category_name,r.keyword,r.merchant
       FROM categorization_rules r JOIN categories c ON c.id=r.category_id
       WHERE r.enabled=1 ORDER BY r.priority,r.id`,
    ).all<any>(),
  ]);

  const otherId = categories.ids.get("other") || 0;
  const otherName = categories.names.get(otherId) || "Other";
  const cashPayId = payments.ids.get("cash") || 0;
  const fallbackAccount = accounts.ids.get("cash") || null;

  const items: any[] = [];
  for (const [index, raw] of input.text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(",");
    if (parts.length < 3 || parts.length > 6)
      return bad(
        `Line ${index + 1} must be amount, description, payment[, date, category, account]`,
      );
    const amount = parsePaise(parts[0]);
    const description = parts[1].trim();
    if (!amount || !description) return bad(`Line ${index + 1} is invalid`);

    const token3 = norm(parts[2]);
    let kind = "expense";
    let needsReview = false;
    const warnings: string[] = [];
    let payment = cashPayId;

    if (["transfer", "bill", "cc bill", "cc payment"].includes(token3)) {
      kind = "transfer";
      payment = payments.ids.get("bank transfer") || cashPayId;
      needsReview = true;
      warnings.push("Verify source and destination accounts for transfer");
    } else if (["lend", "lent", "loan"].includes(token3)) {
      kind = "lend";
      payment = payments.ids.get("upi") || cashPayId;
      needsReview = true;
      warnings.push("Verify person and account for lending");
    } else if (["borrow", "borrowed"].includes(token3)) {
      kind = "borrow";
      payment = payments.ids.get("upi") || cashPayId;
      needsReview = true;
      warnings.push("Verify person and account for borrowing");
    } else if (["repay_in", "got back"].includes(token3)) {
      kind = "repay_in";
      needsReview = true;
    } else if (["repay_out", "pay back"].includes(token3)) {
      kind = "repay_out";
      needsReview = true;
    } else if (token3 === "refund") {
      kind = "refund";
    } else {
      const payKey = paymentAlias(token3);
      const found = payments.ids.get(payKey);
      if (found) payment = found;
      else {
        needsReview = true;
        warnings.push("Unknown payment method; defaulted to Cash");
      }
    }

    const date = parts[3]?.trim() || localDate;
    if (!validDate(date)) return bad(`Line ${index + 1} has invalid date`);

    const explicitCategory = parts[4]?.trim() || "";
    let category = otherId;
    let categoryName = otherName;
    if (explicitCategory) {
      const cid = categories.ids.get(norm(explicitCategory));
      if (cid) {
        category = cid;
        categoryName = categories.names.get(cid) || explicitCategory;
      } else {
        needsReview = true;
        warnings.push("Unknown category; defaulted to Other");
      }
    } else if (kind === "expense" || kind === "refund") {
      const normalizedDescription = norm(description);
      const rule = rules.results.find(
        (r: any) =>
          (r.keyword && normalizedDescription.includes(norm(r.keyword))) ||
          (r.merchant && normalizedDescription.includes(norm(r.merchant))),
      );
      if (rule) {
        category = Number(rule.category_id);
        categoryName = String(rule.category_name);
      }
    }

    let account =
      payments.defaultAccount.get(payment) ?? fallbackAccount;
    if (parts[5]?.trim()) {
      const aid = accounts.ids.get(norm(parts[5]));
      if (aid) account = aid;
      else {
        needsReview = true;
        warnings.push("Unknown account");
      }
    }

    let contactId: number | null = null;
    let contactName = "";
    if (["lend", "borrow", "repay_in", "repay_out"].includes(kind)) {
      const cid = contacts.ids.get(norm(description));
      if (cid) {
        contactId = cid;
        contactName = contacts.names.get(cid) || description;
      } else {
        contactName = description;
      }
    }

    if (kind === "expense" && looksLikeCardBillPayment(description)) {
      needsReview = true;
      warnings.push(
        "Looks like a credit card bill payment. Switch Type to Transfer to avoid double counting",
      );
    }

    items.push({
      amount_paise: amount,
      description,
      kind,
      category_id: category,
      category_name: categoryName,
      payment_method_id: payment,
      payment_method_name: payments.names.get(payment) || "Cash",
      account_id: account,
      contact_id: contactId,
      contact_name: contactName,
      transaction_date: date,
      notes: "",
      raw_input: line,
      source: "comma",
      needs_review: needsReview,
      warning: warnings.join("; "),
    });
  }
  if (!items.length) return bad("No transactions found");
  return json({ items });
}
