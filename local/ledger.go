package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
)

// KindRule defines how each transaction kind affects spending, accounts, and people balances.
type KindRule struct {
	SpendSign       int64 // +1 expense, -1 refund, 0 non-spending (transfer/loan)
	FromAccountSign int64 // -1 outflow, +1 inflow, 0 none
	ToAccountSign   int64 // +1 inflow to destination account
	ContactSign     int64 // +1 increases receivable / reduces payable, -1 opposite
	RequiresFrom    bool
	RequiresTo      bool
	RequiresContact bool
}

var kindRules = map[string]KindRule{
	"expense":   {SpendSign: 1, FromAccountSign: -1, ToAccountSign: 0, ContactSign: 0},
	"refund":    {SpendSign: -1, FromAccountSign: 1, ToAccountSign: 0, ContactSign: 0},
	"transfer":  {SpendSign: 0, FromAccountSign: -1, ToAccountSign: 1, ContactSign: 0, RequiresFrom: true, RequiresTo: true},
	"lend":      {SpendSign: 0, FromAccountSign: -1, ToAccountSign: 0, ContactSign: 1, RequiresFrom: true, RequiresContact: true},
	"repay_in":  {SpendSign: 0, FromAccountSign: 1, ToAccountSign: 0, ContactSign: -1, RequiresFrom: true, RequiresContact: true},
	"borrow":    {SpendSign: 0, FromAccountSign: 1, ToAccountSign: 0, ContactSign: -1, RequiresContact: true},
	"repay_out": {SpendSign: 0, FromAccountSign: -1, ToAccountSign: 0, ContactSign: 1, RequiresFrom: true, RequiresContact: true},
}

func validKind(kind string) (KindRule, bool) {
	rule, ok := kindRules[kind]
	return rule, ok
}

func normalizeKind(kind string) string {
	k := strings.ToLower(strings.TrimSpace(kind))
	if k == "" {
		return "expense"
	}
	return k
}

// fingerprint preserves the legacy v0.6 hash for default "expense" rows and
// appends kind/transfer/contact identifiers for other ledger kinds.
func fingerprint(in TransactionInput) string {
	account := int64(0)
	if in.AccountID != nil {
		account = *in.AccountID
	}
	kind := normalizeKind(in.Kind)
	base := fmt.Sprintf("%s|%d|%s|%d|%d", in.TransactionDate, in.AmountPaise, normalize(in.Description), in.PaymentMethodID, account)
	if kind != "expense" || in.ToAccountID != nil || in.ContactID != nil {
		toAcc := int64(0)
		if in.ToAccountID != nil {
			toAcc = *in.ToAccountID
		}
		cid := int64(0)
		if in.ContactID != nil {
			cid = *in.ContactID
		}
		base = fmt.Sprintf("%s|%s|%d|%d", base, kind, toAcc, cid)
	}
	sum := sha256.Sum256([]byte(base))
	return hex.EncodeToString(sum[:])
}

func (a *App) defaultCategoryID() int64 {
	var id int64
	if err := a.db.QueryRow(`SELECT id FROM categories WHERE LOWER(name)='other' LIMIT 1`).Scan(&id); err == nil && id > 0 {
		return id
	}
	_ = a.db.QueryRow(`SELECT id FROM categories WHERE enabled=1 ORDER BY id LIMIT 1`).Scan(&id)
	return id
}

func (a *App) defaultPaymentMethodID() int64 {
	var id int64
	if err := a.db.QueryRow(`SELECT id FROM payment_methods WHERE LOWER(name)='cash' LIMIT 1`).Scan(&id); err == nil && id > 0 {
		return id
	}
	_ = a.db.QueryRow(`SELECT id FROM payment_methods WHERE enabled=1 ORDER BY id LIMIT 1`).Scan(&id)
	return id
}

func (a *App) prepareTransaction(in *TransactionInput) error {
	in.Kind = normalizeKind(in.Kind)
	rule, ok := validKind(in.Kind)
	if !ok {
		return fmt.Errorf("invalid transaction kind")
	}
	in.Description = strings.TrimSpace(in.Description)
	in.Notes = strings.TrimSpace(in.Notes)
	in.RawInput = strings.TrimSpace(in.RawInput)
	in.ContactName = strings.TrimSpace(in.ContactName)
	in.DueDate = strings.TrimSpace(in.DueDate)
	if in.Source == "" {
		in.Source = "manual"
	}
	if in.AmountPaise <= 0 {
		return fmt.Errorf("amount must be greater than zero")
	}
	if in.AmountPaise > 100_000_000_00 {
		return fmt.Errorf("amount is too large")
	}
	if len(in.Description) == 0 || len(in.Description) > 300 {
		return fmt.Errorf("description must be 1-300 characters")
	}
	if len(in.Notes) > 2000 {
		return fmt.Errorf("notes must be 2000 characters or less")
	}
	if len(in.RawInput) > 20_000 {
		return fmt.Errorf("raw input is too long")
	}
	if !validateDate(in.TransactionDate) {
		return fmt.Errorf("invalid transaction date")
	}
	if in.DueDate != "" && !validateDate(in.DueDate) {
		return fmt.Errorf("invalid due date")
	}

	if in.Kind != "expense" && in.Kind != "refund" {
		if in.CategoryID <= 0 {
			in.CategoryID = a.defaultCategoryID()
		}
		if in.PaymentMethodID <= 0 {
			in.PaymentMethodID = a.defaultPaymentMethodID()
		}
	}
	if ok, _ := a.idExists("categories", in.CategoryID); !ok {
		return fmt.Errorf("invalid category")
	}
	if ok, _ := a.idExists("payment_methods", in.PaymentMethodID); !ok {
		return fmt.Errorf("invalid payment method")
	}

	if rule.RequiresFrom && (in.AccountID == nil || *in.AccountID <= 0) {
		return fmt.Errorf("source account is required")
	}
	if in.AccountID != nil {
		if ok, _ := a.idExists("accounts", *in.AccountID); !ok {
			return fmt.Errorf("invalid account")
		}
	}
	if rule.RequiresTo {
		if in.ToAccountID == nil || *in.ToAccountID <= 0 {
			return fmt.Errorf("destination account is required for transfers")
		}
		if ok, _ := a.idExists("accounts", *in.ToAccountID); !ok {
			return fmt.Errorf("invalid destination account")
		}
		if in.AccountID != nil && *in.AccountID == *in.ToAccountID {
			return fmt.Errorf("source and destination accounts must differ")
		}
	} else {
		in.ToAccountID = nil
	}

	if rule.RequiresContact {
		if (in.ContactID == nil || *in.ContactID <= 0) && in.ContactName != "" {
			cid, err := a.resolveOrCreateContact(in.ContactName)
			if err != nil {
				return err
			}
			in.ContactID = &cid
		}
		if in.ContactID == nil || *in.ContactID <= 0 {
			return fmt.Errorf("person is required")
		}
		if ok, _ := a.idExists("contacts", *in.ContactID); !ok {
			return fmt.Errorf("invalid person")
		}
	} else {
		in.ContactID = nil
		in.DueDate = ""
	}
	return nil
}
