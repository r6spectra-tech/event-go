/* ASSETS_VERSION 說明：main.js／pages/*.js／register-page.js 一改，記得把下面
   這個常數的數字往上跳，並用 terser -c -m 重新打包進 10 個 HTML（index 另含 pages/poll.js） 的內嵌 script
   （index／confirm／register＋admin 7 頁），讓各頁內嵌版本一致、方便核對部署。 */
const ASSETS_VERSION = "20261228-210";

/* ============================================================
   設定區（2026-12-16 改接 Cloudflare 第一期 API）
   - 核心活動／報名／候補／管理者／付款／造訪：同網域 /api/*（Cloudflare Worker + D1），
     個人與管理者端點帶 Authorization: Bearer <LINE ID token>，後端驗證身分，
     不再信任前端傳的 userId（函式簽名保留 userId 參數只是相容舊頁面，不送出）。
   - GAS 只保留給點歌（song）：apiGet/apiPost 是 GAS 專用，不要再拿來做核心功能。
     公開試算表 gviz 同理，只剩點歌（song-log/song-dj/songs/_versions）在讀。
   - LIFF_ID 是公開識別碼（原本由 GAS config 提供），改寫死在前端，不再開頁問 GAS。
   ============================================================ */
const CONFIG = {
  LIFF_ID: "2008568136-hwE2jXK5",
  // GAS Web App：僅點歌使用（核心／報到已改走 /api）
  API_BASE: "https://script.google.com/macros/s/AKfycbwykjsyZB9JEQsFHDKUJfT5ki4Gh27i5jxVLaLko_zS2MLk7Uv5vSqvz5fxkPgVMPXgOw/exec",
  MAX_SHARE_ITEMS: 5,        // liff.shareTargetPicker 一次最多可帶 5 則訊息
  MAX_CAROUSEL_BUBBLES: 12,  // 單一 flex carousel 最多 12 張卡片
  OA_LINE_URL: "https://lin.ee/jTuF7zN", // LINE 官方帳號加好友連結，候補通知要靠這個才推得到
  // 公開試算表：只剩點歌（song-log/song-dj/songs/_versions）還在讀
  PUBLIC_SHEET_ID: "1QNhl-mPQOad6ZXZXysIs5QZO2H8qzKX8-QOo9bIL5Qo",
};

// 執行期設定：LIFF_ID 寫死；siteUrl 以目前網域為準（workers.dev 或之後的自訂網域都適用）
const RUNTIME = { liffId: CONFIG.LIFF_ID, siteUrl: null, rawBaseUrl: null };

async function loadConfig() {
  RUNTIME.liffId = CONFIG.LIFF_ID;
  RUNTIME.siteUrl = location.origin + location.pathname.replace(/[^/]*$/, "").replace(/admin\/$/, "");
  return { liffId: RUNTIME.liffId, siteUrl: RUNTIME.siteUrl, rawBaseUrl: null };
}

/* ============================================================
   Cloudflare /api client
   ============================================================ */
async function getIdToken() {
  // 本地開發專用：localhost 且 localStorage 有 DEV_USER_ID 時改送 X-Dev-User-Id，
  // 配合 wrangler dev --local 的 ALLOW_DEV_AUTH。正式環境網域不會走這條。
  if (["localhost", "127.0.0.1"].includes(location.hostname)) {
    try {
      const dev = localStorage.getItem("DEV_USER_ID");
      if (dev) return { devUserId: dev, devName: localStorage.getItem("DEV_DISPLAY_NAME") || "" };
    } catch (e) {}
  }
  const ok = await ensureLiff();
  if (ok && window.liff && liff.isLoggedIn && liff.isLoggedIn()) {
    const t = liff.getIDToken && liff.getIDToken();
    if (t) return { token: t };
  }
  return {};
}

const API_ERROR_TEXT = {
  401: "登入狀態已失效，請重新開啟頁面再試",
  403: "此帳號沒有權限執行這個操作",
  404: "找不到資料",
  409: "目前狀態不允許這個操作",
  410: "這筆通知已逾期",
  503: "伺服器尚未完成設定，請聯繫主辦人",
};

// cfApi(path, { method, body, auth })：auth=true 才帶 ID token（公開端點不帶，保住 edge 快取）
async function cfApi(path, opts = {}) {
  const headers = {};
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.auth) {
    const id = await getIdToken();
    if (id.token) headers["Authorization"] = "Bearer " + id.token;
    else if (id.devUserId) { headers["X-Dev-User-Id"] = id.devUserId; } // displayName 走 body，header 放中文會被瀏覽器擋
  }
  let res;
  const ctrl = new AbortController();
  const timeoutMs = opts.timeoutMs || 15000;
  const timer = setTimeout(() => ctrl.abort(), timeoutMs); // 弱網掛住時明確失敗，不無限轉圈（OCR 等長請求可調）
  try {
    res = await fetch(path, {
      method: opts.method || "GET",
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new Error(e && e.name === "AbortError"
      ? `連線逾時（${Math.round(timeoutMs / 1000)} 秒），請確認網路後再試`
      : "網路連線失敗，請稍後再試");
  } finally {
    clearTimeout(timer);
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = (json && json.error) || API_ERROR_TEXT[res.status] || `請求失敗（${res.status}）`;
    const err = new Error(msg);
    err.status = res.status;
    err.data = json || {};
    throw err;
  }
  return json;
}

/* ============================================================
   呼叫 GAS Web App（僅點歌，不要新增核心功能在這裡）
   ============================================================ */
async function apiGet(action, params = {}) {
  const qs = new URLSearchParams({ action, ...params }).toString();
  const res = await fetch(`${CONFIG.API_BASE}?${qs}`);
  const json = await res.json();
  if (json.error) throw new Error(json.error);
  return json;
}

// 用 text/plain 送 POST，避開瀏覽器對 GAS 的 CORS preflight（GAS 沒有實作 doOptions）
async function apiPost(action, data = {}) {
  const res = await fetch(CONFIG.API_BASE, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ action, ...data }),
  });
  const json = await res.json();
  if (json.error) throw new Error(json.error);
  return json;
}

/* ============================================================
   活動資料（Cloudflare /api，見 fetchActivities / getActivityById）
   ============================================================ */
/* ------------------------------------------------------------
   公開試算表（gviz/tq）：只剩點歌在讀（_versions／song-dj，
   song-log／songs 走 gvizRows）。讀不到回傳 null。
   ------------------------------------------------------------ */
// gviz 回傳的不是純 JSON，而是 google.visualization.Query.setResponse({...}); 包起來的字串
function parseGvizResponse(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("gviz 回應格式不正確");
  return JSON.parse(text.slice(start, end + 1));
}

// 讀公開試算表的「key, updatedAt, json」格式分頁，回傳 { key: 值 }。
// 讀不到、分頁不存在或是空的都回傳 null（不會把「讀不到」誤判成「沒有資料」）。
const GVIZ_TABS = ["_versions", "song-dj"]; // 公開表只剩點歌這兩個 key/json 分頁
async function fetchPublicJsonRaw(tab) {
  if (!GVIZ_TABS.includes(tab)) return null;
  if (!CONFIG.PUBLIC_SHEET_ID) return null;
  const url = `https://docs.google.com/spreadsheets/d/${CONFIG.PUBLIC_SHEET_ID}/gviz/tq` +
    `?tqx=out:json&headers=1&sheet=${encodeURIComponent(tab)}&_t=${Date.now()}`;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const data = parseGvizResponse(await res.text());
    if (data.status === "error" || !data.table) return null;
    const cols = data.table.cols.map(c => String(c.label || "").trim());
    // 分頁名稱打錯時 gviz 可能回傳別的分頁，表頭不是 key/json 就當作讀不到
    const keyCol = cols.indexOf("key"), jsonCol = cols.indexOf("json");
    if (keyCol < 0 || jsonCol < 0) return null;
    const out = {};
    let n = 0;
    (data.table.rows || []).forEach(r => {
      const k = r.c && r.c[keyCol] && r.c[keyCol].v;
      const j = r.c && r.c[jsonCol] && r.c[jsonCol].v;
      if (k == null || j == null) return;
      try {
        const val = JSON.parse(j);
        const key = String(k);
        // 同一個 key 出現兩次（兩個請求同時新增版本列）：數字取較大的那個
        if (typeof val === "number" && typeof out[key] === "number") out[key] = Math.max(out[key], val);
        else out[key] = val;
        n++;
      } catch (e) {}
    });
    return n ? out : null;
  } catch (e) {
    console.warn(`讀取公開表 ${tab} 失敗`, e);
    return null;
  }
}

/* ------------------------------------------------------------
   點歌分類版本（公開表 _versions 分頁）
   每個點歌分類各有一個最後更新時間。前端先讀這張小表，跟本機暫存記錄的版本比：
   本機的不比較舊 → 直接用本機暫存，不下載；比較舊或沒有 → 重新下載並記下新版本。
   _versions 讀不到時就照舊每次下載（不用暫存），確保不會卡在舊資料。
   ------------------------------------------------------------ */
let _publicVersionsPromise = null;
let _publicVersionsAt = 0;
const PUBLIC_VERSIONS_TTL_MS = 15000; // 同一頁 15 秒內共用同一份版本表，不重複下載

function getPublicVersions(force) {
  if (force || !_publicVersionsPromise || Date.now() - _publicVersionsAt > PUBLIC_VERSIONS_TTL_MS) {
    _publicVersionsAt = Date.now();
    _publicVersionsPromise = fetchPublicJsonRaw("_versions").catch(() => null);
  }
  return _publicVersionsPromise;
}

function readPublicCache(tab) {
  try { return JSON.parse(localStorage.getItem("pub:" + tab) || "null"); } catch (e) { return null; }
}
function writePublicCache(tab, v, data) {
  try { localStorage.setItem("pub:" + tab, JSON.stringify({ v, data, savedAt: Date.now() })); } catch (e) {}
}

// 依版本決定要不要重新下載某個分類；loader 負責真正下載（回傳 null 代表讀不到）
async function versionedPublicFetch(tab, loader) {
  const versions = await getPublicVersions();
  if (!versions) return loader(); // 版本表讀不到：照舊每次下載
  const v = Number(versions[tab] || 0);
  const cached = readPublicCache(tab);
  if (cached && cached.data != null && Number(cached.v) >= v) return cached.data;
  const data = await loader();
  if (data != null) writePublicCache(tab, v, data);
  return data;
}

async function fetchPublicJson(tab) {
  return versionedPublicFetch(tab, () => fetchPublicJsonRaw(tab));
}

// LINE userId 的 SHA-256 雜湊；checkin-log 只回雜湊代碼（不回名字），靠它對人
async function hashUserId(userId) {
  try {
    const bytes = new TextEncoder().encode("event-go:" + String(userId));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
  } catch (e) {
    return null; // 不支援就回傳 null，呼叫端自行處理
  }
}

// 活動列表：公開可快取 API。forceRefresh（管理頁）加時間戳避開 edge 快取，
 // 並在已登入時補上 bankInfo/groupUrl（公開 API 不含這兩欄，管理編輯頁需要原值，
 // 否則存檔會把匯款資訊與群組連結洗掉；來源是驗證後的 payment 查詢）。
async function mergePrivateActivityFields(list) {
  const id = await getIdToken().catch(() => ({}));
  if (!id.token && !id.devUserId) return list;
  await Promise.all(list.map(async (a) => {
    try {
      const r = await cfApi(`/api/activities/${encodeURIComponent(a.id)}/payment`, { auth: true });
      a.bankInfo = r.bankInfo || "";
      a.bankCode = r.bankCode || "";
      a.bankName = r.bankName || "";
      a.bankAccount = r.bankAccount || "";
      a.bankHolder = r.bankHolder || "";
      a.groupUrl = r.groupUrl || "";
    } catch (e) { /* 補不到就留空，編輯頁存檔前使用者看得到 */ }
  }));
  return list;
}

async function fetchActivities(forceRefresh) {
  const path = forceRefresh ? `/api/activities?_t=${Date.now()}` : "/api/activities";
  const list = (await cfApi(path)).map(normalizeActivity);
  if (forceRefresh) await mergePrivateActivityFields(list);
  return list;
}

