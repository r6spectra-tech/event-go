CREATE TABLE IF NOT EXISTS telegram_bindings (user_id TEXT PRIMARY KEY, display_name TEXT, chat_id TEXT NOT NULL, tg_name TEXT, bound_at TEXT);
CREATE TABLE IF NOT EXISTS telegram_link_codes (code TEXT PRIMARY KEY, user_id TEXT NOT NULL, display_name TEXT, expires_at TEXT NOT NULL, used_at TEXT, created_at TEXT);
