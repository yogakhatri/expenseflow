import type { Env } from "./db";
import { fingerprint, validDate } from "./db";
import { resolveOrCreateContact } from "./people";

export type TxKind =
  | "expense"
  | "refund"
  | "transfer"
  | "lend"
  | "repay_in"
  | "borrow"
  | "repay_out";

export interface KindRule {
  spendSign: number;
  fromAccountSign: number;
  toAccountSign: number;
  contactSign: number;
  requiresFrom: boolean;
  requiresTo: boolean;
  requiresContact: boolean;
}

export const KIND_RULES: Record<TxKind, KindRule> = {
  expense: {
    spendSign: 1,
    fromAccountSign: -1,
    toAccountSign: 0,
    contactSign: 0,
    requiresFrom: false,
    requiresTo: false,
    requiresContact: false,
  },
  refund: {
    spendSign: -1,
    fromAccountSign: 1,
    toAccountSign: 0,
    contactSign: 0,
    requiresFrom: false,
    requiresTo: false,
    requiresContact: false,
  },
  transfer: {
    spendSign: 0,
    fromAccountSign: -1,
    toAccountSign: 1,
    contactSign: 0,
    requiresFrom: true,
    requiresTo: true,
    requiresContact: false,
  },
  lend: {
    spendSign: 0,
    fromAccountSign: -1,
    toAccountSign: 0,
    contactSign: 1,
    requiresFrom: true,
    requiresTo: false,
    requiresContact: true,
  },
  repay_in: {
    spendSign: 0,
    fromAccountSign: 1,
    toAccountSign: 0,
    contactSign: -1,
    requiresFrom: true,
    requiresTo: false,
    requiresContact: true,
  },
  borrow: {
    spendSign: 0,
    fromAccountSign: 1,
    toAccountSign: 0,
    contactSign: -1,
    requiresFrom: false,
    requiresTo: false,
    requiresContact: true,
  },
  repay_out: {
    spendSign: 0,
    fromAccountSign: -1,
    toAccountSign: 0,
    contactSign: 1,
    requiresFrom: true,
    requiresTo: false,
    requiresContact: true,
  },
};

export function normalizeKind(value: unknown): string {
  if (typeof value !== "string") return "expense";
  const k = value.trim().toLowerCase();
  return k || "expense";
}

export function isValidKind(kind: string): kind is TxKind {
  return Object.prototype.hasOwnProperty.call(KIND_RULES, kind);
}

async function defaultLookupId(
  env: Env,
  table: "categories" | "payment_methods",
  preferredName: string,
): Promise<number> {
  const pref = await env.DB.prepare(
    `SELECT id FROM ${table} WHERE LOWER(name)=? LIMIT 1`,
  )
    .bind(preferredName)
    .first<any>();
  if (pref?.id) return Number(pref.id);
  const first = await env.DB.prepare(
    `SELECT id FROM ${table} WHERE enabled=1 ORDER BY id LIMIT 1`,
  ).first<any>();
  return Number(first?.id || 0);
}