async function getActivityById(id, forceRefresh) {
  const path = `/api/activities/${encodeURIComponent(id)}` + (forceRefresh ? `?_t=${Date.now()}` : "");
  let raw;
  try {
    raw = await cfApi(path);
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
  const a = normalizeActivity(raw);
  if (forceRefresh) await mergePrivateActivityFields([a]);
  return a;
}

function normalizeActivity(raw) {
  const capacity = Number(raw.capacity) || 0;
  const joined = Number(raw.joined) || 0;
  const baselineJoined = Number(raw.baselineJoined) || 0;
  const registeredCount = Number(raw.registeredCount) || 0;
  const days = Number(raw.days) || 0;
  const itineraryDaysRaw = Array.isArray(raw.itineraryDays) ? raw.itineraryDays : [];
  return {
    id: String(raw.id || "").trim(),
    title: raw.title || "未命名活動",
    cover: raw.cover || raw.cover_image || "",
    area: raw.area || "",
    date: raw.date || raw.date_text || "",
    eventDate: raw.eventDate || raw.event_date || "",
    price: raw.price || "",
    capacity,
    joined,
    baselineJoined,
    registeredCount,
    // 占用車位含群組搭車推估；isFull 已含自動關/手動強制開放（後端判定）
    occupiedCount: Number(raw.occupiedCount ?? joined) || 0,
    groupEstimate: raw.groupEstimate == null ? null : Number(raw.groupEstimate),
    registrationState: raw.registrationState || "open",
    isFull: raw.full !== undefined ? Boolean(raw.full)
      : (capacity > 0 && joined >= capacity),
    waitlistOpen: raw.waitlistOpen !== false,
    notes: raw.notes || "",
    // 新格式：days=幾天，itineraryDays=每天的結構化行程（已逐行解析好文字/連結）
    // itineraryDaysRaw=每天的原始文字（給編輯頁的 textarea 用）
    days,
    itineraryDays: days > 0
      ? itineraryDaysRaw.slice(0, days).map((text, i) => ({
          dayNumber: i + 1,
          lines: parseItineraryDayText(text),
        }))
      : [],
    itineraryDaysRaw: itineraryDaysRaw.slice(0, MAX_ITINERARY_DAYS),
    // 舊格式：沒有 days 的活動，行程還是用 || 分隔單一欄位，給還沒轉換的舊資料用
    itinerary: parseItinerary(raw.itinerary),
    itineraryRaw: raw.itinerary || "",
    youtubeItems: parseLabeledLines(raw.youtubeLinks || raw.youtube_links),
    youtubeLinksRaw: raw.youtubeLinks || raw.youtube_links || "",
    mapItems: parseLabeledLines(raw.mapLinks || raw.map_links),
    mapLinksRaw: raw.mapLinks || raw.map_links || "",
    organizerName: raw.organizerName || raw.organizer_name || "主辦人",
    organizerLineUrl: raw.organizerLineUrl || raw.organizer_line_url || "",
    groupUrl: raw.groupUrl || raw.group_url || "",
    bankInfo: raw.bankInfo || raw.bank_info || "",
    bankCode: raw.bankCode || raw.bank_code || "",
    bankName: raw.bankName || raw.bank_name || "",
    bankAccount: raw.bankAccount || raw.bank_account || "",
    bankHolder: raw.bankHolder || raw.bank_holder || "",
    originalText: raw.originalText || raw.original_text || "",
  };
}

const MAX_ITINERARY_DAYS = 10;

// 行程：舊格式用 || 分隔每一天（只給還沒轉換的舊活動用）
function parseItinerary(text) {
  return String(text || "")
    .split("||")
    .map(s => s.trim())
    .filter(Boolean);
}

// 判斷一整行文字是不是純 YouTube / Google Map 連結（沒有「文字|」開頭）
const YOUTUBE_URL_RE = /^(https?:\/\/)?(www\.)?(youtube\.com|youtu\.be)\//i;
const GMAP_URL_RE = /^(https?:\/\/)?(www\.)?(maps\.google\.|maps\.app\.goo\.gl|google\.com\/maps|goo\.gl\/maps)/i;
const IG_URL_RE = /^(https?:\/\/)?(www\.)?(instagram\.com)\//i;
const AMAP_URL_RE = /^(https?:\/\/)?(maps\.apple\.com|maps\.apple\.co|maps\.apple)\//i;
const THREADS_URL_RE = /^(https?:\/\/)?(www\.)?(threads\.(com|net))\//i;
const FB_URL_RE = /^(https?:\/\/)?(www\.|m\.)?(facebook\.com|fb\.com|fb\.watch)\//i;

// 行程逐行解析：不管整行格式長怎樣，都直接找這一行裡有沒有網址，找到就抓出來當連結，
// 其餘文字（含 | 或 ｜ 這種分隔符號）自動當標籤，比要求「整行必須剛好是網址」更不容易失敗
// （例如從地圖 App 分享貼過來，網址前後常會帶看不見的字元，或用了全形｜）。
// 只有整行「開頭」是嚴格的 HH:MM 格式後面接 | 才當作時間前綴，例如 "10:00|集合出發"；
// 其他 | 的用法（文字|網址）完全不受影響，兩種可以疊加在同一行，例如
// "10:00|集合出發|https://maps.app.goo.gl/xxx" 一樣先抓時間，剩下的文字再照舊解析。
function extractTimePrefix(line) {
  // v262 結束時間／跳過（A 方案）：14:30~15:30|名稱（實際到達~離開，顯示短豎線連接）；
  // [跳過]14:30|名稱（原時間保留供編輯，顯示只寫「跳過」）；[跳過]名稱（無原時間也可）。
  let skipped = false;
  let s = line;
  const sk = s.match(/^\[跳過\]\s*(.*)$/);
  if (sk) { skipped = true; s = sk[1]; }
  const m = s.match(/^([01]?\d|2[0-3]):([0-5]\d)(?:\s*[~～\-–]\s*([01]?\d|2[0-3]):([0-5]\d))?[|｜]\s*(.*)$/);
  if (!m) return { time: null, endTime: null, skipped, rest: s };
  return {
    time: `${m[1].padStart(2, "0")}:${m[2]}`,
    endTime: m[3] ? `${m[3].padStart(2, "0")}:${m[4]}` : null,
    skipped, rest: m[5],
  };
}

function parseItineraryLine(rawLine) {
  const trimmed = rawLine.trim();
  if (!trimmed) return null;
  const { time, endTime, skipped, rest } = extractTimePrefix(trimmed);
  const line = rest.trim();
  if (!line) return time ? { type: "text", text: "", time, endTime, skipped } : null;

  const urlRe = /(https?:\/\/[^\s|｜()（）<>\"']+)/gi;
  const matches = [...line.matchAll(urlRe)];
  if (matches.length === 0) return { type: "text", text: line, time, endTime, skipped };

  // 同一行可能同時有 Google Map／Apple Map／IG 好幾個網址，全部都要各自抓出來、
  // 各自判斷平台，不能只抓第一個——用位置切開整行，文字段落跟每個網址段落依序保留下來
  const segments = [];
  let lastIndex = 0;
  matches.forEach(m => {
    const url = m[1];
    const idx = m.index;
    const textBefore = line.slice(lastIndex, idx).replace(/[|｜]\s*$/, "");
    if (textBefore.trim()) segments.push({ kind: "text", text: textBefore.trim() });
    segments.push({
      kind: "link", url,
      isYoutube: YOUTUBE_URL_RE.test(url),
      isMap: GMAP_URL_RE.test(url),
      isInstagram: IG_URL_RE.test(url),
      isAppleMap: AMAP_URL_RE.test(url),
      isThreads: THREADS_URL_RE.test(url),
      isFacebook: FB_URL_RE.test(url),
    });
    lastIndex = idx + url.length;
  });
  const tail = line.slice(lastIndex).replace(/^[|｜]\s*/, "").trim();
  if (tail) segments.push({ kind: "text", text: tail });

  return { type: "link", segments, time, endTime, skipped };
}

function parseItineraryDayText(text) {
  return String(text || "")
    .split("\n")
    .map(parseItineraryLine)
    .filter(Boolean);
}

// YouTube / Google Map 多行欄位，每行格式：說明文字 網址（順序不拘、中間空白不拘）
// 用正規表示式抓網址，其餘文字當作說明，這樣說明文字裡有空白也不會壞掉。
function parseLabeledLines(text) {
  return String(text || "")
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const m = line.match(/(https?:\/\/[^\s|｜()（）<>\"']+)/);
      const url = m ? m[1] : "";
      const label = url ? line.replace(url, "").trim() : line;
      return { label: label || "查看", url };
    })
    .filter(item => item.url);
}

function extractYoutubeId(url) {
  const m = url.match(/(?:youtu\.be\/|v=|\/embed\/)([A-Za-z0-9_-]{6,})/);
  return m ? m[1] : "";
}

/* ============================================================
   LIFF：開頁一律先登入，取得 LINE userId
   ============================================================ */
let liffReady = false;
let liffInitPromise = null;
let liffLastError = null;

async function ensureLiff() {
  if (!window.liff) { liffLastError = "找不到 LIFF SDK（window.liff 未定義，可能是 SDK 載入失敗）"; return false; }
  if (liffReady) return true;
  if (!liffInitPromise) {
    liffInitPromise = (async () => {
      if (!RUNTIME.liffId) await loadConfig();
      await liff.init({ liffId: RUNTIME.liffId });
      liffReady = true;
    })();
  }
  try {
    await liffInitPromise;
    return true;
  } catch (e) {
    console.error("LIFF init failed", e);
    liffLastError = (e && e.message) ? e.message : String(e);
    liffInitPromise = null; // 讓之後還能重試
    return false;
  }
}

// 強制登入，回傳 { userId, displayName }
async function requireLogin() {
  const ok = await ensureLiff();
  if (!ok) throw new Error(`此環境不支援 LIFF（${liffLastError || "原因不明"}）`);
  if (!liff.isLoggedIn()) {
    liff.login({ redirectUri: location.href });
    // login 會導頁，之後這行不會被執行到
    await new Promise(() => {});
  }
  try {
    const profile = await liff.getProfile();
    return { userId: profile.userId, displayName: profile.displayName };
  } catch (e) {
    // liff.isLoggedIn() 只檢查「有沒有存 token」，不保證 token 沒過期。
    // token 過期時 getProfile() 會丟錯（例如 "The access token expired"），
    // 這種情況強制登出再重新登入一次，而不是直接判定失敗。
    console.warn("getProfile 失敗（可能是 token 過期），嘗試重新登入", e);
    liff.logout();
    liff.login({ redirectUri: location.href });
    await new Promise(() => {}); // login 會導頁，之後這行不會被執行到
  }
}

// LIFF 開啟來源：getContext() 自 2023 起只回 type（group/utou/room/external），
// 不再給 groupId。群組綁定改走 bot webhook 記錄 + 後端 API 查核；
// 這裡只拿 type 記錄分享 token 點擊是從哪種聊天室點開的。
// 本地開發：localhost 且 localStorage 有 DEV_CONTEXT_TYPE 時當作該來源開啟。
async function getLiffContextType() {
  if (["localhost", "127.0.0.1"].includes(location.hostname)) {
    try {
      const dev = localStorage.getItem("DEV_CONTEXT_TYPE");
      if (dev) return dev;
    } catch (e) {}
  }
  const ok = await ensureLiff();
  if (!ok || !window.liff || !liff.getContext) return "none";
  try {
    const ctx = liff.getContext();
    if (ctx && ["group", "room", "utou", "external"].includes(ctx.type)) return ctx.type;
  } catch (e) {}
  return "none";
}

// 分享 token：只有管理者/已核准車長分享時後端才發行（purpose manager_share*，
// 活動結束失效、可撤銷），寫進 Flex 按鈕 LIFF URL 的 st 參數；點開管理者卡
// 即把點擊者綁為活動成員。非管理者分享不帶 token，卡片照常、點開不綁定。
// 發行失敗（例如 SQL 未跑）就無 token 分享，不擋分享流程。
async function issueShareToken(activityId, pollId, purpose) {
  try {
    const r = await cfApi("/api/share-tokens", {
      method: "POST", auth: true, body: { activityId, pollId, purpose },
    });
    return r.token || "";
  } catch (e) {
    console.warn("分享 token 發行失敗，無 token 分享", e);
    return "";
  }
}
async function recordShareTokenClick() {
  try {
    const token = getRealQueryParams().get("st");
    if (!token) return;
    const contextType = await getLiffContextType();
    await cfApi("/api/share-tokens/click", {
      method: "POST", auth: true, body: { token, contextType },
    });
  } catch (e) {
    console.warn("分享 token 點擊記錄略過", e);
  }
}
// 群組成員查核標籤：群組成員/點卡綁定不顯示（常態），只標示非群組與未知，名單較乾淨
function groupCheckBadgeHtml(check, source) {
  const base = "font-size:.68rem;font-weight:700;border-radius:999px;padding:1px 7px;margin-left:6px;vertical-align:middle;white-space:nowrap;";
  if (check === "member" || source === "group" || source === "token_click") return "";
  if (check === "nonmember") return `<span style="${base}background:rgba(216,87,42,.10);color:#D8572A;border:1px solid rgba(216,87,42,.4);">非群組</span>`;
  if (check === "unknown") return `<span style="${base}background:#eee;color:#888;border:1px solid #ccc;">群組未知</span>`;
  return "";
}

// LINE 名稱過長截斷：寬字元（中日韓/emoji）算 2、半形算 1，上限寬度 12（約 6 個中文字），超過加 ...
// 完整名稱放 title，長按/滑鼠停留可看；名單列不被長名稱撐版換行
function shortNameHtml(name) {
  const full = String(name == null ? "" : name);
  const graphemes = (typeof Intl !== "undefined" && Intl.Segmenter)
    ? [...new Intl.Segmenter("zh-Hant", { granularity: "grapheme" }).segment(full)].map((x) => x.segment)
    : Array.from(full);
  const widthOf = (g) => {
    const cp = g.codePointAt(0) || 0;
    return (cp >= 0x1100 && (cp <= 0x115F || cp === 0x2329 || cp === 0x232A ||
      (cp >= 0x2E80 && cp <= 0xA4CF && cp !== 0x303F) ||
      (cp >= 0xAC00 && cp <= 0xD7A3) || (cp >= 0xF900 && cp <= 0xFAFF) ||
      (cp >= 0xFE10 && cp <= 0xFE19) || (cp >= 0xFE30 && cp <= 0xFE6F) ||
      (cp >= 0xFF00 && cp <= 0xFF60) || (cp >= 0xFFE0 && cp <= 0xFFE6) ||
      (cp >= 0x1F300 && cp <= 0x1FAFF) || (cp >= 0x20000 && cp <= 0x3FFFD))) ? 2 : 1;
  };
  let width = 0, out = "";
  for (const g of graphemes) {
    const w = widthOf(g);
    if (width + w > 12) return `<span title="${escHtml(full)}" style="white-space:nowrap;">${escHtml(out)}...</span>`;
    width += w; out += g;
  }
  return escHtml(full);
}

// 成員來源標籤：group=bot 查核群組成員、token_click=點管理者分享卡綁定
function memberSourceBadgeHtml(source) {
  const base = "font-size:.68rem;font-weight:700;border-radius:999px;padding:1px 7px;margin-left:6px;vertical-align:middle;white-space:nowrap;";
  if (source === "group") return `<span style="${base}background:rgba(47,122,114,.14);color:#2F7A72;border:1px solid rgba(47,122,114,.45);">群組成員</span>`;
  if (source === "token_click") return `<span style="${base}background:rgba(23,35,61,.08);color:#17233D;border:1px solid rgba(23,35,61,.35);">點卡綁定</span>`;
  return "";
}

/* ============================================================
   Flex Message 產生器（分享用）
   ============================================================ */
function detailUrl(activity, referrer, token) {
  let url = `https://liff.line.me/${RUNTIME.liffId}/index.html?page=detail&id=${encodeURIComponent(activity.id)}`;
  if (token) url += `&st=${encodeURIComponent(token)}`;
  if (referrer && referrer.userId) {
    url += `&refId=${encodeURIComponent(referrer.userId)}&refName=${encodeURIComponent(referrer.displayName || "")}`;
  }
  return url;
}

// 注意：flex 訊息一旦送出，文字內容無法再更改，所以這裡只放「活動人數」這種固定資訊，
// 不放「目前已報名 X 人」這種會隨時間變動、送出後就會過時的內容。
// footer 只放「活動詳情」一個按鈕，分享要到 LIFF 頁面（detail.html / share.html）裡進行，
// 不在 flex 訊息本身放分享按鈕。
// referrer（分享者的 {userId, displayName}）會被embed進連結，對方點開時可以回頭記錄「是誰分享的」。
// ---- Flex 欄位清理：任何一個欄位不合 LINE 規格，分享視窗就會整個空白或失敗 ----
function flexText(v, fallback, max) {
  let t = String(v == null ? "" : v).replace(/\s+/g, " ").trim();
  if (!t) t = fallback || "";
  return max && t.length > max ? t.slice(0, max - 1) + "…" : t;
}
// 圖片網址：去掉前後空白/換行、中文或空白要編碼、只接受 https、長度上限 2000；不合格回傳 ""
function flexImageUrl(v) {
  let u = String(v || "").trim();
  if (!/^https:\/\//i.test(u)) return "";
  try { u = encodeURI(decodeURI(u)); } catch (e) { try { u = encodeURI(u); } catch (e2) { return ""; } }
  return u.length <= 2000 ? u : "";
}

function buildBubble(activity, referrer, token) {
  const title = flexText(activity.title, "旅行活動", 200);
  const sub = [flexText(activity.area), flexText(activity.date)].filter(Boolean).join("｜");
  const price = flexText(activity.price);
  const capacity = Number(activity.capacity) || 0;
  const cover = flexImageUrl(activity.cover);
  let uri = detailUrl(activity, referrer, token);
  if (uri.length > 1000) uri = detailUrl(activity, null, token); // 連結太長（分享者名稱很長）就不附分享者資訊，token 保留
  const bubble = {
    type: "bubble",
    body: {
      type: "box",
      layout: "vertical",
      spacing: "sm",
      contents: [
        { type: "text", text: title, weight: "bold", size: "lg", wrap: true },
        sub ? { type: "text", text: sub, size: "sm", color: "#8a8a8a", wrap: true } : null,
        price ? { type: "text", text: `NT$ ${price}`, size: "md", color: "#2F7A72", weight: "bold" } : null,
        capacity > 0 ? { type: "text", text: `活動人數：${capacity} 人`, size: "xs", color: "#666666", margin: "md" } : null,
      ].filter(Boolean),
    },
    footer: {
      type: "box",
      layout: "vertical",
      contents: [
        { type: "button", style: "primary", color: "#17233D", height: "sm",
          action: { type: "uri", label: "活動詳情", uri } },
      ],
    },
  };
  if (cover) bubble.hero = { type: "image", url: cover, size: "full", aspectRatio: "20:13", aspectMode: "cover" };
  return bubble;
}

// 分享前，如果目前已經是 LINE 登入狀態，就順手拿當下的 profile 當作分享者資訊（拿不到就不附加，不強制登入）
async function getCurrentProfileIfAvailable() {
  try {
    if (window.liff && liff.isLoggedIn && liff.isLoggedIn()) {
      return await liff.getProfile();
    }
  } catch (e) { /* 拿不到就算了，不影響分享 */ }
  return null;
}

/* ============================================================
   LIFF 分享
   ============================================================ */
// 分享「整個網站」用的通用 flex（首頁標題點擊觸發），不綁定任何單一活動
async function shareApp(title, subtitle) {
  const ok = await ensureLiff();
  if (ok && reopenInLiffIfNeeded("")) return;
  if (!ok || !liff.isApiAvailable("shareTargetPicker")) {
    alert("目前環境不支援 LINE 分享，改為複製連結。");
    copyLink(`https://liff.line.me/${RUNTIME.liffId}`);
    return;
  }
  const bubble = {
    type: "bubble",
    body: {
      type: "box",
      layout: "vertical",
      spacing: "md",
      contents: [
        { type: "text", text: title, weight: "bold", size: "xl", wrap: true },
        { type: "text", text: subtitle, size: "sm", color: "#8a8a8a", wrap: true, margin: "md" },
      ],
    },
    footer: {
      type: "box",
      layout: "vertical",
      contents: [
        { type: "button", style: "primary", color: "#17233D",
          action: { type: "uri", label: "查看所有活動", uri: `https://liff.line.me/${RUNTIME.liffId}` } },
      ],
    },
  };
  try {
    await liff.shareTargetPicker([{ type: "flex", altText: title, contents: bubble }]);
  } catch (e) { reportShareError(e); }
}

// LINE 的分享視窗（shareTargetPicker）只有在「LIFF 環境」裡才能正常開啟。
// 頁面若是用一般連結開的（例如另開新視窗、或從 LINE 內建瀏覽器直接開 GitHub Pages 網址），
// 雖然也在 LINE 裡，但不是 LIFF，分享視窗就會一片空白。
// 偵測到這種情況，就改用 liff.line.me 網址重新開啟頁面，讓它回到 LIFF 環境再分享。
function reopenInLiffIfNeeded(path) {
  try {
    const inLineApp = /\bLine\//i.test(navigator.userAgent || "");
    if (inLineApp && window.liff && liff.isInClient && !liff.isInClient() && RUNTIME.liffId) {
      alert("目前頁面不在 LINE 分享環境中，將重新開啟頁面，請再按一次分享。");
      location.href = `https://liff.line.me/${RUNTIME.liffId}/${path}`;
      return true;
    }
  } catch (e) { /* 判斷失敗就照原本流程分享 */ }
  return false;
}

async function shareOne(activity) {
  const ok = await ensureLiff();
  if (ok && reopenInLiffIfNeeded(`index.html?page=share&id=${encodeURIComponent(activity.id)}`)) return;
  if (!ok || !liff.isApiAvailable("shareTargetPicker")) {
    alert("目前環境不支援 LINE 分享，改為複製連結。");
    copyLink(detailUrl(activity));
    return;
  }
  const referrer = await getCurrentProfileIfAvailable();
  const token = await issueShareToken(activity.id, null, "activity_detail");
  try {
    await liff.shareTargetPicker([
      { type: "flex", altText: flexText(`【推薦行程】${flexText(activity.title, "旅行活動")}`, "", 400), contents: buildBubble(activity, referrer, token) },
    ]);
    if (referrer) recordShare(activity.id, referrer.userId, referrer.displayName);
  } catch (e) { reportShareError(e); }
}

// 選 2~5 個活動一起分享：包成「一則」flex 訊息、裡面是可以左右滑動的 carousel，
// 而不是送出好幾則各自獨立的訊息。
// 分享原文卡（/行程 卡底部「分享給 LINE 好友」）：向後端取同一張 Flex 再 shareTargetPicker
async function shareOriginalCard(activity) {
  const ok = await ensureLiff();
  if (ok && reopenInLiffIfNeeded(`index.html?page=share&id=${encodeURIComponent(activity.id)}&card=original`)) return;
  if (!ok || !liff.isApiAvailable("shareTargetPicker")) {
    alert("目前環境不支援 LINE 分享，改為複製連結。");
    copyLink(detailUrl(activity));
    return;
  }
  try {
    const r = await cfApi(`/api/activities/${encodeURIComponent(activity.id)}/original-card`);
    await liff.shareTargetPicker([{ type: "flex", altText: r.altText || activity.title, contents: r.flex }]);
  } catch (e) { reportShareError(e); }
}

async function shareMany(activities) {
  const list = activities.slice(0, CONFIG.MAX_SHARE_ITEMS);
  if (list.length < 2) {
    alert("請至少選擇 2 個活動再一起分享");
    return;
  }
  const ok = await ensureLiff();
  if (ok && reopenInLiffIfNeeded("")) return;
  if (!ok || !liff.isApiAvailable("shareTargetPicker")) {
    alert("目前環境不支援 LINE 分享。");
    return;
  }
  const referrer = await getCurrentProfileIfAvailable();
  const tokens = await Promise.all(list.map(a => issueShareToken(a.id, null, "activity_detail")));
  const carousel = { type: "carousel", contents: list.map((a, i) => buildBubble(a, referrer, tokens[i])) };
  const dateList = list.map(a => a.date).filter(Boolean).join("、");
  const altText = dateList ? `【推薦行程】${dateList}` : `【推薦行程】共 ${list.length} 個活動`;
  try {
    await liff.shareTargetPicker([
      { type: "flex", altText: flexText(altText, "", 400), contents: carousel },
    ]);
    if (referrer) list.forEach(a => recordShare(a.id, referrer.userId, referrer.displayName));
  } catch (e) { reportShareError(e); }
}

// 分享失敗時顯示原因（原本只寫在 console，手機上看不到，畫面就像空白沒反應）
function reportShareError(e) {
  console.error(e);
  const code = e && e.code ? `[${e.code}] ` : "";
  alert("分享失敗：" + code + ((e && e.message) || String(e)));
}

function copyLink(url) {
  navigator.clipboard?.writeText(url).then(
    () => alert("已複製連結：\n" + url),
    () => prompt("請手動複製連結：", url)
  );
}

// admin 新增/修改活動存檔成功後跳「已完成」提示，附活動連結與活動列表連結
// （皆 LIFF 連結，與分享連結同格式），連結可點、可複製。
function showActivityDoneModal(activityId, title) {
  document.getElementById("activityDoneModal")?.remove();
  const detail = detailUrl({ id: activityId });
  const list = `https://liff.line.me/${RUNTIME.liffId}`;
  const overlay = document.createElement("div");
  overlay.id = "activityDoneModal";
  overlay.className = "modal-overlay";
  const card = document.createElement("div");
  card.className = "modal-card";
  card.style.position = "relative";
  card.style.textAlign = "left";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "modal-close";
  closeBtn.textContent = "✕";
  closeBtn.addEventListener("click", () => overlay.remove());
  const heading = document.createElement("p");
  heading.className = "big";
  heading.textContent = "✅ 已完成";
  const sub = document.createElement("p");
  sub.className = "join-note";
  sub.textContent = title ? `「${title}」已儲存。` : "活動已儲存。";
  card.append(closeBtn, heading, sub);
  const addLinkRow = (label, url) => {
    const row = document.createElement("div");
    row.style.marginTop = "12px";
    const a = document.createElement("a");
    a.className = "btn btn-primary btn-block";
    a.href = url;
    a.textContent = label;
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn btn-ghost btn-block";
    copyBtn.style.marginTop = "6px";
    copyBtn.textContent = `複製${label}`;
    copyBtn.addEventListener("click", () => {
      navigator.clipboard?.writeText(url).then(
        () => { copyBtn.textContent = "已複製 ✓"; },
        () => prompt("請手動複製連結：", url)
      );
    });
    row.append(a, copyBtn);
    card.appendChild(row);
  };
  addLinkRow("活動連結", detail);
  addLinkRow("活動列表連結", list);
  overlay.appendChild(card);
  overlay.addEventListener("click", e => { if (e.target === overlay) overlay.remove(); });
  document.body.appendChild(overlay);
}

/* ============================================================
   候補名單（一般使用者）
   ============================================================ */
async function joinWaitlist(activityId) {
  const { displayName } = await requireLogin();
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/waitlist`,
    { method: "POST", auth: true, body: { displayName } });
}

// confirm.html 用：候補者收到通知後回覆 加入 / 取消
// 後端只允許 notified 確認且重查名額：409 名額已滿、410 通知逾期，文案由後端回傳
async function confirmWaitlistDecision(activityId, decision) {
  const { displayName } = await requireLogin();
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/waitlist/confirm`,
    { method: "POST", auth: true, body: { decision, displayName } });
}

async function recordConfirmOpen(activityId) {
  try {
    const { displayName } = await requireLogin();
    return await cfApi("/api/visits", { method: "POST", auth: true,
      body: { activityId, action: "confirm_open", displayName } });
  } catch (e) {
    console.warn("recordConfirmOpen 略過", e);
  }
}

// confirm.html 用：回傳 { status } 相容舊形狀；已加入時順便把群組連結放進
// window.__confirmGroupUrl（公開活動物件不再含 groupUrl）
async function getMyWaitlistStatus(activityId) {
  await requireLogin();
  const st = await cfApi(`/api/activities/${encodeURIComponent(activityId)}/my-status`, { auth: true });
  if (st.joined) {
    try {
      const r = await cfApi(`/api/activities/${encodeURIComponent(activityId)}/payment`, { auth: true });
      window.__confirmGroupUrl = r.groupUrl || "";
    } catch (e) {}
  }
  return { status: st.joined ? "joined" : st.waitlistStatus };
}

// detail 用：點「查看報名情形」才呼叫。回傳 my-status 並在已加入時附 groupUrl
async function getMyActivityStatus(activityId) {
  await requireLogin();
  const st = await cfApi(`/api/activities/${encodeURIComponent(activityId)}/my-status`, { auth: true });
  if (st.joined) {
    try {
      const r = await cfApi(`/api/activities/${encodeURIComponent(activityId)}/payment`, { auth: true });
      st.groupUrl = r.groupUrl || "";
    } catch (e) {}
  }
  return st;
}

// me.html（個人頁面）用
async function getMyActivities() {
  await requireLogin();
  return cfApi("/api/me/activities", { auth: true });
}

/* ============================================================
   詳情頁：進站記錄 / 直接參加 / 輔助資料
   ============================================================ */
async function recordVisit(activityId, referrer) {
  try {
    const { displayName } = await requireLogin();
    const body = { activityId, action: "open", displayName };
    if (referrer && referrer.refUserId) {
      body.refUserId = referrer.refUserId;
      body.refDisplayName = referrer.refDisplayName || "";
    }
    return await cfApi("/api/visits", { method: "POST", auth: true, body });
  } catch (e) {
    console.warn("recordVisit 略過（未登入或環境不支援）", e);
  }
}

// 閱讀記錄：打開當日行程頁（detail=第N天）/ 打開調查（detail=調查名稱），細節存 ref_display_name
async function recordPageOpen(activityId, action, detail) {
  if (!activityId) return;
  try {
    const { displayName } = await requireLogin();
    return await cfApi("/api/visits", { method: "POST", auth: true,
      body: { activityId, action, displayName, refDisplayName: detail || "" } });
  } catch (e) {
    console.warn("recordPageOpen 略過", e);
  }
}

async function recordShare(activityId, userId, displayName) {
  try {
    return await cfApi("/api/visits", { method: "POST", auth: true,
      body: { activityId, action: "shared", displayName } });
  } catch (e) {
    console.warn("recordShare 失敗", e);
  }
}

async function joinActivity(activityId) {
  const { displayName } = await requireLogin();
  // 409 = 名額已滿（後端條件式 INSERT 防超賣），錯誤文案直接顯示給使用者
  // 群組成員標記由後端以 LINE API 查核綁定群組，前端不送 groupId
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/join`,
    { method: "POST", auth: true, body: { displayName } });
}

async function fetchNextActivityId() {
  const res = await cfApi("/api/activities/next-id", { auth: true });
  return res.id;
}

async function fetchCoverImages() {
  // 加時間戳避開 edge 快取（s-maxage=60），縮圖增刪修後選圖處即時看到
  return cfApi("/api/cover-images?t=" + Date.now());
}

async function adminAddCoverImage(url) {
  return cfApi("/api/cover-images", { method: "POST", auth: true, body: { url } });
}

async function adminUpdateCoverImage(oldUrl, newUrl) {
  return cfApi("/api/cover-images", { method: "PATCH", auth: true, body: { oldUrl, newUrl } });
}

async function adminDeleteCoverImage(url) {
  return cfApi("/api/cover-images", { method: "DELETE", auth: true, body: { url } });
}


/* ============================================================
   活動調查（poll）：detail 摘要卡 → ?page=poll 清單頁
   +N = 含自己共 N 人；分享卡點開直接進清單頁，未報名活動也可 +1（需登入）
   ============================================================ */
function escHtml(v) {
  return String(v == null ? "" : v).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
const POLL_STATUS_LABEL = { open: "調查中", ended: "已結束調查", booked: "已訂位" };
function pollStatusLabel(status) { return POLL_STATUS_LABEL[status] || "調查中"; }
// 連結自動辨識：IG／Threads／Facebook／YouTube／Google Map／Apple Map，其他 🔗
function pollLinkKind(url) {
  const u = String(url || "");
  if (/instagram\.com/i.test(u)) return { icon: "📷", label: "Instagram" };
  if (/(^|\.)threads\.(com|net)(\/|$)/i.test(u.replace(/^https?:\/\//i, ""))) return { icon: "🧵", label: "脆" };
  if (/(^|\.)(facebook\.com|fb\.com|fb\.watch)(\/|$)/i.test(u.replace(/^https?:\/\//i, ""))) return { icon: "📘", label: "FB" };
  if (/youtube\.com|youtu\.be/i.test(u)) return { icon: "▶️", label: "YouTube" };
  if (/maps\.app\.goo\.gl|google\.[^/]+\/maps|maps\.google\./i.test(u)) return { icon: "📍", label: "Google Map" };
  if (/maps\.apple\.com/i.test(u)) return { icon: "🗺️", label: "Apple Map" };
  return { icon: "🔗", label: "連結" };
}
function pollUrl(poll, bind, token) {
  return `https://liff.line.me/${RUNTIME.liffId}/index.html?page=poll&pollId=${encodeURIComponent(poll.id)}&activityId=${encodeURIComponent(poll.activityId)}${bind ? "&bind=1" : ""}${token ? `&st=${encodeURIComponent(token)}` : ""}`;
}
// 群組綁定：bot 進群後 webhook 記錄群組，管理者/車長從清單選一個綁到活動
async function fetchGroupBinding(activityId) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/group-binding`, { auth: true });
}
async function fetchGroupLog(refresh) {
  // refresh=true 時後端強制重查群組名稱/人數（略過 10 分鐘快取）
  return cfApi(`/api/admin/group-log${refresh ? "?refresh=1" : ""}`, { auth: true, timeoutMs: 60000 });
}
// 瘦身版：清單頁先只載概要，展開群組才載該群組明細
async function fetchGroupLogSummary(refresh) {
  return cfApi(`/api/admin/group-log?summary=1${refresh ? "&refresh=1" : ""}`, { auth: true, timeoutMs: 60000 });
}
async function fetchGroupLogDetail(groupId, activityId) {
  const q = groupId ? `groupId=${encodeURIComponent(groupId)}`
    : `activityId=${encodeURIComponent(activityId || "")}`;
  return cfApi(`/api/admin/group-log?${q}`, { auth: true, timeoutMs: 60000 });
}
async function fetchAiLog(feature, status) {
  const q = new URLSearchParams();
  if (feature) q.set("feature", feature);
  if (status) q.set("status", status);
  const qs = q.toString();
  return cfApi(`/api/admin/ai-log${qs ? "?" + qs : ""}`, { auth: true });
}
// /行程 列表黃底區塊高度等級 1-10（v208，管理者後台調整，存 D1）
async function fetchSummaryLevel() {
  return cfApi("/api/admin/itinerary-summary-level", { auth: true });
}
async function saveSummaryLevel(level) {
  return cfApi("/api/admin/itinerary-summary-level",
    { method: "PUT", auth: true, body: { level } });
}
async function refreshGroupLogNames() {
  return cfApi("/api/admin/group-log/refresh-names", { method: "POST", auth: true, timeoutMs: 120000, body: {} });
}
// Telegram 通知設定（彩虹出任務）：查設定狀態/最近聊天 chat_id、送測試通知
async function fetchTelegramStatus() {
  return cfApi("/api/admin/telegram", { auth: true });
}
async function fetchDiscordCode(activityId) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/discord-code`, { method: "POST", auth: true, body: {} });
}
async function discordSetup() {
  return cfApi("/api/admin/discord-setup", { method: "POST", auth: true, body: {} });
}
async function sendTelegramTest() {
  return cfApi("/api/admin/telegram/test", { method: "POST", auth: true, body: {} });
}
async function createTelegramLinkCode() {
  return cfApi("/api/admin/telegram/link-code", { method: "POST", auth: true, body: {} });
}
async function removeTelegramBinding(userId) {
  return cfApi(`/api/admin/telegram/binding/${encodeURIComponent(userId)}`,
    { method: "DELETE", auth: true, body: {} });
}
async function removeBoundMember(activityId, userId) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/members/${encodeURIComponent(userId)}`,
    { method: "DELETE", auth: true, body: {} });
}
async function revokeShareToken(token) {
  return cfApi(`/api/share-tokens/${encodeURIComponent(token)}`,
    { method: "DELETE", auth: true, body: {} });
}
async function bindActivityGroup(activityId, groupId, confirmReplace) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/group-binding`,
    { method: "POST", auth: true, body: { groupId, confirmReplace: Boolean(confirmReplace) } });
}
async function unbindActivityGroup(activityId) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/group-binding`,
    { method: "DELETE", auth: true, body: {} });
}
// 群組人數設定 v2：bot 數（群組）/未列名不搭車+手動覆寫（活動）/不搭車名單
async function updateGroupBotCount(groupId, botCount) {
  return cfApi("/api/admin/group-count/group",
    { method: "PUT", auth: true, body: { groupId, botCount } });
}
async function updateActivityCountSettings(activityId, patch) {
  return cfApi("/api/admin/group-count/activity",
    { method: "PUT", auth: true, body: { activityId, ...patch } });
}
async function addNoBusMember(activityId, displayName) {
  return cfApi("/api/admin/group-count/no-bus",
    { method: "POST", auth: true, body: { activityId, displayName } });
}
async function removeNoBusMember(id) {
  return cfApi(`/api/admin/group-count/no-bus/${encodeURIComponent(id)}`,
    { method: "DELETE", auth: true, body: {} });
}
async function confirmNoBusMember(id, userId) {
  return cfApi(`/api/admin/group-count/no-bus/${encodeURIComponent(id)}/confirm`,
    { method: "POST", auth: true, body: { userId } });
}
// 乘車名單預建：稱呼（乘車表）＋LINE 名稱，匯入/移除/同名確認
async function importBusMembers(activityId, text) {
  return cfApi("/api/admin/group-count/bus-members/import",
    { method: "POST", auth: true, timeoutMs: 60000, body: { activityId, text } });
}
async function removeBusMember(id) {
  return cfApi(`/api/admin/group-count/bus-members/${encodeURIComponent(id)}`,
    { method: "DELETE", auth: true, body: {} });
}
async function confirmBusMember(id, userId) {
  return cfApi(`/api/admin/group-count/bus-members/${encodeURIComponent(id)}/confirm`,
    { method: "POST", auth: true, body: { userId } });
}
async function updateBusMember(id, rosterName, lineName) {
  return cfApi(`/api/admin/group-count/bus-members/${encodeURIComponent(id)}`,
    { method: "PUT", auth: true, body: { rosterName, lineName } });
}
async function ocrBusRoster(activityId, groupImages, rosterImages) {
  return cfApi("/api/admin/group-count/bus-members/ocr",
    { method: "POST", auth: true, timeoutMs: 180000, body: { activityId, groupImages, rosterImages } });
}
async function importBusEntries(activityId, entries, mode) {
  return cfApi("/api/admin/group-count/bus-members/import",
    { method: "POST", auth: true, timeoutMs: 60000, body: { activityId, entries, mode: mode || "append" } });
}
// 車長申請：非管理成員點「管理」可申請；管理者審核待審清單
async function fetchCheckinGate(activityId) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/checkin-gate`, { auth: true });
}
async function applyLeader(activityId, displayName) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/leader-application`,
    { method: "POST", auth: true, body: { displayName } });
}
async function fetchLeaderApplications(activityId) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/leader-applications`, { auth: true });
}
async function decideLeaderApplication(activityId, userId, decision) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/leader-applications`,
    { method: "PATCH", auth: true, body: { userId, decision } });
}
async function fetchPolls(activityId) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/polls`, { auth: true });
}
// 調查多連結：後端回 linkUrls 陣列；舊資料/舊快取只有 linkUrl 時相容成單元素
function pollLinks(poll) {
  if (poll && Array.isArray(poll.linkUrls)) return poll.linkUrls.filter(Boolean);
  return poll && poll.linkUrl ? [poll.linkUrl] : [];
}
async function createPoll(activityId, title, linkUrls, displayName, binding, groups) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/polls`,
    { method: "POST", auth: true, body: { title, linkUrls, displayName, binding: binding || null, groups: groups || null } });
}
async function updatePoll(pollId, title, linkUrls, binding, groups) {
  const body = { title, linkUrls };
  if (binding !== undefined) body.binding = binding;
  if (groups !== undefined) body.groups = groups;
  return cfApi(`/api/polls/${encodeURIComponent(pollId)}`,
    { method: "PATCH", auth: true, body });
}
// 調查綁定地點標籤：第N天・地點名稱（未綁定回空字串）
function pollPlaceLabel(poll) {
  return poll && poll.dayNumber ? `第 ${poll.dayNumber} 天・${stripCategoryTag(poll.placeName || "")}` : "";
}
// 綁定地點欄位組（發起/修改共用）：選天數→選該天地點（主行程項目＋群友建議），
// 也可不綁定。回傳 getter：null=不綁定，{dayNumber,placeName,suggestionId}=綁定。
function pollBindingFieldsHtml() {
  return `<div class="poll-bind-fields"></div>`;
}
function wirePollBindingFields(container, activity, initial) {
  const totalDays = activity ? activityDayLines(activity).length : 0;
  if (!totalDays) {
    container.innerHTML = `<p class="join-note">這個活動沒有逐日行程，調查不綁定地點。</p>`;
    return () => null;
  }
  container.innerHTML = `
    <div style="display:flex;gap:8px;">
      <select class="poll-bind-day" style="flex:0 0 38%;min-width:0;">
        <option value="0">不綁定地點</option>
        ${Array.from({ length: totalDays }, (_, i) => i + 1)
          .map((d) => `<option value="${d}">第 ${d} 天</option>`).join("")}
      </select>
      <select class="poll-bind-place" style="flex:1;min-width:0;" disabled>
        <option value="">先選天數</option>
      </select>
    </div>
    <p class="join-note" style="margin-top:6px;">綁定後，每日行程頁與分享卡該地點後會出現「+N 人」膠囊，點了進這個調查。一個地點同時只綁一個進行中調查。</p>`;
  const daySel = container.querySelector(".poll-bind-day");
  const placeSel = container.querySelector(".poll-bind-place");
  let options = [], loadedDay = 0;
  async function loadPlaces(day) {
    loadedDay = 0;
    placeSel.disabled = true;
    placeSel.innerHTML = `<option value="">載入地點中…</option>`;
    const seen = new Set();
    options = [];
    dayItems(activity, day).forEach((it) => {
      if (!it.name || seen.has(it.name)) return;
      seen.add(it.name);
      options.push({ dayNumber: day, placeName: it.name, suggestionId: null, label: it.name });
    });
    try {
      const sugg = (await fetchDaySuggestions(activity.id, day)).suggestions || [];
      sugg.forEach((sg) => options.push({
        dayNumber: day, placeName: sg.name, suggestionId: sg.id,
        label: `💡 ${sg.name}（群友建議）`,
      }));
    } catch (e) { console.warn("群友建議載入失敗，綁定選單只有主行程地點", e); }
    // 原綁定地點不在清單（主行程已改名/建議已刪）時補快照選項，避免默默被改掉
    if (initial && initial.dayNumber === day && !options.some((o) =>
      initial.suggestionId ? o.suggestionId === initial.suggestionId
        : (!o.suggestionId && o.placeName === initial.placeName))) {
      options.unshift({ ...initial, label: `${initial.placeName}（原綁定）` });
    }
    placeSel.innerHTML = options.length
      ? options.map((o, i) => `<option value="${i}">${escHtml(o.label)}</option>`).join("")
      : `<option value="">這天沒有地點可綁</option>`;
    if (initial && initial.dayNumber === day) {
      const idx = options.findIndex((o) => initial.suggestionId
        ? o.suggestionId === initial.suggestionId
        : (!o.suggestionId && o.placeName === initial.placeName));
      if (idx >= 0) placeSel.value = String(idx);
    }
    placeSel.disabled = !options.length;
    loadedDay = day;
  }
  daySel.addEventListener("change", () => {
    const day = Number(daySel.value) || 0;
    if (!day) {
      options = []; loadedDay = 0;
      placeSel.disabled = true;
      placeSel.innerHTML = `<option value="">先選天數</option>`;
      return;
    }
    loadPlaces(day);
  });
  if (initial && initial.dayNumber >= 1 && initial.dayNumber <= totalDays) {
    daySel.value = String(initial.dayNumber);
    loadPlaces(initial.dayNumber);
  }
  return () => {
    const day = Number(daySel.value) || 0;
    if (!day) return null;
    if (loadedDay !== day) {
      // 地點清單還沒載完就送出：原綁定照舊，否則請使用者等一下
      if (initial && initial.dayNumber === day) return { ...initial };
      return { dayNumber: day, placeName: "", suggestionId: null };
    }
    const o = options[Number(placeSel.value)];
    if (!o) return { dayNumber: day, placeName: "", suggestionId: null };
    return { dayNumber: o.dayNumber, placeName: o.placeName, suggestionId: o.suggestionId };
  };
}
// 連結欄位組（發起/修改共用）：每列一個連結輸入＋辨識圖示＋刪除，旁邊「＋」新增一列
function pollLinkFieldsHtml() {
  return `<div class="poll-link-fields"></div>
    <button type="button" class="btn btn-ghost poll-link-add" style="margin-top:8px;">＋ 新增連結</button>`;
}
function wirePollLinkFields(container, initialLinks) {
  const box = container.querySelector(".poll-link-fields");
  const addBtn = container.querySelector(".poll-link-add");
  function addRow(value) {
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px;align-items:center;margin-top:8px;";
    row.innerHTML = `<span class="poll-link-icon" style="flex:0 0 auto;font-size:1.05rem;">🔗</span>
      <input type="url" placeholder="https://…" style="flex:1;min-width:0;">
      <button type="button" class="btn btn-ghost poll-link-del" style="flex:0 0 auto;padding:8px 12px;" aria-label="刪除這個連結">✕</button>`;
    const input = row.querySelector("input");
    const icon = row.querySelector(".poll-link-icon");
    input.value = value || "";
    const paint = () => { icon.textContent = input.value.trim() ? pollLinkKind(input.value.trim()).icon : "🔗"; };
    input.addEventListener("input", paint);
    paint();
    row.querySelector(".poll-link-del").addEventListener("click", () => {
      if (box.children.length <= 1) { input.value = ""; paint(); return; }
      row.remove();
    });
    box.appendChild(row);
    return input;
  }
  box.innerHTML = "";
  const init = (initialLinks && initialLinks.length) ? initialLinks : [""];
  init.forEach((u) => addRow(u));
  addBtn.onclick = () => { const input = addRow(""); input.focus(); };
  return () => Array.from(box.querySelectorAll("input")).map((i) => i.value.trim()).filter(Boolean);
}
async function fetchPoll(pollId) {
  return cfApi(`/api/polls/${encodeURIComponent(pollId)}`, { auth: true });
}
async function joinPoll(pollId, qty, noteNames, displayName, choices) {
  // 群組成員標記由後端以 LINE API 查核綁定群組，前端不送 groupId
  return cfApi(`/api/polls/${encodeURIComponent(pollId)}/join`,
    { method: "POST", auth: true, body: { qty, noteNames, displayName, choices: choices || null } });
}
// 選項調查 JSON 匯入：給其他 AI 辨識菜單圖片用的描述詞（可複製）＋火鍋範例預填
const POLL_JSON_PROMPT = [
  "請辨識這張圖片（菜單／口味表／飲料單），整理成調查選項，只輸出 JSON，不要任何說明文字、不要 markdown code block。",
  "格式：",
  '{"title":"調查名稱","groups":[{"name":"分類名稱","options":["選項1","選項2"]}]}',
  "規則：",
  "1. title：依圖片內容取一個調查名稱，例如「火鍋口味調查」。",
  "2. groups：圖片中的每個分類一個 group，例如湯頭、肉片、甜度、冰量；沒有分類時用一個 group，name 寫「口味」或「飲料」。",
  "3. options：該分類下所有可選項目，照圖片文字原樣，不要自己新增、不要合併；價格、電話、地址、廣告文案不要放進來。",
  "4. 同一分類選項不要重複；看不清楚的字用最接近的常見寫法。",
].join("\n");
const POLL_JSON_EXAMPLE = JSON.stringify({
  title: "火鍋口味調查",
  groups: [
    { name: "火鍋湯頭", options: ["牛奶起司", "昆布高湯", "胡椒雞", "素食"] },
    { name: "肉片選擇", options: ["牛肉", "豬肉"] },
    { name: "方案", options: ["火鍋 350（附白飯）", "火鍋 360（附王子麵）", "火鍋＋泡湯 500（白飯或王子麵）"] },
  ],
}, null, 2);
// 解析匯入 JSON（容忍 code block 包裹）；回傳 {title, groups}，格式錯 throw 中文訊息
function parsePollImportJson(text) {
  let raw = String(text || "").trim();
  raw = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  if (!raw) throw new Error("請先貼上 JSON");
  let data;
  try { data = JSON.parse(raw); } catch (e) { throw new Error("JSON 格式不正確，請檢查逗號與引號"); }
  if (!data || typeof data !== "object" || !Array.isArray(data.groups) || !data.groups.length) {
    throw new Error("JSON 需要 groups 陣列（每個分類含 name 與 options）");
  }
  if (data.groups.length > 8) throw new Error("分類最多 8 個");
  const seen = new Set();
  const groups = data.groups.map((g) => {
    const name = String((g && (g.name || g.title)) || "").trim().slice(0, 30);
    if (!name) throw new Error("每個分類都要有 name");
    if (seen.has(name)) throw new Error(`分類「${name}」重複`);
    seen.add(name);
    const options = [...new Set((Array.isArray(g.options) ? g.options : [])
      .map((o) => String(o && typeof o === "object" ? (o.name || o.label || o.title || "") : o).trim().slice(0, 50))
      .filter(Boolean))];
    if (options.length < 2) throw new Error(`分類「${name}」至少要 2 個選項`);
    if (options.length > 30) throw new Error(`分類「${name}」選項最多 30 個`);
    return { name, options };
  });
  return { title: String(data.title || "").trim().slice(0, 100), groups };
}
// 匯入區欄位組（發起/修改共用）：描述詞複製＋JSON 貼上（預填火鍋範例）＋套用/移除。
// 只有按「套用 JSON」才生效，不套用就是一般 +1 調查。onApply(title) 讓外層填標題。
function pollImportFieldsHtml() {
  return `<details class="poll-import" style="border:1.5px solid var(--line);border-radius:12px;padding:10px 12px;background:#fff;">
    <summary style="cursor:pointer;font-weight:800;">📥 匯入選項 JSON（口味／飲料調查）</summary>
    <p class="join-note" style="margin:8px 0;">把菜單圖片交給其他 AI 辨識：複製下面描述詞，連同圖片貼給 AI，把它回的 JSON 貼回來套用。下方已預填火鍋範例，可直接套用試試。</p>
    <label style="display:block;font-size:.85rem;font-weight:700;margin:0 0 6px;">給其他 AI 的描述詞</label>
    <textarea class="poll-import-prompt" readonly rows="6" style="width:100%;box-sizing:border-box;padding:10px;border:1.5px solid #ccc;border-radius:10px;font-size:.85rem;background:#fafafa;">${escHtml(POLL_JSON_PROMPT)}</textarea>
    <button type="button" class="btn btn-ghost poll-import-copy" style="margin-top:8px;">📋 複製描述詞</button>
    <label style="display:block;font-size:.85rem;font-weight:700;margin:12px 0 6px;">貼上 AI 回的 JSON</label>
    <textarea class="poll-import-json" rows="9" spellcheck="false" style="width:100%;box-sizing:border-box;padding:10px;border:1.5px solid #ccc;border-radius:10px;font-size:.85rem;font-family:monospace;">${escHtml(POLL_JSON_EXAMPLE)}</textarea>
    <div style="display:flex;gap:10px;margin-top:8px;flex-wrap:wrap;">
      <button type="button" class="btn btn-teal poll-import-apply" style="flex:1;">套用 JSON</button>
      <button type="button" class="btn btn-ghost poll-import-clear" style="display:none;">移除選項</button>
    </div>
    <p class="join-note poll-import-msg" style="margin:8px 0 0;"></p>
    <div class="poll-import-preview"></div>
  </details>`;
}
function wirePollImportFields(container, initialGroups, onApply) {
  let applied = initialGroups && initialGroups.length ? initialGroups : null;
  const jsonEl = container.querySelector(".poll-import-json");
  const msgEl = container.querySelector(".poll-import-msg");
  const previewEl = container.querySelector(".poll-import-preview");
  const clearBtn = container.querySelector(".poll-import-clear");
  if (applied) jsonEl.value = JSON.stringify({ title: "", groups: applied }, null, 2);
  function paint() {
    clearBtn.style.display = applied ? "" : "none";
    previewEl.innerHTML = applied
      ? applied.map((g) => `<p style="margin:8px 0 0;line-height:1.6;"><b>${escHtml(g.name)}</b>：${g.options.map(escHtml).join("／")}</p>`).join("")
        + `<p class="join-note" style="margin:6px 0 0;">已套用 ${applied.length} 個分類，參加者每類選一項。</p>`
      : "";
  }
  paint();
  container.querySelector(".poll-import-copy").addEventListener("click", async (e) => {
    const promptEl = container.querySelector(".poll-import-prompt");
    try { await navigator.clipboard.writeText(promptEl.value); e.target.textContent = "✓ 已複製描述詞"; }
    catch (err) { promptEl.select(); document.execCommand && document.execCommand("copy"); e.target.textContent = "✓ 已複製描述詞"; }
    setTimeout(() => { e.target.textContent = "📋 複製描述詞"; }, 2000);
  });
  container.querySelector(".poll-import-apply").addEventListener("click", () => {
    try {
      const parsed = parsePollImportJson(jsonEl.value);
      applied = parsed.groups;
      msgEl.textContent = "";
      paint();
      if (parsed.title && onApply) onApply(parsed.title);
    } catch (e) { msgEl.textContent = e.message || String(e); }
  });
  clearBtn.addEventListener("click", () => { applied = null; msgEl.textContent = ""; paint(); });
  return () => applied;
}
async function cancelPollEntry(pollId) {
  return cfApi(`/api/polls/${encodeURIComponent(pollId)}/cancel`, { method: "POST", auth: true, body: {} });
}
async function setPollStatus(pollId, status) {
  return cfApi(`/api/polls/${encodeURIComponent(pollId)}/status`,
    { method: "PATCH", auth: true, body: { status } });
}
async function deletePoll(pollId) {
  return cfApi(`/api/polls/${encodeURIComponent(pollId)}`, { method: "DELETE", auth: true, body: {} });
}
// 分享調查給指定好友（shareTargetPicker Flex 卡，好友點卡直接進名單頁 +1）
async function sharePoll(activity, poll) {
  const ok = await ensureLiff();
  if (ok && reopenInLiffIfNeeded(`index.html?page=poll&pollId=${encodeURIComponent(poll.id)}&activityId=${encodeURIComponent(poll.activityId)}`)) return;
  if (!ok || !liff.isApiAvailable("shareTargetPicker")) {
    alert("目前環境不支援 LINE 分享，改為複製連結。");
    copyLink(pollUrl(poll));
    return;
  }
  // 已綁定群組就不再需要「管理」按鈕引導綁定/申請車長，卡片只留查看名單；
  // 未綁定維持管理按鈕。查詢失敗時保守保留管理按鈕，避免綁定入口消失。
  let groupBound = false;
  try {
    const binding = await fetchGroupBinding(poll.activityId);
    groupBound = Boolean(binding && binding.bound);
  } catch (e) { console.warn("群組綁定狀態查詢失敗，保留管理按鈕", e); }
  const [viewToken, manageToken] = await Promise.all([
    issueShareToken(poll.activityId, poll.id, "poll"),
    groupBound ? Promise.resolve("") : issueShareToken(poll.activityId, poll.id, "poll_manage"),
  ]);
  const links = pollLinks(poll);
  const kind = links.length ? pollLinkKind(links[0]) : null;
  const bubble = {
    type: "bubble",
    body: { type: "box", layout: "vertical", spacing: "sm", contents: [
      { type: "text", text: flexText(activity && activity.title, "旅行活動", 100), size: "sm", color: "#8a8a8a", wrap: true },
      { type: "text", text: `🗳️ ${flexText(poll.title, "活動調查", 100)}`, weight: "bold", size: "lg", wrap: true },
      pollPlaceLabel(poll) ? { type: "text", text: `📍 ${flexText(pollPlaceLabel(poll), "", 60)}`,
        size: "sm", color: "#555555", wrap: true } : null,
      { type: "text", text: `${pollStatusLabel(poll.status)}・目前共 ${poll.total || 0} 人（${poll.groups || 0} 組）`,
        size: "sm", color: "#2F7A72", weight: "bold", margin: "md", wrap: true },
      kind ? { type: "text", text: `${kind.icon} 附${links.length > 1 ? links.length + " 個" : kind.label}連結，點開名單頁可看`, size: "xs", color: "#888888", wrap: true } : null,
    ].filter(Boolean) },
    footer: { type: "box", layout: "vertical", spacing: "sm", contents: [
      { type: "button", style: "primary", color: "#17233D", height: "sm",
        action: { type: "uri", label: "查看調查名單", uri: pollUrl(poll, false, viewToken) } },
      // 管理（未綁定群組才顯示）：管理者/車長點 → 選已記錄群組綁定；非管理成員點 → 申請車長
      groupBound ? null : { type: "button", style: "secondary", height: "sm",
        action: { type: "uri", label: "管理", uri: pollUrl(poll, true, manageToken) } },
    ].filter(Boolean) },
  };
  try {
    await liff.shareTargetPicker([
      { type: "flex", altText: flexText(`【活動調查】${poll.title}`, "活動調查", 400), contents: bubble },
    ]);
  } catch (e) { reportShareError(e); }
}


// ---------- 烤肉組隊（自由參加、開隊招募、上限預設 10 人、隊長可調至 12 人） ----------
function bbqUrl(activityId, teamId) {
  return `https://liff.line.me/${RUNTIME.liffId}/index.html?page=bbq&activityId=${encodeURIComponent(activityId)}${teamId ? `&teamId=${encodeURIComponent(teamId)}` : ""}`;
}
async function fetchBbqTeams(activityId) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/bbq-teams`, { auth: true });
}
async function bbqApi(activityId, suffix, method, body) {
  const m = method || "POST";
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/bbq-teams${suffix || ""}`,
    { method: m, auth: true, body: m === "GET" ? undefined : (body || {}) });
}

