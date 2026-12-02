-- v0.7.0: Account types & balances, Credit Card cycles, Transfers, People Lending/Borrowing, Income categories & Recurring income.

ALTER TABLE accounts ADD COLUMN account_type TEXT NOT NULL DEFAULT 'bank' CHECK(account_type IN ('cash','bank','wallet','credit_card'));
ALTER TABLE accounts ADD COLUMN opening_balance_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN credit_limit_paise INTEGER;
ALTER TABLE accounts ADD COLUMN statement_day INTEGER;
ALTER TABLE accounts ADD COLUMN due_day INTEGER;

UPDATE accounts SET account_type='cash' WHERE LOWER(name)='cash' AND account_type='bank';

ALTER TABLE payment_methods ADD COLUMN default_account_id INTEGER REFERENCES accounts(id);
UPDATE payment_methods
SET default_account_id = (SELECT id FROM accounts WHERE LOWER(name)='cash' LIMIT 1)
WHERE LOWER(name)='cash' AND default_account_id IS NULL;

CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  note TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE transactions ADD COLUMN kind TEXT NOT NULL DEFAULT 'expense' CHECK(kind IN ('expense','refund','transfer','lend','repay_in','borrow','repay_out'));
ALTER TABLE transactions ADD COLUMN to_account_id INTEGER REFERENCES accounts(id);
ALTER TABLE transactions ADD COLUMN contact_id INTEGER REFERENCES contacts(id);
ALTER TABLE transactions ADD COLUMN due_date TEXT;

ALTER TABLE income_entries ADD COLUMN category TEXT NOT NULL DEFAULT 'Salary';

CREATE TABLE IF NOT EXISTS recurring_income (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Salary',
  amount_paise INTEGER NOT NULL CHECK(amount_paise > 0),
  account_id INTEGER REFERENCES accounts(id),
  frequency TEXT NOT NULL CHECK(frequency IN ('weekly','monthly','yearly')),
  anchor_day INTEGER,
  next_date TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  last_generated_date TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO settings(key,value) VALUES ('carryover_enabled','true');

CREATE INDEX IF NOT EXISTS idx_transactions_kind_date ON transactions(kind, transaction_date);
CREATE INDEX IF NOT EXISTS idx_transactions_to_account ON transactions(to_account_id);
CREATE INDEX IF NOT EXISTS idx_transactions_contact_kind ON transactions(contact_id, kind);
CREATE INDEX IF NOT EXISTS idx_income_date_amount ON income_entries(income_date, amount_paise);
CREATE INDEX IF NOT EXISTS idx_recurring_income_due ON recurring_income(enabled, next_date);
INSERT OR IGNORE INTO schema_version(version) VALUES (8);
