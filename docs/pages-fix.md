# event-go pages 補改（2026-12-16，ASSETS_VERSION 20261216-36）

使用者指出 pages/me.js 未改、pages 下除 song 外都要改。本包補齊 list/me/share 盤點與修正。

## 上傳清單（覆蓋 GitHub main 同路徑）
- index.html（內嵌新版 main.js + list.js + me.js）
- assets/main.js、pages/list.js、pages/me.js（原始碼保持一致）
- src/index.js（後端：/api/me/activities 新增 shared 分類，分享紀錄恢復）
- confirm.html、register.html、admin/*.html（僅 ASSETS_VERSION 跳版，清舊快取）
- pages/share.js 未改（原本就走 main.js 的 getActivityById/shareOne → /api，無 GAS/gviz 呼叫），不需上傳
- pages/song.js 與報到 GAS 不動

## 改了什麼
- me.js：移除 GitHub 快照掃描（id-map/registration-status/waitlist-status，已退場回空、快速顯示永遠失效）與公開表版本號檢查；改為本機暫存先畫 + 背景 /api/me/activities 更新。
- list.js：更新鈕改打 /api 公開列表（原走公開表 gviz _versions 版本判斷）；移除死碼 maxTimestamp。
- main.js：fetchPublicActivities 直讀 /api，不再讀 _versions；ASSETS_VERSION 35→36。
- 後端 src/index.js：me/activities category 優先序 joined > waitlisted > shared > viewed（visits action=shared），me 頁分享紀錄區塊恢復。

## 本地驗證
wrangler dev --local + 本地 D1 + ALLOW_DEV_AUTH：POST /api/visits shared 後 GET /api/me/activities 回 category:"shared"；首頁為 20261216-36；8 HTML 內嵌 script 全過 node --check；list/me/share/detail 無 GAS/gviz 呼叫殘留。
未驗證：真 LINE token/LIFF 真機渲染、分享後 me 頁實際顯示（需上傳部署後真機測）。