// 烤肉名單匯出（v164，管理者）：資料經後端 /export 管理者驗證後，前端產生真 .xlsx
// （OOXML zip store + inlineStr，無外部函式庫）與列印版 HTML（瀏覽器列印另存 PDF）。
function bbqExportRows(data) {
  const isBbq = (data.groupName || "烤肉") === "烤肉";
  const rows = [
    [`🔥 ${data.groupName || "烤肉"}分組名單｜${data.activity.title || ""}`],
    [`匯出時間：${data.exportedAt || ""}｜共 ${data.teamCount} 隊・${data.totalPeople} 人`],
    [],
    ["組別", "隊名", "隊長", "人數/上限", "成員", "人數(含同行)", "同行者備註", ...(isBbq ? ["烤手"] : []), "備註標籤/給隊員的話"],
  ];
  for (const team of data.teams || []) {
    const teamNote = [...(isBbq ? (team.tags || []) : []), team.note || ""].filter(Boolean).join("・");
    if (!team.members.length) {
      rows.push([`第 ${team.seq} 組`, team.name, team.captainName,
        `${team.total}/${team.capacity}`, "（無成員）", 0, "", ...(isBbq ? [""] : []), teamNote]);
    }
    team.members.forEach((m, i) => {
      rows.push([
        i === 0 ? `第 ${team.seq} 組` : "", i === 0 ? team.name : "",
        i === 0 ? team.captainName : "", i === 0 ? `${team.total}/${team.capacity}` : "",
        m.displayName + (m.isCaptain ? " 👑隊長" : "") + (m.isProxyAdded ? "（管理者代加入）" : ""),
        m.qty, m.qty > 1 ? `+${m.qty - 1}${m.companionNote ? " " + m.companionNote : ""}` : "",
        ...(isBbq ? [m.isGrill ? "🔥 烤手" : ""] : []), i === 0 ? teamNote : "",
      ]);
    });
  }
  return rows;
}
function bbqXlsxBlob(data) {
  const esc = (v) => String(v == null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const colName = (i) => { let n = i + 1, s = ""; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
  const rows = bbqExportRows(data);
  const sheetRows = rows.map((row, ri) => `<row r="${ri + 1}">` + row.map((v, ci) => {
    if (v === "" || v == null) return "";
    const ref = colName(ci) + (ri + 1);
    return typeof v === "number"
      ? `<c r="${ref}"><v>${v}</v></c>`
      : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
  }).join("") + "</row>").join("");
  const widths = [10, 22, 16, 12, 30, 13, 22, 10, 30];
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${sheetRows}</sheetData></worksheet>`;
  const files = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="分組名單" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`],
    ["xl/worksheets/sheet1.xml", sheet],
  ];
  const enc = new TextEncoder();
  const crcTable = [];
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  const crc32 = (bytes) => { let c = 0xFFFFFFFF; for (const b of bytes) c = crcTable[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const chunks = [], central = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBytes = enc.encode(name), dataBytes = enc.encode(content), crc = crc32(dataBytes);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true);
    head.setUint16(6, 0x0800, true); head.setUint32(14, crc, true);
    head.setUint32(18, dataBytes.length, true); head.setUint32(22, dataBytes.length, true);
    head.setUint16(26, nameBytes.length, true);
    chunks.push(new Uint8Array(head.buffer), nameBytes, dataBytes);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true); cen.setUint32(16, crc, true);
    cen.setUint32(20, dataBytes.length, true); cen.setUint32(24, dataBytes.length, true);
    cen.setUint16(28, nameBytes.length, true); cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameBytes);
    offset += 30 + nameBytes.length + dataBytes.length;
  }
  const centralSize = central.reduce((a, c) => a + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)],
    { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
function bbqPrintHtml(data) {
  const esc = escHtml;
  const isBbq = (data.groupName || "烤肉") === "烤肉";
  const teams = (data.teams || []).map((team) => `
    <section class="team">
      <h2>第 ${team.seq} 組・${esc(team.name)} <span>${team.total}/${team.capacity} 人・隊長 ${esc(team.captainName)}</span></h2>
      ${[...(isBbq ? (team.tags || []) : []), team.note || ""].filter(Boolean).length
        ? `<p class="note">${esc([...(isBbq ? (team.tags || []) : []), team.note || ""].filter(Boolean).join("・"))}</p>` : ""}
      <table><thead><tr><th>#</th><th>成員</th><th>人數</th><th>同行者</th>${isBbq ? "<th>烤手</th>" : ""}</tr></thead>
      <tbody>${team.members.map((m, i) => `<tr><td>${i + 1}</td>
        <td>${esc(m.displayName)}${m.isCaptain ? " 👑隊長" : ""}${m.isProxyAdded ? "（管理者代加入）" : ""}</td>
        <td>${m.qty}</td><td>${m.qty > 1 ? `+${m.qty - 1} ${esc(m.companionNote || "")}` : ""}</td>
        ${isBbq ? `<td>${m.isGrill ? "🔥 烤手" : ""}</td>` : ""}</tr>`).join("") || `<tr><td colspan="${isBbq ? 5 : 4}">（無成員）</td></tr>`}
      </tbody></table>
    </section>`).join("");
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">
<title>分組名單｜${esc(data.activity.title || "")}</title>
<style>@page{size:A4;margin:14mm}body{font-family:-apple-system,"PingFang TC","Noto Sans TC",sans-serif;color:#222;margin:0}
h1{font-size:20px;margin:0 0 4px}.meta{color:#666;font-size:12px;margin-bottom:14px}
.team{break-inside:avoid;margin-bottom:18px}h2{font-size:16px;margin:0 0 4px;color:#16283f}
h2 span{font-size:12px;color:#b3541e}.note{font-size:12px;color:#777;margin:0 0 6px}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{border:1px solid #ddd;padding:6px 8px;text-align:left}
th{background:#f6f0df}@media print{.noprint{display:none}}</style></head><body>
<h1>🔥 分組名單｜${esc(data.activity.title || "")}</h1>
<p class="meta">匯出時間：${esc(data.exportedAt || "")}｜共 ${data.teamCount} 隊・${data.totalPeople} 人</p>
${teams || "<p>目前沒有隊伍。</p>"}
<p class="noprint"><button onclick="window.print()" style="padding:12px 22px;font-size:16px">列印／另存 PDF</button></p>
</body></html>`;
}
function bbqExportFilename(data, ext) {
  const date = String(data.exportedAt || "").slice(0, 10).replace(/\//g, "-") || "export";
  const title = String(data.activity.title || "活動").replace(/[\\/:*?"<>|]/g, "").slice(0, 40);
  return `分組名單-${title}-${date}.${ext}`;
}
// 分享招募卡到 LINE 群組/好友（Flex，點開直接進該隊詳情加入）
async function shareBbqTeam(activity, team, groupName) {
  const gname = groupName || "烤肉";
  const isBbq = gname === "烤肉";
  const ok = await ensureLiff();
  if (ok && reopenInLiffIfNeeded(`index.html?page=bbq&activityId=${encodeURIComponent(activity.id)}&teamId=${encodeURIComponent(team.id)}`)) return;
  if (!ok || !liff.isApiAvailable("shareTargetPicker")) {
    alert("目前環境不支援 LINE 分享，改為複製連結。");
    copyLink(bbqUrl(activity.id, team.id));
    return;
  }
  const bubble = {
    type: "bubble",
    body: { type: "box", layout: "vertical", spacing: "sm", contents: [
      { type: "text", text: flexText(activity && activity.title, "旅行活動", 100), size: "sm", color: "#8a8a8a", wrap: true },
      { type: "text", text: `🔥 ${team.seq ? `第 ${team.seq} 組・` : ""}${flexText(team.name, "隊伍", 60)} 招募中`, weight: "bold", size: "lg", wrap: true },
      { type: "text", text: `${team.total}/${team.capacity}・剩 ${team.remaining} 位・隊長 ${flexText(team.captainName, "", 30)}`,
        size: "sm", color: "#b3541e", weight: "bold", margin: "md", wrap: true },
      isBbq && team.tags && team.tags.length
        ? { type: "text", text: team.tags.join("・"), size: "xs", color: "#888888", wrap: true } : null,
      team.note ? { type: "text", text: flexText(team.note, "", 100), size: "sm", color: "#555555", wrap: true } : null,
    ].filter(Boolean) },
    footer: { type: "box", layout: "vertical", spacing: "sm", contents: [
      { type: "button", style: "primary", color: "#06c755", height: "sm",
        action: { type: "uri", label: "點我加入這隊", uri: bbqUrl(activity.id, team.id) } },
    ] },
  };
  try {
    await liff.shareTargetPicker([
      { type: "flex", altText: flexText(`【${gname}分組】${team.name} 招募中，剩 ${team.remaining} 位`, `${gname}分組`, 400), contents: bubble },
    ]);
  } catch (e) { reportShareError(e); }
}

function pickRandom(arr, n) {
  const copy = [...arr];
  const out = [];
  while (copy.length && out.length < n) {
    out.push(copy.splice(Math.floor(Math.random() * copy.length), 1)[0]);
  }
  return out;
}

// 優先用 requestIdleCallback（瀏覽器閒置時才執行），不支援的環境退回 setTimeout。
// 用來把「非必要、可以晚點做」的檢查（例如管理員權限）排到背景，不拖慢一般使用者的主要載入體驗。
function scheduleIdle(fn){
  if (window.requestIdleCallback) {
    requestIdleCallback(fn, { timeout: 2000 });
  } else {
    setTimeout(fn, 50);
  }
}

/* ============================================================
   網址參數解析＋回頁面自動重抓
   （list/detail/me 不再用 localStorage 暫存先畫：直接打 /api，載入中顯示 skeleton）
   ============================================================ */
// 透過 https://liff.line.me/{liffId}/xxx.html?id=yyy 這種網址帶路徑+參數時，LINE 不一定會把
// ?id=yyy 直接透傳給我們的頁面，有時候會包成一個 liff.state 參數（例如 ?liff.state=%3Fid%3Dyyy），
// LIFF SDK 不會自動幫忙解開，要自己手動解析。這支函式優先解開 liff.state，解不到才退回直接讀
// 網址參數，兩種進入方式都能正確運作，當作改用 liff.line.me 連結格式的安全網。
function getRealQueryParams() {
  const params = new URLSearchParams(location.search);
  if (params.has("liff.state")) {
    let state = params.get("liff.state");
    if (state.startsWith("?")) state = state.slice(1);
    try {
      return new URLSearchParams(state);
    } catch (e) { /* 解析失敗就退回原本的 params */ }
  }
  return params;
}

// 選照片防跳首頁：iOS LIFF 開相簿選圖時，WKWebView 可能因記憶體壓力重載，
// 重載後網址回到 LIFF 入口（無 page 參數），router 就顯示活動列表首頁，
// 使用者以為上傳點完被踢回首頁。開選圖器前先記下目前頁面，router 啟動時
// 若網址無 page 且有 15 分鐘內的待選圖紀錄，還原回該頁（見 router startRouter）。
// 正常選完（change）或取消選圖就清掉紀錄，不影響之後主動開首頁。
const PICKER_PENDING_KEY = "pickerPending";
function markPickerPending(page, id) {
  try {
    localStorage.setItem(PICKER_PENDING_KEY,
      JSON.stringify({ page, id: id || "", at: Date.now() }));
  } catch (e) { /* 存不了就照舊流程 */ }
}
function clearPickerPending() {
  try { localStorage.removeItem(PICKER_PENDING_KEY); } catch (e) {}
}

// 回到頁面（visibilitychange 變 visible）自動靜默重抓：節流 30 秒內不重複打 API
// （公開 API 本身有 edge 快取 60/120 秒，太頻繁也拿不到新資料，只多算請求）。
// root 是該頁的根元素：離開該頁（root 已不在 DOM）就不再觸發，避免改到下一頁。
// onRefresh 內部自行比對、有變動才重繪；失敗靜默，下次回頁面再試。
const AUTO_REFRESH_MIN_INTERVAL_MS = 30000;
function setupAutoRefresh(root, onRefresh) {
  let lastFetchAt = Date.now();
  let inFlight = false;
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible") return;
    if (root && !root.isConnected) return;
    if (inFlight || Date.now() - lastFetchAt < AUTO_REFRESH_MIN_INTERVAL_MS) return;
    inFlight = true;
    lastFetchAt = Date.now();
    try { await onRefresh(); } catch (e) { /* 靜默：畫面維持舊資料，下次回頁面再試 */ }
    inFlight = false;
  });
}

/* ============================================================
   管理者申請 / 檢查（一般使用者）
   ============================================================ */
async function applyManager() {
  const { displayName } = await requireLogin();
  return cfApi("/api/manager/apply", { method: "POST", auth: true, body: { displayName } });
}

// 管理者身分直接問 /api（需 ID token）。userId 參數保留相容舊呼叫端。
async function checkIsManager(userId) {
  return cfApi("/api/me/manager", { auth: true });
}

// 管理頁共用的守門邏輯：確認 LINE 登入 → 確認是核准管理者，就直接放行，
// 沒有任何密碼/PIN 這種東西——每次打開頁面都會重新檢查一次身分。
// renderContent(profile) 會在通過驗證後被呼叫，負責畫出實際的後台內容。
async function guardManagerPage(mountEl, renderContent) {
  mountEl.innerHTML = `<div class="loading">驗證身分中…</div>`;
  let profile;
  try {
    profile = await requireLogin();
  } catch (e) {
    mountEl.innerHTML = `<div class="empty">需要 LINE 登入才能使用這個頁面</div>`;
    return;
  }

  let managerStatus;
  try {
    managerStatus = (await checkIsManager(profile.userId)).status;
  } catch (e) {
    mountEl.innerHTML = `<div class="empty">讀取權限失敗：${e.message}</div>`;
    return;
  }
  if (managerStatus !== "approved") {
    mountEl.innerHTML = `<div class="empty">此帳號沒有管理權限。請先到活動列表頁按「申請管理」，等待核准後再回來。</div>`;
    return;
  }

  renderContent(profile);
}

/* ============================================================
   後台（管理者）用：一律用「已核准管理者自己的 userId」授權，
   不再有共用的擁有者密碼。第一個管理者要由你直接在 Google Sheet 的
   managers 分頁手動新增一列、status 填 approved 來「開國」。
   ============================================================ */
async function adminGetWaitlist(activityId, requestedBy) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/waitlist`, { auth: true });
}

async function adminGetAllWaitlist(requestedBy) {
  return cfApi("/api/waitlist", { auth: true });
}

async function adminNotify(activityId, targetUserId, requestedBy, requestedByName) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/waitlist/notify`,
    { method: "POST", auth: true, body: { targetUserId } });
}

async function adminCreateActivity(fields, requestedBy) {
  return cfApi("/api/activities", { method: "POST", auth: true, body: fields });
}

async function adminUpdateActivity(fields, requestedBy) {
  const { id, ...rest } = fields;
  return cfApi(`/api/activities/${encodeURIComponent(id)}`,
    { method: "PATCH", auth: true, body: rest });
}

// 刪除活動（連帶刪報名/候補/付款/造訪紀錄，後端回傳各表刪除列數）
async function adminDeleteActivity(activityId, requestedBy) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}`,
    { method: "DELETE", auth: true });
}

async function adminGetWaitlistCount(activityId, requestedBy) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/waitlist-count`, { auth: true });
}

async function fetchOrganizerPresets() {
  // 範本含匯款帳號，後端管理者限定，需帶登入
  return cfApi("/api/organizer-presets", { auth: true });
}

async function addOrganizerPreset(preset, lineUrl, requestedBy) {
  const body = (preset && typeof preset === "object")
    ? preset : { name: preset, lineUrl };
  return cfApi("/api/organizer-presets", { method: "POST", auth: true, body });
}

async function adminGetManagers(requestedBy) {
  return cfApi("/api/managers", { auth: true });
}

// 後端只有單一活動的 visits；不指定活動時逐活動合併（管理者低頻使用）
async function adminGetVisitLog(requestedBy, activityId) {
  if (activityId) {
    return cfApi(`/api/activities/${encodeURIComponent(activityId)}/visits`, { auth: true });
  }
  const acts = await fetchActivities();
  const logs = await Promise.all(acts.map(a =>
    cfApi(`/api/activities/${encodeURIComponent(a.id)}/visits`, { auth: true }).catch(() => [])));
  return logs.flat().sort((x, y) => (y.rawTime || 0) - (x.rawTime || 0));
}

async function adminDecideManager(userId, decision, requestedBy) {
  return cfApi("/api/managers", { method: "PATCH", auth: true, body: { userId, decision } });
}

async function adminDeleteManager(userId, requestedBy) {
  return cfApi("/api/managers", { method: "DELETE", auth: true, body: { userId } });
}

/* ============================================================
   支付登記（匯款/LINE Pay/現金）
   ============================================================ */
async function apiGetMyPayment(activityId, userId) {
  const r = await cfApi(`/api/activities/${encodeURIComponent(activityId)}/payment`, { auth: true });
  return r.payment || null;
}

// register.html payInfo 用：公開活動物件不含 bankInfo，驗證後補上
async function fillPaymentInfo(activity) {
  try {
    const r = await cfApi(`/api/activities/${encodeURIComponent(activity.id)}/payment`, { auth: true });
    activity.bankInfo = r.bankInfo || "";
    activity.bankCode = r.bankCode || "";
    activity.bankName = r.bankName || "";
    activity.bankAccount = r.bankAccount || "";
    activity.bankHolder = r.bankHolder || "";
    activity.groupUrl = r.groupUrl || "";
  } catch (e) { console.warn("讀取匯款資訊失敗", e); }
  return activity;
}

async function apiGetPayments(requestedBy, activityId) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/payments`, { auth: true });
}

async function apiSubmitPayment(activityId, userId, displayName, method, last5) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/payment`,
    { method: "PUT", auth: true, body: { displayName, method, last5, last4: last5 } });
}

// register.html 用，跟 detailUrl() 同樣邏輯（liff.line.me 帶路徑格式，已經實測過可以正常運作）
function registerUrl(activityId, view, extra) {
  let url = `https://liff.line.me/${RUNTIME.liffId}/register.html?activityId=${encodeURIComponent(activityId)}&view=${encodeURIComponent(view)}`;
  if (extra) {
    Object.keys(extra).forEach(k => { url += `&${k}=${encodeURIComponent(extra[k])}`; });
  }
  return url;
}

