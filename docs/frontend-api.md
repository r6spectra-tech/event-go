# event-go 前端改接 Cloudflare /api（第一期，2026-12-16）

## 上傳清單（覆蓋 GitHub main 同路徑檔案）

必上傳（單檔打包頁面，已內嵌新版 main.js；index 另內嵌新版 detail.js）：

- `index.html`（列表／詳情／分享／我的活動／點歌路由）
- `confirm.html`（候補確認）
- `register.html`（支付說明／已支付登記／匯款管理／報名名單；報到 view 未改，見下）
- `admin/edit-activity.html`、`admin/new-activity.html`、`admin/waitlist.html`、`admin/managers.html`、`admin/visit-log.html`

一併上傳（原始碼，與打包頁面保持一致，之後改版以這兩支為準）：

- `assets/main.js`
- `pages/detail.js`

不用上傳：`detail.html`／`me.html`／`share.html`（轉址殼，未改）、`pages/list.js`／`me.js`／`share.js`／`song.js`、`assets/router.js`／`style.css`（未改；list/me 的行為變化都在 main.js 呼叫層）。

上傳後 Cloudflare Workers Builds 自動部署。**LIFF endpoint 要等資料搬移完成、實測通過後再切**到 workers.dev（或自訂網域）；切換前 GitHub Pages 上若先上傳這包，頁面會打同網域 `/api` 而失敗，所以上傳時機與 LIFF 切換要一起做（或先只上傳到 Cloudflare 部署的 repo 分支驗證）。

## 改了什麼

### assets/main.js（呼叫層，函式簽名全部保留，頁面邏輯幾乎不動）

- 新增 `cfApi()`：fetch 同網域 `/api/*`，個人／管理者端點帶 `Authorization: Bearer <liff.getIDToken()>`；公開端點不帶 token，保住 edge 快取。錯誤帶 HTTP status，文案優先用後端 `{error}`，401/403/404/409/410/503 有備援文案。
- `CONFIG.LIFF_ID` 寫死（公開識別碼，原本由 GAS `config` 提供）；`loadConfig()` 不再打網路，siteUrl 以目前網域為準。開頁不再問 GAS。
- 核心功能全改 `/api`：活動列表／詳情（公開快取）、my-status、join（409 額滿文案）、waitlist、waitlist/confirm（409 未通知／額滿、410 逾期）、me/activities、visits（open/shared/confirm_open）、me/manager、manager/apply、cover-images、organizer-presets（GET/POST）、next-id、活動 POST/PATCH、registrations、waitlist（單／全）、waitlist-count、waitlist/notify、payments、payment GET/PUT、visits（管理）、managers GET/PATCH/DELETE。
- 公開活動物件不再含 `bankInfo`／`groupUrl`：需要的地方改由驗證後的 payment 查詢補上——已加入者的群組連結（detail／confirm）、register payInfo 的匯款資訊（新增 `fillPaymentInfo()`）、管理編輯頁的原值（`fetchActivities(true)`／`getActivityById(id,true)` 會逐筆補，避免存檔洗掉）。
- 公開表 gviz 退場範圍：`fetchPublicJson` 只剩點歌／報到分類（`_versions`、`song-dj`、`checkin-*`、`first-bus-config`、`rosters`）；`managers`／`id-map`／`name-map`／`payment-status`／`registration-status`／`waitlist-status` 回 null，呼叫端自動走 /api。`getMyActivitiesVersion` 回 null（me 頁每次背景取最新，不再比版本號）。
- 「立即同步所有活動」按鈕改為清本機暫存＋提示不需同步（D1 即時讀取）；`adminSync*File` 保留為 no-op。
- `adminGetVisitLog` 不指定活動時逐活動合併（後端只有單活動 visits）。
- 本地開發：localhost 且 localStorage 有 `DEV_USER_ID` 時送 `X-Dev-User-Id`（配合 wrangler dev 的 `ALLOW_DEV_AUTH`，正式環境不可設該變數）。
- `ASSETS_VERSION` 跳到 `20261216-35`，舊 localStorage 快取自動失效。

### pages/detail.js

