-- 調查綁定每日行程地點：day_number＋place_name 快照，群友建議另存 suggestion_id。
-- 一個地點同時只綁一個進行中調查由後端檢查（open 狀態），不做 DB unique。
ALTER TABLE polls ADD COLUMN day_number INTEGER;
ALTER TABLE polls ADD COLUMN place_name TEXT;
ALTER TABLE polls ADD COLUMN suggestion_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_polls_place ON polls(activity_id, status, day_number, place_name);