// detail 匯款通知分享（v165）：與後端 /繳費 4 頁 carousel 同版面同內容
// （總覽／匯款說明 clipboard 複製帳號／LINE Pay 轉帳／主辦人功能，v176 依參考圖改版：深色標題列＋頁碼膠囊），
// 用 shareTargetPicker 分享給指定好友/群組；帳號會露給被分享者（Chuan 明確要求）。
// 後端對應函式 repo/src/index.js paymentFlexCarousel，改版面兩邊一起改。
function buildPaymentNoticeBubble(activity) {
  const txt = (text, o) => Object.assign({ type: "text", text, wrap: true }, o || {});
  const title = String(activity.title || "旅行活動").slice(0, 100);
  const price = String(activity.price || "").trim();
  const subArea = activity.area, subDate = activity.date;
  const detail = detailUrl(activity);
  const detailUrl2 = detail;
  const payFormUrl = registerUrl(activity.id, "payForm");
  const payFormLinePayUrl = registerUrl(activity.id, "payForm", { method: "linepay" });
  const payAdminUrl = registerUrl(activity.id, "payAdmin");
  const payShareUrl = registerUrl(activity.id, "payShare");
  const bankCode = String(activity.bankCode || "").trim();
  const bankName = String(activity.bankName || "").trim();
  const bankAccount = String(activity.bankAccount || "").trim();
  const bankHolder = String(activity.bankHolder || "").trim();
  const bankInfo = String(activity.bankInfo || "").trim();
  const digits = (() => {
    const structured = bankAccount.replace(/\D/g, "");
    if (structured) return structured;
    const runs = bankInfo.match(/\d[\d\s-]*\d|\d/g) || [];
    return runs.map((x) => x.replace(/\D/g, "")).filter((x) => x.length >= 8)
      .sort((a, b) => b.length - a.length)[0] || "";
  })();
  const organizerLineUrl = String(activity.organizerLineUrl || "").trim();
  const btn = (label, action, style, color) => ({ type: "button", style: style || "primary",
    ...(color ? { color } : {}), height: "sm", action });
  const pill = (text, bg, width) => ({ type: "box", layout: "vertical", backgroundColor: bg || "#2E3D5C",
    ...(width ? { width } : {}), flex: 0,
    cornerRadius: "999px", paddingStart: "8px", paddingEnd: "8px", paddingTop: "3px", paddingBottom: "3px",
    contents: [txt(text, { size: "xs", color: "#FFFFFF", align: "center", wrap: false })] });
  const bubble = (headTitle, pageLabel, contents, buttons) => ({ type: "bubble", size: "mega",
    header: { type: "box", layout: "horizontal", backgroundColor: "#17233D",
      paddingAll: "14px", alignItems: "center", contents: [
        txt(headTitle, { weight: "bold", size: "md", color: "#FFFFFF", flex: 1, wrap: false }),
        pill(pageLabel, null, pageLabel.length > 4 ? "104px" : "40px"),
      ] },
    body: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "16px", contents },
    ...(buttons && buttons.length ? { footer: { type: "box", layout: "vertical", spacing: "sm",
      paddingAll: "16px", paddingTop: "0px", contents: buttons } } : {}),
    styles: { header: { backgroundColor: "#17233D" },
      body: { backgroundColor: "#FFFFFF" }, footer: { backgroundColor: "#FFFFFF" } } });
  const greyBox = (contents) => ({ type: "box", layout: "vertical", spacing: "sm", margin: "md",
    backgroundColor: "#F1F4F8", cornerRadius: "12px", paddingAll: "12px", contents });
  const grouped = digits.replace(/(\d{4})(?=\d)/g, "$1 ");
  // 第1頁 總覽
  const sub = [subArea, subDate].filter(Boolean).join("｜");
  const feeBox = { type: "box", layout: "horizontal", margin: "md", alignItems: "center",
    backgroundColor: "#FFF3D6", borderColor: "#F2C94C", borderWidth: "1px",
    cornerRadius: "12px", paddingAll: "12px", contents: [
      { type: "box", layout: "vertical", flex: 1, contents: [
        txt("應付費用", { size: "xs", color: "#8A5A00" }),
        txt(price ? `NT$ ${price}` : "尚未設定",
          { size: "xl", weight: "bold", color: "#8A5A00", margin: "xs" }),
      ] },
      price ? pill("未付款", "#F5A623") : null,
    ].filter(Boolean) };
  const wayCard = (head, subText) => ({ type: "box", layout: "vertical", flex: 1,
    backgroundColor: "#F6F8FB", cornerRadius: "10px", paddingAll: "10px", contents: [
      txt(head, { size: "sm", weight: "bold", color: "#17233D" }),
      txt(subText, { size: "xs", color: "#8a8a8a", margin: "xs" }),
    ] });
  const page1 = bubble("💰 繳費資訊", "1/4", [
    txt(title, { size: "md", weight: "bold" }),
    sub ? txt(String(sub).slice(0, 100), { size: "xs", color: "#8a8a8a" }) : null,
    feeBox,
    txt("付款方式", { size: "sm", weight: "bold", color: "#17233D", margin: "md" }),
    { type: "box", layout: "horizontal", spacing: "sm", margin: "sm", contents: [
      wayCard("🏦 銀行匯款", "第 2 頁：複製帳號 →"),
      wayCard("📱 線上支付", "第 3 頁：LINE Pay →"),
    ] },
    txt("往右滑選擇繳費方式；第 4 頁為主辦人專用", { size: "xs", color: "#8a8a8a", margin: "md" }),
  ].filter(Boolean), []);
  // 第2頁 匯款說明
  const bankLines = [];
  if (bankCode || bankName || bankAccount || bankHolder) {
    const bankTitle = [bankCode, bankName].filter(Boolean).join(" ");
    if (bankTitle) bankLines.push(txt(bankTitle.slice(0, 60), { size: "sm", color: "#555555" }));
    if (digits) bankLines.push(txt(grouped.slice(0, 50),
      { size: "lg", weight: "bold", color: "#111111", margin: "sm" }));
    else if (bankAccount) bankLines.push(txt(bankAccount.slice(0, 40),
      { size: "lg", weight: "bold", color: "#111111", margin: "sm" }));
    if (bankHolder) bankLines.push(txt(`戶名：${bankHolder.slice(0, 40)}`, { size: "sm", margin: "sm" }));
  } else if (bankInfo) {
    bankLines.push(txt(bankInfo.slice(0, 500), { size: "sm" }));
  } else {
    bankLines.push(txt("尚未設定匯款帳號，請管理者到活動編輯填寫「匯款銀行代號／名稱／帳號／戶名」。",
      { size: "sm", color: "#8a8a8a" }));
  }
  bankLines.push(txt("匯款後請登記帳號後 5 碼對帳", { size: "xs", color: "#8a8a8a", margin: "md" }));
  if (!digits && (bankInfo || bankAccount)) {
    bankLines.push(txt("複製帳號：點「登記匯款後 5 碼」進支付說明頁複製，或長按上方文字複製。",
      { size: "xs", color: "#8a8a8a", margin: "sm" }));
  }
  const page2Buttons = [];
  if (digits) {
    page2Buttons.push(btn("📋 複製匯款帳號",
      { type: "clipboard", label: "📋 複製匯款帳號", clipboardText: digits }, "primary", "#17233D"));
  }
  page2Buttons.push(btn("✏️ 登記匯款後 5 碼",
    { type: "uri", label: "✏️ 登記匯款後 5 碼", uri: payFormUrl }, "secondary"));
  if (!digits) page2Buttons.push(btn("ℹ️ 查看活動詳情",
    { type: "uri", label: "ℹ️ 查看活動詳情", uri: detailUrl2 }, "secondary"));
  const page2 = bubble("🏦 匯款說明", "2/4", [
    txt(title, { size: "sm", weight: "bold", color: "#333333" }),
    greyBox(bankLines),
  ], page2Buttons);
  // 第3頁 LINE Pay 轉帳
  const page3 = bubble("📱 LINE Pay 轉帳", "3/4", [
    txt(title, { size: "sm", weight: "bold", color: "#333333" }),
    greyBox(organizerLineUrl ? [
      txt("1. 點擊按鈕前往主辦人 LINE", { size: "sm" }),
      txt("2. 使用 LINE Pay 轉帳支付", { size: "sm" }),
      txt("※ 需先加主辦人為好友才能轉帳", { size: "xs", color: "#8a8a8a", margin: "sm" }),
    ] : [
      txt("尚未設定主辦人 LINE 連結，請管理者到活動編輯填寫「主辦人 LINE 加好友連結」。",
        { size: "sm", color: "#8a8a8a" }),
      txt("※ 需先加主辦人為好友才能轉帳", { size: "xs", color: "#8a8a8a", margin: "sm" }),
    ]),
  ], organizerLineUrl ? [
    btn("💬 主辦人 LINE（LINE Pay 轉帳）",
      { type: "uri", label: "💬 主辦人 LINE（LINE Pay 轉帳）", uri: organizerLineUrl }, "primary", "#06C755"),
    btn("✏️ 登記支付完成", { type: "uri", label: "✏️ 登記支付完成", uri: payFormLinePayUrl }, "secondary"),
  ] : [
    btn("ℹ️ 查看活動詳情", { type: "uri", label: "ℹ️ 查看活動詳情", uri: detailUrl2 }, "secondary"),
    btn("✏️ 登記匯款後 5 碼", { type: "uri", label: "✏️ 登記匯款後 5 碼", uri: payFormUrl }, "secondary"),
  ]);
  // 第4頁 主辦人功能：查看繳費名單（payAdmin，管理者限定）＋再分享匯款通知（payShare）
  const page4 = bubble("👤 主辦人功能", "管理員專區 4/4", [
    txt(title, { size: "sm", weight: "bold", color: "#333333" }),
    greyBox([txt("※ 此頁僅供主辦人／管理員對帳及分享使用，團員請勿操作",
      { size: "sm", color: "#555555" })]),
  ], [
    btn("🧾 查看繳費名單（含後 5 碼）", { type: "uri", label: "🧾 查看繳費名單（含後 5 碼）", uri: payAdminUrl }, "primary", "#17233D"),
    btn("📣 再分享匯款通知（轉發群組）", { type: "uri", label: "📣 再分享匯款通知（轉發群組）", uri: payShareUrl }, "secondary"),
  ]);
  return { type: "carousel", contents: [page1, page2, page3, page4] };
}

