import { accountItems, handleAccounts } from "./accounts";
import {
  authConfigured,
  authRequired,
  authStatus,
  isAuthenticated,
  login,
  logout,
} from "./auth";
import type { Env } from "./db";
import { bad, json } from "./db";
import { handleBudget, handleBudgetCopy, handleIncome } from "./finance";
import { handleExport, handleImport } from "./import_export";
import { handleLookups } from "./lookups";
import { handleParse } from "./parse";
import { contactItems, handleContacts, handlePeople } from "./people";
import {
  handleRecurring,
  handleRecurringIncome,
  processRecurring,
} from "./recurring";
import { readJSON } from "./request";
import { handleStats } from "./stats";
import {
  handleBulk,
  handleBulkDelete,
  handleBulkUpdate,
  handleTransactionByID,
  handleTransactions,
} from "./transactions";

const APP_VERSION = "0.7.0";

const securityHeaders: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(self), geolocation=()",
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Robots-Tag": "noindex",
};

function secure(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(securityHeaders))
    headers.set(key, value);
  if (headers.get("content-type")?.includes("application/json"))
    headers.set("Cache-Control", "no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function isMutation(request: Request): boolean {
  return !["GET", "HEAD", "OPTIONS"].includes(request.method);
}

function sameOrigin(request: Request): boolean {
  const site = request.headers.get("Sec-Fetch-Site");
  if (site) return site === "same-origin" || site === "none";
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

async function handleBootstrap(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") return bad("Method not allowed", 405);
  const results = await env.DB.batch([
    env.DB.prepare("SELECT key,value FROM settings ORDER BY key"),
    env.DB.prepare(
      "SELECT id,name,icon,color,enabled FROM categories ORDER BY enabled DESC,name",
    ),
    env.DB.prepare(
      "SELECT id,name,default_account_id,enabled FROM payment_methods ORDER BY enabled DESC,name",
    ),
    env.DB.prepare(
      "SELECT COALESCE(MAX(version),0) version FROM schema_version",
    ),
  ]);
  const [accounts, contacts] = await Promise.all([
    accountItems(env),
    contactItems(env),
  ]);
  const settings = Object.fromEntries(
    (results[0]?.results || []).map((x: any) => [x.key, x.value]),
  );
  const normalize = (items: any[]) =>
    items.map((x) => ({ ...x, enabled: !!x.enabled }));
  return json({
    version: APP_VERSION,
    schema_version: Number((results[3]?.results?.[0] as any)?.version || 0),
    mode: "cloud",
    settings,
    categories: normalize(results[1]?.results || []),
    payments: normalize(results[2]?.results || []),
    accounts,
    contacts,
  });
}

async function handleSettings(request: Request, env: Env): Promise<Response> {
  if (request.method === "GET") {
    const result = await env.DB.prepare(
      "SELECT key,value FROM settings",
    ).all<any>();
    return json(
      Object.fromEntries(result.results.map((x: any) => [x.key, x.value])),
    );
  }
  if (request.method !== "PUT") return bad("Method not allowed", 405);
  const payload: any = await readJSON(request);
  const allowed = new Set([
    "start_page",
    "theme",
    "compact_rows",
    "carryover_enabled",
  ]);
  const statements = [];
  for (const [key, value] of Object.entries(payload)) {
    if (!allowed.has(key)) return bad(`Unknown setting: ${key}`);
    statements.push(
      env.DB.prepare(
        "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP",
      ).bind(key, String(value)),
    );
  }
  if (statements.length) await env.DB.batch(statements);
  return json({ ok: true });
}

async function handleFavorites(
  request: Request,
  env: Env,
  id?: number,
): Promise<Response> {
  if (id && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM favorites WHERE id=?").bind(id).run();
    return json({ ok: true });
  }
  if (!id && request.method === "GET") {
    const r = await env.DB.prepare(
      `SELECT f.id,f.description,f.amount_paise,f.category_id,COALESCE(c.name,'') category_name,f.payment_method_id,COALESCE(p.name,'') payment_name,f.account_id,COALESCE(a.name,'') account_name FROM favorites f LEFT JOIN categories c ON c.id=f.category_id LEFT JOIN payment_methods p ON p.id=f.payment_method_id LEFT JOIN accounts a ON a.id=f.account_id ORDER BY f.id DESC`,
    ).all();
    return json({ items: r.results });
  }
  if (!id && request.method === "POST") {
    const x: any = await readJSON(request);
    if (typeof x.description !== "string" || !x.description.trim())
      return bad("Invalid description");
    const r = await env.DB.prepare(
      "INSERT INTO favorites(description,amount_paise,category_id,payment_method_id,account_id) VALUES(?,?,?,?,?)",
    )
      .bind(
        x.description.trim(),
        x.amount_paise || null,
        x.category_id || null,
        x.payment_method_id || null,
        x.account_id || null,
      )
      .run();
    return json({ id: r.meta.last_row_id }, 201);
  }
  return bad("Method not allowed", 405);
}

async function handleRules(
  request: Request,
  env: Env,
  id?: number,
): Promise<Response> {
  if (!id && request.method === "GET") {
    const r = await env.DB.prepare(
      "SELECT r.*,c.name category_name FROM categorization_rules r JOIN categories c ON c.id=r.category_id ORDER BY priority,id",
    ).all();
    return json({
      items: r.results.map((x: any) => ({ ...x, enabled: !!x.enabled })),
    });
  }
  const x: any =
    request.method === "POST" || request.method === "PUT"
      ? await readJSON(request)
      : null;
  if (!id && request.method === "POST") {
    if (!x.keyword?.trim() && !x.merchant?.trim())
      return bad("Keyword or merchant is required");
    const r = await env.DB.prepare(
      "INSERT INTO categorization_rules(keyword,merchant,category_id,priority,enabled) VALUES(?,?,?,?,?)",
    )
      .bind(
        (x.keyword || "").trim(),
        (x.merchant || "").trim(),
        x.category_id,
        x.priority || 100,
        x.enabled === false ? 0 : 1,
      )
      .run();
    return json({ id: r.meta.last_row_id }, 201);
  }
  if (id && request.method === "PUT") {
    await env.DB.prepare(
      "UPDATE categorization_rules SET keyword=?,merchant=?,category_id=?,priority=?,enabled=? WHERE id=?",
    )
      .bind(
        (x.keyword || "").trim(),
        (x.merchant || "").trim(),
        x.category_id,
        x.priority || 100,
        x.enabled === false ? 0 : 1,
        id,
      )
      .run();
    return json({ ok: true });
  }
  if (id && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM categorization_rules WHERE id=?")
      .bind(id)
      .run();
    return json({ ok: true });
  }
  return bad("Method not allowed", 405);
}

async function handlePending(
  request: Request,
  env: Env,
  id?: number,
): Promise<Response> {
  if (id && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM pending_entries WHERE id=?")
      .bind(id)
      .run();
    return json({ ok: true });
  }
  if (!id && request.method === "GET") {
    const r = await env.DB.prepare(
      "SELECT * FROM pending_entries WHERE status<>'SAVED' ORDER BY id DESC LIMIT 200",
    ).all<any>();
    return json({
      items: r.results.map((x: any) => ({
        ...x,
        payload: JSON.parse(x.payload_json || "{}"),
      })),
    });
  }
  if (!id && request.method === "PUT") {
    const x: any = await readJSON(request);
    if (!["RAW", "PARSED", "REVIEW_NEEDED", "SAVED"].includes(x.status))
      return bad("Invalid pending entry");
    const payload = JSON.stringify(x.payload ?? {});
    if (x.id) {
      await env.DB.prepare(
        "UPDATE pending_entries SET status=?,raw_input=?,payload_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
      )
        .bind(x.status, x.raw_input || "", payload, x.id)
        .run();
      return json({ id: x.id });
    }
    const r = await env.DB.prepare(
      "INSERT INTO pending_entries(status,raw_input,payload_json) VALUES(?,?,?)",
    )
      .bind(x.status, x.raw_input || "", payload)
      .run();
    return json({ id: r.meta.last_row_id }, 201);
  }
  return bad("Method not allowed", 405);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const url = new URL(request.url);
      const loginPage =
        url.pathname === "/login" || url.pathname === "/login.html";
      if (
        (url.pathname.startsWith("/api/") || loginPage) &&
        isMutation(request) &&
        !sameOrigin(request)
      ) {
        return secure(bad("Cross-site request rejected", 403));
      }

      if (url.pathname === "/api/health") {
        return secure(
          json({
            ok: true,
            database: true,
            version: APP_VERSION,
            mode: "cloud",
            auth_configured: authConfigured(env),
          }),
        );
      }
      if (url.pathname === "/api/auth/status")
        return secure(await authStatus(request, env));
      if (url.pathname === "/api/auth/login")
        return secure(await login(request, env));
      if (url.pathname === "/api/auth/logout") return secure(logout(request));

      const ready = authConfigured(env);
      const authenticated = ready && (await isAuthenticated(request, env));

      if (loginPage) {
        if (authenticated)
          return secure(
            Response.redirect(new URL("/", request.url).toString(), 302),
          );
        const loginURL = new URL("/login.html", request.url);
        const response = await env.ASSETS.fetch(new Request(loginURL, request));
        const headers = new Headers(response.headers);
        headers.set("Cache-Control", "no-store");
        return secure(
          new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          }),
        );
      }

      if (!ready) {
        if (url.pathname.startsWith("/api/"))
          return secure(
            json(
              {
                error: "Authentication is not configured",
                code: "AUTH_NOT_CONFIGURED",
              },
              503,
            ),
          );
        return secure(
          Response.redirect(new URL("/login", request.url).toString(), 302),
        );
      }
      if (!authenticated) {
        if (url.pathname.startsWith("/api/")) return secure(authRequired());
        return secure(
          Response.redirect(new URL("/login", request.url).toString(), 302),
        );
      }

      let response: Response;
      if (url.pathname === "/api/bootstrap")
        response = await handleBootstrap(request, env);
      else if (url.pathname === "/api/parse")
        response = await handleParse(request, env);
      else if (url.pathname === "/api/transactions/bulk")
        response = await handleBulk(request, env);
      else if (url.pathname === "/api/transactions/bulk-update")
        response = await handleBulkUpdate(request, env);
      else if (url.pathname === "/api/transactions/bulk-delete")
        response = await handleBulkDelete(request, env);
      else if (url.pathname === "/api/transactions")
        response = await handleTransactions(request, env, url);
      else if (/^\/api\/transactions\/\d+$/.test(url.pathname))
        response = await handleTransactionByID(
          request,
          env,
          Number(url.pathname.split("/").pop()),
        );
      else if (url.pathname === "/api/stats")
        response = await handleStats(env, url);
      else if (url.pathname === "/api/income")
        response = await handleIncome(request, env, url);
      else if (/^\/api\/income\/\d+$/.test(url.pathname))
        response = await handleIncome(
          request,
          env,
          url,
          Number(url.pathname.split("/").pop()),
        );
      else if (url.pathname === "/api/budget")
        response = await handleBudget(request, env, url);
      else if (url.pathname === "/api/budget/copy")
        response = await handleBudgetCopy(request, env);
      else if (url.pathname === "/api/settings")
        response = await handleSettings(request, env);
      else if (url.pathname === "/api/accounts")
        response = await handleAccounts(request, env, url);
      else if (/^\/api\/accounts\/\d+$/.test(url.pathname))
        response = await handleAccounts(
          request,
          env,
          url,
          Number(url.pathname.split("/").pop()),
        );
      else if (url.pathname === "/api/contacts")
        response = await handleContacts(request, env);
      else if (/^\/api\/contacts\/\d+$/.test(url.pathname))
        response = await handleContacts(
          request,
          env,
          Number(url.pathname.split("/").pop()),
        );
      else if (url.pathname === "/api/people")
        response = await handlePeople(env, url);
      else if (url.pathname === "/api/favorites")
        response = await handleFavorites(request, env);
      else if (/^\/api\/favorites\/\d+$/.test(url.pathname))
        response = await handleFavorites(
          request,
          env,
          Number(url.pathname.split("/").pop()),
        );
      else if (url.pathname === "/api/rules")
        response = await handleRules(request, env);
      else if (/^\/api\/rules\/\d+$/.test(url.pathname))
        response = await handleRules(
          request,
          env,
          Number(url.pathname.split("/").pop()),
        );
      else if (url.pathname === "/api/recurring/process")
        response = await processRecurring(request, env);
      else if (url.pathname === "/api/recurring")
        response = await handleRecurring(request, env);
      else if (/^\/api\/recurring\/\d+$/.test(url.pathname))
        response = await handleRecurring(
          request,
          env,
          Number(url.pathname.split("/").pop()),
        );
      else if (url.pathname === "/api/recurring-income")
        response = await handleRecurringIncome(request, env);
      else if (/^\/api\/recurring-income\/\d+$/.test(url.pathname))
        response = await handleRecurringIncome(
          request,
          env,
          Number(url.pathname.split("/").pop()),
        );
      else if (url.pathname === "/api/pending")
        response = await handlePending(request, env);
      else if (/^\/api\/pending\/\d+$/.test(url.pathname))
        response = await handlePending(
          request,
          env,
          Number(url.pathname.split("/").pop()),
        );
      else if (url.pathname === "/api/export" && request.method === "GET")
        response = await handleExport(env, url);
      else if (url.pathname === "/api/import")
        response = await handleImport(request, env);
      else if (url.pathname.startsWith("/api/ai/"))
        response = bad("AI is local-only in this release", 404);
      else {
        const match = url.pathname.match(
          /^\/api\/(categories|payment-methods)(?:\/(\d+))?$/,
        );
        if (match) {
          const table =
            match[1] === "payment-methods" ? "payment_methods" : "categories";
          response = await handleLookups(
            request,
            env,
            table,
            match[2] ? Number(match[2]) : undefined,
          );
        } else if (url.pathname.startsWith("/api/"))
          response = bad("Not found", 404);
        else response = await env.ASSETS.fetch(request);
      }
      return secure(response);
    } catch (error: any) {
      return secure(
        bad(error?.message || "Unexpected server error", error?.status || 500),
      );
    }
  },
};
