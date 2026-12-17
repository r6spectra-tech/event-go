-- 群組人數設定 v2（2026-12-17，ASSETS_VERSION 20261217-85）
-- bot 數存群組層級（預設 2）；不搭車名單/未列名/手動強制開放存活動層級。
-- 不搭車合計 = 名單 + 未列名；推估 = 群組總數 - bot - 不搭車合計；
-- 占用車位 = max(網頁已報名含 baseline, 推估)，達名額自動關報名轉候補，
-- 管理者可手動強制開放覆寫自動關、或恢復自動判斷。
-- 使用者執行版（純 SQL、可重跑）：data/import-group-count-v1.md
-- 未跑前程式照常：bot 數預設 2 顯示，推估不套用、報名維持舊判斷。
CREATE TABLE IF NOT EXISTS group_count_settings (group_id TEXT PRIMARY KEY, bot_count INTEGER NOT NULL DEFAULT 2, updated_at TEXT);
CREATE TABLE IF NOT EXISTS activity_count_settings (activity_id TEXT PRIMARY KEY, unlisted_no_bus INTEGER NOT NULL DEFAULT 0, registration_override TEXT NOT NULL DEFAULT 'auto', updated_at TEXT);
CREATE TABLE IF NOT EXISTS activity_no_bus (id INTEGER PRIMARY KEY AUTOINCREMENT, activity_id TEXT NOT NULL, display_name TEXT NOT NULL, user_id TEXT, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT, matched_at TEXT, UNIQUE(activity_id, display_name));
CREATE INDEX IF NOT EXISTS idx_activity_no_bus_activity ON activity_no_bus(activity_id, status);
