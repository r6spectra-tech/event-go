# 旅行揪團活動系統（event-go）

LINE LIFF 旅行揪團系統：活動列表／詳情、報名與候補、付款登記、管理者後台、上車報到、乘車名單、遲到回報、巴士點歌。

正式站：<https://event-go.r6spectra.workers.dev>

## 系統架構

```
LINE App（LIFF）/ 瀏覽器
   │
   ▼
Cloudflare Worker（event-go）
   ├─ 靜態前端（repo 根目錄，assets）
   ├─ /api/* 後端（src/index.js）
   │    ├─ D1 資料庫 event-go（活動、報名、候補、管理者、付款、造訪、報到、名單、遲到）
   │    ├─ LINE ID token 後端驗證
   │    └─ LINE Messaging API 推播 / webhook（文字指令「阿清旅遊」）
   └─ 點歌：維持 Google Apps Script + 公開試算表 gviz（佇列），名單改讀本系統 API
```

- 公開活動列表／詳情走 edge 快取（列表 s-maxage=60、詳情 120），不含銀行資訊、群組連結與個人狀態；個人／管理端點 `private, no-store` 並驗證 LINE ID token。
- detail 頁維持點「查看報名情形」才查個人狀態，讓公開頁可快取。
- 報名人數 = `baseline_joined`（直接加群組的人數）+ 網頁報名即時計數；報名以條件式寫入防超賣。
- GitHub Pages 舊連結會自動轉址到正式站並保留參數。

## 目錄結構

```
index.html / confirm.html / register.html   前端頁面（內嵌打包後的 JS）
admin/                                      管理者頁面（活動、候補、名單、縮圖、管理者、閱讀記錄）
assets/main.js                              共用邏輯與 API 呼叫層
pages/                                      列表、詳情、我的活動、分享、點歌模組
src/index.js                                Cloudflare Worker 後端（/api/*、LINE webhook）
migrations/                                 D1 schema（0001 第一期、0002 報到、0003 baseline）
docs/                                       文件（見下方索引；不公開部署）
wrangler.jsonc                              Worker 與 D1 binding 設定
.assetsignore                               不公開的檔案清單（src、docs、README 等）
```

## 開發與部署

- 部署：push `main` 後由 Cloudflare Workers Builds 自動部署（Deploy command `npx wrangler deploy`）。
- 本地開發：`npx wrangler dev --local`，D1 本地套用 `migrations/*.sql`；本地測試專用變數切勿設在正式環境。
- 資料庫變更：新增 `migrations/NNNN_*.sql`，並在 Cloudflare D1 Console 執行（純 SQL、無註解開頭較不易失敗）；先跑 SQL 再部署依賴新欄位的程式。
- Runtime 變數與 secrets 在 Cloudflare Worker 設定（不是 build 變數），名稱如下（值不進 repo）：
  - `LINE_CHANNEL_ACCESS_TOKEN`（secret，推播）
  - `LINE_CHANNEL_SECRET`（secret，webhook signature 驗證）
  - `LINE_LOGIN_CHANNEL_ID`（ID token 驗證）
- LINE 後台：LIFF endpoint 指向正式站；Messaging API webhook URL 為 `https://event-go.r6spectra.workers.dev/api/line/webhook` 並開啟 Use webhook。

## 文件索引

- [docs/changelog.md](docs/changelog.md)：變更紀錄
- [docs/spec-v1.md](docs/spec-v1.md)：v1.0 需求書原文（GAS + Sheet 版，歷史文件）
- [docs/baseline-joined.md](docs/baseline-joined.md)：目前報名人數（baseline）說明

## 已知限制

- 點歌仍在 GAS + gviz，舊點歌紀錄需定期封存；其餘功能皆在 Cloudflare。
- 過去活動的舊報名人數與報名表有差額，以 `baseline_joined` 補齊，編輯活動時可直接修改目前報名人數。
- 公開 API 有短時間 edge 快取，活動異動後列表／詳情最多約 1～2 分鐘完全更新。
