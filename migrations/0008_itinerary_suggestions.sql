CREATE TABLE IF NOT EXISTS itinerary_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  activity_id TEXT NOT NULL,
  day_number INTEGER NOT NULL,
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  links_json TEXT,
  status TEXT NOT NULL DEFAULT 'approved',
  manager_memo TEXT,
  created_by TEXT NOT NULL,
  created_by_name TEXT,
  created_at TEXT NOT NULL,
  approved_by TEXT,
  approved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_itin_sugg_activity_day ON itinerary_suggestions(activity_id, day_number, category, status);
CREATE TABLE IF NOT EXISTS itinerary_suggestion_hearts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  suggestion_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(suggestion_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_itin_hearts_suggestion ON itinerary_suggestion_hearts(suggestion_id);
