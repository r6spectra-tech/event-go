# Changelog

本專案重要變更紀錄，格式參考 [Keep a Changelog](https://keepachangelog.com/zh-TW/)。

## [Unreleased]

## [2026-12-16] Cloudflare 搬遷與功能擴充

### Added

- 活動縮圖管理頁（`admin/cover-images.html`）：管理者可新增（貼 URL 即時預覽）、修改、刪除縮圖，不用再進試算表；後端 `POST/PATCH/DELETE /api/cover-images`，不改 schema。
- 活動清單分享改版：移除頂部常駐分享列，勾選後底部出現分享列（已選 n/5，上限 5 個）。
- LINE 文字指令「阿清旅遊」：`POST /api/line/webhook` 驗證 signature，收到指令以 replyToken 回覆進行中活動 Flex 輪播（最多 5 個，含名額狀態）。需設定 runtime secret `LINE_CHANNEL_SECRET` 與 LINE 後台 webhook URL。
- 晚到訊息三列表：已報到／未報到／報名列表掛橘色「晚到 N 分」徽章與預計到達時間，只顯示最新一筆回報；報名列表 API 補最新晚到欄位。
- 上車報到方案 B：按「立即上車登記」先顯示「報到中…」，成功原位變深綠「✓ 已報到 HH:MM」加車次／項次標籤，失敗可重試，背景重送佇列保留。
- 編輯活動可修改「目前報名人數」：`activities.baseline_joined` 記錄直接加群組的人數，顯示與名額判斷皆為 baseline + 網頁報名人數（migration 0003）。
- 刪除活動功能（管理者，二次確認，連帶刪除報名／候補／付款／造訪）；新增／修改活動完成跳「已完成」視窗，附活動連結與活動列表連結及複製按鈕。
- 第二期搬遷：上車報到、乘車名單、遲到回報改走 Cloudflare API 與 D1 新表（checkin_rounds／checkins／checkin_delays／rosters，migration 0002）；GitHub Pages 舊連結自動轉址到正式站並保留參數。
- 第一期上線：Cloudflare Worker + D1 後端（28 支 API、LINE ID token 後端驗證、條件式 INSERT 防超賣、公開 API edge 快取、個人端點 no-store），前端改接同網域 `/api`，detail 維持點「查看報名情形」才查個人狀態。
- 資料搬移：試算表全量匯入 D1（活動 20、報名 10、候補 7、管理者 2、付款 3、造訪 620、主辦人預設與封面圖），LIFF endpoint 切換至正式站。

### Changed

- 系統架構由 GitHub Pages + GAS + Google Sheet 改為 Cloudflare Worker（靜態前端 + `/api`）+ D1 + LIFF；點歌維持 GAS + gviz，名單來源改讀 Cloudflare API。
- 報名人數改為即時計算（baseline + COUNT(registrations)），不再用舊計數器；舊計數器與報名表差額可由 baseline 補齊。
- 候補確認只允許已通知者且確認當下重查名額；候補逾期／取消後可重新排隊。
- 部署改為 push `main` 自動部署（Cloudflare Workers Builds）。
- 清理 GAS 時代繞過冷啟動的設計（版號 20261216-44，共刪 324 行）：活動列表／詳情／我的活動移除本機暫存先畫，改 skeleton 載入直接打 API，不再先畫舊名額或上次登入者的清單；更新按鈕冷卻 60 秒縮為 5 秒，登記情形輪詢 20 秒改 30 秒且文案改為即時更新，API 加 15 秒逾時與明確錯誤文案。報到 pending 佇列、使用者偏好暫存、detail 點「查看報名情形」與點歌 gviz 保留。

### Removed

- 公開試算表快照、gviz 核心資料讀取、`_versions` 版本比對與同步觸發等 GAS 時代機制（點歌除外）。
- 永遠回空的快照讀取死碼、「立即同步」按鈕與 ping 定時器；名單／匯款頁不再先等一輪快照才打 API。

## [2026-12-15] 搬遷評估與決策

### Added

- 完成 Cloudflare + D1 搬遷評估與第一期對照表（schema、API 對照、快取分層、資料對帳規則）。

### Decided

- detail 維持點「查看報名情形」設計，讓公開詳情可 edge 快取。
- 點歌維持 GAS + gviz，避免 Cloudflare 輪詢消耗免費額度；需要時再評估 WebSocket。
- 使用獨立 Cloudflare 帳號，與其他專案額度分開。

## [v1.0] GAS + Sheet 版

- 原系統需求與實作見 [spec-v1.md](spec-v1.md)。