- 定案設計落實：首屏不再背景抓個人狀態；點「查看報名情形」才呼叫 my-status，彈窗先顯示讀取中，失敗顯示錯誤＋重新讀取。名額數字以 my-status 即時值為準。
- join 回 409（剛被搶完）自動重讀報名情形切到候補流程。
- 候補 expired／cancelled 改顯示「重新加入候補名單」按鈕（後端重置 waiting；此行為修法待使用者確認）。
- 已加入的群組連結改讀 my-status 附帶的 groupUrl。

### confirm.html／register.html（minified 頁面小修）

- confirm：已加入時群組連結改讀 `window.__confirmGroupUrl`（getMyWaitlistStatus 補上）。
- register：payInfo 渲染前先 `fillPaymentInfo(activity)` 補匯款資訊。

## 沒改的部分（刻意保留 GAS／gviz）

- **點歌**：`pages/song.js` 未改；main.js 點歌區（song-log／song-dj／songs gviz、outbox、claim/release DJ、request/cancel/status）維持 GAS。接縫已改：點歌頁用到的 `getActivityById`（活動標題）與 `checkIsManager`（管理者強制釋放遙控器）現在讀 Cloudflare API；乘客名單 `fetchRosters` 仍讀公開表 rosters（第二期）。
- **第二期上車報到**：register.html 的 checkin／checkinAdmin／checkinStatus view 與 main.js checkin 區（createCheckinRound、submitCheckin、submitDelay、checkinStatus、missingRoster、saveRoster、checkin-log gviz 等）全部維持 GAS+gviz，入口保留、功能照舊運作（前提是 GAS 與公開表還活著）。因此 GAS URL 與 PUBLIC_SHEET_ID 仍出現在 main.js 與每個打包頁面裡，這是預期內的。
- **flight-liff/**：未動（死路由，之後可整包刪）。

## 已知缺口／行為差異

- 後端 my-status 不回 groupUrl，前端用 payment 查詢補（多一支驗證請求，只在已加入時）。
- `/api/me/activities` 的 category 沒有 `shared`（分享紀錄會歸到 viewed），me 頁「分享紀錄」區塊在新資料下會是空的；要恢復需後端 visits 區分 shared。
- 管理編輯頁載入時逐活動打 payment 補 bank/group，活動多時較慢（管理者低頻，可接受）；補不到時欄位留空，存檔會覆蓋——存檔前請確認欄位有值。
- 候補確認修法（只允許 notified＋重查名額）與 expired/cancelled 可重排，待使用者確認；前端已照新行為呈現。
- me 頁快速快照（id-map 等）已停用，第一次開啟等 /api 回來（無 GAS 冷啟動，應比舊版快）。

## 本地驗證（2026-12-16，真跑）

wrangler dev --local + 本地 D1（migration＋種子：管理者、capacity=1 活動、第二活動、封面、主辦人預設）+ `ALLOW_DEV_AUTH=1`，用 Node 載入新版 main.js 實打：

- 列表／詳情渲染資料正確，公開物件無 bankInfo/groupUrl。
- my-status → join 成功回 groupUrl；第二人 join 回 409「活動名額已滿，請改為加入候補名單」；waitlist 成功；未通知 confirm 回 409；管理者 notify 後 confirm 因額滿回 409「名額已滿，請聯繫主辦人」。
- me/activities、me/manager（一般人 null／管理者 approved）、admin waitlist、visit log、next-id、cover-images、organizer-presets、payment GET/PUT、recordVisit 全通。
- 8 個 HTML 內嵌 script 全過 node --check；本地站台首頁與 admin 頁可正常服務。
- 未驗證：真 LINE ID token（liff.getIDToken）與 LIFF 環境、真推播、瀏覽器實際渲染與點擊流程（detail 彈窗、register 各 view、admin 表單送出）、edge 快取命中。這些要在資料搬移後用真機測。

## 資料搬移後實測清單（使用者）

1. 上傳本包檔案到 main，等 Cloudflare 部署完成，先用 workers.dev 網址（非 LIFF）確認列表有活動。
2. LIFF endpoint 切到 workers.dev 後真機測：列表、詳情（首屏不顯示人數）、點查看報名情形、參加、候補、我的活動、分享。
3. 管理者：新增／編輯活動（確認 bank/group 原值有帶出）、候補通知（真推播）、confirm 頁加入／取消、匯款登記與管理、報名名單、閱讀記錄、管理申請審核。
4. 點歌頁與報到頁確認仍可運作（GAS 還在）。
5. 全部通過後再處理 GitHub Pages 轉址與舊連結。
