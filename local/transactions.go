package main

import (
	"database/sql"
	"fmt"
	"net/http"
	"strconv"
	"strings"
)

func (a *App) idExists(table string, id int64) (bool, error) {
	allowed := map[string]bool{
		"categories":      true,
		"payment_methods": true,
		"accounts":        true,
		"contacts":        true,
	}
	if !allowed[table] {
		return false, fmt.Errorf("invalid lookup")
	}
	var n int
	err := a.db.QueryRow("SELECT COUNT(1) FROM "+table+" WHERE id=?", id).Scan(&n)
	return n > 0, err
}

func (a *App) duplicateExists(fp string, excludeID int64) (bool, error) {
	var n int
	if excludeID > 0 {
		err := a.db.QueryRow(`SELECT COUNT(1) FROM transactions WHERE fingerprint=? AND id<>?`, fp, excludeID).Scan(&n)
		return n > 0, err
	}
	err := a.db.QueryRow(`SELECT COUNT(1) FROM transactions WHERE fingerprint=?`, fp).Scan(&n)
	return n > 0, err
}

func (a *App) createTransaction(in TransactionInput) (int64, bool, error) {
	if err := a.prepareTransaction(&in); err != nil {
		return 0, false, err
	}
	fp := fingerprint(in)
	dup, err := a.duplicateExists(fp, 0)
	if err != nil {
		return 0, false, err
	}
	if dup {
		return 0, true, nil
	}
	res, err := a.db.Exec(`INSERT INTO transactions(amount_paise,description,kind,category_id,payment_method_id,account_id,to_account_id,contact_id,due_date,transaction_date,notes,raw_input,source,ai_confidence,ai_model,ai_processed,fingerprint)
	VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		in.AmountPaise, in.Description, in.Kind, in.CategoryID, in.PaymentMethodID, in.AccountID, in.ToAccountID, in.ContactID, nullIfEmpty(in.DueDate),
		in.TransactionDate, in.Notes, in.RawInput, in.Source, in.AIConfidence, in.AIModel, boolInt(in.AIProcessed), fp)
	if err != nil {
		return 0, false, err
	}
	id, err := res.LastInsertId()
	return id, false, err
}

func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

func nullIfEmpty(s string) any {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return s
}

func (a *App) handleTransactions(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		a.listTransactions(w, r)
	case http.MethodPost:
		var in TransactionInput
		if !decodeJSON(w, r, &in, a.cfg.MaxBodyBytes) {
			return
		}
		a.writeMu.Lock()
		defer a.writeMu.Unlock()
		id, dup, err := a.createTransaction(in)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		if dup {
			writeJSON(w, 409, map[string]any{"duplicate": true, "error": "Possible duplicate transaction"})
			return
		}
		writeJSON(w, 201, map[string]any{"id": id})
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func (a *App) handleTransactionByID(w http.ResponseWriter, r *http.Request) {
	idText := strings.TrimPrefix(r.URL.Path, "/api/transactions/")
	id, err := strconv.ParseInt(idText, 10, 64)
	if err != nil || id <= 0 {
		writeError(w, 400, "Invalid transaction ID")
		return
	}
	switch r.Method {
	case http.MethodPut:
		var in TransactionInput
		if !decodeJSON(w, r, &in, a.cfg.MaxBodyBytes) {
			return
		}
		if in.Version <= 0 {
			writeError(w, 400, "version is required")
			return
		}
		a.writeMu.Lock()
		defer a.writeMu.Unlock()
		if err := a.prepareTransaction(&in); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		fp := fingerprint(in)
		if dup, _ := a.duplicateExists(fp, id); dup {
			writeJSON(w, 409, map[string]any{"duplicate": true, "error": "Possible duplicate transaction"})
			return
		}
		res, err := a.db.Exec(`UPDATE transactions SET amount_paise=?,description=?,kind=?,category_id=?,payment_method_id=?,account_id=?,to_account_id=?,contact_id=?,due_date=?,transaction_date=?,notes=?,raw_input=?,source=?,fingerprint=?,version=version+1,updated_at=datetime('now') WHERE id=? AND version=?`,
			in.AmountPaise, in.Description, in.Kind, in.CategoryID, in.PaymentMethodID, in.AccountID, in.ToAccountID, in.ContactID, nullIfEmpty(in.DueDate),
			in.TransactionDate, in.Notes, in.RawInput, in.Source, fp, id, in.Version)
		if err != nil {
			writeError(w, 500, "Could not update transaction")
			return
		}
		n, _ := res.RowsAffected()
		if n == 0 {
			writeError(w, 409, "Transaction changed elsewhere; refresh and retry")
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true})
	case http.MethodDelete:
		a.writeMu.Lock()
		defer a.writeMu.Unlock()
		res, err := a.db.Exec(`DELETE FROM transactions WHERE id=?`, id)
		if err != nil {
			writeError(w, 500, "Could not delete transaction")
			return
		}
		n, _ := res.RowsAffected()
		if n == 0 {
			writeError(w, 404, "Transaction not found")
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true})
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func buildTransactionFilters(r *http.Request) (string, []any) {
	q := r.URL.Query()
	where := []string{"1=1"}
	args := []any{}
	if s := strings.TrimSpace(q.Get("search")); s != "" {
		where = append(where, "(t.description LIKE ? OR t.notes LIKE ? OR COALESCE(co.name,'') LIKE ?)")
		like := "%" + s + "%"
		args = append(args, like, like, like)
	}
	if k := strings.TrimSpace(q.Get("kind")); k != "" {
		switch k {
		case "expenses":
			where = append(where, "t.kind IN ('expense','refund')")
		case "loans":
			where = append(where, "t.kind IN ('lend','repay_in','borrow','repay_out')")
		default:
			parts := strings.Split(k, ",")
			placeholders := []string{}
			for _, p := range parts {
				p = strings.TrimSpace(p)
				if _, ok := validKind(p); ok {
					placeholders = append(placeholders, "?")
					args = append(args, p)
				}
			}
			if len(placeholders) > 0 {
				where = append(where, "t.kind IN ("+strings.Join(placeholders, ",")+")")
			}
		}
	}
	for _, f := range []struct{ key, col string }{{"category", "t.category_id"}, {"payment", "t.payment_method_id"}, {"contact", "t.contact_id"}} {
		if v := q.Get(f.key); v != "" {
			if id, err := strconv.ParseInt(v, 10, 64); err == nil {
				where = append(where, f.col+"=?")
				args = append(args, id)
			}
		}
	}
	if v := q.Get("account"); v != "" {
		if id, err := strconv.ParseInt(v, 10, 64); err == nil {
			where = append(where, "(t.account_id=? OR t.to_account_id=?)")
			args = append(args, id, id)
		}
	}
	if m := q.Get("month"); validMonthKey(m) && q.Get("from") == "" && q.Get("to") == "" {
		start, next := monthDateRange(m)
		where = append(where, "t.transaction_date>=? AND t.transaction_date<?")
		args = append(args, start, next)
	} else {
		if v := q.Get("from"); validateDate(v) {
			where = append(where, "t.transaction_date>=?")
			args = append(args, v)
		}
		if v := q.Get("to"); validateDate(v) {
			where = append(where, "t.transaction_date<=?")
			args = append(args, v)
		}
	}
	if v := q.Get("min"); v != "" {
		if n, e := strconv.ParseInt(v, 10, 64); e == nil && n > 0 {
			where = append(where, "t.amount_paise>=?")
			args = append(args, n)
		}
	}
	if v := q.Get("max"); v != "" {
		if n, e := strconv.ParseInt(v, 10, 64); e == nil && n > 0 {
			where = append(where, "t.amount_paise<=?")
			args = append(args, n)
		}
	}
	return strings.Join(where, " AND "), args
}

func transactionOrderClause(sortParam string) string {
	switch sortParam {
	case "oldest":
		return "t.transaction_date ASC,t.id ASC"
	case "amount_desc":
		return "t.amount_paise DESC,t.id DESC"
	case "amount_asc":
		return "t.amount_paise ASC,t.id DESC"
	default:
		return "t.transaction_date DESC,t.id DESC"
	}
}

func (a *App) listTransactions(w http.ResponseWriter, r *http.Request) {
	whereSQL, args := buildTransactionFilters(r)
	order := transactionOrderClause(r.URL.Query().Get("sort"))
	limit := parseIntQuery(r, "limit", 100)
	if limit < 1 || limit > 200 {
		limit = 100
	}
	offset := parseIntQuery(r, "offset", 0)
	if offset < 0 {
		offset = 0
	}

	var totalCount, expenseCount, netExpense, transferTotal, lendTotal, borrowTotal, directSpend, ccSpend int64
	sumQuery := `SELECT
		COUNT(*),
		COALESCE(SUM(CASE WHEN t.kind IN ('expense','refund') THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN t.kind='expense' THEN t.amount_paise WHEN t.kind='refund' THEN -t.amount_paise ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN t.kind='transfer' THEN t.amount_paise ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN t.kind='lend' THEN t.amount_paise ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN t.kind='borrow' THEN t.amount_paise ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN t.kind IN ('expense','refund') AND COALESCE(a.account_type,'bank')<>'credit_card' THEN (CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN t.kind IN ('expense','refund') AND COALESCE(a.account_type,'bank')='credit_card' THEN (CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) ELSE 0 END),0)
	FROM transactions t
	LEFT JOIN accounts a ON a.id=t.account_id
	LEFT JOIN contacts co ON co.id=t.contact_id
	WHERE ` + whereSQL
	_ = a.db.QueryRow(sumQuery, args...).Scan(&totalCount, &expenseCount, &netExpense, &transferTotal, &lendTotal, &borrowTotal, &directSpend, &ccSpend)
	var avgExpense int64
	if expenseCount > 0 {
		avgExpense = netExpense / expenseCount
	}

	query := `SELECT t.id,t.amount_paise,t.description,t.kind,t.category_id,c.name,t.payment_method_id,p.name,
		t.account_id,COALESCE(a.name,''),t.to_account_id,COALESCE(ta.name,''),t.contact_id,COALESCE(co.name,''),COALESCE(t.due_date,''),
		t.transaction_date,t.notes,t.raw_input,t.source,t.ai_confidence,COALESCE(t.ai_model,''),t.ai_processed,t.fingerprint,t.version,t.created_at,t.updated_at
	FROM transactions t
	JOIN categories c ON c.id=t.category_id
	JOIN payment_methods p ON p.id=t.payment_method_id
	LEFT JOIN accounts a ON a.id=t.account_id
	LEFT JOIN accounts ta ON ta.id=t.to_account_id
	LEFT JOIN contacts co ON co.id=t.contact_id
	WHERE ` + whereSQL + ` ORDER BY ` + order + ` LIMIT ? OFFSET ?`
	queryArgs := append(append([]any{}, args...), limit, offset)
	rows, err := a.db.Query(query, queryArgs...)
	if err != nil {
		writeError(w, 500, "Could not load transactions")
		return
	}
	defer rows.Close()
	items := []Transaction{}
	for rows.Next() {
		var t Transaction
		var account, toAccount, contact sql.NullInt64
		var conf sql.NullFloat64
		var aiProcessed int
		if err := rows.Scan(&t.ID, &t.AmountPaise, &t.Description, &t.Kind, &t.CategoryID, &t.CategoryName, &t.PaymentMethodID, &t.PaymentMethodName,
			&account, &t.AccountName, &toAccount, &t.ToAccountName, &contact, &t.ContactName, &t.DueDate,
			&t.TransactionDate, &t.Notes, &t.RawInput, &t.Source, &conf, &t.AIModel, &aiProcessed, &t.Fingerprint, &t.Version, &t.CreatedAt, &t.UpdatedAt); err != nil {
			writeError(w, 500, "Could not load transactions")
			return
		}
		if account.Valid {
			x := account.Int64
			t.AccountID = &x
		}
		if toAccount.Valid {
			x := toAccount.Int64
			t.ToAccountID = &x
		}
		if contact.Valid {
			x := contact.Int64
			t.ContactID = &x
		}
		if conf.Valid {
			x := conf.Float64
			t.AIConfidence = &x
		}
		t.AIProcessed = aiProcessed == 1
		items = append(items, t)
	}
	writeJSON(w, 200, map[string]any{
		"items":  items,
		"limit":  limit,
		"offset": offset,
		"summary": map[string]any{
			"total_count":               totalCount,
			"expense_count":             expenseCount,
			"net_expense_paise":         netExpense,
			"transfer_paise":            transferTotal,
			"lend_paise":                lendTotal,
			"borrow_paise":              borrowTotal,
			"avg_expense_paise":         avgExpense,
			"direct_expense_paise":      directSpend,
			"credit_card_expense_paise": ccSpend,
		},
	})
}

func (a *App) handleBulkCreate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		Items           []TransactionInput `json:"items"`
		AllowDuplicates bool               `json:"allow_duplicates"`
	}
	if !decodeJSON(w, r, &req, a.cfg.MaxBodyBytes) {
		return
	}
	if len(req.Items) == 0 || len(req.Items) > a.cfg.MaxBulkItems {
		writeError(w, 400, "Invalid bulk item count")
		return
	}
	a.writeMu.Lock()
	defer a.writeMu.Unlock()
	seen := map[string]bool{}
	duplicates := []int{}
	for i := range req.Items {
		if err := a.prepareTransaction(&req.Items[i]); err != nil {
			writeError(w, 400, fmt.Sprintf("item %d: %v", i+1, err))
			return
		}
		fp := fingerprint(req.Items[i])
		if seen[fp] {
			duplicates = append(duplicates, i)
		}
		seen[fp] = true
		if dup, _ := a.duplicateExists(fp, 0); dup {
			duplicates = append(duplicates, i)
		}
	}
	if len(duplicates) > 0 && !req.AllowDuplicates {
		writeJSON(w, 409, map[string]any{"duplicate": true, "indexes": duplicates, "error": "Possible duplicate transactions"})
		return
	}
	tx, err := a.db.Begin()
	if err != nil {
		writeError(w, 500, "Could not start save")
		return
	}
	defer tx.Rollback()
	ids := []int64{}
	for _, in := range req.Items {
		fp := fingerprint(in)
		res, err := tx.Exec(`INSERT INTO transactions(amount_paise,description,kind,category_id,payment_method_id,account_id,to_account_id,contact_id,due_date,transaction_date,notes,raw_input,source,ai_confidence,ai_model,ai_processed,fingerprint)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			in.AmountPaise, in.Description, in.Kind, in.CategoryID, in.PaymentMethodID, in.AccountID, in.ToAccountID, in.ContactID, nullIfEmpty(in.DueDate),
			in.TransactionDate, in.Notes, in.RawInput, in.Source, in.AIConfidence, in.AIModel, boolInt(in.AIProcessed), fp)
		if err != nil {
			writeError(w, 500, "Could not save transactions")
			return
		}
		id, _ := res.LastInsertId()
		ids = append(ids, id)
	}
	if err := tx.Commit(); err != nil {
		writeError(w, 500, "Could not save transactions")
		return
	}
	writeJSON(w, 201, map[string]any{"ids": ids})
}