async function sharePaymentNotice(activity) {
  const ok = await ensureLiff();
  if (!ok || !liff.isApiAvailable("shareTargetPicker")) {
    alert("目前環境不支援 LINE 分享");
    return;
  }
  await fillPaymentInfo(activity); // 補 bank_code/name/account/holder/bank_info（公開物件不含）
  try {
    await liff.shareTargetPicker([
      { type: "flex", altText: `【匯款通知】${activity.title}`, contents: buildPaymentNoticeBubble(activity) },
    ]);
  } catch (e) { console.error(e); }
}

/* ============================================================
   上車（出發）報到
   ============================================================ */
async function apiCreateCheckinRound(activityId, checkinType, busCount, busLabelStyle, startTime, staggerMinutes, earlyMinutes, afterMinutes, expectedCounts, requestedBy, publicStatus) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/checkin-rounds`, { method: "POST", auth: true,
    body: { checkinType, busCount, busLabelStyle, startTime, staggerMinutes, earlyMinutes, afterMinutes, expectedCounts, publicStatus: !!publicStatus } });
}

// 「登記情形」是否開放所有人看（/api 回傳的 round.publicStatus）
async function fetchCheckinPublic(activityId, roundNumber) {
  const round = await fetchCheckinRoundFile(activityId, roundNumber);
  return !!(round && round.publicStatus);
}
async function apiSetCheckinPublic(requestedBy, activityId, roundNumber, publicStatus) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/checkin-rounds/${encodeURIComponent(roundNumber)}/public`,
    { method: "PUT", auth: true, body: { publicStatus } });
}

async function apiGetCheckinRound(activityId, roundNumber) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/checkin-rounds/${encodeURIComponent(roundNumber)}`);
}

async function apiGetFirstCheckinBusConfig(activityId) {
  try { return await cfApi(`/api/activities/${encodeURIComponent(activityId)}/first-bus-config`); }
  catch (e) { if (e.status === 404) return null; throw e; }
}

// 第一次車輛設定（/api）；讀不到回傳 null，呼叫端退回本機偏好暫存。
async function fetchFirstBusConfigFile(activityId) {
  try { return await apiGetFirstCheckinBusConfig(activityId); } catch (e) { return null; }
}

// 某一輪報到調查的完整設定（/api）；讀不到回傳 null，呼叫端退回本機暫存。
async function fetchCheckinRoundFile(activityId, roundNumber) {
  try { return await apiGetCheckinRound(activityId, roundNumber); } catch (e) { return null; }
}

async function apiGetCheckinStatus(requestedBy, activityId, roundNumber) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/checkin-rounds/${encodeURIComponent(roundNumber)}/status`, { auth: true });
}

async function apiSubmitCheckin(payload) {
  return cfApi(`/api/activities/${encodeURIComponent(payload.activityId)}/checkins`, { method: "POST", auth: true, body: payload });
}

