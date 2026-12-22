# event-go 轉址＋第二期報到/乘車名單/遲到（2026-12-16，ASSETS_VERSION 20261216-38）

## 執行順序（重要）
1. 先在 D1 Console 執行完整單檔 SQL：`data/import-phase2-full-v1.md`（migration 0002 建表＋資料匯入合併，純 SQL 無註解；含個人資料，勿上傳 GitHub）。整份執行失敗才改拆小檔依序：00-migration → 01-checkin-rounds → 02-checkins → 03-checkin-delays → 04-rosters（都在 data/，檔名 import-phase2-*-v1.md）。
2. 再上傳 zip 內檔案到 main（覆蓋同路徑）。順序反過來會讓新後端查不到 checkin 表而報錯。

## 上傳清單
- `src/index.js`、`migrations/0002_checkin.sql`
- `assets/main.js`
- `index.html`、`confirm.html`、`register.html`、`admin/edit-activity.html`、`admin/managers.html`、`admin/new-activity.html`、`admin/visit-log.html`、`admin/waitlist.html`
- 本文件可選（docs 被 .assetsignore 擋，不公開）

## 一、GitHub Pages 轉址
8 個 HTML 的 head 最前面加網域判斷：hostname 以 .github.io 結尾時，立即 location.replace 到 https://event-go.r6spectra.workers.dev，保留 path（去掉 /event-go 前綴）、query、hash。workers.dev 與 localhost 不觸發。

## 二、第二期
- 新表：checkin_rounds（含 public_status）、checkins、checkin_delays（含 roster_number）、rosters。managers pinHash 現行 GAS 已不讀寫，不搬、不加欄位。
- 資料匯入：checkin_rounds 4 列、checkins 20 列、checkin_delays 1 列（xlsx）；rosters 1 車（公開表 rosters 分頁 gviz 讀取匯入）。
- 後端端點：公開 GET checkin-rounds/:round、first-bus-config（短快取、不含 createdBy）；個人 POST checkins、POST delays（含晚到推播給發起人＋車長）、GET checkins/me、me/roster-number、checkin-log（登入、雜湊代碼）、rosters；管理者 POST checkin-rounds、PUT checkin-rounds/:round/public、GET .../status、.../missing、checkin-names、PUT rosters。刪除活動連帶刪報到/名單表。
- 前端 main.js 呼叫層全改 /api，函式簽名與回傳形狀保留，register.html 報到 UI 不動。GVIZ_TABS 只剩 _versions、song-dj；GAS 只剩點歌（song outbox、claim/release DJ）。pingGas 改空函式。
- 點歌頁名單來源：fetchRosters 改讀 /api rosters（需登入），點歌佇列仍 GAS+gviz。

## 本地驗證（真跑）
wrangler dev --local＋本地 D1 套 0001+0002＋ALLOW_DEV_AUTH：建場次（管理者 200、非管理者 403）、公開場次/first-bus-config、名單存取、報到、遲到（推播無 token 時 notified.failed 記錄、回報本身成功）、my checkin/roster-number、checkin-log 雜湊、status（管理者正確、非管理者 403）、names、missing、public 開關、未登入 log 401。完整 SQL sqlite3 實跑列數 4/20/1/1。轉址邏輯模擬 5 案例通過。8 HTML 內嵌 script node --check 全過。
未驗證：真機 LIFF 報到流程、真 LINE 推播、GitHub Pages 實際轉址（需上傳後開舊連結測）。
