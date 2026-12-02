CREATE TABLE IF NOT EXISTS signals (
  uid TEXT PRIMARY KEY,
  inst_id TEXT NOT NULL,
  coin TEXT NOT NULL,
  side TEXT NOT NULL CHECK(side IN ('LONG','SHORT')),
  trigger_ts INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  entry REAL NOT NULL,
  tp REAL NOT NULL,
  sl REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','GREEN','LOSS','INCONCLUSIVE')),
  closed_at INTEGER,
  exit_price REAL,
  UNIQUE(inst_id, trigger_ts)
);
CREATE INDEX IF NOT EXISTS idx_signals_created ON signals(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_signals_status ON signals(status, inst_id);
CREATE TABLE IF NOT EXISTS weekly_reports (
  report_key TEXT PRIMARY KEY,
  period_start INTEGER NOT NULL,
  period_end INTEGER NOT NULL,
  greens INTEGER NOT NULL,
  losses INTEGER NOT NULL,
  inconclusive INTEGER NOT NULL,
  open_count INTEGER NOT NULL,
  win_rate REAL,
  generated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS monitor_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ran_at INTEGER NOT NULL,
  symbols_ok INTEGER NOT NULL,
  signals_created INTEGER NOT NULL,
  signals_closed INTEGER NOT NULL,
  errors INTEGER NOT NULL
);
