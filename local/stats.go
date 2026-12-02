package main

import (
	"net/http"
	"strings"
	"time"
)

func nonNegative(v int64) int64 {
	if v < 0 {
		return 0
	}
	return v
}

func min64(a, b int64) int64 {
	if a < b {
		return a
	}
	return b
}

func scopeFilterSQL(scope string) string {
	switch scope {
	case "direct":
		return " AND COALESCE(a.account_type,'bank')<>'credit_card'"
	case "credit_card":
		return " AND COALESCE(a.account_type,'bank')='credit_card'"
	default:
		return ""
	}
}

func (a *App) upcomingRecurringTotal(afterDate, monthEnd string) int64 {
	rows, err := a.db.Query(`SELECT amount_paise,frequency,anchor_day,next_date FROM recurring_expenses WHERE enabled=1 AND next_date<=?`, monthEnd)
	if err != nil {
		return 0
	}
	defer rows.Close()
	var total int64
	for rows.Next() {
		var amount int64
		var frequency, next string
		var anchor int
		if rows.Scan(&amount, &frequency, &anchor, &next) != nil {
			continue
		}
		for next <= monthEnd {
			if next > afterDate {
				total += amount
			}
			n, err := nextRecurringDate(next, frequency, anchor)
			if err != nil || n == next {
				break
			}
			next = n
		}
	}
	return total
}

func (a *App) upcomingRecurringIncomeTotal(afterDate, monthEnd string) int64 {
	rows, err := a.db.Query(`SELECT amount_paise,frequency,anchor_day,next_date FROM recurring_income WHERE enabled=1 AND next_date<=?`, monthEnd)
	if err != nil {
		return 0
	}
	defer rows.Close()
	var total int64
	for rows.Next() {
		var amount int64
		var frequency, next string
		var anchor int
		if rows.Scan(&amount, &frequency, &anchor, &next) != nil {
			continue
		}
		for next <= monthEnd {
			if next > afterDate {
				total += amount
			}
			n, err := nextRecurringDate(next, frequency, anchor)
			if err != nil || n == next {
				break
			}
			next = n
		}
	}
	return total
}

func (a *App) carryoverBeforeMonth(monthStart string) int64 {
	var opening, priorIncome, priorNetSpend int64
	_ = a.db.QueryRow(`SELECT COALESCE(SUM(opening_balance_paise),0) FROM accounts WHERE enabled=1`).Scan(&opening)
	_ = a.db.QueryRow(`SELECT COALESCE(SUM(amount_paise),0) FROM income_entries WHERE income_date<?`, monthStart).Scan(&priorIncome)
	_ = a.db.QueryRow(`SELECT COALESCE(SUM(CASE WHEN kind='expense' THEN amount_paise WHEN kind='refund' THEN -amount_paise ELSE 0 END),0) FROM transactions WHERE transaction_date<? AND kind IN ('expense','refund')`, monthStart).Scan(&priorNetSpend)
	return opening + priorIncome - priorNetSpend
}

