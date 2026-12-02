package main

import (
	"database/sql"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type accountInput struct {
	Name                string `json:"name"`
	AccountType         string `json:"account_type"`
	OpeningBalancePaise int64  `json:"opening_balance_paise"`
	CreditLimitPaise    *int64 `json:"credit_limit_paise"`
	StatementDay        *int   `json:"statement_day"`
	DueDay              *int   `json:"due_day"`
	Enabled             *bool  `json:"enabled"`
}

func validAccountType(t string) bool {
	return t == "cash" || t == "bank" || t == "wallet" || t == "credit_card"
}

func validateAccountInput(in *accountInput) string {
	in.Name = strings.TrimSpace(in.Name)
	if len(in.Name) < 1 || len(in.Name) > 80 {
		return "Invalid account name"
	}
	if in.AccountType == "" {
		in.AccountType = "bank"
	}
	in.AccountType = strings.ToLower(strings.TrimSpace(in.AccountType))
	if !validAccountType(in.AccountType) {
		return "Invalid account type"
	}
	if in.OpeningBalancePaise < -100_000_000_00 || in.OpeningBalancePaise > 100_000_000_00 {
		return "Invalid opening balance"
	}
	if in.CreditLimitPaise != nil && *in.CreditLimitPaise <= 0 {
		return "Credit limit must be positive"
	}
	if in.StatementDay != nil && (*in.StatementDay < 1 || *in.StatementDay > 31) {
		return "Statement day must be between 1 and 31"
	}
	if in.DueDay != nil && (*in.DueDay < 1 || *in.DueDay > 31) {
		return "Due day must be between 1 and 31"
	}
	if in.AccountType != "credit_card" {
		in.CreditLimitPaise = nil
		in.StatementDay = nil
		in.DueDay = nil
	}
	return ""
}

func (a *App) accountItems() ([]AccountSummary, error) {
	rows, err := a.db.Query(`SELECT id,name,account_type,opening_balance_paise,credit_limit_paise,statement_day,due_day,enabled FROM accounts ORDER BY enabled DESC,name ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AccountSummary{}
	for rows.Next() {
		var x AccountSummary
		var limit sql.NullInt64
		var stmtDay, dueDay sql.NullInt64
		var enabled int
		if err := rows.Scan(&x.ID, &x.Name, &x.AccountType, &x.OpeningBalancePaise, &limit, &stmtDay, &dueDay, &enabled); err != nil {
			return nil, err
		}
		if limit.Valid {
			v := limit.Int64
			x.CreditLimitPaise = &v
		}
		if stmtDay.Valid {
			v := int(stmtDay.Int64)
			x.StatementDay = &v
		}
		if dueDay.Valid {
			v := int(dueDay.Int64)
			x.DueDay = &v
		}
		x.Enabled = enabled == 1
		out = append(out, x)
	}
	return out, rows.Err()
}

func statementCycleDates(asOfDate string, statementDay int, dueDay *int) (lastStmt, nextStmt, nextDue string) {
	d, err := time.Parse("2006-01-02", asOfDate)
	if err != nil {
		return "", "", ""
	}
	curStmt := dateWithClampedDay(d.Year(), d.Month(), statementDay)
	var prevStmt, upcomingStmt time.Time
	if !curStmt.After(d) {
		prevStmt = curStmt
		y, m := d.Year(), d.Month()+1
		if m > 12 {
			m = 1
			y++
		}
		upcomingStmt = dateWithClampedDay(y, m, statementDay)
	} else {
		upcomingStmt = curStmt
		y, m := d.Year(), d.Month()-1
		if m < 1 {
			m = 12
			y--
		}
		prevStmt = dateWithClampedDay(y, m, statementDay)
	}
	lastStmt = prevStmt.Format("2006-01-02")
	nextStmt = upcomingStmt.Format("2006-01-02")
	if dueDay != nil && *dueDay >= 1 {
		due := dateWithClampedDay(prevStmt.Year(), prevStmt.Month(), *dueDay)
		if !due.After(prevStmt) {
			y, m := prevStmt.Year(), prevStmt.Month()+1
			if m > 12 {
				m = 1
				y++
			}
			due = dateWithClampedDay(y, m, *dueDay)
		}
		if due.Before(d) {
			due = dateWithClampedDay(upcomingStmt.Year(), upcomingStmt.Month(), *dueDay)
			if !due.After(upcomingStmt) {
				y, m := upcomingStmt.Year(), upcomingStmt.Month()+1
				if m > 12 {
					m = 1
					y++
				}
				due = dateWithClampedDay(y, m, *dueDay)
			}
		}
		nextDue = due.Format("2006-01-02")
	}
	return lastStmt, nextStmt, nextDue
}

func (a *App) computeAccountBalances(asOfDate string) ([]AccountSummary, error) {
	items, err := a.accountItems()
	if err != nil {
		return nil, err
	}
	balances := make(map[int64]int64, len(items))
	for _, acc := range items {
		balances[acc.ID] = acc.OpeningBalancePaise
	}

	if rows, err := a.db.Query(`SELECT account_id, COALESCE(SUM(amount_paise),0) FROM income_entries WHERE account_id IS NOT NULL AND income_date<=? GROUP BY account_id`, asOfDate); err == nil {
		defer rows.Close()
		for rows.Next() {
			var aid, total int64
			if rows.Scan(&aid, &total) == nil {
				balances[aid] += total
			}
		}
	}

	if rows, err := a.db.Query(`SELECT account_id, to_account_id, kind, COALESCE(SUM(amount_paise),0) FROM transactions WHERE transaction_date<=? GROUP BY account_id, to_account_id, kind`, asOfDate); err == nil {
		defer rows.Close()
		for rows.Next() {
			var fromID, toID sql.NullInt64
			var kind string
			var total int64
			if rows.Scan(&fromID, &toID, &kind, &total) != nil {
				continue
			}
			rule, ok := validKind(kind)
			if !ok {
				continue
			}
			if fromID.Valid && rule.FromAccountSign != 0 {
				balances[fromID.Int64] += rule.FromAccountSign * total
			}
			if toID.Valid && rule.ToAccountSign != 0 {
				balances[toID.Int64] += rule.ToAccountSign * total
			}
		}
	}

	minLastStmt := ""
	ccIdx := map[int64]int{}
	for i := range items {
		items[i].BalancePaise = balances[items[i].ID]
		if items[i].AccountType != "credit_card" {
			continue
		}
		if items[i].BalancePaise < 0 {
			items[i].OutstandingPaise = -items[i].BalancePaise
		}
		if items[i].CreditLimitPaise != nil && *items[i].CreditLimitPaise > 0 && items[i].OutstandingPaise > 0 {
			items[i].UtilizationPct = int((items[i].OutstandingPaise * 100) / *items[i].CreditLimitPaise)
		}
		if items[i].StatementDay != nil {
			lastStmt, nextStmt, nextDue := statementCycleDates(asOfDate, *items[i].StatementDay, items[i].DueDay)
			items[i].LastStatementDate = lastStmt
			items[i].NextStatementDate = nextStmt
			items[i].NextDueDate = nextDue
			ccIdx[items[i].ID] = i
			if lastStmt != "" && (minLastStmt == "" || lastStmt < minLastStmt) {
				minLastStmt = lastStmt
			}
		} else {
			items[i].BilledDuePaise = items[i].OutstandingPaise
		}
	}

	if minLastStmt != "" && len(ccIdx) > 0 {
		rawUnbilled := map[int64]int64{}
		if rows, err := a.db.Query(`SELECT account_id, transaction_date, kind, COALESCE(SUM(amount_paise),0) FROM transactions WHERE account_id IS NOT NULL AND transaction_date>? AND transaction_date<=? GROUP BY account_id, transaction_date, kind`, minLastStmt, asOfDate); err == nil {
			defer rows.Close()
			for rows.Next() {
				var aid, total int64
				var txDate, kind string
				if rows.Scan(&aid, &txDate, &kind, &total) != nil {
					continue
				}
				idx, ok := ccIdx[aid]
				if !ok || txDate <= items[idx].LastStatementDate {
					continue
				}
				switch kind {
				case "expense", "lend":
					rawUnbilled[aid] += total
				case "refund", "repay_in":
					rawUnbilled[aid] -= total
				}
			}
		}
		for aid, idx := range ccIdx {
			unbilled := rawUnbilled[aid]
			if unbilled < 0 {
				unbilled = 0
			}
			if unbilled > items[idx].OutstandingPaise {
				unbilled = items[idx].OutstandingPaise
			}
			items[idx].UnbilledPaise = unbilled
			items[idx].BilledDuePaise = items[idx].OutstandingPaise - unbilled
		}
	}
	return items, nil
}

func (a *App) accountIsReferenced(id int64) bool {
	checks := []string{
		`SELECT COUNT(1) FROM transactions WHERE account_id=? OR to_account_id=?`,
		`SELECT COUNT(1) FROM income_entries WHERE account_id=?`,
		`SELECT COUNT(1) FROM payment_methods WHERE default_account_id=?`,
		`SELECT COUNT(1) FROM recurring_expenses WHERE account_id=?`,
		`SELECT COUNT(1) FROM recurring_income WHERE account_id=?`,
	}
	for i, q := range checks {
		var n int
		if i == 0 {
			_ = a.db.QueryRow(q, id, id).Scan(&n)
		} else {
			_ = a.db.QueryRow(q, id).Scan(&n)
		}
		if n > 0 {
			return true
		}
	}
	return false
}

func (a *App) handleAccounts(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		if r.URL.Query().Get("with_balances") == "1" {
			asOf := r.URL.Query().Get("date")
			if !validateDate(asOf) {
				asOf = todayFromHeader(r)
			}
			items, err := a.computeAccountBalances(asOf)
			if err != nil {
				writeError(w, 500, "Could not load accounts")
				return
			}
			writeJSON(w, 200, map[string]any{"items": items})
			return
		}
		items, err := a.accountItems()
		if err != nil {
			writeError(w, 500, "Could not load accounts")
			return
		}
		writeJSON(w, 200, map[string]any{"items": items})
	case http.MethodPost:
		var req accountInput
		if !decodeJSON(w, r, &req, a.cfg.MaxBodyBytes) {
			return
		}
		if msg := validateAccountInput(&req); msg != "" {
			writeError(w, 400, msg)
			return
		}
		a.writeMu.Lock()
		defer a.writeMu.Unlock()
		res, err := a.db.Exec(`INSERT INTO accounts(name,account_type,opening_balance_paise,credit_limit_paise,statement_day,due_day) VALUES(?,?,?,?,?,?)`,
			req.Name, req.AccountType, req.OpeningBalancePaise, req.CreditLimitPaise, req.StatementDay, req.DueDay)
		if err != nil {
			writeError(w, 409, "Account already exists or is invalid")
			return
		}
		id, _ := res.LastInsertId()
		writeJSON(w, 201, map[string]any{"id": id})
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func (a *App) handleAccountByID(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(strings.TrimPrefix(r.URL.Path, "/api/accounts/"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, 400, "Invalid ID")
		return
	}
	switch r.Method {
	case http.MethodPut:
		var req accountInput
		if !decodeJSON(w, r, &req, a.cfg.MaxBodyBytes) {
			return
		}
		if msg := validateAccountInput(&req); msg != "" {
			writeError(w, 400, msg)
			return
		}
		en := 1
		if req.Enabled != nil && !*req.Enabled {
			en = 0
		}
		a.writeMu.Lock()
		defer a.writeMu.Unlock()
		res, e := a.db.Exec(`UPDATE accounts SET name=?,account_type=?,opening_balance_paise=?,credit_limit_paise=?,statement_day=?,due_day=?,enabled=?,updated_at=datetime('now') WHERE id=?`,
			req.Name, req.AccountType, req.OpeningBalancePaise, req.CreditLimitPaise, req.StatementDay, req.DueDay, en, id)
		if e != nil {
			writeError(w, 409, "Could not update account")
			return
		}
		if n, _ := res.RowsAffected(); n == 0 {
			writeError(w, 404, "Account not found")
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true})
	case http.MethodDelete:
		if a.accountIsReferenced(id) {
			writeError(w, 409, "Item is referenced; disable it instead")
			return
		}
		a.writeMu.Lock()
		defer a.writeMu.Unlock()
		if _, e := a.db.Exec(`DELETE FROM accounts WHERE id=?`, id); e != nil {
			writeError(w, 409, "Could not delete account")
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true})
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}
