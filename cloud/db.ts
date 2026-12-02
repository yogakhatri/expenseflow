export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  AUTH_PASSWORD_VERIFIER?: string;
  AUTH_PASSWORD_PEPPER?: string;
  SESSION_SECRET?: string;
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export const bad = (message: string, status = 400) =>
  json({ error: message }, status);

export const norm = (value: string) =>
  value.trim().toLowerCase().replace(/\s+/g, " ");

export const nonNegative = (value: number) => Math.max(0, value || 0);

export function validMonthKey(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function monthDateRange(month: string): [string, string] {
  const start = `${month}-01`;
  const d = new Date(`${start}T00:00:00Z`);
  const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))
    .toISOString()
    .slice(0, 10);
  return [start, next];
}

export function clampedDate(year: number, monthZeroBased: number, day: number): Date {
  const last = new Date(Date.UTC(year, monthZeroBased + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(year, monthZeroBased, Math.min(Math.max(day, 1), last)),
  );
}

export function nextRecurringDate(
  current: string,
  frequency: string,
  anchor: number,
): string {
  const d = new Date(`${current}T00:00:00Z`);
  if (frequency === "weekly") {
    d.setUTCDate(d.getUTCDate() + 7);
    return d.toISOString().slice(0, 10);
  }
  if (frequency === "yearly") {
    return clampedDate(
      d.getUTCFullYear() + 1,
      d.getUTCMonth(),
      anchor || d.getUTCDate(),
    )
      .toISOString()
      .slice(0, 10);
  }
  return clampedDate(
    d.getUTCFullYear(),
    d.getUTCMonth() + 1,
    anchor || d.getUTCDate(),
  )
    .toISOString()
    .slice(0, 10);
}

async function sha256(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(bytes)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function fingerprint(input: {
  transaction_date: string;
  amount_paise: number;
  description?: string;
  kind?: string;
  payment_method_id: number;
  account_id?: number | null;
  to_account_id?: number | null;
  contact_id?: number | null;
}): Promise<string> {
  const kind = (input.kind || "expense").trim().toLowerCase() || "expense";
  let raw = `${input.transaction_date}|${input.amount_paise}|${norm(input.description || "")}|${input.payment_method_id}|${input.account_id || 0}`;
  if (kind !== "expense" || input.to_account_id || input.contact_id) {
    raw = `${raw}|${kind}|${input.to_account_id || 0}|${input.contact_id || 0}`;
  }
  return sha256(raw);
}

export function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}