func (a *App) handleStats(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	localDate := r.URL.Query().Get("date")
	if !validateDate(localDate) {
		localDate = todayFromHeader(r)
	}
	scope := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("scope")))
	if scope != "direct" && scope != "credit_card" {
		scope = "all"
	}
	historyMonths := parseIntQuery(r, "months", 6)
	if historyMonths != 12 {
		historyMonths = 6
	}

	d, _ := time.Parse("2006-01-02", localDate)
	monthStartDate := time.Date(d.Year(), d.Month(), 1, 0, 0, 0, 0, time.UTC)
	nextMonthDate := monthStartDate.AddDate(0, 1, 0)
	prevMonthDate := monthStartDate.AddDate(0, -1, 0)
	monthStart := monthStartDate.Format("2006-01-02")
	nextMonth := nextMonthDate.Format("2006-01-02")
	prevMonth := prevMonthDate.Format("2006-01-02")
	monthKey := monthStart[:7]
	monthEndDate := nextMonthDate.AddDate(0, 0, -1)
	monthEnd := monthEndDate.Format("2006-01-02")

	prevDaysInMonth := monthStartDate.AddDate(0, 0, -1).Day()
	sameDayNum := d.Day()
	if sameDayNum > prevDaysInMonth {
		sameDayNum = prevDaysInMonth
	}
	prevSameDayEnd := time.Date(prevMonthDate.Year(), prevMonthDate.Month(), sameDayNum, 0, 0, 0, 0, time.UTC).Format("2006-01-02")

	scopeSQL := scopeFilterSQL(scope)
	var monthTotal, grossExpense, refundTotal, directSpend, ccSpend, transferTotal, fixedSpend, todayTotal, count int64
	_ = a.db.QueryRow(`SELECT
		COALESCE(SUM(CASE WHEN t.kind='expense' THEN t.amount_paise WHEN t.kind='refund' THEN -t.amount_paise ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN t.kind='expense' THEN t.amount_paise ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN t.kind='refund' THEN t.amount_paise ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN t.kind IN ('expense','refund') AND COALESCE(a.account_type,'bank')<>'credit_card' THEN (CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN t.kind IN ('expense','refund') AND COALESCE(a.account_type,'bank')='credit_card' THEN (CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN t.kind='transfer' THEN t.amount_paise ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN t.kind IN ('expense','refund') AND t.source='recurring' THEN (CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN t.transaction_date=? AND t.kind IN ('expense','refund') THEN (CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN t.kind IN ('expense','refund') THEN 1 ELSE 0 END),0)
		FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id
		WHERE t.transaction_date>=? AND t.transaction_date<?`+scopeSQL, localDate, monthStart, nextMonth).
		Scan(&monthTotal, &grossExpense, &refundTotal, &directSpend, &ccSpend, &transferTotal, &fixedSpend, &todayTotal, &count)

	var prevTotal, prevSameDayTotal int64
	_ = a.db.QueryRow(`SELECT
		COALESCE(SUM(CASE WHEN t.kind='expense' THEN t.amount_paise WHEN t.kind='refund' THEN -t.amount_paise ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN t.transaction_date<=? THEN (CASE WHEN t.kind='expense' THEN t.amount_paise WHEN t.kind='refund' THEN -t.amount_paise ELSE 0 END) ELSE 0 END),0)
		FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id
		WHERE t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')`+scopeSQL, prevSameDayEnd, prevMonth, monthStart).
		Scan(&prevTotal, &prevSameDayTotal)

	var incomeTotal int64
	_ = a.db.QueryRow(`SELECT COALESCE(SUM(amount_paise),0) FROM income_entries WHERE income_date>=? AND income_date<?`, monthStart, nextMonth).Scan(&incomeTotal)

	var expectedIncome, spendingLimit, savingsTarget int64
	_ = a.db.QueryRow(`SELECT expected_income_paise,spending_limit_paise,savings_target_paise FROM monthly_budgets WHERE month_key=?`, monthKey).Scan(&expectedIncome, &spendingLimit, &savingsTarget)

	carryoverEnabled := strings.EqualFold(a.setting("carryover_enabled", "true"), "true")
	openingCarryover := a.carryoverBeforeMonth(monthStart)
	carryApplied := int64(0)
	if carryoverEnabled {
		carryApplied = openingCarryover
	}

	upcoming := a.upcomingRecurringTotal(localDate, monthEnd)
	upcomingIncome := a.upcomingRecurringIncomeTotal(localDate, monthEnd)
	netSavings := incomeTotal - monthTotal
	savingsGap := nonNegative(savingsTarget - netSavings)
	effectivePool := carryApplied + incomeTotal - monthTotal - savingsTarget - upcoming
	freeToSpend := effectivePool
	var budgetRemaining any = nil
	if spendingLimit > 0 {
		br := spendingLimit - monthTotal
		budgetRemaining = br
		freeToSpend = min64(freeToSpend, br-upcoming)
	}

	daysElapsed := d.Day()
	if daysElapsed < 1 {
		daysElapsed = 1
	}
	daysInMonth := monthEndDate.Day()
	daysRemaining := daysInMonth - d.Day() + 1
	if daysRemaining < 0 {
		daysRemaining = 0
	}
	dailyAvg := monthTotal / int64(daysElapsed)
	variableSpend := monthTotal - fixedSpend
	if variableSpend < 0 {
		variableSpend = 0
	}
	variableDaily := variableSpend / int64(daysElapsed)
	smartProjected := fixedSpend + upcoming + variableDaily*int64(daysInMonth)
	projected := dailyAvg * int64(daysInMonth)
	dailySafe := int64(0)
	if daysRemaining > 0 && freeToSpend > 0 {
		dailySafe = freeToSpend / int64(daysRemaining)
	}

	daily := []map[string]any{}
	if rows, err := a.db.Query(`SELECT t.transaction_date,SUM(CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END)
		FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id
		WHERE t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')`+scopeSQL+` GROUP BY t.transaction_date ORDER BY t.transaction_date`, monthStart, nextMonth); err == nil {
		defer rows.Close()
		for rows.Next() {
			var date string
			var total int64
			if rows.Scan(&date, &total) == nil {
				daily = append(daily, map[string]any{"date": date, "total_paise": total})
			}
		}
	}

	prevDaily := []map[string]any{}
	if rows, err := a.db.Query(`SELECT CAST(substr(t.transaction_date,9,2) AS INTEGER) day,SUM(CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END)
		FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id
		WHERE t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')`+scopeSQL+` GROUP BY day ORDER BY day`, prevMonth, monthStart); err == nil {
		defer rows.Close()
		for rows.Next() {
			var day int
			var total int64
			if rows.Scan(&day, &total) == nil {
				prevDaily = append(prevDaily, map[string]any{"day": day, "total_paise": total})
			}
		}
	}

	cats := []map[string]any{}
	if rows, err := a.db.Query(`SELECT c.id,c.name,c.color,
		COALESCE(SUM(CASE WHEN t.transaction_date>=? THEN (CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) ELSE 0 END),0) cur_total,
		COALESCE(SUM(CASE WHEN t.transaction_date<? THEN (CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) ELSE 0 END),0) prev_total,
		COALESCE(cb.limit_paise,0) budget
		FROM transactions t
		JOIN categories c ON c.id=t.category_id
		LEFT JOIN accounts a ON a.id=t.account_id
		LEFT JOIN category_budgets cb ON cb.category_id=c.id AND cb.month_key=?
		WHERE t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')`+scopeSQL+`
		GROUP BY c.id HAVING cur_total<>0 OR prev_total<>0 ORDER BY cur_total DESC, prev_total DESC`,
		monthStart, monthStart, monthKey, prevMonth, nextMonth); err == nil {
		defer rows.Close()
		for rows.Next() {
			var id, curTotal, prevCatTotal, budget int64
			var name, color string
			if rows.Scan(&id, &name, &color, &curTotal, &prevCatTotal, &budget) == nil {
				cats = append(cats, map[string]any{"id": id, "name": name, "color": color, "total_paise": curTotal, "previous_paise": prevCatTotal, "budget_paise": budget})
			}
		}
	}

	var topCategory string
	var topCategoryTotal int64
	if len(cats) > 0 {
		topCategory, _ = cats[0]["name"].(string)
		topCategoryTotal, _ = cats[0]["total_paise"].(int64)
	}

	pays := []map[string]any{}
	if rows, err := a.db.Query(`SELECT p.id,p.name,SUM(CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END) total
		FROM transactions t JOIN payment_methods p ON p.id=t.payment_method_id LEFT JOIN accounts a ON a.id=t.account_id
		WHERE t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')`+scopeSQL+` GROUP BY p.id ORDER BY total DESC`, monthStart, nextMonth); err == nil {
		defer rows.Close()
		for rows.Next() {
			var id, total int64
			var name string
			if rows.Scan(&id, &name, &total) == nil {
				pays = append(pays, map[string]any{"id": id, "name": name, "total_paise": total})
			}
		}
	}

	weekdayNames := []string{"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"}
	weekdayMap := map[int]struct {
		total int64
		count int64
	}{}
	if rows, err := a.db.Query(`SELECT CAST(strftime('%w', t.transaction_date) AS INTEGER) wd,
		SUM(CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END), COUNT(*)
		FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id
		WHERE t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')`+scopeSQL+` GROUP BY wd`, monthStart, nextMonth); err == nil {
		defer rows.Close()
		for rows.Next() {
			var wd int
			var total, cnt int64
			if rows.Scan(&wd, &total, &cnt) == nil {
				weekdayMap[wd] = struct{ total, count int64 }{total, cnt}
			}
		}
	}
	weekday := make([]map[string]any, 0, 7)
	for _, wd := range []int{1, 2, 3, 4, 5, 6, 0} {
		v := weekdayMap[wd]
		weekday = append(weekday, map[string]any{"day": wd, "name": weekdayNames[wd], "total_paise": v.total, "count": v.count})
	}

	topExpenses := []map[string]any{}
	if rows, err := a.db.Query(`SELECT t.id,t.description,t.amount_paise,t.transaction_date,c.name,p.name
		FROM transactions t JOIN categories c ON c.id=t.category_id JOIN payment_methods p ON p.id=t.payment_method_id LEFT JOIN accounts a ON a.id=t.account_id
		WHERE t.transaction_date>=? AND t.transaction_date<? AND t.kind='expense'`+scopeSQL+` ORDER BY t.amount_paise DESC,t.id DESC LIMIT 5`, monthStart, nextMonth); err == nil {
		defer rows.Close()
		for rows.Next() {
			var id, amt int64
			var desc, txDate, cat, pay string
			if rows.Scan(&id, &desc, &amt, &txDate, &cat, &pay) == nil {
				topExpenses = append(topExpenses, map[string]any{"id": id, "description": desc, "amount_paise": amt, "transaction_date": txDate, "category_name": cat, "payment_method_name": pay})
			}
		}
	}
	var largestDesc string
	var largestAmount int64
	if len(topExpenses) > 0 {
		largestDesc, _ = topExpenses[0]["description"].(string)
		largestAmount, _ = topExpenses[0]["amount_paise"].(int64)
	}

	recentTx := []map[string]any{}
	if rows, err := a.db.Query(`SELECT t.id,t.description,t.kind,t.amount_paise,t.transaction_date,c.name,p.name,COALESCE(a.name,''),COALESCE(ta.name,''),COALESCE(co.name,'')
		FROM transactions t JOIN categories c ON c.id=t.category_id JOIN payment_methods p ON p.id=t.payment_method_id
		LEFT JOIN accounts a ON a.id=t.account_id LEFT JOIN accounts ta ON ta.id=t.to_account_id LEFT JOIN contacts co ON co.id=t.contact_id
		WHERE t.transaction_date>=? AND t.transaction_date<?`+scopeSQL+` ORDER BY t.transaction_date DESC,t.id DESC LIMIT 6`, monthStart, nextMonth); err == nil {
		defer rows.Close()
		for rows.Next() {
			var id, amt int64
			var desc, kind, txDate, cat, pay, acct, toAcct, contact string
			if rows.Scan(&id, &desc, &kind, &amt, &txDate, &cat, &pay, &acct, &toAcct, &contact) == nil {
				recentTx = append(recentTx, map[string]any{"id": id, "description": desc, "kind": kind, "amount_paise": amt, "transaction_date": txDate, "category_name": cat, "payment_method_name": pay, "account_name": acct, "to_account_name": toAcct, "contact_name": contact})
			}
		}
	}

	firstCashflowMonth := monthStartDate.AddDate(0, -(historyMonths - 1), 0)
	firstCashflowStr := firstCashflowMonth.Format("2006-01-02")
	expenseByMonth := map[string]int64{}
	incomeByMonth := map[string]int64{}
	if rows, err := a.db.Query(`SELECT substr(t.transaction_date,1,7),SUM(CASE WHEN t.kind='expense' THEN t.amount_paise ELSE -t.amount_paise END)
		FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id
		WHERE t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')`+scopeSQL+` GROUP BY substr(t.transaction_date,1,7)`, firstCashflowStr, nextMonth); err == nil {
		defer rows.Close()
		for rows.Next() {
			var month string
			var total int64
			if rows.Scan(&month, &total) == nil {
				expenseByMonth[month] = total
			}
		}
	}
	if rows, err := a.db.Query(`SELECT substr(income_date,1,7),SUM(amount_paise) FROM income_entries WHERE income_date>=? AND income_date<? GROUP BY substr(income_date,1,7)`, firstCashflowStr, nextMonth); err == nil {
		defer rows.Close()
		for rows.Next() {
			var month string
			var total int64
			if rows.Scan(&month, &total) == nil {
				incomeByMonth[month] = total
			}
		}
	}

	runningNet := a.carryoverBeforeMonth(firstCashflowStr)
	cashflow := make([]map[string]any, 0, historyMonths)
	for i := historyMonths - 1; i >= 0; i-- {
		start := monthStartDate.AddDate(0, -i, 0)
		month := start.Format("2006-01")
		expense := expenseByMonth[month]
		income := incomeByMonth[month]
		net := income - expense
		runningNet += net
		cashflow = append(cashflow, map[string]any{
			"month":               month,
			"name":                start.Format("Jan"),
			"income_paise":        income,
			"expense_paise":       expense,
			"net_paise":           net,
			"cumulative_net_paise": runningNet,
		})
	}

	categoryBudgets := []map[string]any{}
	if rows, err := a.db.Query(`SELECT c.id,c.name,cb.limit_paise,
		COALESCE(SUM(CASE WHEN t.kind='expense' THEN t.amount_paise WHEN t.kind='refund' THEN -t.amount_paise ELSE 0 END),0) spent
		FROM category_budgets cb JOIN categories c ON c.id=cb.category_id
		LEFT JOIN transactions t ON t.category_id=c.id AND t.transaction_date>=? AND t.transaction_date<? AND t.kind IN ('expense','refund')
		WHERE cb.month_key=? GROUP BY c.id ORDER BY c.name`, monthStart, nextMonth, monthKey); err == nil {
		defer rows.Close()
		for rows.Next() {
			var id, limit, spent int64
			var name string
			if rows.Scan(&id, &name, &limit, &spent) == nil {
				categoryBudgets = append(categoryBudgets, map[string]any{"category_id": id, "category_name": name, "limit_paise": limit, "spent_paise": spent, "remaining_paise": limit - spent})
			}
		}
	}

	accounts, err := a.computeAccountBalances(localDate)
	if err != nil {
		accounts = []AccountSummary{}
	}
	var liquidCash, ccDebt int64
	for _, acc := range accounts {
		if !acc.Enabled && acc.BalancePaise == 0 {
			continue
		}
		if acc.AccountType == "credit_card" {
			ccDebt += acc.OutstandingPaise
			if acc.BalancePaise > 0 {
				liquidCash += acc.BalancePaise
			}
		} else {
			liquidCash += acc.BalancePaise
		}
	}
	netCash := liquidCash - ccDebt

	peopleItems, peopleSummary, err := a.computePeopleBalances(localDate)
	if err != nil {
		peopleItems = []ContactSummary{}
		peopleSummary = map[string]any{"receivable_paise": int64(0), "payable_paise": int64(0), "net_paise": int64(0), "overdue_count": int64(0)}
	}
	receivable, _ := peopleSummary["receivable_paise"].(int64)
	payable, _ := peopleSummary["payable_paise"].(int64)
	netPeople, _ := peopleSummary["net_paise"].(int64)
	activePeople := make([]ContactSummary, 0, len(peopleItems))
	for _, p := range peopleItems {
		if p.NetPaise != 0 {
			activePeople = append(activePeople, p)
		}
	}

	writeJSON(w, 200, map[string]any{
		"date": localDate, "month": monthKey, "scope": scope,
		"this_month_paise": monthTotal, "gross_expense_paise": grossExpense, "refund_paise": refundTotal,
		"direct_spend_paise": directSpend, "credit_card_spend_paise": ccSpend, "transfer_paise": transferTotal,
		"fixed_spend_paise": fixedSpend, "variable_spend_paise": variableSpend,
		"today_paise": todayTotal, "daily_average_paise": dailyAvg, "transaction_count": count,
		"previous_month_paise": prevTotal, "previous_month_same_day_paise": prevSameDayTotal,
		"income_paise": incomeTotal, "expected_income_paise": expectedIncome, "spending_limit_paise": spendingLimit, "savings_target_paise": savingsTarget,
		"net_savings_paise": netSavings, "savings_gap_paise": savingsGap,
		"carryover_enabled": carryoverEnabled, "opening_carryover_paise": openingCarryover,
		"effective_available_paise": carryApplied + incomeTotal - monthTotal,
		"budget_remaining_paise": budgetRemaining, "upcoming_commitments_paise": upcoming, "upcoming_income_paise": upcomingIncome,
		"free_to_spend_paise": freeToSpend, "safe_daily_paise": dailySafe, "days_remaining": daysRemaining,
		"projected_month_end_paise": projected, "smart_projected_paise": smartProjected,
		"liquid_cash_paise": liquidCash, "credit_card_debt_paise": ccDebt, "net_cash_paise": netCash,
		"receivable_paise": receivable, "payable_paise": payable, "net_people_paise": netPeople,
		"net_worth_paise": netCash + netPeople, "overdue_people_count": peopleSummary["overdue_count"],
		"top_category": topCategory, "top_category_paise": topCategoryTotal,
		"largest_expense": largestDesc, "largest_expense_paise": largestAmount,
		"daily": daily, "previous_daily": prevDaily, "categories": cats, "payments": pays,
		"weekday": weekday, "top_expenses": topExpenses, "recent_transactions": recentTx,
		"cashflow": cashflow, "category_budgets": categoryBudgets,
		"accounts": accounts, "people": activePeople,
	})
}

func monthDateRange(month string) (string, string) {
	t, err := time.Parse("2006-01", month)
	if err != nil {
		return month + "-01", month + "-32"
	}
	start := time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, time.UTC)
	next := start.AddDate(0, 1, 0)
	return start.Format("2006-01-02"), next.Format("2006-01-02")
}
