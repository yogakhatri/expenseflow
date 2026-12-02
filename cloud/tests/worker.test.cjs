const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  fixture,
  expense,
  root,
  readJSON,
  validDate,
} = require("./helpers.cjs");

const contract = JSON.parse(
  fs.readFileSync(path.join(root, "testdata/input-contract.json"), "utf8"),
);

test("authentication, cross-site rejection, and login lockout", async (t) => {
  const f = fixture(t);
  assert.equal(
    (await f.request("/api/transactions", "GET", undefined, { cookie: "" }))
      .status,
    401,
  );
  assert.equal(
    (
      await f.request("/api/transactions", "GET", undefined, {
        cookie: "__Host-expenseflow_session=tampered",
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await f.request("/api/transactions", "POST", expense(), {
        "sec-fetch-site": "cross-site",
      })
    ).status,
    403,
  );
  const login = await f.request(
    "/api/auth/login",
    "POST",
    { password: f.password },
    { cookie: "" },
  );
  assert.equal(login.status, 200);
  assert.match(
    login.headers.get("set-cookie"),
    /HttpOnly; Secure; SameSite=Strict/,
  );
  for (let i = 1; i <= 5; i++) {
    assert.equal(
      (await f.request("/api/auth/login", "POST", { password: "incorrect" }))
        .status,
      i < 5 ? 401 : 429,
    );
  }
  assert.equal(
    (await f.request("/api/auth/login", "POST", { password: f.password }))
      .status,
    429,
  );
});

test("both backends use the same calendar date and categorization contract", async (t) => {
  const f = fixture(t);
  for (const item of contract.dates) {
    assert.equal(validDate(item.value), item.valid, item.value);
    const result = await f.request("/api/transactions", "POST", {
      ...expense(item.value),
      transaction_date: item.value,
    });
    assert.equal(result.status, item.valid ? 201 : 400, item.value);
  }
  for (const rule of contract.rules)
    assert.equal((await f.request("/api/rules", "POST", rule)).status, 201);
  for (const item of contract.quick_inputs) {
    const result = await f.request("/api/parse", "POST", {
      text: item.text,
      local_date: "2026-10-15",
    });
    assert.equal(result.status, 200);
    assert.equal(result.data.items[0].category_id, item.category_id, item.text);
  }
});

test("transaction validation rejects unsafe amounts, oversized fields, and invalid lookup types", async (t) => {
  const f = fixture(t);
  for (const patch of [
    { amount_paise: 10_000_000_001 },
    { amount_paise: Number.MAX_SAFE_INTEGER + 1 },
    { notes: "x".repeat(2001) },
    { notes: {} },
    { raw_input: "x".repeat(20001) },
    { category_id: "3" },
    { account_id: 0 },
    { source: {} },
  ])
    assert.equal(
      (await f.request("/api/transactions", "POST", { ...expense(), ...patch }))
        .status,
      400,
    );
  assert.equal(
    (await f.request("/api/transactions/bulk", "POST", { items: [null] }))
      .status,
    400,
  );
});

test("actual request bytes are limited with absent or incorrect Content-Length", async (t) => {
  const f = fixture(t);
  const json = JSON.stringify(expense());
  const atLimit = json + " ".repeat(1_048_576 - Buffer.byteLength(json));
  assert.equal(
    (await f.request("/api/transactions", "POST", atLimit)).status,
    201,
  );
  for (const headers of [{}, { "content-length": "1" }]) {
    assert.equal(
      (await f.request("/api/transactions", "POST", atLimit + " ", headers))
        .status,
      413,
    );
  }
  assert.equal(
    (
      await f.request("/api/transactions", "POST", {
        ...expense(),
        raw_input: "😀".repeat(300000),
      })
    ).status,
    413,
  );
  for (const body of ["null", "[]", "1", "{invalid"])
    assert.equal(
      (await f.request("/api/transactions", "POST", body)).status,
      400,
    );
});

test("oversized streaming JSON is cancelled before consuming the rest", async () => {
  let reads = 0,
    cancelled = false;
  const stream = new ReadableStream({
    pull(controller) {
      reads++;
      controller.enqueue(new Uint8Array(600000));
    },
    cancel() {
      cancelled = true;
    },
  });
  const request = new Request("https://expenseflow.test/api/parse", {
    method: "POST",
    body: stream,
    duplex: "half",
  });
  await assert.rejects(readJSON(request), (error) => error.status === 413);
  assert.equal(cancelled, true);
  assert.ok(reads <= 3, `read ${reads} chunks`);
});

test("concurrent single and bulk saves create one copy", async (t) => {
  const f = fixture(t);
  f.synchronizeWrites(2);
  const results = await Promise.all([
    f.request("/api/transactions", "POST", expense()),
    f.request("/api/transactions/bulk", "POST", { items: [expense()] }),
  ]);
  assert.deepEqual(results.map((x) => x.status).sort(), [201, 409]);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM transactions").get().n, 1);
});

test("concurrent bulk saves reject the entire conflicting batch", async (t) => {
  const f = fixture(t);
  f.synchronizeWrites(2);
  const results = await Promise.all(
    ["A", "B"].map((label) =>
      f.request("/api/transactions/bulk", "POST", {
        items: [expense("Shared"), expense(label)],
      }),
    ),
  );
  assert.deepEqual(results.map((x) => x.status).sort(), [201, 409]);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM transactions").get().n, 2);
});

test("bulk saves preserve explicit duplicate overrides and reject duplicates within a batch", async (t) => {
  const f = fixture(t);
  const items = [expense(), expense()];
  assert.equal(
    (await f.request("/api/transactions/bulk", "POST", { items })).status,
    409,
  );
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM transactions").get().n, 0);
  assert.equal(
    (
      await f.request("/api/transactions/bulk", "POST", {
        items,
        allow_duplicates: true,
      })
    ).data.created,
    2,
  );
  assert.equal(
    (await f.request("/api/transactions", "POST", expense())).status,
    409,
  );
  assert.equal(
    (
      await f.request("/api/transactions/bulk", "POST", {
        items: [expense("Unique"), expense()],
      })
    ).status,
    409,
  );
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM transactions").get().n, 2);
});

test("concurrent edits cannot introduce duplicates and stale edits conflict", async (t) => {
  const f = fixture(t);
  const ids = [];
  for (const label of ["A", "B"])
    ids.push(
      (await f.request("/api/transactions", "POST", expense(label))).data.id,
    );
  f.synchronizeWrites(2);
  const results = await Promise.all(
    ids.map((id) =>
      f.request(`/api/transactions/${id}`, "PUT", {
        ...expense("Same"),
        version: 1,
      }),
    ),
  );
  assert.deepEqual(results.map((x) => x.status).sort(), [200, 409]);
  const saved = f.db
    .prepare("SELECT id FROM transactions WHERE description='Same'")
    .get();
  const stale = await f.request(`/api/transactions/${saved.id}`, "PUT", {
    ...expense("Changed"),
    version: 1,
  });
  assert.equal(stale.status, 409);
  assert.equal(
    f.db
      .prepare("SELECT COUNT(*) n FROM transactions WHERE description='Same'")
      .get().n,
    1,
  );
});

test("recurring processing preserves month-end anchors and is idempotent", async (t) => {
  const f = fixture(t);
  assert.equal(
    (
      await f.request("/api/recurring", "POST", {
        ...expense("Monthly fixture"),
        frequency: "monthly",
        next_date: "2026-01-31",
        anchor_day: 31,
        enabled: true,
      })
    ).status,
    201,
  );
  assert.equal(
    (await f.request("/api/recurring/process", "POST", { until: "2026-03-31" }))
      .data.created,
    3,
  );
  assert.deepEqual(
    f.db
      .prepare(
        "SELECT transaction_date FROM transactions ORDER BY transaction_date",
      )
      .all()
      .map((x) => x.transaction_date),
    ["2026-01-31", "2026-02-28", "2026-03-31"],
  );
  assert.equal(
    (await f.request("/api/recurring/process", "POST", { until: "2026-03-31" }))
      .data.created,
    0,
  );
});

test("financial CSV exports are no-store and spreadsheet formulas are escaped", async (t) => {
  const f = fixture(t);
  await f.request("/api/transactions", "POST", expense("=SUM(A1:A2)"));
  const result = await f.request("/api/export");
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.ok(result.data.includes("'=SUM(A1:A2)"));
});

test("credit card transfers do not double count, debt carries over, and people loans balance", async (t) => {
  const f = fixture(t);
  const bank = await f.request("/api/accounts", "POST", {
    name: "HDFC Bank",
    account_type: "bank",
  });
  assert.equal(bank.status, 201);
  const cc = await f.request("/api/accounts", "POST", {
    name: "HDFC CC",
    account_type: "credit_card",
    credit_limit_paise: 100000_00,
    statement_day: 15,
    due_day: 5,
  });
  assert.equal(cc.status, 201);

  // Month 1 (Oct 2026): 40k income, 30k UPI + 20k CC = 50k spend (-10k deficit)
  assert.equal(
    (
      await f.request("/api/income", "POST", {
        amount_paise: 40000_00,
        source: "Salary",
        category: "Salary",
        account_id: bank.data.id,
        income_date: "2026-10-01",
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await f.request("/api/transactions", "POST", {
        ...expense("UPI bills"),
        kind: "expense",
        amount_paise: 30000_00,
        payment_method_id: 2,
        account_id: bank.data.id,
        transaction_date: "2026-10-10",
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await f.request("/api/transactions", "POST", {
        ...expense("CC shopping"),
        kind: "expense",
        amount_paise: 20000_00,
        payment_method_id: 4,
        account_id: cc.data.id,
        transaction_date: "2026-10-12",
      })
    ).status,
    201,
  );

  // Month 2 (Nov 2026): 40k income, pay 20k CC bill as transfer
  assert.equal(
    (
      await f.request("/api/income", "POST", {
        amount_paise: 40000_00,
        source: "Salary",
        category: "Salary",
        account_id: bank.data.id,
        income_date: "2026-11-01",
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await f.request("/api/transactions", "POST", {
        amount_paise: 20000_00,
        description: "Pay HDFC CC bill",
        kind: "transfer",
        account_id: bank.data.id,
        to_account_id: cc.data.id,
        payment_method_id: 5,
        transaction_date: "2026-11-20",
      })
    ).status,
    201,
  );

  // Lend 5,000 to Rahul, partial repay 2,000, borrow 3,000 from Amit
  assert.equal(
    (
      await f.request("/api/transactions", "POST", {
        amount_paise: 5000_00,
        description: "Lent to Rahul",
        kind: "lend",
        account_id: bank.data.id,
        contact_name: "Rahul",
        transaction_date: "2026-11-21",
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await f.request("/api/transactions", "POST", {
        amount_paise: 2000_00,
        description: "Rahul returned",
        kind: "repay_in",
        account_id: bank.data.id,
        contact_name: "Rahul",
        transaction_date: "2026-11-25",
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await f.request("/api/transactions", "POST", {
        amount_paise: 3000_00,
        description: "Borrowed from Amit",
        kind: "borrow",
        account_id: bank.data.id,
        contact_name: "Amit",
        transaction_date: "2026-11-26",
      })
    ).status,
    201,
  );

  const stats = await f.request("/api/stats?date=2026-11-28");
  assert.equal(stats.status, 200);
  assert.equal(stats.data.this_month_paise, 0);
  assert.equal(stats.data.transfer_paise, 20000_00);
  assert.equal(stats.data.opening_carryover_paise, -10000_00);
  assert.equal(stats.data.free_to_spend_paise, 30000_00);
  assert.equal(stats.data.credit_card_debt_paise, 0);
  assert.equal(stats.data.liquid_cash_paise, 30000_00);
  assert.equal(stats.data.receivable_paise, 3000_00);
  assert.equal(stats.data.payable_paise, 3000_00);

  // Verify transaction summary filter and bulk-update
  const txList = await f.request("/api/transactions?month=2026-10");
  assert.equal(txList.status, 200);
  assert.equal(txList.data.summary.total_count, 2);
  assert.equal(txList.data.summary.net_expense_paise, 50000_00);
  assert.equal(txList.data.summary.direct_expense_paise, 30000_00);
  assert.equal(txList.data.summary.credit_card_expense_paise, 20000_00);
});

test("CC billing cycle, bulk convert to transfer, budget copy, recurring income & filtered export", async (t) => {
  const f = fixture(t);
  const bank = (await f.request("/api/accounts", "POST", { name: "Bank", account_type: "bank" })).data.id;
  const cc = (await f.request("/api/accounts", "POST", {
    name: "Card",
    account_type: "credit_card",
    credit_limit_paise: 100000_00,
    statement_day: 15,
    due_day: 5,
  })).data.id;

  // Billed expense (Nov 10) + unbilled expense (Nov 20), check as of Nov 25
  await f.request("/api/transactions", "POST", {
    ...expense("Nov billed"),
    amount_paise: 4000_00,
    account_id: cc,
    payment_method_id: 4,
    transaction_date: "2026-11-10",
  });
  await f.request("/api/transactions", "POST", {
    ...expense("Nov unbilled"),
    amount_paise: 1500_00,
    account_id: cc,
    payment_method_id: 4,
    transaction_date: "2026-11-20",
  });
  const accBal = await f.request("/api/accounts?with_balances=1&date=2026-11-25");
  const card = accBal.data.items.find((x) => x.id === cc);
  assert.equal(card.outstanding_paise, 5500_00);
  assert.equal(card.billed_due_paise, 4000_00);
  assert.equal(card.unbilled_paise, 1500_00);
  assert.equal(card.utilization_pct, 5);
  assert.equal(card.next_due_date, "2026-12-05");

  // Legacy duplicated bill entry converted via bulk-update -> excluded from expenses
  const dupBill = await f.request("/api/transactions", "POST", {
    ...expense("CC Bill old style"),
    amount_paise: 4000_00,
    account_id: bank,
    payment_method_id: 5,
    transaction_date: "2026-11-24",
  });
  assert.equal(
    (await f.request("/api/transactions/bulk-update", "POST", {
      ids: [dupBill.data.id],
      kind: "transfer",
      account_id: bank,
      to_account_id: cc,
    })).status,
    200,
  );
  const accBalAfter = await f.request("/api/accounts?with_balances=1&date=2026-11-25");
  const cardAfter = accBalAfter.data.items.find((x) => x.id === cc);
  assert.equal(cardAfter.billed_due_paise, 0);
  assert.equal(cardAfter.unbilled_paise, 1500_00);

  // Budget copy + recurring income + income edit
  await f.request("/api/budget", "PUT", {
    month: "2026-10",
    expected_income_paise: 40000_00,
    spending_limit_paise: 30000_00,
    savings_target_paise: 10000_00,
    categories: [{ category_id: 1, limit_paise: 5000_00 }],
  });
  assert.equal(
    (await f.request("/api/budget/copy", "POST", { from_month: "2026-10", to_month: "2026-11" })).status,
    200,
  );
  const novBudget = await f.request("/api/budget?month=2026-11");
  assert.equal(novBudget.data.expected_income_paise, 40000_00);
  assert.equal(novBudget.data.categories.find((c) => c.category_id === 1).limit_paise, 5000_00);

  const recInc = await f.request("/api/recurring-income", "POST", {
    source: "Salary",
    category: "Salary",
    amount_paise: 40000_00,
    account_id: bank,
    frequency: "monthly",
    anchor_day: 1,
    next_date: "2026-11-01",
    enabled: true,
  });
  assert.equal(recInc.status, 201);
  assert.equal((await f.request("/api/recurring/process", "POST", { until: "2026-11-05" })).data.created, 1);
  assert.equal((await f.request("/api/recurring/process", "POST", { until: "2026-11-05" })).data.created, 0);

  // Filtered CSV export only includes matching kind
  const expCsv = await f.request("/api/export?kind=transfer");
  assert.equal(expCsv.status, 200);
  assert.ok(expCsv.data.includes("CC Bill old style"));
  assert.ok(!expCsv.data.includes("Nov billed"));
});
