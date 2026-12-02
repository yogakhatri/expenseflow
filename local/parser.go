package main

import (
	"bufio"
	"database/sql"
	"fmt"
	"strings"
	"time"
)

type lookupTable struct {
	ids            map[string]int64
	names          map[int64]string
	defaultAccount map[int64]*int64
}

func (a *App) loadLookupTable(table string) (lookupTable, error) {
	allowed := map[string]bool{"categories": true, "payment_methods": true, "accounts": true, "contacts": true}
	if !allowed[table] {
		return lookupTable{}, fmt.Errorf("invalid lookup")
	}
	query := "SELECT id,name FROM " + table + " WHERE enabled=1"
	if table == "payment_methods" {
		query = "SELECT id,name,default_account_id FROM payment_methods WHERE enabled=1"
	}
	rows, err := a.db.Query(query)
	if err != nil {
		return lookupTable{}, err
	}
	defer rows.Close()
	out := lookupTable{
		ids:            map[string]int64{},
		names:          map[int64]string{},
		defaultAccount: map[int64]*int64{},
	}
	for rows.Next() {
		var id int64
		var name string
		if table == "payment_methods" {
			var def sql.NullInt64
			if err := rows.Scan(&id, &name, &def); err != nil {
				return out, err
			}
			if def.Valid {
				v := def.Int64
				out.defaultAccount[id] = &v
			}
		} else if err := rows.Scan(&id, &name); err != nil {
			return out, err
		}
		out.ids[normalize(name)] = id
		out.names[id] = name
	}
	return out, rows.Err()
}

func looksLikeCardBillPayment(desc string) bool {
	d := normalize(desc)
	for _, phrase := range []string{"credit card bill", "cc bill", "cc payment", "card bill", "card payment", "credit card payment"} {
		if strings.Contains(d, phrase) {
			return true
		}
	}
	return false
}

func (a *App) parseComma(text, localDate string) ([]PreviewItem, error) {
	if strings.TrimSpace(text) == "" {
		return nil, fmt.Errorf("input is empty")
	}
	cats, err := a.loadLookupTable("categories")
	if err != nil {
		return nil, err
	}
	pays, err := a.loadLookupTable("payment_methods")
	if err != nil {
		return nil, err
	}
	accounts, err := a.loadLookupTable("accounts")
	if err != nil {
		return nil, err
	}
	contacts, err := a.loadLookupTable("contacts")
	if err != nil {
		return nil, err
	}

	otherID := cats.ids["other"]
	otherName := cats.names[otherID]
	if otherName == "" {
		otherName = "Other"
	}
	defaultPay := pays.ids["cash"]
	var fallbackAccount *int64
	if id := accounts.ids["cash"]; id > 0 {
		v := id
		fallbackAccount = &v
	}

	var out []PreviewItem
	s := bufio.NewScanner(strings.NewReader(text))
	s.Buffer(make([]byte, 1024), 128*1024)
	lineNo := 0
	for s.Scan() {
		lineNo++
		line := strings.TrimSpace(s.Text())
		if line == "" {
			continue
		}
		parts := strings.Split(line, ",")
		if len(parts) < 3 || len(parts) > 6 {
			return nil, fmt.Errorf("line %d must be amount, description, payment[, date, category, account]", lineNo)
		}
		paise, err := parseAmountPaise(parts[0])
		if err != nil || paise <= 0 {
			return nil, fmt.Errorf("line %d has invalid amount", lineNo)
		}
		desc := strings.TrimSpace(parts[1])
		if desc == "" {
			return nil, fmt.Errorf("line %d has empty description", lineNo)
		}

		token3 := normalize(parts[2])
		kind := "expense"
		needsReview := false
		warning := ""

		payID := defaultPay
		switch token3 {
		case "transfer", "bill", "cc bill", "cc payment":
			kind = "transfer"
			payID = pays.ids["bank transfer"]
			if payID == 0 {
				payID = defaultPay
			}
			needsReview = true
			warning = "Verify source and destination accounts for transfer"
		case "lend", "lent", "loan":
			kind = "lend"
			payID = pays.ids["upi"]
			if payID == 0 {
				payID = defaultPay
			}
			needsReview = true
			warning = "Verify person and account for lending"
		case "borrow", "borrowed":
			kind = "borrow"
			payID = pays.ids["upi"]
			if payID == 0 {
				payID = defaultPay
			}
			needsReview = true
			warning = "Verify person and account for borrowing"
		case "repay_in", "got back":
			kind = "repay_in"
			needsReview = true
		case "repay_out", "pay back":
			kind = "repay_out"
			needsReview = true
		case "refund":
			kind = "refund"
		default:
			payName := normalizePaymentAlias(token3)
			payID = pays.ids[payName]
			if payID == 0 {
				payID = defaultPay
				needsReview = true
				warning = "Unknown payment method; defaulted to Cash"
			}
		}

		date := localDate
		if len(parts) >= 4 && strings.TrimSpace(parts[3]) != "" {
			date = strings.TrimSpace(parts[3])
			if !validateDate(date) {
				return nil, fmt.Errorf("line %d has invalid date", lineNo)
			}
		}

		catID := otherID
		catName := otherName
		if len(parts) >= 5 && strings.TrimSpace(parts[4]) != "" {
			name := normalize(strings.TrimSpace(parts[4]))
			if id := cats.ids[name]; id > 0 {
				catID, catName = id, cats.names[id]
			} else {
				needsReview = true
				warning = joinWarning(warning, "Unknown category; defaulted to Other")
			}
		} else if kind == "expense" || kind == "refund" {
			if id, name := a.categoryFromRules(desc); id > 0 {
				catID, catName = id, name
			}
		}

		acctID := pays.defaultAccount[payID]
		if acctID == nil {
			acctID = fallbackAccount
		}
		if len(parts) == 6 && strings.TrimSpace(parts[5]) != "" {
			if id := accounts.ids[normalize(parts[5])]; id > 0 {
				v := id
				acctID = &v
			} else {
				needsReview = true
				warning = joinWarning(warning, "Unknown account")
			}
		}

		var contactID *int64
		contactName := ""
		if kind == "lend" || kind == "borrow" || kind == "repay_in" || kind == "repay_out" {
			if cid := contacts.ids[normalize(desc)]; cid > 0 {
				v := cid
				contactID = &v
				contactName = contacts.names[cid]
			} else {
				contactName = desc
			}
		}

		if kind == "expense" && looksLikeCardBillPayment(desc) {
			needsReview = true
			warning = joinWarning(warning, "Looks like a credit card bill payment. Switch Type to Transfer to avoid double counting")
		}

		out = append(out, PreviewItem{
			AmountPaise:       paise,
			Description:       desc,
			Kind:              kind,
			CategoryID:        catID,
			CategoryName:      catName,
			PaymentMethodID:   payID,
			PaymentMethodName: pays.names[payID],
			AccountID:         acctID,
			ContactID:         contactID,
			ContactName:       contactName,
			TransactionDate:   date,
			RawInput:          line,
			Source:            "comma",
			NeedsReview:       needsReview,
			Warning:           warning,
		})
	}
	if err := s.Err(); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("no transactions found")
	}
	return out, nil
}

