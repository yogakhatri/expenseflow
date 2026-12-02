package main

import (
	"encoding/csv"
	"fmt"
	"io"
	"net/http"
	"strings"
)

func csvSafe(s string) string {
	trim := strings.TrimLeft(s, " \t")
	if trim != "" && strings.ContainsRune("=+-@", rune(trim[0])) {
		return "'" + s
	}
	return s
}

func (a *App) handleExport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	whereSQL, args := buildTransactionFilters(r)
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="expenseflow.csv"`)
	cw := csv.NewWriter(w)
	defer cw.Flush()
	_ = cw.Write([]string{"Date", "Amount", "Kind", "Description", "Category", "Payment", "Account", "To Account", "Person", "Due Date", "Notes"})
	query := `SELECT t.transaction_date,t.amount_paise,t.kind,t.description,c.name,p.name,COALESCE(a.name,''),COALESCE(ta.name,''),COALESCE(co.name,''),COALESCE(t.due_date,''),t.notes
		FROM transactions t
		JOIN categories c ON c.id=t.category_id
		JOIN payment_methods p ON p.id=t.payment_method_id
		LEFT JOIN accounts a ON a.id=t.account_id
		LEFT JOIN accounts ta ON ta.id=t.to_account_id
		LEFT JOIN contacts co ON co.id=t.contact_id
		WHERE ` + whereSQL + ` ORDER BY t.transaction_date,t.id`
	rows, err := a.db.Query(query, args...)
	if err != nil {
		return
	}
	defer rows.Close()
	for rows.Next() {
		var date, kind, desc, cat, pay, acct, toAcct, person, due, notes string
		var paise int64
		if rows.Scan(&date, &paise, &kind, &desc, &cat, &pay, &acct, &toAcct, &person, &due, &notes) == nil {
			_ = cw.Write([]string{date, formatPaiseDecimal(paise), csvSafe(kind), csvSafe(desc), csvSafe(cat), csvSafe(pay), csvSafe(acct), csvSafe(toAcct), csvSafe(person), due, csvSafe(notes)})
		}
	}
}

func (a *App) handleImport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 2<<20)
	if err := r.ParseMultipartForm(2 << 20); err != nil {
		writeError(w, 413, "Import file is too large or invalid")
		return
	}
	f, _, err := r.FormFile("file")
	if err != nil {
		writeError(w, 400, "CSV file is required")
		return
	}
	defer f.Close()
	reader := csv.NewReader(io.LimitReader(f, 2<<20))
	reader.FieldsPerRecord = -1
	records, err := reader.ReadAll()
	if err != nil {
		writeError(w, 400, "Invalid CSV")
		return
	}
	if len(records) < 2 {
		writeError(w, 400, "CSV has no data")
		return
	}
	header := map[string]int{}
	for i, h := range records[0] {
		header[normalize(h)] = i
	}
	required := []string{"date", "amount", "description", "category", "payment"}
	for _, x := range required {
		if _, ok := header[x]; !ok {
			writeError(w, 400, "Missing CSV column: "+x)
			return
		}
	}
	cats, _ := a.loadLookupTable("categories")
	pays, _ := a.loadLookupTable("payment_methods")
	accounts, _ := a.loadLookupTable("accounts")
	contacts, _ := a.loadLookupTable("contacts")
	other := cats.ids["other"]
	cash := pays.ids["cash"]
	var defaultAcct *int64
	if x := accounts.ids["cash"]; x > 0 {
		v := x
		defaultAcct = &v
	}
	items := []TransactionInput{}
	warnings := []string{}
	for i, row := range records[1:] {
		get := func(name string) string {
			idx, ok := header[name]
			if !ok || idx >= len(row) {
				return ""
			}
			return strings.TrimSpace(row[idx])
		}
		paise, er := parseAmountPaise(get("amount"))
		if er != nil || paise <= 0 {
			warnings = append(warnings, fmt.Sprintf("Row %d invalid amount", i+2))
			continue
		}
		date := get("date")
		if !validateDate(date) {
			warnings = append(warnings, fmt.Sprintf("Row %d invalid date", i+2))
			continue
		}
		kind := normalizeKind(get("kind"))
		if _, ok := validKind(kind); !ok {
			kind = "expense"
		}
		cat := cats.ids[normalize(get("category"))]
		if cat == 0 {
			cat = other
			warnings = append(warnings, fmt.Sprintf("Row %d unknown category; set to Other", i+2))
		}
		pay := pays.ids[normalizePaymentAlias(get("payment"))]
		if pay == 0 {
			pay = cash
			warnings = append(warnings, fmt.Sprintf("Row %d unknown payment; set to Cash", i+2))
		}
		acct := pays.defaultAccount[pay]
		if acct == nil {
			acct = defaultAcct
		}
		if s := get("account"); s != "" {
			if id := accounts.ids[normalize(s)]; id > 0 {
				v := id
				acct = &v
			}
		}
		var toAcct *int64
		if s := get("to account"); s != "" {
			if id := accounts.ids[normalize(s)]; id > 0 {
				v := id
				toAcct = &v
			}
		}
		var contactID *int64
		person := get("person")
		if person != "" {
			if id := contacts.ids[normalize(person)]; id > 0 {
				v := id
				contactID = &v
			}
		}
		due := get("due date")
		if !validateDate(due) {
			due = ""
		}
		items = append(items, TransactionInput{
			AmountPaise: paise, Description: get("description"), Kind: kind,
			CategoryID: cat, PaymentMethodID: pay, AccountID: acct, ToAccountID: toAcct,
			ContactID: contactID, ContactName: person, DueDate: due,
			TransactionDate: date, Notes: get("notes"), RawInput: strings.Join(row, ","), Source: "csv",
		})
	}
	writeJSON(w, 200, map[string]any{"items": items, "warnings": warnings, "preview_only": true})
}