export async function prepareTransaction(env: Env, input: any): Promise<string> {
  if (!input || typeof input !== "object") return "Invalid transaction";
  if (input.kind != null && typeof input.kind !== "string")
    return "Invalid kind";
  const kind = normalizeKind(input.kind);
  if (!isValidKind(kind)) return "Invalid transaction kind";
  input.kind = kind;
  const rule = KIND_RULES[kind];

  if (
    !Number.isSafeInteger(input.amount_paise) ||
    input.amount_paise <= 0 ||
    input.amount_paise > 10_000_000_000
  )
    return "Invalid amount";
  if (
    typeof input.description !== "string" ||
    !input.description.trim() ||
    input.description.length > 300
  )
    return "Invalid description";
  if (
    input.notes != null &&
    (typeof input.notes !== "string" || input.notes.length > 2000)
  )
    return "Invalid notes";
  if (
    input.raw_input != null &&
    (typeof input.raw_input !== "string" || input.raw_input.length > 20_000)
  )
    return "Invalid raw input";
  if (input.source != null && typeof input.source !== "string")
    return "Invalid source";
  if (input.ai_model != null && typeof input.ai_model !== "string")
    return "Invalid AI model";
  if (
    input.ai_confidence != null &&
    (typeof input.ai_confidence !== "number" || !Number.isFinite(input.ai_confidence))
  )
    return "Invalid AI confidence";
  if (!validDate(input.transaction_date)) return "Invalid date";
  if (input.due_date != null && input.due_date !== "" && !validDate(input.due_date))
    return "Invalid due date";

  if (kind !== "expense" && kind !== "refund") {
    if (!input.category_id)
      input.category_id = await defaultLookupId(env, "categories", "other");
    if (!input.payment_method_id)
      input.payment_method_id = await defaultLookupId(
        env,
        "payment_methods",
        "cash",
      );
  }
  if (!Number.isSafeInteger(input.category_id) || input.category_id <= 0)
    return "Invalid category";
  if (
    !Number.isSafeInteger(input.payment_method_id) ||
    input.payment_method_id <= 0
  )
    return "Invalid payment method";

  if (
    input.account_id != null &&
    (!Number.isSafeInteger(input.account_id) || input.account_id <= 0)
  )
    return "Invalid account";
  if (rule.requiresFrom && !input.account_id) return "Source account is required";

  if (
    input.to_account_id != null &&
    (!Number.isSafeInteger(input.to_account_id) || input.to_account_id <= 0)
  )
    return "Invalid destination account";
  if (rule.requiresTo) {
    if (!input.to_account_id)
      return "Destination account is required for transfers";
    if (input.account_id === input.to_account_id)
      return "Source and destination accounts must differ";
  } else {
    input.to_account_id = null;
  }

  if (
    input.contact_id != null &&
    (!Number.isSafeInteger(input.contact_id) || input.contact_id <= 0)
  )
    return "Invalid person";
  if (rule.requiresContact) {
    if (!input.contact_id && typeof input.contact_name === "string" && input.contact_name.trim()) {
      const resolved = await resolveOrCreateContact(env, input.contact_name);
      if (!resolved) return "Invalid person name";
      input.contact_id = resolved;
    }
    if (!input.contact_id) return "Person is required";
  } else {
    input.contact_id = null;
    input.due_date = "";
  }

  const [category, payment, account, toAccount, contact] = await Promise.all([
    env.DB.prepare("SELECT 1 FROM categories WHERE id=?")
      .bind(input.category_id)
      .first(),
    env.DB.prepare("SELECT 1 FROM payment_methods WHERE id=?")
      .bind(input.payment_method_id)
      .first(),
    input.account_id
      ? env.DB.prepare("SELECT 1 FROM accounts WHERE id=?")
          .bind(input.account_id)
          .first()
      : Promise.resolve({ ok: 1 }),
    input.to_account_id
      ? env.DB.prepare("SELECT 1 FROM accounts WHERE id=?")
          .bind(input.to_account_id)
          .first()
      : Promise.resolve({ ok: 1 }),
    input.contact_id
      ? env.DB.prepare("SELECT 1 FROM contacts WHERE id=?")
          .bind(input.contact_id)
          .first()
      : Promise.resolve({ ok: 1 }),
  ]);
  if (!category) return "Invalid category";
  if (!payment) return "Invalid payment method";
  if (!account) return "Invalid account";
  if (!toAccount) return "Invalid destination account";
  if (!contact) return "Invalid person";
  return "";
}

export async function createTransaction(
  env: Env,
  input: any,
  allowDuplicate = false,
): Promise<number> {
  const validation = await prepareTransaction(env, input);
  if (validation) throw Object.assign(new Error(validation), { status: 400 });
  const fp = await fingerprint(input);
  // The duplicate predicate and write execute atomically in one SQL statement.
  const result = await env.DB.prepare(
    `
    INSERT INTO transactions(amount_paise,description,kind,category_id,payment_method_id,account_id,to_account_id,contact_id,due_date,transaction_date,notes,raw_input,source,ai_confidence,ai_model,ai_processed,fingerprint)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
    WHERE ? OR NOT EXISTS (SELECT 1 FROM transactions WHERE fingerprint=?)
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
      input.ai_confidence ?? null,
      input.ai_model || null,
      input.ai_processed ? 1 : 0,
      fp,
      allowDuplicate ? 1 : 0,
      fp,
    )
    .run();
  if (!result.meta.changes)
    throw Object.assign(new Error("Possible duplicate transaction"), {
      status: 409,
      duplicate: true,
    });
  return Number(result.meta.last_row_id || 0);
}
