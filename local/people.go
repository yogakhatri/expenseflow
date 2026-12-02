package main

import (
	"database/sql"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
)

type contactInput struct {
	Name    string `json:"name"`
	Note    string `json:"note"`
	Enabled *bool  `json:"enabled"`
}

func (a *App) contactItems() ([]ContactSummary, error) {
	rows, err := a.db.Query(`SELECT id,name,note,enabled FROM contacts ORDER BY enabled DESC,name ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []ContactSummary{}
	for rows.Next() {
		var x ContactSummary
		var en int
		if err := rows.Scan(&x.ID, &x.Name, &x.Note, &en); err != nil {
			return nil, err
		}
		x.Enabled = en == 1
		items = append(items, x)
	}
	return items, rows.Err()
}

func (a *App) resolveOrCreateContact(name string) (int64, error) {
	name = strings.TrimSpace(name)
	if len(name) < 1 || len(name) > 80 {
		return 0, fmt.Errorf("person name must be 1-80 characters")
	}
	var id int64
	err := a.db.QueryRow(`SELECT id FROM contacts WHERE LOWER(name)=LOWER(?) LIMIT 1`, name).Scan(&id)
	if err == nil && id > 0 {
		return id, nil
	}
	res, err := a.db.Exec(`INSERT INTO contacts(name) VALUES(?)`, name)
	if err != nil {
		if e2 := a.db.QueryRow(`SELECT id FROM contacts WHERE LOWER(name)=LOWER(?) LIMIT 1`, name).Scan(&id); e2 == nil && id > 0 {
			return id, nil
		}
		return 0, fmt.Errorf("could not create person")
	}
	return res.LastInsertId()
}

func (a *App) computePeopleBalances(asOfDate string) ([]ContactSummary, map[string]any, error) {
	contacts, err := a.contactItems()
	if err != nil {
		return nil, nil, err
	}
	byID := make(map[int64]*ContactSummary, len(contacts))
	for i := range contacts {
		byID[contacts[i].ID] = &contacts[i]
	}

	rows, err := a.db.Query(`SELECT contact_id, kind, COALESCE(SUM(amount_paise),0), MAX(transaction_date), MIN(NULLIF(due_date,'')) FROM transactions WHERE contact_id IS NOT NULL AND transaction_date<=? GROUP BY contact_id, kind`, asOfDate)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var cid, total int64
		var kind string
		var lastTx, minDue sql.NullString
		if rows.Scan(&cid, &kind, &total, &lastTx, &minDue) != nil {
			continue
		}
		c, ok := byID[cid]
		if !ok {
			continue
		}
		switch kind {
		case "lend":
			c.LentPaise += total
		case "repay_in":
			c.RepaidInPaise += total
		case "borrow":
			c.BorrowedPaise += total
		case "repay_out":
			c.RepaidOutPaise += total
		}
		if lastTx.Valid && lastTx.String > c.LastActivity {
			c.LastActivity = lastTx.String
		}
		if minDue.Valid && minDue.String != "" && (c.NextDueDate == "" || minDue.String < c.NextDueDate) {
			c.NextDueDate = minDue.String
		}
	}

	var receivable, payable, overdueCount int64
	for i := range contacts {
		c := &contacts[i]
		c.NetPaise = (c.LentPaise - c.RepaidInPaise) - (c.BorrowedPaise - c.RepaidOutPaise)
		if c.NetPaise > 0 {
			receivable += c.NetPaise
		} else if c.NetPaise < 0 {
			payable += -c.NetPaise
		} else {
			c.NextDueDate = ""
		}
		if c.NetPaise != 0 && c.NextDueDate != "" && c.NextDueDate < asOfDate {
			c.Overdue = true
			overdueCount++
		}
	}

	sort.SliceStable(contacts, func(i, j int) bool {
		ai, aj := contacts[i].NetPaise, contacts[j].NetPaise
		if ai < 0 {
			ai = -ai
		}
		if aj < 0 {
			aj = -aj
		}
		if ai != aj {
			return ai > aj
		}
		return strings.ToLower(contacts[i].Name) < strings.ToLower(contacts[j].Name)
	})

	summary := map[string]any{
		"receivable_paise": receivable,
		"payable_paise":    payable,
		"net_paise":        receivable - payable,
		"overdue_count":    overdueCount,
	}
	return contacts, summary, nil
}

func (a *App) handlePeople(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	asOf := r.URL.Query().Get("date")
	if !validateDate(asOf) {
		asOf = todayFromHeader(r)
	}
	items, summary, err := a.computePeopleBalances(asOf)
	if err != nil {
		writeError(w, 500, "Could not load people balances")
		return
	}
	writeJSON(w, 200, map[string]any{"summary": summary, "items": items})
}

func (a *App) handleContacts(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		items, err := a.contactItems()
		if err != nil {
			writeError(w, 500, "Could not load contacts")
			return
		}
		writeJSON(w, 200, map[string]any{"items": items})
	case http.MethodPost:
		var req contactInput
		if !decodeJSON(w, r, &req, a.cfg.MaxBodyBytes) {
			return
		}
		req.Name = strings.TrimSpace(req.Name)
		req.Note = strings.TrimSpace(req.Note)
		if len(req.Name) < 1 || len(req.Name) > 80 || len(req.Note) > 300 {
			writeError(w, 400, "Invalid person name or note")
			return
		}
		a.writeMu.Lock()
		defer a.writeMu.Unlock()
		res, err := a.db.Exec(`INSERT INTO contacts(name,note) VALUES(?,?)`, req.Name, req.Note)
		if err != nil {
			writeError(w, 409, "Person already exists")
			return
		}
		id, _ := res.LastInsertId()
		writeJSON(w, 201, map[string]any{"id": id})
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func (a *App) handleContactByID(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(strings.TrimPrefix(r.URL.Path, "/api/contacts/"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, 400, "Invalid ID")
		return
	}
	switch r.Method {
	case http.MethodPut:
		var req contactInput
		if !decodeJSON(w, r, &req, a.cfg.MaxBodyBytes) {
			return
		}
		req.Name = strings.TrimSpace(req.Name)
		req.Note = strings.TrimSpace(req.Note)
		if len(req.Name) < 1 || len(req.Name) > 80 || len(req.Note) > 300 {
			writeError(w, 400, "Invalid person name or note")
			return
		}
		en := 1
		if req.Enabled != nil && !*req.Enabled {
			en = 0
		}
		a.writeMu.Lock()
		defer a.writeMu.Unlock()
		if _, err := a.db.Exec(`UPDATE contacts SET name=?,note=?,enabled=?,updated_at=datetime('now') WHERE id=?`, req.Name, req.Note, en, id); err != nil {
			writeError(w, 409, "Could not update person")
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true})
	case http.MethodDelete:
		var n int
		_ = a.db.QueryRow(`SELECT COUNT(1) FROM transactions WHERE contact_id=?`, id).Scan(&n)
		if n > 0 {
			writeError(w, 409, "Person has transactions; disable them instead")
			return
		}
		a.writeMu.Lock()
		defer a.writeMu.Unlock()
		if _, err := a.db.Exec(`DELETE FROM contacts WHERE id=?`, id); err != nil {
			writeError(w, 409, "Could not delete person")
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true})
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}
