import type { Env } from "./db";
import { bad, json } from "./db";
import { readJSON } from "./request";

export async function handleLookups(
  request: Request,
  env: Env,
  table: "categories" | "payment_methods",
  id?: number,
): Promise<Response> {
  if (!id && request.method === "GET") {
    const result = await env.DB.prepare(
      `SELECT * FROM ${table} ORDER BY enabled DESC,name`,
    ).all();
    return json({
      items: result.results.map((x: any) => ({ ...x, enabled: !!x.enabled })),
    });
  }
  const payload: any =
    request.method === "POST" || request.method === "PUT"
      ? await readJSON(request)
      : null;
  if (!id && request.method === "POST") {
    if (typeof payload.name !== "string" || !payload.name.trim())
      return bad("Name required");
    if (
      table === "payment_methods" &&
      payload.default_account_id != null &&
      !(await env.DB.prepare("SELECT 1 FROM accounts WHERE id=?")
        .bind(payload.default_account_id)
        .first())
    )
      return bad("Invalid default account");
    try {
      const result =
        table === "categories"
          ? await env.DB.prepare(
              "INSERT INTO categories(name,icon,color) VALUES(?,?,?)",
            )
              .bind(
                payload.name.trim(),
                payload.icon || "tag",
                payload.color || "#64748b",
              )
              .run()
          : await env.DB.prepare(
              "INSERT INTO payment_methods(name,default_account_id) VALUES(?,?)",
            )
              .bind(payload.name.trim(), payload.default_account_id ?? null)
              .run();
      return json({ id: result.meta.last_row_id }, 201);
    } catch {
      return bad("Name already exists or is invalid", 409);
    }
  }
  if (id && request.method === "PUT") {
    if (typeof payload.name !== "string" || !payload.name.trim())
      return bad("Name required");
    if (
      table === "payment_methods" &&
      payload.default_account_id != null &&
      !(await env.DB.prepare("SELECT 1 FROM accounts WHERE id=?")
        .bind(payload.default_account_id)
        .first())
    )
      return bad("Invalid default account");
    try {
      if (table === "categories") {
        await env.DB.prepare(
          "UPDATE categories SET name=?,icon=?,color=?,enabled=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        )
          .bind(
            payload.name.trim(),
            payload.icon || "tag",
            payload.color || "#64748b",
            payload.enabled === false ? 0 : 1,
            id,
          )
          .run();
      } else {
        await env.DB.prepare(
          "UPDATE payment_methods SET name=?,default_account_id=?,enabled=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        )
          .bind(
            payload.name.trim(),
            payload.default_account_id ?? null,
            payload.enabled === false ? 0 : 1,
            id,
          )
          .run();
      }
      return json({ ok: true });
    } catch {
      return bad("Could not update item", 409);
    }
  }
  if (id && request.method === "DELETE") {
    const column =
      table === "categories" ? "category_id" : "payment_method_id";
    const checks = [
      env.DB.prepare(
        `SELECT id FROM transactions WHERE ${column}=? LIMIT 1`,
      ).bind(id),
      env.DB.prepare(
        `SELECT id FROM recurring_expenses WHERE ${column}=? LIMIT 1`,
      ).bind(id),
    ];
    if (table === "categories") {
      checks.push(
        env.DB.prepare(
          "SELECT id FROM categorization_rules WHERE category_id=? LIMIT 1",
        ).bind(id),
      );
    }
    const refs = await env.DB.batch(checks);
    if (refs.some((r) => (r.results || []).length > 0))
      return bad("Item is referenced; disable it instead", 409);
    await env.DB.prepare(`DELETE FROM ${table} WHERE id=?`).bind(id).run();
    return json({ ok: true });
  }
  return bad("Method not allowed", 405);
}
