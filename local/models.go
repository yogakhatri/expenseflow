package main

type TransactionInput struct {
	ID              int64    `json:"id,omitempty"`
	AmountPaise     int64    `json:"amount_paise"`
	Description     string   `json:"description"`
	Kind            string   `json:"kind"`
	CategoryID      int64    `json:"category_id"`
	PaymentMethodID int64    `json:"payment_method_id"`
	AccountID       *int64   `json:"account_id,omitempty"`
	ToAccountID     *int64   `json:"to_account_id,omitempty"`
	ContactID       *int64   `json:"contact_id,omitempty"`
	ContactName     string   `json:"contact_name,omitempty"`
	DueDate         string   `json:"due_date,omitempty"`
	TransactionDate string   `json:"transaction_date"`
	Notes           string   `json:"notes"`
	RawInput        string   `json:"raw_input"`
	Source          string   `json:"source"`
	AIConfidence    *float64 `json:"ai_confidence,omitempty"`
	AIModel         string   `json:"ai_model,omitempty"`
	AIProcessed     bool     `json:"ai_processed"`
	Version         int64    `json:"version,omitempty"`
}

type Transaction struct {
	TransactionInput
	CategoryName      string `json:"category_name"`
	PaymentMethodName string `json:"payment_method_name"`
	AccountName       string `json:"account_name"`
	ToAccountName     string `json:"to_account_name"`
	ContactName       string `json:"contact_name"`
	Fingerprint       string `json:"fingerprint"`
	CreatedAt         string `json:"created_at"`
	UpdatedAt         string `json:"updated_at"`
}

type PreviewItem struct {
	AmountPaise       int64  `json:"amount_paise"`
	Description       string `json:"description"`
	Kind              string `json:"kind"`
	CategoryID        int64  `json:"category_id"`
	CategoryName      string `json:"category_name"`
	PaymentMethodID   int64  `json:"payment_method_id"`
	PaymentMethodName string `json:"payment_method_name"`
	AccountID         *int64 `json:"account_id,omitempty"`
	ToAccountID       *int64 `json:"to_account_id,omitempty"`
	ContactID         *int64 `json:"contact_id,omitempty"`
	ContactName       string `json:"contact_name,omitempty"`
	DueDate           string `json:"due_date,omitempty"`
	TransactionDate   string `json:"transaction_date"`
	Notes             string `json:"notes"`
	RawInput          string `json:"raw_input"`
	Source            string `json:"source"`
	NeedsReview       bool   `json:"needs_review"`
	Warning           string `json:"warning,omitempty"`
}

type AccountSummary struct {
	ID                  int64  `json:"id"`
	Name                string `json:"name"`
	AccountType         string `json:"account_type"`
	OpeningBalancePaise int64  `json:"opening_balance_paise"`
	CreditLimitPaise    *int64 `json:"credit_limit_paise"`
	StatementDay        *int   `json:"statement_day"`
	DueDay              *int   `json:"due_day"`
	Enabled             bool   `json:"enabled"`
	BalancePaise        int64  `json:"balance_paise"`
	OutstandingPaise    int64  `json:"outstanding_paise"`
	UnbilledPaise       int64  `json:"unbilled_paise"`
	BilledDuePaise      int64  `json:"billed_due_paise"`
	UtilizationPct      int    `json:"utilization_pct"`
	LastStatementDate   string `json:"last_statement_date,omitempty"`
	NextStatementDate   string `json:"next_statement_date,omitempty"`
	NextDueDate         string `json:"next_due_date,omitempty"`
}

type ContactSummary struct {
	ID            int64  `json:"id"`
	Name          string `json:"name"`
	Note          string `json:"note"`
	Enabled       bool   `json:"enabled"`
	LentPaise     int64  `json:"lent_paise"`
	RepaidInPaise int64  `json:"repaid_in_paise"`
	BorrowedPaise int64  `json:"borrowed_paise"`
	RepaidOutPaise int64 `json:"repaid_out_paise"`
	NetPaise      int64  `json:"net_paise"`
	NextDueDate   string `json:"next_due_date,omitempty"`
	Overdue       bool   `json:"overdue"`
	LastActivity  string `json:"last_activity,omitempty"`
}