async function apiGetMyCheckin(activityId, roundNumber, userId) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/checkins/me?round=${encodeURIComponent(roundNumber)}`, { auth: true });
}

async function apiSubmitDelay(payload) {
  return cfApi(`/api/activities/${encodeURIComponent(payload.activityId)}/delays`, { method: "POST", auth: true, body: payload });
}

async function apiGetMyRosterNumber(activityId, busLabel, userId) {
  const res = await cfApi(`/api/activities/${encodeURIComponent(activityId)}/me/roster-number?bus=${encodeURIComponent(busLabel || "")}`, { auth: true });
  return res ? res.rosterNumber : null;
}

/* ------------------------------------------------------------
   上車報到：/api checkin-log
   每筆一筆「上車登記」或「我在路上」：{ type, round, bus, u, roster, delay, t }
   u 是 userId 雜湊前 16 碼（前面加 h），不含名字；名字只有管理者向 /api 拿。
   ------------------------------------------------------------ */
async function checkinUserCode(userId) {
  const h = await hashUserId(userId);
  return h ? "h" + h.slice(0, 16) : null;
}

// 查詢 checkin-log；filters 例如 { activityId } 或 { activityId, u }。
// 讀不到回傳 null；查得到但沒資料回傳 []。
async function fetchCheckinLog(filters) {
  try {
    const qs = filters.u ? `?u=${encodeURIComponent(filters.u)}` : "";
    return await cfApi(`/api/activities/${encodeURIComponent(filters.activityId)}/checkin-log${qs}`, { auth: true });
  } catch (e) {
    console.warn("讀取 checkin-log 失敗", e);
    return null;
  }
}

async function loadCheckinLogVersioned(activityId) {
  const entries = await fetchCheckinLog({ activityId });
  if (entries === null) return null;
  const version = entries.reduce((m, e) => Math.max(m, Number(e.t) || 0), 0);
  return { entries, version, fromCache: false };
}

// 報到次數可能被重複使用（主表刪掉舊的第 2 次，又建立新的第 2 次）：
// 只算「這次報到建立之後」的紀錄。沒有建立時間的舊資料，用開始時間往前 12 小時當分界。
function roundCutoff(round) {
  if (!round) return 0;
  const c = Date.parse(round.createdAt || "");
  if (!isNaN(c)) return c - 60000;
  const s = Date.parse(round.startTime || "");
  return isNaN(s) ? 0 : s - 12 * 3600000;
}
function filterRoundEntries(entries, round, roundNumber) {
  const cut = roundCutoff(round);
  return (entries || []).filter(e => String(e.round) !== String(roundNumber) || Number(e.t) >= cut);
}

function fmtCheckinLogTime(t) {
  const d = new Date(Number(t));
  if (isNaN(d)) return "";
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// 晚到徽章（橘色）與時間計算：createdAt 可能是 "2026/12/30 07:32:00" 或 epoch t
function delayBadgeHtml(delay) {
  if (!delay) return "";
  const m = Number(delay.delayMinutes) || 0;
  return `<span style="flex:none;background:#fff3e0;color:#e08a00;border:1px solid #f5c877;border-radius:999px;padding:6px 12px;font-weight:800;font-size:13px;white-space:nowrap;">🚶 晚到 ${m} 分</span>`;
}
function delayTimeParts(delay) {
  if (!delay) return null;
  let t = Number(delay.t) || 0;
  if (!t && delay.createdAt) {
    const m = String(delay.createdAt).match(/(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/);
    if (m) t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
  }
  if (!t) return null;
  const p = n => String(n).padStart(2, "0");
  const d = new Date(t), eta = new Date(t + (Number(delay.delayMinutes) || 0) * 60000);
  return { hhmm: `${p(d.getHours())}:${p(d.getMinutes())}`, eta: `${p(eta.getHours())}:${p(eta.getMinutes())}` };
}

// 登記情形彙總算法：每人只算最新一筆登記；晚到回報也是每人最新一筆
function buildCheckinStatusFromLog(entries, roundNumber, names) {
  names = names || {};
  const latest = (type) => {
    const byU = {};
    entries.forEach(e => {
      if (e.type !== type || String(e.round) !== String(roundNumber)) return;
      if (!byU[e.u] || Number(e.t) > Number(byU[e.u].t)) byU[e.u] = e;
    });
    return Object.values(byU);
  };
  const checkins = latest("checkin");
  const byBus = {};
  checkins.forEach(e => {
    const bus = e.bus || "(未指定車次)";
    (byBus[bus] = byBus[bus] || []).push({
      u: e.u, busLabel: e.bus, rosterNumber: e.roster || "", createdAt: fmtCheckinLogTime(e.t),
      displayName: names[e.u] || "",
    });
  });
  const delays = latest("delay").map(e => ({
    u: e.u, busLabel: e.bus, delayMinutes: e.delay, rosterNumber: e.roster || "",
    roundNumber: Number(e.round) || 0, t: Number(e.t) || 0,
    createdAt: fmtCheckinLogTime(e.t), displayName: names[e.u] || "",
  }));
  const delayByU = {};
  delays.forEach(d => { delayByU[d.u] = d; });
  Object.values(byBus).forEach(list => list.forEach(row => { row.delay = delayByU[row.u] || null; }));
  return { total: checkins.length, byBus, delays };
}

// 未報到彙總：1 到各車預期人數之間，這一輪沒出現的項次；
// 名字從這個活動任何一輪「同一台車、同一個項次」最新回報的人去找
function buildMissingRosterFromLog(entries, round, roundNumber, names, rosters) {
  names = names || {};
  rosters = rosters || {};
  const expected = round.expectedCounts || {};
  const present = {}, history = {};
  const delayByBusRoster = {}, delayByU = {};
  entries.forEach(e => {
    if (e.type !== "delay" || String(e.round) !== String(roundNumber)) return;
    const d = { delayMinutes: Number(e.delay) || 0, rosterNumber: e.roster || "", busLabel: e.bus || "",
      roundNumber: Number(e.round) || 0, t: Number(e.t) || 0, createdAt: fmtCheckinLogTime(e.t) };
    const key = `${d.busLabel}|${String(d.rosterNumber).trim()}`;
    if (!delayByBusRoster[key] || d.t > delayByBusRoster[key].t) delayByBusRoster[key] = d;
    if (!delayByU[e.u] || d.t > delayByU[e.u].t) delayByU[e.u] = d;
  });
  const delayFor = (bus, no, u) => delayByBusRoster[`${bus}|${no}`] || (u ? delayByU[u] : null) || null;
  entries.forEach(e => {
    if (e.type !== "checkin") return;
    const bus = String(e.bus || ""), num = String(e.roster || "").trim();
    if (!num) return;
    if (String(e.round) === String(roundNumber)) (present[bus] = present[bus] || new Set()).add(num);
    history[bus] = history[bus] || {};
    if (!history[bus][num] || Number(e.t) > Number(history[bus][num].t)) history[bus][num] = e;
  });
  const byBus = {};
  (round.busLabels || []).forEach(bus => {
    // 有匯入乘客名單：以名單為準（不搭車的人不算未報到），名字用名單上的名字
    const roster = rosters[bus];
    if (roster && roster.passengers && roster.passengers.length) {
      const missing = sortRosterPassengers(roster.passengers)
        .filter(p => !p.noBus && !(present[bus] && present[bus].has(String(p.no))))
        .map(p => ({ rosterNumber: p.no, displayName: p.name, delay: delayFor(bus, p.no, "") }));
      if (missing.length) byBus[bus] = missing;
      return;
    }
    const count = Number(expected[bus]) || 0;
    if (!count) return;
    const missing = [];
    for (let i = 1; i <= count; i++) {
      const num = String(i);
      if (present[bus] && present[bus].has(num)) continue;
      const known = (history[bus] || {})[num];
      missing.push({ rosterNumber: i, u: known ? known.u : "", displayName: known ? (names[known.u] || "") : "",
        delay: delayFor(bus, i, known ? known.u : "") });
    }
    if (missing.length) byBus[bus] = missing;
  });
  return { byBus };
}

/* ------------------------------------------------------------
   乘客名單（/api rosters，依車號分組）
   ------------------------------------------------------------ */
// 給其他 AI 辨識名單圖片用的描述詞（匯入頁面有「複製描述詞」按鈕）
const ROSTER_AI_PROMPT = "請辨識我上傳的報到名單圖片（可能有好幾張），輸出成一份 JSON。規則如下：\n\n【一、車號】\n- 一張圖就是一台車。我可能一次給好幾張（每台車一張），也可能只給其中一張，都照同樣規則輸出。\n- 車號以圖片標題為準：標題裡有「(A車)」「(B車)」這類字樣，就用那個字母或數字。\n- 標題沒有寫車號時，才依我上傳的順序，依序當作 A、B、C 車。\n- 我上傳的順序可能是亂的，輸出時請依車號排序（A、B、C…）。\n\n【二、每一列輸出一位乘客】\n- no：「項次」欄的數字，輸出數字。\n- name：「姓名」欄去掉所有括號之後的文字，前後不要留空白。\n- note：姓名後面所有括號裡的文字，用「、」連接；沒有就輸出 \"\"。\n  括號可能是全形（）或半形()，也可能好幾個連在一起：\n  「歐文(不機)(不船)」→ name「歐文」、note「不機、不船」\n  「阿中(KEVIN友)」→ name「阿中」、note「KEVIN友」\n- leader：「備註」欄寫「車長」的人填 true，其他人填 false。\n- noBus：「項次」那一格是綠色底色的人填 true（代表不搭車），其他人填 false。\n  只看項次格的底色，不要依括號文字自己判斷。\n\n【三、房間（只有圖上有房型時才需要）】\n房型寫在「備註」欄（例如「雙人房」「4 人房」「6 人房」「雙人房（陽台）」「雙床房（好客文旅）」），\n而且常是合併儲存格，跨好幾列。同一個合併儲存格裡的所有人，就是同一間房。\n- 房號由你依序編，每台車各自從 1 開始：每張圖先看左欄由上到下，再看右欄由上到下，\n  每遇到一個新的房型儲存格，房號就加 1。不同車的房號可以重複（A 車第 1 間、B 車第 1 間是不同房間）。\n- 每位乘客加上：\n  roomNo：房號（數字）\n  roomType：房型文字，照圖上原樣\n  roomSize：這間房共有幾列乘客\n  roommates：同房其他人的項次（數字陣列，不含自己）\n- 圖上完全沒有房型時，roomNo、roomType 填 null，roomSize 填 0，roommates 填 []。\n- 例：項次 3、4 同一個「雙人房」，而且是第 2 間房 →\n  項次 3：roomNo 2、roomSize 2、roommates [4]\n  項次 4：roomNo 2、roomSize 2、roommates [3]\n\n【四、注意事項】\n- 照圖上原樣辨識，不要翻譯、不要改字。英文大小寫與空格照抄。\n- 項次如果有跳號（例如 18 之後直接是 20），就照圖上輸出，不要補號，也不要重新編號。\n- 一格裡有兩個人（例如「倫(高雄)+清(加床)」），保留成一筆：\n  name 寫「倫+清」，note 寫「倫:高雄、清:加床」。\n- 空白列不要輸出。\n- 看不清楚的字照最可能的辨識結果填寫，並在該筆加上 \"uncertain\": true。\n\n【五、輸出格式】只輸出 JSON，不要加任何說明文字：\n{\n  \"title\": \"活動標題（去掉車號的共同部分，例如「11/22陽光溫泉一日遊」）\",\n  \"buses\": [\n    { \"bus\": \"A\", \"title\": \"這張圖的完整標題\", \"leaderNo\": 1, \"count\": 44 }\n  ],\n  \"rooms\": [\n    { \"roomNo\": 1, \"bus\": \"A\", \"roomType\": \"雙人房\", \"members\": [1, 2] }\n  ],\n  \"passengers\": [\n    { \"bus\": \"A\", \"no\": 1, \"name\": \"獅子丸\", \"note\": \"\", \"leader\": false, \"noBus\": false,\n      \"roomNo\": 1, \"roomType\": \"雙人房\", \"roomSize\": 2, \"roommates\": [2] },\n    { \"bus\": \"A\", \"no\": 9, \"name\": \"歐文\", \"note\": \"不機、不船\", \"leader\": false, \"noBus\": true,\n      \"roomNo\": 5, \"roomType\": \"雙人房（陽台）\", \"roomSize\": 2, \"roommates\": [10] }\n  ]\n}\n沒有房型的活動，rooms 輸出 []。\n\n【六、輸出前請自我檢查】\n1. 每台車的 count，要等於那張圖上有名字的列數，也要等於 passengers 裡那台車的筆數。\n2. leaderNo 要等於那台車 leader 為 true 的人的項次；沒有車長填 null。\n3. rooms 裡每間房的 members，要跟同一台車乘客的 roommates 互相對得起來；\n   每位有房號的乘客都要出現在自己那台車的一間房裡，而且只出現一次。";

// 這個活動各車的乘客名單：{ A: { bus, title, leaderNo, passengers: [...] }, B: ... }；讀不到回傳 null
async function fetchRosters(activityId) {
  try {
    return await cfApi(`/api/activities/${encodeURIComponent(activityId)}/rosters`, { auth: true });
  } catch (e) { return null; }
}

async function apiSaveRoster(requestedBy, requestedByName, activityId, buses) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/rosters`,
    { method: "PUT", auth: true, body: { buses, displayName: requestedByName } });
}

// 依項次排序，不搭車的人放最後
function sortRosterPassengers(list) {
  return [...list].sort((a, b) => (a.noBus === b.noBus ? 0 : a.noBus ? 1 : -1) || (Number(a.no) - Number(b.no)));
}

// 解析 AI 輸出的 JSON（容許前後有 ```json 這類文字），整理成 { title, buses: { A: {...} } }
function parseRosterJson(text) {
  let t = String(text || "").trim();
  const start = t.indexOf("{"), startArr = t.indexOf("[");
  if (startArr >= 0 && (start < 0 || startArr < start)) t = t.slice(startArr, t.lastIndexOf("]") + 1);
  else if (start >= 0) t = t.slice(start, t.lastIndexOf("}") + 1);
  const data = JSON.parse(t);
  const passengers = Array.isArray(data) ? data : (data.passengers || []);
  if (!passengers.length) throw new Error("JSON 裡找不到 passengers（乘客清單）");
  const meta = {};
  (data.buses || []).forEach(b => { if (b && b.bus != null) meta[String(b.bus).trim()] = b; });
  const buses = {};
  passengers.forEach(p => {
    const bus = String(p.bus == null ? "A" : p.bus).trim().replace(/車$/, "") || "A";
    const m = meta[bus] || {};
    buses[bus] = buses[bus] || { bus, title: m.title || data.title || "", expectedCount: m.count != null ? Number(m.count) : null,
      expectedLeaderNo: m.leaderNo != null ? Number(m.leaderNo) : null, passengers: [] };
    buses[bus].passengers.push({
      no: Number(p.no) || 0, name: String(p.name || "").trim(), note: String(p.note || "").trim(),
      leader: !!p.leader, noBus: !!p.noBus, uncertain: !!p.uncertain,
      roomNo: p.roomNo == null || p.roomNo === "" ? null : Number(p.roomNo),
      roomType: p.roomType || null, roomSize: Number(p.roomSize) || 0,
      roommates: Array.isArray(p.roommates) ? p.roommates.map(Number) : [],
    });
  });
  return { title: data.title || "", buses };
}

// 依房號重新計算每個人的同房人數與室友（手動改過房號之後用）
function recomputeRooms(buses) {
  Object.values(buses).forEach(b => {
    const byRoom = {};
    b.passengers.forEach(p => { if (p.roomNo != null && !isNaN(p.roomNo)) (byRoom[p.roomNo] = byRoom[p.roomNo] || []).push(p); });
    b.passengers.forEach(p => {
      const mates = p.roomNo != null ? (byRoom[p.roomNo] || []) : [];
      p.roomSize = mates.length;
      p.roommates = mates.filter(x => x !== p).map(x => x.no);
    });
  });
}

// 匯入前的檢查：回傳問題清單（不擋存檔，只提醒）
function checkRosterProblems(buses) {
  const problems = [];
  Object.values(buses).forEach(b => {
    const seen = {};
    b.passengers.forEach(p => {
      if (!p.name) problems.push(`${b.bus} 車項次 ${p.no || "?"} 沒有名字`);
      if (!p.no) problems.push(`${b.bus} 車「${p.name}」沒有項次`);
      if (p.no && seen[p.no]) problems.push(`${b.bus} 車項次 ${p.no} 重複`);
      seen[p.no] = true;
    });
    if (b.expectedCount != null && b.expectedCount !== b.passengers.length)
      problems.push(`${b.bus} 車：AI 說有 ${b.expectedCount} 人，實際辨識出 ${b.passengers.length} 人`);
    const leaders = b.passengers.filter(p => p.leader);
    if (leaders.length > 1) problems.push(`${b.bus} 車有 ${leaders.length} 位車長`);
    const unsure = b.passengers.filter(p => p.uncertain).length;
    if (unsure) problems.push(`${b.bus} 車有 ${unsure} 筆 AI 不確定（黃底），請特別確認`);
  });
  return problems;
}

/* ------------------------------------------------------------
   車上點歌（公開表 song-log / song-dj）
   ------------------------------------------------------------ */
const SONG_LOOKUP_URL = "https://song.corp.com.tw/songs.aspx?company=" + encodeURIComponent("音圓") + "&lang=" + encodeURIComponent("國");
// 音圓分類直達：語言 lang 單字代碼＋分類 nav，點了直接開該頁，不必在音圓站內一層層點（40 人同時開站很 lag）
const SONG_LANGS = [["國","國語"],["台","台語"],["日","日文"],["英","英文"],["客","客家"],["粵","粵語"],["山","山地歌"],["兒","兒歌"]];
const SONG_NAVS = ["新歌速遞","新歌合唱","新歌排行","點播排行","合唱排行","全部合唱","一字部","二字部","三字部","四字部","五字部","六字部","七字部","八字部","九字部","十字部","十字部以上"];
function songLookupUrl(lang, nav) {
  let u = "https://song.corp.com.tw/songs.aspx?company=" + encodeURIComponent("音圓") + "&lang=" + encodeURIComponent(lang || "國");
  if (nav && nav !== "新歌速遞") u += "&nav=" + encodeURIComponent(nav);
  return u;
}
function songSingerUrl(name) {
  return "https://song.corp.com.tw/singer.aspx?company=" + encodeURIComponent("音圓") + "&singer=" + encodeURIComponent(String(name || "").trim());
}
// 依編號查音圓（編輯歌名/歌手時人工確認 AI 結果用）
function songKeywordUrl(no) {
  return "https://song.corp.com.tw/songs.aspx?company=" + encodeURIComponent("音圓") + "&keyword=" + encodeURIComponent(String(no || "").trim());
}
// 歌手搜尋歷史（本機）：[{name,count,at}]，最近在前
function readSingerHistory() { try { const v = JSON.parse(localStorage.getItem("songSingerHistory") || "[]"); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
function recordSingerHistory(name) {
  name = String(name || "").trim().slice(0, 30); if (!name) return readSingerHistory();
  const list = readSingerHistory(); const hit = list.find(x => x.name === name);
  if (hit) { hit.count = (hit.count || 1) + 1; hit.at = Date.now(); } else list.unshift({ name, count: 1, at: Date.now() });
  list.sort((a, b) => b.at - a.at);
  const out = list.slice(0, 12);
  try { localStorage.setItem("songSingerHistory", JSON.stringify(out)); } catch (e) {}
  return out;
}
// 熱門歌手：大家常點的原唱累計＋本機搜尋次數
function hotSingers(popular) {
  const score = {};
  (popular || []).forEach(x => String(x.singer || "").split(/[+＋、/]/).map(v => v.trim()).filter(Boolean)
    .forEach(n => { score[n] = (score[n] || 0) + (Number(x.count) || 1); }));
  readSingerHistory().forEach(x => { score[x.name] = (score[x.name] || 0) + (x.count || 1) * 2; });
  return Object.keys(score).sort((a, b) => score[b] - score[a]).slice(0, 10);
}
// 曲號補歌名/歌手（Cloudflare 存，GAS 事件不動）：讀這台車的補填清單＋依曲號的全域歌名資料／儲存一筆
// 回傳 { items: 這台車每一首點歌的補填, catalog: [{no,title,singer}] 依曲號（大家常點／我的歌單也用這份） }
async function fetchSongInfoOverrides(activityId, bus) {
  try {
    const r = await cfApi(`/api/activities/${encodeURIComponent(activityId)}/song-info?bus=${encodeURIComponent(bus)}`, { auth: true });
    return { items: (r && r.items) || [], catalog: (r && r.catalog) || [], missing: (r && r.missing) || [],
      playback: (r && r.playback) || { paused: false, songId: "" }, claps: (r && r.claps) || [] };
  } catch (e) { return null; }
}
// 三頁版狀態（存 Cloudflare）：action=pause 暫停/播放、clap 鼓掌批次、duration 計時秒數
async function saveSongState(activityId, bus, body) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/song-state`, { method: "POST", auth: true, body: Object.assign({ bus }, body) });
}
function songDurationText(sec) {
  sec = Math.round(Number(sec)) || 0;
  if (!sec) return "";
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}
async function saveSongInfo(activityId, bus, item) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/song-info`, { method: "POST", auth: true, body: Object.assign({ bus }, item) });
}
// 編輯時查 AI（Gemini 搜尋）：回 {found,title,singer,note}，只填欄位、人工查音圓確認後才儲存
async function lookupSongAi(activityId, no) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/song-lookup-ai`, { method: "POST", auth: true, body: { no } });
}
// 無此歌曲記錄：遙控器的人標「沒這首歌」寫入；之後查到有歌就清掉
async function recordSongMissing(activityId, no, missing) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/song-missing`, { method: "POST", auth: true, body: { no, missing: missing !== false } });
}
const SONG_STATUS_LABEL = { pending: "等輸入機台", queued: "已上機等唱", playing: "正在唱", done: "已唱完", missing: "無此歌曲", cancelled: "已取消", cleared: "已清空" };
const SONG_CLEAR_MINUTES_PER_SONG = 5; // 遙控器交出後：未唱完首數（含正在唱）× 5 分鐘沒人接手就清空

function gvizUrl(tab, tq) {
  return `https://docs.google.com/spreadsheets/d/${CONFIG.PUBLIC_SHEET_ID}/gviz/tq?tqx=out:json&headers=1` +
    `&sheet=${encodeURIComponent(tab)}&tq=${encodeURIComponent(tq)}&_t=${Date.now()}`;
}
// gviz 查詢 → 二維陣列（每列每欄的值）；讀不到回傳 null
async function gvizRows(tab, tq) {
  if (!CONFIG.PUBLIC_SHEET_ID) return null;
  try {
    const res = await fetch(gvizUrl(tab, tq), { cache: "no-store" });
    if (!res.ok) return null;
    const data = parseGvizResponse(await res.text());
    if (data.status === "error" || !data.table) return null;
    return (data.table.rows || []).map(r => (r.c || []).map(c => (c ? c.v : null)));
  } catch (e) { return null; }
}
const gvizEsc = v => String(v).replace(/'/g, "");

// 這台車的所有點歌事件（先比版本，沒變就用本機暫存）
async function loadSongLogVersioned(activityId, bus) {
  const key = `song-log:${activityId}:${bus}`;
  const versions = await getPublicVersions(true);
  const v = versions ? Number(versions[key] || 0) : null;
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem("pub:" + key) || "null"); } catch (e) {}
  if (v != null && cached && Array.isArray(cached.events) && Number(cached.v) >= v) return cached.events;
  const rows = await gvizRows("song-log", `select C where A = '${gvizEsc(activityId)}:${gvizEsc(bus)}'`);
  if (rows === null) return cached ? cached.events : null;
  const events = rows.map(r => { try { return JSON.parse(r[0]); } catch (e) { return null; } }).filter(Boolean);
  if (v != null) { try { localStorage.setItem("pub:" + key, JSON.stringify({ v, events })); } catch (e) {} }
  return events;
}

