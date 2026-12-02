package main

import (
	"encoding/json"
	"testing"
)

func TestValidMonthKey(t *testing.T) {
	cases := map[string]bool{"2026-10": true, "2026-01": true, "2026-13": false, "26-10": false, "2026-1": false}
	for input, want := range cases {
		if got := validMonthKey(input); got != want {
			t.Fatalf("validMonthKey(%q)=%v want %v", input, got, want)
		}
	}
}

func TestNonNegative(t *testing.T) {
	if nonNegative(-10) != 0 || nonNegative(25) != 25 {
		t.Fatal("nonNegative failed")
	}
}

func TestCreditCardCarryoverAndPeopleAccounting(t *testing.T) {
	app := testApp(t)

	// Create Bank account and Credit Card account
	bankRes := testAPI(app, "POST", "/api/accounts", map[string]any{"name": "HDFC Bank", "account_type": "bank"})
	if bankRes.Code != 201 {
		t.Fatalf("bank account: %s", bankRes.Body)
	}
	var bankOut struct{ ID int64 `json:"id"` }
	_ = json.Unmarshal(bankRes.Body.Bytes(), &bankOut)

	ccLimit := int64(100000_00)
	stmtDay := 15
	dueDay := 5
	ccRes := testAPI(app, "POST", "/api/accounts", map[string]any{
		"name":               "HDFC CC",
		"account_type":       "credit_card",
		"credit_limit_paise": ccLimit,
		"statement_day":      stmtDay,
		"due_day":            dueDay,
	})
	if ccRes.Code != 201 {
		t.Fatalf("cc account: %s", ccRes.Body)
	}
	var ccOut struct{ ID int64 `json:"id"` }
	_ = json.Unmarshal(ccRes.Body.Bytes(), &ccOut)

	// Month 1 (Oct 2026): Income 40,000; Spend 30,000 UPI + 20,000 CC = 50,000 (-10,000 deficit)
	if res := testAPI(app, "POST", "/api/income", map[string]any{"amount_paise": 40000_00, "source": "Salary", "category": "Salary", "account_id": bankOut.ID, "income_date": "2026-10-01"}); res.Code != 201 {
		t.Fatalf("income oct: %s", res.Body)
	}
	if res := testAPI(app, "POST", "/api/transactions", map[string]any{"amount_paise": 30000_00, "description": "UPI expenses", "kind": "expense", "category_id": 1, "payment_method_id": 2, "account_id": bankOut.ID, "transaction_date": "2026-10-10"}); res.Code != 201 {
		t.Fatalf("upi spend: %s", res.Body)
	}
	if res := testAPI(app, "POST", "/api/transactions", map[string]any{"amount_paise": 20000_00, "description": "CC shopping", "kind": "expense", "category_id": 8, "payment_method_id": 4, "account_id": ccOut.ID, "transaction_date": "2026-10-12"}); res.Code != 201 {
		t.Fatalf("cc spend: %s", res.Body)
	}

	// Month 2 (Nov 2026): Income 40,000; Pay Oct CC bill 20,000 via Transfer (NOT expense!)
	if res := testAPI(app, "POST", "/api/income", map[string]any{"amount_paise": 40000_00, "source": "Salary", "category": "Salary", "account_id": bankOut.ID, "income_date": "2026-11-01"}); res.Code != 201 {
		t.Fatalf("income nov: %s", res.Body)
	}
	if res := testAPI(app, "POST", "/api/transactions", map[string]any{"amount_paise": 20000_00, "description": "Pay HDFC CC bill", "kind": "transfer", "account_id": bankOut.ID, "to_account_id": ccOut.ID, "payment_method_id": 5, "transaction_date": "2026-11-20"}); res.Code != 201 {
		t.Fatalf("cc transfer: %s", res.Body)
	}

	// Lend 5,000 to Rahul, Rahul repays 2,000; Borrow 3,000 from Amit
	if res := testAPI(app, "POST", "/api/transactions", map[string]any{"amount_paise": 5000_00, "description": "Lent to Rahul", "kind": "lend", "account_id": bankOut.ID, "contact_name": "Rahul", "transaction_date": "2026-11-21"}); res.Code != 201 {
		t.Fatalf("lend: %s", res.Body)
	}
	if res := testAPI(app, "POST", "/api/transactions", map[string]any{"amount_paise": 2000_00, "description": "Rahul partial repay", "kind": "repay_in", "account_id": bankOut.ID, "contact_name": "Rahul", "transaction_date": "2026-11-25"}); res.Code != 201 {
		t.Fatalf("repay_in: %s", res.Body)
	}
	if res := testAPI(app, "POST", "/api/transactions", map[string]any{"amount_paise": 3000_00, "description": "Borrowed from Amit", "kind": "borrow", "account_id": bankOut.ID, "contact_name": "Amit", "transaction_date": "2026-11-26"}); res.Code != 201 {
		t.Fatalf("borrow: %s", res.Body)
	}

	statsRes := testAPI(app, "GET", "/api/stats?date=2026-11-28", nil)
	if statsRes.Code != 200 {
		t.Fatalf("stats nov: %s", statsRes.Body)
	}
	var stats struct {
		ThisMonthPaise        int64 `json:"this_month_paise"`
		TransferPaise         int64 `json:"transfer_paise"`
		OpeningCarryoverPaise int64 `json:"opening_carryover_paise"`
		FreeToSpendPaise      int64 `json:"free_to_spend_paise"`
		CreditCardDebtPaise   int64 `json:"credit_card_debt_paise"`
		LiquidCashPaise       int64 `json:"liquid_cash_paise"`
		ReceivablePaise       int64 `json:"receivable_paise"`
		PayablePaise          int64 `json:"payable_paise"`
	}
	_ = json.Unmarshal(statsRes.Body.Bytes(), &stats)

	if stats.ThisMonthPaise != 0 {
		t.Fatalf("Nov spend got %d, want 0 (transfer and loans must not count as spend)", stats.ThisMonthPaise)
	}
	if stats.TransferPaise != 20000_00 {
		t.Fatalf("Nov transfer got %d, want 2000000", stats.TransferPaise)
	}
	if stats.OpeningCarryoverPaise != -10000_00 {
		t.Fatalf("Carryover got %d, want -1000000", stats.OpeningCarryoverPaise)
	}
	if stats.FreeToSpendPaise != 30000_00 {
		t.Fatalf("FreeToSpend got %d, want 3000000 (40k - 10k carryover)", stats.FreeToSpendPaise)
	}
	if stats.CreditCardDebtPaise != 0 {
		t.Fatalf("CC debt got %d, want 0 after transfer", stats.CreditCardDebtPaise)
	}
	// Bank: +40k - 30k + 40k - 20k - 5k + 2k + 3k = 30k
	if stats.LiquidCashPaise != 30000_00 {
		t.Fatalf("Liquid cash got %d, want 3000000", stats.LiquidCashPaise)
	}
	if stats.ReceivablePaise != 3000_00 || stats.PayablePaise != 3000_00 {
		t.Fatalf("People balances got recv=%d pay=%d, want 300000 / 300000", stats.ReceivablePaise, stats.PayablePaise)
	}
}
