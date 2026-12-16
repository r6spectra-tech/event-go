# event-go 目前報名人數可修改（2026-12-16，ASSETS_VERSION 20261216-39）

使用者要求：編輯功能加上修改目前的報名人數，因有些人沒透過網頁直接加到群組內。

## 執行順序（重要）
1. 先在 D1 Console 執行完整單檔 SQL：`data/import-phase3-full-v1.md`（migration 0003，純 SQL 無註解，一句 ALTER TABLE 加欄位；全選複製貼上執行一次）。只執行一次，重複執行會報 duplicate column name。
2. 再上傳 zip 內檔案到 main（覆蓋同路徑）。順序反過來，新後端查 baseline_joined 欄位會報錯，公開列表也會掛。
3. 可選：想把過去活動人數一次補回舊計數器，再執行 `data/import-phase3-01-backfill-baseline-v1.md`（獨立檔，不併入 migration，要不要跑由使用者決定；建議在手動改任何活動人數之前跑，跑完過去活動 joined 恢復為舊計數器數字）。

## 上傳清單
- `src/index.js`（後端 baseline 計算與名額判斷）
- `migrations/0003_baseline_joined.sql`
- `assets/main.js`（normalizeActivity 帶 baselineJoined/registeredCount、版號 39）
- `index.html`、`confirm.html`、`register.html`、`admin/edit-activity.html`、`admin/new-activity.html`、`admin/managers.html`、`admin/visit-log.html`、`admin/waitlist.html`（內嵌 main.js 同步版號 39；edit/new 兩頁另含目前報名人數欄位）
- 本文件可選（docs 被 .assetsignore 擋，不公開）
- pages/*.js、song、報到 GAS 未動

## 設計
- `activities.baseline_joined INTEGER NOT NULL DEFAULT 0`：沒透過網頁、直接加群組的人數。
- 顯示人數 `joined = baseline_joined + COUNT(registrations)`，公開列表/詳情、my-status、管理端點一致。名額判斷（join 條件式 INSERT、候補 confirm 重查、my-status full、前端額滿顯示）全部把 baseline 算進去，不只是顯示。
- admin 編輯頁「總名額」下方新增「目前報名人數」欄位：顯示目前總人數，下方註明拆分（網頁報名 X 人、直接加群組 Y 人）。管理者直接改總人數，存檔送 `joined_total`，後端換算 `baseline = 總人數 - 網頁報名數`。
- 總人數填得比網頁報名數小：前後端都擋下（後端 400「目前報名人數不能小於網頁報名的人數」），不做 baseline 夾 0，避免把網頁報名的人算不見。負數/小數也擋（400）。
- 新增活動頁同位置有「目前報名人數（初始總人數，預設 0）」，建立時 baseline = 填的數字。
- API：活動物件帶 `joined`、`baselineJoined`、`registeredCount`。baseline 明細公開（joined 本來就公開，拆分無個資）；POST/PATCH 接受 `joined_total`/`joinedTotal`（總人數）或 `baselineJoined`/`baseline_joined`（直接設 baseline），PATCH 回傳更新後 joined/baselineJoined/registeredCount。
- 快取：改人數走既有 purgeActivityCache；其他 colo 最多等 s-maxage（列表 60 秒、詳情 120 秒）。

## 補齊 SQL（可選，獨立檔）
`data/import-phase3-01-backfill-baseline-v1.md`：依 2026-12-16 xlsx 對帳（舊 joined 計數器總和 477、registrations 表 10 列），把 10 個過去活動 baseline 設為計數器與表列數差額（trip001=40、trip002=45、trip003=40、trip004=37、trip005=89、trip006=20、trip007=40、trip008=40、trip009=40、trip010=76，合計 467），其餘活動差額 0 不寫。跑完過去活動顯示人數恢復舊計數器數字；未來活動不受影響。注意：這是覆寫 baseline，若已手動改過某活動人數再跑，會蓋掉手動值。

## 本地驗證（真跑）
wrangler dev --local＋本地 D1 套 0001~0003＋ALLOW_DEV_AUTH，22 項全 PASS：
- 建立活動 joined_total=3（capacity 5）：detail/list joined=3、baselineJoined=3、registeredCount=0。
- 網頁報名 2 人後總數 5，第 3 人 join 被擋 409（baseline 有算進名額）；my-status full=true、joinedCount=5。
- 候補通知後 confirm 被擋 409（額滿含 baseline）；管理者把總人數 5→4（baseline 3→2）後 confirm 成功，總數回 5（baseline 2＋網頁 3）。
- 總人數填小於網頁報名數（2<3）回 400 且資料不變；負數、小數回 400。
- 非管理者 PATCH/POST 回 403；直接設 baselineJoined=0 後 joined=3；新建預設 joined=0。
- 補齊 SQL 在 sqlite3 套 0001+0003 實跑：trip001 baseline=40、trip002=45 正確。
- 8 個 HTML 內嵌 script 全過 node --check，版號 39，edit/new 頁含 joined_total 欄位；本地站台 edit 頁 200。
- 未驗證：真機 LIFF 點擊編輯存檔、D1 Console 實際執行 ALTER（需使用者操作後真機測）。
