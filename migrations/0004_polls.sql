CREATE TABLE IF NOT EXISTS polls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  activity_id TEXT NOT NULL,
  title TEXT NOT NULL,
  link_url TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_by TEXT NOT NULL,
  created_by_name TEXT,
  created_at TEXT NOT NULL,
  ended_at TEXT,
  ended_total INTEGER,
  booked_at TEXT,
  booked_total INTEGER
);
CREATE INDEX IF NOT EXISTS idx_polls_activity ON polls(activity_id, created_at);
CREATE TABLE IF NOT EXISTS poll_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  poll_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  display_name TEXT,
  qty INTEGER NOT NULL DEFAULT 1,
  note_names TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT,
  cancelled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_poll_entries_poll ON poll_entries(poll_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_poll_entries_user ON poll_entries(poll_id, user_id, status);
CREATE TABLE IF NOT EXISTS poll_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  poll_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  total INTEGER,
  groups INTEGER,
  created_at TEXT NOT NULL,
  created_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_poll_events_poll ON poll_events(poll_id, created_at, id);