// 事件 → 排隊清單。同一首（同 id）只算第一次；取消只有點歌本人有效；
// 「正在唱」只會有一首，換下一首時上一首自動變成唱完了。
// 遙控器（type: "dj"）：交出時記下當時未唱完的首數 N（含正在唱），N × 5 分鐘內沒人再拿起遙控器，
// 交出前已存在的歌（正在唱／排隊中／已輸入）就變成「已清空」，避免正在唱的歌沒人按結束永久卡住。
// 交出後才點的歌不受這次清空影響。
// 回傳的陣列多一個 meta：{ paused: { since, count, clearAt } }（目前暫停中、還沒清空時）
function deriveSongQueue(events, now) {
  now = now || Date.now();
  const list = [], byId = {}, pendingEdits = {}, pendingEditsByNo = {};
  let release = null; // { t, count }
  let lastDj = null;   // 最後一次拿起／交出遙控器
  const activeNow = () => list.filter(x => x.status === "pending" || x.status === "queued" || x.status === "playing");
  const applyClearIfDue = (t) => {
    if (!release) return;
    const clearAt = release.t + release.count * SONG_CLEAR_MINUTES_PER_SONG * 60000;
    if (t >= clearAt) {
      list.forEach(x => { if ((x.status === "pending" || x.status === "queued" || x.status === "playing") && Number(x.t) <= release.t) { x.status = "cleared"; x.statusT = clearAt; } });
      release = null;
    }
  };
  [...events].sort((a, b) => Number(a.t) - Number(b.t)).forEach(e => {
    applyClearIfDue(Number(e.t));
    if (e.type === "dj") {
      lastDj = { act: e.act, t: Number(e.t) };
      if (e.act === "release") release = { t: Number(e.t), count: activeNow().length };
      else if (e.act === "claim") release = null;
    } else if (e.type === "req") {
      if (byId[e.id]) return;
      byId[e.id] = Object.assign({}, e, { status: "pending", statusT: e.t });
      if (pendingEditsByNo[String(e.no)]) Object.assign(byId[e.id], pendingEditsByNo[String(e.no)]);
      if (pendingEdits[e.id]) Object.assign(byId[e.id], pendingEdits[e.id]);
      list.push(byId[e.id]);
    } else if (e.type === "edit") {
      // 編輯歌名/歌手：帶 id 改那一首點歌；帶 no 改同曲號的每一首（大家常點補的資料）。
      // 欄位有給就整欄取代（給空字串＝清掉填錯的），沒給才不動。
      const patch = {};
      if (e.title !== undefined) patch.title = e.title || "";
      if (e.singer !== undefined) patch.singer = e.singer || "";
      if (e.id) {
        if (byId[e.id]) Object.assign(byId[e.id], patch); else pendingEdits[e.id] = Object.assign(pendingEdits[e.id] || {}, patch);
      }
      if (e.no) {
        pendingEditsByNo[String(e.no)] = Object.assign(pendingEditsByNo[String(e.no)] || {}, patch);
        list.forEach(x => { if (String(x.no) === String(e.no)) Object.assign(x, patch); });
      }
    } else if (e.type === "cancel") {
      const r = byId[e.id];
      if (r && r.u === e.u && (r.status === "pending" || r.status === "queued")) { r.status = "cancelled"; r.statusT = e.t; }
    } else if (e.type === "status") {
      const r = byId[e.id];
      if (!r || r.status === "cancelled") return;
      if (e.status === "playing") list.forEach(x => { if (x !== r && x.status === "playing") { x.status = "done"; x.statusT = e.t; } });
      r.status = e.status; r.statusT = e.t;
    }
  });
  applyClearIfDue(now);
  list.meta = { lastDj: lastDj };
  if (release) list.meta.paused = { since: release.t, count: release.count,
    clearAt: release.t + release.count * SONG_CLEAR_MINUTES_PER_SONG * 60000 };
  return list;
}

// 解析從音圓網頁選取複製的文字，可以一次好幾首。支援兩種格式：
//   分行：431891 ↵ 一切都好 ↵ 115-10 ↵ 鄭沐晴（編號一行、歌名一行、代碼一行、原唱一行）
//   同一行：410841 只你 115-11 顏人中
// 「115-10」這種代碼會自動忽略。回傳 [{ no, title, singer }]
function parseSongPaste(text) {
  const codeRe = /^\d{2,4}\s*[-–—－]\s*\d{1,3}$/;
  const lines = String(text || "").split(/\r?\n/).map(l => l.replace(/^[>\s]+/, "").trim()).filter(Boolean);
  const songs = [];
  let cur = null;
  lines.forEach(l => {
    const one = l.match(/^(\d{4,8})\s+(.+)$/);
    if (/^\d{4,8}$/.test(l)) {
      cur = { no: l, rest: [] };
      songs.push(cur);
    } else if (one) {
      // 同一行格式：編號 歌名 [代碼] [原唱]
      const tokens = one[2].split(/\s+/);
      const ci = tokens.findIndex(t => codeRe.test(t));
      const title = (ci >= 0 ? tokens.slice(0, ci) : tokens).join(" ");
      const singer = ci >= 0 ? tokens.slice(ci + 1).join(" ") : "";
      cur = { no: one[1], rest: [title].concat(singer ? [singer] : []) };
      songs.push(cur);
    } else if (cur && !codeRe.test(l)) {
      cur.rest.push(l);
    }
  });
  return songs.map(x => ({ no: x.no, title: (x.rest[0] || "").slice(0, 60), singer: x.rest.slice(1).join(" ").slice(0, 60) }));
}

function songKeyText(s) {
  const parts = [];
  if (Number(s.keyShift)) parts.push(`${Number(s.keyShift) > 0 ? "升" : "降"} ${Math.abs(Number(s.keyShift))} Key`);
  if (s.keyGender) parts.push(`${s.keyGender} Key`);
  return parts.join("、");
}

/* ------------------------------------------------------------
   歌曲資料（公開表 songs 分頁，管理者手動維護：A 編號、B 歌名、C 原唱，第 1 列是標題）
   點歌時沒填歌名／原唱，就用這裡的資料補上；輸入編號時也會自動帶入。
   每個編號查過就記在手機 6 小時，不會一直重複查。
   ------------------------------------------------------------ */
const SONG_CATALOG_TTL_MS = 6 * 3600 * 1000;
const _songCatalogMem = {};
function readSongCatalogCache() { try { return JSON.parse(localStorage.getItem("songCatalog") || "{}"); } catch (e) { return {}; } }
async function lookupSongCatalog(numbers) {
  const want = Array.from(new Set((numbers || []).map(n => String(n || "").trim()).filter(n => /^\d{1,10}$/.test(n))));
  const cache = readSongCatalogCache();
  const out = {}, missing = [];
  want.forEach(n => {
    const c = _songCatalogMem[n] || cache[n];
    if (c && Date.now() - c.at < SONG_CATALOG_TTL_MS) out[n] = c;
    else missing.push(n);
  });
  for (let i = 0; i < missing.length; i += 40) {
    const chunk = missing.slice(i, i + 40);
    // 編號欄是純文字用 matches；被 Sheets 當成數字時改用數字比對
    let rows = await gvizRows("songs", `select A, B, C where A matches '${chunk.join("|")}'`);
    if (!rows) rows = await gvizRows("songs", `select A, B, C where ${chunk.map(n => `A = ${Number(n)}`).join(" or ")}`);
    if (!rows) break; // 還沒建立 songs 分頁或讀不到：就不補
    const found = {};
    rows.forEach(r => { if (r[0] != null) found[String(r[0]).replace(/\.0$/, "")] = { title: r[1] || "", singer: r[2] || "" }; });
    chunk.forEach(n => {
      const v = Object.assign({ title: "", singer: "" }, found[n] || {}, { at: Date.now() });
      _songCatalogMem[n] = v; cache[n] = v; out[n] = v;
    });
  }
  try { localStorage.setItem("songCatalog", JSON.stringify(cache)); } catch (e) {}
  return out;
}
// 把清單裡沒有歌名／原唱的歌，用歌曲資料補上（原本有填的不動）
async function fillSongInfo(list) {
  const need = (list || []).filter(x => x && (!x.title || !x.singer)).map(x => x.no);
  if (!need.length) return false;
  const cat = await lookupSongCatalog(need);
  let changed = false;
  list.forEach(x => {
    const c = x && cat[String(x.no)];
    if (!c) return;
    if (!x.title && c.title) { x.title = c.title; changed = true; }
    if (!x.singer && c.singer) { x.singer = c.singer; changed = true; }
  });
  return changed;
}

// 我點過的歌（所有活動），最近點的在前面：[{ no, title, singer, count }]
async function fetchMySongs(userId) {
  const u = await checkinUserCode(userId);
  if (!u) return null;
  const [rows, hides] = await Promise.all([
    gvizRows("song-log",
      `select F, max(H), max(I), count(A), max(B) where E = '${gvizEsc(u)}' and G = 'req' group by F order by max(B) desc limit 80`),
    gvizRows("song-log", `select C where E = '${gvizEsc(u)}' and G = 'cancel'`),
  ]);
  if (!rows) return null;
  // 從「我的歌單」移除：記成 id 為 hide:<編號> 的取消事件；移除之後又點同一首，就會再出現
  const hiddenAt = Object.assign({}, readLocalHiddenSongs());
  (hides || []).forEach(r => {
    try {
      const e = JSON.parse(r[0]);
      const m = String(e.id || "").match(/^hide:(\d+)$/);
      if (m) hiddenAt[m[1]] = Math.max(hiddenAt[m[1]] || 0, Number(e.t) || 0);
    } catch (err) {}
  });
  return rows
    .map(r => ({ no: r[0], title: r[1] || "", singer: r[2] || "", count: Number(r[3]) || 0, lastAt: Date.parse(r[4]) || 0 }))
    .filter(x => !(hiddenAt[x.no] && hiddenAt[x.no] >= x.lastAt))
    .slice(0, 50);
}

// 本機剛移除、公開表還沒更新到的歌（避免畫面又跳回來）
function readLocalHiddenSongs() { try { return JSON.parse(localStorage.getItem("songHidden") || "{}"); } catch (e) { return {}; } }
function hideMySong(activityId, bus, userId, no) {
  const h = readLocalHiddenSongs();
  h[no] = Date.now();
  try { localStorage.setItem("songHidden", JSON.stringify(h)); } catch (e) {}
  queueSongAction("cancelSong", { activityId, bus, userId, id: `hide:${no}` });
}

// 大家常點（所有活動累計）
async function fetchPopularSongs() {
  const rows = await gvizRows("song-log",
    `select F, max(H), max(I), count(A) where G = 'req' group by F order by count(A) desc limit 30`);
  return rows ? rows.map(r => ({ no: r[0], title: r[1] || "", singer: r[2] || "", count: Number(r[3]) || 0 })) : null;
}

/* 送出暫存：點歌／取消／改狀態先記在手機，背景送給 GAS，失敗隨機延遲重送（避免大家同時重送又撞在一起） */
const SONG_OUTBOX_KEY = "songOutbox";
function readSongOutbox() { try { return JSON.parse(localStorage.getItem(SONG_OUTBOX_KEY) || "[]"); } catch (e) { return []; } }
function writeSongOutbox(list) { try { localStorage.setItem(SONG_OUTBOX_KEY, JSON.stringify(list)); } catch (e) {} }
// 防霸麥：同一個人在同一台車，每 30 秒才送出一首；連續點的歌先在手機上排隊，時間到才上傳
const SONG_GAP_MS = 30000;
function songGapKey(p) { return `songLastReqAt:${p.activityId}:${p.bus}`; }
function queueSongAction(action, payload) {
  const list = readSongOutbox();
  let notBefore = 0;
  if (action === "requestSong") {
    let last = 0;
    try { last = Number(localStorage.getItem(songGapKey(payload)) || 0); } catch (e) {}
    notBefore = Math.max(Date.now(), last ? last + SONG_GAP_MS : 0);
    try { localStorage.setItem(songGapKey(payload), String(notBefore)); } catch (e) {}
  }
  list.push({ key: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, action, payload, tries: 0, next: 0, notBefore });
  writeSongOutbox(list);
  flushSongOutbox();
  return notBefore;
}
// 還沒送出的點歌（排隊等 30 秒的）可以直接在手機上取消
function removeQueuedSong(id) {
  writeSongOutbox(readSongOutbox().filter(i => !(i.action === "requestSong" && i.payload.id === id)));
}
let _songFlushing = false;
async function flushSongOutbox(onChange) {
  if (_songFlushing) return;
  _songFlushing = true;
  try {
    const list = readSongOutbox();
    const results = {}; // key → 這一輪處理的結果
    for (const item of list) {
      if (item.failed || Date.now() < item.next || Date.now() < (item.notBefore || 0)) { results[item.key] = item; continue; }
      try {
        await apiPost(item.action, item.payload);
        item.done = true;
        if (item.action === "requestSong") { try { localStorage.setItem(songGapKey(item.payload) + ":sent", String(Date.now())); } catch (e) {} }
      } catch (e) {
        item.tries++;
        item.lastError = e.message;
        // 第 1 次 1～3 秒、第 2 次 3～6 秒…，加上隨機時間錯開
        item.next = Date.now() + (item.tries * 2000) + Math.random() * 3000;
        // 不是「人太多」這類暫時性錯誤（例如不是點歌人、編號不對），就不再重送
        if (/狀態不正確/.test(e.message) && item.action === "setSongStatus" && item.payload.status === "pending") {
          // GAS 還是舊版、不認得「退回排隊」：改成「已點歌」，至少回到排隊中
          item.payload.status = "queued"; item.tries = 0; item.next = 0;
        } else if (item.tries >= 8 || /點歌人|遙控器|編號|狀態不正確|缺少/.test(e.message)) item.failed = true;
      }
      results[item.key] = item;
    }
    // 送出過程中可能又有新的點歌加進來：重新讀一次，只移除這一輪送成功的、更新失敗的，不要蓋掉新加的
    const fresh = readSongOutbox().map(i => results[i.key] || i).filter(i => !i.done);
    writeSongOutbox(fresh);
    if (fresh.some(i => !i.failed && Date.now() >= i.next && Date.now() >= (i.notBefore || 0))) setTimeout(() => flushSongOutbox(onChange), 0);
    if (onChange) onChange();
  } finally {
    _songFlushing = false;
  }
}

async function apiClaimSongDj(p) { return apiPost("claimSongDj", p); }
async function apiReleaseSongDj(p) { return apiPost("releaseSongDj", p); }

// 這台車的點歌人 { nick, since, u }，沒有回傳 null
async function fetchSongDj(activityId, bus) {
  const all = await fetchPublicJson("song-dj");
  return (all && all[`${activityId}:${bus}`]) || null;
}

function songPageUrl(activityId, bus, dj) {
  return `https://liff.line.me/${RUNTIME.liffId}/index.html?page=song&activityId=${encodeURIComponent(activityId)}` +
    `&bus=${encodeURIComponent(bus)}${dj ? "&dj=1" : ""}`;
}

// 管理者分享「某台車的點歌入口」flex（一台車一張）
async function shareSongEntry(activity, bus) {
  try { await loadConfig(); } catch (e) {}
  const ok = await ensureLiff();
  if (ok && reopenInLiffIfNeeded(`index.html?page=song&activityId=${encodeURIComponent(activity.id)}`)) return;
  if (!ok || !liff.isApiAvailable("shareTargetPicker")) { alert("目前環境不支援 LINE 分享"); return; }
  const bubble = {
    type: "bubble",
    body: { type: "box", layout: "vertical", spacing: "sm", contents: [
      { type: "text", text: `🎤 ${bus} 車點歌`, weight: "bold", size: "xl" },
      { type: "text", text: flexText(`${activity.date || ""}｜${activity.title || ""}`, "旅行活動", 80), size: "sm", color: "#888888", wrap: true },
      { type: "text", text: "按「我要點歌」輸入音圓編號就能點歌。", size: "xs", color: "#666666", wrap: true, margin: "md" },
      { type: "text", text: "拿遙控器的人：坐司機旁邊，用遙控器幫大家輸入歌曲。沒人拿遙控器時可以先點，有人拿起來就開始排隊。", size: "xs", color: "#999999", wrap: true },
    ] },
    footer: { type: "box", layout: "vertical", spacing: "sm", contents: [
      { type: "button", style: "primary", color: "#17233D", height: "sm",
        action: { type: "uri", label: "🎵 我要點歌", uri: songPageUrl(activity.id, bus, false) } },
      { type: "button", style: "secondary", height: "sm",
        action: { type: "uri", label: "📄 活動詳情",
          uri: `https://liff.line.me/${RUNTIME.liffId}/index.html?page=detail&id=${encodeURIComponent(activity.id)}` } },
      { type: "button", style: "secondary", height: "sm",
        action: { type: "uri", label: "🎛️ 我要拿遙控器", uri: songPageUrl(activity.id, bus, true) } },
    ] },
  };
  try {
    await liff.shareTargetPicker([{ type: "flex", altText: `🎤 ${bus} 車點歌`, contents: bubble }]);
  } catch (e) { reportShareError(e); }
}

function openSongLookup(url) {
  const target = typeof url === "string" && url ? url : SONG_LOOKUP_URL;
  try {
    if (window.liff && liff.openWindow) { liff.openWindow({ url: target, external: true }); return; }
  } catch (e) {}
  window.open(target, "_blank");
}

async function apiGetCheckinNames(requestedBy, activityId) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/checkin-names`, { auth: true });
}

async function apiGetMissingRoster(requestedBy, activityId, roundNumber) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/checkin-rounds/${encodeURIComponent(roundNumber)}/missing`, { auth: true });
}

// 用文字訊息（不是 flex）透過 LINE 的好友/群組選擇器傳送出去，讓管理者可以指定
// 傳給特定一個人或某個群組（例如把未報到名單傳給某台車的車長）
async function shareTextToTarget(text) {
  const ok = await ensureLiff();
  if (!ok || !liff.isApiAvailable("shareTargetPicker")) {
    alert("目前環境不支援 LINE 分享，改為複製文字。");
    try { await navigator.clipboard.writeText(text); alert("已複製到剪貼簿"); } catch (e) {}
    return;
  }
  try {
    await liff.shareTargetPicker([{ type: "text", text }]);
  } catch (e) { console.error(e); }
}

