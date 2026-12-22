# event-go 刪除活動＋完成提示（2026-12-16，ASSETS_VERSION 20261216-37）

使用者要求：增加刪除活動功能；新增/修改完跳出「已完成」，附活動連結跟活動列表連結。

## 上傳清單（覆蓋 GitHub main 同路徑）
- `src/index.js`（後端：新增 DELETE /api/activities/:id）
- `assets/main.js`（adminDeleteActivity、showActivityDoneModal、版號 37）
- `admin/edit-activity.html`（刪除按鈕＋修改完成 modal；內嵌新版 main.js）
- `admin/new-activity.html`（建立完成 modal；內嵌新版 main.js）
- `index.html`、`confirm.html`、`register.html`、`admin/managers.html`、`admin/visit-log.html`、`admin/waitlist.html`（內嵌 main.js 同步為現行 source＋版號 37；先前這幾頁內嵌的是 pages 補改前的 main 邏輯只跳版號，這次一併對齊）
- 本文件 `docs/delete-done.md` 可上可不上（.assetsignore 擋 docs，不公開）
- pages/*.js、song、報到 GAS 未動

## 功能一：刪除活動
- 後端 `DELETE /api/activities/:id`，與 PATCH 同路徑風格，管理者 token＋approved 驗證（非管理者 403、活動不存在 404）。
- 連帶刪除 registrations／waitlist／payments／visits 後再刪 activities（D1 batch 原子操作）。理由：registrations、waitlist 有外鍵參照 activities，不先刪會刪不掉；visits 一併刪避免孤兒列，代價是該活動閱讀/分享統計消失。回傳 `{ok,id,title,deleted:{registrations,waitlist,payments,visits,activities}}` 各表列數。
- 前端 admin 編輯頁選好活動後，表單下方有紅色「🗑 刪除這個活動」按鈕（btn-stamp）。二次 confirm：第一次顯示活動標題，有報名者時特別警告人數與連帶刪除範圍；第二次再次確認。成功 alert 顯示各表刪除列數後跳回活動列表（../index.html）；失敗在原頁顯示錯誤、不跳頁。
- 快取：後端刪除成功會 purge 同 colo 的公開列表/詳情快取（既有 purgeActivityCache）；其他 colo 最多等 s-maxage 過期（列表 60 秒、詳情 120 秒）才完全消失。

## 功能二：新增/修改完成提示
- admin 新增活動建立成功、編輯活動儲存成功後，跳 modal「✅ 已完成」＋活動標題，附兩個 LIFF 連結（與分享連結同格式）：活動連結（detail 頁帶 id）、活動列表連結。各有「複製」按鈕，複製成功按鈕變「已複製 ✓」。點連結在目前頁開啟；點 modal 外或 ✕ 關閉。
- 連結由 main.js `showActivityDoneModal(id,title)` 產生（detailUrl＋`https://liff.line.me/<LIFF_ID>`），標題用 textContent 塞入，無 HTML 注入問題。
- 失敗維持原錯誤訊息，不跳 modal；舊 unmapped 警告路徑（後端已不回 unmapped）也不跳。

## 本地驗證（真跑）
wrangler dev --local＋本地 D1（migration＋管理者種子）＋ALLOW_DEV_AUTH：
- 建立 trip901/trip902、PATCH 改標題成功（完成提示用的 id/title 即表單值）。
- trip901 報名 1、候補 1、付款 1、造訪 3 後刪除，回 deleted {registrations:1,waitlist:1,payments:1,visits:3,activities:1}；空活動刪除全 0；非管理者刪除 403；重刪與不存在 404；刪除後列表為空、detail 404。
- 本地站台首頁與 admin 兩頁 200、版號 20261216-37、edit 頁含 deleteBtn、兩頁含 showActivityDoneModal；8 個 HTML 內嵌 script 全過 node --check。
- 未驗證：真機 LIFF 點擊流程（刪除二次確認、modal 連結開啟/複製、真 LINE token），需上傳部署後真機測。