func normalizePaymentAlias(s string) string {
	s = normalize(s)
	switch s {
	case "card", "credit", "creditcard", "credit card", "cc":
		return "credit card"
	case "debit", "debitcard", "debit card":
		return "debit card"
	case "bank", "transfer", "bank transfer", "neft", "imps":
		return "bank transfer"
	default:
		return s
	}
}

func (a *App) categoryFromRules(desc string) (int64, string) {
	rows, err := a.db.Query(`SELECT r.category_id,c.name,r.keyword,r.merchant FROM categorization_rules r JOIN categories c ON c.id=r.category_id WHERE r.enabled=1 ORDER BY r.priority ASC,r.id ASC`)
	if err != nil {
		return 0, ""
	}
	defer rows.Close()
	d := normalize(desc)
	for rows.Next() {
		var id int64
		var name, keyword, merchant string
		if rows.Scan(&id, &name, &keyword, &merchant) == nil {
			if keyword != "" && strings.Contains(d, normalize(keyword)) {
				return id, name
			}
			if merchant != "" && strings.Contains(d, normalize(merchant)) {
				return id, name
			}
		}
	}
	return 0, ""
}

func nextRecurringDate(current string, frequency string, anchorDay int) (string, error) {
	d, err := time.Parse("2006-01-02", current)
	if err != nil {
		return "", err
	}
	switch frequency {
	case "weekly":
		return d.AddDate(0, 0, 7).Format("2006-01-02"), nil
	case "yearly":
		y := d.Year() + 1
		m := d.Month()
		day := anchorDay
		if day <= 0 {
			day = d.Day()
		}
		return dateWithClampedDay(y, m, day).Format("2006-01-02"), nil
	case "monthly":
		y, m := d.Year(), d.Month()+1
		if m > 12 {
			m = 1
			y++
		}
		day := anchorDay
		if day <= 0 {
			day = d.Day()
		}
		return dateWithClampedDay(y, m, day).Format("2006-01-02"), nil
	default:
		return "", fmt.Errorf("invalid recurrence")
	}
}

func dateWithClampedDay(y int, m time.Month, day int) time.Time {
	last := time.Date(y, m+1, 0, 0, 0, 0, 0, time.UTC).Day()
	if day > last {
		day = last
	}
	if day < 1 {
		day = 1
	}
	return time.Date(y, m, day, 0, 0, 0, 0, time.UTC)
}