func (a *App) handleBulkUpdate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		IDs             []int64 `json:"ids"`
		CategoryID      *int64  `json:"category_id"`
		PaymentMethodID *int64  `json:"payment_method_id"`
		AccountID       *int64  `json:"account_id"`
		Kind            *string `json:"kind"`
		ToAccountID     *int64  `json:"to_account_id"`
	}
	if !decodeJSON(w, r, &req, a.cfg.MaxBodyBytes) {
		return
	}
	if len(req.IDs) == 0 || len(req.IDs) > a.cfg.MaxBulkItems {
		writeError(w, 400, "Invalid bulk item count")
		return
	}
	a.writeMu.Lock()
	defer a.writeMu.Unlock()
	tx, err := a.db.Begin()
	if err != nil {
		writeError(w, 500, "Could not start bulk update")
		return
	}
	defer tx.Rollback()
	for _, id := range req.IDs {
		if id <= 0 {
			writeError(w, 400, "Invalid ID")
			return
		}
		var cur TransactionInput
		var acc, toAcc, contact sql.NullInt64
		var due sql.NullString
		err := tx.QueryRow(`SELECT amount_paise,description,kind,category_id,payment_method_id,account_id,to_account_id,contact_id,COALESCE(due_date,''),transaction_date,notes,raw_input,source FROM transactions WHERE id=?`, id).
			Scan(&cur.AmountPaise, &cur.Description, &cur.Kind, &cur.CategoryID, &cur.PaymentMethodID, &acc, &toAcc, &contact, &due, &cur.TransactionDate, &cur.Notes, &cur.RawInput, &cur.Source)
		if err != nil {
			continue
		}
		if acc.Valid {
			v := acc.Int64
			cur.AccountID = &v
		}
		if toAcc.Valid {
			v := toAcc.Int64
			cur.ToAccountID = &v
		}
		if contact.Valid {
			v := contact.Int64
			cur.ContactID = &v
		}
		cur.DueDate = due.String
		if req.CategoryID != nil {
			cur.CategoryID = *req.CategoryID
		}
		if req.PaymentMethodID != nil {
			cur.PaymentMethodID = *req.PaymentMethodID
		}
		if req.AccountID != nil {
			v := *req.AccountID
			cur.AccountID = &v
		}
		if req.Kind != nil {
			cur.Kind = *req.Kind
		}
		if req.ToAccountID != nil {
			v := *req.ToAccountID
			cur.ToAccountID = &v
		}
		if err := a.prepareTransaction(&cur); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		fp := fingerprint(cur)
		if _, err := tx.Exec(`UPDATE transactions SET kind=?,category_id=?,payment_method_id=?,account_id=?,to_account_id=?,contact_id=?,due_date=?,fingerprint=?,version=version+1,updated_at=datetime('now') WHERE id=?`,
			cur.Kind, cur.CategoryID, cur.PaymentMethodID, cur.AccountID, cur.ToAccountID, cur.ContactID, nullIfEmpty(cur.DueDate), fp, id); err != nil {
			writeError(w, 500, "Could not update transactions")
			return
		}
	}
	if err := tx.Commit(); err != nil {
		writeError(w, 500, "Could not update transactions")
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (a *App) handleBulkDelete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		IDs []int64 `json:"ids"`
	}
	if !decodeJSON(w, r, &req, a.cfg.MaxBodyBytes) {
		return
	}
	if len(req.IDs) == 0 || len(req.IDs) > a.cfg.MaxBulkItems {
		writeError(w, 400, "Invalid bulk item count")
		return
	}
	a.writeMu.Lock()
	defer a.writeMu.Unlock()
	tx, err := a.db.Begin()
	if err != nil {
		writeError(w, 500, "Could not start delete")
		return
	}
	defer tx.Rollback()
	for _, id := range req.IDs {
		if id <= 0 {
			writeError(w, 400, "Invalid ID")
			return
		}
		if _, err := tx.Exec(`DELETE FROM transactions WHERE id=?`, id); err != nil {
			writeError(w, 500, "Could not delete transactions")
			return
		}
	}
	if err := tx.Commit(); err != nil {
		writeError(w, 500, "Could not delete transactions")
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}