async function apiGetRegistrations(requestedBy, activityId) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/registrations`, { auth: true });
}

// 統一解析「這筆資料要顯示的名字」：有 displayName 就直接用；
// 只有 serial 就查 nameMap（目前呼叫端都傳空物件），查不到顯示序號本身。
function resolveDisplayName(entry, nameMap) {
  if (entry.displayName) return entry.displayName;
  if (entry.serial != null) return (nameMap && nameMap[entry.serial]) || `序號 ${entry.serial}`;
  return "(未提供名稱)";
}

function checkinTypeLabel(t) { return t === "departure" ? "出發報到" : "上車報到"; }

// "HH:MM" 字串加上幾分鐘，回傳新的 "HH:MM" 字串（單純字串運算，不用建立完整 Date 物件）
function addMinutesToTimeStr(hhmm, minutes) {
  if (!hhmm) return "";
  const [h, m] = hhmm.split(":").map(Number);
  const total = h * 60 + m + minutes;
  const nh = Math.floor(((total % 1440) + 1440) % 1440 / 60);
  const nm = ((total % 60) + 60) % 60;
  return `${String(nh).padStart(2, "0")}:${String(nm).padStart(2, "0")}`;
}

// 把 ISO 日期時間字串格式化成適合顯示的 "M/D HH:MM"（帶日期，避免「只顯示時間」在跨日
// 報到時看起來語意不清楚——這也是這次修正日期歧義 bug 之後，順便讓顯示更明確的地方）
// 分鐘數防呆：試算表欄位被設成日期格式時，5 會被讀成 1900/1/4 這種日期，轉成數字變成天文數字，
// 算出來的時間超出 JavaScript 可表示的範圍（Invalid Date），Safari 一格式化就整頁出錯。
// 不合理的值（不是數字、負數、超過 600 分鐘）一律當 0。
function safeMinutes(v) {
  const n = Number(v);
  return isFinite(n) && n >= 0 && n <= 600 ? n : 0;
}

function fmtCheckinDateTime(iso) {
  if (!iso) return "";
  const d = iso instanceof Date ? iso : new Date(iso);
  if (isNaN(d)) return "";
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function buildCheckinBubble(activity, round, busLabel, busIndex) {
  const stagger = safeMinutes(round.staggerMinutes);
  let busStartIso = round.startTime;
  if (stagger > 0 && round.startTime) {
    const shifted = new Date(new Date(round.startTime).getTime() + busIndex * stagger * 60000);
    // new Date(壞掉的字串) 回傳的是「內部無效但依然是物件」的 Invalid Date，不是 null，
    // 呼叫 .toISOString() 在 Safari 上會直接丟例外——先檢查有效性，無效就沿用原始值，
    // 讓 fmtCheckinDateTime() 自己處理（它內部已經有 isNaN 防呆，會回傳空字串）。
    busStartIso = isNaN(shifted.getTime()) ? round.startTime : shifted.toISOString();
  }
  const timeText = busStartIso && round.endTime ? `${fmtCheckinDateTime(busStartIso)} ~ ${fmtCheckinDateTime(round.endTime)}` : "";
  const bodyContents = [
    { type: "text", text: `${activity.date}${activity.title}`, weight: "bold", size: "md", wrap: true },
    { type: "text", text: `第 ${round.roundNumber} 次｜${checkinTypeLabel(round.checkinType)}`, size: "sm", color: "#666666", margin: "sm" },
    { type: "text", text: `${busLabel} 車`, weight: "bold", size: "xxl", color: "#2F7A72", margin: "md" },
  ];
  if (timeText) bodyContents.push({ type: "text", text: `報到時間：${timeText}`, size: "sm", color: "#666666", margin: "md" });
  return {
    type: "bubble",
    body: { type: "box", layout: "vertical", spacing: "sm", contents: bodyContents },
    footer: {
      type: "box", layout: "vertical", spacing: "sm",
      contents: [
        { type: "button", style: "primary", color: "#17233D",
          action: { type: "uri", label: "上車報到", uri: registerUrl(activity.id, "checkin", { round: round.roundNumber, bus: busLabel }) } },
        { type: "box", layout: "horizontal", spacing: "sm", contents: [
          { type: "button", style: "secondary", height: "sm",
            action: { type: "uri", label: "登記情形", uri: registerUrl(activity.id, "checkinStatus", { round: round.roundNumber }) } },
          { type: "button", style: "secondary", height: "sm",
            action: { type: "uri", label: "活動詳情", uri: detailUrl(activity) } },
        ] },
      ],
    },
  };
}

// 多台車一次發「一則」flex，裡面是可以左右滑動的 carousel，每台車各自一頁，不是分成好幾則訊息
function buildCheckinCarousel(activity, round) {
  const bubbles = round.busLabels.map((bus, i) => buildCheckinBubble(activity, round, bus, i));
  return bubbles.length === 1 ? bubbles[0] : { type: "carousel", contents: bubbles };
}

async function shareCheckinRound(activity, round) {
  const ok = await ensureLiff();
  if (!ok || !liff.isApiAvailable("shareTargetPicker")) {
    alert("目前環境不支援 LINE 分享");
    return;
  }
  try {
    await liff.shareTargetPicker([
      { type: "flex", altText: `【${checkinTypeLabel(round.checkinType)}】${activity.title} 第${round.roundNumber}次`, contents: buildCheckinCarousel(activity, round) },
    ]);
  } catch (e) { console.error(e); }
}

/* ============================================================
   分享行程（單日）＋群友建議＋讚
   Flex carousel：第1頁當天時間表，後依地點/景點/餐廳小吃/住宿分類卡
   （分類卡只列有連結的項目，群友建議照常）；
   連結小按鈕放名稱後同列；群友建議依讚數排序。
   分類關鍵字自動分，行首 [地點]/[景點]/[餐廳]/[住宿] 可覆寫。
   住宿連住：只列一處視為連住，之後每天往前找最近住宿顯示。
   ============================================================ */
const DAY_CATEGORIES = [
  { key: "place", label: "地點", icon: "📍" },
  { key: "spot", label: "景點", icon: "🌿" },
  { key: "food", label: "餐廳/小吃", icon: "🍽️" },
  { key: "stay", label: "住宿", icon: "🏨" },
];
// 分類標籤只作分類用，顯示時剝除（detail/當日頁/Flex/調查地點名稱一致）
function stripCategoryTag(name) {
  return String(name || "").replace(/^\s*\[(地點|景點|餐廳|小吃|住宿)\]\s*/, "");
}
function classifyItineraryItem(name) {
  const m = String(name || "").match(/^\s*\[(地點|景點|餐廳|小吃|住宿)\]\s*/);
  if (m) return { category: m[1] === "地點" ? "place" : m[1] === "景點" ? "spot" : m[1] === "住宿" ? "stay" : "food",
    name: String(name).slice(m[0].length).trim() };
  const n = String(name || "");
  if (/飯店|民宿|旅館|酒店|住宿|渡假村|度假村|青年旅舍|背包客棧/.test(n)) return { category: "stay", name: n };
  if (/餐廳|小吃|午餐|晚餐|早餐|夜市|食堂|麵|飯|咖啡|茶|燒烤|火鍋|私廚|炸雞|便當|市場/.test(n)) return { category: "food", name: n };
  if (/集合|捷運|車站|出口|機場|碼頭|轉運站|高鐵|火車站|號站/.test(n)) return { category: "place", name: n };
  return { category: "spot", name: n };
}
// 名稱括號 memo：名稱中 (...)／（...） 內容抽出當小字 memo 顯示在名稱下方，
// 名稱本身去掉括號段。例如「台東千富大飯店(近台東火車站)」→ 名稱「台東千富大飯店」、
// memo「近台東火車站」。多組括號全部抽出以「・」串接；括號在中間也照抽、
// 前後文字接回。只處理已抽出的名稱文字，連結 URL 不經過這裡，URL 內括號不會誤抽。
// 整個名稱都是括號（抽完沒剩字）就原樣保留，不產生 memo。
function extractNameMemo(name) {
  const raw = String(name || "");
  const memos = [];
  const stripped = raw.replace(/\(([^()]*)\)|（([^（）]*)）/g, (m, a, b) => {
    const inner = (a !== undefined ? a : b).trim();
    if (inner) memos.push(inner);
    return " ";
  }).replace(/\s+/g, " ").replace(/\s*([|｜])\s*/g, "$1").trim()
    .replace(/[|｜]\s*$/, "").trim();
  if (!stripped) return { name: raw.trim(), memo: "" };
  return { name: stripped, memo: memos.join("・") };
}
// 活動天數與每天原始行：新格式 itineraryDays；舊格式 || 分隔視為逐日
function activityDayLines(a) {
  if (a.days > 0 && a.itineraryDays && a.itineraryDays.length) {
    return a.itineraryDays.map((d) => d.lines || []);
  }
  if (a.itinerary && a.itinerary.length) {
    return a.itinerary.map((chunk) => parseItineraryDayText(String(chunk).replace(/<br\s*\/?>/gi, "\n")));
  }
  return [];
}
function dayItems(a, dayNumber) {
  const all = activityDayLines(a);
  const lines = all[dayNumber - 1] || [];
  return lines.map((line) => {
    let name = "", links = [];
    if (line.type === "text") name = line.text || "";
    else {
      name = (line.segments || []).filter((x) => x.kind === "text").map((x) => x.text).join(" ").trim();
      links = (line.segments || []).filter((x) => x.kind === "link")
        .flatMap((x) => x.url.split(/[|｜]/)).map((u) => u.trim()).filter((u) => /^https?:\/\//.test(u));
    }
    name = name.replace(/[|｜]\s*$/, "").trim();
    const c = classifyItineraryItem(name);
    // 先分類再抽括號 memo：括號裡的關鍵字（如「近嘉義火車站」）仍參與分類判斷
    const nm = extractNameMemo(c.name || name);
    return { time: line.time || "", endTime: line.endTime || "", skipped: Boolean(line.skipped), name: nm.name, memo: nm.memo, category: c.category, links };
  }).filter((x) => x.name || x.links.length);
}
// 住宿連住：往前找最近一天列出的住宿
function effectiveStayItems(a, dayNumber) {
  for (let d = dayNumber; d >= 1; d--) {
    const stays = dayItems(a, d).filter((x) => x.category === "stay");
    if (stays.length) return stays.map((x) => ({ ...x, fromDay: d, consecutive: d < dayNumber }));
  }
  return [];
}
function dayDateLabel(a, dayNumber) {
  if (!a.eventDate) return `第 ${dayNumber} 天`;
  const m = String(a.eventDate).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return `第 ${dayNumber} 天`;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + dayNumber - 1));
  const wk = ["日", "一", "二", "三", "四", "五", "六"][d.getUTCDay()];
  return `第 ${dayNumber} 天・${d.getUTCMonth() + 1}/${d.getUTCDate()}（週${wk}）`;
}
// 色卡第三行只顯示日期（無 eventDate 時回空字串）
function dayDateOnlyLabel(a, dayNumber) {
  if (!a.eventDate) return "";
  const m = String(a.eventDate).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return "";
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + dayNumber - 1));
  const wk = ["日", "一", "二", "三", "四", "五", "六"][d.getUTCDay()];
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（週${wk}）`;
}
function dayUrl(activityId, dayNumber, tab, token, suggest) {
  return `https://liff.line.me/${RUNTIME.liffId}/index.html?page=day&id=${encodeURIComponent(activityId)}&day=${dayNumber}` +
    (tab ? `&tab=${tab}` : "") + (suggest ? "&suggest=1" : "") +
    (token ? `&st=${encodeURIComponent(token)}` : "");
}
// 當日行程頁管理員直接編輯主行程：專用端點只改該天，不整包 PATCH 活動
async function updateDayItinerary(activityId, dayNumber, text) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/day-itinerary`,
    { method: "PATCH", auth: true, body: { dayNumber, text } });
}
async function fetchDaySuggestions(activityId, dayNumber) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/day-suggestions?day=${dayNumber}`, { auth: true });
}
async function createSuggestion(activityId, payload) {
  return cfApi(`/api/activities/${encodeURIComponent(activityId)}/day-suggestions`,
    { method: "POST", auth: true, body: payload });
}
async function updateSuggestion(suggestionId, payload) {
  return cfApi(`/api/suggestions/${encodeURIComponent(suggestionId)}`,
    { method: "PATCH", auth: true, body: payload });
}
async function deleteSuggestion(suggestionId) {
  return cfApi(`/api/suggestions/${encodeURIComponent(suggestionId)}`, { method: "DELETE", auth: true, body: {} });
}
async function toggleSuggestionLike(suggestionId) {
  return cfApi(`/api/suggestions/${encodeURIComponent(suggestionId)}/like`, { method: "POST", auth: true, body: {} });
}
// 連結小按鈕標籤：同類型多個編號，單一不編號
function linkChipLabels(links) {
  const kinds = links.map((u) => {
    const k = pollLinkKind(u);
    const short = k.label === "Google Map" || k.label === "Apple Map" ? "Map"
      : k.label === "Instagram" ? "IG" : k.label === "YouTube" ? "YT"
      : k.label === "脆" ? "脆" : k.label === "FB" ? "FB" : "官網";
    return { url: u, icon: k.icon, short };
  });
  const counts = {};
  kinds.forEach((k) => { counts[k.short] = (counts[k.short] || 0) + 1; });
  const seen = {};
  return kinds.map((k) => {
    seen[k.short] = (seen[k.short] || 0) + 1;
    return { ...k, label: counts[k.short] > 1 ? `${k.icon} ${k.short} ${seen[k.short]}` : `${k.icon} ${k.short}` };
  });
}
function flexLinkChips(links) {
  const ok = (links || []).map((u) => String(u || "").trim().replace(/[|｜)）\]】」』>]+$/, ""))
    .filter((u) => /^https?:\/\/[^\s|｜()（）<>\"']+$/.test(u));
  return linkChipLabels(ok).map((k) => ({
    type: "text", text: k.label, size: "xs", color: "#2F7A72", weight: "bold",
    flex: 0, margin: "sm", action: { type: "uri", label: k.label.slice(0, 20), uri: k.url.slice(0, 1000) },
  }));
}
// 調查人數膠囊（第9號樣式）：淺綠底深綠字「+N 人」，點了進該地點調查。
// 人數是分享當下數字，重新分享才更新；Flex 無法顯示個人參加狀態。
function flexPollBadge(poll, token) {
  if (!poll) return null;
  const label = `+${poll.total || 0} 人`;
  const w = Math.max(52, label.length * 9 + 16);
  return { type: "box", layout: "horizontal", flex: 0, margin: "sm", width: `${w}px`,
    backgroundColor: "#E6F2EF", cornerRadius: "md", paddingAll: "4px",
    justifyContent: "center", alignItems: "center",
    action: { type: "uri", label: label.slice(0, 20), uri: pollUrl(poll, false, token) },
    contents: [{ type: "text", text: label, size: "xs", color: "#2F7A72", weight: "bold",
      flex: 0, wrap: false, align: "center" }] };
}
function flexItemRow(item, extra, pollBadge) {
  return { type: "box", layout: "horizontal", spacing: "sm", margin: "md", contents: [
    { type: "box", layout: "vertical", flex: 1, contents: [
      { type: "text", text: flexText(item.name, "（未命名）", 60) + (extra || ""), size: "sm", wrap: true },
      ...(item.memo ? [{ type: "text", text: flexText(item.memo, "", 60), size: "xs",
        color: "#888888", wrap: true, margin: "xs" }] : []),
    ] },
    ...flexLinkChips(item.links || []),
    ...(pollBadge ? [pollBadge] : []),
  ] };
}
// 每次分享隨機挑一組漸層色票：第1頁色卡用 Flex box 的 linearGradient
// 背景（LINE 官方支援），文字直接疊在色卡上；分類卡標題與主按鈕
// 用同色系深色（每組第一色）呼應。色票與後端 GRADIENT_PALETTES 一致。
const DAY_SHARE_PALETTES = [
  ["#2F7A72", "#7FC8A9"], ["#17233D", "#3E6AE1"], ["#D8572A", "#F2A65A"],
  ["#7B4397", "#DC2430"], ["#0F766E", "#2DD4BF"], ["#B45309", "#F59E0B"],
  ["#9D4EDD", "#FF8FA3"], ["#1D4ED8", "#38BDF8"], ["#BE185D", "#FB923C"],
  ["#365314", "#84CC16"], ["#334155", "#94A3B8"], ["#7C2D12", "#EA580C"],
];
function buildDayShareCarousel(a, dayNumber, suggestions, token, polls) {
  const openPolls = (polls || []).filter((x) => x.status === "open" && x.dayNumber);
  const pollForItem = (it) => openPolls.find((x) => !x.suggestionId &&
    x.placeName === it.name &&
    (x.dayNumber === dayNumber || (it.consecutive && x.dayNumber === it.fromDay))) || null;
  const pollForSuggestion = (sg) => openPolls.find((x) => x.suggestionId === sg.id) || null;
  const items = dayItems(a, dayNumber);
  const dateLabel = dayDateLabel(a, dayNumber);
  const paletteIndex = Math.floor(Math.random() * DAY_SHARE_PALETTES.length);
  const [accent, gradientEnd] = DAY_SHARE_PALETTES[paletteIndex];
  const head = (sub) => ([
    { type: "text", text: flexText(a.title, "旅行活動", 80), size: "xs", color: "#8a8a8a", wrap: true },
    { type: "text", text: flexText(sub, dateLabel, 60), weight: "bold", size: "lg", wrap: true, margin: "sm", color: accent },
  ]);
  // 第1頁時間表卡只留查看當日行程；第2頁後分類卡才給提供地點按鈕
  const footer = (tab) => ({ type: "box", layout: "vertical", spacing: "sm", contents: [
    { type: "button", style: "primary", color: accent, height: "sm",
      action: { type: "uri", label: `查看當日行程${tab ? "・" + DAY_CATEGORIES.find((c) => c.key === tab).label : ""}`,
        uri: dayUrl(a.id, dayNumber, tab, token) } },
    ...(tab ? [{ type: "button", style: "secondary", height: "sm",
      action: { type: "uri", label: "＋ 提供個人的地點", uri: dayUrl(a.id, dayNumber, tab, token, true) } }] : []),
  ] });
  const bubbles = [];
  // 第1頁：漸層色卡（第N天行程／活動標題／日期疊在色卡上）＋當天時間表全列。
  // Flex bubble 無硬性高度上限，限制是整則訊息 JSON 大小（LINE 約 50KB）；
  // 僅極端情況（>30 列或組裝後 >45KB）才截斷並註明，一般行程全列。
  let shownCount = Math.min(items.length, 30);
  const dateOnly = dayDateOnlyLabel(a, dayNumber);
  const buildFirstBubble = () => {
  const shown = items.slice(0, shownCount);
  const hasTime = shown.some((it) => it.time);
  const rowMargin = shown.length > 12 ? "sm" : "md";
  return { type: "bubble", size: "mega",
    body: { type: "box", layout: "vertical", paddingAll: "none", contents: [
      { type: "box", layout: "vertical", spacing: "sm", paddingAll: "lg",
        background: { type: "linearGradient", angle: "45deg", startColor: accent, endColor: gradientEnd },
        contents: [
          { type: "text", text: `第 ${dayNumber} 天行程`, weight: "bold", size: "xl", color: "#FFFFFF", wrap: true },
          { type: "text", text: flexText(a.title, "旅行活動", 80), size: "sm", color: "#FFFFFF", wrap: true },
          dateOnly ? { type: "text", text: `🗓️ ${dateOnly}`, size: "xs", color: "#FFFFFF" } : null,
        ].filter(Boolean) },
      { type: "box", layout: "vertical", spacing: "sm", paddingAll: "lg", contents: [
        ...shown.map((it) => ({ type: "box", layout: "horizontal", spacing: "sm", margin: rowMargin, contents: [
          // 時間欄固定寬：沒寫時間的項目留空欄縮排，對齊有時間項目的文字起始位置
          ...(hasTime || it.skipped ? [{ type: "box", layout: "vertical", width: "52px", flex: 0, contents:
            it.skipped
              ? [{ type: "text", text: "跳過", size: "xs", color: accent, weight: "bold" }]
              : [{ type: "text", text: it.time || "・", size: "xs", color: it.time ? accent : "#CCCCCC", weight: "bold" },
                 ...(it.endTime ? [
                   { type: "text", text: "|", size: "xxs", color: "#AAAAAA", margin: "none" },
                   { type: "text", text: it.endTime, size: "xs", color: accent, weight: "bold" }] : [])] }] : []),
          { type: "box", layout: "vertical", flex: 1, contents: [
            { type: "text", text: flexText(it.name, "（行程）", 60), size: "sm", wrap: true },
            ...(it.memo ? [{ type: "text", text: flexText(it.memo, "", 60), size: "xs",
              color: "#888888", wrap: true, margin: "xs" }] : []),
          ] },
          ...(it.links.length ? [{ type: "text", text: linkChipLabels(it.links).map((k) => k.icon).join(""), size: "xs", flex: 0 }] : []),
          ...(pollForItem(it) ? [flexPollBadge(pollForItem(it), token)] : []),
        ] })),
        items.length > shown.length
          ? { type: "text", text: `…還有 ${items.length - shown.length} 項，點開查看`, size: "xs", color: "#888888", margin: "md" } : null,
      ].filter(Boolean) },
    ] },
    footer: footer(null) };
  };
  bubbles.push(buildFirstBubble());
  // 分類卡：只列有連結的項目（無連結不列），群友建議照常；
  // 兩者皆空的分類不產生卡片
  for (const cat of DAY_CATEGORIES) {
    const catItems = (cat.key === "stay" ? effectiveStayItems(a, dayNumber)
      : items.filter((x) => x.category === cat.key)).filter((x) => x.links && x.links.length);
    const catSugg = (suggestions || [])
      .filter((x) => x.category === cat.key && x.status === "approved")
      .sort((x, y) => (y.likeCount || 0) - (x.likeCount || 0));
    if (!catItems.length && !catSugg.length) continue;
    const contents = [...head(`${cat.icon} ${cat.label}・${dateLabel}`)];
    catItems.slice(0, 8).forEach((it) => contents.push(flexItemRow(it,
      it.consecutive ? `（連住・第 ${it.fromDay} 天起）` : "",
      flexPollBadge(pollForItem(it), token))));
    if (catSugg.length) {
      if (catItems.length) contents.push({ type: "separator", margin: "lg" });
      contents.push({ type: "text", text: "💡 群友建議（依讚數排序）", size: "xs", color: "#D8572A",
        weight: "bold", margin: "md" });
      catSugg.slice(0, 8).forEach((sg) => {
        contents.push(flexItemRow({ name: sg.name, links: sg.links },
          `（${sg.createdByName || "群友"}提供）👍 ${sg.likeCount || 0}`,
          flexPollBadge(pollForSuggestion(sg), token)));
        if (sg.managerNote && String(sg.managerNote).trim()) contents.push({ type: "text", text: flexText(sg.managerNote, "（備註）", 80),
          size: "xs", color: "#555555", wrap: true, margin: "xs" });
      });
    }
    bubbles.push({ type: "bubble", size: "mega",
      body: { type: "box", layout: "vertical", spacing: "sm", contents },
      footer: footer(cat.key) });
  }
  const carousel = { type: "carousel", contents: bubbles.slice(0, 12) };
  // 整則 JSON 超過安全大小才逐步縮減第1頁列數（分類卡不動）
  while (JSON.stringify(carousel).length > 45000 && shownCount > 10) {
    shownCount -= 5;
    carousel.contents[0] = buildFirstBubble();
  }
  return carousel;
}
async function shareDay(a, dayNumber) {
  const ok = await ensureLiff();
  if (ok && reopenInLiffIfNeeded(`index.html?page=day&id=${encodeURIComponent(a.id)}&day=${dayNumber}`)) return;
  if (!ok || !liff.isApiAvailable("shareTargetPicker")) {
    alert("目前環境不支援 LINE 分享，改為複製連結。");
    copyLink(dayUrl(a.id, dayNumber, null, ""));
    return;
  }
  let suggestions = [], polls = [];
  try { suggestions = (await fetchDaySuggestions(a.id, dayNumber)).suggestions || []; }
  catch (e) { console.warn("建議載入失敗，分享卡不含群友建議", e); }
  try { polls = (await fetchPolls(a.id)).polls || []; }
  catch (e) { console.warn("調查載入失敗，分享卡不含調查人數", e); }
  const token = await issueShareToken(a.id, null, `itinerary_day_${dayNumber}`);
  try {
    const res = await liff.shareTargetPicker([{ type: "flex",
      altText: flexText(`【${dayDateLabel(a, dayNumber)}行程】${a.title}`, "行程分享", 400),
      contents: buildDayShareCarousel(a, dayNumber, suggestions, token, polls) }]);
    if (!res || res.status !== "success") alert("分享未送出（已取消或 LINE 未接受），請再試一次。");
  } catch (e) { reportShareError(e); }
}
