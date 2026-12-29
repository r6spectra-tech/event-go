// event-go Cloudflare Worker（第一期：核心活動／報名／候補／管理者／付款／造訪）
//
// 行為基準：現行 GAS Code.txt（2026-12-15 版）。與 GAS 的刻意差異：
// 1. 身分改由 LINE ID token 後端驗證（Authorization: Bearer <idToken>），
//    不再信任前端傳的 userId。displayName 以 token 的 name claim 為準，
//    body.displayName 只作 fallback。
// 2. joined = baseline_joined（沒透過網頁、直接加群組的人，管理者在編輯頁改總人數換算）
//    + COUNT(registrations)（網頁報名）。名額判斷同樣把 baseline 算進去。
// 3. confirm（候補確認）只允許 notified 狀態，且確認當下重查名額
//    （GAS 版 waiting 也可確認、且不重查名額）——待使用者確認的修法。
// 4. 候補 expired/cancelled 後可重新排隊（重置為 waiting）
//    （GAS 版回 already 不重排）——待使用者確認的修法。
// 5. 公開 API 不含 bankInfo/groupUrl；groupUrl 只在 join/confirm 成功、
//    payment 查詢（已驗證）時回傳。bankInfo 只在 payment 查詢回傳。
// 6. 錯誤回 { error: "訊息" } 並帶 HTTP status（GAS 版一律 200）。
//
// 快取分層（定案）：公開列表/詳情可 edge 快取；個人/管理端點 private,no-store。
// detail 首屏不查個人狀態，使用者點「查看報名情形」才打 my-status。
// 點歌維持 GAS+gviz，不在此實作；第二期報到/乘車名單/遲到回報已搬入。

const CACHE_PUBLIC_LIST = "public, s-maxage=60, stale-while-revalidate=300";
const CACHE_PUBLIC_DETAIL = "public, s-maxage=120, stale-while-revalidate=600";
const CACHE_PRIVATE = "private, no-store";
const NOTIFY_EXPIRE_HOURS = 24;

class ApiError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra || null; }
}

function json(body, status = 200, cache = CACHE_PRIVATE) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": cache },
  });
}
const nowIso = () => new Date().toISOString();
const s = (v) => (v === null || v === undefined ? "" : String(v));

// GAS formatTaipei：yyyy/M/d HH:mm:ss（台北）
function formatTaipei(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return s(iso);
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Taipei", year: "numeric", month: "numeric", day: "numeric",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    }).formatToParts(d).map((x) => [x.type, x.value])
  );
  return `${p.year}/${Number(p.month)}/${Number(p.day)} ${p.hour}:${p.minute}:${p.second}`;
}
function todayTaipei(atMs) {
  const d = atMs ? new Date(atMs) : new Date();
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(d);
}

// ---------- 身分驗證 ----------
// 正式：POST https://api.line.me/oauth2/v2.1/verify（id_token + client_id）
// 本地煙霧測試專用：env.ALLOW_DEV_AUTH==="1" 時接受 X-Dev-User-Id header，
// 正式環境絕對不要設定 ALLOW_DEV_AUTH。
async function authenticate(request, env) {
  if (env.ALLOW_DEV_AUTH === "1") {
    const devId = request.headers.get("x-dev-user-id");
    if (devId) return { userId: devId, displayName: request.headers.get("x-dev-display-name") || "" };
  }
  const auth = request.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) throw new ApiError(401, "缺少 LINE ID token");
  if (!env.LINE_LOGIN_CHANNEL_ID) throw new ApiError(503, "尚未設定 LINE_LOGIN_CHANNEL_ID");
  const resp = await fetch("https://api.line.me/oauth2/v2.1/verify", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ id_token: token, client_id: env.LINE_LOGIN_CHANNEL_ID }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.sub) throw new ApiError(401, "LINE ID token 驗證失敗");
  return { userId: data.sub, displayName: data.name || "" };
}

async function requireManager(env, user) {
  const row = await env.DB.prepare("SELECT status FROM managers WHERE user_id=?").bind(user.userId).first();
  if (!row || row.status !== "approved") throw new ApiError(403, "此帳號沒有管理權限");
}

// ---------- 店家火鍋系統（v193）：邀請申請核准／統計佇列／我到了核對碼領取 ----------
async function ensureShopTables(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS shop_staff (
    activity_id TEXT NOT NULL, user_id TEXT NOT NULL, shop_name TEXT DEFAULT '',
    name TEXT DEFAULT '', role TEXT DEFAULT '員工', status TEXT DEFAULT 'pending',
    created_at TEXT DEFAULT '', decided_at TEXT DEFAULT '', decided_by TEXT DEFAULT '',
    PRIMARY KEY(activity_id, user_id))`).run();
  for (const [col, def] of [["shop_status","TEXT DEFAULT 'pending'"],["pickup_code","TEXT DEFAULT ''"],
    ["arrived_at","TEXT DEFAULT ''"],["picked_at","TEXT DEFAULT ''"],["picked_by","TEXT DEFAULT ''"],
    ["proxy_name","TEXT DEFAULT ''"],["proxy_at","TEXT DEFAULT ''"],
    ["shop_updated_at","TEXT DEFAULT ''"],["shop_updated_by","TEXT DEFAULT ''"],
    ["queue_no","INTEGER DEFAULT 0"],["bound_user_id","TEXT DEFAULT ''"],
    ["bound_name","TEXT DEFAULT ''"],["bound_at","TEXT DEFAULT ''"],
    ["order_note","TEXT DEFAULT ''"]]) {
    try { await env.DB.prepare(`ALTER TABLE poll_entries ADD COLUMN ${col} ${def}`).run(); } catch {}
  }
  try { await env.DB.prepare("ALTER TABLE poll_entries ADD COLUMN commented_at TEXT DEFAULT ''").run(); } catch {}
}
async function shopPollRow(env, activityId) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM polls WHERE activity_id=? AND options_json IS NOT NULL AND options_json<>'' ORDER BY id DESC"
  ).bind(activityId).all();
  let best = null, bestScore = -1;
  for (const p of results || []) {
    const groups = parsePollGroups(p.options_json) || [];
    let score = 0;
    if (/火鍋/.test(s(p.title))) score += 3;
    if (groups.some((g) => /湯|鍋底/.test(g.name))) score += 2;
    if (groups.some((g) => /肉|主餐/.test(g.name))) score += 2;
    if (score > bestScore) { bestScore = score; best = p; }
  }
  return bestScore >= 2 ? best : null;
}
function shopChoiceKeys(poll) {
  const groups = parsePollGroups(poll.options_json) || [];
  const soup = groups.find((g) => /湯|鍋底/.test(g.name));
  const meat = groups.find((g) => /肉|主餐/.test(g.name));
  return { groups, soupKey: soup ? soup.name : null, meatKey: meat ? meat.name : null,
    soups: soup ? soup.options : [], meats: meat ? meat.options : [] };
}
async function shopEntries(env, poll) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM poll_entries WHERE poll_id=? AND status='active' ORDER BY id"
  ).bind(poll.id).all();
  const { soupKey, meatKey } = shopChoiceKeys(poll);
  // 流水號叫號（v194）：依匯入/回報順序（id）編號，同持有人（稱呼去 +N 佔位後綴）多筆同組號；
  // 編號寫回 queue_no 固定，之後新增持有人接續最大號，不因狀態改變重編。
  const holderKey = (name) => s(name).replace(/\+\d+$/, "").trim().toLowerCase();
  const rows = results || [];
  let maxNo = Math.max(0, ...rows.map((r) => Number(r.queue_no) || 0));
  const byHolder = new Map();
  for (const r of rows) if (Number(r.queue_no) > 0) byHolder.set(holderKey(r.display_name), Number(r.queue_no));
  const assign = [];
  for (const r of rows) {
    const k = holderKey(r.display_name);
    if (!byHolder.has(k)) byHolder.set(k, ++maxNo);
    if (Number(r.queue_no) !== byHolder.get(k)) { r.queue_no = byHolder.get(k); assign.push(r); }
  }
  for (const r of assign) {
    await env.DB.prepare("UPDATE poll_entries SET queue_no=? WHERE id=?").bind(r.queue_no, r.id).run().catch(() => {});
  }
  const out = [];
  for (const r of rows) {
    let choices = {};
    try { choices = JSON.parse(r.choices_json || "{}") || {}; } catch {}
    out.push({ id: r.id, userId: s(r.user_id), displayName: s(r.display_name),
      qty: Number(r.qty) || 1, soup: soupKey ? s(choices[soupKey]) : "", meat: meatKey ? s(choices[meatKey]) : "",
      choices, commentedAt: s(r.commented_at), orderNote: s(r.order_note),
      imported: s(r.note_names) === "記事本匯入",
      queueNo: Number(r.queue_no) || 0,
      boundUserId: s(r.bound_user_id), boundName: s(r.bound_name),
      bound: Boolean(s(r.bound_user_id)) || !s(r.user_id).startsWith("import:"),
      notifyUserId: s(r.bound_user_id) || (!s(r.user_id).startsWith("import:") ? s(r.user_id) : ""),
      shopStatus: s(r.shop_status) || "pending",
      arrivedAt: s(r.arrived_at), pickedAt: s(r.picked_at), pickedBy: s(r.picked_by),
      proxyName: s(r.proxy_name) });
  }
  return out;
}
async function shopRole(env, activityId, userId) {
  const [mgr, staff] = await Promise.all([
    isManagerUser(env, userId).catch(() => false),
    env.DB.prepare("SELECT * FROM shop_staff WHERE activity_id=? AND user_id=?").bind(activityId, userId).first().catch(() => null),
  ]);
  return { isManager: mgr, application: staff || null,
    isShop: Boolean(staff && staff.status === "approved") };
}
function shopInviteFlex(env, act) {
  const applyUrl = liffUrl(env, `page=shop&activityId=${encodeURIComponent(act.id)}&view=apply`);
  const shareUrl = liffUrl(env, `page=shop&activityId=${encodeURIComponent(act.id)}&view=share`);
  const txt = (text, o = {}) => ({ type: "text", text, wrap: true, ...o });
  return { type: "bubble", size: "mega",
    header: { type: "box", layout: "vertical", backgroundColor: "#17233D", paddingAll: "14px",
      contents: [txt("🍲 店家邀請", { color: "#FFFFFF", weight: "bold", size: "lg" })] },
    body: { type: "box", layout: "vertical", spacing: "md", paddingAll: "16px", contents: [
      txt(s(act.title), { weight: "bold", size: "md" }),
      txt("店家後台可看鍋物統計（湯底×肉品份數）、出餐佇列、客人到了核對領取。只看這個活動，看不到匯款帳號與其他活動。", { size: "sm", color: "#555555" }),
      txt("點「申請店家」填店名送出，管理者確認後即可使用；員工請各自用自己的 LINE 申請。", { size: "sm", color: "#555555" }),
    ] },
    footer: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "14px", contents: [
      { type: "button", style: "primary", color: "#06C755", height: "sm",
        action: { type: "uri", label: "申請店家", uri: applyUrl } },
      { type: "button", style: "secondary", height: "sm",
        action: { type: "uri", label: "分享給員工", uri: shareUrl } },
    ] } };
}

// 叫號卡（v194）：第N組可以來取餐。店家完成時推播綁定人，也可手動分享到活動群（不自動洗頻）。
function shopReadyFlex(env, act, entry) {
  const mineUrl = liffUrl(env, `page=shop&activityId=${encodeURIComponent(act.id)}&view=mine`);
  const txt = (text, o = {}) => ({ type: "text", text, wrap: true, ...o });
  return { type: "bubble", size: "mega",
    header: { type: "box", layout: "vertical", backgroundColor: "#06C755", paddingAll: "14px",
      contents: [txt(`🍲 第${entry.queueNo}組客人可以來取餐了`, { color: "#FFFFFF", weight: "bold", size: "lg" })] },
    body: { type: "box", layout: "vertical", spacing: "md", paddingAll: "16px", contents: [
      txt(s(act.title), { weight: "bold", size: "md" }),
      txt(`${entry.displayName}・${entry.soup || "未選湯底"}／${entry.meat || "未選肉品"}・${entry.qty}份`, { size: "md" }),
      ...(entry.orderNote ? [txt(`📝 備註：${entry.orderNote}`, { size: "md", weight: "bold", color: "#D8572A" })] : []),
      txt("到店請按「我到了」，店家核對流水號與稱呼後領取。", { size: "sm", color: "#555555" }),
    ] },
    footer: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "14px", contents: [
      { type: "button", style: "primary", color: "#06C755", height: "sm",
        action: { type: "uri", label: "開啟我的鍋（我到了）", uri: mineUrl } },
    ] } };
}

async function ensureOrganizerPresets(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS organizer_presets (
    name TEXT DEFAULT '', line_url TEXT DEFAULT '', bank_code TEXT DEFAULT '',
    bank_name TEXT DEFAULT '', bank_account TEXT DEFAULT '', bank_holder TEXT DEFAULT '',
    updated_at TEXT DEFAULT '')`).run();
  for (const col of ["bank_code","bank_name","bank_account","bank_holder","updated_at"]) {
    try { await env.DB.prepare(`ALTER TABLE organizer_presets ADD COLUMN ${col} TEXT DEFAULT ''`).run(); } catch {}
  }
}

// ---------- 點歌三頁版（暫停/鼓掌/計時存 Cloudflare，不動 GAS 狀態白名單）----------
// 公開表 ID 與前端 CONFIG.PUBLIC_SHEET_ID 相同（本來就公開在前端），用來驗證遙控器持有者。
const SONG_PUBLIC_SHEET_ID = "1QNhl-mPQOad6ZXZXysIs5QZO2H8qzKX8-QOo9bIL5Qo";
async function ensureSongStateTables(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS song_catalog_overrides (
    no TEXT PRIMARY KEY, title TEXT DEFAULT '', singer TEXT DEFAULT '',
    updated_by TEXT DEFAULT '', updated_at TEXT NOT NULL)`).run();
  try { await env.DB.prepare("ALTER TABLE song_catalog_overrides ADD COLUMN duration_sec INTEGER").run(); } catch {}
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS song_playback_state (
    activity_id TEXT NOT NULL, bus TEXT NOT NULL, paused INTEGER NOT NULL DEFAULT 0,
    song_id TEXT DEFAULT '', updated_by TEXT DEFAULT '', updated_at TEXT NOT NULL,
    PRIMARY KEY(activity_id, bus))`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS song_claps (
    activity_id TEXT NOT NULL, bus TEXT NOT NULL, song_id TEXT NOT NULL, no TEXT DEFAULT '',
    total INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
    PRIMARY KEY(activity_id, bus, song_id))`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS song_clap_users (
    activity_id TEXT NOT NULL, bus TEXT NOT NULL, song_id TEXT NOT NULL, user_id TEXT NOT NULL,
    nick TEXT DEFAULT '', count INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
    PRIMARY KEY(activity_id, bus, song_id, user_id))`).run();
}
// 讀公開表 song-dj，取得這台車目前遙控器持有者的 user code（h+雜湊前16碼）；讀不到回 null
async function fetchSongDjCode(activityId, bus) {
  try {
    const url = `https://docs.google.com/spreadsheets/d/${SONG_PUBLIC_SHEET_ID}/gviz/tq?tqx=out:json&headers=1&sheet=${encodeURIComponent("song-dj")}&_t=${Date.now()}`;
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const text = await res.text();
    const data = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    if (data.status === "error" || !data.table) return null;
    const cols = data.table.cols.map((c) => String(c.label || "").trim());
    const keyCol = cols.indexOf("key"), jsonCol = cols.indexOf("json");
    if (keyCol < 0 || jsonCol < 0) return null;
    for (const r of data.table.rows || []) {
      const k = r.c && r.c[keyCol] && r.c[keyCol].v;
      if (String(k) !== `${activityId}:${bus}`) continue;
      const j = r.c && r.c[jsonCol] && r.c[jsonCol].v;
      const val = typeof j === "string" ? JSON.parse(j) : j;
      return val && val.u ? String(val.u) : null;
    }
    return null;
  } catch { return null; }
}
// 暫停/計時記錄只有拿遙控器的人或管理者能操作（前端也只給他們看按鈕，後端再驗一次）
async function requireSongController(env, user, activityId, bus) {
  const mgr = await env.DB.prepare("SELECT status FROM managers WHERE user_id=?").bind(user.userId).first().catch(() => null);
  if (mgr && mgr.status === "approved") return;
  const [djCode, myCode] = await Promise.all([fetchSongDjCode(activityId, bus), checkinUserCode(user.userId)]);
  if (djCode && myCode && djCode === myCode) return;
  throw new ApiError(403, "只有拿遙控器的人或管理者可以操作");
}

// ---------- 活動物件（形狀貼近 GAS rowObjToActivity） ----------
function activityToPublic(r) {
  let itineraryDays = [];
  try { itineraryDays = JSON.parse(r.itinerary_days || "[]"); } catch { itineraryDays = []; }
  if (!Array.isArray(itineraryDays)) itineraryDays = [];
  while (itineraryDays.length < 10) itineraryDays.push("");
  return {
    id: s(r.id), title: s(r.title), cover: s(r.cover_image), area: s(r.area),
    date: s(r.date_text), eventDate: s(r.event_date).slice(0, 10), price: s(r.price),
    capacity: Number(r.capacity) || 0, joined: Number(r.joined) || 0,
    baselineJoined: Number(r.baseline_joined) || 0,
    registeredCount: Number(r.registered_count) || 0,
    // 占用車位 = max(網頁已報名含 baseline, 群組搭車推估)；full 已含自動關/手動開
    occupiedCount: r._seat ? r._seat.occupied : (Number(r.joined) || 0),
    groupEstimate: r._seat ? r._seat.estimate : null,
    full: r._seat ? r._seat.full
      : ((Number(r.capacity) || 0) > 0 && (Number(r.joined) || 0) >= (Number(r.capacity) || 0)),
    registrationState: r._seat ? r._seat.state : "open",
    waitlistOpen: s(r.waitlist_status).trim().toLowerCase() !== "closed",
    notes: s(r.notes), itinerary: s(r.itinerary), days: Number(r.days) || 0,
    itineraryDays, youtubeLinks: s(r.youtube_links), mapLinks: s(r.map_links),
    organizerName: s(r.organizer_name), organizerLineUrl: s(r.organizer_line_url),
    originalText: s(r.original_text),
    // bankInfo / groupUrl 刻意不進公開物件
  };
}
const ACTIVITY_SELECT = `SELECT a.*,
    (SELECT COUNT(*) FROM registrations r WHERE r.activity_id=a.id) AS registered_count,
    COALESCE(a.baseline_joined,0) + (SELECT COUNT(*) FROM registrations r WHERE r.activity_id=a.id) AS joined
  FROM activities a`;
async function getActivityRow(env, id) {
  return env.DB.prepare(`${ACTIVITY_SELECT} WHERE a.id=?`).bind(id).first();
}
// 匯款結構化欄位（v162、v172 加 bank_code）：bank_code/bank_name/bank_account/bank_holder，自動加欄免跑 SQL；
// bank_info 自由文字保留相容，新欄位有值優先。公開物件仍不含這些私密欄位。
async function ensureActivityBankColumns(env) {
  const cols = await env.DB.prepare("PRAGMA table_info(activities)").all();
  const names = new Set((cols.results || []).map((c) => c.name));
  for (const col of ["bank_code", "bank_name", "bank_account", "bank_holder"]) {
    if (!names.has(col)) {
      await env.DB.prepare(`ALTER TABLE activities ADD COLUMN ${col} TEXT DEFAULT ''`).run();
    }
  }
}

// 前端/GAS 兩種欄名都接受：camelCase（前端物件）與 snake_case（Sheet 表頭）
const FIELD_MAP = {
  title: "title", cover: "cover_image", cover_image: "cover_image", area: "area",
  date: "date_text", date_text: "date_text", eventDate: "event_date", event_date: "event_date",
  price: "price", capacity: "capacity", waitlist_status: "waitlist_status",
  notes: "notes", itinerary: "itinerary", days: "days",
  youtubeLinks: "youtube_links", youtube_links: "youtube_links",
  mapLinks: "map_links", map_links: "map_links",
  organizerName: "organizer_name", organizer_name: "organizer_name",
  organizerLineUrl: "organizer_line_url", organizer_line_url: "organizer_line_url",
  groupUrl: "group_url", group_url: "group_url", bankInfo: "bank_info", bank_info: "bank_info",
  bankCode: "bank_code", bank_code: "bank_code",
  bankName: "bank_name", bank_name: "bank_name",
  bankAccount: "bank_account", bank_account: "bank_account",
  bankHolder: "bank_holder", bank_holder: "bank_holder",
  baselineJoined: "baseline_joined", baseline_joined: "baseline_joined",
  originalText: "original_text", original_text: "original_text",
};
function activityFieldsFromBody(body) {
  const out = {};
  for (const [k, col] of Object.entries(FIELD_MAP)) {
    if (body[k] !== undefined) out[col] = body[k];
  }
  if (body.waitlistOpen !== undefined) out.waitlist_status = body.waitlistOpen ? "open" : "closed";
  let days = null;
  if (Array.isArray(body.itineraryDays)) days = body.itineraryDays;
  else if (body.itinerary_day1 !== undefined) days = [1,2,3,4,5,6,7,8,9,10].map((n) => body["itinerary_day" + n] || "");
  if (days) out.itinerary_days = JSON.stringify(days.map((x) => s(x)));
  if (out.capacity !== undefined) out.capacity = Number(out.capacity) || 0;
  if (out.baseline_joined !== undefined) {
    const b = Number(out.baseline_joined);
    if (!Number.isInteger(b) || b < 0) throw new ApiError(400, "目前報名人數必須是 0 以上的整數");
    out.baseline_joined = b;
  }
  if (out.days !== undefined) out.days = Number(out.days) || 0;
  if (out.event_date !== undefined) out.event_date = s(out.event_date).slice(0, 10);
  return out;
}
// 編輯頁填的是「目前報名總人數」joined_total，後端換算 baseline = 總人數 - 網頁報名數。
// 總人數小於網頁報名數時擋下（400），避免把網頁報名的人算不見。
async function applyJoinedTotal(env, body, fields, activityId) {
  const raw = body.joined_total !== undefined ? body.joined_total : body.joinedTotal;
  if (raw === undefined || raw === null || raw === "") return;
  const total = Number(raw);
  if (!Number.isInteger(total) || total < 0) throw new ApiError(400, "目前報名人數必須是 0 以上的整數");
  let registered = 0;
  if (activityId) {
    const row = await env.DB.prepare("SELECT COUNT(*) AS c FROM registrations WHERE activity_id=?")
      .bind(activityId).first();
    registered = Number(row.c) || 0;
  }
  if (total < registered) {
    throw new ApiError(400, `目前報名人數不能小於網頁報名的人數（已有 ${registered} 人透過網頁報名）`);
  }
  fields.baseline_joined = total - registered;
}
async function purgeActivityCache(request, id) {
  try {
    const origin = new URL(request.url).origin;
    await caches.default.delete(`${origin}/api/activities`);
    if (id) await caches.default.delete(`${origin}/api/activities/${encodeURIComponent(id)}`);
  } catch { /* 快取清除失敗不擋主流程，靠 s-maxage 自然過期 */ }
}

// ---------- 候補逾期懶判定（maybeExpireWaitlistRow 移植） ----------
async function expireWaitlist(env, activityId, userId) {
  const cutoff = new Date(Date.now() - NOTIFY_EXPIRE_HOURS * 3600000).toISOString();
  const where = activityId
    ? "activity_id=? AND user_id=? AND status='notified' AND notified_at IS NOT NULL AND notified_at<?"
    : "status='notified' AND notified_at IS NOT NULL AND notified_at<?";
  const binds = activityId ? [activityId, userId, cutoff] : [cutoff];
  const stale = await env.DB.prepare(`SELECT activity_id,user_id,display_name FROM waitlist WHERE ${where}`)
    .bind(...binds).all();
  for (const r of stale.results || []) {
    await env.DB.prepare("UPDATE waitlist SET status='expired' WHERE activity_id=? AND user_id=? AND status='notified'")
      .bind(r.activity_id, r.user_id).run();
    await logVisit(env, { activityId: r.activity_id, userId: r.user_id, displayName: r.display_name, action: "waitlist_expired" });
  }
}
async function logVisit(env, { activityId, userId, displayName, action, refUserId, refDisplayName }) {
  await env.DB.prepare(
    "INSERT INTO visits (ts,user_id,display_name,activity_id,action,ref_user_id,ref_display_name) VALUES (?,?,?,?,?,?,?)"
  ).bind(nowIso(), userId || null, displayName || "", activityId || null, action, refUserId || "", refDisplayName || "").run();
}

// ---------- LINE 推播（pushFlex 移植） ----------
async function pushFlex(env, userId, bubble, altText) {
  if (!lineAccessToken(env)) return { ok: false, skipped: true, error: "尚未設定 LINE_CHANNEL_ACCESS_TOKEN" };
  const resp = await fetch(`${env.LINE_API_BASE_URL || "https://api.line.me"}/v2/bot/message/push`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${lineAccessToken(env)}` },
    body: JSON.stringify({ to: userId, messages: [{ type: "flex", altText, contents: sanitizeFlex(bubble) }] }),
  });
  return { ok: resp.ok, status: resp.status };
}


// ---------- 第二期：報到／乘車名單／遲到 ----------
async function checkinUserCode(userId) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("event-go:" + String(userId)));
  const hex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return "h" + hex.slice(0, 16);
}
function busLabelsFor(count, style) {
  const n = Math.max(1, Math.min(9, Number(count) || 1));
  const letters = ["A","B","C","D","E","F","G","H","I"];
  return Array.from({length:n},(_,i)=> style === "123" ? String(i+1) : letters[i]);
}
// GAS resolveCheckinDateTime 移植（台北時區）：HH:MM 若比現在早超過 1 小時視為明天
function resolveCheckinDateTime(hhmm) {
  if (!hhmm) return "";
  const [h,m] = String(hhmm).split(":").map(Number);
  const today = todayTaipei();
  let d = new Date(`${today}T${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}:00+08:00`);
  if (d.getTime() < Date.now() - 3600000) d = new Date(d.getTime() + 86400000);
  return d.toISOString();
}
function roundToObj(r) {
  if (!r) return null;
  let expected = {};
  try { expected = JSON.parse(r.expected_counts || "{}") || {}; } catch { expected = {}; }
  return {
    activityId: r.activity_id, roundNumber: Number(r.round_number), checkinType: s(r.checkin_type),
    busCount: Number(r.bus_count) || 1, busLabelStyle: s(r.bus_label_style) || "ABC",
    busLabels: s(r.bus_labels).split(",").filter(Boolean),
    startTime: s(r.start_time), endTime: s(r.end_time),
    staggerMinutes: Number(r.stagger_minutes) || 0, earlyMinutes: Number(r.early_minutes) || 0,
    expectedCounts: expected, publicStatus: !!r.public_status,
    createdAt: s(r.created_at), createdBy: s(r.created_by),
  };
}
async function getRoundRow(env, activityId, roundNumber) {
  return env.DB.prepare("SELECT * FROM checkin_rounds WHERE activity_id=? AND round_number=?")
    .bind(activityId, Number(roundNumber)).first();
}
async function pushText(env, userId, text) {
  if (!lineAccessToken(env)) return { ok:false, skipped:true };
  const resp = await fetch("https://api.line.me/v2/bot/message/push", {
    method:"POST",
    headers:{ "content-type":"application/json", authorization:`Bearer ${lineAccessToken(env)}` },
    body: JSON.stringify({ to:userId, messages:[{type:"text",text}] }),
  });
  return { ok: resp.ok, status: resp.status };
}

// ---------- Telegram 個人通知（彩虹出任務 rainbow_mission_bot）----------
// env：TELEGRAM_BOT_TOKEN（secret）、TELEGRAM_CHAT_ID（變數，先傳給管理者個人）。
// 未設定任一就靜默跳過；通知失敗只 log，絕不擋報名/建議主流程。
// chat_id 取得：對 bot 傳 /start 後，管理者在群組記錄頁按「取得 chat_id」，
// 後端打 getUpdates 列出最近聊天（不設 webhook，簡單可靠）。
function tgApiBase(env) { return env.TELEGRAM_API_BASE_URL || "https://api.telegram.org"; } // 本地 mock 用
function tgEsc(v) {
  return s(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function liffUrl(env, query) {
  const liffId = env.LIFF_ID || LIFF_ID_FALLBACK;
  return `https://liff.line.me/${liffId}/index.html?${query}`;
}
async function tgRecipients(env) {
  const ids = new Set();
  if (env.TELEGRAM_CHAT_ID) ids.add(String(env.TELEGRAM_CHAT_ID).trim());
  try {
    const { results } = await env.DB.prepare("SELECT chat_id FROM telegram_bindings").all();
    for (const r of results) if (r.chat_id) ids.add(String(r.chat_id));
  } catch { /* 資料表未建：只用變數 */ }
  return [...ids].filter(Boolean);
}
// ---------- Discord 管理通知（webhook 同步 Telegram 管理通知）----------
// env：DISCORD_WEBHOOK_MANAGER（secret，管理通知頻道 webhook 網址，不要貼聊天室/repo）。
// 未設定就靜默跳過；失敗只 log，絕不擋主流程、也不影響 Telegram 送出。
// 照片相簿不走這裡（維持 Telegram 話題），這裡只同步文字管理通知。
function discordPlainText(text, buttonText, buttonUrl) {
  let out = s(text)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/g, "&");
  if (buttonText && buttonUrl) out += `\n${buttonText}：${buttonUrl}`;
  return out.slice(0, 2000); // Discord 單則上限 2000 字
}
async function sendDiscordManager(env, text, buttonText, buttonUrl) {
  const hook = s(env.DISCORD_WEBHOOK_MANAGER).trim();
  if (!hook) return { ok: false, skipped: true, error: "尚未設定 DISCORD_WEBHOOK_MANAGER" };
  let url;
  try { url = new URL(hook); } catch { return { ok: false, error: "DISCORD_WEBHOOK_MANAGER 不是有效網址" }; }
  if (url.protocol !== "https:" ||
      !["discord.com", "discordapp.com", "canary.discord.com", "ptb.discord.com"].includes(url.hostname) ||
      !url.pathname.startsWith("/api/webhooks/")) {
    return { ok: false, error: "DISCORD_WEBHOOK_MANAGER 不是 Discord webhook 網址" };
  }
  try {
    const resp = await fetch(url.toString(), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        username: "彩虹出任務",
        content: discordPlainText(text, buttonText, buttonUrl),
        allowed_mentions: { parse: [] }, // 通知內容含使用者名稱，禁止 @everyone 等提及
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (resp.ok) return { ok: true, status: resp.status };
    const detail = (await resp.text().catch(() => "")).slice(0, 200);
    return { ok: false, status: resp.status, error: detail || `Discord webhook ${resp.status}` };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}
async function sendTelegram(env, text, buttonText, buttonUrl) {
  // Discord 與 Telegram 並行送，任一失敗不擋另一邊
  const discordP = sendDiscordManager(env, text, buttonText, buttonUrl)
    .then((r) => { if (!r.ok && !r.skipped) console.log("discord notify failed", r.status || "", r.error || ""); return r; })
    .catch((e) => { console.log("discord notify error", String(e && e.message || e)); return { ok: false, error: String(e && e.message || e) }; });
  const finish = async (tg) => {
    const discord = await discordP;
    return { ...tg, ok: Boolean(tg.ok || discord.ok),
      skipped: Boolean(tg.skipped && discord.skipped), discord };
  };
  if (!env.TELEGRAM_BOT_TOKEN) return finish({ ok: false, skipped: true, error: "尚未設定 TELEGRAM_BOT_TOKEN" });
  const recipients = await tgRecipients(env);
  if (!recipients.length) return finish({ ok: false, skipped: true, error: "尚無已綁定管理者（也未設定 TELEGRAM_CHAT_ID）" });
  let sent = 0, lastError = "";
  for (const chatId of recipients) {
    const body = { chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true };
    if (buttonText && buttonUrl) body.reply_markup = { inline_keyboard: [[{ text: buttonText, url: buttonUrl }]] };
    try {
      const resp = await fetch(`${tgApiBase(env)}/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.ok !== false) sent++;
      else lastError = s(data.description || resp.status);
    } catch (e) { lastError = String(e && e.message || e); }
  }
  return finish(sent ? { ok: true, sent, total: recipients.length }
    : { ok: false, error: lastError || "送出失敗", sent: 0, total: recipients.length });
}
// 綁定隨機碼：一次性、10 分鐘。webhook secret 由 bot token 雜湊衍生，不另設變數。
async function tgWebhookSecret(env) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("tg-webhook:" + env.TELEGRAM_BOT_TOKEN));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
}
async function ensureTelegramWebhook(env, origin) {
  if (!env.TELEGRAM_BOT_TOKEN || !origin) return;
  try {
    await fetch(`${tgApiBase(env)}/bot${env.TELEGRAM_BOT_TOKEN}/setWebhook`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: origin + "/api/telegram/webhook",
        secret_token: await tgWebhookSecret(env), allowed_updates: ["message"] }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (e) { console.log("telegram setWebhook failed", String(e && e.message || e)); }
}
async function handleTelegramWebhook(request, env) {
  if (!env.TELEGRAM_BOT_TOKEN) return json({ ok: true });
  const secret = request.headers.get("x-telegram-bot-api-secret-token") || "";
  if (secret !== await tgWebhookSecret(env)) return json({ ok: false }, 401);
  const update = await request.json().catch(() => ({}));
  const msg = update.message || {};
  const chat = msg.chat || {};
  const topicCmd = s(msg.text).trim().match(/^\/(?:綁定主題|綁定話題|bindtopic)(?:@[A-Za-z0-9_]+)?$/);
  const unbindCmd = s(msg.text).trim().match(/^\/(?:解除綁定主題|解除綁定話題|unbindtopic)(?:@[A-Za-z0-9_]+)?$/);
  if ((topicCmd || unbindCmd) && chat.id !== undefined && env.DB) {
    const reply = async (text) => fetch(`${tgApiBase(env)}/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat.id, message_thread_id: msg.message_thread_id || undefined, text }),
      signal: AbortSignal.timeout(5000) }).catch(() => {});
    try {
      if (unbindCmd) {
        await env.DB.prepare("DELETE FROM tg_topic_binding WHERE id=1").run();
        await reply("已解除主題綁定，LINE 群組照片改回逐張傳給管理者。");
      } else if (!["group","supergroup"].includes(s(chat.type))) {
        await reply("請在 Telegram 群組的目標主題裡傳 /綁定主題。");
      } else {
        await env.DB.prepare(`INSERT INTO tg_topic_binding (id,chat_id,thread_id,chat_title,bound_at)
          VALUES (1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET chat_id=excluded.chat_id,
          thread_id=excluded.thread_id,chat_title=excluded.chat_title,bound_at=excluded.bound_at`)
          .bind(String(chat.id), msg.message_thread_id ? Number(msg.message_thread_id) : null,
            s(chat.title), nowIso()).run();
        await reply("🌈 主題綁定成功，LINE 綁定群組的照片會累積成相簿傳到這裡（滿 10 張或等 2 分鐘）。");
      }
    } catch (e) {
      console.log("telegram topic bind failed", String(e && e.message || e));
      await reply("綁定失敗：請先在 D1 執行 import-tg-album-v1.md 建表，再傳一次 /綁定主題。");
    }
    return json({ ok: true });
  }
  const inv = s(msg.text).trim().match(/^\/start(?:@\w+)?\s+inv_(\S+)$/);
  if (inv && chat.id !== undefined && env.DB) {
    const send = async (text) => fetch(`${tgApiBase(env)}/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat.id, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(5000) }).catch(() => {});
    try {
      const row = await env.DB.prepare(
        "SELECT * FROM tg_invite_codes WHERE code=? AND used_at IS NULL AND expires_at>?")
        .bind(inv[1], nowIso()).first();
      if (!row) { await send("這個邀請連結已失效或已使用，請回 LINE 活動頁重新取得。"); return json({ ok: true }); }
      const bind = await tgTopicBinding(env);
      if (!bind) { await send("小飛機群組尚未綁定，請聯繫主辦人。"); return json({ ok: true }); }
      const resp = await fetch(`${tgApiBase(env)}/bot${env.TELEGRAM_BOT_TOKEN}/createChatInviteLink`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: bind.chat_id, member_limit: 1,
          expire_date: Math.floor(Date.now() / 1000) + 86400,
          name: ("event-go " + s(row.display_name)).slice(0, 32) }),
        signal: AbortSignal.timeout(5000) });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.result?.invite_link) {
        console.log("tg invite link failed", resp.status, s(data.description));
        await send("產生群組邀請連結失敗，請聯繫主辦人（機器人需有邀請成員權限）。");
        return json({ ok: true });
      }
      await env.DB.prepare("UPDATE tg_invite_codes SET used_at=?,tg_chat_id=? WHERE code=?")
        .bind(nowIso(), String(chat.id), inv[1]).run();
      await send(`🌈 歡迎${row.display_name ? " " + row.display_name : ""}！這是活動照片備份群組的專屬邀請連結（一次性、24 小時內有效，請勿轉傳）：\n${data.result.invite_link}\n加入後在話題裡就能看群組照片相簿。`);
    } catch (e) {
      console.log("tg invite failed", String(e && e.message || e));
      await send("處理邀請時發生問題，請回 LINE 活動頁重新取得，或聯繫主辦人。");
    }
    return json({ ok: true });
  }
  const m = s(msg.text).trim().match(/^\/start(?:@\w+)?\s+(\S+)$/);
  if (m && chat.id !== undefined && env.DB) {
    try {
      const row = await env.DB.prepare(
        "SELECT * FROM telegram_link_codes WHERE code=? AND used_at IS NULL AND expires_at>?")
        .bind(m[1], nowIso()).first();
      if (row) {
        const tgName = s(chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(" ") || chat.username);
        await env.DB.batch([
          env.DB.prepare("UPDATE telegram_link_codes SET used_at=? WHERE code=?").bind(nowIso(), m[1]),
          env.DB.prepare(`INSERT INTO telegram_bindings (user_id,display_name,chat_id,tg_name,bound_at)
            VALUES (?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET display_name=excluded.display_name,
            chat_id=excluded.chat_id,tg_name=excluded.tg_name,bound_at=excluded.bound_at`)
            .bind(row.user_id, row.display_name || "", String(chat.id), tgName, nowIso()),
        ]);
        await fetch(`${tgApiBase(env)}/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ chat_id: chat.id,
            text: `🌈 綁定成功${row.display_name ? "（" + row.display_name + "）" : ""}，之後活動報名與新地點建議會通知到這裡。` }),
          signal: AbortSignal.timeout(5000),
        }).catch(() => {});
      }
    } catch (e) { console.log("telegram bind failed", String(e && e.message || e)); }
  }
  return json({ ok: true });
}
// 傳照片/檔案給所有已綁定管理者（sendPhoto 上限 10MB，超過改 sendDocument 上限 50MB）
async function sendTelegramPhoto(env, blob, caption, filename = "photo.jpg") {
  if (!env.TELEGRAM_BOT_TOKEN) return { ok: false, skipped: true, error: "尚未設定 TELEGRAM_BOT_TOKEN" };
  const recipients = await tgRecipients(env);
  if (!recipients.length) return { ok: false, skipped: true, error: "尚無已綁定管理者（也未設定 TELEGRAM_CHAT_ID）" };
  const method = blob.size > 10 * 1024 * 1024 ? "sendDocument" : "sendPhoto";
  const field = method === "sendPhoto" ? "photo" : "document";
  let sent = 0, lastError = "";
  for (const chatId of recipients) {
    try {
      const form = new FormData();
      form.append("chat_id", chatId);
      form.append(field, blob, filename);
      form.append("caption", s(caption).slice(0, 1024));
      form.append("parse_mode", "HTML");
      const resp = await fetch(`${tgApiBase(env)}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
        method: "POST", body: form, signal: AbortSignal.timeout(30000),
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.ok !== false) sent++;
      else lastError = s(data.description || resp.status);
    } catch (e) { lastError = String(e && e.message || e); }
  }
  return sent ? { ok: true, sent, total: recipients.length, method }
    : { ok: false, error: lastError || "送出失敗", sent: 0, total: recipients.length, method };
}
// 背景送通知：waitUntil 不拖慢回應，失敗只 log
function notifyTelegram(ctx, env, text, buttonText, buttonUrl) {
  const p = sendTelegram(env, text, buttonText, buttonUrl)
    .then((r) => { if (!r.ok && !r.skipped) console.log("telegram notify failed", r.status || "", r.error || ""); })
    .catch((e) => console.log("telegram notify error", String(e && e.message || e)));
  if (ctx && ctx.waitUntil) ctx.waitUntil(p);
  return p;
}
const SUGGESTION_CATEGORY_LABEL = { place: "📍 地點", spot: "🌿 景點", food: "🍽️ 餐廳/小吃", stay: "🏨 住宿" };


// ---------- Discord 活動頻道（綁 LINE 群組自動建頻道/身分組，一次性代碼綁 LINE/DC）----------
// env secrets：DISCORD_BOT_TOKEN、DISCORD_GUILD_ID、DISCORD_ACTIVITY_CATEGORY_ID、
// DISCORD_MANAGER_CATEGORY_ID（後者可缺，缺則管理頻道建在活動類別）。
// bot 需管理頻道/管理身分組，且 bot 身分組須拖到活動身分組上方，否則發不了身分組。
// 表未建（import-discord-v1 SQL 未跑）或 secrets 未齊：靜默略過，不擋綁定主流程。
const DISCORD_503 = "Discord 功能尚未啟用（資料表未建立，請先執行 import-discord-v1 SQL，並確認 Cloudflare secrets）";
function discordConfig(env) {
  const cfg = { token: s(env.DISCORD_BOT_TOKEN).trim(), guildId: s(env.DISCORD_GUILD_ID).trim(),
    activityCategoryId: s(env.DISCORD_ACTIVITY_CATEGORY_ID).trim(),
    managerCategoryId: s(env.DISCORD_MANAGER_CATEGORY_ID).trim(),
    clientId: s(env.DISCORD_CLIENT_ID).trim(),
    clientSecret: s(env.DISCORD_CLIENT_SECRET).trim() };
  cfg.ready = Boolean(cfg.token && /^\d+$/.test(cfg.guildId) && /^\d+$/.test(cfg.activityCategoryId));
  cfg.oauthReady = Boolean(cfg.ready && cfg.clientSecret);
  return cfg;
}
function discordApiBase(env) { return env.DISCORD_API_BASE_URL || "https://discord.com/api/v10"; }
async function discordApi(env, method, path, body) {
  const cfg = discordConfig(env);
  const resp = await fetch(`${discordApiBase(env)}${path}`, { method,
    headers: { authorization: `Bot ${cfg.token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const detail = data.errors ? " " + JSON.stringify(data.errors).slice(0, 300) : "";
    const err = new Error(`Discord API ${resp.status}${data.code ? " code " + data.code : ""} ${s(data.message || resp.statusText || "").slice(0, 160)}${detail}`);
    err.discordStatus = resp.status; err.discordCode = data.code || null;
    throw err;
  }
  return data;
}
function discordSanitizeChannelName(raw, fallback) {
  const base = s(raw).toLowerCase().replace(/[\s_]+/g, "-")
    .replace(/[^\p{L}\p{N}-]/gu, "").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return (base || fallback).slice(0, 90);
}
function discordChannelName(act, suffix) {
  const num = (s(act.id).match(/(\d+)$/) || [])[1];
  return discordSanitizeChannelName(
    `行程${num ? Number(num) : ""}-${s(act.title) || act.id}${suffix || ""}`, `activity-${act.id}`);
}
// 身分組命名：「行程11成員」／「行程11車長」
function discordRoleName(act, kind) {
  const num = (s(act.id).match(/(\d+)$/) || [])[1];
  return `行程${num ? Number(num) : ""}${kind}`.slice(0, 100);
}
// 管理頻道命名：「活動11車長群 活動名」
function discordLeaderLabel(act) {
  const num = (s(act.id).match(/(\d+)$/) || [])[1];
  return `活動${num ? Number(num) : ""}車長群 ${s(act.title) || act.id}`.slice(0, 100);
}
function discordLeaderChannelName(act) {
  return discordSanitizeChannelName(discordLeaderLabel(act), `activity-${act.id}-leaders`);
}
const discordRenameCheckedAt = new Map();
let discordBotUserIdCache = "";
async function discordBotUserId(env) {
  if (discordBotUserIdCache) return discordBotUserIdCache;
  const me = await discordApi(env, "GET", "/users/@me");
  discordBotUserIdCache = String(me.id || "");
  return discordBotUserIdCache;
}
// 私人頻道 @everyone 拒絕檢視時，bot 自己的身分組若無 overwrite 檢視權也會被擋
// （管理頻道權限不繞過檢視；只有系統管理員繞過），GET/PATCH 頻道回 403 Missing Access。
// 故建頻道與修復既有頻道都給 bot 本人（type 1）檢視＋管理頻道 overwrite。
const DISCORD_VIEW = 1024, DISCORD_MANAGE_CHANNELS = 16;
const DISCORD_MEMBER_ALLOW = String(1024 + 2048 + 32768 + 65536);
const DISCORD_BOT_ALLOW = String(DISCORD_VIEW + DISCORD_MANAGE_CHANNELS + 2048 + 32768 + 65536);
function discordPrivateOverwrites(cfg, roleId, botId) {
  const list = [
    { id: cfg.guildId, type: 0, deny: String(DISCORD_VIEW) },
    { id: roleId, type: 0, allow: DISCORD_MEMBER_ALLOW },
  ];
  if (botId) list.push({ id: botId, type: 1, allow: DISCORD_BOT_ALLOW });
  return list;
}
// 修復既有私人頻道 bot 無檢視權：先補 bot overwrite，再讀頻道。
async function discordGetChannelRepairingBotAccess(env, channelId) {
  try {
    return await discordApi(env, "GET", `/channels/${channelId}`);
  } catch (e) {
    if (!e || e.discordStatus !== 403) throw e;
    const botId = await discordBotUserId(env);
    // 只補 bot 本人 overwrite，不整包 PATCH overwrites，避免洗掉 @everyone 拒絕檢視而變公開。
    await discordApi(env, "PUT", `/channels/${channelId}/permissions/${botId}`,
      { type: 1, allow: DISCORD_BOT_ALLOW, deny: "0" });
    return await discordApi(env, "GET", `/channels/${channelId}`);
  }
}
// 既有活動同步改名（成員/車長身分組＋管理頻道名稱/topic）；已正確則不 PATCH。
// 同步修復活動/管理私人頻道 bot 檢視權（舊頻道建時沒給 bot overwrite）。
async function syncDiscordLeaderNames(env, cfg, act, row) {
  const last = discordRenameCheckedAt.get(act.id) || 0;
  if (Date.now() - last < 10 * 60 * 1000) return;
  const leaderLabel = discordLeaderLabel(act);
  const leaderChannelName = discordLeaderChannelName(act);
  if (row.role_id || row.leader_role_id) {
    const roles = await discordApi(env, "GET", `/guilds/${cfg.guildId}/roles`);
    for (const [roleId, want] of [
      [row.role_id, discordRoleName(act, "成員")],
      [row.leader_role_id, discordRoleName(act, "車長")],
    ]) {
      if (!roleId) continue;
      const role = (roles || []).find((r) => String(r.id) === String(roleId));
      if (role && role.name !== want)
        await discordApi(env, "PATCH", `/guilds/${cfg.guildId}/roles/${roleId}`,
          { name: want });
    }
  }
  const botId = await discordBotUserId(env).catch(() => "");
  if (row.channel_id) {
    const channel = await discordGetChannelRepairingBotAccess(env, row.channel_id);
    const hasBot = (channel.permission_overwrites || [])
      .some((o) => String(o.id) === botId && (BigInt(o.allow || "0") & BigInt(DISCORD_VIEW)) !== 0n);
    if (botId && !hasBot)
      await discordApi(env, "PUT", `/channels/${row.channel_id}/permissions/${botId}`,
        { type: 1, allow: DISCORD_BOT_ALLOW, deny: "0" });
  }
  if (row.manager_channel_id) {
    const channel = await discordGetChannelRepairingBotAccess(env, row.manager_channel_id);
    const hasBot = (channel.permission_overwrites || [])
      .some((o) => String(o.id) === botId && (BigInt(o.allow || "0") & BigInt(DISCORD_VIEW)) !== 0n);
    if (channel && (channel.name !== leaderChannelName || s(channel.topic) !== leaderLabel))
      await discordApi(env, "PATCH", `/channels/${row.manager_channel_id}`,
        { name: leaderChannelName, topic: leaderLabel,
          ...(botId && !hasBot
            ? { permission_overwrites: discordPrivateOverwrites(cfg, row.leader_role_id, botId) } : {}) });
    else if (botId && !hasBot)
      await discordApi(env, "PUT", `/channels/${row.manager_channel_id}/permissions/${botId}`,
        { type: 1, allow: DISCORD_BOT_ALLOW, deny: "0" });
  }
  discordRenameCheckedAt.set(act.id, Date.now());
}
async function discordActivityRow(env, activityId) {
  try { return await env.DB.prepare("SELECT * FROM discord_activity_channels WHERE activity_id=?")
    .bind(activityId).first(); } catch { return null; }
}
function discordErrorHint(e) {
  const st = e && e.discordStatus, msg = String(e && e.message || e || "");
  if (/no such table/i.test(msg)) return "資料表未建立：請先在 D1 Console 執行 import-discord-v1 SQL，再按一次";
  if (st === 403 && e.discordCode === 50001) return "bot 看不到該私人頻道（Missing Access）：新版會自動補 bot 檢視權再改名；若仍失敗，請在該頻道權限手動加入 bot 並允許檢視頻道，或給 bot 身分組「系統管理員」，再按一次";
  if (st === 403) return "bot 權限不足：伺服器設定→身分組，確認 bot 身分組有「管理頻道＋管理身分組」且拖到最上方；若邀請時沒勾這兩個權限，需用新權限重新邀請 bot";
  if (st === 404) return "找不到伺服器或類別：確認 DISCORD_GUILD_ID／DISCORD_ACTIVITY_CATEGORY_ID／DISCORD_MANAGER_CATEGORY_ID 是正確 ID（類別 ID 要複製「類別」本身，不是頻道）";
  if (st === 400) return "Discord 拒絕參數：多半是類別 ID 指到非類別頻道，或頻道/身分組名稱不合規";
  if (st === 401) return "DISCORD_BOT_TOKEN 無效：到 Developer Portal 重設權杖後更新 Cloudflare secret";
  if (st === 429) return "Discord 限流，稍等一分鐘再按";
  return "";
}
async function ensureDiscordActivityDetailed(env, act) {
  const cfg = discordConfig(env);
  if (!act || !act.id) return { row: null, step: "檢查活動", error: "活動資料缺失" };
  if (!cfg.ready) return { row: null, step: "檢查 secrets",
    error: "secrets 未齊或 ID 非數字（DISCORD_BOT_TOKEN / DISCORD_GUILD_ID / DISCORD_ACTIVITY_CATEGORY_ID）" };
  let step = "檢查資料表 discord_activity_channels";
  try {
    const existing = await env.DB.prepare("SELECT * FROM discord_activity_channels WHERE activity_id=?")
      .bind(act.id).first();
    if (existing) {
      step = "同步身分組改名";
      try {
        await syncDiscordLeaderNames(env, cfg, act, existing);
        return { row: existing, step: "已建立（身分組名稱已同步）", error: "" };
      } catch (e) {
        const error = String(e && e.message || e);
        console.log("discord leader rename failed", act.id, error);
        return { row: existing, step, error, hint: discordErrorHint(e) };
      }
    }
    const num = (s(act.id).match(/(\d+)$/) || [])[1];
    const label = `行程${num ? Number(num) : ""} ${s(act.title) || act.id}`.slice(0, 90);
    step = "建立活動身分組";
    const role = await discordApi(env, "POST", `/guilds/${cfg.guildId}/roles`,
      { name: discordRoleName(act, "成員"), mentionable: false });
    step = "建立車長身分組";
    const leaderRole = await discordApi(env, "POST", `/guilds/${cfg.guildId}/roles`,
      { name: discordRoleName(act, "車長"), mentionable: false });
    const botId = await discordBotUserId(env).catch(() => "");
    const overwrites = (roleId) => discordPrivateOverwrites(cfg, roleId, botId);
    step = "建立活動頻道（活動類別下）";
    const channel = await discordApi(env, "POST", `/guilds/${cfg.guildId}/channels`, {
      name: discordChannelName(act), type: 0, parent_id: cfg.activityCategoryId,
      topic: `${label}｜LINE 群組成員專屬`, permission_overwrites: overwrites(role.id) });
    step = "建立管理頻道（管理類別下）";
    const managerChannel = await discordApi(env, "POST", `/guilds/${cfg.guildId}/channels`, {
      name: discordLeaderChannelName(act), type: 0,
      parent_id: /^\d+$/.test(cfg.managerCategoryId) ? cfg.managerCategoryId : cfg.activityCategoryId,
      topic: discordLeaderLabel(act), permission_overwrites: overwrites(leaderRole.id) });
    step = "寫入資料表";
    await env.DB.prepare(`INSERT INTO discord_activity_channels
      (activity_id,role_id,leader_role_id,channel_id,manager_channel_id,created_at)
      VALUES (?,?,?,?,?,?) ON CONFLICT(activity_id) DO NOTHING`)
      .bind(act.id, String(role.id), String(leaderRole.id), String(channel.id),
        String(managerChannel.id), nowIso()).run();
    console.log("discord activity ready", act.id, channel.id, managerChannel.id);
    return { row: await discordActivityRow(env, act.id), step: "完成", error: "" };
  } catch (e) {
    const error = String(e && e.message || e);
    console.log("discord ensure activity failed", act.id, step, error);
    return { row: null, step, error, hint: discordErrorHint(e) };
  }
}
async function ensureDiscordActivity(env, act) {
  const r = await ensureDiscordActivityDetailed(env, act);
  return r.row;
}
// 建頻道前健檢：類別是否存在且真的是類別(type 4)、bot 是否有管理頻道/管理身分組。
async function discordDiagnostics(env) {
  const cfg = discordConfig(env);
  const out = { guildName: "", activityCategory: "", managerCategory: "",
    canManageChannels: null, canManageRoles: null, canCreateInvite: null, error: "" };
  try {
    const [guild, channels, me] = await Promise.all([
      discordApi(env, "GET", `/guilds/${cfg.guildId}`),
      discordApi(env, "GET", `/guilds/${cfg.guildId}/channels`),
      discordApi(env, "GET", "/users/@me"),
    ]);
    out.guildName = s(guild.name);
    const catText = (id) => {
      if (!/^\d+$/.test(id)) return "未設定";
      const c = (channels || []).find((x) => String(x.id) === id);
      if (!c) return "❌ 伺服器裡找不到這個 ID";
      return c.type === 4 ? `✅ ${c.name}` : `❌ ${c.name} 不是類別（type ${c.type}），要複製類別的 ID`;
    };
    out.activityCategory = catText(cfg.activityCategoryId);
    out.managerCategory = catText(cfg.managerCategoryId);
    const [member, roles] = await Promise.all([
      discordApi(env, "GET", `/guilds/${cfg.guildId}/members/${me.id}`),
      discordApi(env, "GET", `/guilds/${cfg.guildId}/roles`),
    ]);
    let perms = 0n;
    for (const r of roles || []) {
      if (String(r.id) === cfg.guildId || (member.roles || []).includes(String(r.id)))
        perms |= BigInt(r.permissions || "0");
    }
    const admin = (perms & 0x8n) !== 0n;
    out.canManageChannels = admin || (perms & 0x10n) !== 0n;
    out.canManageRoles = admin || (perms & 0x10000000n) !== 0n;
    out.canCreateInvite = admin || (perms & 0x1n) !== 0n;
  } catch (e) { out.error = String(e && e.message || e); out.hint = discordErrorHint(e); }
  return out;
}
let discordVerifyKeyCache = "";
async function discordVerifyKey(env) {
  if (s(env.DISCORD_PUBLIC_KEY).trim()) return s(env.DISCORD_PUBLIC_KEY).trim();
  if (discordVerifyKeyCache) return discordVerifyKeyCache;
  const app = await discordApi(env, "GET", "/oauth2/applications/@me");
  discordVerifyKeyCache = s(app.verify_key);
  return discordVerifyKeyCache;
}
function hexBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
async function handleDiscordInteractions(request, env) {
  const cfg = discordConfig(env);
  if (!cfg.token) return json({ error: "not configured" }, 503);
  const sig = request.headers.get("x-signature-ed25519") || "";
  const ts = request.headers.get("x-signature-timestamp") || "";
  const raw = await request.text();
  try {
    const key = await crypto.subtle.importKey("raw", hexBytes(await discordVerifyKey(env)),
      { name: "Ed25519" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("Ed25519", key, hexBytes(sig),
      new TextEncoder().encode(ts + raw));
    if (!ok) return json({ error: "bad signature" }, 401);
  } catch (e) { return json({ error: "verify failed" }, 401); }
  const body = JSON.parse(raw || "{}");
  if (body.type === 1) return json({ type: 1 });
  const reply = (content) => json({ type: 4, data: { content, flags: 64 } });
  if (body.type !== 2 || s(body.data && body.data.name) !== "加入活動") return reply("未知指令。");
  const opt = ((body.data.options || []).find((o) => o.name === "代碼") || {}).value;
  const code = s(opt).trim().toUpperCase();
  const dcUser = (body.member && body.member.user) || body.user || {};
  if (!code || !dcUser.id) return reply("請輸入一次性代碼（在 LINE 活動頁取得）。");
  try {
    const row = await env.DB.prepare(
      "SELECT * FROM discord_bind_codes WHERE code=? AND used_at IS NULL AND expires_at>?")
      .bind(code, nowIso()).first();
    if (!row) return reply("代碼無效、已使用或已過期，請回 LINE 活動頁重新取得。");
    const act = await getActivityRow(env, row.activity_id);
    const dc = act && await ensureDiscordActivity(env, act);
    if (!dc) return reply("活動頻道尚未建立，請聯繫管理者。");
    const roles = await groupRoles(env, row.activity_id, row.line_user_id);
    await env.DB.batch([
      env.DB.prepare("UPDATE discord_bind_codes SET used_at=?,discord_user_id=? WHERE code=?")
        .bind(nowIso(), String(dcUser.id), code),
      env.DB.prepare(`INSERT INTO discord_bindings (line_user_id,discord_user_id,discord_name,bound_at)
        VALUES (?,?,?,?) ON CONFLICT(line_user_id) DO UPDATE SET
        discord_user_id=excluded.discord_user_id,discord_name=excluded.discord_name,bound_at=excluded.bound_at`)
        .bind(row.line_user_id, String(dcUser.id), s(dcUser.username), nowIso()),
    ]);
    await discordApi(env, "PUT",
      `/guilds/${cfg.guildId}/members/${dcUser.id}/roles/${dc.role_id}`);
    let extra = "";
    if (roles.canManage) {
      await discordApi(env, "PUT",
        `/guilds/${cfg.guildId}/members/${dcUser.id}/roles/${dc.leader_role_id}`);
      extra = "，並已取得車長身分組（管理頻道可見）";
    }
    return reply(`🌈 綁定成功${row.display_name ? "（" + row.display_name + "）" : ""}，活動頻道已開放${extra}。`);
  } catch (e) {
    console.log("discord join failed", String(e && e.message || e));
    return reply("綁定失敗，請聯繫管理者（bot 身分組需在活動身分組上方）。");
  }
}

// ---------- Discord OAuth 一次性加入連結（v139，取代手打代碼為主流程）----------
// 評估：Gateway 需常駐 WebSocket 聽 GUILD_MEMBER_ADD，且事件不帶用了哪個邀請，
// 只能比對邀請使用次數推測，多人同時加入會誤判，Worker 也無法常駐。
// OAuth guilds.join 官方支援：使用者點專屬一次性連結→Discord 授權頁同意
// identify+guilds.join→callback 換 token→bot 用 Add Guild Member 直接把人拉進
// 伺服器並帶 roles，一次完成加入+綁 LINE userId+發身分組，不用打代碼。
// 前置：DISCORD_CLIENT_SECRET secret、Developer Portal OAuth2 Redirects 加
// <origin>/api/discord/oauth/callback、bot 身分組需「建立邀請」權限
// （官方文件：Add Guild Member 需 CREATE_INSTANT_INVITE）。
// state 用 discord_bind_codes 存 32 碼長 token（與 8 碼手打代碼並存，任一用掉全作廢）。
function discordHtmlPage(title, bodyHtml, status = 200) {
  return new Response(`<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><title>${title}</title>
<style>:root{color-scheme:light only}body{font-family:-apple-system,"PingFang TC","Microsoft JhengHei",sans-serif;
background:#f7f3ea;color:#1d2b26;margin:0;padding:24px 18px;line-height:1.7}
.card{max-width:460px;margin:8vh auto;background:#fff;border-radius:16px;padding:26px 22px;
box-shadow:0 4px 20px rgba(0,0,0,.08)}h1{font-size:1.3rem;margin:0 0 10px}
a.btn{display:block;text-align:center;background:#5865F2;color:#fff;text-decoration:none;
border-radius:12px;padding:14px;margin-top:18px;font-weight:700}
.note{color:#667;font-size:.92rem}</style></head>
<body><div class="card"><h1>${title}</h1>${bodyHtml}</div></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
async function discordClientId(env) {
  const cfg = discordConfig(env);
  if (/^\d+$/.test(cfg.clientId)) return cfg.clientId;
  const app = await discordApi(env, "GET", "/oauth2/applications/@me");
  return String(app.id);
}
async function discordBindRow(env, code) {
  if (!code) return null;
  try {
    return await env.DB.prepare(
      "SELECT * FROM discord_bind_codes WHERE code=? AND used_at IS NULL AND expires_at>?")
      .bind(code, nowIso()).first();
  } catch { return null; }
}
async function handleDiscordJoin(request, env, url) {
  const cfg = discordConfig(env);
  const state = s(url.searchParams.get("state")).trim();
  const row = await discordBindRow(env, state);
  if (!row) return discordHtmlPage("連結無效或已過期",
    "<p>這個一次性加入連結已使用、已作廢或超過 24 小時。請回 LINE 活動頁重新取得。</p>", 410);
  if (!cfg.oauthReady) return discordHtmlPage("尚未啟用一鍵加入",
    "<p>管理者尚未完成 Discord OAuth 設定（DISCORD_CLIENT_SECRET）。請先用 LINE 活動頁的 8 碼代碼，在 Discord 輸入 /加入活動 代碼。</p>", 503);
  try {
    const redirectUri = `${url.origin}/api/discord/oauth/callback`;
    const auth = new URL("https://discord.com/oauth2/authorize");
    auth.searchParams.set("client_id", await discordClientId(env));
    auth.searchParams.set("redirect_uri", redirectUri);
    auth.searchParams.set("response_type", "code");
    auth.searchParams.set("scope", "identify guilds.join");
    auth.searchParams.set("state", state);
    return Response.redirect(auth.toString(), 302);
  } catch (e) {
    console.log("discord join redirect failed", String(e && e.message || e));
    return discordHtmlPage("加入失敗", "<p>無法連到 Discord，請稍後再點一次連結，或改用 8 碼代碼加入。</p>", 502);
  }
}
async function handleDiscordOAuthCallback(request, env, url) {
  const cfg = discordConfig(env);
  const state = s(url.searchParams.get("state")).trim();
  const code = s(url.searchParams.get("code")).trim();
  if (url.searchParams.get("error")) return discordHtmlPage("已取消授權",
    "<p>你取消了 Discord 授權，尚未加入。回 LINE 活動頁重新取得連結即可再試。</p>", 400);
  const row = await discordBindRow(env, state);
  if (!row || !code) return discordHtmlPage("連結無效或已過期",
    "<p>這個一次性加入連結已使用、已作廢或超過 24 小時。請回 LINE 活動頁重新取得。</p>", 410);
  if (!cfg.oauthReady) return discordHtmlPage("尚未啟用一鍵加入",
    "<p>管理者尚未完成 Discord OAuth 設定，請改用 8 碼代碼加入。</p>", 503);
  try {
    const redirectUri = `${url.origin}/api/discord/oauth/callback`;
    const tokenResp = await fetch(`${discordApiBase(env)}/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: await discordClientId(env), client_secret: cfg.clientSecret,
        grant_type: "authorization_code", code, redirect_uri: redirectUri,
      }).toString(),
      signal: AbortSignal.timeout(10000),
    });
    const tokenData = await tokenResp.json().catch(() => ({}));
    if (!tokenResp.ok || !tokenData.access_token) {
      console.log("discord oauth token failed", tokenResp.status, s(tokenData.error));
      return discordHtmlPage("授權失敗",
        "<p>Discord 授權交換失敗（多半是 Redirect URI 或 Client Secret 設定不符）。請聯繫管理者，或改用 8 碼代碼加入。</p>", 502);
    }
    const meResp = await fetch(`${discordApiBase(env)}/users/@me`, {
      headers: { authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(10000),
    });
    const me = await meResp.json().catch(() => ({}));
    if (!meResp.ok || !me.id) return discordHtmlPage("授權失敗",
      "<p>讀不到你的 Discord 帳號，請重新取得連結再試。</p>", 502);
    const act = await getActivityRow(env, row.activity_id);
    const dc = act && await ensureDiscordActivity(env, act);
    if (!dc) return discordHtmlPage("活動頻道尚未建立",
      "<p>請聯繫管理者先建立 Discord 活動頻道，再重新取得連結。</p>", 503);
    const roles = await groupRoles(env, row.activity_id, row.line_user_id);
    const roleIds = [String(dc.role_id)];
    if (roles.canManage) roleIds.push(String(dc.leader_role_id));
    // Add Guild Member：201 新加入（可帶 roles）；204 已在伺服器（roles 不套用，下方逐一補發）
    await discordApi(env, "PUT", `/guilds/${cfg.guildId}/members/${me.id}`,
      { access_token: tokenData.access_token, roles: roleIds });
    for (const roleId of roleIds) {
      await discordApi(env, "PUT", `/guilds/${cfg.guildId}/members/${me.id}/roles/${roleId}`);
    }
    await env.DB.batch([
      env.DB.prepare("UPDATE discord_bind_codes SET used_at=?,discord_user_id=? WHERE activity_id=? AND line_user_id=? AND used_at IS NULL")
        .bind(nowIso(), String(me.id), row.activity_id, row.line_user_id),
      env.DB.prepare(`INSERT INTO discord_bindings (line_user_id,discord_user_id,discord_name,bound_at)
        VALUES (?,?,?,?) ON CONFLICT(line_user_id) DO UPDATE SET
        discord_user_id=excluded.discord_user_id,discord_name=excluded.discord_name,bound_at=excluded.bound_at`)
        .bind(row.line_user_id, String(me.id), s(me.username), nowIso()),
    ]);
    const channelUrl = `https://discord.com/channels/${cfg.guildId}/${dc.channel_id}`;
    return discordHtmlPage("🌈 加入成功",
      `<p>${row.display_name ? "「" + s(row.display_name).replace(/[<>&"]/g, "") + "」" : "你"}已加入 Discord 伺服器，活動頻道已開放${roles.canManage ? "，車長身分組與管理頻道也已開放" : ""}。</p>
       <a class="btn" href="${channelUrl}">開啟 Discord 活動頻道</a>
       <p class="note">若 Discord App 沒有自動跳轉，請手動開啟 Discord，活動頻道會出現在活動類別下。</p>`);
  } catch (e) {
    console.log("discord oauth join failed", String(e && e.message || e));
    const hint = e && e.discordStatus === 403
      ? "bot 權限不足：需確認 bot 身分組有「建立邀請＋管理身分組」且拖到活動身分組上方。"
      : "請回 LINE 活動頁重新取得連結再試，或改用 8 碼代碼加入。";
    return discordHtmlPage("加入失敗", `<p>${hint}</p>`, 502);
  }
}
async function registerDiscordCommand(env) {
  const app = await discordApi(env, "GET", "/oauth2/applications/@me");
  const cfg = discordConfig(env);
  return discordApi(env, "POST", `/applications/${app.id}/guilds/${cfg.guildId}/commands`, {
    name: "加入活動", description: "輸入 LINE 活動頁的一次性代碼，綁定並開放活動頻道",
    options: [{ name: "代碼", description: "一次性代碼", type: 3, required: true }] });
}

// ---------- LINE webhook：文字指令「阿清旅遊」 ----------
// 使用者在官方帳號聊天室輸入「阿清旅遊」→ reply 進行中活動 Flex 輪播（最多 10 頁，
// v203 Chuan 更正：多頁 Flex carousel 上限 10 頁，不是連結 10 個）。需在 Cloudflare runtime secrets 設 LINE_CHANNEL_SECRET，
// 並在 LINE Developers 後台把 webhook URL 設為 /api/line/webhook、開啟 Use webhook。
// 舊 GAS doPost 有分流 body.events 到 handleLineWebhook，但該函式未定義，舊 webhook 本就無效。
const LIFF_ID_FALLBACK = "2008568136-hwE2jXK5"; // 公開識別碼，同前端 CONFIG.LIFF_ID

async function verifyLineSignature(env, rawBody, signature) {
  const secret = s(env.LINE_CHANNEL_SECRET).trim();
  if (!secret || !signature) return false;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const expected = btoa(String.fromCharCode(...new Uint8Array(mac)));
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

function flexCoverUrl(v) {
  let u = s(v).trim();
  if (!/^https:\/\//i.test(u)) return "";
  try { u = encodeURI(decodeURI(u)); } catch { try { u = encodeURI(u); } catch { return ""; } }
  return u.length <= 2000 ? u : "";
}
// Flex URI 事前驗證：reply token 一次性，Flex 被 LINE 拒絕後 fallback 文字也救不回，
// 送出前把非法 uri 的按鈕移除、其他元件拿掉 action，絕不讓整則 Flex 因單一連結失敗。
function cleanFlexUri(v) {
  let u = s(v).trim().replace(/[|｜)）\]】」』>]+$/,"").replace(/^[<（(\[【「『]+/,"");
  if (!u || u.length > 1000 || /[\s|｜()（）<>"']/.test(u)) return "";
  if (!/^(https?|line|tel|mailto):/i.test(u)) return "";
  try { const x = new URL(u); if (!x.protocol) return ""; } catch { return ""; }
  if (/[^\x00-\x7F]/.test(u)) { try { u = encodeURI(u); } catch { return ""; } }
  return u;
}
function extractFlexLinks(line) {
  return [...s(line).matchAll(/https?:\/\/[^\s|｜()（）<>"']+/gi)]
    .map((m) => cleanFlexUri(m[0].replace(/[.,，。;；:：!！?？]+$/,""))).filter(Boolean);
}
function sanitizeFlex(node) {
  if (Array.isArray(node)) {
    for (let i = node.length - 1; i >= 0; i--) {
      const c = node[i];
      if (c && typeof c === "object") {
        if (c.type === "button" && c.action && c.action.type === "uri" && !cleanFlexUri(c.action.uri)) { node.splice(i, 1); continue; }
        if (c.type === "image" && !cleanFlexUri(c.url)) { node.splice(i, 1); continue; }
        sanitizeFlex(c);
      }
    }
    return node;
  }
  if (node && typeof node === "object") {
    if (node.action && node.action.type === "uri") {
      const u = cleanFlexUri(node.action.uri);
      if (u) node.action.uri = u; else delete node.action;
    }
    if (node.hero && node.hero.type === "image" && !cleanFlexUri(node.hero.url)) delete node.hero;
    for (const v of Object.values(node)) sanitizeFlex(v);
  }
  return node;
}
function activityFlexBubble(env, r, token) {
  const liffId = env.LIFF_ID || LIFF_ID_FALLBACK;
  const uri = `https://liff.line.me/${liffId}/index.html?page=detail&id=${encodeURIComponent(r.id)}${token ? `&st=${encodeURIComponent(token)}` : ""}`;
  // 卡片不寫可否報名與人數（2026-12-20 Chuan 定）：狀態進活動頁點「查看報名情形」才看，
  // 分享出去的卡片也不會因人數變動過時。
  // 阿清旅遊卡不顯示地點/YT 連結（v203 Chuan 更正，還原 v200 前）；
  // 地點連結只在 /行程 完整原文卡。也不顯示報名狀態/人數。
  const sub = [s(r.area), s(r.date_text)].filter(Boolean).join("｜");
  const bubble = {
    type: "bubble",
    body: {
      type: "box", layout: "vertical", spacing: "sm",
      contents: [
        { type: "text", text: (s(r.title) || "旅行活動").slice(0, 100), weight: "bold", size: "lg", wrap: true },
        sub ? { type: "text", text: sub.slice(0, 100), size: "sm", color: "#8a8a8a", wrap: true } : null,
        s(r.price) ? { type: "text", text: `NT$ ${s(r.price)}`, size: "md", color: "#2F7A72", weight: "bold" } : null,
      ].filter(Boolean),
    },
    footer: {
      type: "box", layout: "vertical",
      contents: [
        { type: "button", style: "primary", color: "#17233D", height: "sm",
          action: { type: "uri", label: "查看活動", uri } },
      ],
    },
  };
  const cover = flexCoverUrl(r.cover_image);
  // 左上標籤「行程11」：編號取活動 id 尾數（trip011→11），方便對照「阿清旅遊11」指令
  const numMatch = s(r.id).match(/(\d+)$/);
  const tripLabel = numMatch ? `行程${parseInt(numMatch[1], 10)}` : "";
  if (cover && tripLabel) {
    bubble.hero = { type: "box", layout: "vertical", contents: [
      { type: "image", url: cover, size: "full", aspectRatio: "20:13", aspectMode: "cover" },
      { type: "box", layout: "vertical", position: "absolute", offsetTop: "12px", offsetStart: "12px", flex: 0,
        width: `${48 + String(parseInt(numMatch[1], 10)).length * 9}px`, alignItems: "center",
        backgroundColor: "#17233D", cornerRadius: "md", paddingAll: "6px",
        contents: [{ type: "text", text: tripLabel, size: "sm", weight: "bold", color: "#FFFFFF" }] },
    ] };
  } else if (cover) {
    bubble.hero = { type: "image", url: cover, size: "full", aspectRatio: "20:13", aspectMode: "cover" };
  } else if (tripLabel) {
    bubble.body.contents.unshift({ type: "text", text: tripLabel, size: "sm", weight: "bold", color: "#2F7A72" });
  }
  return bubble;
}

// /活動相簿 入口卡：進該活動 photos 頁（不寫人數/張數，避免卡片過時）
function photosFlexBubble(env, r) {
  const sub = [s(r.area), s(r.date_text)].filter(Boolean).join("｜");
  const bubble = {
    type: "bubble",
    body: {
      type: "box", layout: "vertical", spacing: "sm",
      contents: [
        { type: "text", text: "📷 活動相簿", weight: "bold", size: "lg", wrap: true },
        { type: "text", text: (s(r.title) || "旅行活動").slice(0, 100), size: "md", weight: "bold", wrap: true },
        sub ? { type: "text", text: sub.slice(0, 100), size: "sm", color: "#8a8a8a", wrap: true } : null,
        { type: "text", text: "依地點分相簿，可上傳、按愛心、留言與下載照片。", size: "sm", wrap: true },
      ].filter(Boolean),
    },
    footer: {
      type: "box", layout: "vertical",
      contents: [
        { type: "button", style: "primary", color: "#17233D", height: "sm",
          action: { type: "uri", label: "查看活動相簿",
            uri: liffUrl(env, `page=photos&id=${encodeURIComponent(r.id)}`) } },
      ],
    },
  };
  const cover = flexCoverUrl(r.cover_image);
  if (cover) bubble.hero = { type: "image", url: cover, size: "full", aspectRatio: "20:13", aspectMode: "cover" };
  return bubble;
}

// 通用入口卡：標題/活動/說明/按鈕（指令共用，不寫人數避免過時）
function entryFlexBubble(env, o) {
  const sub = o.act ? [s(o.act.area), s(o.act.date_text)].filter(Boolean).join("｜") : "";
  const bubble = {
    type: "bubble",
    body: { type: "box", layout: "vertical", spacing: "sm", contents: [
      { type: "text", text: o.title, weight: "bold", size: "lg", wrap: true },
      o.act ? { type: "text", text: (s(o.act.title) || "旅行活動").slice(0, 100), size: "md", weight: "bold", wrap: true } : null,
      sub ? { type: "text", text: sub.slice(0, 100), size: "sm", color: "#8a8a8a", wrap: true } : null,
      o.desc ? { type: "text", text: o.desc, size: "sm", wrap: true } : null,
    ].filter(Boolean) },
    footer: { type: "box", layout: "vertical", spacing: "sm", contents: (o.buttons || []).filter((b) => cleanFlexUri(b.uri)).map((b) => ({
      type: "button", style: b.style || "primary", color: b.color || "#17233D", height: "sm",
      action: { type: "uri", label: b.label.slice(0, 20), uri: cleanFlexUri(b.uri) } })) },
  };
  const cover = o.act && flexCoverUrl(o.act.cover_image);
  if (cover && o.hero !== false) bubble.hero = { type: "image", url: cover, size: "full", aspectRatio: "20:13", aspectMode: "cover" };
  return bubble;
}
function notOpenFlexBubble(title, desc, act, env) {
  return entryFlexBubble(env, { title, act, desc, hero: false,
    buttons: act ? [{ label: "查看活動", uri: liffUrl(env, `page=detail&id=${encodeURIComponent(act.id)}`) }] : [] });
}
// /行程：今天是活動第幾天（未開始=1，已結束=最後一天）
function currentDayNumber(act) {
  const days = Math.max(1, activityDayCount(act) || 1);
  const start = s(act.event_date).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return 1;
  const diff = Math.round((Date.parse(todayTaipei()) - Date.parse(start)) / 86400000) + 1;
  return Math.min(days, Math.max(1, diff));
}
function activityDayCount(act) {
  const declared = Number(act.days) || 0;
  if (declared > 0) return declared;
  let arr = [];
  try { arr = JSON.parse(act.itinerary_days || "[]"); } catch { arr = []; }
  if (Array.isArray(arr)) {
    let n = arr.length;
    while (n > 0 && !s(arr[n - 1]).trim()) n--;
    if (n > 0) return n;
  }
  const chunks = s(act.itinerary).split("||").map((x) => x.trim()).filter(Boolean);
  return chunks.length;
}
function dayEntryBubble(env, act, dayOverride) {
  const day = dayOverride || currentDayNumber(act);
  return entryFlexBubble(env, { title: `🗓️ 第 ${day} 天行程`, act,
    desc: "查看當日行程、地點與群友建議，也可以提供個人的地點。",
    buttons: [{ label: "查看當日行程", uri: liffUrl(env, `page=day&id=${encodeURIComponent(act.id)}&day=${day}`) }] });
}

// /行程N 後端多頁 Flex：同前端 shareDay（漸層時間表＋分類卡），bot reply 直接送
const DAY_FLEX_PALETTES=[["#2F7A72","#7FC8A9"],["#17233D","#3E6AE1"],["#D8572A","#F2A65A"],["#7B4397","#DC2430"],["#0F766E","#2DD4BF"],["#B45309","#F59E0B"],["#9D4EDD","#FF8FA3"],["#1D4ED8","#38BDF8"],["#BE185D","#FB923C"],["#365314","#84CC16"],["#334155","#94A3B8"],["#7C2D12","#EA580C"]];
const DAY_FLEX_CATS=[["place","地點","📍"],["spot","景點","🌿"],["food","餐廳/小吃","🍽️"],["stay","住宿","🏨"]];
function flexTxt(v,fb,max){const x=s(v).trim()||fb;return x.slice(0,max||60)}
function dayRawTexts(act){let arr=[];try{arr=JSON.parse(act.itinerary_days||"[]")}catch{arr=[]}
 if(Array.isArray(arr)&&arr.some(x=>s(x).trim()))return arr.map(x=>s(x));
 return s(act.itinerary).split("||").map(x=>x.replace(/<br\s*\/?>/gi,"\n"))}
function classifyDayItem(name){const m=s(name).match(/^\s*\[(地點|景點|餐廳|小吃|住宿)\]\s*/);
 if(m)return{category:m[1]==="地點"?"place":m[1]==="景點"?"spot":m[1]==="住宿"?"stay":"food",name:s(name).slice(m[0].length).trim()};
 const n=s(name);if(/飯店|民宿|旅館|酒店|住宿|渡假村|度假村|青年旅舍|背包客棧/.test(n))return{category:"stay",name:n};
 if(/餐廳|小吃|午餐|晚餐|早餐|夜市|食堂|麵|飯|咖啡|茶|燒烤|火鍋|私廚|炸雞|便當|市場/.test(n))return{category:"food",name:n};
 if(/集合|捷運|車站|出口|機場|碼頭|轉運站|高鐵|火車站|號站/.test(n))return{category:"place",name:n};
 return{category:"spot",name:n}}
function dayFlexItems(act,day){const text=dayRawTexts(act)[day-1]||"";return text.split("\n").map(raw=>{
 let line=raw.trim();if(!line)return null;let time="";const tm=line.match(/^([01]?\d|2[0-3]):([0-5]\d)[|｜]\s*(.*)$/);
 if(tm){time=`${tm[1].padStart(2,"0")}:${tm[2]}`;line=tm[3].trim()}
 const links=extractFlexLinks(line);
 let name=line.replace(/https?:\/\/\S+/gi," ").replace(/[|｜]\s*$/,"").replace(/\s+/g," ").trim();
 const c=classifyDayItem(name);name=c.name;const memos=[];
 const stripped=name.replace(/\(([^()]*)\)|（([^（）]*)）/g,(m,a,b)=>{const v=(a!==undefined?a:b).trim();if(v)memos.push(v);return" "}).replace(/\s+/g," ").trim();
 return{time,name:stripped||name,memo:stripped?memos.join("・"):"",category:c.category,links};
}).filter(x=>x&&(x.name||x.links.length))}
function dayFlexDate(act,day){const m=s(act.event_date).match(/^(\d{4})-(\d{2})-(\d{2})/);if(!m)return"";
 const d=new Date(Date.UTC(+m[1],+m[2]-1,+m[3]+day-1));return`${d.getUTCMonth()+1}/${d.getUTCDate()}（週${"日一二三四五六"[d.getUTCDay()]}）`}
function linkIcon(u){if(/instagram\.com/i.test(u))return"📷";if(/threads\.(com|net)/i.test(u))return"🧵";
 if(/facebook\.com|fb\.com|fb\.watch/i.test(u))return"📘";if(/youtube\.com|youtu\.be/i.test(u))return"▶️";
 if(/maps\.app\.goo\.gl|google\.[^/]+\/maps|maps\.google\./i.test(u))return"📍";
 if(/maps\.apple\.com/i.test(u))return"🗺️";return"🔗"}
async function buildDayFlexCarousel(env,act,day){
 const items=dayFlexItems(act,day);let suggestions=[],polls=[];
 try{suggestions=((await env.DB.prepare(`SELECT s.*,(SELECT COUNT(*) FROM itinerary_suggestion_hearts h WHERE h.suggestion_id=s.id) like_count FROM itinerary_suggestions s WHERE s.activity_id=? AND s.day_number=? AND s.status='approved' ORDER BY like_count DESC,s.created_at`).bind(act.id,day).all()).results||[])
  .map(r=>({id:Number(r.id),category:r.category,name:s(r.name),links:parsePollLinks(r.links_json),createdByName:s(r.created_by_name),likeCount:Number(r.like_count)||0,managerNote:s(r.manager_memo)}))}catch{}
 try{polls=((await env.DB.prepare(`SELECT p.*,(SELECT COALESCE(SUM(qty),0) FROM poll_entries e WHERE e.poll_id=p.id AND e.status='joined') total FROM polls p WHERE p.activity_id=? AND p.status='open' AND p.day_number IS NOT NULL`).bind(act.id).all()).results||[])}catch{}
 const pollFor=(it)=>polls.find(x=>!x.suggestion_id&&s(x.place_name)===it.name&&(Number(x.day_number)===day||(it.consecutive&&Number(x.day_number)===it.fromDay)));
 const pollSg=(sg)=>polls.find(x=>Number(x.suggestion_id)===sg.id);
 const badge=(poll)=>{if(!poll)return null;const label=`+${Number(poll.total)||0} 人`;const w=Math.max(52,label.length*9+16);
  return{type:"box",layout:"horizontal",flex:0,margin:"sm",width:`${w}px`,backgroundColor:"#E6F2EF",cornerRadius:"md",paddingAll:"4px",justifyContent:"center",alignItems:"center",
   action:{type:"uri",label,uri:liffUrl(env,`page=poll&pollId=${encodeURIComponent(poll.id)}&activityId=${encodeURIComponent(act.id)}`)},
   contents:[{type:"text",text:label,size:"xs",color:"#2F7A72",weight:"bold",flex:0,wrap:false,align:"center"}]}};
 const [accent,end]=DAY_FLEX_PALETTES[Math.floor(Math.random()*DAY_FLEX_PALETTES.length)];
 const dateOnly=dayFlexDate(act,day),dateLabel=`第 ${day} 天${dateOnly?"・"+dateOnly:""}`;
 const footer=(tab,label)=>({type:"box",layout:"vertical",spacing:"sm",contents:[
  {type:"button",style:"primary",color:accent,height:"sm",action:{type:"uri",label:`查看當日行程${label?"・"+label:""}`,
   uri:liffUrl(env,`page=day&id=${encodeURIComponent(act.id)}&day=${day}${tab?`&tab=${tab}`:""}`)}},
  ...(tab?[{type:"button",style:"secondary",height:"sm",action:{type:"uri",label:"＋ 提供個人的地點",
   uri:liffUrl(env,`page=day&id=${encodeURIComponent(act.id)}&day=${day}&tab=${tab}&suggest=1`)}}]:[])]});
 let shownCount=Math.min(items.length,30);
 const first=()=>{const shown=items.slice(0,shownCount),hasTime=shown.some(x=>x.time);
  return{type:"bubble",size:"mega",body:{type:"box",layout:"vertical",paddingAll:"none",contents:[
   {type:"box",layout:"vertical",spacing:"sm",paddingAll:"lg",background:{type:"linearGradient",angle:"45deg",startColor:accent,endColor:end},contents:[
    {type:"text",text:`第 ${day} 天行程`,weight:"bold",size:"xl",color:"#FFFFFF",wrap:true},
    {type:"text",text:flexTxt(act.title,"旅行活動",80),size:"sm",color:"#FFFFFF",wrap:true},
    ...(dateOnly?[{type:"text",text:`🗓️ ${dateOnly}`,size:"xs",color:"#FFFFFF"}]:[])]},
   {type:"box",layout:"vertical",spacing:"sm",paddingAll:"lg",contents:[
    ...(shown.length?shown.map(it=>({type:"box",layout:"horizontal",spacing:"sm",margin:shown.length>12?"sm":"md",contents:[
     ...(hasTime?[{type:"box",layout:"vertical",width:"52px",flex:0,contents:[{type:"text",text:it.time||"・",size:"xs",color:it.time?accent:"#CCCCCC",weight:"bold"}]}]:[]),
     {type:"box",layout:"vertical",flex:1,contents:[{type:"text",text:flexTxt(it.name,"（行程）",60),size:"sm",wrap:true},
      ...(it.memo?[{type:"text",text:flexTxt(it.memo,"",60),size:"xs",color:"#888888",wrap:true,margin:"xs"}]:[])]},
     ...(it.links.length?[{type:"text",text:it.links.map(linkIcon).join(""),size:"xs",flex:0}]:[]),
     ...(badge(pollFor(it))?[badge(pollFor(it))]:[])]}))
     :[{type:"text",text:"這天還沒有行程內容",size:"sm",color:"#888888"}]),
    ...(items.length>shown.length?[{type:"text",text:`…還有 ${items.length-shown.length} 項，點開查看`,size:"xs",color:"#888888",margin:"md"}]:[])]}
  ]},footer:footer(null,"")}};
 const bubbles=[first()];
 const row=(it,extra,b)=>({type:"box",layout:"horizontal",spacing:"sm",margin:"md",contents:[
  {type:"box",layout:"vertical",flex:1,contents:[{type:"text",text:flexTxt(it.name,"（未命名）",60)+(extra||""),size:"sm",wrap:true},
   ...(it.memo?[{type:"text",text:flexTxt(it.memo,"",60),size:"xs",color:"#888888",wrap:true,margin:"xs"}]:[])]},
  ...(it.links||[]).map(u=>cleanFlexUri(u)).filter(Boolean).map(u=>({type:"text",text:linkIcon(u),size:"xs",color:"#2F7A72",weight:"bold",flex:0,margin:"sm",
   action:{type:"uri",label:linkIcon(u),uri:u}})),...(b?[b]:[])]});
 for(const [key,label,icon] of DAY_FLEX_CATS){
  let catItems;
  if(key==="stay"){catItems=[];for(let d=day;d>=1;d--){const st=dayFlexItems(act,d).filter(x=>x.category==="stay");
   if(st.length){catItems=st.map(x=>({...x,fromDay:d,consecutive:d<day}));break}}}
  else catItems=items.filter(x=>x.category===key);
  catItems=catItems.filter(x=>x.links.length);
  const catSugg=suggestions.filter(x=>x.category===key);
  if(!catItems.length&&!catSugg.length)continue;
  const contents=[{type:"text",text:flexTxt(act.title,"旅行活動",80),size:"xs",color:"#8a8a8a",wrap:true},
   {type:"text",text:`${icon} ${label}・${dateLabel}`,weight:"bold",size:"lg",wrap:true,margin:"sm",color:accent}];
  catItems.slice(0,8).forEach(it=>contents.push(row(it,it.consecutive?`（連住・第 ${it.fromDay} 天起）`:"",badge(pollFor(it)))));
  if(catSugg.length){if(catItems.length)contents.push({type:"separator",margin:"lg"});
   contents.push({type:"text",text:"💡 群友建議（依讚數排序）",size:"xs",color:"#D8572A",weight:"bold",margin:"md"});
   catSugg.slice(0,8).forEach(sg=>{contents.push(row(sg,`（${sg.createdByName||"群友"}提供）👍 ${sg.likeCount}`,badge(pollSg(sg))));
    if(sg.managerNote.trim())contents.push({type:"text",text:flexTxt(sg.managerNote,"",80),size:"xs",color:"#555555",wrap:true,margin:"xs"})})}
  bubbles.push({type:"bubble",size:"mega",body:{type:"box",layout:"vertical",spacing:"sm",contents},footer:footer(key,label)});
 }
 const carousel={type:"carousel",contents:bubbles.slice(0,10)};
 while(JSON.stringify(carousel).length>45000&&shownCount>10){shownCount-=5;carousel.contents[0]=first()}
 return carousel;
}
// /行程 原文卡（v182，Chuan 預覽定版）：一格原文 Flex，頂部色底橫條「行程N」、
// 原文 ☆ 逐段、長網址換膠囊按鈕、底部「分享給 LINE 好友」。
// 沒有原文的活動用現有欄位組同版型，不出空白卡。
async function ensureActivityOriginalColumn(env) {
  const cols = await env.DB.prepare("PRAGMA table_info(activities)").all();
  const names = new Set((cols.results || []).map((c) => c.name));
  if (!names.has("original_text")) {
    await env.DB.prepare("ALTER TABLE activities ADD COLUMN original_text TEXT DEFAULT ''").run();
  }
}
function tripNumberLabel(act) {
  const m = s(act && act.id).match(/(\d+)$/);
  return m ? `行程${parseInt(m[1], 10)}` : "活動行程";
}
function originalChip(label, uri, bg, color) {
  const u = cleanFlexUri(uri);
  if (!u) return null;
  return { type: "box", layout: "vertical", flex: 0, backgroundColor: bg,
    cornerRadius: "999px", paddingStart: "12px", paddingEnd: "12px",
    paddingTop: "5px", paddingBottom: "5px",
    action: { type: "uri", label: label.slice(0, 20), uri: u },
    contents: [{ type: "text", text: label, size: "xs", weight: "bold", color, wrap: false }] };
}
function isGroupInviteUri(uri) {
  return /line\.me\/(R\/)?ti\/g/i.test(s(uri));
}
function originalLinkChip(uri, label) {
  const name = s(label).trim().slice(0, 18);
  if (isGroupInviteUri(uri)) return originalChip("👥 加入活動群組報名", uri, "#06C755", "#FFFFFF");
  if (/youtube\.com|youtu\.be/i.test(uri))
    return originalChip(name ? `▶ ${name}` : "▶ YouTube 影片", uri, "#FDECEA", "#C0392B");
  if (/maps\.app\.goo\.gl|google\.[^/]+\/maps|maps\.google\.|maps\.apple\.com/i.test(uri))
    return originalChip(name ? `🗺 ${name}` : "🗺 Google 地圖", uri, "#E8F0FE", "#1D4E79");
  if (/instagram\.com/i.test(uri))
    return originalChip(name ? `📷 ${name}` : "📷 Instagram", uri, "#FDECEA", "#C13584");
  if (/facebook\.com|fb\.com|fb\.watch/i.test(uri))
    return originalChip(name ? `📘 ${name}` : "📘 Facebook", uri, "#E8F0FE", "#1877F2");
  if (/threads\.(com|net)/i.test(uri))
    return originalChip(name ? `🧵 ${name}` : "🧵 Threads", uri, "#EEF2F7", "#1D4E79");
  return originalChip(name ? `🔗 ${name}` : "🔗 開啟連結", uri, "#EEF2F7", "#1D4E79");
}
// v200 原文連結標籤：連結前一行是地點名稱（如「暖東峽谷」下一行 YouTube、
// 「平溪老街」下一行地圖），膠囊改用該行文字當標籤（▶ 暖東峽谷、🗺 平溪老街），
// 正文不再重複列地點名。同行「☆地點 連結」也一樣。群組報名連結維持既有規則：
// 正文保留說明句、膠囊「👥 加入活動群組報名」。
function parseOriginalSegment(seg) {
  const cleanLabel = (t) => s(t).replace(/^☆\s*/, "").replace(/[：:]\s*$/, "").trim();
  const labelLike = (t) => {
    const x = cleanLabel(t);
    return !!x && x.length <= 30 && !/→/.test(x) && !/^費用/.test(x) &&
      !/^行程/.test(x) && !/https?:/i.test(x) && !/^第[一二三四五六七八九十百\d]+天$/.test(x);
  };
  const kept = [];
  const items = [];
  for (const line of s(seg).split(/\r?\n/)) {
    const matches = [...line.matchAll(/https?:\/\/[^\s|｜()（）<>"']+/gi)];
    if (!matches.length) { kept.push(line); continue; }
    const keptParts = [];
    let cursor = 0;
    for (const m of matches) {
      const uri = cleanFlexUri(m[0].replace(/[.,，。;；:：!！?？]+$/, ""));
      const before = line.slice(cursor, m.index);
      cursor = m.index + m[0].length;
      if (!uri) { keptParts.push(before); continue; }
      if (isGroupInviteUri(uri)) {
        keptParts.push(before);
        items.push({ uri, label: "" });
        continue;
      }
      // 同行連結前文字（取最後一句）是短地點名 → 當標籤、正文移除
      const phrase = before.split(/[。；;]/).pop();
      if (labelLike(phrase)) {
        keptParts.push(before.slice(0, before.length - phrase.length));
        items.push({ uri, label: cleanLabel(phrase) });
        continue;
      }
      // 連結獨占一行（或前文字不可當標籤）：看前一行保留文字
      if (!before.trim() && kept.length && labelLike(kept[kept.length - 1])) {
        items.push({ uri, label: cleanLabel(kept.pop()) });
        continue;
      }
      keptParts.push(before);
      items.push({ uri, label: "" });
    }
    keptParts.push(line.slice(cursor));
    const rest = keptParts.join(" ").replace(/\s+/g, " ").trim();
    if (rest && rest !== "☆") kept.push(rest);
  }
  const text = kept.join("\n")
    .replace(/https?:\/\/[^\s|｜()（）<>"']+/gi, " ")
    .replace(/\s+/g, " ").trim().replace(/[：:]\s*$/, "").trim();
  return { text: text === "☆" ? "" : text, items };
}
// v203 Chuan 更正：上限 10 是多頁 Flex carousel 頁數，不是地點連結個數；
// 連結還原 v200 行為（原文前 14 段、無原文 youtube/map 各取 3），不再顯示超過提示
// （v201 提示在連結不足 10 時算出負數，如「還有 -4 個」，一併移除）。
function originalChipRows(items) {
  const rows = [];
  let row = [];
  const flush = () => { if (row.length) { rows.push(row); row = []; } };
  for (const item of items || []) {
    const chip = originalLinkChip(item.uri, item.label);
    if (!chip) continue;
    if (chip.contents[0].text.length > 12) { flush(); rows.push([chip]); }
    else { row.push(chip); if (row.length >= 2) flush(); }
  }
  flush();
  return rows.map((r) => ({ type: "box", layout: "horizontal", spacing: "sm",
    margin: "sm", contents: r }));
}
// 把一段原文拆成 Flex 元件：文字保留、網址抽出變膠囊；
// 連結前一行地點名當膠囊標籤，正文不重複（parseOriginalSegment 已移除該行）
function originalSegmentContents(seg, isFirst, cap) {
  const txt = (text, o) => Object.assign({ type: "text", text, wrap: true }, o || {});
  const parsed = parseOriginalSegment(seg);
  let text = parsed.text;
  if (text.length > cap) text = text.slice(0, cap) + "…";
  const items = parsed.items;
  const out = [];
  if (isFirst) {
    if (text) out.push(txt(text.slice(0, 200), { size: "md", weight: "bold" }));
  } else if (/^☆\s*費用/.test(text)) {
    const m = text.match(/^(☆\s*費用[：:]?\s*)(.*)$/);
    out.push({ type: "text", wrap: true, contents: [
      { type: "span", text: m ? m[1] : text, size: "sm" },
      ...(m && m[2] ? [{ type: "span", text: m[2], size: "md", weight: "bold", color: "#C0392B" }] : []),
    ] });
  } else if (/^☆\s*行程[：:]?/.test(text) && text.length > 12) {
    const route = text.replace(/^☆\s*行程[：:]?\s*/, "");
    out.push(txt("☆行程：", { size: "sm", margin: "md" }));
    // v184 行程段內依天拆區塊：第一天/第二天…各一米底框＋天標題；
    // 只拆 ☆行程：段（費用段「第一天不住宿減700」不在此段，不誤拆）
    const dayRe = /第[一二三四五六七八九十百\d]+天/g;
    const marks = [...route.matchAll(dayRe)];
    const dayBox = (title, body) => ({ type: "box", layout: "vertical", margin: "sm",
      backgroundColor: "#F7F5EE", cornerRadius: "10px", paddingAll: "12px",
      contents: [...(title ? [txt(title, { size: "sm", weight: "bold", color: "#1D4E79" })] : []),
        ...(body ? [txt(body, { size: "sm", margin: title ? "xs" : "none" })] : [])] });
    if (marks.length >= 2) {
      const pre = route.slice(0, marks[0].index).trim().replace(/[→\s]+$/, "");
      if (pre) out.push(dayBox("", pre));
      marks.forEach((m, i) => {
        const end = i + 1 < marks.length ? marks[i + 1].index : route.length;
        const body = route.slice(m.index + m[0].length, end).trim()
          .replace(/^[：:、\s]+/, "").replace(/[→\s]+$/, "");
        out.push(dayBox(m[0], body));
      });
    } else {
      out.push(dayBox("", route));
    }
  } else if (text) {
    out.push(txt(text, { size: "sm", margin: "md" }));
  }
  out.push(...originalChipRows(items));
  return out;
}
function originalSegments(act) {
  const raw = s(act.original_text).trim();
  if (raw) {
    const parts = raw.split(/(?=☆)/).map((x) => x.trim()).filter(Boolean);
    return parts.length ? parts.slice(0, 14) : [raw];
  }
  // 無原文：現有欄位組同版型（標題/費用/群組連結/行程鏈/影片與地圖連結）
  const segs = [];
  const head = [s(act.date_text).trim(), s(act.title).trim()].filter(Boolean).join(" ");
  segs.push("☆" + (head || "旅行活動"));
  if (s(act.price).trim()) segs.push(`☆費用：${s(act.price).trim()}`);
  const groupUrl = cleanFlexUri(act.group_url);
  if (groupUrl) segs.push(`☆由下列連結進入群組即完成報名：${groupUrl}`);
  const chain = [];
  for (const dayText of dayRawTexts(act)) {
    for (const rawLine of s(dayText).split("\n")) {
      const line = rawLine.trim();
      if (!line) continue;
      const name = line.replace(/^\d{1,2}:\d{2}[|｜]\s*/, "")
        .replace(/https?:\/\/\S+/gi, " ").replace(/[|｜]/g, " ")
        .replace(/\(([^()]*)\)|（([^（）]*)）/g, "").replace(/\s+/g, " ").trim();
      if (name) chain.push(name.slice(0, 40));
    }
  }
  if (chain.length) segs.push("☆行程：" + chain.slice(0, 20).join("→"));
  else if (s(act.notes).trim()) segs.push("☆" + s(act.notes).trim().slice(0, 300));
  const labeled = (field) => s(field).split("\n").map((x) => x.trim()).filter(Boolean)
    .map((line) => {
      const links = extractFlexLinks(line);
      if (!links.length) return "";
      const name = line.replace(/https?:\/\/\S+/gi, " ").replace(/\s+/g, " ").trim();
      return `☆${name || "連結"} ${links[0]}`;
    }).filter(Boolean);
  segs.push(...labeled(act.youtube_links).slice(0, 3),
    ...labeled(act.map_links).slice(0, 3));
  return segs.slice(0, 40);
}
function originalFlexBubble(env, act, cap) {
  const contents = [];
  originalSegments(act).forEach((seg, i) => {
    contents.push(...originalSegmentContents(seg, i === 0, cap || 800));
  });
  if (!contents.length) contents.push({ type: "text", text: "☆行程資訊準備中", size: "sm", wrap: true });
  // v183 右上角狀態：結束日 < 今天（台北）已結束，其餘進行中
  const endDate = activityEndDate(act);
  const ended = !!endDate && endDate < todayTaipei();
  const statusChip = { type: "box", layout: "vertical", flex: 0,
    backgroundColor: ended ? "#E5E7EB" : "#06C755", cornerRadius: "999px",
    paddingStart: "10px", paddingEnd: "10px", paddingTop: "3px", paddingBottom: "3px",
    contents: [{ type: "text", text: ended ? "已結束" : "進行中", size: "xs",
      weight: "bold", color: ended ? "#4B5563" : "#FFFFFF", wrap: false }] };
  return sanitizeFlex({
    type: "bubble", size: "mega",
    header: { type: "box", layout: "horizontal", backgroundColor: "#1D4E79",
      alignItems: "center",
      paddingStart: "16px", paddingEnd: "16px", paddingTop: "10px", paddingBottom: "10px",
      contents: [{ type: "text", text: tripNumberLabel(act), size: "md", flex: 1,
        weight: "bold", color: "#FFFFFF", wrap: false }, statusChip] },
    body: { type: "box", layout: "vertical", spacing: "none", paddingAll: "16px", contents },
    footer: { type: "box", layout: "vertical", paddingAll: "16px", paddingTop: "0px",
      contents: [{ type: "button", style: "primary", color: "#06C755", height: "sm",
        action: { type: "uri", label: "分享給 LINE 好友",
          uri: liffUrl(env, `page=share&id=${encodeURIComponent(act.id)}&card=original`) } }] },
    styles: { header: { backgroundColor: "#1D4E79" },
      body: { backgroundColor: "#FFFFFF" }, footer: { backgroundColor: "#FFFFFF" } },
  });
}
// v203 /行程 列表卡瘦身：carousel 全卡同高，4 天活動完整原文會把整列拉超長。
// 列表（/行程、/行程 2026/6）改摘要卡：標題/日期/費用/行程摘要＋「看完整行程」
// （message action 送 /行程N，bot 回完整原文卡，連結地點名標籤保留在完整卡）。
// v208 黃底行程區塊高度可調（Chuan 指示）：管理者後台設定等級 1-10 存 D1
// app_settings，1=現行 3 行/110 字，每升 1 級 +2 行/+76 字（10 級=21 行/794 字），
// 讓一天行程能完整展現、實際看 carousel 拉多長再定級。預設 1（未設定同現行）。
function summaryLevelSpec(level) {
  const lv = Math.min(10, Math.max(1, Math.round(Number(level) || 1)));
  return { level: lv, lines: 3 + (lv - 1) * 2, maxChars: 110 + (lv - 1) * 76 };
}
async function ensureAppSettingsTable(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY, value TEXT DEFAULT '',
    updated_by TEXT DEFAULT '', updated_at TEXT DEFAULT '')`).run();
}
async function getSummaryLevel(env) {
  try {
    await ensureAppSettingsTable(env);
    const row = await env.DB.prepare(
      "SELECT value FROM app_settings WHERE key='itinerary_summary_level'").first();
    return summaryLevelSpec(row ? row.value : 1).level;
  } catch { return 1; }
}
function originalSummaryBubble(env, act, level) {
  const spec = summaryLevelSpec(level);
  const segTexts = originalSegments(act).map((seg) => parseOriginalSegment(seg).text).filter(Boolean);
  const feeSeg = segTexts.find((x) => /^☆\s*費用/.test(x));
  const fee = s(act.price).trim() ? `NT$ ${s(act.price).trim()}`
    : (feeSeg ? feeSeg.replace(/^☆\s*/, "") : "");
  const routeSeg = segTexts.find((x) => /^☆\s*行程[：:]?/.test(x) && x.length > 12);
  let summary = routeSeg ? routeSeg.replace(/^☆\s*行程[：:]?\s*/, "") : "";
  if (!summary) summary = segTexts.slice(1).find((x) => !/^☆\s*費用/.test(x) &&
    !/進入群組|報名完成/.test(x)) || s(act.notes).trim();
  // 多天行程摘要只取第一天（到第二天標記前），避免摘要卡又變長
  const dayMarks = [...summary.matchAll(/第[一二三四五六七八九十百\d]+天/g)];
  if (dayMarks.length >= 2) summary = summary.slice(0, dayMarks[1].index).replace(/[→\s]+$/, "") + " …";
  summary = summary.replace(/^☆\s*/, "").slice(0, spec.maxChars);
  const sub = [s(act.area), s(act.date_text) || s(act.event_date).slice(0, 10)]
    .filter(Boolean).join("｜");
  const endDate = activityEndDate(act);
  const ended = !!endDate && endDate < todayTaipei();
  const numMatch = s(act.id).match(/(\d+)$/);
  const num = numMatch ? parseInt(numMatch[1], 10) : 0;
  const txt = (text, o) => Object.assign({ type: "text", text, wrap: true }, o || {});
  return sanitizeFlex({
    type: "bubble", size: "mega",
    header: { type: "box", layout: "horizontal", backgroundColor: "#1D4E79",
      alignItems: "center",
      paddingStart: "16px", paddingEnd: "16px", paddingTop: "10px", paddingBottom: "10px",
      contents: [txt(tripNumberLabel(act), { size: "md", flex: 1, weight: "bold",
        color: "#FFFFFF", wrap: false }),
        { type: "box", layout: "vertical", flex: 0,
          backgroundColor: ended ? "#E5E7EB" : "#06C755", cornerRadius: "999px",
          paddingStart: "10px", paddingEnd: "10px", paddingTop: "3px", paddingBottom: "3px",
          contents: [txt(ended ? "已結束" : "進行中", { size: "xs", weight: "bold",
            color: ended ? "#4B5563" : "#FFFFFF", wrap: false })] }] },
    body: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "16px", contents: [
      txt((s(act.title) || segTexts[0] || "旅行活動").replace(/^☆\s*/, "").slice(0, 100),
        { size: "md", weight: "bold", maxLines: 2 }),
      ...(sub ? [txt(sub.slice(0, 80), { size: "sm", color: "#8a8a8a", maxLines: 1 })] : []),
      ...(fee ? [txt(fee.slice(0, 60), { size: "md", weight: "bold", color: "#C0392B", maxLines: 1 })] : []),
      ...(summary ? [{ type: "box", layout: "vertical", margin: "sm",
        backgroundColor: "#F7F5EE", cornerRadius: "10px", paddingAll: "12px",
        contents: [txt(summary, { size: "sm", maxLines: spec.lines })] }] : []),
    ] },
    footer: { type: "box", layout: "vertical", spacing: "sm",
      paddingAll: "16px", paddingTop: "0px", contents: [
        { type: "button", style: "primary", color: "#1D4E79", height: "sm",
          action: num ? { type: "message", label: "看完整行程", text: `/行程${num}` }
            : { type: "uri", label: "看完整行程",
                uri: liffUrl(env, `page=detail&id=${encodeURIComponent(act.id)}`) } },
        { type: "button", style: "secondary", height: "sm",
          action: { type: "uri", label: "分享給 LINE 好友",
            uri: liffUrl(env, `page=share&id=${encodeURIComponent(act.id)}&card=original`) } },
      ] },
    styles: { header: { backgroundColor: "#1D4E79" },
      body: { backgroundColor: "#FFFFFF" }, footer: { backgroundColor: "#FFFFFF" } },
  });
}
function originalSummaryCarousel(env, acts, level) {
  const bubbles = acts.slice(0, 10).map((a) => originalSummaryBubble(env, a, level));
  return bubbles.length === 1 ? bubbles[0] : { type: "carousel", contents: bubbles };
}
// carousel 組裝＋大小守門：完整原文可能超過 Flex 上限，逐步縮短每段文字
function originalFlexCarousel(env, acts) {
  for (const cap of [800, 500, 300, 180, 100]) {
    const bubbles = acts.map((a) => originalFlexBubble(env, a, cap));
    const contents = bubbles.length === 1 ? bubbles[0] : { type: "carousel", contents: bubbles };
    if (JSON.stringify(contents).length <= 45000 || cap === 100) return contents;
  }
}
function activityEndDate(act) {
  const start = s(act.event_date).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return "";
  const days = Math.max(1, activityDayCount(act) || 1);
  const d = new Date(Date.parse(start) + (days - 1) * 86400000);
  return d.toISOString().slice(0, 10);
}
async function allActivitiesSorted(env) {
  const { results } = await env.DB.prepare(`${ACTIVITY_SELECT} LIMIT 300`).all();
  return (results || []).slice().sort((a, b) => {
    const da = s(a.event_date).slice(0, 10), db = s(b.event_date).slice(0, 10);
    if (!da && !db) return s(a.id).localeCompare(s(b.id));
    if (!da) return 1;
    if (!db) return -1;
    return da.localeCompare(db) || s(a.id).localeCompare(s(b.id));
  });
}
function songEntryBubble(env, act) {
  return entryFlexBubble(env, { title: "🎤 車上點歌", act,
    desc: "輸入音圓編號就能點歌，進去先選車次。",
    buttons: [{ label: "我要點歌", uri: liffUrl(env, `page=song&activityId=${encodeURIComponent(act.id)}`) }] });
}
function pollEntryBubble(env, poll, actTitle) {
  return entryFlexBubble(env, { title: "🗳️ " + (s(poll.title) || "調查").slice(0, 60),
    desc: [actTitle ? `活動：${actTitle}` : "", "點進去 +1、選口味或飲料，名單即時更新。"].filter(Boolean).join("\n"),
    buttons: [{ label: "參加調查", uri: liffUrl(env,
      `page=poll&pollId=${encodeURIComponent(poll.id)}&activityId=${encodeURIComponent(poll.activity_id)}`) }] });
}
// /烤肉、/烤肉N：綁定活動群組專用（/測試 模式一對一可用，比照 /行程 /調查 /點歌）。
// 第N組 = 建立順序 seq，解散保留空號；總覽每卡 8 隊分頁，16 隊 = 2 卡不爆 Flex。
async function bbqCommandData(env, act) {
  await ensureBbqTables(env);
  const [teams, members, setting] = await Promise.all([
    env.DB.prepare("SELECT * FROM bbq_teams WHERE activity_id=? ORDER BY seq, created_at, id")
      .bind(act.id).all(),
    env.DB.prepare("SELECT * FROM bbq_members WHERE activity_id=? ORDER BY joined_at, id")
      .bind(act.id).all(),
    env.DB.prepare("SELECT locked, group_name, enabled FROM bbq_settings WHERE activity_id=?").bind(act.id).first(),
  ]);
  const byTeam = {};
  for (const m of members.results || []) (byTeam[m.team_id] = byTeam[m.team_id] || []).push(m);
  const out = (teams.results || []).map((t) => bbqTeamObj(t, byTeam[t.id] || [], ""));
  return { teams: out, locked: !!(setting && setting.locked),
    ...bbqGroupInfo(setting, out.length),
    totalPeople: out.reduce((a, t) => a + t.total, 0) };
}
function bbqTeamStatus(t) {
  if (t.locked) return "已鎖";
  if (!t.isOpen) return "停止招募";
  if (t.remaining <= 0) return "已滿";
  return `剩 ${t.remaining} 位`;
}
function bbqListUrl(env, act) {
  return liffUrl(env, `page=bbq&activityId=${encodeURIComponent(act.id)}`);
}
function bbqOverviewFlex(env, act, data) {
  const txt = (text, o) => Object.assign({ type: "text", text, wrap: true }, o || {});
  const footer = { type: "box", layout: "vertical", spacing: "sm", contents: [
    { type: "button", style: "primary", color: "#EF6C2A", height: "sm",
      action: { type: "uri", label: "查看隊伍／我要組隊", uri: bbqListUrl(env, act) } } ] };
  if (!data.teams.length) {
    return entryFlexBubble(env, { title: `🔥 ${data.groupName || "烤肉"}分組`, act, hero: false,
      desc: `目前還沒有隊伍。自由參加，${(data.groupName || "烤肉") === "烤肉" ? "想烤的" : "想參加的"}點下面開第一隊，其他人再點加入（上限預設 10 人、隊長可調至 12 人）。`,
      buttons: [{ label: "我要組隊", color: "#EF6C2A", uri: bbqListUrl(env, act) }] });
  }
  const perPage = 8;
  const pages = Math.ceil(data.teams.length / perPage);
  const bubbles = [];
  for (let p = 0; p < pages; p++) {
    const chunk = data.teams.slice(p * perPage, (p + 1) * perPage);
    const contents = [
      txt(p === 0 ? `🔥 ${data.groupName || "烤肉"}分組` : `🔥 ${data.groupName || "烤肉"}分組（${p + 1}/${pages}）`,
        { weight: "bold", size: "lg" }),
    ];
    if (p === 0) {
      contents.push(txt((s(act.title) || "旅行活動").slice(0, 100),
        { size: "md", weight: "bold" }));
      contents.push(txt(`已組隊 ${data.totalPeople} 人・${data.teams.length} 隊（自由參加，上限預設 10 人、隊長可調至 12 人）${data.locked ? "・🔒 組隊已鎖定" : ""}`,
        { size: "sm", color: "#B3541E", weight: "bold" }));
      contents.push(txt("輸入 /分組1 看第 1 組成員（數字換組別）",
        { size: "xs", color: "#8a8a8a" }));
    }
    for (const t of chunk) {
      contents.push({ type: "box", layout: "vertical", margin: "md", contents: [
        txt(`第 ${t.seq} 組・${s(t.name).slice(0, 40)}`, { size: "sm", weight: "bold" }),
        txt(`隊長 ${s(t.captainName).slice(0, 30) || "（未填）"}・${t.total}/${t.capacity}・${bbqTeamStatus(t)}`,
          { size: "xs", color: t.remaining > 0 && t.isOpen && !t.locked ? "#555555" : "#999999" }),
      ] });
    }
    if (pages > 1 && p < pages - 1) {
      contents.push(txt("往右滑看更多隊 →", { size: "xs", color: "#EF6C2A", margin: "md" }));
    }
    bubbles.push({ type: "bubble", size: "mega",
      body: { type: "box", layout: "vertical", spacing: "sm", contents }, footer });
  }
  return bubbles.length === 1 ? bubbles[0] : { type: "carousel", contents: bubbles.slice(0, 10) };
}
function bbqOverviewText(env, act, data) {
  const lines = data.teams.map((t) =>
    `第 ${t.seq} 組・${s(t.name)}（隊長 ${s(t.captainName)}）${t.total}/${t.capacity}・${bbqTeamStatus(t)}`);
  return `🔥 ${data.groupName || "烤肉"}分組\n${s(act.title)}\n已組隊 ${data.totalPeople} 人・${data.teams.length} 隊\n` +
    (lines.length ? lines.join("\n") + "\n" : "目前還沒有隊伍。\n") +
    bbqListUrl(env, act);
}
function bbqTeamFlex(env, act, data, t) {
  const txt = (text, o) => Object.assign({ type: "text", text, wrap: true }, o || {});
  const closed = data.locked || t.locked || !t.isOpen || t.remaining <= 0;
  const contents = [
    txt(`🍖 第 ${t.seq} 組・${s(t.name).slice(0, 40)}`, { weight: "bold", size: "lg" }),
    txt((s(act.title) || "旅行活動").slice(0, 100), { size: "sm", color: "#8a8a8a" }),
    txt(`隊長 ${s(t.captainName).slice(0, 30)} 👑・${t.total}/${t.capacity}・${bbqTeamStatus(t)}${data.locked ? "・🔒 組隊已鎖定" : ""}`,
      { size: "sm", color: "#B3541E", weight: "bold", margin: "md" }),
  ];
  const isBbq = (data.groupName || "烤肉") === "烤肉";
  const meta = [...(isBbq ? (t.tags || []) : []), s(t.note).slice(0, 100)].filter(Boolean).join("・");
  if (meta) contents.push(txt(meta, { size: "xs", color: "#888888" }));
  contents.push({ type: "separator", margin: "md" });
  for (const m of t.members.slice(0, 10)) {
    contents.push(txt(
      `${s(m.displayName).slice(0, 30) || "（未填名字）"}${m.isCaptain ? " 👑" : ""}${isBbq && m.isGrill ? " 🔥 烤手" : ""}` +
      (m.qty > 1 ? ` ＋${m.qty - 1} 同行${m.companionNote ? `（${s(m.companionNote).slice(0, 40)}）` : ""}` : ""),
      { size: "sm", margin: "sm" }));
  }
  if (!t.members.length) contents.push(txt("目前沒有成員", { size: "sm", color: "#888888", margin: "sm" }));
  return { type: "bubble", size: "mega",
    body: { type: "box", layout: "vertical", spacing: "sm", contents },
    footer: { type: "box", layout: "vertical", spacing: "sm", contents: [
      { type: "button", style: "primary", color: closed ? "#17233D" : "#EF6C2A", height: "sm",
        action: { type: "uri", label: closed ? "查看這隊" : "加入這隊",
          uri: liffUrl(env, `page=bbq&activityId=${encodeURIComponent(act.id)}&teamId=${encodeURIComponent(t.id)}`) } },
      { type: "button", style: "secondary", height: "sm",
        action: { type: "uri", label: "查看全部隊伍", uri: bbqListUrl(env, act) } },
    ] } };
}
function bbqTeamText(env, act, t, groupName) {
  const isBbq = (groupName || "烤肉") === "烤肉";
  const members = t.members.map((m) =>
    `- ${s(m.displayName)}${m.isCaptain ? " 👑" : ""}${isBbq && m.isGrill ? " 🔥烤手" : ""}` +
    (m.qty > 1 ? ` +${m.qty - 1}${m.companionNote ? `(${s(m.companionNote)})` : ""}` : "")).join("\n");
  return `🍖 第 ${t.seq} 組・${s(t.name)}\n隊長 ${s(t.captainName)}・${t.total}/${t.capacity}・${bbqTeamStatus(t)}\n${members}\n` +
    liffUrl(env, `page=bbq&activityId=${encodeURIComponent(act.id)}&teamId=${encodeURIComponent(t.id)}`);
}

// /繳費 4 頁 carousel（v162–v163、v171、v176 依參考圖改版：深色標題列＋頁碼膠囊）：總覽／匯款說明（clipboard 複製帳號）／線上支付／主辦人功能。
// v171：第1頁移除主辦人提示卡縮短高度；第4頁改查看繳費名單＋再分享匯款通知。
// 只在綁定群組或 /測試 一對一回覆，未綁定不露繳費內容（呼叫端已擋）。
function paymentAccountDigits(act) {
  const structured = s(act.bank_account).replace(/\D/g, "");
  if (structured) return structured;
  // fallback：bank_info 自由文字解析最長數字串（去掉分隔符後 >=8 碼才當帳號）
  const runs = s(act.bank_info).match(/\d[\d\s-]*\d|\d/g) || [];
  const digits = runs.map((x) => x.replace(/\D/g, "")).filter((x) => x.length >= 8)
    .sort((a, b) => b.length - a.length);
  return digits[0] || "";
}
function paymentFlexCarousel(env, act) {
  const txt = (text, o) => Object.assign({ type: "text", text, wrap: true }, o || {});
  const title = (s(act.title) || "旅行活動").slice(0, 100);
  const price = s(act.price).trim();
  const subArea = s(act.area), subDate = s(act.date_text);
  const detailUrl = liffUrl(env, `page=detail&id=${encodeURIComponent(act.id)}`);
  const liffId = env.LIFF_ID || LIFF_ID_FALLBACK;
  const payFormUrl = `https://liff.line.me/${liffId}/register.html?activityId=${encodeURIComponent(act.id)}&view=payForm`;
  const payFormLinePayUrl = payFormUrl + "&method=linepay";
  const payAdminUrl = `https://liff.line.me/${liffId}/register.html?activityId=${encodeURIComponent(act.id)}&view=payAdmin`;
  const payShareUrl = `https://liff.line.me/${liffId}/register.html?activityId=${encodeURIComponent(act.id)}&view=payShare`;
  const bankCode = s(act.bank_code).trim();
  const bankName = s(act.bank_name).trim();
  const bankAccount = s(act.bank_account).trim();
  const bankHolder = s(act.bank_holder).trim();
  const bankInfo = s(act.bank_info).trim();
  const digits = paymentAccountDigits(act);
  const organizerLineUrl = cleanFlexUri(act.organizer_line_url);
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
    { type: "uri", label: "ℹ️ 查看活動詳情", uri: detailUrl }, "secondary"));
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
    btn("ℹ️ 查看活動詳情", { type: "uri", label: "ℹ️ 查看活動詳情", uri: detailUrl }, "secondary"),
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
function paymentCommandText(env, act) {
  const price = s(act.price).trim();
  const structured = [[s(act.bank_code).trim(), s(act.bank_name).trim()].filter(Boolean).join(" "), s(act.bank_account).trim(),
    s(act.bank_holder).trim() ? `戶名：${s(act.bank_holder).trim()}` : ""].filter(Boolean).join("\n");
  const bank = structured || s(act.bank_info).trim();
  return `💰 ${s(act.title)}\n${price ? `應付費用 NT$ ${price}\n` : ""}` +
    (bank ? `匯款說明：\n${bank}\n匯款後請登記帳號後 5 碼。\n` : "匯款帳號尚未設定。\n") +
    (s(act.organizer_line_url).trim()
      ? `線上支付：LINE Pay 轉帳給主辦人（要先加主辦人 LINE 好友）${s(act.organizer_line_url).trim()}\n` : "") +
    liffUrl(env, `page=detail&id=${encodeURIComponent(act.id)}`);
}
function checkinEntryBubble(env, act, round) {
  const liffId = env.LIFF_ID || LIFF_ID_FALLBACK;
  return entryFlexBubble(env, { title: "🚌 上車報到", act,
    desc: "本按鈕僅限管理者跟車長點擊；一般乘客請用車長分享的報到卡報到。",
    buttons: [{ label: "立即報到", uri: `https://liff.line.me/${liffId}/register.html?activityId=${encodeURIComponent(act.id)}&view=checkin&round=${round}&gate=leader` }] });
}
// /小飛機：備份說明三頁卡（同 backup 頁分享卡文案）
function backupFlexCarousel(env, act) {
  const base = liffUrl(env, `page=backup&id=${encodeURIComponent(act.id)}`);
  const txt = (text, o) => Object.assign({ type: "text", text, wrap: true }, o || {});
  const viewBtn = { type: "button", style: "primary", color: "#2F7A72", height: "sm",
    action: { type: "uri", label: "查看小飛機", uri: base + "&action=view" } };
  const page = (title, lines, footerBtns) => ({ type: "bubble",
    body: { type: "box", layout: "vertical", spacing: "sm", contents: [
      txt(title, { weight: "bold", size: "lg" }),
      txt(s(act.title) || "活動照片", { size: "sm", color: "#888888" }), ...lines ] },
    footer: { type: "box", layout: "vertical", spacing: "sm", contents: footerBtns } });
  return { type: "carousel", contents: [
    page("✈️ 照片自動備份到小飛機", [
      txt("我將請機器人將活動群組內的照片壓縮約 300KB，自動備份到小飛機（Telegram）上。如果你不同意你貼的照片被自動備份，請點下面的「不同意」按鈕。", { size: "md" }),
      txt("註：未表態視為同意，可隨時變更。", { size: "sm", color: "#888888" }),
      txt("往右滑看更多 →", { size: "sm", color: "#2F7A72" }),
    ], [
      { type: "button", style: "primary", color: "#D8572A", height: "sm",
        action: { type: "uri", label: "不同意", uri: base + "&action=optout" } },
      viewBtn,
    ]),
    page("📷 也可以自己傳照片", [
      txt("你也可以自己傳送你覺得可以的照片到小飛機，自己挑、自己傳。", { size: "md" }),
      txt("自己傳的畫質會更好；機器人自動備份的照片會經過壓縮，畫質不如自己傳的原圖。", { size: "md" }),
      txt("同意自動備份的人也一樣：重要的照片，歡迎自己再傳一次原圖。", { size: "sm", color: "#888888" }),
    ], [viewBtn]),
    page("✈️ 為什麼選擇小飛機？", [
      txt("・照片不會過期：LINE 群組照片放久了就打不開，小飛機相簿一直都在。", { size: "md" }),
      txt("・依活動分話題：每個活動一個話題，相簿滿 10 張自動成冊，好翻好找。", { size: "md" }),
      txt("・下載不壓畫質：自己傳的原圖，存回手機還是原圖。", { size: "md" }),
      txt("・免費又不限量：不用擔心雲端空間不夠，整團照片都放得下。", { size: "md" }),
      txt("・影片也能傳：單支最大 2GB，長影片也放得下，不會像 LINE 過期。", { size: "md" }),
    ], [viewBtn]),
  ] };
}
// ---------- /住宿（v222，v223 改）：逐晚房間名單，群組只提示到官方帳號一對一打（不推播、不耗額度） ----------
// 資料：activity_lodging_nights/rooms/members（自動建表免 SQL）。
// 匯入：管理者 POST /api/activities/:id/lodging/import（整批取代）或 admin/lodging.html 貼 JSON。
// 行程11 三晚名單種子（Chuan 2026-12-29 截圖逐房轉錄）：無資料時自動寫入，之後匯入可覆蓋。
const LODGING_SEED_TRIP011 = [
  { dateLabel: "12/30~31", hotel: "嘉義德爾芙快捷", rooms: [
    ["雙人房", ["克拉克（寵物房）","克拉克B（寵物房）"]],
    ["雙人房", ["KE KE","STEVE"]],
    ["雙床房", ["柯柯","HUNTER 賢"]],
    ["雙床房", ["林企鵝","HSIN"]],
    ["雙人房", ["熊爪（台中）"]],
    ["三床房", ["儒（台中）","艾（台中）","肯特（素食）（台中）"]],
    ["三床房", ["LAI 賴","台中查理（台中）","DANIELYANG（台中）"]],
    ["4人房", ["KENJI","小夏","阿清","江將"]],
    ["三床房", ["KAI","狼犬（台中）","WADE"]],
    ["4人房", ["竹本","FRANK HUANG（台中）","WEI 仔","JJ"]],
    ["4人房", ["阿和","ANDY KU","大雄","LARRY 文"]],
    ["4人房", ["萌多","大蔡","好帥","賢賢"]],
    ["4人房", ["照騙文","凱","JAFF","陳豪"]],
  ] },
  { dateLabel: "12/31~01/01", hotel: "台東千富大飯店", rooms: [
    ["4人房", ["KENJI","小夏","SHAWN（高雄）","BRIAB 明偉（高雄）"]],
    ["4人房", ["KE KE","STEVE","竹本","FRANK HUANG"]],
    ["4人房", ["江將","LAI 賴","台中查理","WADE"]],
    ["4人房", ["WEI 仔","JJ","JAFF","陳豪"]],
    ["4人房", ["KAI","狼犬","小兵","鴻星"]],
    ["4人房", ["柯柯","HUNTER 賢","林企鵝","HSIN"]],
    ["4人房", ["DANIELYANG","艾","肯特（素食）","儒"]],
    ["4人房", ["LARRY 文","阿和","ANDY KU","大雄"]],
    ["4人房", ["萌多","大蔡","好帥","賢賢"]],
    ["4人房", ["熊爪"]],
    ["4人房", ["照騙文","凱","阿清","高雄志誠（高雄）"]],
    ["不住", ["克拉克（不住）","克拉克B（不住）"]],
  ] },
  { dateLabel: "01/01~01/02", hotel: "花蓮 TC慢旅", rooms: [
    ["雙人房", ["KE KE","STEVE"]],
    ["雙人房", ["熊爪"]],
    ["4人房（1大2小）", ["柯柯","HUNTER 賢","林企鵝","HSIN"]],
    ["4人房（1大2小）", ["KAI","狼犬","小兵","鴻星"]],
    ["4人房（1大2小）", ["台中查理","LAI 賴","萌多","大蔡"]],
    ["4人房（2大）", ["DANIELYANG","艾","肯特（素食）","儒"]],
    ["4人房（2大）", ["阿和","LARRY 文","ANDY KU","大雄"]],
    ["4人房（2大）", ["江將","WADE","JAFF","陳豪"]],
    ["4人房（2大）", ["KENJI","小夏","SHAWN","BRIAB 明偉"]],
    ["4人房（2大）", ["WEI 仔","JJ","賢賢","好帥"]],
    ["雙人房", ["竹本","FRANK HUANG"]],
    ["4人房（2大）", ["阿清","照騙文","凱","高雄志誠"]],
    ["不住", ["克拉克（不住）","克拉克B（不住）"]],
  ] },
];
async function ensureLodgingTables(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS activity_lodging_nights (
    id INTEGER PRIMARY KEY AUTOINCREMENT, activity_id TEXT NOT NULL,
    night_no INTEGER NOT NULL, date_label TEXT DEFAULT '', hotel TEXT DEFAULT '',
    sort_order INTEGER DEFAULT 0, created_at TEXT DEFAULT '')`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS activity_lodging_rooms (
    id INTEGER PRIMARY KEY AUTOINCREMENT, night_id INTEGER NOT NULL,
    room_type TEXT DEFAULT '', sort_order INTEGER DEFAULT 0)`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS activity_lodging_members (
    id INTEGER PRIMARY KEY AUTOINCREMENT, room_id INTEGER NOT NULL,
    name TEXT NOT NULL, note TEXT DEFAULT '', sort_order INTEGER DEFAULT 0)`).run();
  // v225：住宿成員配對 LINE 名單 userId（稱呼 roster_name/line_name 對 activity_bus_members matched）
  try { await env.DB.prepare(
    "ALTER TABLE activity_lodging_members ADD COLUMN user_id TEXT DEFAULT ''").run(); } catch {}
}
// 稱呼→userId 對照：綁 LINE 名單 matched 的 roster_name 與 line_name 都可對；
// 同稱呼對到不同 userId 視為歧義不配（避免認錯人），查詢時再以名稱 fallback。
async function lodgingMatchMap(env, activityId) {
  const map = new Map();
  try {
    const { results } = await env.DB.prepare(
      "SELECT roster_name,line_name,user_id FROM activity_bus_members WHERE activity_id=? AND status='matched' AND user_id IS NOT NULL AND user_id<>''")
      .bind(activityId).all();
    for (const r of results || []) {
      for (const raw of [r.roster_name, r.line_name]) {
        const key = lodgingNorm(lodgingSplitName(raw).name);
        if (!key) continue;
        if (map.has(key) && map.get(key) !== r.user_id) map.set(key, null);
        else map.set(key, r.user_id);
      }
    }
  } catch {}
  // v231：點卡綁定/群組查核/發言已取得 ID 但綁 LINE 名單仍 pending 時，
  // 以實際顯示名稱（正規化去空格）直接補配；同名多人或與名單配對衝突不配。
  const addCand = (name, uid) => {
    const key = lodgingNorm(lodgingSplitName(name).name);
    if (!key || !uid) return;
    if (map.has(key) && map.get(key) !== uid) map.set(key, null);
    else map.set(key, uid);
  };
  try {
    const { results } = await env.DB.prepare(
      "SELECT user_id,display_name FROM activity_members WHERE activity_id=?")
      .bind(activityId).all();
    for (const r of results || []) addCand(r.display_name, r.user_id);
  } catch {}
  try {
    const bound = await boundGroupRow(env, activityId).catch(() => null);
    if (bound) {
      const { results } = await env.DB.prepare(
        "SELECT user_id,display_name FROM group_members_seen WHERE group_id=? AND left_at IS NULL")
        .bind(bound.group_id).all();
      for (const r of results || []) addCand(r.display_name, r.user_id);
    }
  } catch {}
  return map;
}
function lodgingSplitName(raw) {
  const text = s(raw).trim();
  const notes = [...text.matchAll(/[（(]([^）)]+)[）)]/g)].map((m) => m[1].trim()).filter(Boolean);
  const name = text.replace(/[（(][^）)]*[）)]/g, "").trim() || text;
  return { name, note: notes.join("・") };
}
// v230：匯入兼容含 LINE 比對結果的 JSON——外部 AI 比對後回傳的 alias 對照
// （住宿稱呼 -> LINE 名單稱呼/LINE 名）套用到配對，住宿顯示名不改、只補 user_id。
// 接受 aliases/alias/nameAliases/aliasMap/matches/matchedPairs/samePerson，
// 也找 reconcile/comparison/lineComparison 內的同名字段；值可為對照表物件或陣列。
function lodgingAliasMap(body) {
  const map = new Map();
  const add = (from, to) => {
    const f = lodgingNorm(lodgingSplitName(from).name);
    const t = s(to && typeof to === "object"
      ? (to.rosterName || to.roster_name || to.lineName || to.line_name || to.name || to.target || "")
      : to).trim();
    if (f && t && lodgingNorm(lodgingSplitName(t).name) !== f) map.set(f, t);
  };
  const collect = (v) => {
    if (!v) return;
    if (Array.isArray(v)) {
      for (const e of v) {
        if (!e || typeof e !== "object") continue;
        add(e.lodgingName || e.lodging_name || e.from || e.alias || e.name || e.lodging || "",
          e.rosterName || e.roster_name || e.lineName || e.line_name || e.to || e.target
            || e.matchedName || e.matched_name || e.line || "");
      }
    } else if (typeof v === "object") {
      for (const [k, val] of Object.entries(v)) add(k, val);
    }
  };
  const keys = ["aliases", "alias", "nameAliases", "aliasMap", "matches", "matchedPairs", "samePerson"];
  const scan = (obj) => { if (obj && typeof obj === "object")
    for (const k of keys) collect(obj[k]); };
  scan(body);
  if (body && typeof body === "object")
    for (const k of ["reconcile", "comparison", "lineComparison", "result"]) scan(body[k]);
  return map;
}
async function lodgingReplace(env, activityId, nights, aliasMap) {
  await ensureLodgingTables(env);
  const matchMap = await lodgingMatchMap(env, activityId);
  let matchedCount = 0; const unmatched = new Set();
  const aliasApplied = []; const aliasSeen = new Set();
  const old = await env.DB.prepare(
    "SELECT id FROM activity_lodging_nights WHERE activity_id=?").bind(activityId).all();
  const stmts = [];
  for (const n of old.results || []) {
    stmts.push(env.DB.prepare(
      "DELETE FROM activity_lodging_members WHERE room_id IN (SELECT id FROM activity_lodging_rooms WHERE night_id=?)").bind(n.id));
    stmts.push(env.DB.prepare("DELETE FROM activity_lodging_rooms WHERE night_id=?").bind(n.id));
  }
  stmts.push(env.DB.prepare("DELETE FROM activity_lodging_nights WHERE activity_id=?").bind(activityId));
  if (stmts.length) await env.DB.batch(stmts);
  // v228：整批匯入共用同一匯入時間，Flex 卡底部顯示，避免同行人誤認舊卡為最新名單
  const importedAt = nowIso();
  let memberCount = 0;
  for (let i = 0; i < nights.length; i++) {
    const night = nights[i] || {};
    const ins = await env.DB.prepare(
      `INSERT INTO activity_lodging_nights (activity_id,night_no,date_label,hotel,sort_order,created_at)
       VALUES (?,?,?,?,?,?)`).bind(activityId, i + 1,
      s(night.dateLabel || night.date_label).trim().slice(0, 40),
      s(night.hotel).trim().slice(0, 80), i, importedAt).run();
    const nightId = ins.meta.last_row_id;
    const rooms = Array.isArray(night.rooms) ? night.rooms : [];
    for (let j = 0; j < rooms.length; j++) {
      const room = Array.isArray(rooms[j])
        ? { type: rooms[j][0], members: rooms[j][1] } : (rooms[j] || {});
      const rIns = await env.DB.prepare(
        "INSERT INTO activity_lodging_rooms (night_id,room_type,sort_order) VALUES (?,?,?)")
        .bind(nightId, s(room.type || room.roomType || room.room_type).trim().slice(0, 40), j).run();
      const roomId = rIns.meta.last_row_id;
      const members = Array.isArray(room.members) ? room.members : [];
      const mStmts = [];
      members.forEach((m, k) => {
        const parsed = typeof m === "string" ? lodgingSplitName(m)
          : { name: s(m && m.name).trim(), note: s(m && m.note).trim() };
        if (!parsed.name) return;
        memberCount++;
        let matchedUserId = matchMap.get(lodgingNorm(parsed.name)) || "";
        if (!matchedUserId && aliasMap && aliasMap.size) {
          const target = aliasMap.get(lodgingNorm(parsed.name));
          if (target) {
            matchedUserId = matchMap.get(lodgingNorm(lodgingSplitName(target).name)) || "";
            if (matchedUserId && !aliasSeen.has(lodgingNorm(parsed.name))) {
              aliasSeen.add(lodgingNorm(parsed.name));
              aliasApplied.push({ name: parsed.name, target });
            }
          }
        }
        if (matchedUserId) matchedCount++; else unmatched.add(parsed.name);
        mStmts.push(env.DB.prepare(
          "INSERT INTO activity_lodging_members (room_id,name,note,sort_order,user_id) VALUES (?,?,?,?,?)")
          .bind(roomId, parsed.name.slice(0, 60), parsed.note.slice(0, 60), k, matchedUserId));
      });
      if (mStmts.length) await env.DB.batch(mStmts);
    }
  }
  return { nights: nights.length, members: memberCount, matched: matchedCount,
    unmatched: [...unmatched], aliasApplied };
}
async function lodgingData(env, activityId) {
  await ensureLodgingTables(env);
  let { results: nights } = await env.DB.prepare(
    "SELECT * FROM activity_lodging_nights WHERE activity_id=? ORDER BY sort_order,id")
    .bind(activityId).all();
  if (!(nights || []).length && activityId === "trip011") {
    await lodgingReplace(env, activityId, LODGING_SEED_TRIP011);
    ({ results: nights } = await env.DB.prepare(
      "SELECT * FROM activity_lodging_nights WHERE activity_id=? ORDER BY sort_order,id")
      .bind(activityId).all());
  }
  const out = [];
  const rematchStmts = [];
  let matchMap = null;
  for (const n of nights || []) {
    const { results: rooms } = await env.DB.prepare(
      "SELECT * FROM activity_lodging_rooms WHERE night_id=? ORDER BY sort_order,id").bind(n.id).all();
    const roomOut = [];
    for (const r of rooms || []) {
      const { results: members } = await env.DB.prepare(
        "SELECT id,name,note,user_id FROM activity_lodging_members WHERE room_id=? ORDER BY sort_order,id")
        .bind(r.id).all();
      roomOut.push({ type: s(r.room_type),
        members: (members || []).map((m) => ({ id: m.id, name: m.name, note: m.note, userId: s(m.user_id) })) });
    }
    out.push({ nightNo: Number(n.night_no), dateLabel: s(n.date_label),
      hotel: s(n.hotel), importedAt: s(n.created_at), rooms: roomOut });
  }
  // v231：讀住宿前先以已取得 ID（發言/點卡/查核）重配綁 LINE 名單 pending，
  // 不必等管理者開群組記錄頁才配對。
  if (out.some((n) => n.rooms.some((r) => r.members.some((m) => !m.userId)))) {
    try {
      const { results: busRows } = await env.DB.prepare(
        "SELECT * FROM activity_bus_members WHERE activity_id=?").bind(activityId).all();
      if ((busRows || []).some((r) => r.status !== "matched"))
        await rematchBusRowsBatch(env, busRows);
    } catch {}
  }
  // 住宿先匯入、LINE 名單後綁定時補配對：user_id 空的成員以稱呼再對一次並寫回
  for (const night of out) for (const room of night.rooms) for (const m of room.members) {
    if (m.userId) continue;
    if (!matchMap) matchMap = await lodgingMatchMap(env, activityId);
    const uid = matchMap.get(lodgingNorm(m.name)) || "";
    if (uid) { m.userId = uid;
      rematchStmts.push(env.DB.prepare(
        "UPDATE activity_lodging_members SET user_id=? WHERE id=?").bind(uid, m.id)); }
  }
  if (rematchStmts.length) await env.DB.batch(rematchStmts).catch(() => {});
  return out;
}
const lodgingNorm = (v) => s(v).toLowerCase().replace(/[\s　·・.\-_*~～]/g, "");
// v229：住宿名單與 LINE 名單（activity_bus_members）核對。
// 未配對＝住宿有、LINE 名單無此稱呼或有但未綁定/同稱呼多人歧義；
// 多出＝LINE 名單有、住宿任一晚都沒有。另列每晚缺席與同晚重複。
// 回傳不含 userId，可直接複製給外部 AI 複核（稱呼不同但同一人靠 AI 判斷）。
async function lodgingLineRoster(env, activityId) {
  try {
    const { results } = await env.DB.prepare(
      "SELECT roster_name,line_name,status,user_id FROM activity_bus_members WHERE activity_id=? ORDER BY sort_order,id")
      .bind(activityId).all();
    return (results || []).map((r) => ({ rosterName: s(r.roster_name).trim(),
      lineName: s(r.line_name).trim(), status: s(r.status) || "pending",
      bound: r.status === "matched" && !!s(r.user_id).trim(), _uid: s(r.user_id).trim() }));
  } catch { return []; }
}
// v233：已取得 ID（綁定群組發言/已見 ∪ 活動成員點卡/查核/備份卡/自選綁定）清單，
// 供核對顯示「已取得 ID 但未綁進 LINE 名單」者（顯示名/來源/遮罩 ID），方便手動對人。
async function lodgingObtainedIds(env, activityId) {
  const map = new Map();
  const add = (uid, name, source) => {
    uid = s(uid).trim(); if (!uid) return;
    if (!map.has(uid)) map.set(uid, { _uid: uid, displayName: "", sources: new Set() });
    const e = map.get(uid);
    if (s(name).trim() && !e.displayName) e.displayName = s(name).trim();
    if (source) e.sources.add(source);
  };
  const label = (src) => ({ token_click: "點卡", group: "群組查核", backup_card: "備份卡",
    lodging_bind: "住宿自選綁定", manual_bind: "管理者手動綁定", message: "發言", join: "入群", check: "查核" }[src] || src || "");
  try {
    let rows;
    try { rows = (await env.DB.prepare(
      "SELECT user_id,display_name,source FROM activity_members WHERE activity_id=?")
      .bind(activityId).all()).results; }
    catch { rows = (await env.DB.prepare(
      "SELECT user_id,display_name FROM activity_members WHERE activity_id=?")
      .bind(activityId).all()).results; }
    for (const r of rows || []) add(r.user_id, r.display_name, label(s(r.source)));
  } catch {}
  try {
    const bound = await boundGroupRow(env, activityId).catch(() => null);
    if (bound) {
      let rows;
      try { rows = (await env.DB.prepare(
        "SELECT user_id,display_name,source,message_count FROM group_members_seen WHERE group_id=? AND left_at IS NULL")
        .bind(bound.group_id).all()).results; }
      catch { rows = (await env.DB.prepare(
        "SELECT user_id,display_name FROM group_members_seen WHERE group_id=? AND left_at IS NULL")
        .bind(bound.group_id).all()).results; }
      for (const r of rows || [])
        add(r.user_id, r.display_name,
          Number(r.message_count) > 0 ? "發言" : label(s(r.source)) || "群組已見");
    }
  } catch {}
  // 顯示名缺漏者以本地已知名稱補（不打 LINE API）
  const missing = [...map.values()].filter((e) => !e.displayName).map((e) => e._uid);
  if (missing.length) {
    const known = await knownDisplayNames(env, missing).catch(() => ({}));
    for (const e of map.values()) if (!e.displayName && known[e._uid]) e.displayName = known[e._uid];
  }
  return [...map.values()];
}
function lodgingReconcile(nights, roster, obtained = []) {
  const people = new Map(); // norm -> 住宿人員
  const perNight = [];
  let personNights = 0;
  for (const night of nights || []) {
    const tonight = new Map(); const notStaying = [];
    for (const room of night.rooms || []) for (const m of room.members || []) {
      const key = lodgingNorm(m.name); if (!key) continue;
      personNights++;
      if (!people.has(key)) people.set(key, { name: m.name, nights: new Set(),
        notStayingNights: new Set(), userIds: new Set(), counts: new Map() });
      const person = people.get(key);
      person.nights.add(night.nightNo);
      if (m.userId) person.userIds.add(m.userId);
      person.counts.set(night.nightNo, (person.counts.get(night.nightNo) || 0) + 1);
      if (/不住/.test(room.type)) { person.notStayingNights.add(night.nightNo);
        if (!notStaying.includes(m.name)) notStaying.push(m.name); }
      tonight.set(key, m.name);
    }
    perNight.push({ nightNo: night.nightNo, dateLabel: night.dateLabel, hotel: night.hotel,
      people: tonight.size, notStaying, _keys: tonight });
  }
  const rosterKeys = (r) => [r.rosterName, r.lineName]
    .map((n) => lodgingNorm(lodgingSplitName(n).name)).filter(Boolean);
  const unmatched = []; const lodgingPeople = [];
  for (const [key, person] of people) {
    const rows = roster.filter((r) => rosterKeys(r).includes(key));
    const boundUids = new Set(rows.filter((r) => r.bound).map((r) => r._uid));
    const matched = person.userIds.size > 0 || boundUids.size === 1;
    lodgingPeople.push({ name: person.name, nights: [...person.nights].sort((a, b) => a - b),
      notStayingNights: [...person.notStayingNights].sort((a, b) => a - b), matched });
    if (!matched) unmatched.push({ name: person.name,
      nights: [...person.nights].sort((a, b) => a - b),
      reason: boundUids.size > 1 ? "同稱呼對到多位已綁定者，待確認"
        : rows.length ? `LINE 名單有但未綁定（${[...new Set(rows.map((r) => r.status))].join("/")}）`
        : "LINE 名單無此稱呼" });
  }
  const seenExtra = new Set(); const extraLine = [];
  for (const r of roster) {
    if (rosterKeys(r).some((k) => people.has(k))) continue;
    const label = r.rosterName || r.lineName; if (!label) continue;
    const dedupe = `${lodgingNorm(label)}|${lodgingNorm(r.lineName)}|${r.status}`;
    if (seenExtra.has(dedupe)) continue; seenExtra.add(dedupe);
    extraLine.push({ rosterName: r.rosterName, lineName: r.lineName,
      status: r.status, bound: r.bound });
  }
  const duplicates = [];
  for (const person of people.values()) for (const [nightNo, count] of person.counts)
    if (count > 1) duplicates.push({ name: person.name, nightNo, count });
  // v233：已取得 ID 但未綁進 LINE 名單者（已取得 33 − 名單已綁 26 ＝ 這 7 人），
  // 附顯示名/來源/遮罩 ID，並註明顯示名對到的名單列與住宿稱呼，方便手動對。
  const rosterBoundUids = new Set(roster.filter((r) => r.bound).map((r) => r._uid));
  const lodgingUids = new Set();
  for (const person of people.values()) for (const uid of person.userIds) lodgingUids.add(uid);
  const obtainedUnmatched = [];
  for (const e of obtained || []) {
    if (!e._uid || rosterBoundUids.has(e._uid)) continue;
    const key = lodgingNorm(lodgingSplitName(e.displayName).name);
    const rosterRow = key ? roster.find((r) => rosterKeys(r).includes(key)) : null;
    const lodgingPerson = key ? people.get(key) : null;
    obtainedUnmatched.push({
      displayName: e.displayName || "（未取得顯示名）",
      userMasked: maskTailId(e._uid),
      sources: [...(e.sources || [])],
      rosterHint: rosterRow
        ? `名單有「${rosterRow.rosterName || rosterRow.lineName}」但未綁定（${rosterRow.status}），顯示名對得上卻沒配到`
        : "LINE 名單無此顯示名",
      lodgingHint: lodgingUids.has(e._uid) ? "住宿已配對到此 ID"
        : lodgingPerson ? `住宿有「${lodgingPerson.name}」（第${[...lodgingPerson.nights].sort((a, b) => a - b).join("/")}晚）但未配對`
        : "住宿名單無此顯示名",
    });
  }
  obtainedUnmatched.sort((a, b) => a.displayName.localeCompare(b.displayName, "zh-Hant"));
  return {
    summary: { lodgingPeople: people.size, lodgingPersonNights: personNights,
      lineRoster: roster.length, lineBound: roster.filter((r) => r.bound).length,
      matchedPeople: lodgingPeople.filter((x) => x.matched).length,
      unmatchedPeople: unmatched.length, extraLinePeople: extraLine.length,
      obtainedIds: (obtained || []).length,
      obtainedUnmatchedPeople: obtainedUnmatched.length },
    unmatched, extraLine, duplicates, lodgingPeople, obtainedUnmatched,
    lineRoster: roster.map(({ _uid, ...r }) => r),
    perNight: perNight.map(({ _keys, ...n }) => ({ ...n,
      absent: [...people.entries()].filter(([k]) => !_keys.has(k)).map(([, x]) => x.name) })),
  };
}
async function lodgingReconcileFor(env, activityId, nights) {
  const data = nights || await lodgingData(env, activityId);
  const [roster, obtained] = await Promise.all([
    lodgingLineRoster(env, activityId),
    lodgingObtainedIds(env, activityId).catch(() => []),
  ]);
  return lodgingReconcile(data, roster, obtained);
}
// 自己是誰：綁 LINE 名單 matched 的 roster/line 名稱優先，其次群組已見顯示名稱
async function lodgingMyNames(env, activityId, userId) {
  const names = [];
  try {
    const { results } = await env.DB.prepare(
      "SELECT roster_name,line_name FROM activity_bus_members WHERE activity_id=? AND user_id=? AND status='matched'")
      .bind(activityId, userId).all();
    for (const r of results || []) names.push(s(r.roster_name), s(r.line_name));
  } catch {}
  try {
    const known = await knownDisplayNames(env, [userId]);
    if (known[userId]) names.push(known[userId]);
  } catch {}
  return [...new Set(names.map((n) => lodgingSplitName(n).name).filter(Boolean))];
}
function lodgingFindMine(nights, myNames, userId) {
  const wanted = new Set(myNames.map(lodgingNorm).filter(Boolean));
  return nights.map((night) => {
    // 匯入時已配對的 userId 優先（稱呼改名也不受影響），其次稱呼比對
    if (userId) for (const room of night.rooms) {
      const me = room.members.find((m) => m.userId && m.userId === userId);
      if (me) return { night, room, me };
    }
    for (const room of night.rooms) {
      const me = room.members.find((m) => wanted.has(lodgingNorm(m.name)));
      if (me) return { night, room, me };
    }
    return { night, room: null, me: null };
  });
}
// 官方帳號 basic ID：env LINE_OA_BASIC_ID 優先，否則向 LINE bot info 查（快取於模組變數）
let lodgingOaBasicIdCache = "";
async function lodgingOaBasicId(env) {
  if (s(env.LINE_OA_BASIC_ID).trim()) return s(env.LINE_OA_BASIC_ID).trim();
  if (lodgingOaBasicIdCache) return lodgingOaBasicIdCache;
  try {
    const resp = await fetch(`${env.LINE_API_BASE_URL || "https://api.line.me"}/v2/bot/info`,
      { headers: { Authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}` } });
    if (resp.ok) {
      const info = await resp.json().catch(() => ({}));
      if (s(info.basicId).trim()) lodgingOaBasicIdCache = s(info.basicId).trim();
    }
  } catch {}
  return lodgingOaBasicIdCache;
}
// 群組提示卡（v223）：此指令群組不可用，需到官方帳號一對一打 /住宿<編號>；
// 按鈕開官方帳號一對一並預填指令（oaMessage），使用者送出即回自己每晚卡，全程 reply 免費、不推播。
async function lodgingEntryBubble(env, act) {
  const tripNo = Number(String(act.id).replace(/\D/g, "")) || "";
  const cmdText = `/住宿${tripNo}`;
  const basicId = await lodgingOaBasicId(env);
  const oaUri = basicId
    ? `https://line.me/R/oaMessage/${encodeURIComponent(basicId)}/?${encodeURIComponent(cmdText)}`
    : "";
  const contents = [
      { type: "text", text: "🛏️ 住宿分房", weight: "bold", size: "lg", wrap: true },
      { type: "text", text: `${tripNumberLabel(act)}｜${s(act.title) || act.id}`,
        size: "sm", color: "#555555", wrap: true },
      { type: "text", text: `此指令群組不可用。請到 LINE 官方帳號「活動管理小幫手」一對一聊天室輸入「${cmdText}」，即可查看你每晚跟誰睡（只會顯示給你自己）。`,
        size: "sm", wrap: true },
  ];
  const bubble = { type: "bubble",
    body: { type: "box", layout: "vertical", spacing: "sm", contents } };
  if (oaUri) {
    bubble.footer = { type: "box", layout: "vertical", spacing: "sm", contents: [
      { type: "button", style: "primary", color: "#06C755", height: "sm",
        action: { type: "uri", label: "開啟官方帳號", uri: oaUri } },
    ] };
  }
  return bubble;
}
// v228：名單匯入時間（台北）顯示於每張住宿卡底部；主辦更新名單但尚未匯入時，
// 同行人可由時間判斷這張卡是不是最新，不誤認舊名單為最新。
function lodgingImportedLabel(found) {
  const at = (found || []).map((f) => s(f.night && f.night.importedAt)).filter(Boolean).sort().pop() || "";
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return "名單匯入時間：未記錄";
  const parts = new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
    .formatToParts(new Date(t)).reduce((o, x) => (o[x.type] = x.value, o), {});
  return `名單匯入時間：${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}（台北）`;
}
function lodgingMyCarousel(act, found, total) {
  const importedLabel = lodgingImportedLabel(found);
  const nightLabel = ["第一晚","第二晚","第三晚","第四晚","第五晚","第六晚","第七晚"];
  const bubbles = found.map(({ night, room, me }, i) => {
    const head = `${nightLabel[night.nightNo - 1] || `第${night.nightNo}晚`}｜${night.dateLabel}`;
    const lines = [
      { type: "text", text: `🏨 ${night.hotel || "住宿"}`, size: "sm", color: "#555555", wrap: true },
    ];
    if (!room) {
      lines.push({ type: "text", text: "這晚名單上查不到你，請洽管理者確認。",
        size: "sm", color: "#D8572A", wrap: true });
    } else if (/不住/.test(room.type)) {
      lines.push({ type: "text", text: "🚫 這晚不住（名單標記不住）",
        size: "md", weight: "bold", wrap: true });
    } else {
      lines.push({ type: "text", text: `🛏️ ${room.type || "房間"}（${room.members.length} 人）`,
        size: "md", weight: "bold", wrap: true });
      for (const m of room.members) {
        const isMe = lodgingNorm(m.name) === lodgingNorm(me.name);
        lines.push({ type: "text", wrap: true, size: "md",
          text: `${isMe ? "👉" : "・"} ${m.name}${m.note ? `（${m.note}）` : ""}${isMe ? "（你）" : ""}`,
          ...(isMe ? { weight: "bold", color: "#2F7A72" } : {}) });
      }
    }
    return { type: "bubble",
      header: { type: "box", layout: "vertical", backgroundColor: "#17233D", contents: [
        { type: "box", layout: "horizontal", contents: [
          { type: "text", text: `🛏️ ${head}`, weight: "bold", size: "lg",
            color: "#FFFFFF", wrap: true, flex: 1 },
          { type: "text", text: `${i + 1}/${total}`, size: "sm",
            color: "#E7C77A", align: "end", flex: 0 },
        ] },
        { type: "text", text: `${tripNumberLabel(act)}｜${s(act.title) || act.id}`,
          size: "xs", color: "#C9D2E0", wrap: true },
      ] },
      body: { type: "box", layout: "vertical", spacing: "sm", contents: lines },
      footer: { type: "box", layout: "vertical", spacing: "xs", contents: [
        { type: "separator" },
        { type: "text", text: `🕐 ${importedLabel}`, size: "xs", color: "#94A3B8",
          align: "center", wrap: true },
        { type: "text", text: "若主辦有更新名單但尚未匯入，請以最新公告為準",
          size: "xxs", color: "#94A3B8", align: "center", wrap: true },
      ] } };
  });
  return bubbles.length === 1 ? bubbles[0] : { type: "carousel", contents: bubbles.slice(0, 10) };
}
function lodgingMyText(act, found) {
  return `🛏️ ${tripNumberLabel(act)} 住宿分房\n` + found.map(({ night, room }) =>
    `第${night.nightNo}晚 ${night.dateLabel} ${night.hotel}：` +
    (!room ? "查不到你" : /不住/.test(room.type) ? "不住"
      : `${room.type} ${room.members.map((m) => m.name).join("、")}`)).join("\n") +
    `\n🕐 ${lodgingImportedLabel(found)}（若主辦有更新名單但尚未匯入，請以最新公告為準）`;
}
// v232：查不到住宿時自選綁定——LIFF 頁列住宿名單未綁定者，本人選自己是誰完成綁定。
// 只列未綁定（已綁他人不可選，避免冒領）；綁定同時寫住宿成員 user_id 與綁 LINE 名單 matched。
async function lodgingBindOptions(env, activityId, userId) {
  const nights = await lodgingData(env, activityId);
  const people = new Map();
  for (const night of nights) for (const room of night.rooms) for (const m of room.members) {
    const key = lodgingNorm(m.name); if (!key) continue;
    if (!people.has(key)) people.set(key, { name: m.name, nights: new Set(), boundTo: "" });
    const person = people.get(key);
    person.nights.add(night.nightNo);
    if (m.userId) person.boundTo = m.userId;
  }
  const mine = [...people.values()].find((x) => x.boundTo && x.boundTo === userId);
  return { boundName: mine ? mine.name : "",
    options: [...people.values()]
      .map((x) => ({ name: x.name, nights: [...x.nights].sort((a, b) => a - b),
        bound: !!x.boundTo, mine: x.boundTo === userId }))
      .sort((a, b) => Number(a.bound) - Number(b.bound) || a.name.localeCompare(b.name, "zh-Hant")) };
}
async function lodgingBindSelf(env, activityId, user, name) {
  const target = lodgingNorm(lodgingSplitName(name).name);
  if (!target) throw new ApiError(400, "請選擇你是名單上的誰");
  const check = await checkActivityGroupMembership(env, activityId, user.userId).catch(() => "unknown");
  if (check === "nonmember") throw new ApiError(403, "你不在此活動綁定群組內，無法自選綁定，請洽管理者");
  const { boundName, options } = await lodgingBindOptions(env, activityId, user.userId);
  if (boundName && lodgingNorm(boundName) !== target)
    throw new ApiError(409, `你已綁定為「${boundName}」，如需更改請洽管理者`);
  const opt = options.find((o) => lodgingNorm(o.name) === target);
  if (!opt) throw new ApiError(404, "住宿名單上沒有這個名字");
  if (opt.bound && !opt.mine) throw new ApiError(409, `「${opt.name}」已被綁定，如這是你請洽管理者確認`);
  // 綁 LINE 名單同稱呼列：已綁他人擋下；pending 列改 matched；無列新增一列
  try {
    const { results } = await env.DB.prepare(
      "SELECT id,roster_name,line_name,status,user_id FROM activity_bus_members WHERE activity_id=?")
      .bind(activityId).all();
    const rows = (results || []).filter((r) =>
      lodgingNorm(r.roster_name) === target || lodgingNorm(r.line_name) === target);
    const other = rows.find((r) => r.status === "matched" && r.user_id && r.user_id !== user.userId);
    if (other) throw new ApiError(409, `「${opt.name}」在 LINE 名單已被綁定，請洽管理者確認`);
    const mineRow = rows.find((r) => r.user_id === user.userId) || rows[0];
    if (mineRow) {
      await env.DB.prepare(
        "UPDATE activity_bus_members SET user_id=?,status='matched',matched_at=? WHERE id=?")
        .bind(user.userId, nowIso(), mineRow.id).run();
    } else {
      await env.DB.prepare(
        `INSERT INTO activity_bus_members
           (activity_id,roster_name,line_name,status,user_id,matched_at,sort_order,created_at)
         VALUES (?,?,?,'matched',?,?,9999,?)
         ON CONFLICT(activity_id,roster_name,line_name) DO UPDATE SET
           user_id=excluded.user_id,status='matched',matched_at=excluded.matched_at`)
        .bind(activityId, opt.name, s(user.displayName).trim() || opt.name,
          user.userId, nowIso(), nowIso()).run();
    }
  } catch (err) { if (err instanceof ApiError) throw err; /* 名單表未建不擋住宿綁定 */ }
  // 住宿成員逐筆只綁同名者（正規化比對，含每晚）
  const nights = await lodgingData(env, activityId);
  const stmts = [];
  for (const night of nights) for (const room of night.rooms) for (const m of room.members)
    if (lodgingNorm(m.name) === target && m.userId !== user.userId)
      stmts.push(env.DB.prepare(
        "UPDATE activity_lodging_members SET user_id=? WHERE id=?").bind(user.userId, m.id));
  if (stmts.length) await env.DB.batch(stmts);
  // 活動成員記錄（顯示名用實際 LINE 名，計入已取得 ID）
  try {
    await env.DB.prepare(
      `INSERT INTO activity_members (activity_id,user_id,display_name,source,share_token,bound_at)
       VALUES (?,?,?,'lodging_bind',NULL,?)
       ON CONFLICT(activity_id,user_id) DO UPDATE SET
         display_name=CASE WHEN excluded.display_name<>'' THEN excluded.display_name
                           ELSE activity_members.display_name END`)
      .bind(activityId, user.userId, s(user.displayName).trim(), nowIso()).run();
  } catch {}
  return { ok: true, name: opt.name };
}
// v235 管理者手動綁定：已取得 ID（核對清單以遮罩尾碼指定，不露全 ID）
// 綁到住宿/LINE 名單稱呼。顯示名對不上名單（如 Wade 夾在顏文字裡）自動配不到時，
// 管理者下拉選稱呼即可綁，不必等本人發言/自選。已綁他人一律 409 擋下防認錯。
async function lodgingManualBind(env, activityId, body) {
  const masked = s(body && (body.userMasked || body.masked)).trim();
  const name = lodgingSplitName(body && body.name).name;
  const target = lodgingNorm(name);
  if (!masked || !target) throw new ApiError(400, "請選擇要綁定的稱呼");
  const obtained = await lodgingObtainedIds(env, activityId);
  const hits = obtained.filter((e) => maskTailId(e._uid) === masked);
  if (!hits.length) throw new ApiError(404, "找不到這個已取得 ID，請重新核對後再綁");
  if (hits.length > 1) throw new ApiError(409, "遮罩尾碼對到多位，請洽系統確認後再綁");
  const { _uid: userId, displayName } = hits[0];
  const { options } = await lodgingBindOptions(env, activityId, userId);
  const opt = options.find((o) => lodgingNorm(o.name) === target);
  let rows = [];
  try {
    const { results } = await env.DB.prepare(
      "SELECT id,roster_name,line_name,status,user_id FROM activity_bus_members WHERE activity_id=?")
      .bind(activityId).all();
    rows = results || [];
  } catch {}
  const nameRows = rows.filter((r) =>
    lodgingNorm(r.roster_name) === target || lodgingNorm(r.line_name) === target);
  if (!opt && !nameRows.length) throw new ApiError(404, "住宿與 LINE 名單上都沒有這個稱呼");
  if (opt && opt.bound && !opt.mine)
    throw new ApiError(409, `「${opt.name}」住宿已被綁定，如需更改請先確認不是認錯人`);
  const other = nameRows.find((r) => r.status === "matched" && r.user_id && r.user_id !== userId);
  if (other) throw new ApiError(409, `「${name}」在 LINE 名單已被綁定，請先確認不是認錯人`);
  const mineOther = rows.find((r) => r.status === "matched" && r.user_id === userId
    && lodgingNorm(r.roster_name) !== target && lodgingNorm(r.line_name) !== target);
  if (mineOther) throw new ApiError(409,
    `此 ID 已綁定為「${mineOther.roster_name || mineOther.line_name}」，如需改綁請先解除原綁定`);
  const boundName = opt ? opt.name : name;
  // 綁 LINE 名單：同稱呼列改 matched 並補實際顯示名；無列新增
  try {
    const row = nameRows.find((r) => r.user_id === userId) || nameRows[0];
    if (row) {
      await env.DB.prepare(
        "UPDATE activity_bus_members SET user_id=?,status='matched',matched_at=?,line_name=? WHERE id=?")
        .bind(userId, nowIso(), displayName || s(row.line_name) || boundName, row.id).run();
    } else {
      try {
        await env.DB.prepare(
          `INSERT INTO activity_bus_members
             (activity_id,roster_name,line_name,status,user_id,matched_at,sort_order,created_at)
           VALUES (?,?,?,'matched',?,?,9999,?)
           ON CONFLICT(activity_id,roster_name,line_name) DO UPDATE SET
             user_id=excluded.user_id,status='matched',matched_at=excluded.matched_at`)
          .bind(activityId, boundName, displayName || boundName, userId, nowIso(), nowIso()).run();
      } catch {
        await env.DB.prepare(
          `INSERT INTO activity_bus_members
             (activity_id,roster_name,line_name,status,user_id,matched_at,sort_order,created_at)
           VALUES (?,?,?,'matched',?,?,9999,?)`)
          .bind(activityId, boundName, displayName || boundName, userId, nowIso(), nowIso()).run();
      }
    }
  } catch (err) { if (err instanceof ApiError) throw err; }
  // 住宿成員逐筆綁同名者（每晚）
  const nights = await lodgingData(env, activityId);
  const stmts = [];
  for (const night of nights) for (const room of night.rooms) for (const m of room.members)
    if (lodgingNorm(m.name) === target && m.userId !== userId)
      stmts.push(env.DB.prepare(
        "UPDATE activity_lodging_members SET user_id=? WHERE id=?").bind(userId, m.id));
  if (stmts.length) await env.DB.batch(stmts);
  try {
    await env.DB.prepare(
      `INSERT INTO activity_members (activity_id,user_id,display_name,source,share_token,bound_at)
       VALUES (?,?,?,'manual_bind',NULL,?)
       ON CONFLICT(activity_id,user_id) DO NOTHING`)
      .bind(activityId, userId, displayName || "", nowIso()).run();
  } catch {}
  return { ok: true, name: boundName, displayName: displayName || "",
    reconcile: await lodgingReconcileFor(env, activityId) };
}
// 回 {ok} 或 {error}；只在一對一用 replyToken 回（免費），群組不顯示、不推播
async function sendMyLodging(env, act, userId, opts) {
  const nights = await lodgingData(env, act.id);
  if (!nights.length) return { error: "此活動尚未匯入住宿名單，請管理者先匯入後再查。" };
  const myNames = await lodgingMyNames(env, act.id, userId);
  const found = lodgingFindMine(nights, myNames, userId);
  if (!found.some((f) => f.room)) {
    const liffId = env.LIFF_ID || LIFF_ID_FALLBACK;
    const uri = `https://liff.line.me/${liffId}/lodging-bind.html?activityId=${encodeURIComponent(act.id)}`;
    const bubble = { type: "bubble",
      body: { type: "box", layout: "vertical", spacing: "sm", contents: [
        { type: "text", text: "🛏️ 住宿名單上查不到你", weight: "bold", size: "lg", wrap: true },
        { type: "text", size: "sm", wrap: true,
          text: `${tripNumberLabel(act)}｜${s(act.title) || act.id}\n可能是 LINE 名稱還沒跟名單綁定。點下方按鈕選你自己是名單上的誰，完成綁定後再打 /住宿${Number(String(act.id).replace(/\D/g, "")) || ""} 即可查看。` },
      ] },
      footer: { type: "box", layout: "vertical", contents: [
        { type: "button", style: "primary", color: "#06C755", height: "sm",
          action: { type: "uri", label: "選我自己是誰（綁定）", uri } },
      ] } };
    await replyFlexOrText(env, opts.replyToken, "住宿名單上查不到你", bubble,
      `🛏️ 住宿名單上查不到你，請點連結選你自己是誰完成綁定：${uri}`);
    return { ok: true, notFound: true };
  }
  const alt = `${tripNumberLabel(act)} 住宿分房`.slice(0, 100);
  const contents = lodgingMyCarousel(act, found, nights.length);
  await replyFlexOrText(env, opts.replyToken, alt, contents, lodgingMyText(act, found));
  return { ok: true };
}
const COMMAND_GENERAL = [
  ["阿清旅遊", "進行中活動；加編號看單一活動（阿清旅遊11）；加年月看該月活動（阿清旅遊 2026/2）"],
  ["/報到", "上車報到"],
  ["/活動相簿", "活動照片牆"],
  ["/匿名照片", "匿名照片牆（/匿名板同義）"],
  ["/小飛機", "照片備份說明與查看"],
  ["/我的活動", "我參加/候補/分享/看過的活動"],
  ["/行程", "未結束活動原文卡（日期近到遠）；/行程 2026/6 看該月、/行程11 看單一、/行程 第2天 看綁定活動單日行程"],
  ["/指令", "本說明"],
];
const COMMAND_GROUP_ONLY = [
  ["/調查", "綁定活動進行中的調查（口味/飲料）"],
  ["/點歌", "綁定活動車上點歌"],
  ["/分組", "綁定活動分組總覽（/烤肉 亦可）"],
  ["/分組1", "第 1 組組隊情形（數字換組別，如 /分組2、/分組 2）"],
  ["/繳費", "綁定活動費用與繳費資訊"],
  ["/天氣", "綁定活動期間逐日地點天氣"],
  ["/潮汐", "綁定活動逐日滿潮/乾潮＋海象浪高風向（/海象 同義）"],
  ["/拍星空", "AI 評估拍銀河星空＋日落月出月落（/拍星星 /星星 /星空 /銀河 同義）；先回處理中，完成後打 /查星空 取結果"],
  ["/查星空", "取回 /拍星空 評估結果（處理中會提示稍後再查）"],
  ["/日出", "綁定活動逐日日出時間＋最適合觀看地點建議（/看日出 同義）"],
  ["/日落", "綁定活動逐日日落時間＋最適合觀看地點建議（/看夕陽 同義）"],
  ["/住宿", "查看自己每晚跟誰睡（群組不可用，請到官方帳號一對一打 /住宿11，編號換活動）"],
];
const COMMAND_LIST = [...COMMAND_GENERAL, ...COMMAND_GROUP_ONLY];
function commandListText() {
  return "🤖 可用指令\n\n【一般】一對一或群組都可使用\n" +
    COMMAND_GENERAL.map(([c, d]) => `${c}：${d}`).join("\n") +
    "\n\n【活動群組專用】僅限已綁定活動的群組\n" +
    COMMAND_GROUP_ONLY.map(([c, d]) => `${c}：${d}`).join("\n");
}
function commandListBubble(env) {
  const txt = (text, o) => Object.assign({ type: "text", text, wrap: true }, o || {});
  const section = (title, note, list) => [
    txt(title, { weight: "bold", size: "md", color: "#2F7A72", margin: "md" }),
    txt(note, { size: "xs", color: "#8a8a8a" }),
    ...list.map(([c, d]) => txt(`${c}：${d}`, { size: "sm" })),
  ];
  return { type: "bubble",
    body: { type: "box", layout: "vertical", spacing: "sm", contents: [
      txt("🤖 可用指令", { weight: "bold", size: "lg" }),
      ...section("【一般】", "一對一或群組都可使用；一對一輸入會列進行中活動讓你選", COMMAND_GENERAL),
      { type: "separator", margin: "md" },
      ...section("【活動群組專用】", "僅限已綁定活動的群組使用", COMMAND_GROUP_ONLY),
    ] },
    footer: { type: "box", layout: "vertical", spacing: "sm", contents: [
      { type: "button", style: "primary", color: "#17233D", height: "sm",
        action: { type: "uri", label: "查看我的活動", uri: liffUrl(env, "page=me") } },
    ] } };
}
// 未綁定卡記住原指令（如 /行程2）帶進 LIFF 綁定頁；綁定完成提示回群組再打一次
// （不推播：群組推播按成員數計費）。cmdText 含斜線。
function unboundGroupFlexBubble(env, cmdText) {
  const liffId = env.LIFF_ID || LIFF_ID_FALLBACK;
  const cmd = s(cmdText).trim();
  const uri = `https://liff.line.me/${liffId}/admin/group-log.html` +
    (cmd ? `?cmd=${encodeURIComponent(cmd)}` : "");
  return entryFlexBubble(env, { title: "⚠️ 此群組尚未綁定", hero: false,
    desc: `「${cmd}」指令無法使用。\n請管理員點「綁定群組」按鈕，將此群組綁定到活動後，回群組再打一次「${cmd}」。`,
    buttons: [{ label: "綁定群組", uri }] });
}
async function replyUnboundGroup(env, replyToken, cmdText) {
  await replyFlexOrText(env, replyToken, "此群組尚未綁定",
    unboundGroupFlexBubble(env, cmdText),
    `⚠️ 此群組尚未綁定，「${cmdText}」指令無法使用。請管理員點「綁定群組」按鈕，將此群組綁定到活動後，回群組再打一次「${cmdText}」。`);
}
// /活動群組綁定（管理員專用，v202）：群組已綁定顯示綁定完成卡
// （行程N／活動名／群組人數／綁定時間）；未綁定顯示綁定入口卡。
// 非管理員不回應（比照 /測試，避免群組洗頻）。
async function groupBindingInfo(env, gid) {
  if (!gid) return null;
  try {
    return await env.DB.prepare(
      `SELECT a.*, b.bound_at AS binding_bound_at, b.bound_by AS binding_bound_by,
              g.group_name AS binding_group_name, g.member_count AS binding_member_count
       FROM activity_group_bindings b JOIN activities a ON a.id=b.activity_id
       LEFT JOIN group_chats g ON g.group_id=b.group_id
       WHERE b.group_id=? ORDER BY b.bound_at DESC LIMIT 1`).bind(gid).first();
  } catch { return null; }
}
function fmtTaipeiDateTime(v) {
  const t = Date.parse(s(v));
  if (!Number.isFinite(t)) return s(v) || "—";
  return new Date(t).toLocaleString("zh-TW", { timeZone: "Asia/Taipei",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false });
}
function boundGroupFlexBubble(env, act, humanCount) {
  const rows = [
    ["活動", `${tripNumberLabel(act)}｜${s(act.title) || act.id}`],
    [s(act.area) || s(act.date_text) ? "日期地點" : "", [s(act.area), s(act.date_text)].filter(Boolean).join("｜")],
    ["群組", s(act.binding_group_name) || "本群組"],
    ["群組人數", humanCount == null ? "查詢中（稍後再打一次）" : `${humanCount} 人`],
    ["綁定時間", fmtTaipeiDateTime(act.binding_bound_at)],
  ].filter(([k, v]) => k && v);
  return { type: "bubble",
    body: { type: "box", layout: "vertical", spacing: "sm", contents: [
      { type: "text", text: "✅ 活動群組綁定完成", weight: "bold", size: "lg", wrap: true },
      { type: "text", text: "此群組已綁定下列活動，群組專用指令（/調查 /點歌 /分組 /繳費）可直接使用。",
        size: "sm", color: "#555555", wrap: true },
      { type: "separator", margin: "md" },
      ...rows.map(([k, v]) => ({ type: "box", layout: "horizontal", spacing: "sm", margin: "sm", contents: [
        { type: "text", text: k, size: "sm", color: "#8a8a8a", flex: 2, wrap: true },
        { type: "text", text: String(v).slice(0, 120), size: "sm", weight: "bold", flex: 5, wrap: true },
      ] })),
    ] },
    footer: { type: "box", layout: "vertical", spacing: "sm", contents: [
      { type: "button", style: "primary", color: "#17233D", height: "sm",
        action: { type: "uri", label: "查看活動",
          uri: liffUrl(env, `page=detail&id=${encodeURIComponent(act.id)}`) } },
    ] } };
}
// /天氣（v204）：綁定活動群組專用，查活動期間逐日地點天氣。
// 資料 Open-Meteo 免費 API（免 key）：geocoding 地名→座標、forecast 每日預報。
// 逐日地點：從當日行程文字找最後出現的縣市名（近似當晚落腳處），找不到用活動 area。
const TW_PLACES = ["台北","新北","基隆","桃園","新竹","苗栗","台中","彰化","南投","雲林",
  "嘉義","台南","高雄","屏東","宜蘭","花蓮","台東","澎湖","金門","馬祖","連江",
  "板橋","淡水","九份","金山","礁溪","羅東","埔里","日月潭","清境","合歡山","阿里山",
  "墾丁","太魯閣","三仙台","知本","鹿野","池上","關山","成功","長濱","玉里","瑞穗","豐濱"];
const TW_COORDS = {"台北":[25.03,121.56],"新北":[25.01,121.46],"基隆":[25.13,121.74],"桃園":[24.99,121.30],
  "新竹":[24.80,120.97],"苗栗":[24.56,120.82],"台中":[24.14,120.68],"彰化":[24.07,120.54],
  "南投":[23.91,120.69],"雲林":[23.71,120.54],"嘉義":[23.48,120.45],"台南":[22.99,120.21],
  "高雄":[22.62,120.31],"屏東":[22.67,120.49],"宜蘭":[24.70,121.74],"花蓮":[23.98,121.60],
  "台東":[22.76,121.14],"澎湖":[23.57,119.58],"金門":[24.44,118.32],"馬祖":[26.15,119.95],"連江":[26.15,119.95],
  "板橋":[25.01,121.46],"淡水":[25.17,121.44],"九份":[25.11,121.84],"金山":[25.22,121.64],
  "礁溪":[24.83,121.77],"羅東":[24.68,121.77],"埔里":[23.97,120.97],"日月潭":[23.86,120.92],
  "清境":[24.06,121.16],"合歡山":[24.14,121.27],"阿里山":[23.51,120.80],"墾丁":[21.95,120.80],
  "太魯閣":[24.16,121.62],"三仙台":[23.12,121.41],"知本":[22.70,121.02],"鹿野":[22.91,121.14],
  "池上":[23.12,121.22],"關山":[23.05,121.16],"成功":[23.10,121.37],"長濱":[23.32,121.45],
  "玉里":[23.33,121.32],"瑞穗":[23.50,121.38],"豐濱":[23.60,121.52]};
const WMO_ZH = {0:["☀️","晴天"],1:["🌤️","大致晴朗"],2:["⛅","多雲時晴"],3:["☁️","多雲"],
  45:["🌫️","霧"],48:["🌫️","霧"],51:["🌦️","毛毛雨"],53:["🌦️","毛毛雨"],55:["🌦️","毛毛雨"],
  56:["🌦️","凍雨"],57:["🌦️","凍雨"],61:["🌧️","小雨"],63:["🌧️","雨"],65:["🌧️","大雨"],
  66:["🌧️","凍雨"],67:["🌧️","凍雨"],71:["🌨️","小雪"],73:["🌨️","雪"],75:["🌨️","大雪"],
  77:["🌨️","雪粒"],80:["🌦️","陣雨"],81:["🌦️","陣雨"],82:["⛈️","大陣雨"],
  85:["🌨️","陣雪"],86:["🌨️","陣雪"],95:["⛈️","雷陣雨"],96:["⛈️","雷陣雨"],99:["⛈️","雷陣雨"]};
const geoCache = new Map();
async function geocodePlace(name) {
  const key = s(name).trim();
  if (!key) return null;
  if (geoCache.has(key)) return geoCache.get(key);
  let out = null;
  const bare = key.replace(/[市縣]$/, "");
  if (TW_COORDS[bare]) out = { lat: TW_COORDS[bare][0], lon: TW_COORDS[bare][1], name: key };
  // 名單外地名才打 geocoding（臺/台異體、加市後綴各試一次）
  for (const variant of out ? [] : [key, key.replace(/台/g, "臺"), bare + "市", bare.replace(/台/g, "臺") + "市"]) {
    try {
      const resp = await fetch("https://geocoding-api.open-meteo.com/v1/search?name=" +
        encodeURIComponent(variant) + "&count=1&language=zh&countryCode=TW&format=json",
        { signal: AbortSignal.timeout(6000) });
      if (resp.ok) {
        const j = await resp.json();
        const r = j && j.results && j.results[0];
        if (r) { out = { lat: r.latitude, lon: r.longitude, name: key }; break; }
      }
    } catch {}
  }
  geoCache.set(key, out);
  return out;
}
function dayPlaceName(act, dayIdx) {
  const texts = dayRawTexts(act);
  const text = s(texts[dayIdx]);
  let best = "", bestPos = -1;
  for (const p of TW_PLACES) {
    const pos = text.lastIndexOf(p);
    if (pos > bestPos) { bestPos = pos; best = p; }
  }
  if (best) return best;
  return s(act.area).replace(/[市縣]$/, "").trim() || s(act.area).trim();
}
async function dailyWeatherAt(geo, date) {
  try {
    const resp = await fetch("https://api.open-meteo.com/v1/forecast?latitude=" + geo.lat +
      "&longitude=" + geo.lon +
      "&daily=weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,wind_gusts_10m_max,uv_index_max" +
      "&timezone=Asia%2FTaipei&start_date=" + date + "&end_date=" + date,
      { signal: AbortSignal.timeout(6000) });
    if (!resp.ok) return null;
    const j = await resp.json();
    const dly = j && j.daily;
    if (!dly || !dly.time || dly.time[0] !== date) return null;
    const num = (v, dec) => v == null || isNaN(v) ? null : Math.round(v * 10 ** (dec || 0)) / 10 ** (dec || 0);
    return { code: dly.weather_code[0],
      tmax: num(dly.temperature_2m_max[0]), tmin: num(dly.temperature_2m_min[0]),
      feelMax: num((dly.apparent_temperature_max || [])[0]),
      feelMin: num((dly.apparent_temperature_min || [])[0]),
      rain: (dly.precipitation_probability_max || [])[0],
      precip: num((dly.precipitation_sum || [])[0], 1),
      wind: num((dly.wind_speed_10m_max || [])[0]),
      gust: num((dly.wind_gusts_10m_max || [])[0]),
      uv: num((dly.uv_index_max || [])[0], 1) };
  } catch { return null; }
}
async function activityWeather(act, opts) {
  const start = s(act.event_date).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return { error: "此活動尚未設定日期，無法查天氣。" };
  const days = Math.min(10, Math.max(1, activityDayCount(act) || 1));
  const today = todayTaipei();
  const horizon = new Date(Date.parse(today) + 15 * 86400000).toISOString().slice(0, 10);
  if (start > horizon) return { error: `活動 ${start} 還太遠，天氣預報約出發前 15 天才開放，出發前再打 /天氣。` };
  // 逐日平行查詢（v209）：串行 4 天外部 API 拖慢 webhook，LINE 逾時斷線會取消處理導致無回覆
  const rows = await Promise.all(Array.from({ length: days }, async (_, i) => {
    const date = new Date(Date.parse(start) + i * 86400000).toISOString().slice(0, 10);
    const place = dayPlaceName(act, i);
    const geo = place ? await geocodePlace(place) : null;
    const w = geo && date <= horizon ? await dailyWeatherAt(geo, date) : null;
    return { date, place: place || s(act.area), w };
  }));
  // 回程台北天氣（最後一天）：衣物建議頁評估下車溫差
  let taipei = null;
  if (opts && opts.taipei && rows.length) {
    const last = rows[rows.length - 1];
    const w = last.date <= horizon
      ? await dailyWeatherAt({ lat: TW_COORDS["台北"][0], lon: TW_COORDS["台北"][1] }, last.date) : null;
    taipei = { date: last.date, place: "台北", w };
  }
  return { rows, taipei };
}
function queryTimeTaipei(at, cached, permanent) {
  const parts = new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
    .formatToParts(at ? new Date(at) : new Date()).reduce((o, x) => (o[x.type] = x.value, o), {});
  const label = permanent && cached ? "留底結果（日出日落不太會變，不重查）・查詢時間"
    : cached ? "上次查詢時間（4 小時內顯示留底結果）" : "查詢時間";
  return `${label}：${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}（台北）`;
}
function queryTimeFooterText(at, cached, permanent) {
  return { type: "text", text: queryTimeTaipei(at, cached, permanent), size: "xs", color: "#94A3B8", align: "center", margin: "sm", wrap: true };
}
// /天氣 /潮汐 /拍星空：每活動每指令 4 小時冷卻，冷卻內回留底結果
const QUERY_COOLDOWN_MS = 4 * 3600000;
const QUERY_QUICK_REPLY = { items: ["/天氣","/潮汐","/拍星空","/日出","/日落"].map((c) => ({
  type: "action", action: { type: "message", label: c, text: c } })) };
// 拍星空處理中/結果卡 quick reply：/查星空 取回留底結果
const GALAXY_QUICK_REPLY = { items: ["/查星空","/天氣","/潮汐","/拍星空","/日出","/日落"].map((c) => ({
  type: "action", action: { type: "message", label: c, text: c } })) };
async function queryCacheGet(env, actId, cmd, opts) {
  try {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS query_result_cache
      (activity_id TEXT, cmd TEXT, result TEXT, created_at TEXT, PRIMARY KEY(activity_id,cmd))`).run();
    const hit = await env.DB.prepare("SELECT * FROM query_result_cache WHERE activity_id=? AND cmd=?")
      .bind(actId, cmd).first();
    const permanent = !!(opts && opts.permanent);
    if (hit && hit.result && (permanent || Date.now() - Date.parse(hit.created_at) < QUERY_COOLDOWN_MS))
      return { data: JSON.parse(hit.result), at: hit.created_at, cached: true, permanent };
  } catch (e) { console.log("query cache read failed", String(e && e.message || e)); }
  return null;
}
async function queryCachePut(env, actId, cmd, data) {
  const at = new Date().toISOString();
  try {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS query_result_cache
      (activity_id TEXT, cmd TEXT, result TEXT, created_at TEXT, PRIMARY KEY(activity_id,cmd))`).run();
    await env.DB.prepare("INSERT OR REPLACE INTO query_result_cache (activity_id,cmd,result,created_at) VALUES (?,?,?,?)")
      .bind(actId, cmd, JSON.stringify(data), at).run();
  } catch {}
  return at;
}
// Flex 縮排對齊（v221 Chuan 問）：字首 emoji 拆成 baseline box 兩欄，
// emoji 欄 flex:0、文字欄 flex:1 wrap，換行後文字對齊 emoji 之後的起點（懸掛縮排）。
function emojiIndentLine(line, style) {
  const st = style || {};
  const m = String(line == null ? "" : line).match(
    /^(\p{Extended_Pictographic}(?:\uFE0F)?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F)?)*)\s+([\s\S]+)$/u);
  if (!m) return { type: "text", text: String(line == null ? "" : line), wrap: true, ...st };
  return { type: "box", layout: "baseline", spacing: "sm",
    ...(st.margin ? { margin: st.margin } : {}),
    contents: [
      { type: "text", text: m[1], flex: 0, size: st.size || "sm",
        ...(st.weight ? { weight: st.weight } : {}) },
      { type: "text", text: m[2], flex: 1, wrap: true, ...st, margin: undefined },
    ] };
}
// 多頁 Flex 附加頁共用卡（天氣衣物/海象/日落月出等）
function queryPageBubble(env, act, meta, page) {
  return { type: "bubble", body: { type: "box", layout: "vertical", paddingAll: "0px", contents: [
    { type: "box", layout: "vertical", backgroundColor: "#17233D", paddingAll: "16px", contents: [
      { type: "box", layout: "horizontal", contents: [
        { type: "text", text: page.title, weight: "bold", size: "lg", color: "#FFFFFF", wrap: true, flex: 1 },
        { type: "text", text: page.pageLabel || "", size: "sm", color: "#BECDE6", align: "end", flex: 0 },
      ] },
      { type: "text", text: page.subtitle || "", size: "sm", color: "#BECDE6", wrap: true, margin: "sm" },
    ] },
    { type: "box", layout: "vertical", spacing: "sm", paddingAll: "16px", contents:
      page.sections.flatMap((sec) => [
        emojiIndentLine(sec.heading, { weight: "bold", size: "md", color: "#17233D", margin: "md" }),
        ...sec.lines.map((line) => emojiIndentLine(line, { size: "sm", color: "#334155" })),
      ]) },
  ] },
  footer: { type: "box", layout: "vertical", contents: [
    queryTimeFooterText(meta && meta.at, meta && meta.cached, meta && meta.permanent),
    { type: "button", style: "primary", color: "#17233D", height: "sm",
      action: { type: "uri", label: "查看活動",
        uri: liffUrl(env, `page=detail&id=${encodeURIComponent(act.id)}`) } },
  ] } };
}
function dateLabelZh(date) {
  const wk = ["日","一","二","三","四","五","六"];
  const d = new Date(Date.parse(date) + 8 * 3600000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${wk[d.getUTCDay()]}）`;
}
function dirZh(deg) {
  if (deg == null || isNaN(deg)) return "—";
  return ["北","東北","東","東南","南","西南","西","西北"][Math.round(((deg % 360) + 360) % 360 / 45) % 8] + "風";
}
function weatherFlexBubble(env, act, rows, meta, pageLabel) {
  const wk = ["日","一","二","三","四","五","六"];
  const dayNames = ["第一天","第二天","第三天","第四天","第五天","第六天","第七天","第八天","第九天","第十天"];
  const contents = [
    { type: "box", layout: "vertical", backgroundColor: "#17233D", paddingAll: "16px", contents: [
      { type: "text", text: `🌦️ ${tripNumberLabel(act)} 天氣`, weight: "bold", size: "lg", color: "#FFFFFF", wrap: true },
      { type: "text", text: ([s(act.area), s(act.date_text)].filter(Boolean).join("｜") || s(act.event_date).slice(0, 10)) + (pageLabel ? `・${pageLabel}` : ""),
        size: "sm", color: "#BECDE6", wrap: true },
    ] },
    { type: "box", layout: "vertical", spacing: "sm", paddingAll: "16px", contents: [
      { type: "text", text: (s(act.title) || act.id).slice(0, 60), weight: "bold", size: "md", wrap: true },
      ...rows.map((r, i) => {
        const d = new Date(Date.parse(r.date) + 8 * 3600000);
        const label = `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${wk[d.getUTCDay()]}）`;
        const cond = r.w ? (WMO_ZH[r.w.code] || ["🌡️", "—"]) : null;
        return { type: "box", layout: "horizontal", backgroundColor: "#F6F1E7",
          cornerRadius: "12px", paddingAll: "12px", margin: "sm", contents: [
          { type: "box", layout: "vertical", flex: 5, contents: [
            { type: "text", text: label, weight: "bold", size: "md", wrap: true },
            { type: "text", text: `${dayNames[i] || ""}・${r.place}`, size: "sm", color: "#64748B", wrap: true },
            { type: "text", text: cond ? `${cond[0]} ${cond[1]}` : "預報未開放",
              weight: "bold", size: "md", wrap: true },
          ] },
          { type: "box", layout: "vertical", flex: 4, contents: r.w ? [
            { type: "text", text: `${r.w.tmin}～${r.w.tmax}°C`, weight: "bold", size: "lg",
              color: "#2F7A72", align: "end", wrap: true },
            { type: "text", text: r.w.rain == null ? "降雨 —" : `降雨 ${r.w.rain}%`,
              size: "sm", align: "end", wrap: true,
              color: r.w.rain >= 50 ? "#BE3C28" : "#64748B" },
          ] : [
            { type: "text", text: "—", size: "lg", color: "#94A3B8", align: "end" },
          ] },
        ] };
      }),
      { type: "text", text: "資料：Open-Meteo・查詢當下預報，出發前再確認一次。",
        size: "xs", color: "#94A3B8", margin: "md", wrap: true },
    ] },
  ];
  return { type: "bubble", body: { type: "box", layout: "vertical", paddingAll: "0px", contents },
    footer: { type: "box", layout: "vertical", contents: [
      queryTimeFooterText(meta && meta.at, meta && meta.cached, meta && meta.permanent),
      { type: "button", style: "primary", color: "#17233D", height: "sm",
        action: { type: "uri", label: "查看活動",
          uri: liffUrl(env, `page=detail&id=${encodeURIComponent(act.id)}`) } },
    ] } };
}
function weatherText(act, rows) {
  const wk = ["日","一","二","三","四","五","六"];
  return `🌦️ ${tripNumberLabel(act)} 天氣｜${s(act.title) || act.id}\n` + rows.map((r) => {
    const d = new Date(Date.parse(r.date) + 8 * 3600000);
    const label = `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${wk[d.getUTCDay()]}）${r.place}`;
    if (!r.w) return `${label}：預報未開放`;
    const cond = WMO_ZH[r.w.code] || ["🌡️", "—"];
    return `${label}：${cond[0]} ${cond[1]} ${r.w.tmin}～${r.w.tmax}°C 降雨 ${r.w.rain == null ? "—" : r.w.rain + "%"}`;
  }).join("\n");
}
// /天氣第 2 頁衣物建議（含回程台北）＋第 3 頁打包/風險提醒（規則式，依預報數值）
function weatherAdviceSections(result) {
  const rows = (result.rows || []).filter((r) => r.w);
  const taipei = result.taipei;
  if (!rows.length) return [
    { heading: "🧥 衣物建議", lines: ["預報未開放，出發前 15 天內再打 /天氣 看衣物建議。"] },
    { heading: "🏠 回程台北", lines: ["預報未開放，暫無法評估回程溫差。"] }];
  const tmin = Math.min(...rows.map((r) => r.w.tmin));
  const tmax = Math.max(...rows.map((r) => r.w.tmax));
  const feelMin = Math.min(...rows.map((r) => r.w.feelMin == null ? r.w.tmin : r.w.feelMin));
  const rainMax = Math.max(...rows.map((r) => r.w.rain || 0));
  const gustMax = Math.max(...rows.map((r) => r.w.gust || 0));
  const uvMax = Math.max(...rows.map((r) => r.w.uv || 0));
  const range = Math.max(...rows.map((r) => r.w.tmax - r.w.tmin));
  const clothes = [`全程約 ${tmin}～${tmax}°C（體感最低約 ${feelMin}°C）。`];
  if (feelMin >= 26) clothes.push("短袖短褲為主，帶一件薄外套應付冷氣與車上低溫。");
  else if (feelMin >= 20) clothes.push("短袖＋薄長袖/薄外套，早晚加一件即可。");
  else if (feelMin >= 15) clothes.push("長袖＋防風外套，怕冷再加背心或發熱衣。");
  else if (feelMin >= 10) clothes.push("保暖外套＋長褲，內搭發熱衣，圍巾手套視怕冷程度。");
  else clothes.push("厚外套/羽絨＋發熱衣褲，帽子手套圍巾都帶。");
  if (range >= 8) clothes.push(`日夜溫差最大約 ${range}°C，洋蔥式穿搭方便穿脫。`);
  if (rainMax >= 50) clothes.push(`降雨機率最高 ${rainMax}%，防水外套、摺疊傘、鞋套或備用襪子必帶。`);
  else if (rainMax >= 30) clothes.push(`降雨機率最高 ${rainMax}%，摺疊傘放隨身包。`);
  if (gustMax >= 40) clothes.push(`陣風最大約 ${gustMax} km/h，防風外套，帽子選有繩或合頭的。`);
  if (uvMax >= 8) clothes.push(`UV 最高約 ${uvMax}（過量級），防曬乳、帽子、太陽眼鏡。`);
  else if (uvMax >= 6) clothes.push(`UV 最高約 ${uvMax}（高量級），記得防曬。`);
  const back = [];
  if (taipei && taipei.w) {
    const tw = taipei.w;
    const cond = WMO_ZH[tw.code] || ["🌡️", "—"];
    back.push(`${dateLabelZh(taipei.date)} 回程台北：${cond[0]} ${cond[1]} ${tw.tmin}～${tw.tmax}°C，降雨 ${tw.rain == null ? "—" : tw.rain + "%"}。`);
    const last = rows[rows.length - 1];
    const diff = tw.tmin - last.w.tmin;
    if (diff <= -3) back.push(`台北比${last.place}低溫冷約 ${-diff}°C，外套放隨身行李，下車前先穿上。`);
    else if (diff >= 3) back.push(`台北比${last.place}暖約 ${diff}°C，回程可少穿一件，厚外套收行李箱即可。`);
    else back.push(`與${last.place}溫差不大，照當天穿著回台北即可。`);
    if ((tw.rain || 0) >= 50) back.push("台北回程降雨機率偏高，傘放隨身、行李防水罩先套好。");
  } else back.push("回程台北預報未開放，出發前再打 /天氣 確認溫差。");
  return [{ heading: "🧥 衣物建議", lines: clothes }, { heading: "🏠 回程台北天氣", lines: back }];
}
function weatherPackingSections(result) {
  const rows = (result.rows || []).filter((r) => r.w);
  if (!rows.length) return [{ heading: "🎒 打包提醒", lines: ["預報未開放，出發前再確認。"] }];
  const pick = (fn) => rows.reduce((a, r) => fn(r) > fn(a) ? r : a, rows[0]);
  const cold = rows.reduce((a, r) => r.w.tmin < a.w.tmin ? r : a, rows[0]);
  const wet = pick((r) => r.w.rain || 0), windy = pick((r) => r.w.gust || 0), sunny = pick((r) => r.w.uv || 0);
  const lines = [
    `最冷：${dateLabelZh(cold.date)} ${cold.place} ${cold.w.tmin}°C，保暖衣物排那天穿。`,
    `最濕：${dateLabelZh(wet.date)} ${wet.place} 降雨 ${wet.w.rain == null ? "—" : wet.w.rain + "%"}${wet.w.precip ? `、雨量約 ${wet.w.precip}mm` : ""}，雨具那天放隨身。`,
  ];
  if ((windy.w.gust || 0) >= 30) lines.push(`風最大：${dateLabelZh(windy.date)} ${windy.place} 陣風約 ${windy.w.gust} km/h，海邊/山上拍照注意帽子與腳架。`);
  if ((sunny.w.uv || 0) >= 6) lines.push(`最曬：${dateLabelZh(sunny.date)} ${sunny.place} UV 約 ${sunny.w.uv}，防曬補擦。`);
  const pack = ["證件、充電線、行動電源、常用藥"];
  if (Math.max(...rows.map((r) => r.w.rain || 0)) >= 30) pack.push("摺疊傘、防水袋（手機/相機）");
  if (Math.min(...rows.map((r) => r.w.tmin)) <= 15) pack.push("暖暖包、圍巾手套");
  if (Math.max(...rows.map((r) => r.w.uv || 0)) >= 6) pack.push("防曬乳、帽子、太陽眼鏡");
  pack.push("備用衣物一套放隨身（淋濕/弄髒可換）");
  return [{ heading: "📌 逐日重點", lines },
    { heading: "🎒 打包清單建議", lines: [pack.join("、") + "。", "預報會變，出發前一天再打 /天氣 對一次。"] }];
}
function weatherFlexCarousel(env, act, result, meta) {
  const bubbles = [
    weatherFlexBubble(env, act, result.rows, meta, "1/3"),
    queryPageBubble(env, act, meta, { title: `🧥 ${tripNumberLabel(act)} 衣物建議`, pageLabel: "2/3",
      subtitle: "依活動期間預報＋回程台北評估", sections: weatherAdviceSections(result) }),
    queryPageBubble(env, act, meta, { title: `🎒 ${tripNumberLabel(act)} 打包提醒`, pageLabel: "3/3",
      subtitle: "逐日重點與打包清單建議", sections: weatherPackingSections(result) }),
  ];
  return { type: "carousel", contents: bubbles };
}
function weatherAdviceText(result) {
  return [...weatherAdviceSections(result), ...weatherPackingSections(result)]
    .map((sec) => sec.heading + "\n" + sec.lines.join("\n")).join("\n");
}
// /潮汐（v205）：綁定活動逐日地點潮汐。Open-Meteo Marine 免費 API
// hourly sea_level_height_msl（相對平均海平面潮高 m），逐時取極值＋拋物線內插
// 推滿潮/乾潮時間與潮高。近海估算，卡上註明對照氣象署。
async function activityTide(act) {
  const start = s(act.event_date).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return { error: "此活動尚未設定日期，無法查潮汐。" };
  const days = Math.min(10, Math.max(1, activityDayCount(act) || 1));
  const rows = await Promise.all(Array.from({ length: days }, async (_, i) => {
    const date = new Date(Date.parse(start) + i * 86400000).toISOString().slice(0, 10);
    const place = dayPlaceName(act, i);
    const geo = place ? await geocodePlace(place) : null;
    let tides = null, sea = null;
    if (geo) {
      try {
        const d0 = new Date(Date.parse(date) - 86400000).toISOString().slice(0, 10);
        const d1 = new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);
        const [resp, windResp] = await Promise.all([
          fetch("https://marine-api.open-meteo.com/v1/marine?latitude=" + geo.lat +
            "&longitude=" + geo.lon + "&hourly=sea_level_height_msl,wave_height,wave_direction,wave_period" +
            "&timezone=Asia%2FTaipei&start_date=" + d0 + "&end_date=" + d1,
            { signal: AbortSignal.timeout(6000) }),
          fetch("https://api.open-meteo.com/v1/forecast?latitude=" + geo.lat +
            "&longitude=" + geo.lon +
            "&daily=wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant" +
            "&timezone=Asia%2FTaipei&start_date=" + date + "&end_date=" + date,
            { signal: AbortSignal.timeout(6000) }).catch(() => null),
        ]);
        if (resp.ok) {
          const j = await resp.json();
          const times = (j.hourly && j.hourly.time) || [];
          const vals = (j.hourly && j.hourly.sea_level_height_msl) || [];
          tides = [];
          for (let k = 1; k < vals.length - 1; k++) {
            if (vals[k] == null || vals[k - 1] == null || vals[k + 1] == null) continue;
            const isHigh = vals[k] >= vals[k - 1] && vals[k] > vals[k + 1];
            const isLow = vals[k] <= vals[k - 1] && vals[k] < vals[k + 1];
            if (!isHigh && !isLow) continue;
            if (!String(times[k]).startsWith(date)) continue;
            // 拋物線內插極值時刻（小時偏移）與潮高
            const denom = vals[k - 1] - 2 * vals[k] + vals[k + 1];
            const off = denom ? 0.5 * (vals[k - 1] - vals[k + 1]) / denom : 0;
            const mins = Math.round((Number(String(times[k]).slice(11, 13)) + off) * 60);
            const hh = String(Math.floor(((mins % 1440) + 1440) % 1440 / 60)).padStart(2, "0");
            const mm = String(((mins % 60) + 60) % 60).padStart(2, "0");
            const hgt = vals[k] - 0.25 * (vals[k - 1] - vals[k + 1]) * off;
            tides.push({ type: isHigh ? "滿潮" : "乾潮", time: `${hh}:${mm}`,
              height: Math.round(hgt * 100) / 100 });
          }
          // 海象：當日最大浪高與其浪向/週期
          const waves = (j.hourly && j.hourly.wave_height) || [];
          const waveDirs = (j.hourly && j.hourly.wave_direction) || [];
          const wavePeriods = (j.hourly && j.hourly.wave_period) || [];
          let bestK = -1;
          waves.forEach((v, k) => {
            if (v != null && String(times[k]).startsWith(date) && (bestK < 0 || v > waves[bestK])) bestK = k;
          });
          if (bestK >= 0) sea = { waveMax: Math.round(waves[bestK] * 10) / 10,
            waveDir: waveDirs[bestK], wavePeriod: wavePeriods[bestK] == null ? null : Math.round(wavePeriods[bestK]) };
        }
        if (windResp && windResp.ok) {
          const wj = await windResp.json();
          const dly = wj && wj.daily;
          if (dly && dly.time && dly.time[0] === date) {
            sea = Object.assign(sea || {}, {
              windMax: dly.wind_speed_10m_max[0] == null ? null : Math.round(dly.wind_speed_10m_max[0]),
              gustMax: dly.wind_gusts_10m_max[0] == null ? null : Math.round(dly.wind_gusts_10m_max[0]),
              windDir: dly.wind_direction_10m_dominant[0] });
          }
        }
      } catch {}
    }
    return { date, place: place || s(act.area), tides, sea };
  }));
  return { rows };
}
function tideFlexBubble(env, act, rows, meta, pageLabel) {
  const wk = ["日","一","二","三","四","五","六"];
  const dayNames = ["第一天","第二天","第三天","第四天","第五天","第六天","第七天","第八天","第九天","第十天"];
  const contents = [
    { type: "box", layout: "vertical", backgroundColor: "#17233D", paddingAll: "16px", contents: [
      { type: "text", text: `🌊 ${tripNumberLabel(act)} 潮汐`, weight: "bold", size: "lg", color: "#FFFFFF", wrap: true },
      { type: "text", text: ([s(act.area), s(act.date_text)].filter(Boolean).join("｜") || s(act.event_date).slice(0, 10)) + (pageLabel ? `・${pageLabel}` : ""),
        size: "sm", color: "#BECDE6", wrap: true },
    ] },
    { type: "box", layout: "vertical", spacing: "sm", paddingAll: "16px", contents: [
      { type: "text", text: (s(act.title) || act.id).slice(0, 60), weight: "bold", size: "md", wrap: true },
      ...rows.map((r, i) => {
        const d = new Date(Date.parse(r.date) + 8 * 3600000);
        const label = `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${wk[d.getUTCDay()]}）`;
        return { type: "box", layout: "vertical", backgroundColor: "#F6F1E7",
          cornerRadius: "12px", paddingAll: "12px", margin: "sm", contents: [
          { type: "box", layout: "horizontal", contents: [
            { type: "text", text: label, weight: "bold", size: "md", wrap: true, flex: 3 },
            { type: "text", text: `${dayNames[i] || ""}・${r.place}`, size: "sm",
              color: "#64748B", align: "end", wrap: true, flex: 4 },
          ] },
          ...(r.tides && r.tides.length ? r.tides.map((td) => ({
            type: "text", wrap: true, size: "md", margin: "xs",
            color: td.type === "滿潮" ? "#2F7A72" : "#BE3C28",
            text: `${td.type} ${td.time}（${td.height.toFixed(2)}m）` }))
            : [{ type: "text", text: "潮汐資料未開放", size: "md", color: "#94A3B8", margin: "xs", wrap: true }]),
        ] };
      }),
      { type: "text", text: "近海估算值（Open-Meteo），趕海/玩水請再對照中央氣象署潮汐預報。",
        size: "xs", color: "#94A3B8", margin: "md", wrap: true },
    ] },
  ];
  return { type: "bubble", body: { type: "box", layout: "vertical", paddingAll: "0px", contents },
    footer: { type: "box", layout: "vertical", contents: [
      queryTimeFooterText(meta && meta.at, meta && meta.cached, meta && meta.permanent),
      { type: "button", style: "primary", color: "#17233D", height: "sm",
        action: { type: "uri", label: "查看活動",
          uri: liffUrl(env, `page=detail&id=${encodeURIComponent(act.id)}`) } },
    ] } };
}
function tideText(act, rows) {
  const wk = ["日","一","二","三","四","五","六"];
  return `🌊 ${tripNumberLabel(act)} 潮汐｜${s(act.title) || act.id}\n` + rows.map((r) => {
    const d = new Date(Date.parse(r.date) + 8 * 3600000);
    const label = `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${wk[d.getUTCDay()]}）${r.place}`;
    if (!r.tides || !r.tides.length) return `${label}：潮汐資料未開放`;
    return `${label}：` + r.tides.map((td) => `${td.type} ${td.time}（${td.height.toFixed(2)}m）`).join("、");
  }).join("\n") + "\n近海估算值，趕海/玩水請對照中央氣象署。";
}
// /潮汐 /海象第 2 頁：浪高風向＋搭船去回程注意事項
function seaLevelZh(sea) {
  if (!sea || sea.waveMax == null) return "資料未開放";
  if (sea.waveMax < 1) return "海象平穩";
  if (sea.waveMax < 1.5) return "浪稍大，易暈船者先吃暈船藥";
  if (sea.waveMax < 2.5) return "風浪大，船身搖晃明顯";
  return "浪高偏大，有停航風險，以船公司公告為準";
}
function seaSections(result) {
  const rows = result.rows || [];
  const lines = rows.map((r) => {
    if (!r.sea || (r.sea.waveMax == null && r.sea.windMax == null))
      return `${dateLabelZh(r.date)} ${r.place}：海象資料未開放`;
    const parts = [];
    if (r.sea.waveMax != null) parts.push(`浪高最大約 ${r.sea.waveMax}m（${dirZh(r.sea.waveDir).replace("風", "浪")}${r.sea.wavePeriod ? `、週期約 ${r.sea.wavePeriod} 秒` : ""}）`);
    if (r.sea.windMax != null) parts.push(`${dirZh(r.sea.windDir)} 最大約 ${r.sea.windMax} km/h${r.sea.gustMax ? `、陣風 ${r.sea.gustMax}` : ""}`);
    return `${dateLabelZh(r.date)} ${r.place}：${parts.join("；")}・${seaLevelZh(r.sea)}`;
  });
  const first = rows[0], last = rows[rows.length - 1];
  const boat = [];
  if (first) boat.push(`去程（${dateLabelZh(first.date)} ${first.place}）：${seaLevelZh(first.sea)}${first.sea && first.sea.waveMax != null ? `，浪高約 ${first.sea.waveMax}m` : ""}。`);
  if (last && last !== first) boat.push(`回程（${dateLabelZh(last.date)} ${last.place}）：${seaLevelZh(last.sea)}${last.sea && last.sea.waveMax != null ? `，浪高約 ${last.sea.waveMax}m` : ""}。`);
  boat.push("暈船藥出發前 30～60 分鐘吃，搭船前吃清淡、不要空腹也不要太飽。");
  boat.push("坐船身中段、靠窗看地平線較不暈；手機相機放防水袋，行李套防水罩。");
  boat.push("提早到碼頭確認班次與登船口；回程接駁預留彈性，停航/延誤以船公司公告為準。");
  return [{ heading: "🌊 浪高與風向", lines }, { heading: "⛴️ 搭船去回程注意事項", lines: boat }];
}
function tideFlexCarousel(env, act, result, meta) {
  return { type: "carousel", contents: [
    tideFlexBubble(env, act, result.rows, meta, "1/2"),
    queryPageBubble(env, act, meta, { title: `🌊 ${tripNumberLabel(act)} 海象`, pageLabel: "2/2",
      subtitle: "浪高・風向・搭船去回程（近海估算）", sections: seaSections(result) }),
  ] };
}
function seaText(result) {
  return seaSections(result).map((sec) => sec.heading + "\n" + sec.lines.join("\n")).join("\n");
}
// /拍銀河（v205）：Chuan 描述詞模板帶行程+天氣，Gemini 評估銀河星空可行性。
// 額度：用緩衝額度，每日上限 20 次（feature=galaxy 記 ai_request_log）；
// 同活動結果留底 4 小時，重複打不燒額度。模型 Flash-Lite（免費約500/日）。
const GALAXY_DAILY_LIMIT = 20;
function moonPhaseInfo(dateStr) {
  const synodic = 29.53058867;
  const known = Date.UTC(2000, 0, 6, 18, 14); // 已知新月
  const age = (((Date.parse(dateStr) - known) / 86400000) % synodic + synodic) % synodic;
  const illum = Math.round((1 - Math.cos(2 * Math.PI * age / synodic)) / 2 * 100);
  const names = [[1.8,"新月"],[5.5,"眉月"],[9.2,"上弦月"],[12.9,"盈凸月"],[16.6,"滿月"],
    [20.3,"虧凸月"],[24,"下弦月"],[27.7,"殘月"],[99,"新月"]];
  const name = names.find(([lim]) => age < lim)[1];
  return `月齡 ${age.toFixed(1)} 天・${name}・照亮約 ${illum}%`;
}
// 日落/月出/月落（低精度天文公式估算，誤差約數分鐘）：逐日地點座標掃描高度角過零
function sunMoonAlt(dateMs, lat, lon) {
  const rad = Math.PI / 180;
  const d = dateMs / 86400000 - 10957.5; // 自 J2000.0 起天數（近似）
  const norm = (x) => ((x % 360) + 360) % 360;
  // 太陽黃經與赤經赤緯
  const L = norm(280.460 + 0.9856474 * d), g = norm(357.528 + 0.9856003 * d) * rad;
  const lambdaS = norm(L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad;
  const eps = 23.439 * rad;
  const raS = Math.atan2(Math.cos(eps) * Math.sin(lambdaS), Math.cos(lambdaS));
  const decS = Math.asin(Math.sin(eps) * Math.sin(lambdaS));
  // 月球黃經黃緯（主要項）
  const Lm = norm(218.316 + 13.176396 * d), Mm = norm(134.963 + 13.064993 * d) * rad;
  const F = norm(93.272 + 13.229350 * d) * rad;
  const lambdaM = norm(Lm + 6.289 * Math.sin(Mm)) * rad;
  const betaM = 5.128 * Math.sin(F) * rad;
  const raM = Math.atan2(Math.sin(lambdaM) * Math.cos(eps) - Math.tan(betaM) * Math.sin(eps), Math.cos(lambdaM));
  const decM = Math.asin(Math.sin(betaM) * Math.cos(eps) + Math.cos(betaM) * Math.sin(eps) * Math.sin(lambdaM));
  // 格林威治恆星時（度）
  const gmst = norm(280.46061837 + 360.98564736629 * d);
  const alt = (ra, dec) => {
    const ha = norm(gmst + lon - ra / rad) * rad;
    return Math.asin(Math.sin(dec) * Math.sin(lat * rad) +
      Math.cos(dec) * Math.cos(lat * rad) * Math.cos(ha)) / rad;
  };
  // 太陽方位角（正北 0°、順時針）
  const haS = norm(gmst + lon - raS / rad) * rad;
  const sunAz = norm(Math.atan2(Math.sin(haS),
    Math.cos(haS) * Math.sin(lat * rad) - Math.tan(decS) * Math.cos(lat * rad)) / rad + 180);
  return { sun: alt(raS, decS), moon: alt(raM, decM), sunAz };
}
function astroTimesForDay(date, lat, lon) {
  const startMs = Date.parse(date + "T00:00:00+08:00");
  const step = 10 * 60000;
  const fmt = (ms) => new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei",
    hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms));
  const out = { sunrise: null, sunset: null, dawn: null, dusk: null,
    sunriseAz: null, sunsetAz: null, moonrise: null, moonset: null };
  let prev = sunMoonAlt(startMs, lat, lon);
  for (let t = startMs + step; t <= startMs + 86400000; t += step) {
    const cur = sunMoonAlt(t, lat, lon);
    const cross = (a, b, level) => t - step + step * (level - a) / (b - a);
    if (!out.dawn && prev.sun <= -6 && cur.sun > -6) out.dawn = fmt(cross(prev.sun, cur.sun, -6));
    if (!out.sunrise && prev.sun <= -0.833 && cur.sun > -0.833) {
      out.sunrise = fmt(cross(prev.sun, cur.sun, -0.833));
      out.sunriseAz = Math.round(prev.sunAz + (cur.sunAz - prev.sunAz) *
        (-0.833 - prev.sun) / (cur.sun - prev.sun));
    }
    if (!out.sunset && prev.sun > -0.833 && cur.sun <= -0.833) {
      out.sunset = fmt(cross(prev.sun, cur.sun, -0.833));
      out.sunsetAz = Math.round(prev.sunAz + (cur.sunAz - prev.sunAz) *
        (-0.833 - prev.sun) / (cur.sun - prev.sun));
    }
    if (!out.dusk && prev.sun > -6 && cur.sun <= -6) out.dusk = fmt(cross(prev.sun, cur.sun, -6));
    if (!out.moonrise && prev.moon <= 0.125 && cur.moon > 0.125) out.moonrise = fmt(cross(prev.moon, cur.moon, 0.125));
    if (!out.moonset && prev.moon > 0.125 && cur.moon <= 0.125) out.moonset = fmt(cross(prev.moon, cur.moon, 0.125));
    prev = cur;
  }
  return out;
}
async function activityAstro(act) {
  const start = s(act.event_date).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return [];
  const days = Math.min(10, Math.max(1, activityDayCount(act) || 1));
  return Promise.all(Array.from({ length: days }, async (_, i) => {
    const date = new Date(Date.parse(start) + i * 86400000).toISOString().slice(0, 10);
    const place = dayPlaceName(act, i);
    const geo = place ? await geocodePlace(place) : null;
    const times = geo ? astroTimesForDay(date, geo.lat, geo.lon) : null;
    return { date, place: place || s(act.area), times, phase: moonPhaseInfo(date) };
  }));
}
function astroSections(astro) {
  const lines = (astro || []).map((r) => r.times
    ? `${dateLabelZh(r.date)} ${r.place}：日落 ${r.times.sunset || "—"}・月出 ${r.times.moonrise || "—"}・月落 ${r.times.moonset || "—"}（${r.phase}）`
    : `${dateLabelZh(r.date)} ${r.place}：座標不明，無法估算`);
  lines.push("天全黑約在日落後 1 小時；月出前或月落後天空較暗，銀河較清楚。");
  lines.push("時間為公式估算（誤差約數分鐘），實際以中央氣象署天文資料為準。");
  return [{ heading: "🌇 日落・月出・月落", lines }];
}
async function nightCloudAvg(place, date) {
  const geo = place ? await geocodePlace(place) : null;
  if (!geo) return null;
  try {
    const next = new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);
    const resp = await fetch("https://api.open-meteo.com/v1/forecast?latitude=" + geo.lat +
      "&longitude=" + geo.lon + "&hourly=cloud_cover&timezone=Asia%2FTaipei" +
      "&start_date=" + date + "&end_date=" + next, { signal: AbortSignal.timeout(6000) });
    if (!resp.ok) return null;
    const j = await resp.json();
    const times = (j.hourly && j.hourly.time) || [];
    const vals = (j.hourly && j.hourly.cloud_cover) || [];
    const picked = [];
    times.forEach((tm, k) => {
      const hr = Number(String(tm).slice(11, 13));
      const onDate = String(tm).startsWith(date);
      if ((onDate && hr >= 18) || (!onDate && hr < 5)) {
        if (vals[k] != null) picked.push(vals[k]);
      }
    });
    if (!picked.length) return null;
    return Math.round(picked.reduce((a, b) => a + b, 0) / picked.length);
  } catch { return null; }
}
async function galaxyPrompt(env, act) {
  const raw = s(act.original_text).trim();
  const dayTexts = dayRawTexts(act).map((x) => s(x).trim()).filter(Boolean);
  const itinerary = (raw || dayTexts.map((x, i) => `第${i + 1}天：${x}`).join("\n") ||
    s(act.itinerary) || s(act.title)).slice(0, 6000);
  let weatherData = "";
  const w = await activityWeather(act).catch(() => null);
  if (w && w.rows) {
    const lines = await Promise.all(w.rows.map(async (r) => {
      const cond = r.w ? (WMO_ZH[r.w.code] || ["", "—"])[1] : "預報未開放";
      const cloud = await nightCloudAvg(r.place, r.date);
      return `${r.date} ${r.place}：${cond}` +
        (r.w ? ` ${r.w.tmin}～${r.w.tmax}°C 降雨${r.w.rain == null ? "—" : r.w.rain + "%"}` : "") +
        (cloud == null ? "" : ` 夜間(18-05時)平均雲量約${cloud}%`) +
        `；${moonPhaseInfo(r.date)}`;
    }));
    weatherData = lines.join("\n");
  }
  const template = `請根據以下從資料庫讀取的行程資料，評估這趟旅程拍攝銀河與星空的可行性：

【行程資料】
{{ITINERARY_DATA}}

（選填：若後端有額外抓取即時氣象 API，可附在下方；若無請留空）
【參考天氣預報】
{{WEATHER_DATA}}

請依照系統指示，輸出：
1. 整體可行性結論（含最大優勢與最大限制）
2. 拍銀河各項條件評估表（請直接分析行程內的景點）
3. 實務建議與拍攝對策（列出最有機會的時段與點位）

【多頁 Flex 分頁格式】
結果會做成多頁 Flex carousel（一頁一張卡），請你自己分頁回傳，不要回一整段讓系統切：
- 恰好 4 頁，每頁文字量要相當：每頁約 220～320 字，任兩頁字數差距不超過 20%，不要一頁很長、一頁只有幾行。
- 內容依序涵蓋上面 1→2→3：結論放第 1 頁、條件評估可跨頁（太長就拆到下一頁，不要擠在同一頁）、實務建議放最後一頁。
- 每頁給一個短標題（title）和 5～8 條條列（lines，每條一句話、不要 markdown 表格）。
- 只輸出 JSON，不要 markdown、不要任何說明文字，格式：
{"pages":[{"title":"整體可行性結論","lines":["條列一","條列二"]}]}`;
  return template.replace("{{ITINERARY_DATA}}", itinerary)
    .replace("{{WEATHER_DATA}}", weatherData || "（無）");
}
// AI 依多頁 Flex 分頁回傳 {"pages":[{title,lines}]}；解析失敗（舊快取純文字）回 null 走舊分段
function parseGalaxyPages(text) {
  try {
    const clean = s(text).replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
    const j = JSON.parse(clean);
    const pages = (Array.isArray(j.pages) ? j.pages : []).map((p) => ({
      title: s(p && p.title).replace(/\*\*/g, "").slice(0, 40) || "拍星空評估",
      lines: (Array.isArray(p && p.lines) ? p.lines : [s(p && p.text)])
        .map((x) => s(x).replace(/^#+\s*/, "").replace(/\*\*/g, "").trim().slice(0, 300))
        .filter(Boolean),
    })).filter((p) => p.lines.length);
    if (pages.length >= 2) return pages.slice(0, 10);
  } catch {}
  return null;
}
function galaxyResultText(result) {
  if (result.pages) return result.pages.map((p) => p.title + "\n" + p.lines.join("\n")).join("\n\n");
  return s(result.text);
}
async function geminiGalaxy(env, act, bypassCooldown) {
  // 留底 4 小時；/測試 模式（bypassCooldown）不受冷卻限制、每次重查
  if (!bypassCooldown) try {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS galaxy_cache
      (activity_id TEXT PRIMARY KEY, result TEXT, created_at TEXT)`).run();
    const hit = await env.DB.prepare("SELECT * FROM galaxy_cache WHERE activity_id=?")
      .bind(act.id).first();
    if (hit && hit.result && Date.now() - Date.parse(hit.created_at) < QUERY_COOLDOWN_MS)
      return { text: hit.result, pages: parseGalaxyPages(hit.result), cached: true, at: hit.created_at };
  } catch (e) { console.log("galaxy cache read failed", String(e && e.message || e)); }
  const apiKey = geminiPhotoKey(env);
  if (!apiKey.key) throw new ApiError(503, "AI 評估尚未啟用（未設定 GEMINI_API_KEY）");
  if (await aiQuotaUsed(env, ["galaxy"]) >= GALAXY_DAILY_LIMIT)
    throw new ApiError(429, `今日拍銀河 AI 評估額度 ${GALAXY_DAILY_LIMIT} 次已用完（台北16:00重置），請明天再打 /拍星空`);
  const prompt = await galaxyPrompt(env, act);
  const parts = [{ text: prompt }];
  const model = env.GEMINI_MODEL || "gemini-3.1-flash-lite";
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 45000);
  const startedAt = Date.now();
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST", signal: ctrl.signal,
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey.key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: "你是台灣星空攝影顧問。用繁體中文，只輸出 JSON {\"pages\":[{\"title\":\"...\",\"lines\":[\"...\"]}]}，不要 markdown、不要說明文字。恰好 4 頁、每頁約 220～320 字且各頁字數相當（差距不超過 20%），內容依序涵蓋整體可行性結論、各項條件評估（條列代替評估表、可跨頁）、實務建議與拍攝對策。依行程景點分析光害、雲量、月相、銀河季節位置與住宿點移動可行性；天氣預報只供參考要註明。不要編造行程沒有的景點。" }] },
        contents: [{ parts }],
        generationConfig: { temperature: 0.4, maxOutputTokens: 2500, responseMimeType: "application/json" } }) });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      await logAiRequest(env, "galaxy", model, res.status === 429 ? "429" : "error",
        res.status, startedAt, parts, errText.slice(0, 160), apiKey.label);
      if (res.status === 429) throw new ApiError(429, "AI 免費額度用完（台北16:00重置），請稍後再打 /拍星空");
      throw new ApiError(502, "AI 評估失敗（HTTP " + res.status + "），請稍後再打 /拍星空");
    }
    await logAiRequest(env, "galaxy", model, "success", res.status, startedAt, parts, "", apiKey.label);
    const r = await res.json();
    const cand = (r.candidates || [])[0];
    const text = ((cand && cand.content && cand.content.parts) || [])
      .map((x) => x.text || "").join("").trim();
    if (!text) throw new ApiError(502, "AI 沒有回傳評估結果，請稍後再打 /拍星空");
    const at = new Date().toISOString();
    try {
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS galaxy_cache
        (activity_id TEXT PRIMARY KEY, result TEXT, created_at TEXT)`).run();
      await env.DB.prepare("INSERT OR REPLACE INTO galaxy_cache (activity_id,result,created_at) VALUES (?,?,?)")
        .bind(act.id, text, at).run();
    } catch {}
    return { text, pages: parseGalaxyPages(text), cached: false, at };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    console.error("galaxy gemini failed", String(e && e.stack || e));
    await logAiRequest(env, "galaxy", model, "error", 0, startedAt, parts,
      String(e && e.message || e), apiKey.label);
    throw new ApiError(502, "AI 評估失敗或逾時，請稍後再打 /拍星空");
  } finally { clearTimeout(timer); }
}

// /日出 /日落（v217）：逐日地點日出日落（天文公式）＋該時段雲量（Open-Meteo
// hourly cloud_cover，預報範圍內）＋依行程景點面東/面西/高山規則建議觀看地點。
// 兩指令共用同一份計算，永久留底 query_result_cache（v218，不重算；行程變才重算）。
const SUN_SPOTS = {
  // 面東（看日出）：東海岸/東北角
  "三仙台":["east","拱橋與礁岩剪影配太平洋日出，台灣經典日出點"],
  "成功":["east","成功漁港/海濱公園面太平洋"],
  "長濱":["east","金剛大道/長濱海邊面東無遮蔽"],
  "豐濱":["east","石梯坪/親不知子面太平洋"],
  "花蓮":["east","七星潭面太平洋，日出海面無遮蔽"],
  "台東":["east","海濱公園/富岡漁港面太平洋"],
  "知本":["east","知本海邊/太麻里方向面太平洋"],
  "太魯閣":["east","崇德海灘/清水斷崖面太平洋"],
  "瑞穗":["east","秀姑巒溪出海口方向面東"],
  "玉里":["east","玉長公路/安通方向看海岸山脈日出"],
  "池上":["east","大坡池/伯朗大道看海岸山脈日出與稻田晨霧"],
  "關山":["east","關山親水公園看海岸山脈日出"],
  "鹿野":["east","鹿野高台面東，順看熱氣球晨光"],
  "宜蘭":["east","外澳/烏石港面太平洋，龜山島剪影"],
  "礁溪":["east","往外澳海邊面太平洋"],
  "羅東":["east","冬山河出海口/利澤海邊面東"],
  "基隆":["east","外木山/潮境公園面東北海"],
  "九份":["east","基隆山/茶壺山面東看海（日落看山城燈火也佳）"],
  "金山":["east","獅頭山公園/燭台雙嶼面東北海"],
  // 面西（看日落）：西海岸/西南
  "淡水":["west","淡水河口/漁人碼頭經典日落"],
  "桃園":["west","永安漁港/竹圍漁港面台灣海峽"],
  "新竹":["west","南寮漁港/香山濕地面西"],
  "苗栗":["west","好望角/通霄海邊面西"],
  "台中":["west","高美濕地經典日落"],
  "彰化":["west","王功漁港面西"],
  "雲林":["west","箔子寮/三條崙海邊面西"],
  "嘉義":["west","市區西邊無遮蔽高處/河堤看夕照（布袋鹽田車程較遠，住市區不建議趕）"],
  "台南":["west","安平/七股鹽山/漁光島面西"],
  "高雄":["west","西子灣/旗津面西"],
  "屏東":["west","大鵬灣/東港海邊面西"],
  "墾丁":["west","關山夕照/白沙灣面西（南灣日出日落皆可）"],
  "澎湖":["west","西嶼漁翁島/山水沙灘面西"],
  "金門":["west","慈湖/建功嶼面西"],
  "馬祖":["west","芹壁/津沙面西（東莒燈塔日出亦佳）"],
  "連江":["west","芹壁/津沙面西"],
  // 高山/湖畔（日出日落皆宜）
  "阿里山":["both","祝山觀日平台經典日出，雲海機率高"],
  "合歡山":["both","武嶺/合歡主峰日出日落與雲海"],
  "清境":["both","清境農場面東看奇萊日出、面西看夕照"],
  "日月潭":["both","朝霧碼頭日出、玄光寺/慈恩塔日落"],
  "埔里":["both","虎頭山觀景台日出日落皆可"],
  "南投":["both","往日月潭/清境高處視野佳"],
};
function sunSpotKind(place) {
  const hit = SUN_SPOTS[place];
  return hit ? { kind: hit[0], tip: hit[1] } : null;
}
async function sunCloudAt(geo, date, hhmm) {
  if (!geo || !hhmm) return null;
  const today = todayTaipei();
  const horizon = new Date(Date.parse(today) + 15 * 86400000).toISOString().slice(0, 10);
  if (date > horizon || date < today) return null;
  try {
    const resp = await fetch("https://api.open-meteo.com/v1/forecast?latitude=" + geo.lat +
      "&longitude=" + geo.lon + "&hourly=cloud_cover,precipitation_probability" +
      "&timezone=Asia%2FTaipei&start_date=" + date + "&end_date=" + date,
      { signal: AbortSignal.timeout(6000) });
    if (!resp.ok) return null;
    const j = await resp.json();
    const times = (j.hourly && j.hourly.time) || [];
    const clouds = (j.hourly && j.hourly.cloud_cover) || [];
    const rains = (j.hourly && j.hourly.precipitation_probability) || [];
    const hr = Number(hhmm.slice(0, 2));
    // 取該時刻前後 1 小時平均雲量
    const picked = [], pickedRain = [];
    times.forEach((tm, k) => {
      const h = Number(String(tm).slice(11, 13));
      if (Math.abs(h - hr) <= 1 && clouds[k] != null) picked.push(clouds[k]);
      if (h === hr && rains[k] != null) pickedRain.push(rains[k]);
    });
    if (!picked.length) return null;
    return { cloud: Math.round(picked.reduce((a, b) => a + b, 0) / picked.length),
      rain: pickedRain.length ? pickedRain[0] : null };
  } catch { return null; }
}
// 住宿名稱萃取：逐日文字優先，其次原文依序出現的住宿（第N晚對應第N間）
function lodgingNames(act) {
  const src = [s(act.original_text), s(act.itinerary), ...(dayRawTexts(act) || [])].join("\n");
  const names = [];
  const re = /([\u4e00-\u9fffA-Za-z0-9・·\-]{2,20}?(?:快捷酒店|酒店|飯店|民宿|旅館|渡假村|度假村|青年旅舍|背包客棧))/g;
  let m;
  while ((m = re.exec(src))) {
    const name = m[1].replace(/^(入住|住宿|住|夜宿|晚餐後|後|到|抵達|前往)/, "");
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}
function lodgingNameForNight(act, nightIdx) {
  const texts = dayRawTexts(act);
  const dayText = s(texts[nightIdx]);
  const m = dayText.match(/([\u4e00-\u9fffA-Za-z0-9・·\-]{2,20}?(?:快捷酒店|酒店|飯店|民宿|旅館|渡假村|度假村|青年旅舍|背包客棧))/);
  if (m) return m[1].replace(/^(入住|住宿|住|夜宿|後|到|抵達|前往)/, "");
  return lodgingNames(act)[nightIdx] || "";
}
function departurePlaceName(act) {
  const text = s(dayRawTexts(act)[0]) + "\n" + s(act.original_text);
  let best = "", bestPos = Infinity;
  for (const pl of TW_PLACES) { const pos = text.indexOf(pl); if (pos >= 0 && pos < bestPos) { bestPos = pos; best = pl; } }
  return best || s(act.area).replace(/[市縣]$/, "").trim();
}
async function activitySun(act) {
  const start = s(act.event_date).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return { error: "此活動尚未設定日期，無法查日出日落。" };
  const days = Math.min(10, Math.max(1, activityDayCount(act) || 1));
  const rows = await Promise.all(Array.from({ length: days }, async (_, i) => {
    const date = new Date(Date.parse(start) + i * 86400000).toISOString().slice(0, 10);
    // 日出依前一晚住宿地（第一天出發日無前晚住宿，不列建議）；日落依當晚住宿/當日落腳
    const risePlace = i === 0 ? departurePlaceName(act) : dayPlaceName(act, i - 1);
    const riseLodging = i === 0 ? "" : lodgingNameForNight(act, i - 1);
    const setPlace = dayPlaceName(act, i);
    const setLodging = i < days - 1 ? lodgingNameForNight(act, i) : "";
    const [riseGeo, setGeo] = await Promise.all([
      risePlace ? geocodePlace(risePlace) : null, setPlace ? geocodePlace(setPlace) : null]);
    const riseTimes = riseGeo ? astroTimesForDay(date, riseGeo.lat, riseGeo.lon) : null;
    const setTimes = setGeo ? astroTimesForDay(date, setGeo.lat, setGeo.lon) : null;
    const [riseCloud, setCloud] = await Promise.all([
      riseTimes && riseGeo ? sunCloudAt(riseGeo, date, riseTimes.sunrise) : null,
      setTimes && setGeo ? sunCloudAt(setGeo, date, setTimes.sunset) : null]);
    return { date, place: setPlace, risePlace, riseLodging, riseTimes, riseCloud,
      setPlace, setLodging, setTimes, setCloud };
  }));
  return { rows };
}
// v218 日出/日落永久留底（Chuan：不太會變，查過就留存、下次不再重算/重問 AI）。
// 依活動存 query_result_cache 且不設期限（/測試 模式也不重查）；只有行程指紋
// （日期/地區/逐日行程/原文）變了才重算一次，避免行程改了還回舊建議。
// /日出 與 /日落 共用同一份計算，任一有留底就複用、不重打雲量 API。
function sunFingerprint(act) {
  const raw = [s(act.event_date).slice(0, 10), s(act.area), s(act.itinerary_days),
    s(act.itinerary), s(act.original_text)].join("\n");
  let h = 5381;
  for (let i = 0; i < raw.length; i++) h = ((h << 5) + h + raw.charCodeAt(i)) >>> 0;
  return "sun4:" + h.toString(36) + ":" + raw.length;
}
async function sunCacheGet(env, act, cmd) {
  const key = sunFingerprint(act);
  for (const c of [cmd, cmd === "/日出" ? "/日落" : "/日出"]) {
    const hit = await queryCacheGet(env, act.id, c, { permanent: true });
    if (hit && hit.data && hit.data._sunKey === key) {
      if (c !== cmd) await queryCachePut(env, act.id, cmd, hit.data);
      return hit;
    }
  }
  return null;
}
async function sunCachePut(env, act, cmd, result) {
  result._sunKey = sunFingerprint(act);
  const at = await queryCachePut(env, act.id, cmd, result);
  // 同一份計算同時留底另一指令，之後打哪個都直接回
  await queryCachePut(env, act.id, cmd === "/日出" ? "/日落" : "/日出", result);
  return at;
}
// v221 日出/日落建議改 AI 評估一次、永久留底（Chuan：把住宿+建議丟給 AI 會有
// 具體地點）。行程 JSON 給 Gemini：逐日住宿/時間，依前晚住宿（日出）/當晚住宿
// （日落）給具體觀看地點、步行可達或需交通工具、距離（不確定給 null 不編造）。
// AI 成功才永久留底；失敗退規則式建議且不留底，下次再試（不燒額度上限內）。
const SUN_AI_DAILY_LIMIT = 20;
async function geminiSunSpots(env, act, result) {
  const rows = result.rows || [];
  const rise = rows.map((r, i) => ({ r, i })).filter(({ i }) => i > 0).map(({ r }) => ({
    date: r.date, lodgingPlace: r.risePlace, lodging: r.riseLodging || "",
    time: r.riseTimes && r.riseTimes.sunrise }));
  const set = rows.map((r, i) => ({ r, i })).filter(({ i }) => i < rows.length - 1).map(({ r }) => ({
    date: r.date, lodgingPlace: r.setPlace, lodging: r.setLodging || "",
    time: r.setTimes && r.setTimes.sunset }));
  if (!rise.length && !set.length) return { rise: [], set: [] };
  const apiKey = geminiPhotoKey(env);
  if (!apiKey.key) return null;
  if (await aiQuotaUsed(env, ["sun"]) >= SUN_AI_DAILY_LIMIT) return null;
  const itinerary = (s(act.original_text).trim() ||
    dayRawTexts(act).map((x, i) => `第${i + 1}天：${s(x).trim()}`).join("\n") ||
    s(act.itinerary) || s(act.title)).slice(0, 6000);
  const prompt = `你是台灣旅遊在地顧問。以下是一趟團體旅遊行程，請為每天的日出與日落各推薦一個「住宿附近實際可到」的具體觀看地點。

【行程資料】
${itinerary}

【要評估的清單 JSON】
日出（依前一晚住宿，清晨從住宿出發）：${JSON.stringify(rise)}
日落（依當晚住宿，傍晚從行程/住宿出發）：${JSON.stringify(set)}

規則：
- 每筆給一個具體地點名稱（公園、河堤、景觀橋、海濱、湖畔、漁港、觀景台等真實地名），不要只寫「市區西邊高處」這種泛稱；住宿所在城市沒有好點就直說建議在住宿頂樓/陽台或附近空曠處，並給最近的具體地點。
- 清晨/傍晚團體旅客通常沒有自備交通工具：優先步行可達（約 2 公里內）；超過就標需交通工具，並評估是否值得專程去（太遠就改推近的次選）。
- distance 填住宿到建議地點的概略距離（如 "1.2 公里"、"步行約 15 分鐘"）；不確定距離就填 null，不要編造精確數字。
- transport 只填 "步行可達" 或 "需交通工具"。
- desc 一句話說明為什麼適合（視野方向、遮蔽、特色）與注意事項。
- query 填 Google Maps 搜尋字串（地點名+城市）。
- 只輸出 JSON，不要 markdown、不要說明文字，格式：
{"rise":[{"date":"2026-12-31","spot":"地點名","desc":"一句話","transport":"步行可達","distance":"1.2 公里","query":"嘉義 地點名"}],"set":[...]}`;
  const parts = [{ text: prompt }];
  const model = env.GEMINI_MODEL || "gemini-3.1-flash-lite";
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 45000);
  const startedAt = Date.now();
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST", signal: ctrl.signal,
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey.key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: "你是台灣旅遊在地顧問。用繁體中文，只輸出 JSON，不要 markdown。建議地點必須是真實具體地名、依住宿位置評估步行/交通與距離，不確定距離填 null 不編造。" }] },
        contents: [{ parts }],
        generationConfig: { temperature: 0.4, maxOutputTokens: 2000, responseMimeType: "application/json" } }) });
    if (!res.ok) {
      await logAiRequest(env, "sun", model, res.status === 429 ? "429" : "error",
        res.status, startedAt, parts, "HTTP " + res.status, apiKey.label);
      return null;
    }
    await logAiRequest(env, "sun", model, "success", res.status, startedAt, parts, "", apiKey.label);
    const r = await res.json();
    const text = (((r.candidates || [])[0] || {}).content || {}).parts
      ? ((r.candidates[0].content.parts || []).map((x) => x.text || "").join("").trim()) : "";
    const j = JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim());
    const clean = (arr, want) => (Array.isArray(arr) ? arr : []).map((x) => ({
      date: s(x && x.date).slice(0, 10),
      spot: s(x && x.spot).replace(/\*\*/g, "").trim().slice(0, 60),
      desc: s(x && x.desc).replace(/\*\*/g, "").trim().slice(0, 160),
      transport: /需交通|開車|騎車|搭車/.test(s(x && x.transport)) ? "需交通工具" : "步行可達",
      distance: x && x.distance && !/null|不確定|未知/.test(s(x.distance))
        ? s(x.distance).trim().slice(0, 30) : "",
      query: s(x && x.query).trim().slice(0, 80),
    })).filter((x) => x.spot && want.some((w) => w.date === x.date));
    const out = { rise: clean(j.rise, rise), set: clean(j.set, set) };
    return (out.rise.length || out.set.length) ? out : null;
  } catch (e) {
    console.error("sun gemini failed", String(e && e.message || e));
    await logAiRequest(env, "sun", model, "error", 0, startedAt, parts,
      String(e && e.message || e), apiKey.label).catch(() => {});
    return null;
  } finally { clearTimeout(timer); }
}
// 統一入口：有永久留底直接回；沒有就計算+AI 評估，AI 成功（或一日行程無建議）
// 才永久留底，AI 失敗回規則式且不留底下次重試。
async function ensureSunResult(env, act, cmd) {
  const hit = await sunCacheGet(env, act, cmd);
  if (hit) return { result: hit.data, meta: hit };
  const result = await activitySun(act);
  if (!result || result.error) return { result, meta: null };
  const aiSpots = await geminiSunSpots(env, act, result).catch(() => null);
  if (aiSpots) result.aiSpots = aiSpots;
  const noEntries = (result.rows || []).length <= 1;
  if (aiSpots || noEntries) {
    const at = await sunCachePut(env, act, cmd, result);
    return { result, meta: { at, cached: false, permanent: true } };
  }
  return { result, meta: { at: new Date().toISOString(), cached: false, permanent: false } };
}
// v220 一日一頁（Chuan 指示）：多日行程 carousel 一天一頁、共天數-1 頁
// （日出第一天不給建議、日落最後一天不給建議）；每頁附建議地點 Google Maps
// 按鈕，每段文字字首放 emoji 小圖。
function sunSpotFor(row, kind, result) {
  const isRise = kind === "/日出";
  // v221 AI 評估建議（永久留底）：具體地點＋步行/需交通工具＋距離（算得出才有）
  const ai = result && result.aiSpots &&
    (result.aiSpots[isRise ? "rise" : "set"] || []).find((x) => x && x.date === row.date);
  if (ai && ai.spot) return { name: ai.spot, desc: ai.desc || "", generic: false, ai: true,
    transport: ai.transport || "", distance: ai.distance || "",
    query: ai.query || ai.spot };
  const base = isRise ? row.risePlace : row.setPlace;
  const lodging = isRise ? row.riseLodging : row.setLodging;
  const want = isRise ? "east" : "west";
  const info = sunSpotKind(base);
  if (info && (info.kind === want || info.kind === "both")) {
    let first = info.tip.split(/[\/／、，（(]/)[0].trim();
    if (first.startsWith("往")) first = first.replace(/^往/, "");
    first = first.replace(/面(太平洋|台灣海峽|東北海|東|西).*$/, "");
    const generic = /^(市區|找|住宿)/.test(first);
    return { name: generic ? `${base}住宿附近` : first, desc: info.tip, generic,
      query: generic ? (lodging || base) : `${base} ${first}` };
  }
  return { name: `${base}住宿附近${isRise ? "東" : "西"}邊`, generic: true,
    desc: `找${isRise ? "東邊" : "西邊"}無遮蔽的高處/海邊/河堤，或住宿頂樓/陽台，步行或短程可達`,
    query: lodging || base };
}
function sunDayEntries(result, kind) {
  const isRise = kind === "/日出";
  const rows = result.rows || [];
  const entries = rows.map((r, i) => ({ r, i })).filter(({ i }) =>
    isRise ? i > 0 : i < rows.length - 1).map(({ r, i }) => ({
    r, i,
    base: isRise ? r.risePlace : r.setPlace,
    lodging: isRise ? r.riseLodging : r.setLodging,
    cloud: isRise ? r.riseCloud : r.setCloud,
    tm: (isRise ? r.riseTimes : r.setTimes) || {},
    spot: sunSpotFor(r, kind, result),
  }));
  const scored = entries.filter((e) => e.cloud);
  if (scored.length) {
    const best = scored.reduce((a, e) => e.cloud.cloud < a.cloud.cloud ? e : a, scored[0]);
    best.isBest = true;
  }
  return entries;
}
function sunDayLines(e, kind) {
  const isRise = kind === "/日出";
  const main = isRise ? e.tm.sunrise : e.tm.sunset;
  const sub = isRise ? `晨光 ${e.tm.dawn || "—"} 開始` : `暮光至 ${e.tm.dusk || "—"}`;
  const baseLabel = isRise ? "前晚住宿" : "當晚住宿"; // 日落頁不含最後一天，每頁都有當晚住宿
  const tips = isRise ? [
    "日出前 30 分鐘到點架好腳架，晨光開始天就漸亮。",
    "前一晚先確認集合/出發時間與車程，山區海邊清晨偏冷，保暖外套＋頭燈。",
    "雲量高不代表沒戲：雲層縫隙的耶穌光常在日出前後 15 分鐘出現。",
    "拍完日出順光拍景點人像光線最柔；回程注意補眠，開車者勿疲勞駕駛。",
  ] : [
    "日落前 30 分鐘是黃金時刻，提前到點卡位；日落後 20 分鐘暮光最濃，別急著走。",
    "面西海邊風大，腳架加重、防風外套；鹽田/濕地倒影要等退潮與無風。",
    "雲量高時看西方地平線有無雲縫，有縫就有機會燒起來。",
    "天黑後回程山路/海邊路燈少，手機開手電筒、結伴同行。",
  ];
  const lines = [
    `🕐 ${isRise ? "日出" : "日落"} ${main || "—"}（${sub}）`,
    `🏨 ${baseLabel}：${e.base}${e.lodging ? `・${e.lodging.startsWith(e.base) ? e.lodging.slice(e.base.length) : e.lodging}` : ""}`,
    `📍 建議地點：${e.spot.name}${e.spot.desc ? "——" + e.spot.desc : ""}。`,
    ...(e.spot.transport ? [`${/步行/.test(e.spot.transport) ? "🚶" : "🚗"} ${e.spot.transport}${e.spot.distance ? `（約 ${e.spot.distance}）` : ""}。`] : []),
    e.cloud ? `☁️ 該時段雲量約 ${e.cloud.cloud}%${e.cloud.rain != null ? `、降雨 ${e.cloud.rain}%` : ""}。`
      : "☁️ 雲量預報未開放（出發前 15 天內再查）。",
  ];
  if (e.isBest) lines.push(`⭐ 全程最佳機會：這天雲量全程最低（約 ${e.cloud.cloud}%）。`);
  lines.push(`💡 ${tips[e.i % tips.length]}`);
  lines.push("ℹ️ 時間為公式估算（誤差約數分鐘），實際以中央氣象署天文資料為準。");
  return lines;
}
function sunMapsUrl(e) {
  return "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(e.spot.query);
}
function sunFlexCarousel(env, act, result, meta, kind) {
  const isRise = kind === "/日出";
  const dayNames = ["第一天","第二天","第三天","第四天","第五天","第六天","第七天","第八天","第九天","第十天"];
  const title = isRise ? "🌅 日出" : "🌇 日落";
  const entries = sunDayEntries(result, kind);
  const footer = (e) => ({ type: "box", layout: "vertical", spacing: "sm", contents: [
    { type: "text", text: "🕐 " + queryTimeTaipei(meta && meta.at, meta && meta.cached, meta && meta.permanent),
      size: "xs", color: "#94A3B8", align: "center", margin: "sm", wrap: true },
    ...(e ? [{ type: "button", style: "secondary", height: "sm",
      action: { type: "uri", label: e.spot.generic ? "🗺️ Google Maps（住宿附近）" : "🗺️ Google Maps 開建議地點",
        uri: sunMapsUrl(e) } }] : []),
    { type: "button", style: "primary", color: "#17233D", height: "sm",
      action: { type: "uri", label: "查看活動",
        uri: liffUrl(env, `page=detail&id=${encodeURIComponent(act.id)}`) } },
  ] });
  const bubble = (e, pageLabel, lines) => ({ type: "bubble",
    body: { type: "box", layout: "vertical", paddingAll: "0px", contents: [
      { type: "box", layout: "vertical", backgroundColor: "#17233D", paddingAll: "16px", contents: [
        { type: "box", layout: "horizontal", contents: [
          { type: "text", text: `${title} ${tripNumberLabel(act)}${e ? `・${dayNames[e.i] || ""}` : ""}`,
            weight: "bold", size: "lg", color: "#FFFFFF", wrap: true, flex: 1 },
          { type: "text", text: `📄 ${pageLabel}`, size: "sm", color: "#BECDE6", align: "end", flex: 0 },
        ] },
        { type: "text", text: e ? `📅 ${dateLabelZh(e.r.date)}・${e.base}` :
            ("📅 " + ([s(act.area), s(act.date_text)].filter(Boolean).join("｜") || s(act.event_date).slice(0, 10))),
          size: "sm", color: "#BECDE6", wrap: true, margin: "sm" },
      ] },
      { type: "box", layout: "vertical", spacing: "sm", paddingAll: "16px", contents: [
        emojiIndentLine(`🎒 ${(s(act.title) || act.id).slice(0, 60)}`, { weight: "bold", size: "md" }),
        ...lines.map((line, k) => emojiIndentLine(line, {
          size: k === 0 ? "lg" : "sm", weight: k === 0 ? "bold" : "regular",
          color: k === 0 ? (isRise ? "#D97706" : "#BE3C28") : "#334155" })),
      ] },
    ] },
    footer: footer(e) });
  if (!entries.length) return { type: "carousel", contents: [bubble(null, "1/1", [
    isRise ? "🌅 一日行程第一天出發、無前晚住宿，不列日出建議。"
      : "🌇 一日行程最後一天返程，不列日落建議。",
    "💡 多日行程會依住宿地點一日一頁給建議。",
  ])] };
  return { type: "carousel", contents: entries.map((e, k) =>
    bubble(e, `${k + 1}/${entries.length}`, sunDayLines(e, kind))) };
}
function sunText(act, result, kind) {
  const isRise = kind === "/日出";
  const entries = sunDayEntries(result, kind);
  const head = `${isRise ? "🌅" : "🌇"} ${tripNumberLabel(act)} ${isRise ? "日出" : "日落"}｜${s(act.title) || act.id}`;
  if (!entries.length) return head + "\n" + (isRise
    ? "🌅 一日行程第一天出發、無前晚住宿，不列日出建議。"
    : "🌇 一日行程最後一天返程，不列日落建議。");
  return head + "\n" + entries.map((e) =>
    `📅 ${dateLabelZh(e.r.date)}\n` + sunDayLines(e, kind).join("\n") +
    `\n🗺️ Google Maps：${sunMapsUrl(e)}`).join("\n\n");
}
// /拍星空 非同步工作（v214）：AI 慢（天氣+雲量+Gemini 可逾 replyToken 約 1 分鐘、
// waitUntil 也可能被取消，13:45/13:49 實機無回覆且無 reply_fail）。改先文字回
// 「正在處理」+quick reply /查星空，結果留底 galaxy_jobs/galaxy_cache，/查星空 取回；
// 背景 waitUntil 先跑、每分鐘 cron 接手 pending/逾時 running，雙保險不消失。
async function ensureGalaxyJobTable(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS galaxy_jobs
    (activity_id TEXT PRIMARY KEY, status TEXT, result TEXT, error TEXT,
     requested_at TEXT, started_at TEXT, finished_at TEXT)`).run();
}
async function galaxyJobGet(env, actId) {
  try {
    await ensureGalaxyJobTable(env);
    return await env.DB.prepare("SELECT * FROM galaxy_jobs WHERE activity_id=?").bind(actId).first();
  } catch { return null; }
}
async function galaxyCacheGet(env, actId) {
  try {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS galaxy_cache
      (activity_id TEXT PRIMARY KEY, result TEXT, created_at TEXT)`).run();
    const hit = await env.DB.prepare("SELECT * FROM galaxy_cache WHERE activity_id=?").bind(actId).first();
    if (hit && hit.result && Date.now() - Date.parse(hit.created_at) < QUERY_COOLDOWN_MS)
      return { text: hit.result, pages: parseGalaxyPages(hit.result), cached: true, at: hit.created_at };
  } catch {}
  return null;
}
// 建立/重用工作：已 pending/running（未逾時）回 existing，不重複燒 AI 額度
async function galaxyJobStart(env, actId) {
  await ensureGalaxyJobTable(env);
  const cur = await galaxyJobGet(env, actId);
  if (cur && (cur.status === "pending" ||
      (cur.status === "running" && Date.now() - Date.parse(cur.started_at || cur.requested_at) < 150000)))
    return { job: cur, existing: true };
  const at = new Date().toISOString();
  await env.DB.prepare(`INSERT OR REPLACE INTO galaxy_jobs
    (activity_id,status,result,error,requested_at,started_at,finished_at)
    VALUES (?,'pending',NULL,NULL,?,NULL,NULL)`).bind(actId, at).run();
  return { job: await galaxyJobGet(env, actId), existing: false };
}
async function runGalaxyJob(env, actId) {
  await ensureGalaxyJobTable(env);
  const stale = new Date(Date.now() - 150000).toISOString();
  const claim = await env.DB.prepare(`UPDATE galaxy_jobs SET status='running',started_at=?
    WHERE activity_id=? AND (status='pending' OR (status='running' AND started_at<?))`)
    .bind(new Date().toISOString(), actId, stale).run();
  if (!claim.meta || !claim.meta.changes) return false; // 已被別人接手/已完成
  const t0 = Date.now();
  await logWebhookDiag(env, "galaxy_start", actId);
  try {
    const act = await getActivityRow(env, actId);
    if (!act) throw new ApiError(404, "活動不存在");
    await ensureActivityOriginalColumn(env).catch(() => {});
    const result = await geminiGalaxy(env, act, true);
    result.astro = await activityAstro(act).catch(() => []);
    const stored = JSON.stringify({ text: result.text, at: result.at, astro: result.astro });
    await env.DB.prepare(`UPDATE galaxy_jobs SET status='done',result=?,error=NULL,finished_at=?
      WHERE activity_id=?`).bind(stored, new Date().toISOString(), actId).run();
    await logWebhookDiag(env, "galaxy_done", actId + " " + (Date.now() - t0) + "ms");
    return true;
  } catch (e) {
    const msg = e instanceof ApiError ? e.message : "AI 評估失敗或逾時，請稍後再打 /拍星空";
    await env.DB.prepare(`UPDATE galaxy_jobs SET status='error',error=?,finished_at=?
      WHERE activity_id=?`).bind(msg, new Date().toISOString(), actId).run().catch(() => {});
    await logWebhookDiag(env, "galaxy_error", actId + " " + (Date.now() - t0) + "ms " + msg);
    return false;
  }
}
// cron 接手：waitUntil 被取消留下的 pending/逾時 running 工作
async function processGalaxyJobs(env) {
  try {
    await ensureGalaxyJobTable(env);
    const stale = new Date(Date.now() - 150000).toISOString();
    const { results } = await env.DB.prepare(`SELECT activity_id FROM galaxy_jobs
      WHERE status='pending' OR (status='running' AND started_at<?) LIMIT 3`).bind(stale).all();
    for (const r of results || []) await runGalaxyJob(env, r.activity_id);
  } catch (e) { console.error("galaxy jobs cron failed", String(e && e.message || e)); }
}
// v215 預查：查天氣背景預查潮汐+星空存 D1（潮汐同理預查天氣+星空），
// 之後點 quick reply 秒回留底；已有 4 小時內留底/處理中工作不重查、不重燒 AI。
async function prefetchQueries(env, act, skip) {
  const jobs = [];
  if (skip !== "/天氣") jobs.push((async () => {
    if (await queryCacheGet(env, act.id, "/天氣")) return;
    const r = await activityWeather(act, { taipei: true });
    if (r && !r.error && !Array.isArray(r)) await queryCachePut(env, act.id, "/天氣", r);
  })().catch((e) => console.error("prefetch weather failed", String(e && e.message || e))));
  if (skip !== "/潮汐") jobs.push((async () => {
    if (await queryCacheGet(env, act.id, "/潮汐")) return;
    const r = await activityTide(act);
    if (r && !r.error && !Array.isArray(r)) await queryCachePut(env, act.id, "/潮汐", r);
  })().catch((e) => console.error("prefetch tide failed", String(e && e.message || e))));
  // 日出/日落永久留底：已有留底（指紋相符）不重算，算一次同時留底兩指令
  if (skip !== "/日出" && skip !== "/日落") jobs.push((async () => {
    await ensureSunResult(env, act, "/日出");
  })().catch((e) => console.error("prefetch sun failed", String(e && e.message || e))));
  if (skip !== "/拍星空") jobs.push((async () => {
    if (await galaxyCacheGet(env, act.id)) return;
    const { existing } = await galaxyJobStart(env, act.id);
    if (!existing) await runGalaxyJob(env, act.id);
  })().catch((e) => console.error("prefetch galaxy failed", String(e && e.message || e))));
  await Promise.allSettled(jobs);
}
function backgroundPrefetch(ctx, env, act, skip) {
  const p = prefetchQueries(env, act, skip);
  if (ctx && ctx.waitUntil) ctx.waitUntil(p); else p.catch(() => {});
}
function galaxyFlexCarousel(env, act, result) {
  let pages;
  if (result.pages && result.pages.length) {
    // AI 已分頁（每頁字數相當）→ 直接一頁一張卡，不再由系統切段
    pages = result.pages.slice(0, 9);
  } else {
    const rawLines = s(result.text).split("\n").map((x) => x.trim()).filter(Boolean)
      .map((x) => x.replace(/^#+\s*/, "").replace(/\*\*/g, "").slice(0, 300));
    const titles = ["整體可行性結論", "各項條件評估", "實務建議與拍攝對策"];
    const sections = [[], [], []];
    let cur = 0, seen = false;
    for (const line of rawLines) {
      const m = line.match(/^([123])[.、]\s*(.*)$/);
      if (m) { cur = Number(m[1]) - 1; seen = true; if (m[2] && !titles.some((x) => m[2].includes(x.slice(0,4)))) sections[cur].push(m[2]); continue; }
      sections[seen ? cur : 0].push(line);
    }
    pages = [];
    sections.forEach((lines, i) => {
      const body = lines.length ? lines : ["（AI 未提供此段）"];
      for (let k = 0; k < body.length && pages.length < 9; k += 14)
        pages.push({ title: titles[i], lines: body.slice(k, k + 14) });
    });
  }
  // AI 評估頁在前，日落・月出・月落放最後一頁（v216 Chuan 指示）
  const hasAstro = result.astro && result.astro.length;
  const total = pages.length + (hasAstro ? 1 : 0);
  const bubbles = [];
  pages.forEach((page, idx) => bubbles.push({
    type: "bubble",
    body: { type: "box", layout: "vertical", paddingAll: "0px", contents: [
      { type: "box", layout: "vertical", backgroundColor: "#17233D", paddingAll: "16px", contents: [
        { type: "box", layout: "horizontal", contents: [
          { type: "text", text: `🌌 ${tripNumberLabel(act)} 拍星空評估`, weight: "bold", size: "lg", color: "#FFFFFF", wrap: true, flex: 1 },
          { type: "text", text: `${idx + 1}/${total}`, size: "sm", color: "#BECDE6", align: "end", flex: 0 },
        ] },
        { type: "text", text: page.title + (result.cached ? "（4 小時內留底）" : ""),
          size: "sm", color: "#BECDE6", wrap: true, margin: "sm" },
      ] },
      { type: "box", layout: "vertical", spacing: "sm", paddingAll: "16px", contents: [
        ...page.lines.map((line) => emojiIndentLine(line, { size: "sm", color: "#334155" })),
        ...(idx === pages.length - 1 ? [{ type: "text", text: "AI 評估僅供參考，出發前再看雲圖與月相。",
          size: "xs", color: "#94A3B8", margin: "md", wrap: true }] : []),
      ] },
    ] },
    footer: { type: "box", layout: "vertical", contents: [
      queryTimeFooterText(result.at, result.cached),
      { type: "button", style: "primary", color: "#17233D", height: "sm",
        action: { type: "uri", label: "查看活動",
          uri: liffUrl(env, `page=detail&id=${encodeURIComponent(act.id)}`) } },
    ] },
  }));
  if (hasAstro) bubbles.push(queryPageBubble(env, act, result, {
    title: `🌇 ${tripNumberLabel(act)} 日落・月出・月落`, pageLabel: `${total}/${total}`,
    subtitle: "逐日地點估算，配合 AI 評估看拍攝時段", sections: astroSections(result.astro) }));
  return bubbles.length === 1 ? bubbles[0] : { type: "carousel", contents: bubbles.slice(0, 10) };
}
async function latestCheckinRound(env, activityId) {
  try {
    const r = await env.DB.prepare(
      "SELECT MAX(round_number) m FROM checkin_rounds WHERE activity_id=?").bind(activityId).first();
    return r && r.m ? Number(r.m) : null;
  } catch { return null; }
}
async function openPolls(env, activityId) {
  try {
    const q = activityId
      ? env.DB.prepare(`SELECT p.*, a.title AS act_title FROM polls p JOIN activities a ON a.id=p.activity_id
          WHERE p.status='open' AND p.activity_id=? ORDER BY p.created_at DESC LIMIT 10`).bind(activityId)
      : env.DB.prepare(`SELECT p.*, a.title AS act_title FROM polls p JOIN activities a ON a.id=p.activity_id
          WHERE p.status='open' AND (a.event_date IS NULL OR a.event_date='' OR substr(a.event_date,1,10) >= ?)
          ORDER BY p.created_at DESC LIMIT 10`).bind(todayTaipei());
    const { results } = await q.all();
    return results || [];
  } catch { return []; }
}
// 新指令共用回覆：Flex 失敗 fallback 純文字，reply 免費
async function replyFlexOrText(env, replyToken, altText, contents, fallbackText, quickReply) {
  const msg = { type: "flex", altText, contents };
  if (quickReply) msg.quickReply = quickReply;
  const sent = await replyLine(env, replyToken, [msg]);
  if (!sent.ok && !sent.skipped) {
    const fb = { type: "text", text: fallbackText };
    if (quickReply) fb.quickReply = quickReply;
    await replyLine(env, replyToken, [fb]);
  }
}

// 指令共用：群組已綁定的活動（最近綁定的優先）；未綁/一對一回 null
async function boundActivityForGroup(env, gid) {
  if (!gid) return null;
  try {
    return await env.DB.prepare(
      `SELECT a.* FROM activity_group_bindings b JOIN activities a ON a.id=b.activity_id
       WHERE b.group_id=? ORDER BY b.bound_at DESC LIMIT 1`).bind(gid).first();
  } catch { return null; }
}

// /測試（管理員專用）：開啟後 1 小時內，該管理員在一對一聊天室也能用
// 原本限定綁定群組的指令（/行程 /調查 /點歌 /烤肉），以測試活動模擬綁定群組；
// 其他依綁定活動的指令（/小飛機 /活動相簿 /匿名照片 /報到）也一併以該活動回覆。
// 非管理員輸入 /測試 無效果、無回應。表自動建立，免跑 SQL。
async function ensureTestModeTable(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS manager_test_mode (
    user_id TEXT PRIMARY KEY, activity_id TEXT NOT NULL,
    enabled_at TEXT NOT NULL, expires_at TEXT NOT NULL)`).run();
}
async function testModeActivity(env, userId) {
  if (!userId) return null;
  try {
    await ensureTestModeTable(env);
    const row = await env.DB.prepare(
      "SELECT * FROM manager_test_mode WHERE user_id=?").bind(userId).first();
    if (!row) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      await env.DB.prepare("DELETE FROM manager_test_mode WHERE user_id=?").bind(userId).run().catch(()=>{});
      return null;
    }
    // 每次使用重驗管理員身分：權限被移除後測試模式立即失效
    if (!(await isManagerUser(env, userId).catch(() => false))) return null;
    return await getActivityRow(env, row.activity_id).catch(() => null);
  } catch { return null; }
}
// 指令的「綁定活動」：群組看實際綁定；一對一若管理員開了 /測試，用測試活動模擬
async function effectiveBoundActivity(env, ev) {
  const src = ev.source || {};
  const gid = src.groupId || src.roomId;
  if (gid) return boundActivityForGroup(env, gid);
  if (src.type === "user") return testModeActivity(env, s(src.userId).trim());
  return null;
}
// 指令共用：進行中活動（同阿清旅遊定義，日期近到遠、沒日期排最後）
async function ongoingActivities(env, limit) {
  const { results } = await env.DB.prepare(
    `${ACTIVITY_SELECT}
     WHERE a.event_date IS NULL OR a.event_date='' OR substr(a.event_date,1,10) >= ?
     ORDER BY CASE WHEN a.event_date IS NULL OR a.event_date='' THEN 1 ELSE 0 END, a.event_date, a.id
     LIMIT ?`
  ).bind(todayTaipei(), limit || 5).all();
  return results || [];
}

async function replyLine(env, replyToken, messages) {
  for (const m of messages || []) if (m && m.type === "flex") sanitizeFlex(m.contents);
  if (!env.LINE_CHANNEL_ACCESS_TOKEN || !replyToken) {
    await logWebhookDiag(env, "reply_skip",
      (!env.LINE_CHANNEL_ACCESS_TOKEN ? "noAccessToken" : "noReplyToken") +
      " msg=" + s(messages && messages[0] && messages[0].type));
    return { ok: false, skipped: true };
  }
  const base = env.LINE_API_BASE_URL || "https://api.line.me"; // 本地測試 mock 用，正式不設
  try {
    const resp = await fetch(`${base}/v2/bot/message/reply`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${lineAccessToken(env)}` },
      body: JSON.stringify({ replyToken, messages }),
      signal: AbortSignal.timeout(10000),
    });
    const detail = resp.ok ? "" : (await resp.text().catch(() => "")).slice(0, 300);
    console.log("line reply", resp.status, detail);
    if (!resp.ok) await logWebhookDiag(env, "reply_fail",
      resp.status + " msg=" + s(messages && messages[0] && messages[0].type) + " " + detail);
    return { ok: resp.ok, status: resp.status, detail };
  } catch (e) {
    // 網路錯誤/逾時不可往外丟，否則 replyFlexOrText 的純文字 fallback 永遠跑不到、指令變無聲
    console.log("line reply failed", String(e && e.message || e));
    await logWebhookDiag(env, "reply_fail",
      "network msg=" + s(messages && messages[0] && messages[0].type) + " " + String(e && e.message || e));
    return { ok: false, status: 0, detail: String(e && e.message || e) };
  }
}


// ---------- LINE 群組原圖 → TG 主題相簿（滿 10 張或等 2 分鐘）----------
// 綁定：在目標主題傳 /綁定主題。未綁定/表未建/R2 未綁時降級 v94 逐張傳管理者。
async function tgTopicBinding(env) {
  try { return await env.DB.prepare("SELECT * FROM tg_topic_binding WHERE id=1").first(); }
  catch { return null; }
}
// 每活動一個 TG 話題：LINE 群組綁定活動時自動建（年份+標題），相簿依活動分流。
// 需先在 TG 群組傳 /綁定主題 讓系統知道群組 chat_id；bot 需管理話題權限。
// 表未建（import-tg-activity-topic-v1 SQL 未跑）靜默略過，相簿照舊進預設話題。
async function activityTgTopic(env, activityId) {
  if (!activityId) return null;
  try {
    return await env.DB.prepare(
      "SELECT * FROM tg_activity_topics WHERE activity_id=?").bind(activityId).first();
  } catch { return null; }
}
async function ensureActivityTgTopic(env, act) {
  if (!env.TELEGRAM_BOT_TOKEN || !act || !act.id) return null;
  const existing = await activityTgTopic(env, act.id);
  if (existing) return existing;
  const bind = await tgTopicBinding(env);
  if (!bind || !bind.chat_id) return null; // TG 群組尚未綁定，之後綁定/傳圖時再建
  const year = s(act.event_date).slice(0, 4) || String(new Date().getFullYear());
  const topicName = `${year} ${s(act.title) || act.id}`.slice(0, 128);
  try {
    // 既有手動綁定話題（如第一個活動）直接認領，不重複建同名話題
    const any = await env.DB.prepare(
      "SELECT COUNT(*) c FROM tg_activity_topics").first();
    let threadId = null;
    if (bind.thread_id && !(Number(any && any.c) > 0)) {
      threadId = Number(bind.thread_id);
    } else {
      const resp = await fetch(`${tgApiBase(env)}/bot${env.TELEGRAM_BOT_TOKEN}/createForumTopic`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: bind.chat_id, name: topicName }),
        signal: AbortSignal.timeout(10000) });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.result?.message_thread_id) {
        console.log("tg createForumTopic failed", resp.status, s(data.description));
        return null;
      }
      threadId = Number(data.result.message_thread_id);
    }
    await env.DB.prepare(`INSERT INTO tg_activity_topics
      (activity_id,chat_id,thread_id,topic_name,created_at) VALUES (?,?,?,?,?)
      ON CONFLICT(activity_id) DO NOTHING`)
      .bind(act.id, String(bind.chat_id), threadId, topicName, nowIso()).run();
    console.log("tg activity topic ready", act.id, topicName, threadId);
    return await activityTgTopic(env, act.id);
  } catch (e) {
    console.log("tg activity topic failed", String(e && e.message || e));
    return null;
  }
}
async function flushTgAlbum(env, forceAll) {
  const bind = await tgTopicBinding(env);
  if (!bind || !env.TELEGRAM_BOT_TOKEN || !env.PHOTOS) return { ok:false, skipped:true };
  let rows = [];
  try {
    const { results } = await env.DB.prepare(
      "SELECT * FROM tg_album_queue WHERE status='pending' ORDER BY id LIMIT 50").all();
    rows = results || [];
  } catch { return { ok:false, skipped:true }; }
  if (!rows.length) return { ok:true, sent:0 };
  // 依活動分批：只送最舊那批活動的照片到該活動話題（無活動/無話題進預設綁定話題）
  const batchActivityId = s(rows[0].activity_id) || null;
  rows = rows.filter((r) => (s(r.activity_id) || null) === batchActivityId).slice(0, 10);
  const dest = (batchActivityId && await activityTgTopic(env, batchActivityId)) || bind;
  if (!forceAll && rows.length < 10 &&
      Date.now() - new Date(rows[0].created_at).getTime() < 120000) return { ok:true, sent:0, waiting:rows.length };
  const caption = ["📷 群組照片相簿",
    rows[0].activity_titles ? `活動：${tgEsc(rows[0].activity_titles)}` : "",
    rows[0].group_name ? `群組：${tgEsc(rows[0].group_name)}` : "",
    `傳圖者：${tgEsc([...new Set(rows.map(r=>r.sender_name).filter(Boolean))].join("、"))}`,
  ].filter(Boolean).join("\n").slice(0,1024);
  const form = new FormData();
  form.append("chat_id", String(dest.chat_id));
  if (dest.thread_id) form.append("message_thread_id", String(dest.thread_id));
  let method;
  if (rows.length === 1) {
    method = "sendPhoto";
    const obj = await env.PHOTOS.get(rows[0].r2_key);
    if (!obj) { await env.DB.prepare("DELETE FROM tg_album_queue WHERE id=?").bind(rows[0].id).run(); return { ok:false, error:"r2 missing" }; }
    form.append("photo", await obj.blob(), rows[0].filename || "photo.jpg");
    form.append("caption", caption); form.append("parse_mode","HTML");
  } else {
    method = "sendMediaGroup";
    const media = [];
    for (let i=0;i<rows.length;i++) {
      const obj = await env.PHOTOS.get(rows[i].r2_key);
      if (!obj) continue;
      form.append("file"+i, await obj.blob(), rows[i].filename || ("photo"+i+".jpg"));
      media.push({ type:"photo", media:"attach://file"+i,
        ...(media.length===0 ? { caption, parse_mode:"HTML" } : {}) });
    }
    if (!media.length) return { ok:false, error:"r2 missing all" };
    form.append("media", JSON.stringify(media));
  }
  const resp = await fetch(`${tgApiBase(env)}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`,
    { method:"POST", body:form, signal:AbortSignal.timeout(60000) });
  const data = await resp.json().catch(()=>({}));
  if (!resp.ok || data.ok === false) {
    console.log("tg album flush failed", resp.status, s(data.description));
    await env.DB.prepare(`UPDATE tg_album_queue SET attempts=attempts+1 WHERE id IN (${rows.map(()=>"?" ).join(",")})`)
      .bind(...rows.map(r=>r.id)).run().catch(()=>{});
    return { ok:false, error:s(data.description || resp.status) };
  }
  await markPhotoBackupSent(env, rows);
  for (const r of rows) {
    await env.PHOTOS.delete(r.r2_key).catch(()=>{});
    await env.DB.prepare("DELETE FROM tg_album_queue WHERE id=?").bind(r.id).run().catch(()=>{});
  }
  console.log("tg album sent", rows.length, method);
  // 還有滿批的繼續送
  const left = await env.DB.prepare("SELECT COUNT(*) c FROM tg_album_queue WHERE status='pending'").first().catch(()=>null);
  if (left && Number(left.c) > 0 && (forceAll || Number(left.c) >= 10)) return flushTgAlbum(env, forceAll);
  return { ok:true, sent:rows.length, method };
}
async function queueGroupImageToAlbum(env, blob, meta) {
  const bind = await tgTopicBinding(env);
  if (!bind || !env.PHOTOS) return false;
  const key = `tg-album/${Date.now()}-${meta.messageId}.${meta.ext}`;
  try {
    await env.PHOTOS.put(key, blob);
    try {
      await env.DB.prepare(`INSERT INTO tg_album_queue
        (r2_key,filename,activity_id,activity_titles,group_name,sender_name,status,attempts,created_at)
        VALUES (?,?,?,?,?,?,'pending',0,?)`)
        .bind(key, `line-${meta.messageId}.${meta.ext}`, meta.activityId || null,
          meta.activityTitles, meta.groupName, meta.senderName, nowIso()).run();
    } catch (e) {
      if (!/activity_id/.test(String(e && e.message || e))) throw e;
      await env.DB.prepare(`INSERT INTO tg_album_queue
        (r2_key,filename,activity_titles,group_name,sender_name,status,attempts,created_at)
        VALUES (?,?,?,?,?,'pending',0,?)`)
        .bind(key, `line-${meta.messageId}.${meta.ext}`, meta.activityTitles,
          meta.groupName, meta.senderName, nowIso()).run();
    }
  } catch (e) {
    console.log("tg album queue failed", String(e && e.message || e));
    await env.PHOTOS.delete(key).catch(()=>{});
    return false;
  }
  let c = null;
  try {
    c = await env.DB.prepare(
      "SELECT COUNT(*) c FROM tg_album_queue WHERE status='pending' AND COALESCE(activity_id,'')=COALESCE(?,'')")
      .bind(meta.activityId || null).first();
  } catch {
    c = await env.DB.prepare("SELECT COUNT(*) c FROM tg_album_queue WHERE status='pending'")
      .first().catch(()=>null);
  }
  if (c && Number(c.c) >= 10) await flushTgAlbum(env, true);
  return true;
}

// 照片備份紀錄：佇列/已送 TG 的照片記傳圖者，供日後點「不同意」時通知管理者手動刪除。
// 表未建（import-optout-notify SQL 未跑）就靜默略過，不擋轉傳。
async function logPhotoBackup(env, meta, status) {
  try {
    await env.DB.prepare(`INSERT INTO tg_photo_backup_log
      (message_id,user_id,sender_name,activity_titles,group_name,status,created_at,sent_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(message_id) DO UPDATE SET
      status=excluded.status,sent_at=excluded.sent_at`)
      .bind(meta.messageId, meta.userId || "", meta.senderName || "",
        meta.activityTitles || "", meta.groupName || "", status, nowIso(),
        status === "sent" ? nowIso() : null).run();
  } catch { /* 表未建略過 */ }
}
async function markPhotoBackupSent(env, rows) {
  for (const r of rows) {
    const m = s(r.filename).match(/^line-(.+)\.[^.]+$/);
    if (!m) continue;
    try {
      await env.DB.prepare(
        "UPDATE tg_photo_backup_log SET status='sent',sent_at=? WHERE message_id=?")
        .bind(nowIso(), m[1]).run();
    } catch { /* 表未建略過 */ }
  }
}
// 有人點不同意且已有照片在佇列/已送 TG：通知管理者手動刪除（附姓名、時間、張數）。
async function notifyOptOutWithPhotos(env, user, activityTitle) {
  const name = user.displayName || "";
  let queued = 0, sent = 0; const titles = new Set(); let earliest = "";
  try {
    const q = await env.DB.prepare(
      `SELECT COUNT(*) c, MIN(created_at) first_at FROM tg_album_queue
       WHERE status='pending' AND sender_name=?`).bind(name).first();
    queued = Number(q && q.c) || 0;
    if (q && q.first_at) earliest = q.first_at;
    const qt = await env.DB.prepare(
      `SELECT DISTINCT activity_titles FROM tg_album_queue
       WHERE status='pending' AND sender_name=?`).bind(name).all();
    for (const r of qt.results || []) if (r.activity_titles) titles.add(r.activity_titles);
  } catch { /* 佇列表未建略過 */ }
  try {
    const rows = (await env.DB.prepare(
      `SELECT status,activity_titles,created_at,sent_at FROM tg_photo_backup_log
       WHERE user_id=?`).bind(user.userId).all()).results || [];
    const logQueued = rows.filter((r) => r.status === "queued").length;
    sent = rows.filter((r) => r.status === "sent").length;
    queued = Math.max(queued, logQueued);
    for (const r of rows) {
      if (r.activity_titles) titles.add(r.activity_titles);
      const at = r.sent_at || r.created_at;
      if (at && (!earliest || at < earliest)) earliest = at;
    }
  } catch { /* 紀錄表未建：只靠佇列姓名比對 */ }
  if (!queued && !sent) return { queued, sent, notified: false };
  const lines = [
    "⚠️ 有人點了「不同意」自動備份照片，但已有照片進佇列／已送小飛機，請手動刪除",
    `姓名：${tgEsc(name || "（未知）")}`,
    `點不同意時間：${tgEsc(formatTaipei(nowIso()))}`,
    activityTitle ? `活動：${tgEsc(activityTitle)}` : "",
    titles.size ? `照片所屬活動：${tgEsc([...titles].join("、"))}` : "",
    queued ? `佇列中：${queued} 張（約 2 分鐘內會送出，送出後請至小飛機話題刪除）` : "",
    sent ? `已送小飛機：${sent} 張（請至小飛機話題手動刪除）` : "",
    earliest ? `最早一張時間：${tgEsc(formatTaipei(earliest))}` : "",
  ].filter(Boolean).join("\n");
  const r = await sendTelegram(env, lines);
  console.log("opt-out notify", name, "queued", queued, "sent", sent, r.ok ? "sent" : (r.error || "skipped"));
  return { queued, sent, notified: Boolean(r.ok) };
}

// 綁定群組的圖片訊息：Get content 下載後轉傳 Telegram 給已綁定管理者。
// 只處理已綁活動的群組（未綁群組的圖不抓）；contentProvider=external 官方不給下載，略過。
// 失敗只 log，不影響 webhook 200。LINE 內容過期會刪，要即時抓。
async function forwardGroupImageToTelegram(env, ev) {
  const srcObj = ev.source || {};
  if (!["group", "room"].includes(srcObj.type)) return;
  const groupId = cleanGroupId(srcObj.groupId || srcObj.roomId);
  const messageId = s(ev.message && ev.message.id).trim();
  if (!groupId || !messageId || !env.DB) return;
  if (s(ev.message.contentProvider && ev.message.contentProvider.type) === "external") return;
  // 查綁定活動（同群組可能綁多個活動，標題全列）
  let acts = [];
  try {
    const { results } = await env.DB.prepare(
      `SELECT a.id,a.title,a.event_date,a.days FROM activity_group_bindings b
       JOIN activities a ON a.id=b.activity_id WHERE b.group_id=? ORDER BY a.event_date, a.id`
    ).bind(groupId).all();
    acts = results || [];
  } catch (e) { console.log("group image binding lookup failed", String(e && e.message || e)); return; }
  if (!acts.length) return; // 未綁定群組不抓圖
  // 時間窗：只有圖片訊息時間落在活動開始日～結束日+2天 23:59（台北）內才下載/排隊/轉傳；
  // 開始前與逾期後直接略過（不下載、不排隊、不通知），所有人一致含管理者。
  // 已排入佇列的由 cron 照常送完，不因送出時間跨截止丟棄（flush 不查時間窗）。
  const msgAt = Number(ev.timestamp) || Date.now();
  acts = acts.filter((a) => ["open", "unknown"].includes(photoUploadWindow(a, msgAt).state));
  if (!acts.length) { console.log("group image skipped: outside activity window", messageId); return; }
  const userId = s(srcObj.userId).trim();
  // 照片備份同意：預設同意；明確不同意者不抓不轉。表未建視為預設同意。
  if (userId) {
    try {
      const c = await env.DB.prepare(
        "SELECT consent FROM photo_backup_consent WHERE user_id=?").bind(userId).first();
      if (c && Number(c.consent) === 0) { console.log("group image skipped: backup opt-out", userId.slice(-6)); return; }
    } catch { /* 表未建：預設同意 */ }
  }
  // 傳圖者名稱：已見成員 → 本地已知 → LINE 成員資料 → userId 尾碼
  let senderName = "";
  if (userId) {
    try {
      const row = await env.DB.prepare(
        "SELECT display_name FROM group_members_seen WHERE group_id=? AND user_id=?"
      ).bind(groupId, userId).first();
      senderName = s(row && row.display_name);
    } catch { /* 表未建略過 */ }
    if (!senderName) senderName = s((await knownDisplayNames(env, [userId]).catch(() => ({})))[userId]);
    if (!senderName) {
      const prof = await fetchGroupMemberProfile(env, groupId, userId).catch(() => null);
      senderName = s(prof && prof.displayName);
    }
  }
  if (!senderName) senderName = userId ? "群友（…" + userId.slice(-6) + "）" : "群友";
  let groupName = "";
  try {
    const g = await env.DB.prepare("SELECT group_name FROM group_chats WHERE group_id=?")
      .bind(groupId).first();
    groupName = s(g && g.group_name);
  } catch { /* 略過 */ }
  // Get content 下載原圖
  const token = lineAccessToken(env);
  if (!token) { console.log("group image forward skipped: no LINE token"); return; }
  const dataBase = env.LINE_DATA_API_BASE_URL || "https://api-data.line.me"; // 本地測試 mock 用
  const resp = await fetch(`${dataBase}/v2/bot/message/${encodeURIComponent(messageId)}/content`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30000),
  });
  if (!resp.ok) {
    console.log("group image get content failed", resp.status,
      (await resp.text().catch(() => "")).slice(0, 200));
    return;
  }
  const blob = await resp.blob();
  if (!blob.size) { console.log("group image empty content", messageId); return; }
  if (blob.size > 50 * 1024 * 1024) {
    console.log("group image too large for telegram", blob.size);
    await sendTelegram(env,
      `📷 群組照片（檔案 ${(blob.size / 1024 / 1024).toFixed(1)}MB 過大無法轉傳）\n活動：${tgEsc(acts.map((a) => s(a.title) || a.id).join("、"))}\n傳圖者：${tgEsc(senderName)}`);
    return;
  }
  const ext = /png/i.test(blob.type) ? "png" : /gif/i.test(blob.type) ? "gif" : "jpg";
  const caption = [
    "📷 群組照片",
    `活動：${tgEsc(acts.map((a) => s(a.title) || a.id).join("、"))}`,
    groupName ? `群組：${tgEsc(groupName)}` : "",
    `傳圖者：${tgEsc(senderName)}`,
  ].filter(Boolean).join("\n");
  const backupMeta = { messageId, userId, senderName, groupName,
    activityTitles: acts.map((a) => s(a.title) || a.id).join("、") };
  // 先記 queued 再入佇列：滿 10 張會在入佇列當下就 flush 送出，紀錄要先存在才標得到 sent
  await logPhotoBackup(env, backupMeta, "queued");
  // 綁定在功能上線前/話題被刪：傳圖時補建該活動話題（已建直接回傳）
  await ensureActivityTgTopic(env, acts[0]).catch(() => null);
  if (await queueGroupImageToAlbum(env, blob, { messageId, ext,
      activityId: acts[0].id, activityTitles: backupMeta.activityTitles,
      groupName, senderName })) {
    console.log("group image queued to tg album", messageId);
    return;
  }
  const r = await sendTelegramPhoto(env, blob, caption, `line-${messageId}.${ext}`);
  if (r.ok) await logPhotoBackup(env, backupMeta, "sent");
  else await env.DB.prepare("DELETE FROM tg_photo_backup_log WHERE message_id=?")
    .bind(messageId).run().catch(() => {});
  console.log("group image forwarded", r.ok ? `sent ${r.sent}/${r.total} via ${r.method}` : `failed: ${r.error || ""}`);
}

// webhook 診斷：事件/驗簽/回覆狀態保留最近 50 筆歷史，/api/health 可看
// （無訊息內容，斜線指令除外）。只留最後一筆會被 unsend 等後續事件蓋掉
// reply_fail，無法定位「群組打指令沒反應」是沒收到還是回覆被拒。
async function logWebhookDiag(env, kind, detail) {
  if (!env.DB) return;
  try {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS webhook_diag (
      id INTEGER PRIMARY KEY CHECK(id=1), kind TEXT, detail TEXT, at TEXT)`).run();
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS webhook_diag_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, detail TEXT, at TEXT)`).run();
    const at = nowIso(), d = s(detail).slice(0, 300);
    await env.DB.prepare(`INSERT INTO webhook_diag (id,kind,detail,at) VALUES (1,?,?,?)
      ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,detail=excluded.detail,at=excluded.at`)
      .bind(kind, d, at).run();
    await env.DB.prepare("INSERT INTO webhook_diag_log (kind,detail,at) VALUES (?,?,?)")
      .bind(kind, d, at).run();
    await env.DB.prepare(
      "DELETE FROM webhook_diag_log WHERE id NOT IN (SELECT id FROM webhook_diag_log ORDER BY id DESC LIMIT 50)").run();
  } catch {}
}
async function handleLineWebhook(request, env, ctx) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-line-signature") || "";
  if (!(await verifyLineSignature(env, rawBody, signature))) {
    await logWebhookDiag(env, "signature_fail", "hasSecret=" + Boolean(s(env.LINE_CHANNEL_SECRET).trim()));
    return json({ error: "invalid signature" }, 401);
  }
  // 驗證通過後一律回 200，避免 LINE 重送風暴；個別事件失敗只記錄。
  let payload = {};
  try { payload = JSON.parse(rawBody || "{}"); } catch { return json({ ok: true }); }
  console.log("line webhook events", (payload.events || []).map((e) => e.type + ":" + (e.message?.type || "")).join(","));
  // 診斷含來源類型/mode/有無 replyToken：群組沒反應時可分辨事件沒進來、
  // standby 無 replyToken、或 reply 被 LINE 拒絕（reply_fail 另記）。
  await logWebhookDiag(env, "events", (payload.events || []).map((e) => {
    const text = s(e.message?.text).replace(/／/g, "/").trim();
    const cmd = text.startsWith("/") ? text.slice(0, 20) : "";
    return [e.type, e.message?.type || "", s(e.source?.type) || "?",
      s(e.mode) || "-", e.replyToken ? "rt=1" : "rt=0", cmd].join(":");
  }).join(","));
  // v209：先回 200、事件背景處理。/天氣 /潮汐 /拍星星 要打外部 API，
  // 若等處理完才回應，LINE webhook 逾時斷線會取消 Worker，指令無回覆
  // （診斷只看到 events、無 reply_fail）。replyToken 約 1 分鐘有效，背景回覆仍可。
  const processEvents = (async () => {
  for (const ev of payload.events || []) {
    try {
      // bot 進群/發言者/成員進出記錄（不記訊息內容）；表未建或失敗不影響指令與 200
      const logP = logGroupWebhookEvent(env, ev).catch((e) =>
        console.error("group log failed", String(e && e.message || e)));
      // 文字指令先回覆再記錄：replyToken 約 1 分鐘失效，記錄的 DB/LINE 查詢不可擋在回覆前面
      if (ev.type === "message" && ev.message?.type === "text" && ctx && ctx.waitUntil) ctx.waitUntil(logP);
      else await logP;
      // 綁定群組圖片 → 背景抓圖轉 Telegram，不拖慢 webhook 回應
      if (ev.type === "message" && ev.message?.type === "image") {
        const p = forwardGroupImageToTelegram(env, ev)
          .catch((e) => console.error("group image forward failed", String(e && e.message || e)));
        if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p;
        continue;
      }
      // /住宿 舊入口卡 postback（v223 前的卡）：只提示改到官方帳號一對一打，不推播。
      if (ev.type === "postback" && s(ev.postback && ev.postback.data).startsWith("lodging:")) {
        const actId = s(ev.postback.data).slice("lodging:".length);
        const tripNo = Number(actId.replace(/\D/g, "")) || "";
        await replyLine(env, ev.replyToken, [{ type: "text",
          text: `🛏️ 此指令群組不可用。請到 LINE 官方帳號「活動管理小幫手」一對一聊天室輸入「/住宿${tripNo}」查看你每晚跟誰睡。` }])
          .catch(() => {});
        continue;
      }
      if (ev.type !== "message" || ev.message?.type !== "text") continue;
      // /活動相簿、/匿名照片（/匿名板同義）：綁定群組回該活動入口卡；
      // 一對一/未綁群組回進行中活動輪播（匿名只列已開啟的），點卡進對應頁。
      const cmd = s(ev.message.text).replace(/[\u200B-\u200D\uFEFF]/g, "")
        .replace(/／/g, "/").replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).trim();
      // 別名正規化（v221）：/看日出=/日出、/看夕陽=/日落，共用留底與 quick reply
      const cmdAlias = { "/看日出": "/日出", "/看夕陽": "/日落" }[cmd];
      const cmdNorm = cmdAlias || cmd;

      // 新指令：/指令 /行程 /調查 /點歌 /我的活動 /小飛機 /報到（必須加斜線；阿清旅遊除外）
      // /行程 /調查 /點歌 /烤肉限定綁定活動，未綁定回未綁定 Flex；
      // 其餘一對一/未綁群組回進行中活動輪播/入口卡。
      const cmdName = cmd.replace(/^\//, "");
      // /活動群組綁定（管理員專用）：非管理員無回應；群組已綁定回綁定完成 Flex，
      // 未綁定回綁定入口卡；一對一提示到活動群組輸入。
      if (cmd === "/活動群組綁定") {
        const uid = s(ev.source && ev.source.userId).trim();
        if (uid && await isManagerUser(env, uid).catch(() => false)) {
          try {
            const gid = ev.source && (ev.source.groupId || ev.source.roomId);
            if (!gid) {
              const liffId = env.LIFF_ID || LIFF_ID_FALLBACK;
              await replyFlexOrText(env, ev.replyToken, "活動群組綁定",
                entryFlexBubble(env, { title: "🔗 活動群組綁定", hero: false,
                  desc: "請到活動的 LINE 群組輸入「/活動群組綁定」查看綁定狀態；尚未綁定的群組會顯示綁定入口。",
                  buttons: [{ label: "開啟群組記錄",
                    uri: `https://liff.line.me/${liffId}/admin/group-log.html` }] }),
                "🔗 請到活動的 LINE 群組輸入「/活動群組綁定」查看綁定狀態。");
            } else {
              const act = await groupBindingInfo(env, gid);
              if (!act) {
                await replyUnboundGroup(env, ev.replyToken, "/活動群組綁定");
              } else {
                let rawCount = act.binding_member_count == null
                  ? null : Number(act.binding_member_count);
                if (rawCount == null || !Number.isFinite(rawCount)) {
                  const fresh = await fetchGroupSummary(env, gid).catch(() => null);
                  if (fresh && fresh.memberCount != null) rawCount = fresh.memberCount;
                  if (fresh && fresh.groupName && !s(act.binding_group_name)) {
                    act.binding_group_name = fresh.groupName;
                  }
                }
                const botCounts = await botCountMap(env).catch(() => ({}));
                const human = humanMemberCount(rawCount, botCounts[gid] ?? DEFAULT_BOT_COUNT);
                await replyFlexOrText(env, ev.replyToken, "活動群組綁定完成",
                  boundGroupFlexBubble(env, act, human),
                  `✅ 活動群組綁定完成\n${tripNumberLabel(act)}｜${s(act.title) || act.id}\n` +
                  `群組人數：${human == null ? "查詢中" : human + " 人"}\n` +
                  `綁定時間：${fmtTaipeiDateTime(act.binding_bound_at)}`);
              }
            }
          } catch (e) {
            console.error("group binding command failed", String(e && e.message || e));
            await replyLine(env, ev.replyToken, [{ type: "text",
              text: "⚠️ 綁定狀態讀取失敗，請稍後再輸入 /活動群組綁定。" }]);
          }
        }
        continue;
      }
      // /測試（管理員專用）：非管理員無效果、無回應（直接略過，不回任何訊息）。
      // /測試＝以綁定活動（群組中）或最近進行中活動開啟；/測試11＝指定活動；
      // /測試關閉＝關閉。開啟後 1 小時內一對一也能用群組專用指令（輸入後 1 小時失效）。
      const testCmd = cmd.match(/^\/測試\s*(關閉|off|\d{1,4})?$/i);
      if (testCmd) {
        const uid = s(ev.source && ev.source.userId).trim();
        if (uid && await isManagerUser(env, uid).catch(() => false)) {
          try {
            await ensureTestModeTable(env);
            if (testCmd[1] && !/^\d+$/.test(testCmd[1])) {
              await env.DB.prepare("DELETE FROM manager_test_mode WHERE user_id=?").bind(uid).run();
              await replyLine(env, ev.replyToken, [{ type: "text",
                text: "🧪 測試模式已關閉。一對一聊天室的群組專用指令（/調查 /點歌 /分組 /繳費）恢復需在綁定群組使用。" }]);
            } else {
              let act = null;
              if (testCmd[1]) {
                const num = testCmd[1].replace(/^0+(?=\d)/, "");
                act = await getActivityRow(env, "trip" + num.padStart(3, "0")).catch(() => null);
                if (!act) {
                  await replyLine(env, ev.replyToken, [{ type: "text",
                    text: `找不到編號 ${num} 的活動，測試活動未變更。請輸入如「/測試11」。` }]);
                  continue;
                }
              } else {
                act = await boundActivityForGroup(env, ev.source && (ev.source.groupId || ev.source.roomId))
                  || (await ongoingActivities(env, 1))[0] || null;
              }
              if (!act) {
                await replyLine(env, ev.replyToken, [{ type: "text",
                  text: "目前沒有進行中的活動可測試，請用「/測試編號」指定活動，如「/測試11」。" }]);
                continue;
              }
              const expiresAt = new Date(Date.now() + 3600 * 1000).toISOString();
              await env.DB.prepare(`INSERT INTO manager_test_mode (user_id,activity_id,enabled_at,expires_at)
                VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET
                activity_id=excluded.activity_id,enabled_at=excluded.enabled_at,expires_at=excluded.expires_at`)
                .bind(uid, act.id, nowIso(), expiresAt).run();
              const numLabel = (s(act.id).match(/(\d+)$/) || [])[1];
              await replyLine(env, ev.replyToken, [{ type: "text", text:
                `🧪 測試模式已開啟（1 小時，${new Date(expiresAt).toLocaleTimeString("zh-TW", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hour12: false })} 到期）\n測試活動：${numLabel ? "行程" + Number(numLabel) + " " : ""}${s(act.title) || act.id}\n` +
                "現在到一對一聊天室也能用群組專用指令：/調查、/點歌、/分組、/繳費、/天氣、/潮汐、/拍星空、/日出、/日落（/小飛機、/活動相簿、/匿名照片、/報到 也會以此活動回覆）。\n" +
                "切換活動：/測試編號（如 /測試19）；關閉：/測試關閉" }]);
            }
          } catch (e) {
            console.error("test command failed", String(e && e.message || e));
            await replyLine(env, ev.replyToken, [{ type: "text",
              text: "🧪 測試模式設定失敗，請稍後再試一次「/測試」。" }]);
          }
        }
        continue;
      }
      // /行程（v182 改版）：一格原文 Flex 卡。
      // /行程＝所有未結束活動（日期近→遠，摘要卡 carousel 最多 10 頁，超過提示月份查詢）；
      // /行程 2026/6＝該月所有活動；/行程11＝行程11 原文卡（同阿清旅遊11）；
      // /行程 第2天、/當日行程＝保留舊單日卡（綁定群組）。到處可用，不依賴綁定（暫定）。
      const monthCmd = cmd.match(/^\/行程\s*(\d{4})\/(\d{1,2})$/);
      const tripCmd = cmd.match(/^\/行程\s*(\d{1,4})$/);
      const dayCmd = cmd.match(/^\/(?:行程|當日行程)(?:\s*第\s*(\d{1,2})\s*天)?$/);
      if (monthCmd || tripCmd || dayCmd) {
        let boundAct = null;
        try {
          await ensureActivityOriginalColumn(env).catch(() => {});
          const explicitDay = dayCmd && (cmd.startsWith("/當日行程") || dayCmd[1]);
          if (explicitDay) {
            boundAct = await effectiveBoundActivity(env, ev);
            if (!boundAct) {
              await replyUnboundGroup(env, ev.replyToken, cmd);
            } else {
              const totalDays = activityDayCount(boundAct);
              const day = dayCmd[1] ? Number(dayCmd[1]) : currentDayNumber(boundAct);
              if (!day || (totalDays > 0 && day > totalDays)) {
                await replyLine(env, ev.replyToken, [{ type: "text", text: `無第${day}天行程` }]);
              } else {
                await replyFlexOrText(env, ev.replyToken, `第 ${day} 天行程`,
                  await buildDayFlexCarousel(env, boundAct, day),
                  `第 ${day} 天行程\n${liffUrl(env, `page=day&id=${encodeURIComponent(boundAct.id)}&day=${day}`)}`);
              }
            }
          } else if (tripCmd) {
            const num = String(Number(tripCmd[1]));
            const act = await getActivityRow(env, "trip" + num.padStart(3, "0")).catch(() => null);
            if (!act) {
              await replyLine(env, ev.replyToken, [{ type: "text",
                text: `找不到行程${num}。輸入「/行程」看所有未結束活動。` }]);
            } else {
              await replyFlexOrText(env, ev.replyToken, `${tripNumberLabel(act)} ${s(act.title)}`.slice(0, 100),
                originalFlexCarousel(env, [act]),
                `${tripNumberLabel(act)} ${s(act.title)}\n${liffUrl(env, `page=detail&id=${encodeURIComponent(act.id)}`)}`);
            }
          } else {
            let acts, title, emptyText;
            if (monthCmd) {
              const year = monthCmd[1], month = Number(monthCmd[2]);
              if (month < 1 || month > 12) {
                await replyLine(env, ev.replyToken, [{ type: "text",
                  text: "月份不正確，請輸入如「/行程 2026/6」。" }]);
                continue;
              }
              const ym = `${year}-${String(month).padStart(2, "0")}`;
              acts = (await allActivitiesSorted(env))
                .filter((a) => s(a.event_date).slice(0, 7) === ym);
              title = `${year}/${month} 活動行程`;
              emptyText = `${year}/${month} 目前沒有活動。輸入「/行程」看所有未結束活動。`;
            } else {
              const today = todayTaipei();
              acts = (await allActivitiesSorted(env))
                .filter((a) => !s(a.event_date) || activityEndDate(a) >= today);
              title = "未結束活動行程";
              emptyText = "目前沒有未結束的活動，敬請期待下一團！";
            }
            if (!acts.length) {
              await replyLine(env, ev.replyToken, [{ type: "text", text: emptyText }]);
            } else {
              const shown = acts.slice(0, 10);
              const summaryLevel = await getSummaryLevel(env);
              const messages = [{ type: "flex", altText: title,
                contents: originalSummaryCarousel(env, shown, summaryLevel) }];
              if (acts.length > shown.length) {
                messages.push({ type: "text",
                  text: `共 ${acts.length} 個活動，先列最近 ${shown.length} 個。用「/行程 2026/6」可查指定月份。` });
              }
              const sent = await replyLine(env, ev.replyToken, messages);
              if (!sent.ok && !sent.skipped) {
                await replyLine(env, ev.replyToken, [{ type: "text",
                  text: title + "\n" + shown.map((a) =>
                    `${tripNumberLabel(a)} ${s(a.title)}\n${liffUrl(env, `page=detail&id=${encodeURIComponent(a.id)}`)}`).join("\n") }]);
              }
            }
          }
        } catch (e) {
          console.error("day command failed", String(e && e.message || e));
          await replyLine(env, ev.replyToken, [{ type: "text",
            text: "⚠️ 行程讀取失敗，請稍後再輸入 /行程。" }]);
        }
        continue;
      }
      // /烤肉、/烤肉1、/烤肉 1：綁定活動群組專用，未綁定回未綁定 Flex；
      // /測試 模式一對一可用（effectiveBoundActivity 已處理）。
      const bbqCmd = cmd.match(/^\/(?:烤肉|分組)\s*(\d{1,3})?$/);
      if (bbqCmd) {
        let boundAct = null;
        try {
          boundAct = await effectiveBoundActivity(env, ev);
          if (!boundAct) {
            await replyUnboundGroup(env, ev.replyToken, cmd);
          } else {
            const data = await bbqCommandData(env, boundAct);
            if (!data.groupEnabled) {
              await replyLine(env, ev.replyToken, [{ type: "text",
                text: "此活動尚未開放分組，管理者設定分組名稱後才可組隊。" }]);
            } else if (!bbqCmd[1]) {
              await replyFlexOrText(env, ev.replyToken, "分組總覽",
                bbqOverviewFlex(env, boundAct, data), bbqOverviewText(env, boundAct, data));
            } else {
              const seq = Number(bbqCmd[1]);
              const team = data.teams.find((t) => t.seq === seq);
              if (!team) {
                const seqs = data.teams.map((t) => t.seq).join("、");
                await replyLine(env, ev.replyToken, [{ type: "text", text:
                  data.teams.length
                    ? `目前沒有第 ${seq} 組（共 ${data.teams.length} 隊，組別：${seqs}）。輸入「/分組」看全部隊伍。`
                    : "目前還沒有隊伍。輸入「/分組」可以開第一隊。" }]);
              } else {
                await replyFlexOrText(env, ev.replyToken, `第 ${seq} 組組隊情形`,
                  bbqTeamFlex(env, boundAct, data, team), bbqTeamText(env, boundAct, team, data.groupName));
              }
            }
          }
        } catch (e) {
          console.error("bbq command failed", String(e && e.message || e));
          await replyLine(env, ev.replyToken, [{ type: "text", text: boundAct
            ? `分組組隊\n${bbqListUrl(env, boundAct)}`
            : "⚠️ 此群組尚未綁定，「/分組」指令無法使用。請管理員點「綁定群組」按鈕，將此群組綁定到活動後再試。" }]);
        }
        continue;
      }
      // /繳費：綁定活動群組專用（/測試 模式一對一可用）；回 4 頁 carousel
      // （總覽／匯款說明含 clipboard 複製帳號／線上支付／主辦人選單），未綁定不回任何繳費內容。
      if (cmd === "/繳費") {
        let boundAct = null;
        try {
          boundAct = await effectiveBoundActivity(env, ev);
          if (!boundAct) {
            await replyUnboundGroup(env, ev.replyToken, "/繳費");
          } else {
            await ensureActivityBankColumns(env).catch(() => {});
        await ensureActivityOriginalColumn(env).catch(() => {});
            const act = (await getActivityRow(env, boundAct.id)) || boundAct;
            await replyFlexOrText(env, ev.replyToken, "繳費資訊",
              paymentFlexCarousel(env, act), paymentCommandText(env, act));
          }
        } catch (e) {
          console.error("payment command failed", String(e && e.message || e));
          await replyLine(env, ev.replyToken, [{ type: "text", text: boundAct
            ? "💰 繳費資訊讀取失敗，請稍後再輸入 /繳費。"
            : "⚠️ 此群組尚未綁定，「/繳費」指令無法使用。請管理員點「綁定群組」按鈕，將此群組綁定到活動後再試。" }]);
        }
        continue;
      }
      // /天氣：綁定活動群組專用（/測試 模式一對一可用）；活動期間逐日地點天氣 Flex
      if (cmd === "/天氣") {
        let boundAct = null;
        try {
          boundAct = await effectiveBoundActivity(env, ev);
          if (!boundAct) {
            await replyUnboundGroup(env, ev.replyToken, "/天氣");
          } else {
            const act = (await getActivityRow(env, boundAct.id).catch(() => null)) || boundAct;
            // 一對一能查到綁定活動＝/測試 模式，不受 4 小時冷卻限制、每次重查
            const bypassCooldown = !(ev.source && (ev.source.groupId || ev.source.roomId));
            let meta = bypassCooldown ? null : await queryCacheGet(env, act.id, "/天氣");
            if (meta && Array.isArray(meta.data)) meta = null; // 舊版留底無台北/衣物資料，重查一次
            let result = meta ? meta.data : await activityWeather(act, { taipei: true });
            if (result.error) {
              await replyLine(env, ev.replyToken, [{ type: "text", text: "🌦️ " + result.error, quickReply: QUERY_QUICK_REPLY }]);
            } else {
              if (!meta) meta = { at: await queryCachePut(env, act.id, "/天氣", result), cached: false };
              await replyFlexOrText(env, ev.replyToken,
                `${tripNumberLabel(act)} 天氣`.slice(0, 100),
                weatherFlexCarousel(env, act, result, meta),
                weatherText(act, result.rows) + "\n" + weatherAdviceText(result) + "\n" + queryTimeTaipei(meta.at, meta.cached),
                QUERY_QUICK_REPLY);
              // 背景預查潮汐+星空存 D1，之後點 quick reply 秒回留底
              backgroundPrefetch(ctx, env, act, "/天氣");
            }
          }
        } catch (e) {
          console.error("weather command failed", String(e && e.message || e));
          await replyLine(env, ev.replyToken, [{ type: "text",
            text: "🌦️ 天氣查詢失敗，請稍後再輸入 /天氣。" }]);
        }
        continue;
      }

      // /日出 /日落（v217，v218 永久留底）：綁定活動群組專用（/測試 模式一對一可用）；
      // 查過就留存不重算（/測試 也不重查），行程指紋變了才重算；背景預查其餘指令
      if (cmdNorm === "/日出" || cmdNorm === "/日落") {
        let boundAct = null;
        try {
          boundAct = await effectiveBoundActivity(env, ev);
          if (!boundAct) {
            await replyUnboundGroup(env, ev.replyToken, cmdNorm);
          } else {
            const act = (await getActivityRow(env, boundAct.id).catch(() => null)) || boundAct;
            const ensured = await ensureSunResult(env, act, cmdNorm);
            let meta = ensured.meta;
            let result = ensured.result;
            if (result.error) {
              await replyLine(env, ev.replyToken, [{ type: "text",
                text: (cmdNorm === "/日出" ? "🌅 " : "🌇 ") + result.error, quickReply: QUERY_QUICK_REPLY }]);
            } else {
              if (!meta) meta = { at: new Date().toISOString(), cached: false, permanent: false };
              await replyFlexOrText(env, ev.replyToken,
                `${tripNumberLabel(act)} ${cmdNorm.slice(1)}`.slice(0, 100),
                sunFlexCarousel(env, act, result, meta, cmdNorm),
                sunText(act, result, cmdNorm) + "\n" + queryTimeTaipei(meta.at, meta.cached, meta.permanent),
                QUERY_QUICK_REPLY);
              backgroundPrefetch(ctx, env, act, cmdNorm);
            }
          }
        } catch (e) {
          console.error("sun command failed", String(e && e.message || e));
          await replyLine(env, ev.replyToken, [{ type: "text",
            text: (cmdNorm === "/日出" ? "🌅 日出" : "🌇 日落") + "查詢失敗，請稍後再輸入 " + cmdNorm + "。" }]);
        }
        continue;
      }
      // /潮汐（/海象 同義）/拍星空（/拍星星 /星星 /星空 /銀河 同義）：綁定活動群組專用（/測試 模式一對一可用）
      if (["/潮汐", "/海象", "/拍星空", "/拍星星", "/星星", "/星空", "/銀河", "/查星空"].includes(cmd)) {
        let boundAct = null;
        try {
          boundAct = await effectiveBoundActivity(env, ev);
          if (!boundAct) {
            await replyUnboundGroup(env, ev.replyToken, cmd);
          } else {
            await ensureActivityOriginalColumn(env).catch(() => {});
            const act = (await getActivityRow(env, boundAct.id).catch(() => null)) || boundAct;
            // 一對一能查到綁定活動＝/測試 模式，不受 4 小時冷卻限制、每次重查
            const bypassCooldown = !(ev.source && (ev.source.groupId || ev.source.roomId));
            if (cmd === "/潮汐" || cmd === "/海象") {
              let meta = bypassCooldown ? null : await queryCacheGet(env, act.id, "/潮汐");
              if (meta && Array.isArray(meta.data)) meta = null; // 舊版留底無海象資料，重查一次
              let result = meta ? meta.data : await activityTide(act);
              if (result.error) {
                await replyLine(env, ev.replyToken, [{ type: "text", text: "🌊 " + result.error, quickReply: QUERY_QUICK_REPLY }]);
              } else {
                if (!meta) meta = { at: await queryCachePut(env, act.id, "/潮汐", result), cached: false };
                await replyFlexOrText(env, ev.replyToken,
                  `${tripNumberLabel(act)} 潮汐・海象`.slice(0, 100),
                  tideFlexCarousel(env, act, result, meta),
                  tideText(act, result.rows) + "\n" + seaText(result) + "\n" + queryTimeTaipei(meta.at, meta.cached),
                  QUERY_QUICK_REPLY);
                backgroundPrefetch(ctx, env, act, "/潮汐");
              }
            } else if (cmd === "/查星空") {
              // 取回留底結果；還在算提示稍後再查，失敗提示重打
              const job = await galaxyJobGet(env, act.id);
              let result = null;
              if (job && job.status === "done" && job.result) {
                try { const d = JSON.parse(job.result);
                  result = { text: d.text, pages: parseGalaxyPages(d.text), astro: d.astro || [],
                    at: d.at, cached: Date.now() - Date.parse(d.at) > 5 * 60000 }; } catch {}
              }
              if (!result) result = await galaxyCacheGet(env, act.id);
              if (result) {
                if (!result.astro || !result.astro.length)
                  result.astro = await activityAstro(act).catch(() => []);
                await replyFlexOrText(env, ev.replyToken,
                  `${tripNumberLabel(act)} 拍星空評估`.slice(0, 100),
                  galaxyFlexCarousel(env, act, result),
                  `🌌 ${tripNumberLabel(act)} 拍星空評估\n` +
                    galaxyResultText(result).slice(0, 4000) + "\n" +
                    astroSections(result.astro).map((sec) => sec.heading + "\n" + sec.lines.join("\n")).join("\n") +
                    "\n" + queryTimeTaipei(result.at, result.cached),
                  GALAXY_QUICK_REPLY);
              } else if (job && (job.status === "pending" || job.status === "running")) {
                await replyLine(env, ev.replyToken, [{ type: "text",
                  text: "🌌 拍星空評估還在處理中，請稍等約 1 分鐘再按下方「/查星空」取結果。",
                  quickReply: GALAXY_QUICK_REPLY }]);
              } else if (job && job.status === "error") {
                await replyLine(env, ev.replyToken, [{ type: "text",
                  text: "🌌 " + (job.error || "拍星空評估失敗") + "\n請再打 /拍星空 重新查詢。",
                  quickReply: GALAXY_QUICK_REPLY }]);
              } else {
                await replyLine(env, ev.replyToken, [{ type: "text",
                  text: "🌌 目前沒有拍星空評估結果，請先打 /拍星空 查詢。",
                  quickReply: GALAXY_QUICK_REPLY }]);
              }
            } else {
              // 冷卻內（綁定群組）直接回留底 Flex；需重查時先文字回處理中，
              // 背景計算存留底，/查星空 取回（AI 慢不再卡 replyToken/waitUntil）
              const cached = bypassCooldown ? null : await galaxyCacheGet(env, act.id);
              if (cached) {
                cached.astro = await activityAstro(act).catch(() => []);
                await replyFlexOrText(env, ev.replyToken,
                  `${tripNumberLabel(act)} 拍星空評估`.slice(0, 100),
                  galaxyFlexCarousel(env, act, cached),
                  `🌌 ${tripNumberLabel(act)} 拍星空評估\n` +
                    astroSections(cached.astro).map((sec) => sec.heading + "\n" + sec.lines.join("\n")).join("\n") + "\n" +
                    galaxyResultText(cached).slice(0, 4000) +
                    "\n" + queryTimeTaipei(cached.at, true),
                  GALAXY_QUICK_REPLY);
              } else if (!(await queryCacheGet(env, act.id, "/天氣"))) {
                // 第一次打星空無天氣留底：先請查天氣，背景已丟查天氣流程
                // （天氣存 D1 後接著預查潮汐+星空），查完天氣再打 /查星空 取結果
                await replyLine(env, ev.replyToken, [{ type: "text",
                  text: "🌌 請先查天氣，再查星空。\n已在背景幫你查詢天氣（並預查潮汐與星空），請按下方「/天氣」看天氣，約 1 分鐘後再按「/查星空」取星空評估。",
                  quickReply: { items: ["/天氣","/查星空","/潮汐","/拍星空","/日出","/日落"].map((c) => ({
                    type: "action", action: { type: "message", label: c, text: c } })) } }]);
                backgroundPrefetch(ctx, env, act, null);
              } else {
                const { existing } = await galaxyJobStart(env, act.id);
                await replyLine(env, ev.replyToken, [{ type: "text",
                  text: existing
                    ? "🌌 拍星空評估正在處理中，不用重複查詢。約 1 分鐘後按下方「/查星空」取結果。"
                    : "🌌 正在處理你的查詢（AI 評估約需數十秒），完成後按下方「/查星空」取結果。",
                  quickReply: GALAXY_QUICK_REPLY }]);
                // 回覆已送出，同一背景工作接著算；若被取消，cron 會接手 pending 工作
                await runGalaxyJob(env, act.id)
                  .catch((e) => console.error("galaxy job failed", String(e && e.message || e)));
              }
            }
          }
        } catch (e) {
          console.error("tide/galaxy command failed", String(e && e.message || e));
          await replyLine(env, ev.replyToken, [{ type: "text",
            text: (e instanceof ApiError ? "🌌 " + e.message
              : (cmd === "/潮汐" || cmd === "/海象") ? "🌊 潮汐查詢失敗，請稍後再輸入 /潮汐。"
              : "🌌 拍星空評估失敗，請稍後再輸入 /拍星空。") }]);
        }
        continue;
      }
      // /住宿（v223）：群組只回提示卡（此指令群組不可用＋官方帳號按鈕，不推播）；
      // 一對一直接回自己每晚卡（/住宿11 指定活動，否則測試模式/最近有住宿名單的進行中活動）。
      const lodgingCmd = cmd.match(/^\/住宿\s*(\d{1,4})?$/);
      if (lodgingCmd) {
        try {
          const uid = s(ev.source && ev.source.userId).trim();
          const gid = ev.source && (ev.source.groupId || ev.source.roomId);
          let act = null;
          if (lodgingCmd[1]) act = await getActivityRow(env, "trip" + String(Number(lodgingCmd[1])).padStart(3, "0")).catch(() => null);
          if (!act) act = await effectiveBoundActivity(env, ev);
          if (!act && !gid) {
            for (const a of await ongoingActivities(env, 10)) {
              if ((await lodgingData(env, a.id)).length) { act = a; break; }
            }
          }
          if (!act) {
            if (gid) await replyUnboundGroup(env, ev.replyToken, "/住宿");
            else await replyLine(env, ev.replyToken, [{ type: "text",
              text: "🛏️ 目前沒有已匯入住宿名單的進行中活動。" }]);
          } else if (gid) {
            const tripNo = Number(String(act.id).replace(/\D/g, "")) || "";
            await replyFlexOrText(env, ev.replyToken, "住宿分房", await lodgingEntryBubble(env, act),
              `🛏️ 此指令群組不可用。請到 LINE 官方帳號「活動管理小幫手」一對一聊天室輸入「/住宿${tripNo}」查看你每晚跟誰睡。`);
          } else {
            const r = await sendMyLodging(env, act, uid, { replyToken: ev.replyToken });
            if (r.error) await replyLine(env, ev.replyToken, [{ type: "text", text: "🛏️ " + r.error }]);
          }
        } catch (e) {
          console.error("lodging command failed", String(e && e.message || e));
          await replyLine(env, ev.replyToken, [{ type: "text",
            text: "🛏️ 住宿查詢失敗，請稍後再輸入 /住宿。" }]);
        }
        continue;
      }
      if (cmd.startsWith("/") && ["指令","說明","調查","點歌","我的活動","小飛機","報到"].includes(cmdName)) {
        const boundAct = await effectiveBoundActivity(env, ev);
        if (cmdName === "指令" || cmdName === "說明") {
          await replyFlexOrText(env, ev.replyToken, "可用指令", commandListBubble(env),
            commandListText());
        } else if (["調查","點歌"].includes(cmdName) && !boundAct) {
          // 限定綁定活動使用：未綁定（含一對一）不列活動輪播，回未綁定 Flex
          await replyUnboundGroup(env, ev.replyToken, "/" + cmdName);
        } else if (cmdName === "我的活動") {
          await replyFlexOrText(env, ev.replyToken, "我的活動",
            entryFlexBubble(env, { title: "👤 我的活動", hero: false,
              desc: "已參加、候補中、分享紀錄與觀看紀錄都在這裡。",
              buttons: [{ label: "查看我的活動", uri: liffUrl(env, "page=me") }] }),
            "我的活動\n" + liffUrl(env, "page=me"));
        } else if (cmdName === "調查") {
          const polls = await openPolls(env, boundAct && boundAct.id);
          if (!polls.length) {
            await replyFlexOrText(env, ev.replyToken, "目前沒有進行中的調查",
              notOpenFlexBubble("🗳️ 調查", "目前沒有進行中的調查，發起後再輸入「/調查」即可參加。", boundAct, env),
              "🗳️ 目前沒有進行中的調查。");
          } else {
            const bubbles = polls.map((p) => pollEntryBubble(env, p, s(p.act_title)));
            await replyFlexOrText(env, ev.replyToken, "進行中的調查",
              bubbles.length === 1 ? bubbles[0] : { type: "carousel", contents: bubbles },
              "進行中的調查\n" + polls.map((p) => `${s(p.title)}\n${liffUrl(env, `page=poll&pollId=${p.id}&activityId=${encodeURIComponent(p.activity_id)}`)}`).join("\n"));
          }
        } else if (cmdName === "小飛機" && boundAct) {
          await replyFlexOrText(env, ev.replyToken, "照片自動備份到小飛機",
            backupFlexCarousel(env, boundAct),
            "照片自動備份到小飛機\n" + liffUrl(env, `page=backup&id=${encodeURIComponent(boundAct.id)}`));
        } else {
          // 點歌/報到/小飛機（一對一）：活動入口輪播
          const acts = boundAct ? [boundAct] : await ongoingActivities(env, 5);
          const bubbles = [], lines = [];
          for (const a of acts) {
            if (cmdName === "點歌") {
              bubbles.push(songEntryBubble(env, a));
              lines.push(`${s(a.title)}\n${liffUrl(env, `page=song&activityId=${encodeURIComponent(a.id)}`)}`);
            } else if (cmdName === "小飛機") {
              bubbles.push(entryFlexBubble(env, { title: "✈️ 照片備份到小飛機", act: a,
                desc: "群組照片自動備份到小飛機（Telegram），不同意或查看請點進去。",
                buttons: [
                  { label: "不同意", color: "#D8572A", uri: liffUrl(env, `page=backup&id=${encodeURIComponent(a.id)}&action=optout`) },
                  { label: "查看小飛機", color: "#2F7A72", uri: liffUrl(env, `page=backup&id=${encodeURIComponent(a.id)}&action=view`) },
                ] }));
              lines.push(`${s(a.title)}\n${liffUrl(env, `page=backup&id=${encodeURIComponent(a.id)}`)}`);
            } else if (cmdName === "報到") {
              const round = await latestCheckinRound(env, a.id);
              if (round) {
                bubbles.push(checkinEntryBubble(env, a, round));
                const liffId = env.LIFF_ID || LIFF_ID_FALLBACK;
                lines.push(`${s(a.title)}\nhttps://liff.line.me/${liffId}/register.html?activityId=${encodeURIComponent(a.id)}&view=checkin&round=${round}&gate=leader`);
              }
            }
          }
          const label = { "點歌": "車上點歌", "小飛機": "照片備份到小飛機", "報到": "上車報到" }[cmdName];
          if (!bubbles.length) {
            const desc = cmdName === "報到"
              ? "目前沒有進行中的報到調查，車長建立後再輸入「/報到」即可報到。"
              : "目前沒有進行中的活動，敬請期待下一團！";
            await replyFlexOrText(env, ev.replyToken, label,
              notOpenFlexBubble(label, desc, boundAct, env), desc);
          } else {
            await replyFlexOrText(env, ev.replyToken, label,
              bubbles.length === 1 ? bubbles[0] : { type: "carousel", contents: bubbles },
              label + "\n" + lines.join("\n"));
          }
        }
        continue;
      }
      const isPhotosCmd = cmd === "/活動相簿";
      const isAnonCmd = ["/匿名照片","/匿名板"].includes(cmd);
      if (isPhotosCmd || isAnonCmd) {
        const label = isPhotosCmd ? "活動相簿" : "匿名照片牆";
        const page = isPhotosCmd ? "photos" : "anon";
        const bubbleOf = isPhotosCmd ? photosFlexBubble : anonFlexBubble;
        const boundAct = await effectiveBoundActivity(env, ev);
        let acts = boundAct ? [boundAct] : await ongoingActivities(env, 5);
        if (isAnonCmd) {
          const enabled = [];
          for (const a of acts) {
            const st = await anonSettings(env, a.id).catch(() => ({ enabled: false }));
            if (st.enabled) enabled.push(a);
          }
          acts = enabled;
        }
        if (!acts.length) {
          if (isAnonCmd) {
            // 未開啟也回 Flex 卡（不純文字）：綁定活動顯示該活動；未綁/一對一顯示目前未開啟
            const sent = await replyLine(env, ev.replyToken, [
              { type: "flex", altText: "匿名照片牆目前未開啟",
                contents: anonNotOpenFlexBubble(env, boundAct) }]);
            if (!sent.ok && !sent.skipped) await replyLine(env, ev.replyToken,
              [{ type: "text", text: "🕶️ 匿名照片牆目前未開啟。" }]);
          } else {
            await replyLine(env, ev.replyToken, [{ type: "text",
              text: "目前沒有進行中的活動，敬請期待下一團！" }]);
          }
        } else {
          const contents = acts.length === 1 ? bubbleOf(env, acts[0])
            : { type: "carousel", contents: acts.map((a) => bubbleOf(env, a)) };
          const sent = await replyLine(env, ev.replyToken, [
            { type: "flex", altText: label, contents }]);
          if (!sent.ok && !sent.skipped) await replyLine(env, ev.replyToken,
            [{ type: "text", text: label + "\n" + acts.map((a) =>
              `${s(a.title)}\n${liffUrl(env, `page=${page}&id=${encodeURIComponent(a.id)}`)}`).join("\n") }]);
        }
        continue;
      }
      const tourCmd = cmd.match(/^阿清旅遊\s*(?:(\d{4})\/(\d{1,2})|(\d{1,4}))?$/);
      if (!tourCmd) continue;
      await ensureActivityOriginalColumn(env).catch(() => {});
      let results, tourTitle = "阿清旅遊・進行中活動";
      if (tourCmd[1]) {
        const year = tourCmd[1], month = Number(tourCmd[2]);
        if (month < 1 || month > 12) {
          await replyLine(env, ev.replyToken, [{ type: "text",
            text: "月份不正確，請輸入如「阿清旅遊 2026/2」。" }]);
          continue;
        }
        const ym = `${year}-${String(month).padStart(2, "0")}`;
        tourTitle = `阿清旅遊・${year}/${month} 活動`;
        const { results: monthActs } = await env.DB.prepare(
          `${ACTIVITY_SELECT} WHERE substr(a.event_date,1,7)=? ORDER BY a.event_date, a.id LIMIT 10`
        ).bind(ym).all();
        results = monthActs || [];
        if (!results.length) {
          await replyLine(env, ev.replyToken, [{ type: "text",
            text: `${year}/${month} 目前沒有活動。輸入「阿清旅遊」可看進行中活動。` }]);
          continue;
        }
      } else if (tourCmd[3]) {
        const num = tourCmd[3].replace(/^0+(?=\d)/, "");
        const wantedId = "trip" + num.padStart(3, "0");
        const one = await getActivityRow(env, wantedId).catch(() => null);
        if (!one) {
          await replyLine(env, ev.replyToken, [{ type: "text",
            text: `找不到編號 ${num} 的活動（${wantedId}）。輸入「阿清旅遊」可看進行中活動。` }]);
          continue;
        }
        results = [one];
      } else {
        results = await ongoingActivities(env, 10);
      }
      if (!results.length) {
        await replyLine(env, ev.replyToken, [
          { type: "text", text: "目前沒有進行中的活動，敬請期待下一團！\n輸入「阿清旅遊」可隨時查詢最新活動。" },
        ]);
      } else {
        const tokens = {};
        for (const r of results) {
          tokens[r.id] = await issueShareToken(env, {
            activityId: r.id, purpose: "activity_detail",
            createdBy: "webhook", createdByName: "阿清旅遊指令",
          }).catch(() => null);
        }
        const sent = await replyLine(env, ev.replyToken, [
          { type: "flex", altText: tourTitle,
            contents: results.length === 1 ? activityFlexBubble(env, results[0], tokens[results[0].id]) : { type: "carousel", contents: results.map((r) => activityFlexBubble(env, r, tokens[r.id])) } },
        ]);
        if (!sent.ok && !sent.skipped) {
          // Flex 被 LINE 拒絕時 fallback 純文字，確保指令至少有反應（replyToken 失敗後仍可用一次）
          const lines = results.map((r, i) => {
            const liffId = env.LIFF_ID || LIFF_ID_FALLBACK;
            return `${i + 1}. ${s(r.title)}\nhttps://liff.line.me/${liffId}/index.html?page=detail&id=${encodeURIComponent(r.id)}${tokens[r.id] ? `&st=${encodeURIComponent(tokens[r.id])}` : ""}`;
          });
          await replyLine(env, ev.replyToken, [{ type: "text", text: tourTitle + "\n" + lines.join("\n") }]);
        }
      }
    } catch (err) {
      console.error("line webhook event failed", String(err));
      await logWebhookDiag(env, "event_fail",
        [ev.type, s(ev.source?.type), String(err && err.message || err)].join(":"));
    }
  }
  })();
  if (ctx && ctx.waitUntil) ctx.waitUntil(processEvents); else await processEvents;
  return json({ ok: true });
}



// ---------- 烤肉組隊（自由參加、開隊招募、上限預設 10 人、隊長可調至 12 人） ----------
// 一人同時只能在一隊（bbq_members UNIQUE(activity_id,user_id)）；
// +N 同行者整組綁定（qty=含自己人數），加入/換隊用單一條件式 INSERT/UPDATE
// 原子檢查容量，兩人搶最後一位不會超額。表自動建立，免跑 SQL。
const BBQ_TAGS = ["自備飲料", "素食友善", "不吃牛", "海鮮", "親子", "喝酒"];
async function ensureBbqTables(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS bbq_teams (
    id TEXT PRIMARY KEY, activity_id TEXT NOT NULL, name TEXT NOT NULL,
    captain_id TEXT NOT NULL, captain_name TEXT DEFAULT '',
    capacity INTEGER NOT NULL DEFAULT 10, is_open INTEGER NOT NULL DEFAULT 1,
    locked INTEGER NOT NULL DEFAULT 0, tags_json TEXT DEFAULT '[]',
    note TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS bbq_members (
    id INTEGER PRIMARY KEY AUTOINCREMENT, activity_id TEXT NOT NULL,
    team_id TEXT NOT NULL, user_id TEXT NOT NULL, display_name TEXT DEFAULT '',
    qty INTEGER NOT NULL DEFAULT 1, companion_note TEXT DEFAULT '',
    is_grill INTEGER NOT NULL DEFAULT 0, joined_at TEXT NOT NULL,
    UNIQUE(activity_id, user_id))`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS bbq_settings (
    activity_id TEXT PRIMARY KEY, locked INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT DEFAULT '', updated_at TEXT NOT NULL)`).run();
  // 組別編號 seq：第N組 = 依建立順序，解散/合併後保留空號不遞補，
  // 避免 /烤肉3 之後指到不同隊。計數表保存下一號，刪隊不回收。
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS bbq_counters (
    activity_id TEXT PRIMARY KEY, next_seq INTEGER NOT NULL DEFAULT 1)`).run();
  const cols = await env.DB.prepare("PRAGMA table_info(bbq_teams)").all();
  if (!(cols.results || []).some((c) => c.name === "seq")) {
    await env.DB.prepare("ALTER TABLE bbq_teams ADD COLUMN seq INTEGER").run();
  }
  // 代建記錄：created_by 與 captain_id 不同 = 管理者代建（舊隊為空，不標示）
  if (!(cols.results || []).some((c) => c.name === "created_by")) {
    await env.DB.prepare("ALTER TABLE bbq_teams ADD COLUMN created_by TEXT DEFAULT ''").run();
  }
  if (!(cols.results || []).some((c) => c.name === "created_by_name")) {
    await env.DB.prepare("ALTER TABLE bbq_teams ADD COLUMN created_by_name TEXT DEFAULT ''").run();
  }
  const scols = await env.DB.prepare("PRAGMA table_info(bbq_settings)").all();
  if (!(scols.results || []).some((c) => c.name === "group_name")) {
    await env.DB.prepare("ALTER TABLE bbq_settings ADD COLUMN group_name TEXT DEFAULT ''").run();
  }
  if (!(scols.results || []).some((c) => c.name === "enabled")) {
    await env.DB.prepare("ALTER TABLE bbq_settings ADD COLUMN enabled INTEGER").run();
  }
  const mcols = await env.DB.prepare("PRAGMA table_info(bbq_members)").all();
  if (!(mcols.results || []).some((c) => c.name === "added_by")) {
    await env.DB.prepare("ALTER TABLE bbq_members ADD COLUMN added_by TEXT DEFAULT ''").run();
  }
  if (!(mcols.results || []).some((c) => c.name === "added_by_name")) {
    await env.DB.prepare("ALTER TABLE bbq_members ADD COLUMN added_by_name TEXT DEFAULT ''").run();
  }
  // 舊隊回填：seq 為空者依建立順序接在該活動目前最大號之後
  const unnumbered = await env.DB.prepare(
    "SELECT id, activity_id FROM bbq_teams WHERE seq IS NULL OR seq<=0 ORDER BY activity_id, created_at, id").all();
  const nextByAct = {};
  for (const t of unnumbered.results || []) {
    if (nextByAct[t.activity_id] === undefined) {
      const mx = await env.DB.prepare(
        "SELECT COALESCE(MAX(seq),0) m FROM bbq_teams WHERE activity_id=?").bind(t.activity_id).first();
      const counter = await env.DB.prepare(
        "SELECT next_seq FROM bbq_counters WHERE activity_id=?").bind(t.activity_id).first();
      nextByAct[t.activity_id] = Math.max(Number(mx && mx.m) || 0, (Number(counter && counter.next_seq) || 1) - 1) + 1;
    }
    await env.DB.prepare("UPDATE bbq_teams SET seq=? WHERE id=?")
      .bind(nextByAct[t.activity_id]++, t.id).run();
  }
  // 計數表與現有最大號對齊（只往前、不倒退）
  const maxes = await env.DB.prepare(
    "SELECT activity_id, COALESCE(MAX(seq),0) m FROM bbq_teams GROUP BY activity_id").all();
  for (const r of maxes.results || []) {
    await env.DB.prepare(`INSERT INTO bbq_counters (activity_id, next_seq) VALUES (?,?)
      ON CONFLICT(activity_id) DO UPDATE SET next_seq=MAX(next_seq, excluded.next_seq)`)
      .bind(r.activity_id, (Number(r.m) || 0) + 1).run();
  }
}
async function bbqNextSeq(env, activityId) {
  await env.DB.prepare(`INSERT INTO bbq_counters (activity_id, next_seq) VALUES (?,1)
    ON CONFLICT(activity_id) DO NOTHING`).bind(activityId).run();
  const row = await env.DB.prepare(
    "UPDATE bbq_counters SET next_seq=next_seq+1 WHERE activity_id=? RETURNING next_seq-1 AS seq")
    .bind(activityId).first();
  return Number(row && row.seq) || 1;
}
function bbqTeamObj(r, members, viewerId) {
  let tags = [];
  try { tags = JSON.parse(r.tags_json || "[]"); } catch { tags = []; }
  const total = members.reduce((a, m) => a + (Number(m.qty) || 1), 0);
  return {
    id: r.id, seq: Number(r.seq) || 0, activityId: r.activity_id, name: s(r.name),
    captainId: r.captain_id, captainName: s(r.captain_name),
    createdBy: s(r.created_by), createdByName: s(r.created_by_name),
    isProxyCreated: !!s(r.created_by) && r.created_by !== r.captain_id,
    capacity: Number(r.capacity) || 10, isOpen: !!r.is_open, locked: !!r.locked,
    tags: Array.isArray(tags) ? tags : [], note: s(r.note),
    total, remaining: Math.max(0, (Number(r.capacity) || 10) - total),
    isMine: members.some((m) => m.user_id === viewerId),
    isCaptain: r.captain_id === viewerId,
    members: members.map((m) => ({
      userId: m.user_id, displayName: s(m.display_name), qty: Number(m.qty) || 1,
      companionNote: s(m.companion_note), isGrill: !!m.is_grill,
      addedBy: s(m.added_by), addedByName: s(m.added_by_name),
      isProxyAdded: !!s(m.added_by) && m.added_by !== m.user_id,
      isCaptain: m.user_id === r.captain_id, joinedAt: m.joined_at,
    })),
    createdAt: r.created_at,
  };
}
function bbqGroupInfo(setting, teamCount) {
  const name = s(setting && setting.group_name).trim();
  // 已有隊伍的舊活動（trip011 烤肉）未設定時預設「烤肉」開放，不影響現況
  if (!name && teamCount > 0) return { groupName: "烤肉", groupEnabled: true };
  const enabled = !!name && !(setting && setting.enabled === 0);
  return { groupName: name, groupEnabled: enabled };
}
async function bbqState(env, activityId, user) {
  await ensureBbqTables(env);
  const [teams, members, setting, mgr] = await Promise.all([
    env.DB.prepare("SELECT * FROM bbq_teams WHERE activity_id=? ORDER BY created_at, id").bind(activityId).all(),
    env.DB.prepare("SELECT * FROM bbq_members WHERE activity_id=? ORDER BY joined_at, id").bind(activityId).all(),
    env.DB.prepare("SELECT locked, group_name, enabled FROM bbq_settings WHERE activity_id=?").bind(activityId).first(),
    isManagerUser(env, user.userId).catch(() => false),
  ]);
  const byTeam = {};
  for (const m of members.results || []) (byTeam[m.team_id] = byTeam[m.team_id] || []).push(m);
  const out = (teams.results || []).map((t) => bbqTeamObj(t, byTeam[t.id] || [], user.userId));
  // 未滿優先、快滿次之、已滿/鎖定最後；同級依建立順序
  out.sort((a, b) => {
    const rank = (t) => (!t.isOpen || t.locked || t.remaining <= 0) ? 2 : (t.remaining <= 2 ? 1 : 0);
    return rank(a) - rank(b) || String(a.createdAt).localeCompare(String(b.createdAt));
  });
  const mine = out.find((t) => t.isMine) || null;
  return {
    teams: out, myTeamId: mine ? mine.id : null, isManager: mgr,
    locked: !!(setting && setting.locked),
    ...bbqGroupInfo(setting, out.length),
    totalPeople: out.reduce((a, t) => a + t.total, 0), teamCount: out.length,
  };
}
function bbqNormTags(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((x) => s(x).trim()).filter((x) => BBQ_TAGS.includes(x)))].slice(0, 6);
}
function bbqNormCapacity(raw, fallback) {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return fallback;
  if (n > 12) throw new ApiError(400, "每隊上限最多 12 人");
  return Math.max(1, n);
}
async function handleBbq(request, env, activityId, seg, method, body) {
  const user = await authenticate(request, env);
  const displayName = user.displayName || s(body.displayName).slice(0, 50);
  await ensureBbqTables(env);
  const act = await getActivityRow(env, activityId);
  if (!act) throw new ApiError(404, "找不到這個活動");
  const at = nowIso();
  const setting = await env.DB.prepare("SELECT locked, group_name, enabled FROM bbq_settings WHERE activity_id=?")
    .bind(activityId).first();
  const globalLocked = !!(setting && setting.locked);
  const mgr = await isManagerUser(env, user.userId).catch(() => false);
  const teamId = seg[4] ? decodeURIComponent(seg[4]) : null;
  const action = seg[5] || "";
  const getTeam = async () => {
    const t = await env.DB.prepare("SELECT * FROM bbq_teams WHERE id=? AND activity_id=?")
      .bind(teamId, activityId).first();
    if (!t) throw new ApiError(404, "找不到這隊");
    return t;
  };
  const requireCaptainOrManager = (t) => {
    if (t.captain_id !== user.userId && !mgr) throw new ApiError(403, "只有隊長或管理者可以操作");
  };
  const assertUnlocked = () => {
    if (globalLocked && !mgr) throw new ApiError(409, "組隊已鎖定，不能再加入／退出／換隊");
  };

  if (method === "GET" && seg.length === 4) return json(await bbqState(env, activityId, user));

  // 分組設定（管理者）：設定名稱才開放；關閉後一般成員看不到、隊伍資料保留
  if (method === "POST" && teamId === "settings" && seg.length === 5) {
    if (!mgr) throw new ApiError(403, "只有管理者可以設定分組");
    const name = s(body.groupName).trim().slice(0, 20);
    const enabled = body.enabled === false ? 0 : 1;
    if (enabled && !name) throw new ApiError(400, "請先填分組名稱（例如：烤肉）");
    await env.DB.prepare(`INSERT INTO bbq_settings (activity_id,locked,group_name,enabled,updated_by,updated_at)
      VALUES (?,0,?,?,?,?) ON CONFLICT(activity_id) DO UPDATE SET group_name=excluded.group_name,
      enabled=excluded.enabled, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
      .bind(activityId, name, enabled, user.userId, at).run();
    return json({ ok: true, ...(await bbqState(env, activityId, user)) });
  }
  // 未開放分組：除管理者設定外擋下組隊相關操作
  {
    const tc = await env.DB.prepare("SELECT COUNT(*) c FROM bbq_teams WHERE activity_id=?").bind(activityId).first();
    if (!bbqGroupInfo(setting, Number(tc && tc.c) || 0).groupEnabled && !mgr) {
      throw new ApiError(403, "此活動尚未開放分組");
    }
  }

  // 管理者匯出名單（Excel/PDF 前端產生，資料先經此 API 管理者驗證）
  if (method === "GET" && teamId === "export" && seg.length === 5) {
    if (!mgr) throw new ApiError(403, "只有管理者可以匯出分組名單");
    const state = await bbqState(env, activityId, user);
    const teams = [...state.teams].sort((a, b) => (a.seq || 999) - (b.seq || 999));
    return json({
      ok: true,
      activity: { id: act.id, title: s(act.title), area: s(act.area), dateText: s(act.date_text) },
      exportedAt: formatTaipei(nowIso()),
      totalPeople: state.totalPeople, teamCount: state.teamCount, locked: state.locked, groupName: state.groupName,
      teams: teams.map((team) => ({
        seq: team.seq, name: team.name, captainName: team.captainName,
        total: team.total, capacity: team.capacity, remaining: team.remaining,
        tags: team.tags, note: team.note,
        members: team.members.map((m) => ({
          displayName: m.displayName, qty: m.qty, companionNote: m.companionNote,
          isCaptain: m.isCaptain, isGrill: m.isGrill, isProxyAdded: m.isProxyAdded,
        })),
      })),
    });
  }

  // 建立隊伍（已在某隊先擋下；條件式 INSERT 防併發重複組隊）
  if (method === "POST" && seg.length === 4) {
    assertUnlocked();
    const name = (s(body.name).trim() || `${displayName || "我"}的${s(setting && setting.group_name).trim() || "烤肉"}隊`).slice(0, 40);
    const capacity = bbqNormCapacity(body.capacity, 10);
    const isOpen = body.isOpen === false ? 0 : 1;
    const tags = bbqNormTags(body.tags);
    const note = s(body.note).trim().slice(0, 200);
    const id = "bbq" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const seq = await bbqNextSeq(env, activityId); // 已在隊被擋下時號碼作廢留空號，不回收
    const res = await env.DB.batch([
      env.DB.prepare(`INSERT INTO bbq_teams (id,activity_id,name,captain_id,captain_name,capacity,is_open,locked,tags_json,note,created_at,updated_at,seq,created_by,created_by_name)
        SELECT ?,?,?,?,?,?,?,0,?,?,?,?,?,?,?
        WHERE NOT EXISTS (SELECT 1 FROM bbq_members WHERE activity_id=? AND user_id=?)`)
        .bind(id, activityId, name, user.userId, displayName, capacity, isOpen,
          JSON.stringify(tags), note, at, at, seq, user.userId, displayName, activityId, user.userId),
      env.DB.prepare(`INSERT INTO bbq_members (activity_id,team_id,user_id,display_name,qty,companion_note,is_grill,joined_at)
        SELECT ?,?,?,?,?,?,0,? WHERE EXISTS (SELECT 1 FROM bbq_teams WHERE id=?)`)
        .bind(activityId, id, user.userId, displayName, 1, "", at, id),
    ]);
    if (!res[0].meta || res[0].meta.changes !== 1) {
      throw new ApiError(409, "你已經在一隊裡了，先退出原隊才能組新隊");
    }
    return json({ ok: true, teamId: id, ...(await bbqState(env, activityId, user)) });
  }

  // 管理者代建：隊長候選名單（報名者/綁定群組成員/活動成員/調查參加者/已知使用者）
  if (method === "GET" && teamId === "candidates" && seg.length === 5) {
    if (!mgr) throw new ApiError(403, "只有管理者可以代建隊伍");
    const q = s(new URL(request.url).searchParams.get("q")).trim().toLowerCase();
    const sources = [
      ["報名者", "SELECT user_id, display_name FROM registrations WHERE activity_id=? AND display_name<>''", [activityId]],
      ["群組成員", `SELECT g.user_id, g.display_name FROM group_members_seen g
        JOIN activity_group_bindings b ON b.group_id=g.group_id
        WHERE b.activity_id=? AND g.display_name<>'' AND g.left_at IS NULL`, [activityId]],
      ["活動成員", "SELECT user_id, display_name FROM activity_members WHERE activity_id=? AND display_name<>''", [activityId]],
      ["調查參加", `SELECT e.user_id, e.display_name FROM poll_entries e
        JOIN polls p ON p.id=e.poll_id WHERE p.activity_id=? AND e.display_name<>''`, [activityId]],
      ["已知使用者", "SELECT user_id, display_name FROM visits WHERE display_name<>'' ORDER BY ts DESC LIMIT 500", []],
    ];
    const byId = new Map();
    for (const [label, sql, args] of sources) {
      try {
        const rows = await env.DB.prepare(sql).bind(...args).all();
        for (const r of rows.results || []) {
          if (!r.user_id || !s(r.display_name)) continue;
          const cur = byId.get(r.user_id);
          if (!cur) byId.set(r.user_id, { userId: r.user_id, displayName: s(r.display_name), sources: [label] });
          else if (!cur.sources.includes(label)) cur.sources.push(label);
        }
      } catch { /* 該來源表未建就略過，不擋代建 */ }
    }
    const memberRows = await env.DB.prepare(
      `SELECT m.user_id, t.seq, t.name FROM bbq_members m JOIN bbq_teams t ON t.id=m.team_id
       WHERE m.activity_id=?`).bind(activityId).all();
    const inTeam = {};
    for (const r of memberRows.results || []) inTeam[r.user_id] = r;
    let list = [...byId.values()];
    if (q) list = list.filter((c) => c.displayName.toLowerCase().includes(q));
    list.sort((a, b) => (inTeam[a.userId] ? 1 : 0) - (inTeam[b.userId] ? 1 : 0)
      || a.displayName.localeCompare(b.displayName, "zh-Hant"));
    return json({ candidates: list.slice(0, 80).map((c) => ({
      ...c, inTeamSeq: inTeam[c.userId] ? Number(inTeam[c.userId].seq) || 0 : 0,
      inTeamName: inTeam[c.userId] ? s(inTeam[c.userId].name) : "",
    })) });
  }

  // 管理者代建隊伍：指定隊長（隊長佔 1 位、管理者不佔位）；鎖定時管理者仍可代建
  if (method === "POST" && teamId === "proxy-create" && seg.length === 5) {
    if (!mgr) throw new ApiError(403, "只有管理者可以代建隊伍");
    let captainId = s(body.captainId).trim();
    const captainName = s(body.captainName).trim().slice(0, 50);
    if (!captainName) throw new ApiError(400, "請先選擇隊長");
    // 佔位隊長：只填顯示名先建隊，真正的隊長加入後由管理者「設為隊長」轉移並移除佔位
    const isPlaceholder = !captainId;
    if (isPlaceholder) captainId = "bbq-placeholder-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const existing = isPlaceholder ? null : await env.DB.prepare(
      `SELECT t.seq, t.name FROM bbq_members m JOIN bbq_teams t ON t.id=m.team_id
       WHERE m.activity_id=? AND m.user_id=?`).bind(activityId, captainId).first();
    if (existing) {
      throw new ApiError(409, `${captainName} 已在第 ${existing.seq} 組「${existing.name}」，一人同時只能在一隊`);
    }
    const name = (s(body.name).trim() || `${captainName}的${s(setting && setting.group_name).trim() || "烤肉"}隊`).slice(0, 40);
    const capacity = bbqNormCapacity(body.capacity, 10);
    const isOpen = body.isOpen === false ? 0 : 1;
    const tags = bbqNormTags(body.tags);
    const note = s(body.note).trim().slice(0, 200);
    const id = "bbq" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const seq = await bbqNextSeq(env, activityId);
    const res = await env.DB.batch([
      env.DB.prepare(`INSERT INTO bbq_teams (id,activity_id,name,captain_id,captain_name,capacity,is_open,locked,tags_json,note,created_at,updated_at,seq,created_by,created_by_name)
        SELECT ?,?,?,?,?,?,?,0,?,?,?,?,?,?,?
        WHERE NOT EXISTS (SELECT 1 FROM bbq_members WHERE activity_id=? AND user_id=?)`)
        .bind(id, activityId, name, captainId, captainName, capacity, isOpen,
          JSON.stringify(tags), note, at, at, seq, user.userId, displayName, activityId, captainId),
      env.DB.prepare(`INSERT INTO bbq_members (activity_id,team_id,user_id,display_name,qty,companion_note,is_grill,joined_at)
        SELECT ?,?,?,?,?,?,0,? WHERE EXISTS (SELECT 1 FROM bbq_teams WHERE id=?)`)
        .bind(activityId, id, captainId, captainName, 1, "", at, id),
    ]);
    if (!res[0].meta || res[0].meta.changes !== 1) {
      throw new ApiError(409, `${captainName} 已在其他隊伍，一人同時只能在一隊`);
    }
    return json({ ok: true, teamId: id, ...(await bbqState(env, activityId, user)) });
  }

  // 管理者鎖定/解鎖整個組隊
  if (method === "POST" && teamId === "admin-lock" && seg.length === 5) {
    if (!mgr) throw new ApiError(403, "只有管理者可以鎖定組隊");
    await env.DB.prepare(`INSERT INTO bbq_settings (activity_id,locked,updated_by,updated_at)
      VALUES (?,?,?,?) ON CONFLICT(activity_id) DO UPDATE SET
      locked=excluded.locked, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
      .bind(activityId, body.locked ? 1 : 0, user.userId, at).run();
    return json({ ok: true, ...(await bbqState(env, activityId, user)) });
  }
  // 管理者合併：把 source 全員併入 target（容量檢查，條件式 UPDATE）
  if (method === "POST" && teamId === "merge" && seg.length === 5) {
    if (!mgr) throw new ApiError(403, "只有管理者可以合併隊伍");
    const sourceId = s(body.sourceId), targetId = s(body.targetId);
    if (!sourceId || !targetId || sourceId === targetId) throw new ApiError(400, "請選擇要合併的兩隊");
    const res = await env.DB.batch([
      env.DB.prepare(`UPDATE bbq_members SET team_id=?
        WHERE activity_id=? AND team_id=?
          AND EXISTS (SELECT 1 FROM bbq_teams WHERE id=? AND activity_id=?)
          AND (SELECT COALESCE(SUM(qty),0) FROM bbq_members WHERE team_id=?)
            + (SELECT COALESCE(SUM(qty),0) FROM bbq_members WHERE team_id=?)
            <= (SELECT capacity FROM bbq_teams WHERE id=?)`)
        .bind(targetId, activityId, sourceId, targetId, activityId, targetId, sourceId, targetId),
      env.DB.prepare(`DELETE FROM bbq_teams WHERE id=? AND activity_id=?
        AND NOT EXISTS (SELECT 1 FROM bbq_members WHERE team_id=?)`)
        .bind(sourceId, activityId, sourceId),
    ]);
    if (!res[1].meta || res[1].meta.changes !== 1) {
      throw new ApiError(409, "合併失敗：目標隊容量不足或隊伍不存在");
    }
    return json({ ok: true, ...(await bbqState(env, activityId, user)) });
  }
  // 退出（隊長退出：轉移給最早加入者，沒人就解散）
  if (method === "POST" && teamId === "leave" && seg.length === 5) {
    assertUnlocked();
    const mine = await env.DB.prepare("SELECT * FROM bbq_members WHERE activity_id=? AND user_id=?")
      .bind(activityId, user.userId).first();
    if (!mine) throw new ApiError(409, "你目前不在任何一隊");
    const team = await env.DB.prepare("SELECT * FROM bbq_teams WHERE id=?").bind(mine.team_id).first();
    if (team && team.captain_id === user.userId) {
      const next = await env.DB.prepare(
        "SELECT * FROM bbq_members WHERE team_id=? AND user_id<>? ORDER BY joined_at, id LIMIT 1")
        .bind(mine.team_id, user.userId).first();
      if (next) {
        await env.DB.batch([
          env.DB.prepare("UPDATE bbq_teams SET captain_id=?, captain_name=?, updated_at=? WHERE id=?")
            .bind(next.user_id, next.display_name, at, mine.team_id),
          env.DB.prepare("DELETE FROM bbq_members WHERE activity_id=? AND user_id=?")
            .bind(activityId, user.userId),
        ]);
      } else {
        await env.DB.batch([
          env.DB.prepare("DELETE FROM bbq_members WHERE team_id=?").bind(mine.team_id),
          env.DB.prepare("DELETE FROM bbq_teams WHERE id=?").bind(mine.team_id),
        ]);
      }
    } else {
      await env.DB.prepare("DELETE FROM bbq_members WHERE activity_id=? AND user_id=?")
        .bind(activityId, user.userId).run();
    }
    return json({ ok: true, ...(await bbqState(env, activityId, user)) });
  }

  if (!teamId) throw new ApiError(404, "找不到這隊");

  // 加入 / 換隊 / 調整 +N（單一條件式語句原子檢查容量）
  if (method === "POST" && action === "join" && seg.length === 6) {
    assertUnlocked();
    const qty = Math.max(1, Math.min(4, Math.round(Number(body.qty)) || 1));
    const companionNote = s(body.companionNote).trim().slice(0, 100);
    const mine = await env.DB.prepare("SELECT * FROM bbq_members WHERE activity_id=? AND user_id=?")
      .bind(activityId, user.userId).first();
    let changes = 0;
    if (mine) {
      // 已在隊（含換隊、改 +N）：隊長換隊等同退出原隊，先處理轉移/解散
      const oldTeam = await env.DB.prepare("SELECT * FROM bbq_teams WHERE id=?").bind(mine.team_id).first();
      const r = await env.DB.prepare(`UPDATE bbq_members SET team_id=?, qty=?, companion_note=?, display_name=?
        WHERE activity_id=? AND user_id=?
          AND EXISTS (SELECT 1 FROM bbq_teams t WHERE t.id=? AND t.activity_id=? AND t.is_open=1 AND t.locked=0)
          AND (SELECT COALESCE(SUM(qty),0) FROM bbq_members WHERE team_id=? AND user_id<>?) + ?
            <= (SELECT capacity FROM bbq_teams WHERE id=?)`)
        .bind(teamId, qty, companionNote, displayName, activityId, user.userId,
          teamId, activityId, teamId, user.userId, qty, teamId).run();
      changes = r.meta ? r.meta.changes : 0;
      if (changes === 1 && oldTeam && oldTeam.captain_id === user.userId && mine.team_id !== teamId) {
        const next = await env.DB.prepare(
          "SELECT * FROM bbq_members WHERE team_id=? ORDER BY joined_at, id LIMIT 1")
          .bind(mine.team_id).first();
        if (next) {
          await env.DB.prepare("UPDATE bbq_teams SET captain_id=?, captain_name=?, updated_at=? WHERE id=?")
            .bind(next.user_id, next.display_name, at, mine.team_id).run();
        } else {
          await env.DB.prepare("DELETE FROM bbq_teams WHERE id=?").bind(mine.team_id).run();
        }
      }
    } else {
      const r = await env.DB.prepare(`INSERT INTO bbq_members
          (activity_id,team_id,user_id,display_name,qty,companion_note,is_grill,joined_at)
        SELECT ?,?,?,?,?,?,0,?
        WHERE EXISTS (SELECT 1 FROM bbq_teams t WHERE t.id=? AND t.activity_id=? AND t.is_open=1 AND t.locked=0)
          AND (SELECT COALESCE(SUM(qty),0) FROM bbq_members WHERE team_id=?) + ?
            <= (SELECT capacity FROM bbq_teams WHERE id=?)`)
        .bind(activityId, teamId, user.userId, displayName, qty, companionNote, at,
          teamId, activityId, teamId, qty, teamId).run();
      changes = r.meta ? r.meta.changes : 0;
    }
    if (changes !== 1) {
      const t = await getTeam();
      if (!t.is_open || t.locked) throw new ApiError(409, "這隊已停止招募");
      throw new ApiError(409, `名額不足：這隊上限 ${t.capacity} 人，你這組共 ${qty} 人，整組加入會超額`);
    }
    return json({ ok: true, ...(await bbqState(env, activityId, user)) });
  }

  // 編輯隊伍（隊長/管理者）：隊名、上限（不小於目前人數）、公開招募、標籤、備註
  if (method === "PATCH" && seg.length === 5) {
    const t = await getTeam();
    requireCaptainOrManager(t);
    const cur = await env.DB.prepare("SELECT COALESCE(SUM(qty),0) AS n FROM bbq_members WHERE team_id=?")
      .bind(teamId).first();
    const capacity = body.capacity === undefined ? Number(t.capacity) : bbqNormCapacity(body.capacity, Number(t.capacity));
    if (capacity < (Number(cur.n) || 0)) throw new ApiError(409, `上限不能小於目前人數 ${cur.n}`);
    await env.DB.prepare(`UPDATE bbq_teams SET name=?, capacity=?, is_open=?, tags_json=?, note=?, updated_at=?
      WHERE id=? AND activity_id=?`)
      .bind((s(body.name).trim() || t.name).slice(0, 40), capacity,
        body.isOpen === undefined ? t.is_open : (body.isOpen ? 1 : 0),
        JSON.stringify(body.tags === undefined ? JSON.parse(t.tags_json || "[]") : bbqNormTags(body.tags)),
        body.note === undefined ? t.note : s(body.note).trim().slice(0, 200),
        at, teamId, activityId).run();
    return json({ ok: true, ...(await bbqState(env, activityId, user)) });
  }
  // 隊長鎖隊/解鎖（停止招募）
  if (method === "POST" && action === "lock" && seg.length === 6) {
    const t = await getTeam();
    requireCaptainOrManager(t);
    await env.DB.prepare("UPDATE bbq_teams SET locked=?, updated_at=? WHERE id=?")
      .bind(body.locked ? 1 : 0, at, teamId).run();
    return json({ ok: true, ...(await bbqState(env, activityId, user)) });
  }
  // 管理者代加入成員（管理者限定，隊長不可代加入）：+N 整組、容量原子檢查；
  // 已在其他隊擋下不自動換隊；組隊/隊伍鎖定時管理者仍可代加入（管理調整例外）。
  // 找不到 LINE 使用者可只填顯示名佔位（bbq-placeholder-*），之後本人加入再由管理者處理。
  if (method === "POST" && action === "proxy-join" && seg.length === 6) {
    if (!mgr) throw new ApiError(403, "只有管理者可以代加入成員");
    const t = await getTeam();
    let targetId = s(body.userId).trim();
    const targetName = s(body.displayName).trim().slice(0, 50);
    if (!targetName) throw new ApiError(400, "請先選擇要加入的成員");
    const isPlaceholder = !targetId;
    if (isPlaceholder) targetId = "bbq-placeholder-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    if (!isPlaceholder) {
      const existing = await env.DB.prepare(
        `SELECT t2.seq, t2.name FROM bbq_members m JOIN bbq_teams t2 ON t2.id=m.team_id
         WHERE m.activity_id=? AND m.user_id=?`).bind(activityId, targetId).first();
      if (existing) {
        throw new ApiError(409, `${targetName} 已在第 ${existing.seq} 組「${existing.name}」，一人同時只能在一隊（代加入不自動換隊）`);
      }
    }
    const qty = Math.max(1, Math.min(4, Math.round(Number(body.qty)) || 1));
    const companionNote = s(body.companionNote).trim().slice(0, 100);
    const r = await env.DB.prepare(`INSERT INTO bbq_members
        (activity_id,team_id,user_id,display_name,qty,companion_note,is_grill,joined_at,added_by,added_by_name)
      SELECT ?,?,?,?,?,?,0,?,?,?
      WHERE EXISTS (SELECT 1 FROM bbq_teams WHERE id=? AND activity_id=?)
        AND NOT EXISTS (SELECT 1 FROM bbq_members WHERE activity_id=? AND user_id=?)
        AND (SELECT COALESCE(SUM(qty),0) FROM bbq_members WHERE team_id=?) + ?
          <= (SELECT capacity FROM bbq_teams WHERE id=?)`)
      .bind(activityId, teamId, targetId, targetName, qty, companionNote, at,
        user.userId, user.displayName || s(body.managerName).slice(0, 50),
        teamId, activityId, activityId, targetId, teamId, qty, teamId).run();
    if (!r.meta || r.meta.changes !== 1) {
      throw new ApiError(409, `名額不足：這隊上限 ${t.capacity} 人，${targetName} 這組共 ${qty} 人，整組加入會超額`);
    }
    return json({ ok: true, ...(await bbqState(env, activityId, user)) });
  }
  // 設為隊長（管理者/現任隊長）：原隊長降為一般成員；
  // 原隊長是代建佔位（bbq-placeholder-*）時轉移後移除佔位、不佔名額
  if (method === "POST" && action === "transfer-captain" && seg.length === 6) {
    const t = await getTeam();
    requireCaptainOrManager(t);
    if (globalLocked && !mgr) throw new ApiError(409, "組隊已鎖定，只有管理者可以調整隊長");
    const targetId = s(body.userId);
    if (!targetId || targetId.startsWith("bbq-placeholder-")) throw new ApiError(400, "請選擇隊內成員");
    if (targetId === t.captain_id) throw new ApiError(409, "他已經是隊長了");
    const target = await env.DB.prepare(
      "SELECT * FROM bbq_members WHERE activity_id=? AND team_id=? AND user_id=?")
      .bind(activityId, teamId, targetId).first();
    if (!target) throw new ApiError(404, "這位成員不在這隊");
    const stmts = [
      env.DB.prepare("UPDATE bbq_teams SET captain_id=?, captain_name=?, updated_at=? WHERE id=? AND activity_id=?")
        .bind(targetId, target.display_name, at, teamId, activityId),
    ];
    if (String(t.captain_id).startsWith("bbq-placeholder-")) {
      stmts.push(env.DB.prepare("DELETE FROM bbq_members WHERE activity_id=? AND team_id=? AND user_id=?")
        .bind(activityId, teamId, t.captain_id));
    }
    await env.DB.batch(stmts);
    return json({ ok: true, ...(await bbqState(env, activityId, user)) });
  }
  // 踢人（整組含 +N；不能踢隊長）
  if (method === "POST" && action === "kick" && seg.length === 6) {
    const t = await getTeam();
    requireCaptainOrManager(t);
    const targetId = s(body.userId);
    if (!targetId || targetId === t.captain_id) throw new ApiError(400, "不能踢出隊長");
    const r = await env.DB.prepare("DELETE FROM bbq_members WHERE activity_id=? AND team_id=? AND user_id=?")
      .bind(activityId, teamId, targetId).run();
    if (!r.meta || r.meta.changes !== 1) throw new ApiError(404, "這位成員不在這隊");
    return json({ ok: true, ...(await bbqState(env, activityId, user)) });
  }
  // 標記烤手（隊長/管理者/本人）
  if (method === "POST" && action === "grill" && seg.length === 6) {
    const t = await getTeam();
    const targetId = s(body.userId) || user.userId;
    if (targetId !== user.userId) requireCaptainOrManager(t);
    await env.DB.prepare("UPDATE bbq_members SET is_grill=? WHERE activity_id=? AND team_id=? AND user_id=?")
      .bind(body.isGrill ? 1 : 0, activityId, teamId, targetId).run();
    return json({ ok: true, ...(await bbqState(env, activityId, user)) });
  }
  // 解散（隊長/管理者）
  if (method === "DELETE" && seg.length === 5) {
    const t = await getTeam();
    requireCaptainOrManager(t);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM bbq_members WHERE team_id=?").bind(teamId),
      env.DB.prepare("DELETE FROM bbq_teams WHERE id=? AND activity_id=?").bind(teamId, activityId),
    ]);
    return json({ ok: true, ...(await bbqState(env, activityId, user)) });
  }
  throw new ApiError(404, "找不到這個組隊操作");
}

// ---------- 活動調查（poll） ----------
// detail 齒輪（管理者）發起，detail 摘要卡 → 獨立清單頁 ?page=poll。
// +N = 含自己共 N 人；取消紀錄保留（status=cancelled、名字在、不編號），
// 取消後再參加是新的一列；結束調查/已訂位在 poll_events 留分隔列紀錄，
// 之後參加者編號續排在分隔線下；狀態切回調查中，分隔列保留為歷史。
// 資料表由 migrations/0004_polls.sql 建立；表未建時 poll 端點回 503，不影響其他功能。
const POLL_STATUSES = ["open", "ended", "booked"];

function pollTableMissing(err) {
  return /no such table: (polls|poll_entries|poll_events)/.test(String(err && err.message || err));
}
async function pollQuery(fn) {
  try { return await fn(); }
  catch (err) {
    if (pollTableMissing(err)) throw new ApiError(503, "調查功能尚未啟用（資料表未建立，請先執行 import-poll SQL）");
    throw err;
  }
}
// 摘要列表可匿名讀（公開摘要），有帶 token 就順便回我已 +N；token 失效不擋公開讀取
async function tryAuthenticate(request, env) {
  try { return await authenticate(request, env); } catch { return null; }
}
// 多連結：link_url 欄位存 JSON 陣列字串；舊資料是單一 URL 字串，解析時相容成單元素陣列（免 migration）
function parsePollLinks(raw) {
  const v = s(raw).trim();
  if (!v) return [];
  if (v.startsWith("[")) {
    try {
      const arr = JSON.parse(v);
      if (Array.isArray(arr)) return arr.map((x) => s(x).trim()).filter(Boolean).slice(0, 10);
    } catch { /* 不是合法 JSON 就當單一連結 */ }
  }
  return [v];
}
function normalizePollLinks(body) {
  let links = [];
  if (Array.isArray(body.linkUrls)) links = body.linkUrls.map((x) => s(x).trim()).filter(Boolean);
  else if (s(body.linkUrl).trim()) links = [s(body.linkUrl).trim()];
  links = [...new Set(links)].slice(0, 10);
  for (const u of links) {
    if (u.length > 1000 || !/^https?:\/\//i.test(u)) throw new ApiError(400, "連結請以 http:// 或 https:// 開頭");
  }
  return links;
}
// 口味/選項調查：groups=[{name,options[]}] 存 polls.options_json，
// 參加者選擇存 poll_entries.choices_json（{分類:選項}）；欄位由 import-poll-options SQL 建立
const POLL_OPTIONS_503 = "選項調查功能尚未啟用（欄位未建立，請先執行 import-poll-options SQL）";
function pollOptionsSchemaMissing(err) {
  return /(no such column|has no column named)[^\n]*(options_json|choices_json)/.test(String(err && err.message || err));
}
function normalizePollGroups(raw) {
  if (raw == null) return null;
  if (!Array.isArray(raw)) throw new ApiError(400, "選項格式不正確：groups 需為陣列");
  if (!raw.length) return null;
  if (raw.length > 8) throw new ApiError(400, "選項分類最多 8 個");
  const seenNames = new Set();
  return raw.map((g) => {
    const name = s(g && (g.name || g.title)).trim().slice(0, 30);
    if (!name) throw new ApiError(400, "每個選項分類都要有名稱（name）");
    if (seenNames.has(name)) throw new ApiError(400, `選項分類「${name}」重複`);
    seenNames.add(name);
    const rawOpts = Array.isArray(g.options) ? g.options : [];
    const options = [...new Set(rawOpts.map((o) =>
      s(o && typeof o === "object" ? (o.name || o.label || o.title) : o).trim().slice(0, 50)).filter(Boolean))];
    if (options.length < 2) throw new ApiError(400, `分類「${name}」至少要 2 個選項`);
    if (options.length > 30) throw new ApiError(400, `分類「${name}」選項最多 30 個`);
    return { name, options };
  });
}
async function ensurePollCommentedAt(env) {
  try { await env.DB.prepare("ALTER TABLE poll_entries ADD COLUMN commented_at TEXT DEFAULT ''").run(); } catch {}
  try { await env.DB.prepare("ALTER TABLE poll_entries ADD COLUMN order_note TEXT DEFAULT ''").run(); } catch {}
}
// 匯入備註擷取（v196）：JSON note 欄優先，否則從 raw_text 抓「不要火鍋料」等備註語句
function extractOrderNote(e) {
  const explicit = s(e && (e.note || e.order_note || e.orderNote || e["備註"])).trim();
  if (explicit) return explicit.slice(0, 100);
  const raw = s(e && (e.raw_text || e.rawText));
  const hits = [];
  for (const m of raw.matchAll(/(不要|不加|少放|多加|加辣|不辣|不要辣|素食|過敏|不吃)[^,，、\n)）]*/g)) {
    const t = m[0].trim();
    if (t && !hits.includes(t)) hits.push(t);
  }
  return hits.join("、").slice(0, 100);
}
function parsePollGroups(raw) {
  if (!raw) return null;
  try { return normalizePollGroups(JSON.parse(raw)); } catch { return null; }
}
function normalizePollChoices(groups, raw) {
  if (!groups) return null;
  const src = raw && typeof raw === "object" ? raw : {};
  const out = {};
  for (const g of groups) {
    const v = s(src[g.name]).trim();
    if (!g.options.includes(v)) throw new ApiError(400, `請選擇「${g.name}」`);
    out[g.name] = v;
  }
  return out;
}
function pollToObj(r, extra = {}) {
  const linkUrls = parsePollLinks(r.link_url);
  return {
    id: Number(r.id), activityId: r.activity_id, title: s(r.title),
    linkUrls, linkUrl: linkUrls[0] || "",
    status: POLL_STATUSES.includes(r.status) ? r.status : "open",
    createdByName: s(r.created_by_name), createdAt: formatTaipei(r.created_at),
    // 綁定每日行程地點（欄位由 import-poll-place SQL 建立，未跑時為 null，不影響原功能）
    dayNumber: r.day_number == null ? null : Number(r.day_number),
    placeName: s(r.place_name),
    suggestionId: r.suggestion_id == null ? null : Number(r.suggestion_id),
    optionGroups: parsePollGroups(r.options_json),
    endedAt: formatTaipei(r.ended_at), endedTotal: r.ended_total == null ? null : Number(r.ended_total),
    bookedAt: formatTaipei(r.booked_at), bookedTotal: r.booked_total == null ? null : Number(r.booked_total),
    ...extra,
  };
}
async function pollTotals(env, pollId) {
  const row = await env.DB.prepare(
    "SELECT COALESCE(SUM(qty),0) AS total, COUNT(*) AS groups FROM poll_entries WHERE poll_id=? AND status='active'"
  ).bind(pollId).first();
  return { total: Number(row.total) || 0, groups: Number(row.groups) || 0 };
}
async function getPollRow(env, pollId) {
  return pollQuery(() => env.DB.prepare("SELECT * FROM polls WHERE id=?").bind(Number(pollId)).first());
}
// 調查綁定每日行程地點：day_number＋place_name 快照（群友建議另存 suggestion_id）。
// 欄位由 import-poll-place SQL 建立；未跑 SQL 時不帶綁定的建立/修改照常，
// 帶綁定回 503 提示先跑 SQL。一個地點同時只綁一個進行中（open）調查。
const POLL_PLACE_503 = "調查綁定地點功能尚未啟用（欄位未建立，請先執行 import-poll-place SQL）";
function pollPlaceSchemaMissing(err) {
  return /(no such column|has no column named)[^\n]*(day_number|place_name|suggestion_id)/.test(String(err && err.message || err));
}
async function assertPollPlaceFree(env, activityId, binding, excludePollId) {
  if (!binding) return;
  let row;
  try {
    row = binding.suggestionId
      ? await env.DB.prepare(
          "SELECT id,title FROM polls WHERE activity_id=? AND status='open' AND suggestion_id=? AND id<>? LIMIT 1"
        ).bind(activityId, binding.suggestionId, excludePollId || 0).first()
      : await env.DB.prepare(
          "SELECT id,title FROM polls WHERE activity_id=? AND status='open' AND day_number=? AND place_name=? AND suggestion_id IS NULL AND id<>? LIMIT 1"
        ).bind(activityId, binding.dayNumber, binding.placeName, excludePollId || 0).first();
  } catch (err) {
    if (pollPlaceSchemaMissing(err)) throw new ApiError(503, POLL_PLACE_503);
    throw err;
  }
  if (row) throw new ApiError(409, `這個地點已有進行中的調查「${s(row.title)}」，請先結束它再發起新的`);
}
// body.binding = { dayNumber, placeName, suggestionId } 或 null（不綁定）；
// 回傳正規化綁定或 null。建議綁定以建議列為準（天數/名稱快照取建議本身）。
async function normalizePollBinding(env, activityId, raw) {
  if (!raw || typeof raw !== "object") return null;
  const suggestionId = Number(raw.suggestionId) || null;
  if (suggestionId) {
    let sg = null;
    try {
      sg = await env.DB.prepare("SELECT * FROM itinerary_suggestions WHERE id=?").bind(suggestionId).first();
    } catch (err) {
      if (/no such table: itinerary_suggestions/.test(String(err && err.message || err))) {
        throw new ApiError(503, "群友建議功能尚未啟用（資料表未建立）");
      }
      throw err;
    }
    if (!sg || sg.activity_id !== activityId) throw new ApiError(400, "找不到要綁定的群友建議地點");
    return { dayNumber: Number(sg.day_number) || 1, placeName: s(sg.name).slice(0, 100), suggestionId };
  }
  const dayNumber = Number(raw.dayNumber);
  const placeName = s(raw.placeName).trim().replace(/^\[(地點|景點|餐廳|小吃|住宿)\]\s*/, "").slice(0, 100);
  if (!Number.isInteger(dayNumber) || dayNumber < 1 || dayNumber > 10) throw new ApiError(400, "綁定天數不正確");
  if (!placeName) throw new ApiError(400, "請選擇要綁定的地點");
  return { dayNumber, placeName, suggestionId: null };
}

// ---------- 群組綁定與車長申請 ----------
// 綁定：bot 進群組後 webhook 記錄 groupId，管理者（approved）或該活動車長
// 從已記錄群組清單選一個綁到活動（activity_group_bindings）。
// 車長判定（現有資料可判定者）：
//   (a) rosters 任一車次 leader_no 對應到本人 checkins.roster_number（同車次）;
//   (b) leader_applications 本活動 status='approved'（管理者核准的申請）。
// registrations 沒有項次欄位，無法由報名紀錄判定車長。
// 表未建（SQL 未跑）時群組端點回 503，不影響其他功能；
// +1/報名的查核失敗一律標 unknown，主流程照常。
function groupSchemaMissing(err) {
  return /(no such (column|table)|has no column named)[^\n]*(bound_group_id|in_group|leader_applications)/.test(String(err && err.message || err));
}
const GROUP_BIND_503 = "群組綁定功能尚未啟用（資料表未建立，請先執行 import-group-log SQL）";
async function isManagerUser(env, userId) {
  const row = await env.DB.prepare("SELECT status FROM managers WHERE user_id=?").bind(userId).first();
  return Boolean(row && row.status === "approved");
}
async function isActivityLeader(env, activityId, userId) {
  const byCheckin = await env.DB.prepare(
    `SELECT 1 AS x FROM rosters r
     JOIN checkins c ON c.activity_id=r.activity_id AND c.bus_label=r.bus_label
       AND c.roster_number<>'' AND CAST(c.roster_number AS INTEGER)=r.leader_no
     WHERE r.activity_id=? AND r.leader_no IS NOT NULL AND c.user_id=? LIMIT 1`
  ).bind(activityId, userId).first();
  if (byCheckin) return true;
  try {
    const byApp = await env.DB.prepare(
      "SELECT 1 AS x FROM leader_applications WHERE activity_id=? AND user_id=? AND status='approved'"
    ).bind(activityId, userId).first();
    return Boolean(byApp);
  } catch (err) {
    if (groupSchemaMissing(err)) return false;
    throw err;
  }
}
async function groupRoles(env, activityId, userId) {
  const [isManager, isLeader] = await Promise.all([
    isManagerUser(env, userId), isActivityLeader(env, activityId, userId),
  ]);
  return { isManager, isLeader, canManage: isManager || isLeader };
}
async function myLeaderApplicationStatus(env, activityId, userId) {
  try {
    const row = await env.DB.prepare(
      "SELECT status FROM leader_applications WHERE activity_id=? AND user_id=?"
    ).bind(activityId, userId).first();
    return row ? row.status : null;
  } catch (err) {
    if (groupSchemaMissing(err)) return null;
    throw err;
  }
}
// ---------- 群組 bot 路線：分享 token／webhook 群組 log／成員查核 ----------
// LIFF getContext 已停供 groupId（2023 起只回 type），上一版前端送 groupId 綁定
// 真機不會觸發，停用。改走：
//   分享 Flex 按鈕帶後端發行 token，點開記錄點擊者與開啟來源 type；
//   bot 被拉進群組後 webhook join/message/memberJoined/memberLeft/leave 記錄
//   groupId 與發言者 userId（不記訊息內容）；
//   管理者/車長從已記錄群組清單選一個綁到活動；
//   +1/報名時後端呼叫 LINE API 查核 userId 是否在綁定群組，標 member/nonmember，
//   API 失敗或未綁定標 unknown/null，不擋參加。
// 資料表由 migrations/0006_group_log.sql 建立；表未建時 webhook 仍回 200、
// token 發行回 null（分享照常，只是沒 token）、群組端點回 503。
function groupLogSchemaMissing(err) {
  return /(no such (column|table)|has no column named)[^\n]*(share_tokens|share_token_clicks|group_chats|group_events|group_members_seen|activity_group_bindings|group_check|group_name|picture_url|member_count|summary_updated_at|activity_members|activity_member_checks|expires_at)/.test(String(err && err.message || err));
}
const GROUP_LOG_503 = "群組記錄功能尚未啟用（資料表未建立，請先執行 import-group-log SQL）";
function maskTailId(v) {
  const t = s(v).trim();
  return t.length > 6 ? "…" + t.slice(-6) : t;
}
function lineApiBase(env) { return env.LINE_API_BASE_URL || "https://api.line.me"; }
// 後台貼 token 常夾帶空白/換行，LINE 會回 401；一律 trim 後再用
function lineAccessToken(env) { return s(env.LINE_CHANNEL_ACCESS_TOKEN).trim(); }

// 查某 userId 是否在群組：200=成員（附顯示名稱）、404=非成員、其他=未知。
// 失敗原因（HTTP status + LINE message）一併回傳，頁面要顯示，不再吞掉。
async function lineApiGet(env, path) {
  const token = lineAccessToken(env);
  if (!token) return { status: 0, data: null, error: "尚未設定 LINE_CHANNEL_ACCESS_TOKEN（Cloudflare runtime 變數）" };
  try {
    const resp = await fetch(`${lineApiBase(env)}${path}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000) });
    const data = await resp.json().catch(() => null);
    if (!resp.ok) {
      const msg = data && (data.message || data.error) ? s(data.message || data.error) : "";
      return { status: resp.status, data: null,
        error: `LINE API ${resp.status}${msg ? "：" + msg : ""}` };
    }
    return { status: resp.status, data: data || {}, error: "" };
  } catch (e) {
    return { status: 0, data: null, error: "LINE API 連線失敗：" + String(e && e.message || e) };
  }
}
async function fetchGroupMemberProfile(env, groupId, userId) {
  const kind = groupId.startsWith("R") ? "room" : "group";
  const r = await lineApiGet(env,
    `/v2/bot/${kind}/${encodeURIComponent(groupId)}/member/${encodeURIComponent(userId)}`);
  if (r.status === 200) return { status: 200, displayName: s(r.data.displayName), error: "" };
  // fallback：一般 profile API（對方有加官方帳號好友時查得到名稱）
  if (r.status !== 404) {
    const p = await lineApiGet(env, `/v2/bot/profile/${encodeURIComponent(userId)}`);
    if (p.status === 200 && s(p.data.displayName)) {
      return { status: r.status, displayName: s(p.data.displayName), error: r.error, viaProfile: true };
    }
  }
  return { status: r.status, displayName: "", error: r.error };
}
// 本地已知名稱 fallback：報名/候補/調查/點卡/成員記錄裡有留名的先補，不必打 API
async function knownDisplayNames(env, userIds) {
  const out = {};
  const ids = [...new Set((userIds || []).filter(Boolean))];
  if (!ids.length) return out;
  // v187：分段（D1 綁定參數上限）＋7 來源平行查，不再循序等
  const tables = [
    ["registrations", "display_name"], ["waitlist", "display_name"],
    ["poll_entries", "display_name"], ["share_token_clicks", "display_name"],
    ["activity_members", "display_name"], ["visits", "display_name"],
    ["activity_bus_members", "line_name"],
  ];
  const jobs = [];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const ph = chunk.map(() => "?").join(",");
    for (const [tbl, col] of tables) jobs.push(
      env.DB.prepare(
        `SELECT user_id,${col} AS display_name FROM ${tbl} WHERE user_id IN (${ph}) AND ${col}<>''`
      ).bind(...chunk).all().then(({ results }) => results).catch(() => []));
  }
  for (const results of await Promise.all(jobs))
    for (const r of results)
      if (!out[r.user_id] && s(r.display_name)) out[r.user_id] = s(r.display_name);
  return out;
}
// 補查還沒有顯示名稱的已見成員：先本地已知名稱，再逐人打 LINE API（含 profile fallback）。
// 回傳 updated 與失敗原因彙總，頁面顯示給管理者看。
async function backfillGroupMemberNames(env, limit = 50) {
  const rows = (await env.DB.prepare(
    "SELECT group_id,user_id FROM group_members_seen WHERE display_name IS NULL OR display_name='' LIMIT ?"
  ).bind(limit).all()).results;
  let updated = 0, fromLocal = 0;
  const failures = {};
  const known = await knownDisplayNames(env, rows.map((r) => r.user_id));
  for (const r of rows) {
    if (known[r.user_id]) {
      await recordGroupSeen(env, r.group_id, r.user_id,
        { displayName: known[r.user_id], source: "check" });
      updated++; fromLocal++;
      continue;
    }
    const prof = await fetchGroupMemberProfile(env, r.group_id, r.user_id);
    if (prof.displayName) {
      await recordGroupSeen(env, r.group_id, r.user_id,
        { displayName: prof.displayName, source: "check" });
      updated++;
    } else {
      const key = prof.error || `LINE API ${prof.status}`;
      failures[key] = (failures[key] || 0) + 1;
    }
  }
  return { checked: rows.length, updated, fromLocal,
    failures: Object.entries(failures).map(([error, count]) => ({ error, count })) };
}

// ---------- 群組人數設定 v2：bot 數／不搭車／搭車推估／自動關報名 ----------
// bot 數存群組層級（group_count_settings，預設 2，換活動沿用）；
// 不搭車名單與未列名不搭車存活動層級（activity_no_bus／activity_count_settings）。
// 不搭車合計 = 名單人數 + 未列名；群組搭車推估 = 群組總數 − bot − 不搭車合計；
// 占用車位 = max(網頁已報名含 baseline, 推估)，達名額自動關報名轉候補；
// 管理者可手動強制開放（registration_override='force_open'）覆寫自動關，
// 也可恢復自動判斷（'auto'）。手動開只覆寫推估造成的自動關，
// 網頁已報名本身達名額仍為額滿（要超收請調高名額）。
// LINE members/count 含 bot，DB 存原始值；真人數 = API 人數 − bot 數（下限 0）。
// 新表未建（SQL 未跑）時 schemaReady=false：bot 數預設 2 顯示照舊，
// 推估不套用、報名維持舊判斷，不影響既有功能。
const DEFAULT_BOT_COUNT = 2;
function humanMemberCount(raw, botCount = DEFAULT_BOT_COUNT) {
  return raw == null ? null : Math.max(0, Number(raw) - (Number(botCount) || 0));
}
function groupCountSchemaMissing(err) {
  return /no such table: (group_count_settings|activity_count_settings|activity_no_bus)/.test(String(err && err.message || err));
}
const GROUP_COUNT_503 = "群組人數設定尚未啟用（資料表未建立，請先執行 import-group-count SQL）";
// 一次查所有活動的換算原料；表未建回 schemaReady=false 的預設值
async function seatDataMap(env) {
  const map = {};
  try {
    const { results } = await env.DB.prepare(
      `SELECT a.id AS activity_id, b.group_id, g.member_count AS group_raw_count,
         COALESCE(gs.bot_count, ${DEFAULT_BOT_COUNT}) AS bot_count,
         COALESCE(cs.unlisted_no_bus, 0) AS unlisted_no_bus,
         COALESCE(cs.registration_override, 'auto') AS registration_override,
         (SELECT COUNT(*) FROM activity_no_bus nb WHERE nb.activity_id=a.id) AS no_bus_count
       FROM activities a
       LEFT JOIN activity_group_bindings b ON b.activity_id=a.id
       LEFT JOIN group_chats g ON g.group_id=b.group_id
       LEFT JOIN group_count_settings gs ON gs.group_id=b.group_id
       LEFT JOIN activity_count_settings cs ON cs.activity_id=a.id`
    ).all();
    for (const r of results) map[r.activity_id] = {
      schemaReady: true, groupId: r.group_id || null,
      groupRawCount: r.group_raw_count == null ? null : Number(r.group_raw_count),
      botCount: Number(r.bot_count) || 0,
      unlistedNoBus: Number(r.unlisted_no_bus) || 0,
      override: r.registration_override === "force_open" ? "force_open" : "auto",
      noBusListCount: Number(r.no_bus_count) || 0,
    };
  } catch (err) {
    if (!groupCountSchemaMissing(err) && !groupLogSchemaMissing(err)) throw err;
  }
  return map;
}
async function botCountMap(env) {
  const map = {};
  try {
    const { results } = await env.DB.prepare(
      "SELECT group_id,bot_count FROM group_count_settings").all();
    for (const r of results) map[r.group_id] = Number(r.bot_count) || 0;
  } catch (err) { if (!groupCountSchemaMissing(err)) throw err; }
  return map;
}
function computeSeat(act, data) {
  const capacity = Number(act.capacity) || 0;
  const webJoined = Number(act.joined) || 0;
  const d = data || { schemaReady: false, groupId: null, groupRawCount: null,
    botCount: DEFAULT_BOT_COUNT, unlistedNoBus: 0, override: "auto", noBusListCount: 0 };
  const noBusTotal = d.noBusListCount + d.unlistedNoBus;
  const estimate = (d.schemaReady && d.groupId && d.groupRawCount != null)
    ? Math.max(0, d.groupRawCount - d.botCount - noBusTotal) : null;
  const occupied = estimate == null ? webJoined : Math.max(webJoined, estimate);
  const webFull = capacity > 0 && webJoined >= capacity;
  const autoFull = capacity > 0 && occupied >= capacity;
  const manualOpen = d.override === "force_open";
  const full = webFull || (autoFull && !manualOpen);
  // state：open 開放／auto_full 自動關／manual_open 手動強制開放／full 網頁額滿
  const state = webFull ? "full"
    : autoFull && manualOpen ? "manual_open"
    : autoFull ? "auto_full"
    : manualOpen ? "manual_open" : "open";
  return {
    schemaReady: Boolean(d.schemaReady), groupId: d.groupId,
    groupRawCount: d.groupRawCount, botCount: d.botCount,
    humanCount: humanMemberCount(d.groupRawCount, d.botCount),
    noBusListCount: d.noBusListCount, unlistedNoBus: d.unlistedNoBus, noBusTotal,
    estimate, webJoined, occupied, capacity,
    remaining: capacity > 0 ? Math.max(0, capacity - occupied) : null,
    override: d.override, autoFull, webFull, full, state,
  };
}
async function seatStatusForActivity(env, act) {
  const map = await seatDataMap(env).catch(() => ({}));
  return computeSeat(act, map[act.id]);
}
async function enrichSeatStatus(env, rows) {
  if (!rows || !rows.length) return rows;
  const map = await seatDataMap(env);
  for (const r of rows) r._seat = computeSeat(r, map[r.id]);
  return rows;
}
// 不搭車名單配對：新增先比對已取得 ID（群組已見成員/活動成員/網頁報名同名者），
// 恰 1 人自動配對、多人同名待確認、0 人待發言（之後群組發言自動配對）。
async function noBusCandidates(env, activityId, displayName) {
  const ids = new Set();
  const bound = await boundGroupRow(env, activityId).catch(() => null);
  // 名稱以 … 結尾（截圖比對截斷）時改前綴比對
  // v231：正規化比對（去空格/大小寫），克拉克B 與「克拉克 B」視為同名
  const truncated = /[…]$|\.\.\.$/.test(displayName);
  const target = lodgingNorm(displayName.replace(/[…]$|\.\.\.$/, ""));
  const queries = [];
  if (bound) queries.push({
    sql: `SELECT user_id,display_name FROM group_members_seen WHERE group_id=? AND left_at IS NULL`,
    binds: [bound.group_id] });
  queries.push(
    { sql: `SELECT user_id,display_name FROM activity_members WHERE activity_id=?`,
      binds: [activityId] },
    { sql: `SELECT user_id,display_name FROM registrations WHERE activity_id=?`,
      binds: [activityId] });
  for (const q of queries) {
    try {
      const { results } = await env.DB.prepare(q.sql).bind(...q.binds).all();
      for (const r of results) {
        if (!r.user_id) continue;
        const cand = lodgingNorm(r.display_name);
        if (truncated ? cand.startsWith(target) : cand === target) ids.add(r.user_id);
      }
    } catch { /* 表未建就略過該來源 */ }
  }
  return [...ids];
}
// 群組發言自動配對：綁定此群活動的不搭車名單中，同名且未配對者；
// 同名已見成員多於 1 人不自動綁，標 ambiguous 待管理者確認。
async function matchNoBusOnSpeak(env, groupId, userId) {
  let name = "";
  const row = await env.DB.prepare(
    "SELECT display_name FROM group_members_seen WHERE group_id=? AND user_id=?"
  ).bind(groupId, userId).first().catch(() => null);
  name = s(row && row.display_name).trim();
  if (!name) {
    const known = await knownDisplayNames(env, [userId]).catch(() => ({}));
    name = s(known[userId]).trim();
  }
  if (!name) return;
  const { results: entries } = await env.DB.prepare(
    `SELECT nb.id, nb.activity_id FROM activity_no_bus nb
     JOIN activity_group_bindings b ON b.activity_id=nb.activity_id
     WHERE b.group_id=? AND nb.display_name=? AND nb.status IN ('pending','ambiguous')`
  ).bind(groupId, name).all();
  if (!entries.length) return;
  const { results: sameName } = await env.DB.prepare(
    "SELECT user_id FROM group_members_seen WHERE group_id=? AND display_name=? AND left_at IS NULL"
  ).bind(groupId, name).all();
  const distinct = [...new Set(sameName.map((r) => r.user_id))];
  for (const e of entries) {
    if (distinct.length <= 1) {
      await env.DB.prepare(
        "UPDATE activity_no_bus SET user_id=?,status='matched',matched_at=? WHERE id=?"
      ).bind(userId, nowIso(), e.id).run();
    } else {
      await env.DB.prepare(
        "UPDATE activity_no_bus SET status='ambiguous' WHERE id=? AND status='pending'"
      ).bind(e.id).run();
    }
  }
}

// ---------- 乘車名單預建（activity_bus_members）----------
// 主辦稱呼 roster_name（乘車表上的名字，習慣穩定）＋ LINE 名稱 line_name 分開存；
// 配對以 line_name 比對已取得 ID／群組發言。顯示名稱優先序：
// userId 實際抓到的名稱（群組已見/本地留名）＞ line_name ＞ roster_name。
// 同一活動同 line_name 有多筆（例如兩位 Jeff）或同名 userId 多人 → ambiguous 待確認，
// 管理者用不同稱呼區分後按候選確認。表未建時各處降級不影響既有功能。
function busSchemaMissing(err) {
  return /no such table: activity_bus_members/.test(String(err && err.message || err));
}
const BUS_ROSTER_503 = "乘車名單尚未啟用（資料表未建立，請先執行 import-bus-roster SQL）";
async function matchBusEntry(env, entry) {
  const lineName = s(entry.line_name).trim() || s(entry.roster_name).trim();
  const { results: allLine } = await env.DB.prepare(
    "SELECT id,line_name,roster_name FROM activity_bus_members WHERE activity_id=?"
  ).bind(entry.activity_id).all();
  const sameLine = (allLine || []).filter((r) =>
    lodgingNorm(s(r.line_name).trim() || s(r.roster_name).trim()) === lodgingNorm(lineName));
  let candidates = await noBusCandidates(env, entry.activity_id, lineName);
  // 已配對給同活動其他乘車名單的 userId 不再重複配（兩位 Jeff 各配各的）
  if (candidates.length) {
    const { results: taken } = await env.DB.prepare(
      "SELECT user_id FROM activity_bus_members WHERE activity_id=? AND status='matched' AND user_id IS NOT NULL AND id<>?"
    ).bind(entry.activity_id, entry.id).all();
    const takenIds = new Set(taken.map((r) => r.user_id));
    candidates = candidates.filter((id) => !takenIds.has(id));
  }
  const status = (candidates.length === 1 && sameLine.length <= 1) ? "matched"
    : (candidates.length > 1 || (candidates.length === 1 && sameLine.length > 1)) ? "ambiguous"
    : "pending";
  await env.DB.prepare(
    "UPDATE activity_bus_members SET user_id=?,status=?,matched_at=? WHERE id=?"
  ).bind(status === "matched" ? candidates[0] : null, status,
    status === "matched" ? nowIso() : null, entry.id).run();
  return status;
}
async function matchBusOnSpeak(env, groupId, userId) {
  const row = await env.DB.prepare(
    "SELECT display_name FROM group_members_seen WHERE group_id=? AND user_id=?"
  ).bind(groupId, userId).first().catch(() => null);
  let name = s(row && row.display_name).trim();
  if (!name) {
    const known = await knownDisplayNames(env, [userId]).catch(() => ({}));
    name = s(known[userId]).trim();
  }
  if (!name) return;
  const { results: entries } = await env.DB.prepare(
    `SELECT bm.* FROM activity_bus_members bm
     JOIN activity_group_bindings b ON b.activity_id=bm.activity_id
     WHERE b.group_id=? AND bm.status IN ('pending','ambiguous')`
  ).bind(groupId).all();
  const normName = lodgingNorm(name);
  for (const e of entries) {
    const ln = s(e.line_name).trim();
    const hit = lodgingNorm(ln.replace(/[…]$|\.\.\.$/, "")) === normName
      || (/[…]$|\.\.\.$/.test(ln) && normName.startsWith(lodgingNorm(ln.replace(/[…]$|\.\.\.$/, ""))))
      || lodgingNorm(e.roster_name) === normName;
    if (hit) await matchBusEntry(env, e);
  }
}

// v187 開頁 rematch 批次版：舊版逐筆 matchBusEntry（每筆約 5 次循序查詢），
// 匯入 173 筆多數 pending 時開群組記錄逾 800 次往返、超過前端 15 秒逾時。
// 改為候選一次載入記憶體比對（規則同 matchBusEntry：同 line_name 多筆或
// 候選多人 ambiguous、已配對 userId 不重複配、截斷名稱前綴比對），
// 只把有變化的列以 D1 batch 寫回；匯入/發言配對維持原路徑。
async function rematchBusRowsBatch(env, busRows) {
  const pending = (busRows || []).filter((r) => r.status !== "matched");
  if (!pending.length) return busRows;
  const actIds = [...new Set(busRows.map((r) => r.activity_id))];
  const ph = actIds.map(() => "?").join(",");
  const safeAll = (sql, binds) => env.DB.prepare(sql).bind(...binds).all()
    .then(({ results }) => results).catch(() => []);
  const [bindings, members, regs] = await Promise.all([
    safeAll(`SELECT activity_id,group_id FROM activity_group_bindings WHERE activity_id IN (${ph})`, actIds),
    safeAll(`SELECT activity_id,user_id,display_name FROM activity_members WHERE activity_id IN (${ph})`, actIds),
    safeAll(`SELECT activity_id,user_id,display_name FROM registrations WHERE activity_id IN (${ph})`, actIds),
  ]);
  const groupByAct = {};
  for (const b of bindings) groupByAct[b.activity_id] = b.group_id;
  const groupIds = [...new Set(Object.values(groupByAct))];
  const seen = groupIds.length ? await safeAll(
    `SELECT group_id,user_id,display_name FROM group_members_seen
     WHERE group_id IN (${groupIds.map(() => "?").join(",")}) AND left_at IS NULL`, groupIds) : [];
  // 候選：activity -> [{name,userId}]（群組已見歸綁定該群的活動）
  const candByAct = {};
  const addCand = (act, name, userId) => {
    if (!act || !userId || !s(name).trim()) return;
    (candByAct[act] ||= []).push({ name: s(name), userId });
  };
  for (const m of seen)
    for (const act of actIds) if (groupByAct[act] === m.group_id) addCand(act, m.display_name, m.user_id);
  for (const m of members) addCand(m.activity_id, m.display_name, m.user_id);
  for (const m of regs) addCand(m.activity_id, m.display_name, m.user_id);
  const sameLineCount = {}, takenByAct = {};
  for (const r of busRows) {
    const ln = s(r.line_name).trim() || s(r.roster_name).trim();
    const k = r.activity_id + "|" + lodgingNorm(ln);
    sameLineCount[k] = (sameLineCount[k] || 0) + 1;
    if (r.status === "matched" && r.user_id) (takenByAct[r.activity_id] ||= new Set()).add(r.user_id);
  }
  const updates = [];
  for (const r of pending) {
    const lineName = s(r.line_name).trim() || s(r.roster_name).trim();
    const truncated = /[…]$|\.\.\.$/.test(lineName);
    const prefix = truncated ? lineName.replace(/[…]$|\.\.\.$/, "") : "";
    const taken = takenByAct[r.activity_id] || new Set();
    const candFor = (target) => [...new Set((candByAct[r.activity_id] || [])
      .filter((c) => truncated && target === lineName
        ? lodgingNorm(c.name).startsWith(lodgingNorm(prefix))
        : lodgingNorm(c.name) === lodgingNorm(target))
      .map((c) => c.userId))].filter((id) => !taken.has(id));
    let candIds = candFor(lineName);
    // line_name 對不到時以稱呼 roster_name 再試（匯入 LINE 名有空格/筆誤時補配）
    if (!candIds.length && s(r.roster_name).trim()
      && lodgingNorm(r.roster_name) !== lodgingNorm(lineName))
      candIds = candFor(s(r.roster_name).trim());
    const same = sameLineCount[r.activity_id + "|" + lodgingNorm(lineName)] || 0;
    const status = (candIds.length === 1 && same <= 1) ? "matched"
      : (candIds.length > 1 || (candIds.length === 1 && same > 1)) ? "ambiguous" : "pending";
    const userId = status === "matched" ? candIds[0] : null;
    if (status !== r.status || (userId || null) !== (r.user_id || null)) {
      updates.push(env.DB.prepare(
        "UPDATE activity_bus_members SET user_id=?,status=?,matched_at=? WHERE id=?")
        .bind(userId, status, status === "matched" ? nowIso() : null, r.id));
      r.status = status; r.user_id = userId;
      if (status === "matched") (takenByAct[r.activity_id] ||= new Set()).add(userId);
    }
  }
  for (let i = 0; i < updates.length; i += 50)
    await env.DB.batch(updates.slice(i, i + 50)).catch(() => {});
  return busRows;
}

// v231：點卡綁定/查核取得 ID 後立即重配該活動綁 LINE 名單，不等開群組記錄頁
async function rematchActivityBus(env, activityId) {
  try {
    const { results } = await env.DB.prepare(
      "SELECT * FROM activity_bus_members WHERE activity_id=?").bind(activityId).all();
    if ((results || []).some((r) => r.status !== "matched"))
      await rematchBusRowsBatch(env, results);
  } catch {}
}

// 群組名稱/頭像/人數：GET summary + members/count（room 用 /room/ 路徑）。
// 失敗原因一併回傳（error），頁面顯示，不再只顯示「未知」。
async function fetchGroupSummary(env, groupId) {
  const kind = groupId.startsWith("R") ? "room" : "group";
  const [summary, count] = await Promise.all([
    lineApiGet(env, `/v2/bot/${kind}/${encodeURIComponent(groupId)}/summary`),
    lineApiGet(env, `/v2/bot/${kind}/${encodeURIComponent(groupId)}/members/count`),
  ]);
  const errors = [summary.error, count.error].filter(Boolean);
  return {
    groupName: summary.data ? s(summary.data.groupName) : "",
    pictureUrl: summary.data ? s(summary.data.pictureUrl) : "",
    memberCount: count.data && Number.isFinite(Number(count.data.count)) ? Number(count.data.count) : null,
    error: [...new Set(errors)].join("；"),
  };
}

// 即時查 summary/count 並快取回 group_chats（欄位未建就只回即時值、不存）。
// 快取 10 分鐘內不重打 API；force=true（重新整理按鈕）一律重查。
// bot 已離群的群組查不到，保留舊快取顯示。
async function refreshGroupChatSummaries(env, chats, { force = false } = {}) {
  const staleBefore = Date.now() - 10 * 60 * 1000;
  await Promise.all((chats || []).slice(0, 20).map(async (g) => {
    if (Number(g.bot_present) !== 1) return;
    const cachedAt = g.summary_updated_at ? Date.parse(g.summary_updated_at) : NaN;
    if (!force && Number.isFinite(cachedAt) && cachedAt > staleBefore) return;
    const fresh = await fetchGroupSummary(env, g.group_id);
    g.summary_error = fresh.error || "";
    if (!fresh.groupName && !fresh.pictureUrl && fresh.memberCount == null) return;
    if (fresh.groupName) g.group_name = fresh.groupName;
    if (fresh.pictureUrl) g.picture_url = fresh.pictureUrl;
    if (fresh.memberCount != null) g.member_count = fresh.memberCount;
    g.summary_updated_at = nowIso();
    try {
      await env.DB.prepare(
        "UPDATE group_chats SET group_name=?,picture_url=?,member_count=?,summary_updated_at=? WHERE group_id=?"
      ).bind(s(g.group_name), s(g.picture_url),
        g.member_count == null ? null : Number(g.member_count),
        g.summary_updated_at, g.group_id).run();
    } catch (err) {
      if (!groupLogSchemaMissing(err)) throw err;
    }
  }));
  return chats;
}

async function recordGroupSeen(env, groupId, userId, { displayName = "", source = "", countMessage = false, left = false } = {}) {
  if (!groupId || !userId) return;
  const now = nowIso();
  await env.DB.prepare(
    `INSERT INTO group_members_seen (group_id,user_id,display_name,source,message_count,first_seen_at,last_seen_at,left_at)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(group_id,user_id) DO UPDATE SET
       display_name=CASE WHEN excluded.display_name<>'' THEN excluded.display_name ELSE group_members_seen.display_name END,
       source=excluded.source,
       message_count=group_members_seen.message_count + excluded.message_count,
       last_seen_at=excluded.last_seen_at,
       left_at=CASE WHEN ? THEN excluded.left_at ELSE NULL END`
  ).bind(groupId, userId, displayName, source, countMessage ? 1 : 0, now, now,
    left ? now : null, left ? 1 : 0).run();
}

// 人員進出記錄（v171）：memberJoined/memberLeft 與 bot join/leave 逐筆記錄
// userId/名稱快照/群組/時間，方便比對綁 LINE 名單是否異動。表自動建立免跑 SQL，舊資料不補。
async function ensureGroupMemberMovesTable(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS group_member_moves (
    id INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL, type TEXT NOT NULL,
    user_id TEXT DEFAULT '', display_name TEXT DEFAULT '', created_at TEXT NOT NULL)`).run();
}
async function recordGroupMemberMove(env, groupId, type, userId, displayName, createdAt) {
  try {
    await ensureGroupMemberMovesTable(env);
    await env.DB.prepare(
      "INSERT INTO group_member_moves (group_id,type,user_id,display_name,created_at) VALUES (?,?,?,?,?)"
    ).bind(groupId, type, userId || "", displayName || "", createdAt || nowIso()).run();
  } catch (e) { console.log("recordGroupMemberMove failed", String(e && e.message || e)); }
}
async function logGroupWebhookEvent(env, ev) {
  const srcObj = ev.source || {};
  if (!["group", "room"].includes(srcObj.type)) return;
  const groupId = cleanGroupId(srcObj.groupId || srcObj.roomId);
  if (!groupId) return;
  const type = s(ev.type);
  if (!["join", "leave", "memberJoined", "memberLeft", "message"].includes(type)) return;
  const now = nowIso();
  const botPresent = type === "leave" ? 0 : 1;
  await env.DB.prepare(
    `INSERT INTO group_chats (group_id,bot_present,first_seen_at,last_seen_at,joined_at,left_at,last_event_type)
     VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(group_id) DO UPDATE SET
       bot_present=excluded.bot_present,last_seen_at=excluded.last_seen_at,
       joined_at=CASE WHEN excluded.last_event_type='join' THEN excluded.joined_at ELSE group_chats.joined_at END,
       left_at=CASE WHEN excluded.last_event_type='leave' THEN excluded.left_at
                    WHEN excluded.last_event_type='join' THEN NULL ELSE group_chats.left_at END,
       last_event_type=excluded.last_event_type`
  ).bind(groupId, botPresent, now, now, type === "join" ? now : null,
    type === "leave" ? now : null, type).run();
  const insertEvent = (userId) => env.DB.prepare(
    "INSERT INTO group_events (group_id,type,user_id,created_at) VALUES (?,?,?,?)"
  ).bind(groupId, type, userId || null, now).run();
  if (type === "message") {
    const userId = s(srcObj.userId).trim();
    await insertEvent(userId || null);
    if (userId) {
      await recordGroupSeen(env, groupId, userId, { source: "message", countMessage: true });
      // 還沒名字就查一次成員資料補顯示名稱（查不到不影響記錄）
      const row = await env.DB.prepare(
        "SELECT display_name FROM group_members_seen WHERE group_id=? AND user_id=?"
      ).bind(groupId, userId).first();
      if (row && !s(row.display_name)) {
        const prof = await fetchGroupMemberProfile(env, groupId, userId);
        if (prof.displayName) {
          await recordGroupSeen(env, groupId, userId, { displayName: prof.displayName, source: "message" });
        }
      }
      // 不搭車名單發言自動配對（表未建/失敗不影響記錄）
      await matchNoBusOnSpeak(env, groupId, userId).catch(() => {});
      await matchBusOnSpeak(env, groupId, userId).catch(() => {});
    }
  } else if (type === "memberJoined" || type === "memberLeft") {
    const members = (type === "memberJoined" ? ev.joined?.members : ev.left?.members) || [];
    if (!members.length) await insertEvent(null);
    for (const m of members) {
      const userId = s(m && m.userId).trim();
      await insertEvent(userId || null);
      if (userId) {
        // 進出當下名稱快照：先既有已見名稱/本地留名，加入時再打 LINE API 補（離群後通常查不到）
        let moveName = "";
        try {
          const seenRow = await env.DB.prepare(
            "SELECT display_name FROM group_members_seen WHERE group_id=? AND user_id=?"
          ).bind(groupId, userId).first();
          moveName = s(seenRow && seenRow.display_name);
        } catch {}
        if (!moveName) {
          const known = await knownDisplayNames(env, [userId]).catch(() => ({}));
          moveName = s(known[userId]);
        }
        if (!moveName && type === "memberJoined") {
          const prof = await fetchGroupMemberProfile(env, groupId, userId).catch(() => null);
          if (prof && prof.displayName) moveName = prof.displayName;
        }
        await recordGroupMemberMove(env, groupId, type, userId, moveName, now);
        await recordGroupSeen(env, groupId, userId,
          { displayName: moveName, source: type, left: type === "memberLeft" });
        // 離群後讚自動取消：刪該員對綁定此群組活動的建議讚（表未建就略過）
        if (type === "memberLeft") {
          try {
            await env.DB.prepare(
              `DELETE FROM itinerary_suggestion_hearts WHERE user_id=? AND suggestion_id IN
               (SELECT s.id FROM itinerary_suggestions s
                JOIN activity_group_bindings b ON b.activity_id=s.activity_id
                WHERE b.group_id=?)`
            ).bind(userId, groupId).run();
          } catch { /* 建議表未建就略過 */ }
          // 離群即失效：清查核快取與群組來源的成員記錄（點卡綁定是另一種資格，保留）
          try {
            await env.DB.batch([
              env.DB.prepare("DELETE FROM activity_member_checks WHERE user_id=? AND group_id=?")
                .bind(userId, groupId),
              env.DB.prepare(
                `DELETE FROM activity_members WHERE user_id=? AND source='group'
                 AND activity_id IN (SELECT activity_id FROM activity_group_bindings WHERE group_id=?)`
              ).bind(userId, groupId),
            ]);
          } catch { /* 表未建就略過 */ }
        }
      }
    }
  } else {
    await insertEvent(s(srcObj.userId).trim() || null);
    await recordGroupMemberMove(env, groupId, type, s(srcObj.userId).trim(), "官方帳號（bot）", now);
    // bot 剛進群就查一次群組名稱/人數存快取，記錄頁馬上看得到
    if (type === "join") {
      await refreshGroupChatSummaries(env,
        [{ group_id: groupId, bot_present: 1 }], { force: true }).catch(() => {});
    }
  }
  console.log("group log", type, maskTailId(groupId));
}

// 分享 token：後端發行、可撤銷；表未建回 null，分享流程照常（只是連結沒 token）
async function issueShareToken(env, { activityId, pollId = null, purpose, createdBy, createdByName = "", expiresAt = null }) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const token = Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
  try {
    await env.DB.prepare(
      "INSERT INTO share_tokens (token,activity_id,poll_id,purpose,created_by,created_by_name,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?)"
    ).bind(token, activityId, pollId, purpose, createdBy, createdByName, nowIso(), expiresAt).run();
    return token;
  } catch (err) {
    if (!groupLogSchemaMissing(err)) throw err;
    // expires_at 欄位未建（新 SQL 未跑）：退回舊欄位發行，分享照常
    try {
      await env.DB.prepare(
        "INSERT INTO share_tokens (token,activity_id,poll_id,purpose,created_by,created_by_name,created_at) VALUES (?,?,?,?,?,?,?)"
      ).bind(token, activityId, pollId, purpose, createdBy, createdByName, nowIso()).run();
      return token;
    } catch (err2) {
      if (groupLogSchemaMissing(err2)) return null;
      throw err2;
    }
  }
}
// 管理者分享 token 有效期：活動結束日（event_date + 天數-1）當天 23:59（台北）失效；
// 沒填活動日期預設發行後 90 天。過期點擊不再綁定成員（回 410）。
function managerShareExpiry(act) {
  const d = s(act && act.event_date).slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    const days = Math.max(1, Number(act.days) || 1);
    const end = new Date(`${d}T23:59:59+08:00`);
    end.setUTCDate(end.getUTCDate() + (days - 1));
    return end.toISOString();
  }
  return new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString();
}
// 點管理者分享卡綁定成員：activity_members 一人一列，重複點不重複綁（只更新顯示名）。
// 表未建回 false，不擋點開頁面。
async function bindActivityMember(env, activityId, userId, displayName, token) {
  try {
    await env.DB.prepare(
      `INSERT INTO activity_members (activity_id,user_id,display_name,source,share_token,bound_at)
       VALUES (?,?,?,'token_click',?,?)
       ON CONFLICT(activity_id,user_id) DO UPDATE SET
         display_name=CASE WHEN excluded.display_name<>'' THEN excluded.display_name ELSE activity_members.display_name END`
    ).bind(activityId, userId, displayName || "", token, nowIso()).run();
    await rematchActivityBus(env, activityId);
    return true;
  } catch (err) {
    if (groupLogSchemaMissing(err)) return false;
    throw err;
  }
}
// 點備份說明卡（不同意/查看小飛機）記錄 userId 到 activity_members（source='backup_card'），
// 計入群組已取得 ID；不覆蓋既有 group/token_click 來源，也不因此取得群組成員資格
// （小飛機邀請查核只認 group/token_click）。表未建靜默略過。
async function recordBackupCardMember(env, activityId, userId, displayName) {
  try {
    await env.DB.prepare(
      `INSERT INTO activity_members (activity_id,user_id,display_name,source,share_token,bound_at)
       VALUES (?,?,?,'backup_card',NULL,?)
       ON CONFLICT(activity_id,user_id) DO UPDATE SET
         display_name=CASE WHEN excluded.display_name<>'' THEN excluded.display_name ELSE activity_members.display_name END`
    ).bind(activityId, userId, displayName || "", nowIso()).run();
    await rematchActivityBus(env, activityId);
  } catch (err) { if (!groupLogSchemaMissing(err)) console.log("recordBackupCardMember failed", String(err && err.message || err)); }
}
async function boundMemberRow(env, activityId, userId) {
  try {
    return await env.DB.prepare(
      "SELECT * FROM activity_members WHERE activity_id=? AND user_id=?"
    ).bind(activityId, userId).first();
  } catch (err) {
    if (groupLogSchemaMissing(err)) return null;
    throw err;
  }
}
// 成員資格（提建議/發起調查共用）：bot 查核群組成員 OR 點管理者分享卡綁定。
// source 區分 'group'（群組查核）/'token_click'（點卡綁定）；groupCheck 保留原三態供標籤。
// 查核時機：查看活動詳情點「查看報名情形」（my-status）或開當日行程頁時自動查核並記錄，
// 不必等調查 Flex 發出；結果快取 activity_member_checks，24 小時內不重打 LINE API
// （unknown 只快取 1 小時），到期重查避免離群仍有效；離群 webhook 會即時清記錄。
async function activityMembership(env, activityId, userId) {
  const groupCheck = await checkActivityGroupMembership(env, activityId, userId).catch(() => "unknown");
  if (groupCheck === "member") return { isMember: true, source: "group", groupCheck };
  const bound = await boundMemberRow(env, activityId, userId);
  if (bound && bound.source === "token_click") return { isMember: true, source: "token_click", groupCheck };
  // 曾查核確認的群組成員，LINE API 暫時查不到（unknown）時先沿用，不因 API 故障被擋；
  // 已查核為非成員（nonmember）或活動已解除綁定（null）則不沿用。
  if (bound && bound.source === "group" && groupCheck === "unknown") {
    return { isMember: true, source: "group", groupCheck };
  }
  return { isMember: false, source: null, groupCheck };
}

async function boundGroupRow(env, activityId) {
  try {
    return await env.DB.prepare("SELECT * FROM activity_group_bindings WHERE activity_id=?")
      .bind(activityId).first();
  } catch (err) {
    if (groupLogSchemaMissing(err)) return null;
    throw err;
  }
}
const GROUP_CHECK_TTL_MS = 24 * 3600 * 1000;
const GROUP_CHECK_UNKNOWN_TTL_MS = 3600 * 1000;
// 查核並記錄：未綁群組回 null；快取未過期直接用記錄；過期/無記錄才打 LINE API，
// 結果（含非成員）寫回 activity_member_checks，成員另寫 activity_members source='group'。
// 快取表未建（SQL 未跑）退回即時查核，主流程照常。
async function checkActivityGroupMembership(env, activityId, userId, opts = {}) {
  const bound = await boundGroupRow(env, activityId);
  if (!bound) return null;
  let cached = null;
  try {
    cached = await env.DB.prepare(
      "SELECT * FROM activity_member_checks WHERE activity_id=? AND user_id=?"
    ).bind(activityId, userId).first();
  } catch (err) { if (!groupLogSchemaMissing(err)) throw err; }
  if (!opts.force && cached && cached.group_id === bound.group_id) {
    const age = Date.now() - Date.parse(cached.checked_at);
    const ttl = cached.group_check === "unknown" ? GROUP_CHECK_UNKNOWN_TTL_MS : GROUP_CHECK_TTL_MS;
    if (Number.isFinite(age) && age < ttl) return cached.group_check;
  }
  const prof = await fetchGroupMemberProfile(env, bound.group_id, userId);
  const result = prof.status === 200 ? "member" : prof.status === 404 ? "nonmember" : "unknown";
  const now = nowIso();
  try {
    await env.DB.prepare(
      `INSERT INTO activity_member_checks (activity_id,user_id,group_id,group_check,display_name,checked_at)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(activity_id,user_id) DO UPDATE SET
         group_id=excluded.group_id,group_check=excluded.group_check,
         display_name=CASE WHEN excluded.display_name<>'' THEN excluded.display_name
                           ELSE activity_member_checks.display_name END,
         checked_at=excluded.checked_at`
    ).bind(activityId, userId, bound.group_id, result, prof.displayName || "", now).run();
  } catch (err) { if (!groupLogSchemaMissing(err)) throw err; }
  if (result === "member") {
    await recordGroupSeen(env, bound.group_id, userId,
      { displayName: prof.displayName, source: "check" }).catch(() => {});
    try {
      await env.DB.prepare(
        `INSERT INTO activity_members (activity_id,user_id,display_name,source,share_token,bound_at)
         VALUES (?,?,?,'group',NULL,?)
         ON CONFLICT(activity_id,user_id) DO UPDATE SET
           display_name=CASE WHEN excluded.display_name<>'' THEN excluded.display_name
                             ELSE activity_members.display_name END`
      ).bind(activityId, userId, prof.displayName || "", now).run();
    } catch (err) { if (!groupLogSchemaMissing(err)) throw err; }
  } else if (result === "nonmember") {
    // 已確認不在群組：清掉舊的群組來源記錄（點卡綁定保留）
    try {
      await env.DB.prepare(
        "DELETE FROM activity_members WHERE activity_id=? AND user_id=? AND source='group'"
      ).bind(activityId, userId).run();
    } catch (err) { if (!groupLogSchemaMissing(err)) throw err; }
  }
  return result;
}
// 改綁/解除綁定後舊查核記錄失效，下次查看重新查核
async function clearActivityMemberChecks(env, activityId) {
  try {
    await env.DB.prepare("DELETE FROM activity_member_checks WHERE activity_id=?")
      .bind(activityId).run();
  } catch (err) { if (!groupLogSchemaMissing(err)) throw err; }
}
// 報名後寫入查核結果；group_check 欄位未建就吞掉，主流程照常
async function applyRegistrationGroupCheck(env, activityId, userId) {
  const check = await checkActivityGroupMembership(env, activityId, userId).catch(() => "unknown");
  if (check) {
    try {
      await env.DB.prepare("UPDATE registrations SET group_check=? WHERE activity_id=? AND user_id=?")
        .bind(check, activityId, userId).run();
    } catch (err) { if (!groupLogSchemaMissing(err)) throw err; }
    try { // 舊 in_group 欄位若已建，同步維護相容舊名單頁
      await env.DB.prepare("UPDATE registrations SET in_group=? WHERE activity_id=? AND user_id=?")
        .bind(check === "member" ? 1 : 0, activityId, userId).run();
    } catch { /* in_group 未建就略過 */ }
  }
  return check;
}
// 名單 unknown 自動重查：+1/報名當時 API 故障（如 token 401）存成 unknown，
// token 修好後查看名單時強制重查並回寫，避免永遠標「群組未知」。
// rows 需有 user_id/group_check；updateSql 為回寫語句（bind: check, userId）。
async function refreshUnknownGroupChecks(env, activityId, rows, updateSql, extraBinds = []) {
  const unknownIds = [...new Set((rows || [])
    .filter((r) => r.group_check === "unknown" && r.user_id)
    .map((r) => r.user_id))].slice(0, 50);
  if (!unknownIds.length) return;
  const bound = await boundGroupRow(env, activityId).catch(() => null);
  if (!bound) return;
  for (const uid of unknownIds) {
    const check = await checkActivityGroupMembership(env, activityId, uid, { force: true })
      .catch(() => "unknown");
    if (!check || check === "unknown") continue;
    for (const r of rows) if (r.user_id === uid) r.group_check = check;
    try { await env.DB.prepare(updateSql).bind(check, ...extraBinds, uid).run(); }
    catch (err) { if (!groupLogSchemaMissing(err)) throw err; }
  }
}
// 成員來源對照（activity_members）：group=群組查核確認、token_click=點卡綁定
async function memberSourceMap(env, activityId) {
  const out = {};
  try {
    const { results } = await env.DB.prepare(
      "SELECT user_id,source FROM activity_members WHERE activity_id=?").bind(activityId).all();
    for (const r of results) out[r.user_id] = s(r.source);
  } catch (err) { if (!groupLogSchemaMissing(err)) throw err; }
  return out;
}
function cleanGroupId(v) {
  const g = s(v).trim();
  return /^[A-Za-z0-9_-]{1,100}$/.test(g) ? g : "";
}


// ---------- 行程群友建議＋讚 ----------
// 建議綁活動某一天、分類 place/spot/food/stay；地點/景點/餐廳不審直接顯示，
// 住宿送審（pending 僅提議者與管理者可見，核准才公開）。
// 讚一人一次可取消，僅已報名成功者（registrations，不含候補）；離群 webhook 清讚。
// 表未建回 503，不影響其他功能。
const SUGGESTION_CATEGORIES = ["place", "spot", "food", "stay"];
function suggestionSchemaMissing(err) {
  return /no such table: (itinerary_suggestions|itinerary_suggestion_hearts)/.test(String(err && err.message || err));
}
const SUGGESTION_503 = "群友建議功能尚未啟用（資料表未建立，請先執行 import-itinerary-suggestions SQL）";
async function suggestionQuery(fn) {
  try { return await fn(); }
  catch (err) {
    if (suggestionSchemaMissing(err)) throw new ApiError(503, SUGGESTION_503);
    throw err;
  }
}
function suggestionToObj(r, likeCount, likedByMe) {
  return {
    id: Number(r.id), activityId: r.activity_id, dayNumber: Number(r.day_number),
    category: r.category, name: s(r.name), links: parsePollLinks(r.links_json),
    status: r.status, managerNote: s(r.manager_memo),
    createdByName: s(r.created_by_name), createdAt: formatTaipei(r.created_at),
    likeCount: Number(likeCount) || 0, likedByMe: Boolean(likedByMe),
  };
}
async function isRegistered(env, activityId, userId) {
  const reg = await env.DB.prepare("SELECT 1 AS x FROM registrations WHERE activity_id=? AND user_id=?")
    .bind(activityId, userId).first();
  return Boolean(reg);
}

// ---------- 分享行程漸層色卡 ----------
// LINE Flex hero 只支援 JPEG/PNG（不支援 SVG），由 Worker 即時產生 PNG 漸層圖。
// 前端每次分享隨機挑一組色票，hero 用 /api/gradient/<n>.png，分類卡按鈕同色系呼應。
// 色票與前端 main.js DAY_SHARE_PALETTES 保持一致（順序即編號）。
const GRADIENT_PALETTES = [
  ["#2F7A72", "#7FC8A9"], // 抹茶綠
  ["#17233D", "#3E6AE1"], // 深海藍
  ["#D8572A", "#F2A65A"], // 夕陽橘
  ["#7B4397", "#DC2430"], // 葡萄紅
  ["#0F766E", "#2DD4BF"], // 湖水綠
  ["#B45309", "#F59E0B"], // 琥珀金
  ["#9D4EDD", "#FF8FA3"], // 紫粉
  ["#1D4ED8", "#38BDF8"], // 天空藍
  ["#BE185D", "#FB923C"], // 桃紅橘
  ["#365314", "#84CC16"], // 森林綠
  ["#334155", "#94A3B8"], // 石板灰
  ["#7C2D12", "#EA580C"], // 磚紅
];
// 活動預設封面圖（frontend/covers/default/*.png，1200x660 扁平插畫）
const DEFAULT_COVER_NAMES = [
  "gradient-teal", "gradient-sunset", "gradient-purple",
  "gradient-ocean", "gradient-forest", "gradient-peach",
  "mountain-day", "mountain-dawn", "sea-day", "sea-dusk",
  "sunset-sea", "sunset-field", "moon-night", "moon-lake", "rainbow-hills",
];
const DEFAULT_COVER_JPG_B64 = {"gradient-teal": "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", "gradient-sunset": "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", "gradient-purple": "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBAUEBAYFBQUGBgYHCQ4JCQgICRINDQoOFRIWFhUSFBQXGiEcFxgfGRQUHScdHyIjJSUlFhwpLCgkKyEkJST/2wBDAQYGBgkICREJCREkGBQYJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCT/wAARCAImA+gDASIAAhEBAxEB/8QAGwABAQACAwEAAAAAAAAAAAAAAAECBAMFBwb/xABEEAEBAAIBAQQFCAYIBQQDAAAAAQIRAwQFEjFRBgchQWETIlJxkaGx0RQjMlWBkxUWFzNCVJLBQ1NiY3IkNEThgqLx/8QAGgEBAQEBAQEBAAAAAAAAAAAAAAECAwUGBP/EACcRAQEAAgECBgIDAQEAAAAAAAABAhEDBFESExQhMUFCUgVhkaEy/9oADAMBAAIRAxEAPwD5AFj6x7ihFRQAAiibABFFiLEVQACBBVIEQUAUWCoAERQigoCxBFgFUWIsQUBKsFiLEBUUAAqwZMWSKAAKipTQAlUVFQGTFkKAARUiosABSKkVDQAKsVIqAqRUWLAggAACwF2z4cPlM5j9rsJNTUa/R4axufn7I2GbWcvcFisoABoFE2oACwAVkAyAAACCgQUIoigLA0ixQUAiCgIoAgLEWALEWAqxFhVAEAAUBYipFFBGQIoCgiggAA89UH0bx1AAAFUBkFiLBRQQCBBVIEQUAUWIsQUCIoRdAACKLEWBoBUEZJpUUWIsFFiLEAAqwBdIqMk0oALoVFNCWgC6QIsRkigAEVIpVgAikVIqAAKsCKgBF0gkUkXQpAEAWGhSLJcrJPG+wc3SYd7k73uxiWjbxxmOMxnuUGGFipFACLoUAQBdGgFhpWVAAADYoCARdA0AICwBVAQCLoRdACAsRYAsRYCgQUWGhAAFAAgsNLIioyTSooAAqKUAEWAArz/RoH0bxQAF0aBFFRYimhRAAAIaWRFFhoFFiLEDQogECDSgICxFgGgWRFRYaUADSKKaXSCLDQKAukVGSaUAAIKkVKoC6QRTS6Q0jJNKKApVAEUi6SKgAACw0ikVF0BFJF0ikAQABVipFAbnSY93i39K7afjdOxxx7uMx8ozTJkaIrLAAKoCABAUWGkVQEAA2EXQIAA0oCAqLBVAAILpkABQCICw0sgIyTSwBYaEUAFAAFiLEUWIsRYoAC6RShoBFF0ipQ0AK8+AfSPFXRoEABFFho0iqAAQ0sgoRdGkAFRUWGlAAiKaUEUNCwDQAQWIqKoGkqwWJpZEBYaAAEUVFFUAA0KKAM0FSMtIIyTSigGhRU0oALpFSKaEUFNIEVNKAqRUVYEEAAVTRFBFBFcnBh3uXGfHbf01Oix3nb5RuM1jIARDRpYIoAC6NAirFBAAADRpBQBV0aAUVFiKaNKAARA0oIoAgLDRIAsNAKQIiqAAAKGhYimlkRYBpQRQDQCppQAXSKimhFAAefBo0+jeMoCALo0iqAAQIKpBYgAqKiw0SAoERTRIogACixNLAF0ixFNKCAsRRRYixFAAF0ixFNKABoUVNKDNoGhQJFiMkUAAVIosAEUipFSgAKsVIqAaIqKSGlgBAEFNEUVIoIoGjQrb6Kfq8r51suHpZrhx+LmYrnfkDRoFAQNLoBV0aUZNAAACbFAFXRoBQBAWGiCqBEDRpRFAEBYiwBYiwFAgppYCAAKAQF0QXSKiw0RFUDQCppQAEWCoqKAAAA8/AfRPFABpkAgAQU0SKRA0oCixFiCgIoQIKoCAsRYAqLEU0RRAAgppRYgmlAqiosRTQoAAEFRUqgLEE0y0jJF0mlAA0KVSAIoaFAARRdEVBIoIEUBVgQQABVipFAARoipFQdhwzXFh9TNjxz9Xj9UZMuawIIAEBV0RU2oAgAGw0sBAAGlAQFAVQACCxkABQCIGlkFgGlgQDSwEUAFAAgsRYiiwIixQAFiLCgAihoVKJpQFF0jJBNChseegPo3jgyEAAAiibUIsBQFiCLFEAgQaUBAIEBQAFiLEVQEWCwWIIsAUAQFiLBVACCoqVQBKCoqAySKLAFFRQQAUVFBFAAWKkVAipFRYRUioAAqxUihoARdARUUgCDs8P2Z9Spj+zPqVlzAAWBBNrtkAgAACiAALpQEUVFFUAAgRNigIuwCIBFAFigBAiLpQAABRYixFFiLEWKAACwEWAgAoqKCKAAMmLJKoAg89AfRvGZAAACqQIgoAosIqAQIi6UBDQBBQigCxFiKoCAQIiqsRYKAICxFgqgALEWFUAZoKioDJiyFAAFSKiwAFFRUpoAFWKkVKEVIqLCKkVAAAFgKRQRQIqKkUACLBFdjx3eGN+EZMOG74sPqZsuSwICrFSKgAIACCgAoA0AIaFUFAAWAMqAIBAgKsRYCkCAoCKACgLARRYiosURQCALAAARYKipVAAGTFklNAKioKA89FH0bxgAVQEFAFFiLEFAiKEUFAIgEUABYiiggECIqrEWAACwWIsRRQABYKiwEtAgqAqMkVFABUUqwARRUVKAAoqMkoBFQIEUVIoIAsBSKAACNEVIqACoEFgLpu9Nd8OLlcPR3fHZ5VzsudnuRYRUABAANigIAoKAIoqgoAAKMroAAIEQVYiwFIEBQEUAFAWAiwWIqLFEUAAWIsAARYLEWFUAQFRklAFRUUUEFAeegPo3jaCQ0ptVkNAiiosA0aUZAgQVQEUIEBQWIIsNAqgRFNLILEDQAoCyIqLDSgAaAWJpUUBdIIppdIaIqaUUNCippQRRdIqBoAIAukVGSaXQEUkXSKkU0IAAqxUigAIpDRFRQBAikAWKiorY6O/OynnNtppdNe7y43z9je0lZvyRQZZAAIuiCAAKoCKACsgAAi6QAE2oBEF0aFA0aUAIujSKAAACixFRRYixFUAAkFgGgEUWRFgpoBABdIIyTSiioqAqRQADZp56GjT6N46i6NIAAqyGhUACIppdAihAgLo0ACxFiKqKIBDSyIosNEAGU488vDHK/wZzpuW/4LPrS1XEsc06Tlvuk/iynRcmvHGJs24Bz/AKFyfSxP0Lk88TcNxwLHLej5f+m/xT9G5ZP2N/VTa+zjGV4s8fHDKfwYoosRZEBTSigGhRU0qAC6FRTQigLoEZJpUBUVFhFSKUAEVYaIoJpQRSGiKlUAQIuiApIuiKAAguN1ZfL2uyl3JfN1re6bLvcU+HsSpk5QGWANGkFAFXRoEUAFXRpQABBQEUAQCLokAWGjQKQIiqAAAKEFiKaWIsQNCgoSCwDQCABoUWGhFAXQIyTSooaFQNLpFA0AVYAIPPgH0bxlAFBdGkFAiKaNKIAAoQ0sgCosRTSjPj4eTk/ZxuvP3IMCeLbw6KT255b+EbGHHhx/s4yJs3Gjh0/Ln4Y2Tzvsc2HRfSz/AISNpYzam64sel4sf8O/rrkxwxx/Zxk+qKIgukWIpoigBoWIqaWQWFDSXHHLxxl+uKIOLLpeLL/Dr6mF6Kf4c7PrbCw21to59Ny4/wCHc+DissurNV2jHLDHP2ZYy/WeJfE61W3n0WN/Ytx+9wcnT8nH447nnF21K4wNDQqaVAAFGTFklA0KippdCgaAQU0RRUkUEUA0KRSCAaFQJF0RRUiggaNEUBz9HnrO4+ccC4ZXDOZT3VKtns7ISXclnvXTLksARTS6AUAQU0RRQBA0aURQBAABViLAUCCmjSiAAKAAaWQWIpoiiKAALE0sAA0iwWGiIoAAsRYlFAkRTS6FA0AAAigAPPtLAfRvHAAZAMqECCqAgECAqoz4+PLly1jN/FFY6cnF0+fL4TU862uLpcMPbl87L7nPGbU24uPpOPj9t+dfi5gZQAiIaWAKLpFiKaIoAAhBYiwU0oIC6RYimhQAgqAALHFydPx8nu7t841+Xps+P2z50843VNtSurG/y9Nhye39nLzjU5OHPivzp7POLtqVxrpGQ0ml0LATS6FRTQCAAKsVIoACLCKkVFAEFgQBYqRUUNCgQBFNGlgK3Okz73H3b44/g52hwcnyfJLfC+yt9mueU9wBBQEAFFUAACMigCgCC6NCgaJFIBo0oigAoAAsRYiiwIiqAAQICgIosRYAAii6RYgaFAFRUUUgAAii6RkCaFE2PPQH0jxxYoyAA0oCAQICjLHDLPLu4zdbvB02PF7b7cvPyS1NuHh6S5ay5PZPL3tzHGYzWM1J5KRi1N7CKIAEAWAgAIosRYKoCECCwUWIsQAWCxFiiACxBFAUBQRQRQs3NWbgySjU5ej/AMXH/pa1ll1Zqu0cXNwY809vsy8121Mmgq8nHlxZd3Kf/aK6QVFKACKsVIoaAEWQipFQ0AIqwICrFSKgAARUigAI0sCCbBvdNyd/j1fHH2NFycHJ8lnLfC+yolm47CBPAZYABWQAACbFARQBAFUAUAIETaqAAAKECIqrEWIKAKAQAiiKAsBFgIoCxAIoKLEWICooABVgCxAUEUADTz0ZD6J4wALpQEACCjPh4suXLWM+u+TLh4cubL2eyTxrf48MePGY4zUS1LTi4seLHWM+u+bMIwyEURQAAgRF0oCGhYiwVQEAgQVViLCgAiwWIsSigICxIoAAoqKVQBAZMWSKAAxywx5J3cpuNPm4cuK+ePureMpMpZZuU2sunWjl5uC8V3Pbj5+TiV0GTFkAAlagEVFSKAARUBkkUqgCBFSKAAirAgKAMixUiitvpeXvY9y+M8Pqc7r8MrhlMp4xv4ZzPGZT3pWMoqxREAE2KAi7AEAAFVFgKALpQENAAoBBVgLGRFigoBACKAAIsFiLEUAAWIsQ0pBYiixFgABVgAgMmLJKAAoAG3n4D6J4+gUNqAIDk4eHLmy1PZJ41OPjvLl3cXY8fHjx4zHGexLdJauGEwxmOM9kZAwyECCqAgECIKAiixFgooAARFCKsBFBAWIsSqKCAsRYAALBUUqgCAqMkNIoChBUAACyWas3K0efgvFdz243wreMsZlLjZuUlaxunWMmfNxXiy17r4Vg1t0gAiwipFRQIqCRVgLoiggKkUABFWBAUAQBYIpFIoEcvBy/J5av7N8XEC6dkrW6bm3rjy/g2WXOzQRRkAEAAFBQUAFARQAUAgBFWJtUWKIugAAgQFARRYiwUAQFiLEFAiKLBYCLAAARRUZJQAFgqKKAA8+DRp9Ft421ARRcZcrJJu1G70nB3Z8plPbfD4RLdJXJw8M4sNeNvjXLDRphlQIKugEAgRBdAIALBpFho0CgRAIaWQUWGhABZBUZJpUAFiBoAUVFgpoBABdJRGSaUUA0gKaAFiKimgBWPJxzkxuN/wD40M8Lhlcb4x2Li6jh+Ux3P2p4fE21jdNJdJPFVdABAikXQEVNKigQ0BFAUCLpFIAgCyGkUigBFICgCCxucHN8pO7l+1Pvaay2WWeMQs27IcfDzTlmvDKeMcjLnoAQXRoAWGhQBdGkUAFAACCxFFiLEFAFCBAXQCAsRYKaARQFkBFhoRVWIsQFhoAAFAXSBFTSooukUU0AAADz8B9C8YBZLlZJ40Vy9Nw/K57v7M8fi32PFxziwmM/izjFu2bVAiIaXQIoAARdGkAFRUWGjQqgIBAgqrEVABdCosNCCgaQFTSigGhRYaAAXTIjJNKKAAKmlSgC6QRTQKAFWC6FRWn1XD3cu/PC+LgdlljMsbjfCuvzwvHlcb7lbxrGLpIo0sVIqKAARSAoAgsCCKAAsVIqKaNLAUAQXRogC6NCopjbjZZdWN3h5pyzV9mXk0iWy7l1YliWbdiOLh55yfNy9mX4ubTLFmgXRoRQ0aRVAAAFAIKuiQWIGjSiKAQF0aBAAFFhoRQFBFhoRVJBYgaWIsAAFgC6QRkmlQANCkU0AAukVBdAPPgH0Tx102ej4vbeS+72RwY43PKYzxt07HHGYYzGeES1Ky0KMMhDRoVQEAhpdIACKLEWCqAgAQU0sgsQNAALEWIqgaQFiaUADQosTSigCAqKiqAAqKgAAKkVFgAKAukUVNKA4Oq4u9h354zx+pzrrc1RZ7OskXTPkw+T5Lj9jFXVNKCAaIoACKLogKAIKaIqKimjQKAiml0QAF0aRRQADRpFVscPU+GOft8q12XFN8mM+KJZt2ICOagIAAoAKuiQWIGjSiKAAENGgUBFFhoiKAALEWIKaFiKmlkFgGgAAEUWIsKKAiippRQDQCmhAAQefBpZLa+jeO2ui4928l93sjb0x4sPk+PHHyZsVmgCCgIBAgKAyoqLBTRIoABEDRIoKaWAgLpFiKaUACBEFAFgsRYVQBAXSLEDSgKGhUE0oALpFQIAKAuiqKmlRQDQpFRUHB1WG8ZnPHHx+pquxs70svhXX5Y3HK43xixvGoaIo0kigihpYCkAQAXSKRUkXQEUgKAqAAirFSKGgAVQGQcnBN82H1uNydP/AH2IX4b+jSjLkACgABDSxFFhoRVAAIaAUBAWIsGgBAVFiBoigCxNLIiixNKAAii6RYBoURQkFAAFFRUoAukIgugV585ulw7/ACzyx9rhbvR4a47l9Kvor8PFrZAYZBRNqAQAiibABFFiLBVAQCBBVILEAAUWKIAEQFgCgLARYCKAsSiLFBQABUipQBUEUBQAqxVRUUAFgqKlAAFjU6vDWcy91bccfU4d7ivw9ptZWjFAdQAFgQRQBBYqRRSKkUUAQWBBAFiipFAUFE2ACGhy9N/fYuNnw/3uH1hfh2ADLmAAACqoMigChAgKAgAQXQsBFAWIBFACCxFFiLAABYAqARRFAWBpFAAFSqigijJAFEDY8+dpx49zjxx8o6/gx7/NjPi7J9BXi5AoztAAAgQXSgMmhYiwVQEAgQVSBAUBAWIsRVAQCKCgLARYCKAALEWIqgAKipQAQFICwAKsBVRUUAFiKVQBAipFFiws3NeZFQdblj3crj5XSObqse7y2+ftcKusIqRUUABYqRUUCKKAFFgQZAWKLtIoCgAKAyARRRlhdZ434xFQdiEu5L5iOQAKsVFQUBFAIARQ2AERQiibUAAWIsQ0oERVWIsAAFgAgLEWAoERRYAoCoIoALEEVkMWSLAAHw3R475LfKN1rdFPmZXzrZfQ14lUBlAAFAZUWIsFUA2AEQ0LAgqgICxFiKoCAQICgCwWIsFAEBYixDSgCixFiUAEBUUWAAoDJBFAUBRUUEAFAiwipVAEGt1mP7OX8Gs3epm+K/CtJY6Y/AANAsEUiigkUBQWCBAEVYqRQABVgQQAEVQWICp71Fb3De9xY34M3D0t3x68q5kcrPcFE2CqIoAAQICgIoQIKoCAsRYhpQIgEVYKigAAiixFgKAiixFgAAoqKhoBUVBkhQigigAPjukx1wT42ubTj4Jrhw+pyPfrxKACLo0CACo0iw0AoCARdEgoRdCACwU0KMgQIC6AFFiLBTQCAqLEoaUBQBAWGgAgqBoAUARRkxZCgAQVIqVQF0CKaXSVSKioAAMOWb4s58Gg7G+2WfB1w3iCw0NkVFFIqRRQF0gQBFWGiKAAKLoggAIq6NAbF0CoIoQ2rY6TLWVx842WlxZdzkxvxb2mWMoKioigAAAugEACDS6AQFRYBoUZAi6JBRYaAABQFiBpQRQgsFNAAKixKGgEAWBVFTSooC6BBdAPkeP+7x+qMkx/Zn1K994YLo0igCAsNGhVAQCBBVILEAFBFho0iqAgKmlAA0NCw0AAukEWGhFUABYmlSgC6QRTQKAFWC6RkippQAXSKigACkXQoqaVAAQANILHW3xv1uyddn+3l9dWN4JFSKOhDRFFAAIpBkWGiKKigKBo0gsAQIuiAq6NCoAAppQQG/xZd/jxvwaDZ6TP9rD+MSplPZs6NKIwAAujQIAAoRdGkUBQRYaNIKQIiqsRYAAACoqLDQgoGhRU0oCyIsRTQCACigjJCAAoqaUAAHyWP7M+pU4/bhjfhGWnvPDAEUAFZAIAEFNLIEBdAICxFiKoCAQ0ugABRYaBQBAWIsRVAAILEAABYaEUAFAXSKjJNKAaFFTSggLpFAiiooAgAaKEU0Io67OfPy+uuyjrsrvK34kbwY6XQqugAAuiCAKaRSKiigaNILAEANLoUgshpA2bNGhVNEVAAFXTLjy+TzmXkxEHZDh6bPvcer44+xzI50DRoRQEUIujQoAgLEWAoEZU0sgsA0AAAiixFBQNIosTSigGgFhoQF0i7RTRo2oJpQRRYigAJQAFfI8N3w4X4M3F0t3wY/D2OV79eHQBFXRpQACIGiRSCmlBABYimhQAgRBQBRYiwUAQFRYgaIoKAsQTSgAsRYgADQC6QRkmlFANBBSCKGhRTS6FSmk0oIAAEVIqAaWAsTwlrrnYcl1x5X4V1+iOmJFSKrYBpBYEXSKRUihoAFIqRUABFWBF0BFQQUNGk2qgCgaNCqAyOTg5Pk+SX3X2VvOu03Om5O/hq+OIzlPtzAI5gA0oCACwDQogENKimlgAAIoqLANKCKLEWCgACxFiAAgKHvFNKCKGhQTSgAaFQTQoLt8Z0V3x2eVc7U6LL5+WPnNtt79eLfldGlEQAQCBBVILEAFgpoiiABEDSgABBo0sBAVFgGiKIoBANKCUAWIJpQFACrBkxZIoAEFRUqgACoyQIqRRQBANClEUEVYEEVx9RdcN+PsaTa6vL5uOPndtVY6YfAANLAggsVIoAA0GiKgQBAUgKsVIqCKAqgIAA0oDIAAyZced485lGIGnYSzKSzwqtbpuXV7lvs9zZRzs0aNKIALANCiAQIiqQICgAKixFNEURQCBo0oAAsRU0sBAFQqiwIixQAFRQAEUVFDQAGnwnT5d3mx+Psb7rJdWXydnje9jLPfNvoK8XJkAwgGrfclswm8rMZ526FZEa/L2h0XDv5XrOnw1475J7GryeknY/Dvvdo8F17dY3f4JtLlJ812Y6PP007Ewuv0nPL448eVjXz9PeyscbcePqsr5dyTf3jPm4d30ix8nn6wuilnyfRdTlPjljHBn6xbqzDs2b91y5fx9iJ5+Hd9oPg+T1h9bdfJ9F02PnvLK/k4M/T3tbK3u49LhL4Sce9feM+owehkeaZ+mvbmck/Sscde/Hjxjgz9Ke2s8rb2jzTflqT8DSeqx7PU9VdXyryLPtntLkx7ufaHVWeOvla4/6S67/O9T/Ny/M0z6qdnsOr5UkeO5df1meNxz6vqMsb7ryZfm4/l+X/ncv+umj1f9PZl1fJ4x8ty/83k/11lh1nU8Vt4+p58LfHu8ln+6aPV/09l1fIjyLj7a7T4sZjh2h1WMnu+UrZw9K+2+O7naPNf/AC1Z+CeFqdXj9x6qPMeP027cwmv0rDP45ceNrZ4/WD2tjfn8fSck14XCz8KeGtTqsHopHwnF6x+qmvlez+DLzuOeU/Ns8frI4tX5Ts3kl93c5Zfxiarc6jj7vsx8tx+sTsvK6z6fq8J592X8K2+H047D5f2up5OK63rPiv8Asmq1ObC/bvljruH0i7I57+r7S6a32ey56/Fu8XUcHPN8XNxcm/oZyjcyl+K5BdXyqJW4AsRUZAAQUqgCAqKLFVFSgAgAsKIoIpFSKAAitTqst8knlHCy5Mu/nll51irrJoipFRQWKKkUBQIqCRQAFgikFioMVigpFIIAA0oDIAADIACKKjd4OX5TH2/tTxabLDO4ZTKeLO0s23xMM5yY96KOYsRYKpAjIpAgKAAAiixFgKAihFBQFgIsBAARWSElvhLfqWY5fRy+xFgL3cvo5fYd3L6OX2Coqd3L6N+xRABKCoooDQ7U7f7L7Fx31/XcPBfGYW7yv/4z2klvtEtmM3a3x5/2t62um4t4dldFnz3/AJvUfNx/hjPbfuHedNyX30/Jl/IcGN1t8nl6Z9VZ83peGXzttP689qY4zHDDpsZJ9C3/AHfPD1d14F5s79u7z9Mu2s5ZOpwx39Hjx9jgz9KO2eTW+0Oaa+jrH8I6sGfHl3bnL2x2jz7+U6/qspbuy8taufLycltz5M8rfHvZW7YgzbaagAAAAAAAAAAAAAAAAAAAAAAABLcbvG2X4ADa4e1Ov6f+563qeP3fN5cp/u3cPS3tzjmp2ly3/wApjlfvjqBNNTPKfFdz/XHt394Z/wCjH8j+uPb37wz/ANGP5OmDUXzc+9dz/XHt794Z/wCjH8nLwem/bvDn3surx5p9Hk48dfdp0Iah5ufevtek9ZOc1Os6DHKfS4c9fdXedJ6c9idVqZc+fT5X3c2Fk+2bjy4ZuEdceq5J/b2rput6XrMe903UcPNP+3nMnP4eLw/DLLjy72GWWGXnjdV2nSelXbXRezi7Q5rPo8nz597Nwfox62flHrjJ5X/Xrt7/ADeH8rH8lx9PO3scpb1XHlJ7rw46v3J4K363DtXqY8x/tB7c+l0v8n/7J6wu25Zbels8vkfH708ur6zjenDzeesjtXc30/RWeXdy/Nz/ANpnW/u/pf8AXkXCr6vjegq+C/tO5P3Vh/Ov5Of+07h/dfL/ADZ+SeDJr1XF3fbD4+eszs/U30PV7+vH81/tN7P/AMj1f24/mngy7Nep4u76+K+P/tN7P/yPV/bj+Z/ab2f/AJHq/tx/NPBl2PU8X7PsGHNl3OLK/DT5fD1k9k3GXLp+sxy987suvvZc/p92JzTHHHk6iT374r7DwXs1jz8X7O4HT4el/YmWWv03u/HLDKT8HPh6Tdjcm+72jwTX0rZ+Jqu85uO/GU/12Q1en7V6Dqrrg63p+S+WPJNtpmumNl94sVIo0AARUioACKsBkgkUBdAsECBqmr5C6BRNqAIAyA2ACgCCgsQZ8XJeLLc8PfG7jlMpLLuV17k4eW8eXnjfGCZY7bwksym5dyrPFlz0EM88ePG5cmUwk9u8rqfe0Oo9IeyOkuuftPo8LLrV5Zb9yyW/BcpPmuwWPnOo9YPo5weHXZct/wC1xZV1vUetXsrCfqOj6zlvt1vu4z8W5x536ccup4p85R9qPO+f1s8ntnT9k4zyvJzb/CNDn9aXbPJv5Lp+i4ZfD5mWVn21qdPnXO9fwz7eprJb7njfN6wfSPm8Ov8Ak/bv9XxY4/w8PBoc3pP231H952t1l9/s5bPwanS5fdcr/Jcf1K90HkHYnrD7Y7K7nHz5zrunx9nc5r86T4ZeP27ffdienPY3bWsJz/ovPf8AhdRZjb9V8K5Z8GWLvw9Zx8ntvVfQkCOT9agCix1PbfpR2V2Bjf03qZ8rrc4OP53Jf4e7+Lzzt31ldp9pd7h6CfoHT32bxu+XKfHL3fw+10w4cs/h+bm6rj4va337PTeu7a7N7NtnWdf03BZ4458kl+zxdF1nrK9Hul3OPm5+qynu4eK6v8bp5BnllyZ3PPK5Z323LK7t/ij9OPSY/dedn/J53/zJHovWetvxnRdlfVlz8n+0dH1nrK9Iep3OPm4OmnlxcU39t2+WHWcGE+n5s+s5svnJv9T2/wBrdZn3+o7T6zkvx5spr7K4f6T6/wDz3V/zsvzaw6eGOFzyvzWz/SfX/wCe6v8AnZfmf0n1/wDnur/nZfm1hdRPFe7Z/pPr9y/p3Vbnh+uy/N2fR+m3pD0Wvk+1eozn0eazkn/7OjEuGN+Y1jyZ4+8r7XpPWv2xwyTqem6TqZ56uF+72O76T1t9BnqdX2b1PDffeLOZz79PLxyy6fjv0/Rh13Pj+T2npvWF6N9Tju9ofI3W9c3Hlj/tp1XavrW7O6beHZvS8vWZf8zP9Xh+d+55WMTpMJXXL+S5rNTUfR9ren/b3au8b1d6Xivs+T6b5n23xv2vncsss8rllbllfbbbu1B+jHGY+0j8WfJlnd5XYA0wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAANnpu0+u6P/ANv1nPxfDHO6+xrCLLZ7x33Tem3bPBrvc3Hzz/uYT8Zp2vTesS+HU9ny/Hi5NfdXxgzcMb9O2PVcuPxk9E4/TzsjLGXKdVhfK8e/wqZ+n3ZOOWsePq855zCT8a88GfKjt6/l/p95l6w+hlvd6HqbPde9jNuHL1jY9293s2792+X2fg+JF8rFm9dzd31+frG6i4/M7P4Mb53ktcWfrD7QuOsek6XG+fzr/u+VF8vHsxer5v2fS5esDtfLGzHDpcb5zjvs+9xZenXbeWNk5uDHfvnFNx8+Hgx7M3qeW/lXd5emfbmWNn6bJv3zjxl/Bxf1s7c/ePL9k/J1Ivgx7J5/J+1/12WXpL2znlcr2n1O75ZajDk7e7V5ZJn2l1dk9v8AeWfg0A8M7M3kzv3W3/S/aP7w6v8AnZfmf0t2jP8A5/V/zsvzaguonjy7t7j7e7V4pZh2l1c34/rbfxcmPpL2zhlMp2n1W5557jrRPDOyzlzn3Xb/ANbu3f3ly/Zj+Tm4vTbt3i7v/rJnJ9Pjxu/rdEHgx7NTn5J+V/19Nx+sLtnCayx6XP43j1+FbXH6yesl/Wdn9PlP+nPKPjxnysezc6vmn5PuuP1lcd7s5ezMp9K4cv4bjm/tJ6L939V/rxefieTg6Tr+eff/ACPvOT1ldPL+r7M5cp/1csl+6VxcnrLy3Pk+y8de/v8ANf8AaPiA8nDsl6/n/b/kfZcnrK6u2fJ9ndPj597PK/k4eT1kdp5a7nS9Jh5+zK7+98mHlYdmb1nNfyfS5+sLtvLLeN6XCeU4t/jXDl6c9vZZWzq8Md+6cWOo6Aa8vHszep5r+V/13P8AXL0g7lwnavPJfHWp/s4OT0m7b5se7n2t1tnj/e2fg60XwY9nO8ud+cr/AKz5efl5rvl5eTk/88rl+LDwBpgAAAAAAAB33Ynpt2z2J3cOPqLz9Pj/AMDn+djr4Xxj7/sT1jdkdp64+qt7P577uW7wv1Zfnp5EOOfBjk/Tw9ZycftLuPce2PSrsjsPimfVdXhlnlN48XFe/nl9Un4159276yu0+0u9w9BP0Dgvs3jd8ln/AJe7+D48Zw6fHH593Tm67k5Pae0XLLLPK555XLLK7uVu7b8agP0PxAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP/9k=", "gradient-ocean": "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", "gradient-forest": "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", "gradient-peach": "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", "mountain-day": "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBAUEBAYFBQUGBgYHCQ4JCQgICRINDQoOFRIWFhUSFBQXGiEcFxgfGRQUHScdHyIjJSUlFhwpLCgkKyEkJST/2wBDAQYGBgkICREJCREkGBQYJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCT/wAARCAImA+gDASIAAhEBAxEB/8QAHAABAAIDAQEBAAAAAAAAAAAAAAECBAUGAwcI/8QARRAAAQQBAQYDBAcGBQIFBQAAAAECAxEEBQYSITFBcRNRYSIygdEHFCNCUpHhFWJyobHBM0NTkvBjgiQmotLxNURUg8L/xAAaAQEAAwEBAQAAAAAAAAAAAAAAAQIDBAUG/8QAMBEBAAMAAQQCAQIFBAEFAAAAAAECEQMEEiExQVEFFDITIkJSYRVxkaGxIySBwfD/2gAMAwEAAhEDEQA/APo9Ci1Cj6J8WrQotQoCtCi1CgK0KLUKArQotQoCtCi1CgK0KLUKArQotQoCtCi1CgK0KLUKArQotQoCtCi1CgK0KLUKArQotQoCtCi1CgK0KLUKArQotQoCtCi1CgK0KLUKArQotQoCtCi1CgK0KLUKArQotQoCtCi1CgK0KLUKArQotQoCtCi1CgK0KLUKArQotQoCtCi1CgK0KLUKArQotQoCtCi1CgK0KLUKArQotQoCtCi1CgK0KLUKArQotQoCtCi1CgK0KLUKArQotQoCtCi1CgK0KLUKArQotQoCtCi1CgK0KLUKArQotQoCtCi6MUncQjU486J3V8j0r0FDU9rz3FG4p6UKI0x57ijcU9KFDTHnur5EUetCvQnTteVCj03EIVijUYpQotQolCtCi1CgK0KLUKArQotQoCtCi1CgK0KLUKArQotQoCtCi1CgK0KLUKArQLUAJoUWBCytCiwArQosAK0KLACtCiwArQosAK0KLACtCiwArQosAK0KLACtCiwArQosAK0KLACtCiwArQosAK0KLACtCiwArQosAK0KLACtCiwArQosAK0KLACtCiwArQosAK0KLACtCiwArQosAK0KLACtCiwArQosAK0KLACtCiwArQosAK0KLACtCiwArQosAK0KLACtCiwArQosAK0KLACtCiwArQosAK0KLACtCiwArQosAK0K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", "mountain-dawn": "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBAUEBAYFBQUGBgYHCQ4JCQgICRINDQoOFRIWFhUSFBQXGiEcFxgfGRQUHScdHyIjJSUlFhwpLCgkKyEkJST/2wBDAQYGBgkICREJCREkGBQYJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCT/wAARCAImA+gDASIAAhEBAxEB/8QAHAABAQACAwEBAAAAAAAAAAAAAAIBAwQFBgcI/8QAQRABAAICAQIDBAcGBQMEAQUAAAERAgMEBRIhMUEGUWFxExQiMlKBkQcjQqHR4RVicrHBQ1NjJTOS8CRzgoOisv/EABsBAQACAwEBAAAAAAAAAAAAAAABAgMEBQYH/8QALxEBAQACAgEEAQMDAwQDAAAAABEBAgMEEgUhMVEiQZHRE6GxMmFxQoHh8BTB8f/aAAwDAQACEQMRAD8A+ZUUuinoK1oiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKF0FIsVRStZIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUUUiRVFFIkVRRSJFUFI2UUrtO1VliaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETRSu07QiaKV2naETQrtAiqKXRStZIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKF0FIuil0UrWSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIihdBSKopdSVKtZIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIiil1JUlIihdSFIvtO1VFK1kie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie07VUUUie0VQUi6KXRStZIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKF0FIrtO1dFK1kiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO07V0UUiO0XQUiqKXRStXiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIoXQUi6KVUFQissTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTRSqgqCkTQqoCkXUlSuilWSIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6ZjXlKKRrqSpbo1T6yz9FBSNFSVLkfRx7jsj3QjyI49SVLkdke6Dsj3QeSI49SVLkfRx7mPooPJMaKkqW6dU+kpnXlCaRrqSpXRQRFSVK6KSRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSVK6KCIqSpXRQRFSLoCKopdFK1kiKKXRRSIopdFFIiil0UUiKKXRRSIopdFFIiil0UUiKKXRRSIopdN/B4HJ6ly9fE4ejZv37Z7cMMIuZn/wC+pTPt8uLRTlczg8jp3K2cXl6dmjfqynHPXnFTEtFFRj398IopdFFTEUUuiikRRS6KKRFFLoopEUUuiikRRS6KKRFFLoopEUUuiikRRS6KKRFFLoopEUUuiikRRS6KKRFFLoopEUUuiikRRS6KKRFFLoopEUU2RjM+S41xHn4opGmMJnyXGr3tvaUjyIiMa8oZpVHaioiaKV2s9hSIopfZB2wUiKKX2wdsFIiil9kHYUiKKV2naUiJxvzhM6vc20UmkcecJjzYpye1M64ny8E+SY0UU2TjMebFJpEUUuiikRRS6KKRFFLoopEUUuiikRRS6KKRFFLoopEUUuiikRRS6KKRFFLoopEUUuiikRRS6KKRFFLoopEUUuiikRRS6KKRFFLoopEUUuiikRRS6KKRFFLoopEUUuiikRRS6KKRFFLoopEUUuiikRRS6KKRFFLoopEUUuiikRQugpF0UqilWSJopVFBE0UqigiaKVRQRNFKooImilUUETRSqKCJopVO79lfZHqPtbzvq/DxjDVhU7t+cfZ1x/zPugqu2ca48tvhwuh9B53tF1HXwOn6Z2bc/GZn7uGPrllPpD717FewvA9j+J+7iN/O24xG7kzHjP8Alx92P+/q7D2a9l+neyvT44fA1zFz3bNuXjnsy98z/wAejtmLbauF2u5nl/HX2w8v7b+wfB9sOL3ZVo6hqxmNPIiP/wCuUeuP+3o+CdZ6LzegdR29P6hpnVv1/wDxzj0yxn1iX6jdL7VeyfTva7p/1Tn4TjlhPdq34eGerL3xP+8eUp12/TKOt29uL2z74fmmince03sv1H2S6jHC6jhFbLnRvw/9vdEe73T78fT4upplz7O5x768mvlpn2TRSqKQyRNFKooImilUUETRSqKCJopVFBE0UqigiaKVRQRNFKooImilUUETRSqKCJopVFBE0UqigiaKVRQRNFKpmMbCIpUa/e2Y4RHzUikRUQUtmItWka6ZjG2ztKKiI7YO1dFIpEdp2rr4FfApEdp2r7TtKRHadrZ2sdpSI7TtX2lfApEdp2rr4FFIjthicabKKTSNVFNvaxMUUjXUSidfubhNTHHopuywifmicaTSIopVFJImilUUETRSqKCJopVFBE0UqigiaKVRQRNFKooImilUUETRSqKCJopVFBE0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", "sea-day": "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WMQRqCFjEEaghYxBGoIWMQRqCFjEEaghYxBGoIWMQRqCFjEEaghYxBGoIWMQRqCFjEEaghYxBGoIWMQRqCFjEEaghYxBGoIWMQRqCFjEEaghYxBGoIWMQRqCFjEEaghYxBGoIWMQNQFikEUgiWtJQRSCFlJQRSCFlJQRSCFlJRsdBqCC0AREwUZlWM0IdJFAaCDAagiKxBGoIDEEaggMBqCAwGgqMMmTekIokFEzEyWEZPSYikEaRKCKQQtKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKSgikELKdDet40fJ/a9RuevyeT0+nrzrTHGeyI7ZmeiD43Hyy5ca3BG56LkbjnbZjn0x5c61GSnbFe72H2u67NoN70saXctLTU4IvXJFLtRaOEnciq4dHcZm5cmM4xHrFy+Sx/KPs1+Sl+UU+Vrjx38jfSzEeVjN9mu3/g8y/LHlvp8M7nqORlI22I584qah6mtPWmvd1I+pvyQ2DJktlvtOmm99RGrtbm8c0cL9568w2+lj17tc2EdI/d5+x7zo+UO1afc9Beb6fUV51XCms8JiY7YnoO8jrbZtGh2XTf0u3aXHpcHOm/Mxwo508ZO2jUT3ccxF+iUEUghbNJQRSCFlJQRSCFlJQRSCFlJQRSCFlJQRSCFlJQRSCFlJQRSCFlJQRSCFlJQRSCFlJQRSCFlJQRSCFlJQRSCFlJQRSCFlJQKQFlKQRSCM20lBFIIWJQRSCFiUEUghYlBFIIWJQRSCFjDUEEFEEImTWZViNNCBTEDUEQpgRqCBTDEUgilJQRrMmZAIw1BGkSgikELRKCKQQsSgikELEoIpBCxKCKQQsSgikELEoIpBCxKCKQQsSgikELEoIpBCxKCKQQsSgikELEoIpBCxKCKQQsSgikELEoIpBCxKCKQQsSgikELEoIpBCxKCKQQsSgikELEoIpBCxKCKQQsSgikELEoIpBCxKCKQQsSgikELEoIpBCxKCKQQsSgikELEoIpBCxKCKQQsSgikELEoIpBCxKCKQQsSgikELEoIpBCxKCKQQsSgikELEoIpBCxKCKQQsSgikELEoIpBCxKCKQQsSgikELEoIpBCxKCKQQsSgikELEoFICxqCLQRGkIItBAQgi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQjSkEBLDKQQEsMpBASYi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQgi0EBCCLQQEIItBAQgWgBQNBlWA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBgNAGA0AYDQBSCNBGqYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmII0ApiCNAKYgjQCmIGgFKQRqCI1TEEaggUxBGoIFMQRqCBTEEaggUxBGoIFMQRqCBTEEaggUxBGoIFMQRqCBTEEaggUxBGoIFMQRqCBTEEaggUxBGoIFMQRqCBTEEaggUxBGoIFMQRqCBTEEaggUxBGoIFMQRqCBTEEaggUxBGoIFMQRqCBTEEaggUxBGoIFMQRqCBTEEaggUxBGoIFMQRqCBTEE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", "sea-dusk": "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dxxIpBBUoIpBFRKCKQQEoIpBASgikEBKCKQQEoIpBASgikEBKCKQQEoIpBASgikEBKCKQQEoIpBASgikEBKCKQQEoIpBASgikEB6XDvEm5cLbhOu2zLTHmmk47RekWras90xP4qTo6vU59dqs2q1OScufNecmS89bWmXMnGgiTLVSgikEVGI7WLSxotywYt10+fDjrkpObHas1v7OZiZUT8YODFe2HJTLSVelotWfhMS4PT4m4k1/Fe5zuW4+yjN7OuOIxV7NYiv/wDsmdtV9F8o2bhTNp9BGwRpveIfbnTVVYxrlFvxfn1Z8MikEOHHtyCUEUgjSJQRSCAlBFIICUEUggJQRSCAlBFIICUEUggGOrvWPxO2jr4IeSDtIzqoQRaCMiEejq+H900O34dw1Ojvj0uZdjJMx39HHWGdHs/gezuPFm6bptOHa9TkxzgxdnnFVa/Z+j2p/Am30g8NBFoIohBFo9Phi+PHxFt05NNj1NbailJx36T2pT8m/Im7Mo/b/kW4WrsnDFdzzUj3vdFla51xfUjz+l5wfoRNMdcNK46VitaRFYiIUREFH5DrdXerz3nv3ejMmRGTLjww8l60j8ZNpet6xalotE98SeDuV721mTtv9WVEfgc+y3vGe9IfYmrnxOSo3TDmnV2tatrVt9GYh8vgepoaZMelx1yvtRHf3R3HYAAAFH578tPC1d74YtueGke97Y8riOdsX148vpeUn89o/sLUafHq8GTT5axbHmpOO0T3xMKf9T+Rtfo50Gu1OkmXOny3xP49m0x/sfe+E9XeXDenv2cupn3dVBFoI+s5oQRaCAhBFoICEaikEB0slVe0fiSjlzwskkI3glBFIIqJQR2NHodTuGpppdHgyajPklUx46za1vIzV6PU6DUZNNq8GTT58cq+PJWa2rP4wS/YcCCKQRRKBSAFIIpBBpKCKQQEoIpBASgikEBKCKQQEoIpBASgikEBKCKQQEoIpBASgikEBKCKQQEoIpBASgikEBKCKQQEoIpBASgikEBKCKQQEoIpBASgikEBKCKQQEoIpBASgikEBKCKQQEoIpBASgikEBKCKQQEoIpBASgikEBKCKQQEoIpBASgikEBKCKQQEoIpBASgikEBKCKQQEoIpBASgikEBKCKQQEoIpBASgikEBKCKQQEoIpBASgikcmDS6jVWtXT4MmWa1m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RQBEoIoAiUEUARKCKAIlBFAESgigCJQRQBEoIoAiUEUARKCKAIlBFAESgigCJQRQBEoIoAiUEUARKCKAIlBFAESgigCJQRQBEoIoAiUEUARKCKAIlBFAESgigCJQKAIpSFJaCJWohSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSFJaCFIhSC0BSKQRSCM1qJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlApAUikEWpCkxW4hBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhBFqQpFIhAtSBSLQR5UbjqI76T/4lRumbvpjnyOvlubx58Q6P5emgjzo3W/firPhJUbry54f/wBifI6ns3njuhv3/Wu+gjpxumN88d/UqNzwT1rePIz8nn7N54vo7/J2kEdeNx00x9K0f+Jsa/TTH/MXjEk+Xz9m88R0t/ln9udBHFGs00/tq+ZUanBbpmp6k7eXs1nV4b9OWf2tBE+3wfe4/wCY32mP7dP5oJNazlx36a1BCLUnpas+Em8vjHqRfRiCN5fGPUcvjHqBiCN5fGPUcvjHqBiCEzWOczEeZntMf26fzQC41BEzmw1lTlpH/lBnvGCP22P+Ys32Z7+PutBHH73pvvqepPv2m+9j0kvZy9md63Tz+Wf25kEdf5w032rfyyTO56eI6XnyL8vn7M74npZ/LHaQR053TF3Y7yTO617sMz4yazo9T2Y3xnRz+TvII8+d1t3YY9SZ3TL3UpHqXPD8/ZjfH9H3/T0kEeXO5aienYjwqROv1E/tF4RBrPDc2N+I9L2166CPGnVZ565b+pE5cluuS8v8TWeF376xvxLh9uL2+UdZMm9I63r6nhzMz1mZBryv5c9+J+3H9vanPhiHOWnqTOr08ftanjGl8rx92N+Jc/txx6067Tx+0ifCJMncNPH1pnwqeUDXluLO/Eer7Y9OdywR07c+Rnznh+zk9IPNBfLcGf8AUOr+HozueN8sd59DJ3Si5YrP8ZPPA8vwTz/W9/07/wA6R91P8w+dI+6n+Y6AL8jh7J57re/6x3/nSPup/mHzpH3U/wAx0APkcPY891vf9Y7/AM6R91P8w+dI+6n+Y6AHyOHsee63v+seh86Y/u7+sGxueLvx3j0POBPL8F8/1vf9PS+c8P2cnpBsbjgX14/8TzAPLcFz4h1fw9WNfp5j6cx5SbGt08x/zYjxg8kGfLcWs+I9X2x7EarBMf8AOqVGbFPTLT1PFMJ5XPdvPiXP78ce7Fqz0tWfMpPpJ4IiZjpMx5k8r+W8+J+/H9//AI95BHiRmy16ZLx5lRq9RHTLYzvheXu3nxLh9+OvZQR5MbhqI+vE+NYKjc88R0pPkZ8tzbz4j0vy9RBHmxumXvx0/MqN1l88MeVjPl+p7N547o79/wBPQQR0Y3WvfhtHhJcbphXPHcnyep7N54zo7/J20EdaNy08z9ePIqNw00z9Of5ZM/L5+zeeI6W/yxzoI4ffdNP7WPSSve9P99T1J2cvZrOr09/ln9uRBE+3wfe4/wCaBGXFbpkpP/lBJvs138fdSCM9pj+3T+aCnHxj1I1m5rEEby+Meo5fGPUDEEby+Meo5fGPUDEEby+Mepk3pEqb1jzB6CCMnJjiHOSn80E+3wfe4/5oLN9me7jn3WgjjnVaeOuanqZOt00fta+XMvby9k3q9PPryz+3KgjgnX6aP2kz4RJM7jpo6Taf/Evy+fsxviOln8s/t2UEdSdzwRPKt58iZ3XH3Yrepc6PP2Z3xfRz+TuoI6E7r8MPrYmd0yd2KkeMmvkdT2Y3x3Q9/wBPRQR5k7nm7q448iZ3HUTH0qx4VNZ4bmxvxDo/l6qCPHnW6if2s+UQROozW5TlvPmazwvL76xvxLh9s17aMmax1tEeZ4c3tPW1p8zC54X8ue/E/bj+3tzlx165KR5kzqcESpy09TxQa8rnuxvxLl9uOPY980/3sE+/6f7z8pPKBfK8fdn/AFLqe2f+/wDb1PnHT/G/8pPzlh+zk9DzQXy3BjfiHV/D0p3PEuVLz6E/OmP7u/rB54L5fgnn+t7u/O6VfLFK8R86R91P8x0AXy/D2Tz3W9/1jv8AzpH3U/zD50j7qf5joAfI4ex57re/6x3/AJ0j7qf5h86R91P8x0APkcPY891vf9Y9CN0r34reUj50x/d39YPPA8vw9jz3W9/09L5zw/ZyekGxuWCZ5xePI8wE8twa/wBQ634epG4aeZ+laPGpUa7TzP8AzPyk8kE8twaz4j1fbHrxrNPM/wDNqVGowz0y09TxgTyvH3az4lz++Y9uMmO3OMlZ8yuU98HgmmfK/lvPie/fj+3vII8KMl46XtHmXGpzVSy35fiZ3wu+7efE+P34vaQPIjXaiP2s+cQCeW5t/wCpdL23/wB/7cAAPc+KAAAAAAAAAADAoNAGIGgDAaAMBoAwKDQBhoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAYEaAMUA0AYDQBgNAGBGgDEDQAAAAAAAAAAAAAAAAAAAAAAAD7Pbdq4Sy6DBfPq6TmtSJv28/Yntd8LuOPW62dPLubv/DXHj3PjAfoOm4c4U1mX2WmvXNkT7NNTMyj5rXcJbnj1uemk0GpyaeLzGO0xDmvd3nPp+M6fPZvp/wA+jW9Llnq8MHa121a7bOx75pcuDt/Rm8cpOqenOWcsuOe5AAFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADu6HZdx3LHbJo9JkzUrPZm0KIfw5nSPY2jircNl006bTxhvim03iMlWpnqjn1d55x/8f1/K8Zf8k/4T3z+G5fWv9z1uH+Csmoy5p3jT58NK1jsRFojtT384fQjFx3vWoyVxYdNpsmS8qta45mZn1PvcFrXwY7ZH25rE2cLmufLuPm+J8R1+HGcpl9no6fT4ct9HmbVwzoNm1Fs+k9vW9q9ie1k7UTHp+B0OKeKL7Nkw4tHfTZcsv2mO8TM0+HSeXgfSnz+68O7Dm1d9TuGa2PNmntTN8/Zfdyg8XR58eXU7utddeWbnGcfR8XvXEmt32mLHqa4qUxzNorjrMOfjLmTyj6Pifatj0Gmw32zVRfNa6mkZO26rr+B84fd6G8N4f4ZMePnb6gAOzIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADJmI6zEEzmx165K+oFg4Z1eGPrvwInXYo6RafIlHZB1J3Cvdjnzkidwt3UrHmLg7wPPnXZZ6dmPImdZmn6y8h3EekDzJ1Waf2kkzmyz+0t6k7iPVB5PtL/bt6j2l/t29R3EesDyfaX+3b1N9tl+8t6juI9UHlRqMsdMlvU33nN95YdxHqA8yNXmj678YKjXZo76z5F7iPRB0Y3C/fSslRuH2sfpIuDuA6sa/HPWtoLjWYZ+svGBcHODjjPit0yV9S4mJ6TE+BRoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAyZiOsxBM5sdeuSvqBYOGdXhj678CJ12KOkWnyJR2QdSdwr3Y585IncLd1Kx5i4O8Dz512WenZjyJnWZp+svIdxHpA8ydVmn9pJM5ss/tLepO4j1QeT7S/27eo9pf7dvUdxHrA8n2l/t29TfbZfvLeo7iPVB5UajLHTJb1N95zfeWHcR6gPMjV5o+u/GCo12aO+s+Re4j0QdGNwv30rJUbh9rH6SLg7gOrGvxz1raC41mGfrLxgXBzg44z4rdMlfUuJiekxPgUaAAAAAAAAAAAAAAAAejXhveb1i1ds1MxaHE9nuPOraa2i1ZUxLifxP0vhviOm6aCcuu1GlxZ637M1fZ5LlPOe/8Dy+K63Ppcc5cMrp0+Octmm08H6LatRh1eLNqbZ8cc5tMKXCnkj3jr/OOh/fdL/m1/uc2PJTLSL471vSelqy4nzPg9Tnz573c3s45memKPN3nYNLvsYq6q+aK4nNYxzEc58j0jweId33fb9Rjx7bofeaWo7W9la3YnxiUXo5y3nnZs05yer5riXh/aNq0Nc2i1k3zTeK+znJW/ajv6dEfMnfvsm7Xva9tt1XatM2mfZTzmTPmLdf4bq/8uT9B0tzhxnLnXi5Zu76Y6ILz4Mumy2xZ8d8WSvWt4UwQd82sAAAAAADJmI6zEEzmx165K+oFg4Z1eGPrvwInXYo6RafIlHZB1J3Cvdjnzkidwt3UrHmLg7wPPnXZZ6dmPImdZmn6y8h3EekDzJ1Waf2kkzmyz+0t6k7iPVB5PtL/bt6j2l/t29R3EesDyfaX+3b1A7iPWB5Ptcn3l/UTkvPW9p8x3EesZMxHWYPJ7dvtW9THM9ZkdxHrTekdbVjzJnUYo65K+p5YHcR6U6vDH134QROvxR0i0nQBO5Y7k7h8MfrJE6/JPStYOsBdHNOszT9ZeEEWzZbdclp8yAQJmZ6ywAAAAAAAAAAAAAAAAAAAAAAAAAAAAANAAVXNkr0vaPM5I1eaPrvxg4QB2I1+WOsVkuNwnvxx5SdQFujvRr8c9a2gqNbhnvmPGDzwO7SPTjU4Z/aV8yoy0t0vWfM8oF7kj14mJ6TBp45sWtHS0+o7iPXB5Ptcn3lvUe1yfeX9R3EesDyfa5PvL+o9rk+8v6juI9YHk+1yfeX9ROS89b2nzHcR6xkzEdZg8nt2+1b1Mcz1mR3EetN6R1tWPMmdRijrkr6nlgdxHpTq8MfXfhBE6/FHSLSdAE7ljuTuHwx+skTr8k9K1g6wF0c06zNP1l4QRbNlt1yWnzIBAmZnrLAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA0ABVc2SvS9o8zkjV5o+u/GDhAHYjX5Y6xWS43Ce/HHlJ1AW6O9Gvxz1raCo1uGe+Y8YPPA7tI9ONThn9pXzKjLS3S9Z8zygXuSPXiYnpMGnjmxa0dLT6juI9cHk+1yfeW9R7XJ95f1HcR6xifceV7XJ95f1Po+Dtj03EObUY9Xrc2O2KsTXHjtEWt8Z590f7mOp1c4cd5cvovHju7Mevwrwvot902bLn1GSt8d+z7PGnELrL+P+x99odJXQaPDpaWtamGsUrNk1HgeRsXD2n4fjNGm1GoyRmU2jLaJUx8FEHrdqfjJ8HxXiN6vLZvo9vT4dufl2A0dZz8ZB5a6Oz2o+P5kzlrWHN4iI/E+M3rinedv3LNptLs/vWGkx2csUyc+X4cuR5uq4v4i1Omy4K7DfHOSk07cYskp/hMHp4+F58szfT+3PermPO4s3rFrt81FpzY8lcU+ypbFHKax+Pf1k8WdfijpFpOvn27WaTHF8+k1GGjUWyY5rD+Dk4D73TnHjnHj9nj5eu3XcncPhj9ZInX5J6VrB1gbuo5p1mafrLwgi2bLbrktPmQCBMzPWWAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/QNH8nG26jTYsnzpmyWvSLTOLs9mXHd+B7nD3Cmn4czZsmDU5svtqxW0ZKxyUvlMH51w5xJm4c1GXLjw0z1y1itq3mY6TyUn0H6UdR/C8P+bP9j5fX6Pid3eObc/6ejhz6eev3foIOptWuruW36fVxbHM5aRaYx2cVme7yO2fL3NzZr05tAAQeJxTxBm4d0uHUY9LXUVvfsWibTHZ5cpcHzX6Uc/8AC8X+dP8AY+03bbqbvt+bQ5MlsdMsRFrViJlN8mfNfox239+1npX+x7ehy8P2/wDlz1/7cuec7/i8HfOPdRvW25NDOhxYa5JjtW7c2lRL5Hyx9hxRwTpNj2udbg1ea9q3rWaZIj9aJ+CPjz6nhvl9n/i+jzdTuv8AkAA9DAAAAAAAAAAAAAAAAAAAAAAAAAAAAJm9a9bRHmTOoxR1yV8hRyA4Z1eGPrT6Ge+Yfjb0JcHODg98w/G3oPfMPxt6C4OcHD71h+1+RXvGKf2lRcHICIy456Xr6l9ehQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHQACJy469b1jzM94w/eVFHIDh96w/b/KTPfMPxt6EuDnBwe+Yfjb0NjV4Z+tMeMC4OYHD71h+3+UlRqMU9MlRcHICYvWelonzKKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABk2rHW0R5gaDjnPijrkr6mTqcMfXjyglHKDgnWYu6bT5Ge+4vhb0FwdgHX99xfC3oPfcX/d6C4OwDhjVYZ+svGC6ZKZLRWlotaekR1kXB9xsvyfafdNr0+tvuV4tmr2prjpWYr+DnvjvO7+i/S/xPUf5dT4KuPUxCrTPEfhWSvZ6z7Gp9LHk5dLq7tzqfrHXOXH/a+7/Rfpf4nqP8uo/Rhpf4nqP8qp89w1xFreHbZ59wy6muaIcWi0TEx8JR+o6TNOp0uHPMViclIuqy4hwePr9TxHS315XP+nXhx4cvs8/h3YMfDukyabHntmre/b7VqRWYlfh1PWAPn8uW8t7uX1d8zMyYAAgAHg8TcS5eH7aeMei979tFnEWmJqvCJ5GuHDee9vH6pu5mXXi8X8YZNNfXbL7jSZtTsRltdxNbR17K6+fWD8/Pc4m3rVcR6jFmvoLaeuGk1iIrMzPNzMyjwz7/AIbpZw4Zkm/d4upyugAPQwAAAAAAAAAAAAAAAAAAAAAOrbXV+rS0+JFtdkn6Nax+Z1gc+7VcttTlt9efI45taetpnzMBKAAAAAAAAAAAGxMx0mYMAFxmyV6Xt6lxq80fWifGDhAo7VddP1qRPhJy11mKevar4wdAF7tHp1zY7dL19SzySq3tX6NpjwkvcR6gPPrq8tfrPxg5K66frUifCS92JHcB1663FPWLR5HJXUYrdLx5luDkBkTE9JifA0oAAAAAAAAAAADJmI6zEEWz4q9b1A5AcE6zFHTtT5HHbXfZp6yS4O2DoW1eW3SYr4QcVsl7/SvafMncselbJSv0r1jzOK2sxV6TNvCDoAncR27a77NPWTjtrMs9JivhBwAl0ck58tut7epEzM9ZmTAQAAAAAAAAAAANi1o6WmPMwAcldRlr0vPmcldbkjrFbHXAujuV11frUmPCTkrq8VvrTHjB54L3aR6lb1t9G0T4SUeSXXNkp0vaPMvcR6YOhXWZY6q3jByV10fWp6SXuxHbBwV1mKeszHjByVy47dL1nzLRYM69DSgAAAAAAAAAAAJm9Y62rHmROpxR9eJ8BRyg69tbjjpFrfkcdtdafo0iPHmTuwdwzp15Hn21OW3114HHNpt1mZ8Sdyx6Ns+KvW8eXM47a3HHSLSdEE7tI7U6631aRHicc6vNP1l4QcIJdFWyXt1vafMkAgAAAAAAAAHr8L7/ABw5uka2dNXUR2JpNWph98T3Ty/1PIBnlxzlnbq5s24/cOGt+jiPbvfaYJwx25p2O32phfFdD1om8dO0fg204s2r1+n0WLVTpveMlaTftzWsPvlH6D+jLJ/1Br/5f/kfI6/hun0+Xryl/D1cOpy5Z9H3XtckdZnzgRmnviDwuGuG54dx56W1uXWTmtE9vLCmq7us8j2Tx8pmzjtds+nq5ozR3xMFRkrPedcEpHZ6mnW6GxktHeKR2A0cMZp74iT5vfPlA0mx7lfQ5dBqs9qVrab4pia846eJ04cOXPZxxndzPXXa4l4ujh3Piw20k6mctJtCyRC7ucLoflWa1s2bJl9nFe3abdmscoctR+B97PyqbZ9bbtXWZ+1NY/1Kj5UNtnpt+on/AM6H0/D51Olnp0/X/l5+fby315Pz2YmOsTAPtt64+0W6bXqNHj23J2s1ezFsk1mK/jy747j4k9/S58uWXnxjjyzM+m0AB1ZAAAAAAAyeXXkBoJnJSvW9Y8zjtq8MfWmfCCUcwOrbXV+rSZ8ZOO2tyT0isDuwd4ybVr9KYjxk862fLbrexx9TPcsejbU4q/XfgDzgO7SAAMgAAAAAAAAAAAAAAAAAAAAAAAAAAAAA2OXQqMuSOl7epAA5I1GWOmSxUavNH1onxg4QLo5/fM3xr6D3zN8a+hwAXRz++ZvjX0E6zNPfHocAF0cs6nNP7SfImct563t6kAUbMzPWTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAANiZjpMlRmyR0vb1IAHNGqzR9d+MG++ZvjX0OAC6Of3zN8a+g98zfGvocAF0c86vNP1ojyJnU5p+vMeBxAXRye3yz+0t6kze09bTPmSAAAAAAAAAAAAAAAAAAAAAAAAAAAAH1vC/CGt4l0OTWRu19PWuSccVdrTMxHOZ58up4vDmyW4h3Smgrnpg7VbXm9ofKPhHfJ9rg+THU6WLRp+Ic2HtdfZ4pq/Sx5fEdbjx/x7pv/ABXXp8N31no9Xhng7Pw9r76nLuU6uLY5p2bUmJrz6w5k+nOLSYPddLhwTbtTjpWk2+1MR15nKfF6nPefK8tevjxzMmAAMNAAAHyW9fKFpNk3PPoM235ct8Uw70vVS4Z9aRODDaZmcOKZnrM0jmdOny45v+eVnlm79H5XxdxvpeI9vx6TDt84bVyducmS0TMcukL4nyTg/oD3bB9xh/kj+x0t612i2Pbsuv1GmpfHjTrSle1Llcme7peM48czhw4ftx5dLd9d1+GxeY6WmPMuNRljpkt6n6R+kzYv4XqP8vH/AHPi+Kt50u+7tOr0ek92x9iKzExETeY+tMRy/DyPd0urz5bOXGOHLjmZ6a8yNVmj68z4mxq80fWifGDhB3usOf3zN8a+g98zfGvocAF0c3vWb7f5QZOqzT9efQ4gLoucuSet7epMzM9ZkwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAdjQanHo9dp9Tlw1z48WSt7YrdLxE9D9z0OTFrtFg1ddPWlc9IyRWYiZiJhxzg/BHEdZiDt4d53DTYq4sG46nFjr0pTNMRHhDPJ4nw3zpNjr0+p2v3iMVKy4x1ifjFTT8J+f8Adf4rrP8APt/c/ReHPlA23WV0G2zi1NdVeK4pm0xNZsuvamXzPn9XwXPhlz1d+PWzfR9iADxuwAAAAAAAAeVxTt1t12DWaWlcM5Jp2qTl6VmObfdP4nqni8R8U7fw77HHr8eXJGoiyilYtyhNxM/idOlnLeWdv1Z5Ser8U7UfGB2o+MH6dHyhcLz023J/TU/uP0g8Mfw3L/TU/ufY8x1P/r15Pl8f9z8yiYnpIPqOM+Itp32umrt2hnBfFNpvktSKTMT9VR1+J8uejp8t5cbuRjlk2YAA2yAAAAAAAAAAAAAAAA6dddePpVrPgclddSfpVtH5nSBy7tbmPRrqcVul48+RyRMW6TE+B5RsTNekzHgXvO16gOhXVZa/W7UfictddH1qTHgazliR2gcddRiv0vEePI5C1AAFQAAAAAAAAAAAAAAAAAAAE3y0p9K0QcNtbSPo1m35E3cxY7AOjbWZLdFU4rZL3+laZ8ZM7zxe16Fs+KvW9TjtrcUdO1PkdEE79Xtdq2un6tI85InWZf8AtjyOAGe7VmOb3zN8Y9B73m+3+RwgXSOb3vN9r8io1uSOsVnyOuBdI7Ua6e+keUlxrqT1raDpAvdqTHpVz4r9Lx58i+p5Rtb2r9G0x4SXvTteoDoV1eWvWYtH4wc1NbWfp1mPxjmazliR2QTTLTJ9G0T+BRUAAUAAAAAAAAAAAAAAAAAAABF8+OnW8P4RzOC+uj6lPOSbuLHaEzEdZiPE8+2py2+svDkcczNuszPiZ717XoW1GKvW8T4czitrqR9Gtp8eR0wZ79XtdqddPdSPUmdblnpFY8jrgndqzHNOrzT9aI8h73m+1HocIF0jn98y/Gvob77k+FfQ64F0mO3XXfap6ScldXit3zHjB0AXu1I9OuSlvo2rPmUeUXTNkp9G8wXvTtekDp11t4+lWLfkctdZit1dfE1nLEmucGVvW/0bRPhJppAAAAAAAAAAAAAAAACZiOsxBnaj4x6n1/B/EPD+0aHNh3TQ+1z2ydqMvsYydqq5Rz6L/c9//G3B38On+joebn1+fHlM4brpnDNy187wbxVtGw6XUYtfoZzZMl4tGWlK3mYX0Z7XRdfM+h/SPw1/Dc3+Ri/ub/jbg7+HT/R0OztvE3Cm667DotNt1fbZrdmvb0tIh9ep4+pmct3ny4b/AG7cfT0zcdX9I/DX8Nzf5GL+4j5SeG6zExt2eJjnExgx/wBz6udr2uP/ALfo5/8AwV/sRO27b3bbo/PDX+x5vm9H/bv9t9vP3d7Hf2mOl1Ne1WLKZiZh+BUzEdZiDrxM1rFaqtYhRFYURBh5N5Osc85aR3kzmjuiTiBLqxyTmt3REE+1v8fyJAuiva3+P5D2t/j+RIFF+1t8SL1xZZicuDDkmOTtSJn8wBm7hHzfF3CX+IZ006T3TSWxdrt3mku0T0j9WD5Pdvk+1m07bqNfbXaXLTBXt2rEWrPZ7+c8j9QIzYMeoxzizYqZMdutb1cT5SerpeM6nDMy+jly6XHl6vwatq3h1tFo/CTT9E4q+Tj563DHqtuyaTb6xjit6xjmO3Z9VHLofObx8ne6bHtefcJ3HT6imnr2707MxPZ75iZPqdPxvT5S7Nefl0eWPngdSuumOV6ecHNTVYr/AFuzP4nqzlmuUcoETEw4lg0gAAAAAAAAAAAAA8oAHB0AAAAAAquS9Po2mCQB2Ka3JH0oi35HNXW456xNTog1nLUmPSrmx26XqWeUVXJen0bTHhJe9O16YOhXV5Y74nxgqNbkjurJe/Dt13QdONdbvpX1N9/n7v8AMvdiTXbB1J11u7HHqTOuyd1ajuwmu6DozrMq+r6HHbNkv1vYnfi9r0bXrX6Vojxk4ravFXpM28IOgCd+r2u1fXTP0KxH4ycN8+S/W8+EHGDO7urAAEAAAAAAAAAAAAAAAAAAAAAAOSmfJj6XlfCeZxgDs111o+lSJ8ORzV1mK3WZr4wdAGs5akepW9b/AEbRPhJp5XQuubJXpe3qXvTtekDoRq8sd8T4wXGut30ifAvfh267gOp7/P3f5j3+fu/zL3Yk12wdT3+fu/zMnXXnpWsDuwmu4Dz51WafrrwOOb2t1tM+Mk717XpWy46fSvEHDbW44+jE2OkCbz1e12La3JP0Yiv5nFbLkv8ASvMkAzu6sAAQAAAAAAAAAAAAAAAAAAAAADp0OWmpy06WcfjzOICjt01326ecHLXU4rfXiPE88Gu7Uj1YtFukxPgDyoldORyVz5a9Lz58zXena9EHSjW5Y6xWfI2NdfvpUvdhNdwHUjXT3449R7/P3f5juxJrtg6c66/dSpM6zLPSax5DvxZrvCZiOsxHiedOpyz9efIiZm3WZnxJ3na9C2oxV63jyOK2upH0azPjyPodl+TXdN62zBuFNVpMGPPHapW/amV8eUHe/RDu38R0Ppf+x5+Xi+nmzddM6W+z4u+syW6TFfA4658lMlctctq5Kz2q2iymJ+MH7HwtwJo9n2+2HctJodbqbZJtOWcfajs90R2o5d57P+Gtk/g+3/09f7Hl5+P42SumdHXwXyZbru2577mjVavU6vBjwTNvaZpmKTMwpXf8D9OOppNo27QZJy6TQaXT5JjszbFiiszHw5HbPn9fqZ1OXdmR34cZk0ABxaAAAAAAAADzd+3/AEnDmjrrNbTNOG14xvFXtTEz0fP8D0jg1eg0m4UrTWaXDqaVlxXLSLRE/Hma4y/5fRNv2fJ2+Vfh/syqa60qVHsoh+b5H5vl4q3q+W9qbtrqUtaZrX28z2YfKD9p/wANbJ/B9v8A6ev9h/hrZP4Pt/8AT1/sevp9fpdP6cXPlw5b934p/ijfP4xr/wDOk4tVvm6a7DODVbjq8+KZiZpkyzNZ8j9W3zV8HcO6nHp9w2zS0yZKe0r2NHW8TDXdB+V7/qNBq941WfbME4NHe7x45hLlzldzlyu493R6mdT1zjHHnx3Pu88AHpc21tan0bTHgc1dZlr1VvE4AWkdyuupP0qzHhzOaufFfpePPkeaC9+p2vVB5lb3p9G0x4SXGqzR9d+JrvTtegDoxrcsdYrPkXGunvxx6l7sSa7YOp7/AD93+YnXT3Y49R3YTXbB0/frfYr6gd2E11gAcmwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHo6LiPeNuwRp9HueqwYazMxSl5iIZ6W1b7xXvO4YdBpN41ls2aVXtZVEKHMzPwiIOfZ/k43jeduw6/Dk0mLFmjtUjLee1MfHlEno6X5L+I9DqMep02v0OHNjntUvTJeJrP8p5efU6Pr65XTOPJ6P8Ahfj/AP6hr/UW/sP8L8f/APUNf6i39jsfMPyhf9Q6b+b/AOAnYPlCXLiLTfzf/A8vfv8Au4/06T8a+p4c0m46HaceDdc/vGsra03y+0m/ac8uc9OXJHpnHp6Xx4MdMlptetIi1pluVzlnIeHlt3dds9MAAZUAAAAAAAAAAAATKiZ58ufIDw+LNn0uv2XX5Lbfi1WpjBbsWmIi8TEOFbuXU/C45wfs+b5ROFc+O+HLrLXpeJras4LqY746Hy/Eu68C59l1GLbNJijWWiPYziwWpNbPrMz3fgfT8Ly58P8AHlx15+pmb65r4AAH0XAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAO9sebQafd9Ll3PDbNoq3eWkc3Hh3w1y7zogm5ci4/YtL8oPCOiwVwabNfDhr9GlNNaKx4Qcv6TOGf3zP/AE9j8YB4/I9P310+dyfs/wCkzhn98z/09h+kzhn98z/09j8YA8h0/wAr87k/Z/0mcM/vmf8Ap7D9JnDP75n/AKex+MAeQ6f5Pncn7P8ApM4Z/fM/9PYfpM4Z/fM/9PY/GAPIdP8AJ87k/Z/0mcM/vmf+nsP0mcM/vmf+nsfjAHkOn+T53J+z/pM4Z/fM/wDT2H6TOGf3zP8A09j8YA8h0/yfO5P2f9JnDP75n/p7D9JnDP75n/p7H4wB5Dp/k+dyfs/6TOGf3zP/AE9h+kzhn98z/wBPY/GAPIdP8nzuT9n/AEmcM/vmf+nsZf5SeF71tS2rzTW0KYnT25wfjIHkOn76fO5P1P8AxD8nX7lp/wChn+w/xD8nX7lpv6Gf7H5YDflOP+7f7Z+Zvs7e7ZNHm3PVZNvxWxaS2SZxUt1rU6gB6cyZGAAFQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAf/2Q==", "sunset-sea": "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", "sunset-field": "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBAUEBAYFBQUGBgYHCQ4JCQgICRINDQoOFRIWFhUSFBQXGiEcFxgfGRQUHScdHyIjJSUlFhwpLCgkKyEkJST/2wBDAQYGBgkICREJCREkGBQYJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCT/wAARCAImA+gDASIAAhEBAxEB/8QAHAABAQADAQEBAQAAAAAAAAAAAAIBAwUGBAcI/8QAPxAAAgIBAgMEBwYEBgEFAQAAABEBAgMEBRIhMQZBUXETFSIyYYGRFEJSU5LRQ6GxwSMzYnKC4VQHFjRj8LL/xAAaAQEBAAMBAQAAAAAAAAAAAAAAAQIDBAUG/8QALhEBAQACAgIABgAGAQUBAAAAABEBAgMSBCEFEyIxQVEyYYGRodFCI3Gx4fBS/9oADAMBAAIRAxEAPwDxKCKQR9J2bolBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQRSCHYiUEUgh2IlBFIIdiJQKQHYikEUgjXWyJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlApAUikEUgjTWyJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlApAUikEUgjVW2JQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlBFIIUiUEUghSJQRSCFIlApAUikEUDXWcSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKCKApEoIoCkSgigKRKBQFIyCwaq2xALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkQCwKRALApEAsCkZQRaCNVbIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEEWghSIQRaCFIhBFoIUiEC0BSMoItBGutkQgi0EKRCCLQQpEIItBCkQgi0EKRCCLQQpEIItBCkQgi0EKRCCLQQpEIItBCkQgi0EKRCCLQQpEIItBCkQgi0EKRCCLQQpEIItBCkQgi0EKRCCLQQpEIItBCkQgi0EKRCCLQQpEIItBCkQgi0EKRCCLQQpEIItBCkQgi0EKRCCLQQpEIItBCkQgi0EKRCCLQQpEIItBCkQgi0EKRCCLQQpEIItBCkQgi0EKRCCLQQpEIItBCkQgi0EKRCCLQQpEIItBCkQgi0EKRCCLQQpEIItBCkQgi0EKRCCLQQpEIItBCkQgi0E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", "moon-night": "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", "moon-lake": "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", "rainbow-hills": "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"};
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
async function gradientPng(index) {
  const [c1, c2] = GRADIENT_PALETTES[index % GRADIENT_PALETTES.length].map(hexRgb);
  const W = 1000, H = 350;
  const raw = new Uint8Array(H * (1 + W * 3));
  // 柔和光暈圓（白色低透明度疊加），位置依編號變化
  const blobs = [
    [0.78 + (index % 3) * 0.05, 0.18, 0.42],
    [0.12, 0.92, 0.36],
    [0.45, 0.05, 0.25],
  ];
  let p = 0;
  for (let y = 0; y < H; y++) {
    raw[p++] = 0; // filter: none
    for (let x = 0; x < W; x++) {
      const t = (x / W) * 0.75 + (y / H) * 0.25;
      let r = c1[0] + (c2[0] - c1[0]) * t;
      let g = c1[1] + (c2[1] - c1[1]) * t;
      let b = c1[2] + (c2[2] - c1[2]) * t;
      for (const [bx, by, br] of blobs) {
        const dx = x / W - bx, dy = (y / H - by) * (H / W);
        const d = Math.sqrt(dx * dx + dy * dy) / br;
        if (d < 1) {
          const a = 0.16 * (1 - d) * (1 - d);
          r += (255 - r) * a; g += (255 - g) * a; b += (255 - b) * a;
        }
      }
      raw[p++] = Math.round(r); raw[p++] = Math.round(g); raw[p++] = Math.round(b);
    }
  }
  const compressed = new Uint8Array(await new Response(
    new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))
  ).arrayBuffer());
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, W); dv.setUint32(4, H);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr), pngChunk("IDAT", compressed), pngChunk("IEND", new Uint8Array(0)),
  ];
  const png = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let off = 0;
  for (const part of parts) { png.set(part, off); off += part.length; }
  return png;
}

// ---------- 活動照片牆（R2 binding PHOTOS，未綁定時友善降級）----------
function photoTableMissing(e){return /no such table: (activity_photos|photo_|anon_|age_confirmations)/.test(String(e&&e.message||e));}
async function photoQuery(fn){try{return await fn();}catch(e){if(photoTableMissing(e))throw new ApiError(503,"照片功能尚未啟用（資料表未建立，請先執行 import-photos SQL）");throw e;}}
function requireR2(env){if(!env.PHOTOS)throw new ApiError(503,"照片儲存尚未啟用：請管理者在 Cloudflare 後台啟用 R2、建立 bucket 並綁定 PHOTOS");}
// AI 審查：Gemini 免費 API（secret GEMINI_API_KEY，選填變數 GEMINI_MODEL 換模型）。
// 未設 key 回 skipped；超額(429)/逾時/失敗回 error、flagged=false，照常上牆走人工
// （匿名發文與檢舉本來就 TG 通知管理者）。標記只遮罩/不上牆，不自動刪。
function bytesToBase64(bytes){
  const u=new Uint8Array(bytes); let bin="";
  for(let i=0;i<u.length;i+=0x8000) bin+=String.fromCharCode.apply(null,u.subarray(i,i+0x8000));
  return btoa(bin);
}
// AI 請求記錄：每次 Gemini 呼叫一筆（不記 key/圖片/prompt），管理者頁看用量與 429。
// 第二把 key：照片審核/匿名審核/名單OCR 用 GEMINI_API_KEY_PHOTO（新專案才有獨立額度），
// 未設定退回主 key；查歌手維持 GEMINI_API_KEY。
function geminiPhotoKey(env) {
  return env.GEMINI_API_KEY_PHOTO
    ? { key: env.GEMINI_API_KEY_PHOTO, label: "photo" }
    : { key: env.GEMINI_API_KEY, label: "main" };
}
// 每日額度分配（Chuan 2026-12-22 定案）：3.1 Flash-Lite 免費約500次/日，
// 照片審查（照片+匿名合計）400、名單OCR 50、緩衝50 不用滿。上限集中在此改。
const AI_DAILY_LIMITS = { review: 400, rosterOcr: 50, buffer: 50, total: 500 };
const AI_REVIEW_FEATURES = ["photo_review", "anon_review"];
// Gemini 免費額度以太平洋午夜重置（台北冬令16:00、夏令15:00）。
function pacificDayStartIso(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles",
    year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  let guess = Date.UTC(get("year"), get("month") - 1, get("day"), 8); // 先以 PST(UTC-8) 估
  for (let i = 0; i < 2; i++) {
    const la = new Date(new Date(guess).toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
    guess += Date.UTC(get("year"), get("month") - 1, get("day")) -
      Date.UTC(la.getFullYear(), la.getMonth(), la.getDate(), la.getHours(), la.getMinutes(), la.getSeconds());
  }
  return new Date(guess).toISOString();
}
async function ensureAiLogTable(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS ai_request_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, feature TEXT NOT NULL,
    model TEXT DEFAULT '', status TEXT NOT NULL, http_status INTEGER,
    duration_ms INTEGER, input_images INTEGER DEFAULT 0, input_chars INTEGER DEFAULT 0,
    error TEXT DEFAULT '', key_label TEXT DEFAULT 'main')`).run();
  try { await env.DB.prepare("ALTER TABLE ai_request_log ADD COLUMN key_label TEXT DEFAULT 'main'").run(); } catch {}
}
// 今日（太平洋日）指定功能已打 API 次數；計數失敗回 0 不誤擋（fail open）。
async function aiQuotaUsed(env, features) {
  try {
    await ensureAiLogTable(env);
    const marks = features.map(() => "?").join(",");
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM ai_request_log WHERE created_at>=? AND feature IN (${marks})`)
      .bind(pacificDayStartIso(), ...features).first();
    return Number(row && row.n) || 0;
  } catch (e) { console.log("ai quota count failed", String(e && e.message || e)); return 0; }
}
async function logAiRequest(env, feature, model, status, httpStatus, startedAt, parts, error, keyLabel = "main") {
  try {
    await ensureAiLogTable(env);
    const arr = Array.isArray(parts) ? parts : [];
    await env.DB.prepare(`INSERT INTO ai_request_log
      (created_at,feature,model,status,http_status,duration_ms,input_images,input_chars,error,key_label)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(nowIso(), feature, model || "", status,
      httpStatus || null, Math.max(0, Date.now() - startedAt),
      arr.filter((x) => x && x.inlineData).length,
      arr.reduce((n, x) => n + String((x && x.text) || "").length, 0),
      String(error || "").slice(0, 200), keyLabel).run();
  } catch (e) { console.log("ai log failed", String(e && e.message || e)); }
}
async function geminiReview(env,parts,feature="photo_review"){
  const apiKey=geminiPhotoKey(env);
  if(!apiKey.key) return {status:"skipped",flagged:false};
  // 每日審查額度上限：達400不打API，fail open 走人工（呼叫端 TG 註明未AI審查）
  if(await aiQuotaUsed(env,AI_REVIEW_FEATURES)>=AI_DAILY_LIMITS.review)
    return {status:"quota",flagged:false,quotaExceeded:true};
  const model=env.GEMINI_MODEL||"gemini-3.1-flash-lite"; // 3.1/3.5 Flash-Lite 免費約500/日；2.5-flash-lite 新制僅約20/日，勿用
  const ctrl=new AbortController(); const timer=setTimeout(()=>ctrl.abort(),15000);
  const startedAt=Date.now();
  try{
    const res=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,{
      method:"POST",signal:ctrl.signal,
      headers:{"content-type":"application/json","x-goog-api-key":apiKey.key},
      body:JSON.stringify({contents:[{parts}],
        generationConfig:{temperature:0,maxOutputTokens:200,responseMimeType:"application/json"},
        safetySettings:["HARM_CATEGORY_SEXUALLY_EXPLICIT","HARM_CATEGORY_HATE_SPEECH","HARM_CATEGORY_HARASSMENT","HARM_CATEGORY_DANGEROUS_CONTENT"]
          .map(category=>({category,threshold:"BLOCK_NONE"}))})});
    if(!res.ok){ console.log("gemini review http",res.status);
      await logAiRequest(env,feature,model,res.status===429?"429":"error",res.status,startedAt,parts,"HTTP "+res.status,apiKey.label);
      return {status:"error",flagged:false}; }
    await logAiRequest(env,feature,model,"success",res.status,startedAt,parts,"",apiKey.label);
    const r=await res.json();
    // Gemini 對露骨內容可能直接擋下不給答案：被擋視同標記
    if(r.promptFeedback&&r.promptFeedback.blockReason) return {status:"flagged",flagged:true,reason:"blocked"};
    const cand=(r.candidates||[])[0];
    if(cand&&cand.finishReason==="SAFETY") return {status:"flagged",flagged:true,reason:"safety"};
    const text=((cand&&cand.content&&cand.content.parts)||[]).map(x=>x.text||"").join("");
    const m=text.match(/\{[\s\S]*\}/); if(!m) return {status:"error",flagged:false};
    const out=JSON.parse(m[0]);
    const flagged=out.flagged===true;
    return {status:flagged?"flagged":"passed",flagged,reason:String(out.reason||"").slice(0,100)};
  }catch(e){ console.log("gemini review failed",String(e&&e.message||e));
    await logAiRequest(env,feature,model,"error",0,startedAt,parts,String(e&&e.message||e),apiKey.label);
    return {status:"error",flagged:false}; }
  finally{ clearTimeout(timer); }
}
// 點歌查 AI：用 Gemini + Google 搜尋 grounding 查音圓編號對應的歌名/歌手。
// 結果只回給前端填入編輯欄位，使用者按「查音圓」人工確認後才儲存（AI 可能答錯，不自動存）。
async function geminiSongLookup(env,no){
  // 快取：同曲號查過直接回，不打 API（Flash 免費約20次/日/模型，省一次是一次）
  try{
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS song_ai_cache (no TEXT PRIMARY KEY, found INTEGER, title TEXT, singer TEXT, note TEXT, created_at TEXT)").run();
    const hit=await env.DB.prepare("SELECT * FROM song_ai_cache WHERE no=?").bind(String(no)).first();
    if(hit) return {found:!!hit.found,title:hit.title||"",singer:hit.singer||"",note:hit.note||"",cached:true};
  }catch(e){ console.log("song cache read failed",String(e&&e.message||e)); }
  if(!env.GEMINI_API_KEY) throw new ApiError(503,"AI 查詢尚未啟用（未設定 GEMINI_API_KEY），請用「查音圓」人工查詢");
  // 只打一個支援搜尋 grounding 的 Flash；429 立即停，不連打其他模型燒額度。
  // 400/404（模型下線/不支援工具）才換備用 Flash 一次。
  const models=[...new Set([env.GEMINI_SONG_MODEL,"gemini-2.5-flash","gemini-3.5-flash"].filter(Boolean))].slice(0,2);
  let lastStatus=0,lastDetail="";
  for(const model of models){
    const ctrl=new AbortController(); const timer=setTimeout(()=>ctrl.abort(),25000);
    const startedAt=Date.now();
    const songParts=[{text:`台灣音圓 KTV 點歌編號 ${no} 是哪一首歌？請上網搜尋「音圓 ${no}」確認。只回 JSON，不要其他文字：{"found":true或false,"title":"歌名","singer":"原唱歌手","note":"簡短依據，查不到填原因"}。查不到或不確定就 found=false，不要猜。`}];
    try{
      const res=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,{
        method:"POST",signal:ctrl.signal,
        headers:{"content-type":"application/json","x-goog-api-key":env.GEMINI_API_KEY},
        body:JSON.stringify({
          contents:[{parts:songParts}],
          tools:[{googleSearch:{}}],
          generationConfig:{temperature:0,maxOutputTokens:500}})});
      if(!res.ok){
        lastStatus=res.status;
        const errText=await res.text().catch(()=>"");
        try{ lastDetail=String(JSON.parse(errText)?.error?.message||"").slice(0,200); }catch(e){ lastDetail=errText.slice(0,200); }
        console.log("gemini song lookup http",model,res.status,lastDetail);
        await logAiRequest(env,"song_lookup",model,res.status===429?"429":"error",res.status,startedAt,songParts,lastDetail||("HTTP "+res.status));
        if(res.status===429) throw new ApiError(429,"AI 免費額度用完（Flash 約20次/日，台北16:00重置），請用「查音圓」人工查詢"+(lastDetail?"｜"+lastDetail:""));
        if([400,404].includes(res.status)) continue;
        throw new ApiError(502,"AI 查詢失敗（HTTP "+res.status+(lastDetail?"："+lastDetail:"")+"）");
      }
      await logAiRequest(env,"song_lookup",model,"success",res.status,startedAt,songParts,"");
      const r=await res.json();
      const cand=(r.candidates||[])[0];
      const text=((cand&&cand.content&&cand.content.parts)||[]).map(x=>x.text||"").join("");
      const m=text.match(/\{[\s\S]*\}/); if(!m) throw new ApiError(502,"AI 沒有回傳可用的結果，請用「查音圓」人工查詢");
      const out=JSON.parse(m[0]);
      const result={found:out.found===true,title:String(out.title||"").trim().slice(0,60),
        singer:String(out.singer||"").trim().slice(0,60),note:String(out.note||"").trim().slice(0,120)};
      try{ await env.DB.prepare("INSERT OR REPLACE INTO song_ai_cache (no,found,title,singer,note,created_at) VALUES (?,?,?,?,?,?)")
        .bind(String(no),result.found?1:0,result.title,result.singer,result.note,new Date().toISOString()).run(); }catch(e){}
      return result;
    }catch(e){
      if(e instanceof ApiError) throw e;
      console.log("gemini song lookup failed",model,String(e&&e.message||e));
      await logAiRequest(env,"song_lookup",model,"error",0,startedAt,songParts,String(e&&e.message||e));
      throw new ApiError(502,"AI 查詢失敗或逾時，請用「查音圓」人工查詢");
    } finally{ clearTimeout(timer); }
  }
  throw new ApiError(502,"AI 查詢失敗（HTTP "+lastStatus+(lastDetail?"："+lastDetail:"")+"），請用「查音圓」人工查詢");
}

// 綁 LINE 名單多圖辨識：群組成員截圖＋乘車名單截圖（各可多張）分批送 Gemini
// 抽名字、合併去重，再文字配對成 [{roster_name,line_name,confidence}]。
// 只回辨識結果給管理者確認，不直接匯入；429/失敗明確報錯或回部分結果＋warnings。
async function geminiJson(env, parts, maxOutputTokens = 4000, feature = "roster_ocr") {
  const apiKey = geminiPhotoKey(env);
  if (!apiKey.key) throw new ApiError(503, "AI 辨識尚未啟用（未設定 GEMINI_API_KEY），請用複製描述詞給外部 Gemini 或手動貼上匯入");
  // 每日名單OCR額度上限：達50不打API，明確提示改手動
  if (await aiQuotaUsed(env, ["roster_ocr"]) >= AI_DAILY_LIMITS.rosterOcr)
    throw new ApiError(429, `今日名單 OCR 額度 ${AI_DAILY_LIMITS.rosterOcr} 次已用完（台北16:00重置），請改用手動貼上匯入，或複製描述詞給外部 Gemini 辨識後貼回`);
  const models = [...new Set([env.GEMINI_MODEL, "gemini-3.1-flash-lite", "gemini-3.5-flash-lite"].filter(Boolean))]; // Lite 新模型免費約500/日；不用 Flash(20/日) 也不用 2.5-flash-lite(20/日)
  let lastStatus = 0, sawQuota = false;
  for (const model of models) {
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 60000);
    const startedAt = Date.now();
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST", signal: ctrl.signal,
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey.key },
        body: JSON.stringify({ contents: [{ parts }],
          generationConfig: { temperature: 0, maxOutputTokens, responseMimeType: "application/json" } }) });
      if (!res.ok) {
        lastStatus = res.status;
        const errText = await res.text().catch(() => "");
        console.log("gemini roster http", model, res.status, errText.slice(0, 160));
        await logAiRequest(env, feature, model, res.status === 429 ? "429" : "error", res.status, startedAt, parts, errText.slice(0, 160), apiKey.label);
        if (res.status === 429) { sawQuota = true; break; } // 429 立即停，不連打燒額度
        if ([400, 404, 503].includes(res.status)) continue;
        throw new ApiError(502, "AI 辨識失敗（HTTP " + res.status + "），請稍後重試或用複製描述詞手動匯入");
      }
      await logAiRequest(env, feature, model, "success", res.status, startedAt, parts, "", apiKey.label);
      const r = await res.json();
      const cand = (r.candidates || [])[0];
      const text = ((cand && cand.content && cand.content.parts) || []).map((x) => x.text || "").join("");
      const m = text.match(/[\[{][\s\S]*[\]}]/);
      if (!m) throw new ApiError(502, "AI 沒有回傳可用的辨識結果，請換清楚一點的截圖重試");
      return JSON.parse(m[0]);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      console.log("gemini roster failed", model, String(e && e.message || e));
      await logAiRequest(env, feature, model, "error", 0, startedAt, parts, String(e && e.message || e), apiKey.label);
      throw new ApiError(502, "AI 辨識失敗或逾時，請稍後重試或用複製描述詞手動匯入");
    } finally { clearTimeout(timer); }
  }
  if (sawQuota) throw new ApiError(429, "AI 免費額度用完（台北16:00重置），請稍後再試，或用複製描述詞給外部 Gemini 後手動貼上匯入");
  throw new ApiError(502, "AI 辨識失敗（HTTP " + lastStatus + "），請稍後重試");
}
function cleanOcrImages(list, label) {
  const arr = Array.isArray(list) ? list : [];
  if (arr.length > 12) throw new ApiError(400, `${label}一次最多 12 張，請分批上傳`);
  return arr.map((im, i) => {
    const mimeType = s(im && im.mimeType).trim().toLowerCase();
    const data = s(im && im.data).replace(/^data:[^;]+;base64,/, "").trim();
    if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType) || !data)
      throw new ApiError(400, `${label}第 ${i + 1} 張格式不支援，請用 JPG／PNG 截圖`);
    if (data.length > 2000000) throw new ApiError(400, `${label}第 ${i + 1} 張太大，請重新選擇（系統會自動壓縮，仍過大代表原圖異常）`);
    return { mimeType, data };
  });
}
async function geminiExtractNames(env, images, kindLabel, prompt, warnings) {
  const names = [], seen = new Set();
  for (let i = 0; i < images.length; i += 6) {
    const batch = images.slice(i, i + 6);
    try {
      const out = await geminiJson(env, [{ text: prompt },
        ...batch.map((im) => ({ inlineData: { mimeType: im.mimeType, data: im.data } }))], 4000);
      const list = Array.isArray(out) ? out : (Array.isArray(out.names) ? out.names : []);
      for (const n of list) {
        const name = s(n).trim().slice(0, 100);
        if (name && !seen.has(name)) { seen.add(name); names.push(name); }
      }
    } catch (e) {
      if (images.length <= 6) throw e;
      warnings.push(`${kindLabel}第 ${i + 1}～${i + batch.length} 張辨識失敗（${e.message || e}），其餘先回傳，可補傳這幾張重試`);
    }
  }
  return names.slice(0, 500);
}
async function geminiRosterMatch(env, groupImages, rosterImages) {
  const warnings = [];
  const lineNames = await geminiExtractNames(env, groupImages, "群組成員截圖",
    "這些是 LINE 群組成員名單截圖（可能多張、內容有重疊）。只輸出 JSON：{\"names\":[\"LINE名稱\",...]}。逐一列出截圖中所有成員的 LINE 顯示名稱，看不清照原字輸出不要猜，不要編造沒有的人，不要列群組名稱/人數/按鈕文字。", warnings);
  const rosterNames = await geminiExtractNames(env, rosterImages, "乘車名單截圖",
    "這些是乘車名單截圖（可能多張、內容有重疊）。只輸出 JSON：{\"names\":[\"稱呼\",...]}。逐一列出名單上每個人的稱呼/姓名，不要列項次、車號、房號、標題；看不清照原字輸出不要猜，不要編造沒有的人。", warnings);
  if (!rosterNames.length) throw new ApiError(422, "乘車名單截圖辨識不到名字，請換清楚一點的截圖重試");
  let entries;
  if (!lineNames.length) {
    warnings.push("群組成員截圖辨識不到 LINE 名稱，先全部列為未配對，請在確認清單手動補 LINE 名稱");
    entries = rosterNames.map((n) => ({ roster_name: n, line_name: null, confidence: "low" }));
  } else {
    const out = await geminiJson(env, [{ text:
      "把乘車名單每個人配對到 LINE 群組成員名稱。只輸出 JSON 陣列，不要說明：" +
      "[{\"roster_name\":\"乘車表稱呼\",\"line_name\":\"LINE名稱或null\",\"confidence\":\"high或low\"}]。" +
      "每個乘車表的人都要一筆、照乘車表順序；配不到 line_name 給 null；不確定給 low 不要硬配；" +
      "line_name 只能用群組成員名單裡有的名稱，不要編造。\n乘車名單：" + JSON.stringify(rosterNames) +
      "\nLINE 群組成員：" + JSON.stringify(lineNames) }], 8000);
    const arr = Array.isArray(out) ? out : (Array.isArray(out.entries) ? out.entries : []);
    const lineSet = new Set(lineNames);
    const byRoster = new Map();
    for (const e of arr) {
      const roster = s(e && e.roster_name).trim();
      if (!roster || byRoster.has(roster)) continue;
      let line = e && e.line_name ? s(e.line_name).trim() : null;
      if (line && !lineSet.has(line)) line = null;
      byRoster.set(roster, { roster_name: roster, line_name: line,
        confidence: line && e.confidence === "high" ? "high" : "low" });
    }
    entries = rosterNames.map((n) => byRoster.get(n) ||
      { roster_name: n, line_name: null, confidence: "low" });
  }
  return { entries, lineNameCount: lineNames.length, rosterNameCount: rosterNames.length, warnings };
}
const AI_REVIEW_RULE="你是活動照片牆的內容審查員。判斷內容是否含：色情/裸露/性暗示、暴力血腥、政治煽動、詐騙、仇恨或騷擾、未成年不當內容。泳裝/溫泉/一般旅遊照片不算違規。只回 JSON：{\"flagged\":true或false,\"reason\":\"簡短原因，沒違規填空字串\"}";
async function aiReviewPhoto(env,bytes){
  return geminiReview(env,[{text:AI_REVIEW_RULE+"\n審查這張照片。"},
    {inlineData:{mimeType:"image/jpeg",data:bytesToBase64(bytes)}}],"photo_review");
}
// 匿名牆照片+標題一次審，省免費額度
async function aiReviewAnon(env,bytes,caption){
  return geminiReview(env,[{text:AI_REVIEW_RULE+"\n審查這張照片與標題，任一違規就 flagged。標題：「"+(caption||"（無標題）")+"」"},
    {inlineData:{mimeType:"image/jpeg",data:bytesToBase64(bytes)}}],"anon_review");
}

// 照片回傳期限：一般使用者只能在活動開始日（含）到結束日+2天 23:59（台北）上傳；
// 管理者不受限。單日活動結束日=開始日。例：12/30-1/2（4天）=> 1/4 23:59 截止。
// 沒填活動日期無法計算，維持可上傳（不誤擋）。匿名牆有自己的開關/24h 機制，不套用。
// 綁定群組圖片轉 Telegram 相簿也套同一時間窗（以圖片訊息時間判斷、所有人一致含管理者，
// 已排入佇列的照常送完不因送出時間逾期丟棄）；atMs 給訊息時間用。
function photoUploadWindow(act, atMs) {
  const start = s(act && act.event_date).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return { state: "unknown", startDate: "", endDate: "", deadlineDate: "" };
  const days = Math.max(1, Number(act.days) || 1);
  const addDays = (dstr, n) => {
    const d = new Date(`${dstr}T12:00:00+08:00`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const endDate = addDays(start, days - 1);
  const deadlineDate = addDays(endDate, 2);
  const today = todayTaipei(atMs);
  const state = today < start ? "before" : (today > deadlineDate ? "closed" : "open");
  return { state, startDate: start, endDate, deadlineDate };
}
async function canUploadPhoto(env,activityId,user){
  if(await isManagerUser(env,user.userId))return true;
  if(await isRegistered(env,activityId,user.userId))return true;
  const m=await activityMembership(env,activityId,user.userId).catch(()=>null);
  return Boolean(m&&m.isMember);
}

// ---------- 照片讀取：公開走快取/直連、不公開與遮罩走短效連結 ----------
// 公開照片：設 R2_PUBLIC_BASE_URL（R2 公開 bucket 網域或自訂網域）時回直連 URL，
// 完全不經 Worker、走 Cloudflare CDN 快取；未設時走 Worker + Cache API 邊緣快取。
// 不公開/遮罩：設 R2 S3 憑證（R2_ACCOUNT_ID/R2_ACCESS_KEY_ID/R2_SECRET_ACCESS_KEY）時
// 回 10 分鐘 presigned 直連 R2；未設時回 Worker 簽名短效連結（?t=，10 分鐘，HMAC）。
const PHOTO_URL_TTL=600;
async function hmacHex(secret,msg){
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const mac=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(msg));
  return [...new Uint8Array(mac)].map(b=>b.toString(16).padStart(2,"0")).join("");
}
function photoSigningSecret(env){return env.PHOTO_SIGNING_SECRET||env.LINE_CHANNEL_SECRET||env.LINE_CHANNEL_ACCESS_TOKEN||"event-go-photo";}
async function signedPhotoUrl(env,row,kind){
  const exp=Math.floor(Date.now()/1000)+PHOTO_URL_TTL;
  const sig=await hmacHex(photoSigningSecret(env),`${row.id}/${kind}/${exp}`);
  return `/api/photos/file/${encodeURIComponent(row.id)}/${kind}?exp=${exp}&sig=${sig.slice(0,32)}`;
}
async function presignedR2Url(env,key){
  // AWS SigV4 presigned GET，region=auto，service=s3
  const account=env.R2_ACCOUNT_ID,ak=env.R2_ACCESS_KEY_ID,sk=env.R2_SECRET_ACCESS_KEY;
  const bucket=env.R2_BUCKET_NAME||"event-go-photos";
  const host=`${account}.r2.cloudflarestorage.com`;
  const now=new Date(),pad=n=>String(n).padStart(2,"0");
  const amz=`${now.getUTCFullYear()}${pad(now.getUTCMonth()+1)}${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
  const date=amz.slice(0,8);
  const scope=`${date}/auto/s3/aws4_request`;
  const uri=`/${bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
  const qs=new URLSearchParams({"X-Amz-Algorithm":"AWS4-HMAC-SHA256","X-Amz-Credential":`${ak}/${scope}`,
    "X-Amz-Date":amz,"X-Amz-Expires":String(PHOTO_URL_TTL),"X-Amz-SignedHeaders":"host"});
  const canonical=`GET\n${uri}\n${qs.toString()}\nhost:${host}\n\nhost\nUNSIGNED-PAYLOAD`;
  const hashBuf=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonical));
  const canonHash=[...new Uint8Array(hashBuf)].map(b=>b.toString(16).padStart(2,"0")).join("");
  const toSign=`AWS4-HMAC-SHA256\n${amz}\n${scope}\n${canonHash}`;
  let k=new TextEncoder().encode("AWS4"+sk);
  for(const part of [date,"auto","s3","aws4_request"]){
    const signKey=await crypto.subtle.importKey("raw",k,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
    k=new Uint8Array(await crypto.subtle.sign("HMAC",signKey,new TextEncoder().encode(part)));
  }
  const signKey=await crypto.subtle.importKey("raw",k,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const sigBuf=await crypto.subtle.sign("HMAC",signKey,new TextEncoder().encode(toSign));
  const sig=[...new Uint8Array(sigBuf)].map(b=>b.toString(16).padStart(2,"0")).join("");
  return `https://${host}${uri}?${qs.toString()}&X-Amz-Signature=${sig}`;
}
async function photoFileUrl(env,row,kind){
  const key=kind==="thumb"?row.thumb_key:row.large_key;
  const isPublic=row.is_public&&!row.masked;
  if(isPublic){
    if(env.R2_PUBLIC_BASE_URL)return `${String(env.R2_PUBLIC_BASE_URL).replace(/\/$/,"")}/${key}`;
    return `/api/photos/file/${encodeURIComponent(row.id)}/${kind}`;
  }
  if(env.R2_ACCOUNT_ID&&env.R2_ACCESS_KEY_ID&&env.R2_SECRET_ACCESS_KEY){
    try{return await presignedR2Url(env,key);}catch(e){console.log("presign failed",String(e&&e.message||e));}
  }
  return signedPhotoUrl(env,row,kind);
}
// ---------- R2 用量統計 + TG 門檻告警 + 99% 停上傳 ----------
const R2_FREE_BYTES=10*1024*1024*1024;
const USAGE_THRESHOLDS=[20,40,60,80,90,99];
async function photoUsage(env){
  try{
    const r=await env.DB.prepare("SELECT COALESCE(SUM(bytes),0) AS b FROM photo_usage_events").first();
    const stop=await env.DB.prepare("SELECT value FROM photo_settings WHERE key='upload_stop'").first().catch(()=>null);
    const bytes=Number(r&&r.b)||0;
    return {bytes,pct:bytes/R2_FREE_BYTES*100,stop:stop&&stop.value==="1",tracked:true};
  }catch(e){
    // 用量表未建：以照片數估算（每張約 330KB），告警停用、停上傳仍以估算判斷
    try{const c=await env.DB.prepare("SELECT COUNT(*) AS n FROM activity_photos").first();
      const bytes=(Number(c&&c.n)||0)*330*1024;
      return {bytes,pct:bytes/R2_FREE_BYTES*100,stop:false,tracked:false,estimated:true};
    }catch(_){return {bytes:0,pct:0,stop:false,tracked:false};}
  }
}
async function recordPhotoUsage(ctx,env,bytes){
  if(!bytes)return;
  try{await env.DB.prepare("INSERT INTO photo_usage_events (bytes,created_at) VALUES (?,?)").bind(bytes,nowIso()).run();}
  catch(e){return;}
  const u=await photoUsage(env);
  for(const t of USAGE_THRESHOLDS){
    if(u.pct<t)continue;
    const ins=await env.DB.prepare("INSERT OR IGNORE INTO photo_usage_alerts (threshold,sent_at) VALUES (?,?)")
      .bind(t,nowIso()).run().catch(()=>null);
    if(ins&&ins.meta&&ins.meta.changes>0){
      notifyTelegram(ctx,env,`📷 R2 照片用量已達 ${t}%（約 ${(u.bytes/1024/1024).toFixed(0)} MB / 免費 10 GB）${t>=99?"，已自動停止上傳照片，避免超額計費。":""}`);
      if(t>=99)await env.DB.prepare("INSERT INTO photo_settings (key,value) VALUES ('upload_stop','1') ON CONFLICT(key) DO UPDATE SET value='1'").run().catch(()=>{});
    }
  }
}
async function assertPhotoUploadAllowed(env){
  const u=await photoUsage(env);
  if(u.stop||u.pct>=99)throw new ApiError(409,"照片儲存用量已達免費額度上限，暫停上傳（管理者確認後可恢復）");
  return u;
}
async function photoToObj(env,r,extra={}){
  return {id:r.id,activityId:r.activity_id,dayNumber:r.day_number==null?null:Number(r.day_number),
    placeName:s(r.place_name),uploaderId:r.uploader_id,uploaderName:s(r.uploader_name),
    thumbUrl:await photoFileUrl(env,r,"thumb"),
    largeUrl:await photoFileUrl(env,r,"large"),
    hash:s(r.hash),isPublic:!!r.is_public,isCover:!!r.is_cover,masked:!!r.masked,
    aiStatus:s(r.ai_status),downloadCount:Number(r.download_count)||0,
    likeCount:Number(r.like_count)||0,commentCount:Number(r.comment_count)||0,
    createdAt:formatTaipei(r.created_at),...extra};
}
async function getPhotoRow(env,id){return photoQuery(()=>env.DB.prepare("SELECT * FROM activity_photos WHERE id=?").bind(id).first());}
async function handlePhotoUpload(request,env,ctx,activityId){
  const user=await authenticate(request,env);
  requireR2(env);
  await assertPhotoUploadAllowed(env);
  const act=await getActivityRow(env,activityId); if(!act)throw new ApiError(404,"找不到這個活動");
  if(!(await canUploadPhoto(env,activityId,user)))throw new ApiError(403,"僅管理者、已報名者或綁定群組成員可上傳照片");
  const uploadWin=photoUploadWindow(act);
  if(uploadWin.state!=="open"&&uploadWin.state!=="unknown"&&!(await isManagerUser(env,user.userId))){
    throw new ApiError(403,uploadWin.state==="before"
      ?`照片上傳尚未開放：可上傳期間 ${uploadWin.startDate} 至 ${uploadWin.deadlineDate} 23:59`
      :`照片上傳已截止（截止 ${uploadWin.deadlineDate} 23:59），逾期請聯繫管理者`);
  }
  const form=await request.formData();
  const thumb=form.get("thumb"),large=form.get("large");
  if(!thumb||!large||typeof thumb.arrayBuffer!=="function")throw new ApiError(400,"缺少縮圖或大圖");
  if(thumb.size>300*1024||large.size>2*1024*1024)throw new ApiError(400,"照片檔案過大，請重新選擇");
  const hash=s(form.get("hash")).slice(0,128);
  const counts=await photoQuery(()=>env.DB.prepare(
    "SELECT COUNT(*) AS total,SUM(CASE WHEN uploader_id=? THEN 1 ELSE 0 END) AS mine FROM activity_photos WHERE activity_id=?")
    .bind(user.userId,activityId).first());
  if(Number(counts.total)>=1000)throw new ApiError(409,"本活動照片已達 1000 張上限");
  if(Number(counts.mine)>=100)throw new ApiError(409,"每人每活動最多上傳 100 張");
  if(hash){
    const dup=await photoQuery(()=>env.DB.prepare("SELECT id FROM activity_photos WHERE activity_id=? AND hash=?").bind(activityId,hash).first());
    if(dup)throw new ApiError(409,"這張照片已上傳過",{duplicate:true,photoId:dup.id});
    const flagged=await photoQuery(()=>env.DB.prepare("SELECT hash FROM photo_flagged_hashes WHERE hash=?").bind(hash).first()).catch(()=>null);
    if(flagged&&s(form.get("forceFlagged"))!=="1")throw new ApiError(409,"這張照片曾被 AI 標記可能不符合規定",{flaggedHash:true});
  }
  const id=crypto.randomUUID();
  const thumbKey=`photos/${activityId}/${id}-thumb.jpg`,largeKey=`photos/${activityId}/${id}-large.jpg`;
  const thumbBytes=await thumb.arrayBuffer(),largeBytes=await large.arrayBuffer();
  const ai=await aiReviewPhoto(env,thumbBytes);
  await env.PHOTOS.put(thumbKey,thumbBytes,{httpMetadata:{contentType:"image/jpeg"}});
  await env.PHOTOS.put(largeKey,largeBytes,{httpMetadata:{contentType:"image/jpeg"}});
  const masked=ai.flagged?1:0;
  await photoQuery(()=>env.DB.prepare(
    `INSERT INTO activity_photos (id,activity_id,day_number,place_name,uploader_id,uploader_name,thumb_key,large_key,hash,is_public,is_cover,masked,ai_status,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,0,?,?,?)`).bind(id,activityId,
      form.get("dayNumber")?Number(form.get("dayNumber")):null,s(form.get("placeName")).slice(0,100),
      user.userId,user.displayName||s(form.get("displayName")).slice(0,50),thumbKey,largeKey,hash,
      s(form.get("isPublic"))==="1"&&!masked?1:0,masked,ai.status,nowIso()).run());
  if(ai.flagged&&hash)await env.DB.prepare("INSERT OR IGNORE INTO photo_flagged_hashes (hash,reason,created_at) VALUES (?,?,?)")
    .bind(hash,"ai_flagged",nowIso()).run().catch(()=>{});
  await recordPhotoUsage(ctx,env,thumbBytes.byteLength+largeBytes.byteLength);
  if(ai.flagged)notifyTelegram(ctx,env,`📷 照片 AI 標記：活動 ${s(act.title)}，上傳者 ${user.displayName||user.userId}，已強制遮罩，管理者可至 photos 頁下架或不處理。`);
  else if(ai.status==="quota")notifyTelegram(ctx,env,`📷 照片未 AI 審查：活動 ${s(act.title)}，上傳者 ${user.displayName||user.userId}。今日審查額度已達 ${AI_DAILY_LIMITS.review} 次，未 AI 審查，請人工留意。`);
  const row=await getPhotoRow(env,id);
  return json({ok:true,photo:await photoToObj(env,row),aiFlagged:ai.flagged});
}
async function handleCoverUpload(request,env,activityId){
  const user=await authenticate(request,env); await requireManager(env,user); requireR2(env);
  const act=await getActivityRow(env,activityId); if(!act)throw new ApiError(404,"找不到這個活動");
  const form=await request.formData(); const img=form.get("image");
  if(!img||typeof img.arrayBuffer!=="function")throw new ApiError(400,"缺少封面圖片");
  if(img.size>2*1024*1024)throw new ApiError(400,"封面圖片過大");
  const key=`covers/${activityId}.jpg`;
  await env.PHOTOS.put(key,await img.arrayBuffer(),{httpMetadata:{contentType:"image/jpeg"}});
  const url=`/api/photos/cover/${encodeURIComponent(activityId)}?v=${Date.now()}`;
  await env.DB.prepare("UPDATE activities SET cover_image=? WHERE id=?").bind(url,activityId).run();
  await purgeActivityCache(request,activityId).catch(()=>{});
  return json({ok:true,cover:url});
}
async function servePhotoFile(request,env,ctx,id,kind){
  requireR2(env);
  const row=await getPhotoRow(env,id); if(!row)throw new ApiError(404,"找不到照片");
  const isPublic=row.is_public&&!row.masked;
  const url=new URL(request.url);
  if(!isPublic){
    const exp=Number(url.searchParams.get("exp"))||0,sig=url.searchParams.get("sig")||"";
    const expect=(await hmacHex(photoSigningSecret(env),`${id}/${kind}/${exp}`)).slice(0,32);
    if(!exp||exp<Math.floor(Date.now()/1000)||sig!==expect)
      throw new ApiError(403,"照片連結已過期，請回照片牆重新開啟");
  }
  const key=kind==="thumb"?row.thumb_key:row.large_key;
  if(isPublic&&typeof caches!=="undefined"){
    const cache=caches.default,cacheKey=new Request(url.origin+url.pathname);
    const hit=await cache.match(cacheKey).catch(()=>null);
    if(hit)return hit;
    const obj=await env.PHOTOS.get(key); if(!obj)throw new ApiError(404,"照片檔案不存在");
    const res=new Response(obj.body,{headers:{"content-type":"image/jpeg",
      "cache-control":"public, max-age=31536000, s-maxage=31536000, immutable"}});
    if(ctx&&ctx.waitUntil)ctx.waitUntil(cache.put(cacheKey,res.clone()).catch(()=>{}));
    return res;
  }
  const obj=await env.PHOTOS.get(key); if(!obj)throw new ApiError(404,"照片檔案不存在");
  return new Response(obj.body,{headers:{"content-type":"image/jpeg",
    "cache-control":isPublic?"public, max-age=31536000, immutable":"private, max-age=600"}});
}


// ---------- 匿名照片牆（?page=anon）：24 小時、全遮罩、活動隔離 ----------
// 前台匿名（主題隨機名），後台保留 user_id 供管理者查核；UI 文案不提管理者可查。
// 遮罩由後端強制：未通過出生年月日成年驗證前，列表不回任何真圖 URL，
// 簽名連結只在驗證後發放（10 分鐘效期）。AI 標記（照片或文字）先不上牆，
// TG 通知管理者下架/放行。到期由 cron 與列表讀取時清理 D1 + R2。
const ANON_THEMES = {
  animal: ["快樂","勇敢","溫柔","機靈","悠閒","熱情","沉穩","活潑","好奇","可靠","閃亮","自在","狐狸","貓頭鷹","海豚","企鵝","熊貓","兔子","麋鹿","海獺","柴犬","貓咪","鯨魚","松鼠","刺蝟","無尾熊","長頸鹿","河馬","章魚","海龜","鸚鵡"],
  fruit: ["甜甜","酸酸","清爽","多汁","香香","脆脆","軟軟","冰涼","西瓜","芒果","鳳梨","葡萄","草莓","檸檬","水蜜桃","哈密瓜","奇異果","藍莓","櫻桃","蘋果","香蕉","橘子","荔枝","龍眼","柿子"],
  weather: ["晴空","微風","細雨","暖陽","星空","彩虹","晨霧","晚霞","雪花","海風","雲朵","月光","雷陣雨","涼風","朝陽","銀河","流星","極光","薄霧","清風"],
  plant: ["櫻花","楓葉","松樹","竹子","向日葵","薰衣草","茉莉","桂花","梅花","蘭花","荷花","銀杏","杜鵑","山茶","雛菊","薄荷","迷迭香","尤加利"],
  food: ["珍珠奶茶","鹹酥雞","滷肉飯","小籠包","牛肉麵","蚵仔煎","豆花","雞排","蔥油餅","刈包","肉圓","碗粿","米糕","燒餅","油條","蛋餅","飯糰","地瓜球"],
  space: ["水星","金星","火星","木星","土星","天王星","海王星","獵戶座","天琴座","天鵝座","仙女座","英仙座","雙子座","巨蟹座","獅子座","天秤座","射手座","摩羯座","水瓶座","雙魚座"],
  japan: ["櫻花","抹茶","溫泉","忍者","武士","巫女","富士山","京都","奈良鹿","招財貓","鯛魚燒","糰子","浴衣","花火","鳥居","壽司","拉麵","章魚燒"],
  america: ["牛仔","公路","漢堡","自由女神","好萊塢","大峽谷","黃石","拉斯維加斯","紐約客","加州陽光","德州牛仔","阿拉斯加","夏威夷","邁阿密","芝加哥","波士頓"],
  cultivation: ["煉氣","築基","結丹","元嬰","化神","渡劫","飛升","劍修","丹修","陣法師","符師","散修","宗主","長老","真人","道友","靈獸","法寶"],
  anime: ["魔法少女","機甲駕駛","忍者學徒","劍士","弓箭手","治癒師","鍊金術士","召喚師","吟遊詩人","盜賊","騎士","賢者","精靈","矮人","獸人","龍騎士"],
};
const ANON_THEME_LABELS = {animal:"動物",fruit:"水果",weather:"天氣",plant:"植物",food:"食物",space:"星球星座",japan:"日式",america:"美式",cultivation:"修真",anime:"動漫職業"};
// 隨機編號：由貼文隨機 UUID 衍生 6 碼（避開 0/O/1/I），前後端同一算法。
// 上傳前前端先產生 UUID 算出編號印浮水印，後端用同一 UUID 存貼文，
// 顯示/檢舉/TG 通知的編號因此一致，舊貼文也立刻有編號，不需加欄位。
function anonPostCode(id){
  const alphabet="ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let h=2166136261>>>0; const str=String(id||"");
  for(let i=0;i<str.length;i++){ h^=str.charCodeAt(i); h=Math.imul(h,16777619)>>>0; }
  let code=""; for(let i=0;i<6;i++) code+=alphabet[(h>>>(i*5))&31];
  return code;
}
async function anonSettings(env, activityId){
  try{
    const r=await env.DB.prepare("SELECT * FROM anon_wall_settings WHERE activity_id=?").bind(activityId).first();
    return {enabled:Boolean(r&&Number(r.enabled)),theme:(r&&ANON_THEMES[r.theme])?r.theme:"animal",tableReady:true};
  }catch(e){ if(photoTableMissing(e)) return {enabled:false,theme:"animal",tableReady:false}; throw e; }
}
async function anonHashNum(str){
  const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(str));
  const b=new Uint8Array(d); return (b[0]*16777216+b[1]*65536+b[2]*256+b[3])>>>0;
}
// 每天 00:00（台北）換名：day_key 用台北日期；舊貼文存的是發文當下名字，不受影響
async function ensureAnonName(env, activityId, userId, theme){
  const dayKey=todayTaipei();
  const exist=await photoQuery(()=>env.DB.prepare(
    "SELECT anon_name FROM anon_names WHERE activity_id=? AND user_id=? AND day_key=?")
    .bind(activityId,userId,dayKey).first());
  if(exist) return exist.anon_name;
  const words=ANON_THEMES[theme]||ANON_THEMES.animal;
  const n=await anonHashNum(`${activityId}|${userId}|${dayKey}|${theme}`);
  let name=words[n%words.length]+words[Math.floor(n/words.length)%words.length];
  if(name.length<3) name=words[n%words.length]+"夥伴";
  // 同日同活動撞名加尾號
  const taken=(await env.DB.prepare(
    "SELECT anon_name FROM anon_names WHERE activity_id=? AND day_key=?").bind(activityId,dayKey).all()).results
    .map(r=>r.anon_name);
  if(taken.includes(name)){ let i=2; while(taken.includes(name+i)) i++; name=name+i; }
  await env.DB.prepare("INSERT OR IGNORE INTO anon_names (activity_id,user_id,day_key,anon_name) VALUES (?,?,?,?)")
    .bind(activityId,userId,dayKey,name).run();
  const row=await env.DB.prepare("SELECT anon_name FROM anon_names WHERE activity_id=? AND user_id=? AND day_key=?")
    .bind(activityId,userId,dayKey).first();
  return row?row.anon_name:name;
}
// 隨機標題句池（後端分配）：同活動同一天所有人不重覆。
// 每主題前段×後段組合產生 64 句（10 主題共 640 句），分配時查當日已用
// （已發貼文標題＋預留紀錄）排除；句池用完自動加尾號，保證不重覆。
const ANON_CAPTION_PARTS = {
  animal: [["今天的我","悄悄探頭的我","躲在角落的我","毛茸茸的我","好奇心滿滿的我","悠閒散步的我","豎起耳朵的我","搖著尾巴的我"],
           ["像隻好奇的小動物","正在觀察大家","心情好得想轉圈","找到一個舒服的角落","想跟大家打招呼","把快樂藏在尾巴裡","聽見了有趣的聲音","準備好出發探險了"]],
  fruit: [["甜甜的今天","酸酸甜甜的今天","清爽的今天","多汁的今天","香香的今天","冰涼的今天","新鮮的今天","繽紛的今天"],
          ["來顆水果剛剛好","心情像果汁一樣滿","值得慢慢品嚐","把回憶裝進果籃裡","陽光曬得剛剛好","一口咬下全是快樂","適合分享給大家","甜到心裡去了"]],
  weather: [["今天的天空","微風吹過的午後","抬頭看見的雲","陽光正好的時刻","晚霞染紅的天邊","晨霧散去的清晨","海風拂面的瞬間","星空下的夜晚"],
            ["好像藏著一個故事","讓人忍不住停下腳步","溫柔得不像話","把心情都照亮了","適合許一個小願望","慢慢散步剛剛好","把煩惱都吹散了","值得被好好記住"]],
  plant: [["慢慢長大的我","向著陽光的我","葉子輕搖的午後","花開的季節裡","綠意盎然的今天","靜靜綻放的時刻","微風裡的花香","扎根大地的我"],
          ["也是一種浪漫","心情跟著靜下來","記得要微笑","把春天帶在身上","充滿了生命力","適合深呼吸","悄悄變得更好了","等一場溫柔的雨"]],
  food: [["看到好吃的我","香氣四溢的時刻","肚子餓的時候","這一口的幸福","熱騰騰的美味","甜點上桌的瞬間","排隊也值得的味道","宵夜時間的我"],
         ["忍不住想分享","快樂就是這麼簡單","值得被記住","讓人眼睛發亮","幸福感直接拉滿","什麼都變好吃了","先吃再說","是今天最棒的決定"]],
  space: [["星星不說話的夜晚","今晚的月亮","銀河邊的我","流星劃過的瞬間","宇宙裡的小星球","抬頭看星星的我","月光下的影子","星座連成的圖案"],
          ["但我有話想說","特別圓也特別亮","把心事寄給遠方","記得許個願","正在閃閃發光","找到了自己的方向","安靜又溫柔","好像在說一個秘密"]],
  japan: [["櫻花落下的速度","來杯抹茶的午後","溫泉熱氣裡的我","花火綻放的瞬間","招財貓揮手的今天","京都小巷的轉角","浴衣配上夏日祭典","糰子配茶的時光"],
          ["剛剛好","慢慢過今天","療癒人心","美得讓人屏息","會有好運降臨","藏著小驚喜","是夏天的味道","幸福感滿滿"]],
  america: [["公路旅行上的我","自由的風吹過","勇敢出發的今天","大峽谷的風景前","陽光海灘的午後","黃石公園的清晨","加州陽光下的我","牛仔帽戴上的瞬間"],
            ["心在路上","吹向遠方","不留遺憾","一生難忘","好心情藏不住","空氣都是自由的","笑得特別燦爛","故事才正要開始"]],
  cultivation: [["道友請留步","今日修煉的我","劍光一閃的瞬間","閉關多日的我","此地靈氣充沛","天道酬勤的路上","御劍飛行的夢裡","丹爐旁的我"],
                ["此地風景獨好","略有小成","心境一片清明","今日正式出關","適合靜心打坐","慢慢來比較快","逍遙又自在","火候剛剛好"]],
  anime: [["今天也要守護笑容的我","冒險即將開始","魔法少女的日常","夥伴們集合的時刻","這一幕的我","變身前的倒數","公會大廳的角落","治癒師上線的今天"],
          ["準備好了嗎","像動畫一樣美好","出發吧","充滿了力量","是主角的待遇","心跳加速中","任務接取完成","大家都要好好的"]],
};
function anonCaptionPool(theme){
  const parts=ANON_CAPTION_PARTS[theme]||ANON_CAPTION_PARTS.animal;
  const pool=[];
  for(const a of parts[0]) for(const b of parts[1]) pool.push(a+"，"+b);
  return pool;
}
async function allocateAnonCaption(env,activityId,userId,theme){
  const dayKey=todayTaipei();
  const dayStart=new Date(Date.parse(dayKey+"T00:00:00+08:00")).toISOString();
  const used=new Set();
  try{
    const rows=(await env.DB.prepare(
      "SELECT caption FROM anon_posts WHERE activity_id=? AND created_at>=?").bind(activityId,dayStart).all()).results;
    for(const r of rows) if(r.caption) used.add(String(r.caption).trim());
  }catch(e){}
  let reserveReady=true;
  try{
    await env.DB.prepare("DELETE FROM anon_caption_reservations WHERE day_key<?").bind(dayKey).run();
    const rows=(await env.DB.prepare(
      "SELECT caption FROM anon_caption_reservations WHERE activity_id=? AND day_key=?").bind(activityId,dayKey).all()).results;
    for(const r of rows) used.add(String(r.caption).trim());
  }catch(e){ reserveReady=false; } // 表未建：退回只查已發貼文（跑 import-anon-caption SQL 後含預留）
  const pool=anonCaptionPool(theme);
  // crypto 洗牌，避免所有人同一天都先拿到句池前段
  for(let i=pool.length-1;i>0;i--){
    const a=new Uint32Array(1); crypto.getRandomValues(a);
    const j=a[0]%(i+1); const tmp=pool[i]; pool[i]=pool[j]; pool[j]=tmp;
  }
  for(let round=0;round<100;round++){
    for(const base of pool){
      const caption=round===0?base:base+"・"+(round+1); // 句池用完加尾號，仍保證不重覆
      if(used.has(caption)) continue;
      if(!reserveReady) return caption;
      try{
        await env.DB.prepare(
          "INSERT INTO anon_caption_reservations (activity_id,day_key,caption,user_id,created_at) VALUES (?,?,?,?,?)")
          .bind(activityId,dayKey,caption,userId,nowIso()).run();
        return caption;
      }catch(e){ used.add(caption); } // 同時有人預留同一句，換下一句
    }
  }
  throw new ApiError(409,"今日隨機標題已用完，請自己輸入標題");
}
async function anonAgeVerified(env, activityId, userId){
  try{ return Boolean(await env.DB.prepare(
    "SELECT 1 AS x FROM age_confirmations WHERE user_id=? AND activity_id=?").bind(userId,activityId).first()); }
  catch{ return false; }
}
async function canAccessAnon(env, activityId, user){
  if(await isManagerUser(env,user.userId).catch(()=>false)) return true;
  if(await isRegistered(env,activityId,user.userId).catch(()=>false)) return true;
  const m=await activityMembership(env,activityId,user.userId).catch(()=>null);
  return Boolean(m&&m.isMember);
}
async function cleanupExpiredAnon(env){
  let rows=[];
  try{ rows=(await env.DB.prepare("SELECT id,thumb_key,large_key FROM anon_posts WHERE expires_at<? LIMIT 200")
    .bind(nowIso()).all()).results; }catch{ return 0; }
  for(const r of rows){
    if(env.PHOTOS){ await env.PHOTOS.delete(r.thumb_key).catch(()=>{}); await env.PHOTOS.delete(r.large_key).catch(()=>{}); }
    await env.DB.batch([
      env.DB.prepare("DELETE FROM anon_likes WHERE post_id=?").bind(r.id),
      env.DB.prepare("DELETE FROM anon_comments WHERE post_id=?").bind(r.id),
      env.DB.prepare("DELETE FROM anon_posts WHERE id=?").bind(r.id),
    ]).catch(()=>{});
  }
  return rows.length;
}
// 文字 AI 審查（匿名留言）：Gemini，未設 key skipped、失敗 error 不擋（人工把關）
async function aiReviewText(env,text){
  if(!text) return {status:"skipped",flagged:false};
  return geminiReview(env,[{text:AI_REVIEW_RULE+"\n審查這段文字：「"+text+"」"}],"anon_review");
}
async function signedAnonUrl(env,postId,kind){
  const exp=Math.floor(Date.now()/1000)+PHOTO_URL_TTL;
  const sig=await hmacHex(photoSigningSecret(env),`anon/${postId}/${kind}/${exp}`);
  return `/api/anon/file/${encodeURIComponent(postId)}/${kind}?exp=${exp}&sig=${sig.slice(0,32)}`;
}
async function serveAnonFile(request,env,id,kind){
  requireR2(env);
  const url=new URL(request.url);
  const exp=Number(url.searchParams.get("exp"))||0, sig=url.searchParams.get("sig")||"";
  const expect=(await hmacHex(photoSigningSecret(env),`anon/${id}/${kind}/${exp}`)).slice(0,32);
  if(!exp||exp<Math.floor(Date.now()/1000)||sig!==expect)
    throw new ApiError(403,"照片連結已過期，請回匿名照片牆重新開啟");
  const row=await photoQuery(()=>env.DB.prepare("SELECT * FROM anon_posts WHERE id=?").bind(id).first());
  if(!row||row.expires_at<nowIso()||row.ai_status==="removed") throw new ApiError(404,"照片不存在或已過期");
  const obj=await env.PHOTOS.get(kind==="thumb"?row.thumb_key:row.large_key);
  if(!obj) throw new ApiError(404,"照片檔案不存在");
  return new Response(obj.body,{headers:{"content-type":"image/jpeg","cache-control":"private, max-age=600"}});
}
async function handleAnonUpload(request,env,ctx,activityId){
  const user=await authenticate(request,env); requireR2(env);
  await assertPhotoUploadAllowed(env);
  const act=await getActivityRow(env,activityId); if(!act) throw new ApiError(404,"找不到這個活動");
  const settings=await anonSettings(env,activityId);
  if(!settings.tableReady) throw new ApiError(503,"匿名照片牆尚未啟用（請管理者執行 import-anon SQL）");
  if(!settings.enabled) throw new ApiError(403,"本活動匿名照片牆尚未開啟");
  if(!(await canAccessAnon(env,activityId,user))) throw new ApiError(403,"僅本活動成員可使用匿名照片牆");
  const form=await request.formData();
  const thumb=form.get("thumb"), large=form.get("large");
  if(!thumb||!large||typeof thumb.arrayBuffer!=="function") throw new ApiError(400,"缺少縮圖或大圖");
  if(thumb.size>300*1024||large.size>2*1024*1024) throw new ApiError(400,"照片檔案過大，請重新選擇");
  const caption=s(form.get("caption")).trim().slice(0,100);
  const mine=await photoQuery(()=>env.DB.prepare(
    "SELECT COUNT(*) AS n FROM anon_posts WHERE activity_id=? AND user_id=? AND expires_at>=?")
    .bind(activityId,user.userId,nowIso()).first());
  if(Number(mine.n)>=30) throw new ApiError(409,"匿名牆每人同時最多 30 張（24 小時後自動清除）");
  const clientId=s(form.get("postId")).trim();
  const id=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientId)
    ? clientId.toLowerCase() : crypto.randomUUID();
  const code=anonPostCode(id);
  const dup=await photoQuery(()=>env.DB.prepare("SELECT 1 AS x FROM anon_posts WHERE id=?").bind(id).first());
  if(dup) throw new ApiError(409,"編號重複，請重新上傳");
  const thumbKey=`anon/${activityId}/${id}-thumb.jpg`, largeKey=`anon/${activityId}/${id}-large.jpg`;
  const thumbBytes=await thumb.arrayBuffer(), largeBytes=await large.arrayBuffer();
  const ai=await aiReviewAnon(env,thumbBytes,caption);
  const flagged=ai.flagged;
  await env.PHOTOS.put(thumbKey,thumbBytes,{httpMetadata:{contentType:"image/jpeg"}});
  await env.PHOTOS.put(largeKey,largeBytes,{httpMetadata:{contentType:"image/jpeg"}});
  const anonName=await ensureAnonName(env,activityId,user.userId,settings.theme);
  const now=Date.now();
  await photoQuery(()=>env.DB.prepare(
    `INSERT INTO anon_posts (id,activity_id,user_id,anon_name,caption,thumb_key,large_key,ai_status,expires_at,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(id,activityId,user.userId,anonName,caption,thumbKey,largeKey,
      flagged?"flagged":ai.status,
      new Date(now+86400000).toISOString(),new Date(now).toISOString()).run());
  await recordPhotoUsage(ctx,env,thumbBytes.byteLength+largeBytes.byteLength);
  notifyTelegram(ctx,env,flagged
    ? `🕶️ 匿名牆 AI 標記：活動「${s(act.title)}」，編號 #${code}，匿名名 ${anonName}，標題「${caption||"（無標題）"}」，貼文已先不上牆。請至匿名照片牆管理區下架或放行。`
    : `🕶️ 有人發匿名照片：活動「${s(act.title)}」，編號 #${code}，匿名名 ${anonName}，標題「${caption||"（無標題）"}」${ai.status==="quota"?`（今日審查額度已達 ${AI_DAILY_LIMITS.review} 次，未 AI 審查，請人工留意）`:ai.status==="error"?"（AI 審查未完成，請人工留意）":""}。`);
  return json({ok:true,id,code,anonName,flagged,
    message:flagged?"內容經 AI 標記，暫不上牆，管理者確認後才會顯示":"已上傳，24 小時後自動清除"});
}
function anonFlexBubble(env,act){
  return {type:"bubble",body:{type:"box",layout:"vertical",spacing:"sm",contents:[
    {type:"text",text:"🕶️ 匿名照片牆",weight:"bold",size:"lg",wrap:true},
    {type:"text",text:s(act.title)||"活動",size:"sm",color:"#888888",wrap:true},
    {type:"text",text:"照片全遮罩、24 小時後自動清除。前台匿名顯示，點開需輸入出生年月日確認成年。",size:"md",wrap:true},
  ]},footer:{type:"box",layout:"vertical",contents:[
    {type:"button",style:"primary",color:"#17233D",height:"sm",
     action:{type:"uri",label:"進入匿名照片牆",uri:liffUrl(env,`page=anon&id=${encodeURIComponent(act.id)}`)}},
  ]}};
}
function anonNotOpenFlexBubble(env,act){
  const contents=[
    {type:"text",text:"🕶️ 匿名照片牆",weight:"bold",size:"lg",wrap:true},
  ];
  if(act) contents.push({type:"text",text:s(act.title)||"活動",size:"sm",color:"#888888",wrap:true});
  contents.push(
    {type:"text",text:"目前未開啟",weight:"bold",size:"xl",color:"#B3261E",wrap:true},
    {type:"text",text:act
      ? "本活動匿名照片牆目前未開啟，管理者開啟後再輸入「/匿名照片」即可進入。"
      : "目前沒有已開啟匿名照片牆的進行中活動，開啟後再輸入「/匿名照片」即可進入。",
     size:"md",wrap:true});
  const bubble={type:"bubble",body:{type:"box",layout:"vertical",spacing:"sm",contents}};
  if(act) bubble.footer={type:"box",layout:"vertical",contents:[
    {type:"button",style:"primary",color:"#17233D",height:"sm",
     action:{type:"uri",label:"查看活動",uri:liffUrl(env,`page=detail&id=${encodeURIComponent(act.id)}`)}},
  ]};
  return bubble;
}

// ---------- 路由 ----------
export default {
  async scheduled(event, env, ctx) {
    // 每分鐘檢查相簿佇列：最舊滿 2 分鐘或滿 10 張就送
    ctx.waitUntil(flushTgAlbum(env, false).catch((e) =>
      console.error("tg album cron failed", String(e && e.message || e))));
    // 自癒 webhook：先前只在產生綁定碼時 setWebhook，webhook 未設/secret 過期時
    // 群組指令完全沒回覆且無錯誤。每分鐘重設一次確保指向本站。
    ctx.waitUntil(ensureTelegramWebhook(env,
      env.TELEGRAM_WEBHOOK_ORIGIN || "https://event-go.r6spectra.workers.dev"));
    ctx.waitUntil(cleanupExpiredAnon(env).catch(()=>{}));
    // 拍星空非同步工作：waitUntil 被取消的 pending/逾時 running 由 cron 接手算完存留底
    ctx.waitUntil(processGalaxyJobs(env));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const coverMatch = path.match(/^\/covers\/default\/([a-z-]+)\.jpg$/);
    if (coverMatch && method === "GET" && DEFAULT_COVER_JPG_B64[coverMatch[1]]) {
      const bin = atob(DEFAULT_COVER_JPG_B64[coverMatch[1]]);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Response(bytes, { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=31536000, immutable" } });
    }
    if (!path.startsWith("/api/")) {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response("Not found", { status: 404 });
    }
    try {
      if (path === "/api/health" && method === "GET") {
        let db = false;
        if (env.DB) { try { await env.DB.prepare("SELECT 1").first(); db = true; } catch { db = false; } }
        if (ctx && ctx.waitUntil) ctx.waitUntil(ensureTelegramWebhook(env, url.origin));
        let webhook = null;
        if (env.DB) { try {
          webhook = await env.DB.prepare("SELECT kind,detail,at FROM webhook_diag WHERE id=1").first();
          const { results } = await env.DB.prepare(
            "SELECT kind,detail,at FROM webhook_diag_log ORDER BY id DESC LIMIT 10").all();
          if (webhook) webhook = { ...webhook, recent: results || [] };
          else if (results && results.length) webhook = { ...results[0], recent: results };
        } catch {} }
        return json({ ok: true, phase: 2, ts: nowIso(), db, webhook });
      }
      const gradMatch = path.match(/^\/api\/gradient\/(\d+)\.png$/);
      if (gradMatch && method === "GET") {
        const png = await gradientPng(Number(gradMatch[1]));
        return new Response(png, { headers: {
          "content-type": "image/png",
          "cache-control": "public, max-age=31536000, immutable",
        } });
      }
      if (path === "/api/line/webhook" && method === "POST") {
        return handleLineWebhook(request, env, ctx);
      }
      if (path === "/api/discord/interactions" && method === "POST") {
        return handleDiscordInteractions(request, env);
      }
      if (path === "/api/discord/join" && method === "GET") {
        return handleDiscordJoin(request, env, url);
      }
      if (path === "/api/discord/oauth/callback" && method === "GET") {
        return handleDiscordOAuthCallback(request, env, url);
      }
      if (path === "/api/telegram/webhook" && method === "POST") {
        return handleTelegramWebhook(request, env);
      }
      if (!env.DB) throw new ApiError(503, "D1 尚未綁定（binding DB）");
      const photoFileMatch = path.match(/^\/api\/photos\/file\/([^/]+)\/(thumb|large)$/);
      if (method === "GET" && photoFileMatch) return await servePhotoFile(request, env, ctx, decodeURIComponent(photoFileMatch[1]), photoFileMatch[2]);
      const coverFileMatch = path.match(/^\/api\/photos\/cover\/([^/]+)$/);
      if (method === "GET" && coverFileMatch) {
        requireR2(env);
        const obj = await env.PHOTOS.get(`covers/${decodeURIComponent(coverFileMatch[1])}.jpg`);
        if (!obj) throw new ApiError(404, "找不到封面圖片");
        return new Response(obj.body, { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=31536000, s-maxage=31536000, immutable" } });
      }
      const photoUploadMatch = path.match(/^\/api\/activities\/([^/]+)\/photos\/upload$/);
      if (method === "POST" && photoUploadMatch) return await handlePhotoUpload(request, env, ctx, decodeURIComponent(photoUploadMatch[1]));
      const anonFileMatch = path.match(/^\/api\/anon\/file\/([^/]+)\/(thumb|large)$/);
      if (method === "GET" && anonFileMatch) return await serveAnonFile(request, env, decodeURIComponent(anonFileMatch[1]), anonFileMatch[2]);
      const anonUploadMatch = path.match(/^\/api\/activities\/([^/]+)\/anon\/upload$/);
      if (method === "POST" && anonUploadMatch) return await handleAnonUpload(request, env, ctx, decodeURIComponent(anonUploadMatch[1]));
      const coverUploadMatch = path.match(/^\/api\/activities\/([^/]+)\/cover-upload$/);
      if (method === "POST" && coverUploadMatch) return await handleCoverUpload(request, env, decodeURIComponent(coverUploadMatch[1]));
      const body = ["POST", "PUT", "PATCH", "DELETE"].includes(method)
        ? await request.json().catch(() => ({})) : {};
      const seg = path.split("/").filter(Boolean); // ["api", ...]
      const id = seg[1] === "activities" && seg[2] ? decodeURIComponent(seg[2]) : null;
      if (id && seg[3] === "bbq-teams") return await handleBbq(request, env, id, seg, method, body);
      // 住宿名單匯入/讀取（v222，v224 改管理者或綁定群組成員，同調查發起權限）：POST 整批取代
      // body {nights:[{dateLabel,hotel,rooms:[{type,members:["姓名（備註）"]}]}]}
      // v232 住宿自選綁定：查不到時 LIFF 頁選自己是名單上誰
      if (id && seg[3] === "lodging" && seg.length === 5
          && ((seg[4] === "bind-options" && method === "GET")
            || (seg[4] === "bind-self" && method === "POST")
            || (seg[4] === "manual-bind" && method === "POST"))) {
        const user = await authenticate(request, env);
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        // v235 管理者手動綁定已取得 ID 到稱呼（核對清單下拉），僅管理者
        if (seg[4] === "manual-bind") {
          if (!await isManagerUser(env, user.userId).catch(() => false))
            throw new ApiError(403, "手動綁定僅管理者可用");
          return json(await lodgingManualBind(env, id, body));
        }
        if (seg[4] === "bind-options") {
          const check = await checkActivityGroupMembership(env, id, user.userId).catch(() => "unknown");
          if (check === "nonmember") throw new ApiError(403, "你不在此活動綁定群組內，請洽管理者");
          return json({ activityId: id, title: s(act.title),
            tripLabel: tripNumberLabel(act),
            ...(await lodgingBindOptions(env, id, user.userId)) });
        }
        return json(await lodgingBindSelf(env, id, user, body && body.name));
      }
      if (id && seg[3] === "lodging" && seg.length === 4 && (method === "GET" || method === "POST")) {
        const user = await authenticate(request, env);
        if (!await isManagerUser(env, user.userId).catch(() => false)) {
          const membership = await activityMembership(env, id, user.userId);
          if (!membership.isMember) throw new ApiError(403, "此帳號沒有住宿名單匯入權限（需管理者或綁定群組成員）");
        }
        if (method === "GET") { const nights = await lodgingData(env, id);
          return json({ activityId: id, nights,
            reconcile: await lodgingReconcileFor(env, id, nights) }); }
        // 接受 {nights:[...]}、AI 頂層陣列 [{night,date,hotel,rooms,not_staying}]，
        // 或含 LINE 比對結果的 JSON {lodging:{nights:[...]},lineRoster,reconcile,aliases}
        const rawNights = Array.isArray(body) ? body
          : (body && Array.isArray(body.nights) ? body.nights
            : (body && body.lodging && Array.isArray(body.lodging.nights) ? body.lodging.nights
              : (body && Array.isArray(body.lodging) ? body.lodging : null)));
        if (!rawNights || !rawNights.length || rawNights.length > 14)
          throw new ApiError(400, "nights 需為 1~14 晚陣列（可貼 {nights:[...]} 或每晚一筆的頂層陣列）");
        const nights = rawNights.map((n) => {
          const night = n || {};
          const rooms = (Array.isArray(night.rooms) ? night.rooms : []).slice();
          const notStaying = night.not_staying || night.notStaying;
          if (Array.isArray(notStaying) && notStaying.length)
            rooms.push({ type: "不住", members: notStaying });
          return { dateLabel: night.dateLabel || night.date_label || night.date || "",
            hotel: night.hotel || "", rooms };
        });
        const r = await lodgingReplace(env, id, nights, lodgingAliasMap(body));
        return json({ ok: true, activityId: id, ...r,
          reconcile: await lodgingReconcileFor(env, id) });
      }

      // 點歌補歌名/歌手：排隊清單裡補填、或從「大家常點」點曲號補填（songId=no:<曲號>），
      // 歌名都有也能編輯改錯；同時存依曲號的全域資料，大家常點/我的歌單/各車清單都同步（表自動建立，免跑 SQL）
      if (id && seg[3] === "song-info" && seg.length === 4 && (method === "GET" || method === "POST")) {
        await env.DB.prepare(`CREATE TABLE IF NOT EXISTS song_info_overrides (
          activity_id TEXT NOT NULL, bus TEXT NOT NULL, song_id TEXT NOT NULL, no TEXT DEFAULT '',
          title TEXT DEFAULT '', singer TEXT DEFAULT '', updated_by TEXT DEFAULT '', updated_at TEXT NOT NULL,
          PRIMARY KEY(activity_id, bus, song_id))`).run();
        await ensureSongStateTables(env);
        // 無此歌曲：遙控器的人查完標「沒這首歌」就記下曲號，下次有人輸入直接提示
        await env.DB.prepare(`CREATE TABLE IF NOT EXISTS song_missing (
          no TEXT PRIMARY KEY, updated_by TEXT DEFAULT '', updated_at TEXT NOT NULL)`).run();
        if (method === "GET") {
          const busQ = String(url.searchParams.get("bus") || "").trim().slice(0, 10);
          if (!busQ) throw new ApiError(400, "缺少車別");
          const { results } = await env.DB.prepare(
            "SELECT song_id,no,title,singer,updated_at FROM song_info_overrides WHERE activity_id=? AND bus=? ORDER BY updated_at"
          ).bind(id, busQ).all();
          const cat = await env.DB.prepare(
            "SELECT no,title,singer,duration_sec,updated_at FROM song_catalog_overrides ORDER BY updated_at LIMIT 2000"
          ).all();
          const miss = await env.DB.prepare(
            "SELECT no,updated_at FROM song_missing ORDER BY updated_at LIMIT 2000"
          ).all();
          // 三頁版：暫停狀態＋掌聲（存 Cloudflare）；有登入順便回我鼓掌幾次
          const viewer = await tryAuthenticate(request, env);
          const pb = await env.DB.prepare(
            "SELECT paused,song_id,updated_at FROM song_playback_state WHERE activity_id=? AND bus=?"
          ).bind(id, busQ).first();
          const clapRows = await env.DB.prepare(
            "SELECT song_id,no,total,updated_at FROM song_claps WHERE activity_id=? AND bus=? ORDER BY updated_at DESC LIMIT 200"
          ).bind(id, busQ).all();
          const clapUsers = await env.DB.prepare(
            "SELECT song_id,user_id,nick,count,updated_at FROM song_clap_users WHERE activity_id=? AND bus=? ORDER BY updated_at DESC LIMIT 300"
          ).bind(id, busQ).all();
          const recentBySong = {}, myBySong = {};
          for (const u of clapUsers.results || []) {
            if (viewer && u.user_id === viewer.userId) myBySong[u.song_id] = Number(u.count) || 0;
            const arr = recentBySong[u.song_id] = recentBySong[u.song_id] || [];
            if (u.nick && arr.length < 5 && !arr.includes(u.nick)) arr.push(u.nick);
          }
          return json({
            items: results.map(r => ({ songId: r.song_id, no: r.no, title: r.title, singer: r.singer, updatedAt: r.updated_at })),
            catalog: (cat.results || []).map(r => ({ no: r.no, title: r.title, singer: r.singer,
              durationSec: r.duration_sec == null ? null : Number(r.duration_sec), updatedAt: r.updated_at })),
            missing: (miss.results || []).map(r => ({ no: r.no, updatedAt: r.updated_at })),
            playback: pb ? { paused: !!pb.paused, songId: pb.song_id || "", updatedAt: pb.updated_at } : { paused: false, songId: "" },
            claps: (clapRows.results || []).map(r => ({ songId: r.song_id, no: r.no, total: Number(r.total) || 0,
              myCount: myBySong[r.song_id] || 0, recent: recentBySong[r.song_id] || [] })),
          });
        }
        const user = await authenticate(request, env);
        const busB = String(body.bus || "").trim().slice(0, 10);
        const songId = String(body.songId || "").trim().slice(0, 60);
        const no = String(body.no || "").trim().slice(0, 10);
        const hasTitle = Object.prototype.hasOwnProperty.call(body, "title");
        const hasSinger = Object.prototype.hasOwnProperty.call(body, "singer");
        const hasDuration = Object.prototype.hasOwnProperty.call(body, "durationSec");
        let title = String(body.title || "").trim().slice(0, 60);
        let singer = String(body.singer || "").trim().slice(0, 60);
        // 歌曲長度（計時記錄/編輯調整）：null 或空字串＝清掉；數字夾在 1 秒～2 小時
        const durationSec = !hasDuration ? undefined
          : (body.durationSec === null || body.durationSec === "" ? null
            : Math.max(1, Math.min(7200, Math.round(Number(body.durationSec)) || 0)) || null);
        if (!busB || !songId) throw new ApiError(400, "缺少必要欄位");
        if (!title && !singer && !hasDuration) throw new ApiError(400, "請至少填歌名或歌手");
        const at = nowIso();
        // 只改秒數（沒送歌名/歌手）時，保留全域資料原本的歌名/歌手
        if ((!hasTitle || !hasSinger) && /^\d{1,10}$/.test(no)) {
          const cur = await env.DB.prepare("SELECT title,singer FROM song_catalog_overrides WHERE no=?").bind(no).first();
          if (!hasTitle) title = cur ? cur.title || "" : "";
          if (!hasSinger) singer = cur ? cur.singer || "" : "";
        }
        // 整欄取代（編輯表單兩欄都送，清空一欄＝清掉填錯的）
        if (!songId.startsWith("no:")) {
          await env.DB.prepare(`INSERT INTO song_info_overrides (activity_id,bus,song_id,no,title,singer,updated_by,updated_at)
            VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(activity_id,bus,song_id) DO UPDATE SET
            no=excluded.no, title=excluded.title, singer=excluded.singer,
            updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
            .bind(id, busB, songId, no, title, singer, user.userId, at).run();
        }
        if (/^\d{1,10}$/.test(no)) {
          if (hasDuration) {
            await env.DB.prepare(`INSERT INTO song_catalog_overrides (no,title,singer,duration_sec,updated_by,updated_at)
              VALUES (?,?,?,?,?,?) ON CONFLICT(no) DO UPDATE SET
              title=excluded.title, singer=excluded.singer, duration_sec=excluded.duration_sec,
              updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
              .bind(no, title, singer, durationSec, user.userId, at).run();
          } else {
            await env.DB.prepare(`INSERT INTO song_catalog_overrides (no,title,singer,updated_by,updated_at)
              VALUES (?,?,?,?,?) ON CONFLICT(no) DO UPDATE SET
              title=excluded.title, singer=excluded.singer,
              updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
              .bind(no, title, singer, user.userId, at).run();
          }
          // 存了歌名/歌手代表這首歌存在，清掉先前的「無此歌曲」記錄（只改秒數不清）
          if (title || singer) await env.DB.prepare("DELETE FROM song_missing WHERE no=?").bind(no).run();
        }
        return json({ ok: true });
      }

      // 點歌三頁版狀態：暫停（存 Cloudflare，不動 GAS）／鼓掌（批次）／計時秒數記錄
      if (id && seg[3] === "song-state" && seg.length === 4 && method === "POST") {
        const user = await authenticate(request, env);
        const busB = String(body.bus || "").trim().slice(0, 10);
        const action = String(body.action || "");
        const songId = String(body.songId || "").trim().slice(0, 60);
        const no = String(body.no || "").trim().slice(0, 10);
        if (!busB) throw new ApiError(400, "缺少車別");
        await ensureSongStateTables(env);
        const at = nowIso();
        if (action === "pause") {
          await requireSongController(env, user, id, busB);
          const paused = body.paused ? 1 : 0;
          await env.DB.prepare(`INSERT INTO song_playback_state (activity_id,bus,paused,song_id,updated_by,updated_at)
            VALUES (?,?,?,?,?,?) ON CONFLICT(activity_id,bus) DO UPDATE SET
            paused=excluded.paused, song_id=excluded.song_id,
            updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
            .bind(id, busB, paused, songId, user.userId, at).run();
          return json({ ok: true, playback: { paused: !!paused, songId, updatedAt: at } });
        }
        if (action === "clap") {
          if (!songId) throw new ApiError(400, "缺少歌曲");
          const count = Math.max(1, Math.min(50, Math.round(Number(body.count)) || 1));
          const nick = String(body.nick || user.displayName || "").trim().slice(0, 30);
          await env.DB.prepare(`INSERT INTO song_claps (activity_id,bus,song_id,no,total,updated_at)
            VALUES (?,?,?,?,?,?) ON CONFLICT(activity_id,bus,song_id) DO UPDATE SET
            no=excluded.no, total=total+excluded.total, updated_at=excluded.updated_at`)
            .bind(id, busB, songId, no, count, at).run();
          await env.DB.prepare(`INSERT INTO song_clap_users (activity_id,bus,song_id,user_id,nick,count,updated_at)
            VALUES (?,?,?,?,?,?,?) ON CONFLICT(activity_id,bus,song_id,user_id) DO UPDATE SET
            nick=excluded.nick, count=count+excluded.count, updated_at=excluded.updated_at`)
            .bind(id, busB, songId, user.userId, nick, count, at).run();
          const row = await env.DB.prepare(
            "SELECT total FROM song_claps WHERE activity_id=? AND bus=? AND song_id=?"
          ).bind(id, busB, songId).first();
          const mine = await env.DB.prepare(
            "SELECT count FROM song_clap_users WHERE activity_id=? AND bus=? AND song_id=? AND user_id=?"
          ).bind(id, busB, songId, user.userId).first();
          return json({ ok: true, songId, total: row ? Number(row.total) || 0 : count, myCount: mine ? Number(mine.count) || 0 : count });
        }
        if (action === "duration") {
          await requireSongController(env, user, id, busB);
          if (!/^\d{1,10}$/.test(no)) throw new ApiError(400, "歌曲編號不正確");
          const durationSec = body.durationSec === null || body.durationSec === "" ? null
            : Math.max(1, Math.min(7200, Math.round(Number(body.durationSec)) || 0)) || null;
          const title = String(body.title || "").trim().slice(0, 60);
          const singer = String(body.singer || "").trim().slice(0, 60);
          await env.DB.prepare(`INSERT INTO song_catalog_overrides (no,title,singer,duration_sec,updated_by,updated_at)
            VALUES (?,?,?,?,?,?) ON CONFLICT(no) DO UPDATE SET
            duration_sec=excluded.duration_sec,
            title=CASE WHEN excluded.title<>'' THEN excluded.title ELSE title END,
            singer=CASE WHEN excluded.singer<>'' THEN excluded.singer ELSE singer END,
            updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
            .bind(no, title, singer, durationSec, user.userId, at).run();
          return json({ ok: true, no, durationSec });
        }
        throw new ApiError(400, "不支援的操作");
      }

      // 無此歌曲記錄：遙控器的人標「沒這首歌」時寫入（missing=true），
      // 之後查到有歌（標已輸入/正在唱/唱完了）或編輯存了歌名就清掉（missing=false）
      if (id && seg[3] === "song-missing" && seg.length === 4 && method === "POST") {
        const user = await authenticate(request, env);
        const no = String(body.no || "").trim().slice(0, 10);
        if (!/^\d{1,10}$/.test(no)) throw new ApiError(400, "歌曲編號不正確");
        await env.DB.prepare(`CREATE TABLE IF NOT EXISTS song_missing (
          no TEXT PRIMARY KEY, updated_by TEXT DEFAULT '', updated_at TEXT NOT NULL)`).run();
        if (body.missing === false) {
          await env.DB.prepare("DELETE FROM song_missing WHERE no=?").bind(no).run();
        } else {
          await env.DB.prepare(`INSERT INTO song_missing (no,updated_by,updated_at) VALUES (?,?,?)
            ON CONFLICT(no) DO UPDATE SET updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
            .bind(no, user.userId, nowIso()).run();
        }
        return json({ ok: true, no, missing: body.missing !== false });
      }

      // 編輯歌名/歌手時查 AI（Gemini + Google 搜尋）：只回結果給前端填欄位，人工查音圓確認後才儲存
      if (id && seg[3] === "song-lookup-ai" && seg.length === 4 && method === "POST") {
        await authenticate(request, env);
        const no = String(body.no || "").trim().slice(0, 10);
        if (!/^\d{1,10}$/.test(no)) throw new ApiError(400, "歌曲編號不正確");
        return json(await geminiSongLookup(env, no));
      }

      // ===== 公開 =====
      if (method === "GET" && path === "/api/activities") {
        const { results } = await env.DB.prepare(`${ACTIVITY_SELECT} ORDER BY a.event_date, a.id`).all();
        await enrichSeatStatus(env, results).catch(() => {});
        return json(results.map(activityToPublic), 200, CACHE_PUBLIC_LIST);
      }
      if (method === "GET" && path === "/api/cover-images") {
        const { results } = await env.DB.prepare("SELECT url FROM cover_images").all();
        const saved = results.map((r) => s(r.url).trim()).filter((u) => /^https?:\/\//.test(u));
        // 預設封面（靜態檔 covers/default/，漸層/山/海/夕陽/月亮/彩虹）永遠在圖庫最前面，
        // 新增/編輯活動選圖可直接點選；不存 D1、不可在縮圖管理刪除。
        const defaults = DEFAULT_COVER_NAMES.map((n) => `${url.origin}/covers/default/${n}.jpg`);
        return json([...defaults, ...saved.filter((u) => !defaults.includes(u))], 200, CACHE_PUBLIC_LIST);
      }
      if (method === "GET" && path === "/api/organizer-presets") {
        // 範本含匯款帳號，管理者限定，不公開、不快取
        const user = await authenticate(request, env); await requireManager(env, user);
        await ensureOrganizerPresets(env);
        const { results } = await env.DB.prepare(
          "SELECT name,line_url,bank_code,bank_name,bank_account,bank_holder FROM organizer_presets ORDER BY name").all();
        return json(results.map((r) => ({
          name: s(r.name).trim(), lineUrl: s(r.line_url).trim(),
          bankCode: s(r.bank_code).trim(), bankName: s(r.bank_name).trim(),
          bankAccount: s(r.bank_account).trim(), bankHolder: s(r.bank_holder).trim(),
        })).filter((p) => p.name || p.lineUrl || p.bankAccount));
      }
      // 原文卡 Flex（公開）：分享頁取同一張卡 shareTargetPicker，含群組連結（原文設計如此）
      if (method === "GET" && id && seg[3] === "original-card" && seg.length === 4) {
        await ensureActivityOriginalColumn(env).catch(() => {});
        const row = await getActivityRow(env, id);
        if (!row) throw new ApiError(404, "找不到這個活動");
        return json({ ok: true, altText: `${tripNumberLabel(row)} ${s(row.title)}`.slice(0, 100),
          flex: originalFlexBubble(env, row) });
      }
      // ===== 店家火鍋系統（v193）=====
      if (id && seg[3] === "shop-invite-card" && seg.length === 4 && method === "GET") {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        return json({ ok: true, altText: `店家邀請｜${s(act.title)}`.slice(0, 100), flex: shopInviteFlex(env, act) });
      }
      if (id && seg[3] && seg[3].startsWith("shop")) {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        const user = await authenticate(request, env);
        await ensureShopTables(env);
        const role = await shopRole(env, id, user.userId);
        if (seg[3] === "shop-apply" && method === "POST") {
          const shopName = s(body.shopName).trim().slice(0, 50);
          const name = s(body.name).trim().slice(0, 50) || s(user.displayName);
          const staffRole = ["店長", "員工"].includes(s(body.role)) ? s(body.role) : "員工";
          if (!shopName) throw new ApiError(400, "請填店名");
          if (role.application && role.application.status === "approved") return json({ ok: true, status: "approved" });
          await env.DB.prepare(`INSERT INTO shop_staff (activity_id,user_id,shop_name,name,role,status,created_at)
            VALUES (?,?,?,?,?,'pending',?) ON CONFLICT(activity_id,user_id) DO UPDATE SET
            shop_name=excluded.shop_name,name=excluded.name,role=excluded.role,status='pending',created_at=excluded.created_at`)
            .bind(id, user.userId, shopName, name, staffRole, nowIso()).run();
          return json({ ok: true, status: "pending" });
        }
        if (seg[3] === "shop-applications" && method === "GET") {
          await requireManager(env, user);
          const { results } = await env.DB.prepare(
            "SELECT * FROM shop_staff WHERE activity_id=? ORDER BY status='pending' DESC, created_at DESC").bind(id).all();
          return json({ ok: true, applications: (results || []).map((r) => ({
            userId: r.user_id, shopName: s(r.shop_name), name: s(r.name), role: s(r.role),
            status: s(r.status), createdAt: formatTaipei(r.created_at) })) });
        }
        if (seg[3] === "shop-applications" && seg[4] && seg[5] === "decide" && method === "POST") {
          await requireManager(env, user);
          const decision = s(body.decision);
          if (!["approved", "rejected", "revoked"].includes(decision)) throw new ApiError(400, "決定不正確");
          const r = await env.DB.prepare(
            "UPDATE shop_staff SET status=?,decided_at=?,decided_by=? WHERE activity_id=? AND user_id=?")
            .bind(decision, nowIso(), user.userId, id, decodeURIComponent(seg[4])).run();
          if (!Number(r.meta.changes)) throw new ApiError(404, "找不到這筆申請");
          return json({ ok: true, status: decision });
        }
        if (seg[3] === "shop-status" && method === "GET") {
          // 輕量身分查詢：火鍋調查頁店家選單用，不載佇列/統計
          return json({ ok: true, isManager: role.isManager, isShop: role.isShop,
            application: role.application ? { shopName: s(role.application.shop_name),
              name: s(role.application.name), role: s(role.application.role),
              status: s(role.application.status) } : null });
        }
        if (seg[3] === "shop-home" && method === "GET") {
          const poll = await shopPollRow(env, id);
          const entries = poll ? await shopEntries(env, poll) : [];
          // 我的鍋：user_id 是我，或名單稱呼是我（含 +N 佔位筆），或被授權代領
          let myNames = [s(user.displayName)].filter(Boolean);
          try {
            const { results } = await env.DB.prepare(
              "SELECT roster_name,line_name FROM activity_bus_members WHERE activity_id=? AND user_id=? AND status='matched'")
              .bind(id, user.userId).all();
            for (const r of results || []) { myNames.push(s(r.roster_name), s(r.line_name)); }
          } catch {}
          myNames = [...new Set(myNames.filter(Boolean))];
          const isMine = (e) => e.userId === user.userId || e.boundUserId === user.userId
            || myNames.some((n) => e.displayName === n || e.displayName.startsWith(n + "+"));
          const isProxy = (e) => e.proxyName && myNames.includes(e.proxyName);
          const myEntries = entries.filter((e) => isMine(e) || isProxy(e))
            .map((e) => ({ ...e, mine: isMine(e), proxyForMe: isProxy(e) }));
          let rosterNames = [];
          try {
            const { results } = await env.DB.prepare(
              "SELECT DISTINCT roster_name FROM activity_bus_members WHERE activity_id=? ORDER BY roster_name").bind(id).all();
            rosterNames = (results || []).map((r) => s(r.roster_name)).filter(Boolean);
          } catch {}
          const canBackend = role.isManager || role.isShop;
          let stats = null, queue = null;
          if (canBackend && poll) {
            const { soups, meats } = shopChoiceKeys(poll);
            const active = entries.filter((e) => e.shopStatus !== "cancelled");
            const matrix = {};
            for (const e of active) {
              const k = (e.soup || "未選湯底") + "|" + (e.meat || "未選肉品");
              matrix[k] = (matrix[k] || 0) + e.qty;
            }
            stats = { soups, meats, matrix,
              totalPortions: active.reduce((a, e) => a + e.qty, 0),
              byStatus: Object.fromEntries(["pending","making","ready","picked","cancelled"].map((st) =>
                [st, entries.filter((e) => e.shopStatus === st).reduce((a, e) => a + e.qty, 0)])) };
            queue = entries;
          }
          return json({ ok: true, activity: { id: act.id, title: s(act.title) },
            poll: poll ? { id: poll.id, title: s(poll.title) } : null,
            isManager: role.isManager, isShop: role.isShop,
            application: role.application ? { shopName: s(role.application.shop_name),
              name: s(role.application.name), role: s(role.application.role), status: s(role.application.status) } : null,
            myEntries, rosterNames, stats, queue,
            // 可認領：記事本匯入、尚未綁定、未領未退的訂單（1人可綁多筆，幫同行綁）
            claimable: entries.filter((e) => e.userId.startsWith("import:") && !e.boundUserId
              && !["picked", "cancelled"].includes(e.shopStatus))
              .map((e) => ({ id: e.id, queueNo: e.queueNo, displayName: e.displayName,
                soup: e.soup, meat: e.meat, qty: e.qty, commentedAt: e.commentedAt,
                orderNote: e.orderNote, shopStatus: e.shopStatus })) });
        }
        if (seg[3] === "shop-entries" && seg[4] && method === "POST") {
          const entryId = Number(seg[4]);
          const poll = await shopPollRow(env, id);
          if (!poll) throw new ApiError(404, "找不到鍋物調查");
          const entries = await shopEntries(env, poll);
          const entry = entries.find((e) => e.id === entryId);
          if (!entry) throw new ApiError(404, "找不到這筆鍋物");
          const action = s(seg[5]);
          let myNames = [s(user.displayName)].filter(Boolean);
          try {
            const { results } = await env.DB.prepare(
              "SELECT roster_name,line_name FROM activity_bus_members WHERE activity_id=? AND user_id=? AND status='matched'")
              .bind(id, user.userId).all();
            for (const r of results || []) myNames.push(s(r.roster_name), s(r.line_name));
          } catch {}
          const isOwner = entry.userId === user.userId || entry.boundUserId === user.userId
            || myNames.some((n) => n && (entry.displayName === n || entry.displayName.startsWith(n + "+")));
          const isProxy = entry.proxyName && myNames.includes(entry.proxyName);
          if (action === "claim") {
            // 認領綁定自己的餐點：只限記事本匯入且未綁定的筆；1人可綁多筆（幫同行綁），
            // 綁定後店家按完成 LINE 通知送到綁定人。
            if (!entry.userId.startsWith("import:")) throw new ApiError(409, "這筆是本人填寫，不用認領");
            if (entry.boundUserId && entry.boundUserId !== user.userId)
              throw new ApiError(409, `這筆已被 ${entry.boundName || "其他人"} 綁定`);
            if (["picked", "cancelled"].includes(entry.shopStatus)) throw new ApiError(409, "這筆已領取或退單，不能綁定");
            await env.DB.prepare("UPDATE poll_entries SET bound_user_id=?,bound_name=?,bound_at=? WHERE id=?")
              .bind(user.userId, s(user.displayName).slice(0, 50), nowIso(), entryId).run();
            return json({ ok: true, queueNo: entry.queueNo, boundName: s(user.displayName) });
          }
          if (action === "unclaim") {
            if (entry.boundUserId !== user.userId && !role.isManager)
              throw new ApiError(403, "只有綁定人或管理者可以解除綁定");
            await env.DB.prepare("UPDATE poll_entries SET bound_user_id='',bound_name='',bound_at='' WHERE id=?")
              .bind(entryId).run();
            return json({ ok: true });
          }
          if (action === "arrive") {
            if (!isOwner && !isProxy) throw new ApiError(403, "只有本人或被授權代領的人可以按我到了");
            if (entry.shopStatus === "picked") throw new ApiError(409, "這鍋已領取");
            if (entry.shopStatus === "cancelled") throw new ApiError(409, "這鍋已退單");
            await env.DB.prepare("UPDATE poll_entries SET arrived_at=? WHERE id=?").bind(nowIso(), entryId).run();
            return json({ ok: true, arrivedAt: formatTaipei(nowIso()) });
          }
          if (action === "note") {
            // 訂單備註（v196）：本人/綁定人自己寫（如不要火鍋料），管理者可代改；店家佇列與叫號卡醒目顯示
            if (!isOwner && !role.isManager) throw new ApiError(403, "只有本人、綁定人或管理者可以改備註");
            if (entry.shopStatus === "picked") throw new ApiError(409, "這鍋已領取，不能改備註");
            const orderNote = s(body.orderNote).trim().slice(0, 100);
            await env.DB.prepare("UPDATE poll_entries SET order_note=? WHERE id=?")
              .bind(orderNote, entryId).run();
            return json({ ok: true, orderNote });
          }
          if (action === "proxy") {
            if (!isOwner) throw new ApiError(403, "只有本人可以授權代領");
            const proxyName = s(body.proxyName).trim().slice(0, 50);
            await env.DB.prepare("UPDATE poll_entries SET proxy_name=?,proxy_at=? WHERE id=?")
              .bind(proxyName, proxyName ? nowIso() : "", entryId).run();
            return json({ ok: true, proxyName });
          }
          // 以下店家/管理者操作
          if (!role.isManager && !role.isShop) throw new ApiError(403, "只有核准店家或管理者可以操作");
          if (action === "ready-card") {
            // 店家手動分享做好的叫號 Flex 到活動群（按才分享，不自動洗頻）
            return json({ ok: true, queueNo: entry.queueNo,
              altText: `第${entry.queueNo}組可以來取餐了｜${entry.displayName}`.slice(0, 100),
              flex: shopReadyFlex(env, act, entry) });
          }
          if (action === "status") {
            const st = s(body.status);
            if (!["pending", "making", "ready", "cancelled"].includes(st)) throw new ApiError(400, "狀態不正確");
            if (entry.shopStatus === "picked") throw new ApiError(409, "已領取不能改狀態");
            await env.DB.prepare("UPDATE poll_entries SET shop_status=?,shop_updated_at=?,shop_updated_by=? WHERE id=?")
              .bind(st, nowIso(), user.userId, entryId).run();
            let notified = false;
            if (st === "ready" && entry.notifyUserId) {
              // 完成通知送綁定人（或本人填寫者）；未綁定不推播，店家可手動分享叫號卡到活動群
              const r = await pushFlex(env, entry.notifyUserId, shopReadyFlex(env, act, entry),
                `第${entry.queueNo}組可以來取餐了｜${entry.displayName}`.slice(0, 100)).catch(() => ({ ok: false }));
              notified = Boolean(r && r.ok);
            }
            return json({ ok: true, shopStatus: st, queueNo: entry.queueNo, notified });
          }
          if (action === "pickup") {
            if (entry.shopStatus === "picked") throw new ApiError(409, "這鍋已領取");
            if (entry.shopStatus === "cancelled") throw new ApiError(409, "這鍋已退單");
            const managerProxy = role.isManager && body.managerProxy === true; // 未綁LINE匯入筆管理者現場核對代按
            if (!managerProxy) {
              if (!entry.arrivedAt) throw new ApiError(409, "客人還沒按「我到了」，請先請客人到店按我到了");
              // 流水號＋稱呼核對（防冒領靠綁定人按我到了，流水號本身公開叫號）
              if (Number(body.queueNo) !== entry.queueNo) throw new ApiError(403, "流水號不正確");
              const nameIn = s(body.name).trim();
              if (nameIn && nameIn !== entry.displayName && nameIn !== entry.boundName)
                throw new ApiError(403, "稱呼不正確");
            }
            const pickedBy = s(body.pickedBy).trim().slice(0, 50) || entry.proxyName || entry.displayName;
            await env.DB.prepare(`UPDATE poll_entries SET shop_status='picked',picked_at=?,picked_by=?,
              arrived_at=CASE WHEN arrived_at='' THEN ? ELSE arrived_at END WHERE id=?`)
              .bind(nowIso(), pickedBy, nowIso(), entryId).run();
            return json({ ok: true, pickedBy, pickedAt: formatTaipei(nowIso()) });
          }
          throw new ApiError(404, "未知操作");
        }
        throw new ApiError(404, "未知店家操作");
      }
      if (method === "GET" && id && seg.length === 3 && id !== "next-id") {
        const row = await getActivityRow(env, id);
        if (!row) throw new ApiError(404, "找不到這個活動");
        await enrichSeatStatus(env, [row]).catch(() => {});
        return json(activityToPublic(row), 200, CACHE_PUBLIC_DETAIL);
      }


      // ===== 第二期公開：報到場次設定（不含個資，可短快取）=====
      if (method === "GET" && id && seg[3] === "first-bus-config") {
        const row = await env.DB.prepare(
          "SELECT bus_count,bus_label_style FROM checkin_rounds WHERE activity_id=? ORDER BY round_number LIMIT 1"
        ).bind(id).first();
        if (!row) throw new ApiError(404, "尚無報到調查");
        return json({ busCount: Number(row.bus_count) || 1, busLabelStyle: s(row.bus_label_style) || "ABC" }, 200, CACHE_PUBLIC_DETAIL);
      }
      if (method === "GET" && id && seg[3] === "checkin-rounds" && seg.length === 5) {
        const row = await getRoundRow(env, id, seg[4]);
        if (!row) throw new ApiError(404, "找不到這次報到調查");
        const { createdBy, ...pub } = roundToObj(row);
        return json(pub, 200, CACHE_PUBLIC_DETAIL);
      }


      // 調查摘要列表：公開可讀（含總人數），有登入順便回我已 +N
      if (method === "GET" && id && seg[3] === "polls" && seg.length === 4) {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        const viewer = await tryAuthenticate(request, env);
        const { results } = await pollQuery(() =>
          env.DB.prepare("SELECT * FROM polls WHERE activity_id=? ORDER BY created_at DESC, id DESC").bind(id).all());
        const out = [];
        for (const r of results) {
          const totals = await pollTotals(env, r.id);
          let myQty = null;
          if (viewer) {
            const mine = await env.DB.prepare(
              "SELECT qty FROM poll_entries WHERE poll_id=? AND user_id=? AND status='active' ORDER BY created_at DESC, id DESC LIMIT 1"
            ).bind(r.id, viewer.userId).first();
            if (mine) myQty = Number(mine.qty) || 1;
          }
          out.push(pollToObj(r, { ...totals, myQty, isCreator: Boolean(viewer && viewer.userId === r.created_by) }));
        }
        // 發起權限（個人狀態，不進公開快取）：管理者，或活動已綁群組且查核為群組成員
        let canCreatePoll = false, viewerIsManager = false, groupCheck = null, myOpenPollCount = 0;
        let memberSource = null;
        const bound = await boundGroupRow(env, id).catch(() => null);
        if (viewer) {
          viewerIsManager = await isManagerUser(env, viewer.userId);
          if (!viewerIsManager) {
            const membership = await activityMembership(env, id, viewer.userId);
            groupCheck = membership.groupCheck;
            memberSource = membership.source;
            canCreatePoll = membership.isMember;
          } else {
            canCreatePoll = true;
          }
          const mine = await env.DB.prepare(
            "SELECT COUNT(*) AS n FROM polls WHERE activity_id=? AND created_by=? AND status='open'"
          ).bind(id, viewer.userId).first();
          myOpenPollCount = Number(mine.n) || 0;
        }
        return json({ polls: out, canCreatePoll, isManager: viewerIsManager,
          groupBound: Boolean(bound), groupCheck, memberSource, myOpenPollCount });
      }

      // 以下全部需驗證身分
      const user = await authenticate(request, env);
      const displayName = user.displayName || s(body.displayName);

      // ===== 個人 =====
      if (method === "GET" && id && seg[3] === "my-status") {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        await expireWaitlist(env, id, user.userId);
        const reg = await env.DB.prepare("SELECT 1 AS x FROM registrations WHERE activity_id=? AND user_id=?")
          .bind(id, user.userId).first();
        const wl = await env.DB.prepare("SELECT status FROM waitlist WHERE activity_id=? AND user_id=?")
          .bind(id, user.userId).first();
        const waitlistStatus = wl ? wl.status : null;
        const joined = Boolean(reg) || waitlistStatus === "joined";
        const capacity = Number(act.capacity) || 0;
        const joinedCount = Number(act.joined) || 0;
        // 查看詳情（點查看報名情形）即自動查核並記錄群組成員資格，
        // 之後提建議/發起調查直接用記錄；查核失敗不擋報名狀態顯示。
        const membership = await activityMembership(env, id, user.userId)
          .catch(() => ({ isMember: false, source: null, groupCheck: "unknown" }));
        const bound = await boundGroupRow(env, id).catch(() => null);
        const seat = await seatStatusForActivity(env, act)
          .catch(() => computeSeat(act, null));
        return json({
          joined, waitlistStatus, capacity, joinedCount,
          occupiedCount: seat.occupied, groupEstimate: seat.estimate,
          registrationState: seat.state, registrationOverride: seat.override,
          groupBound: Boolean(bound), groupCheck: membership.groupCheck,
          memberSource: membership.source, isMember: membership.isMember,
          baselineJoined: Number(act.baseline_joined) || 0,
          registeredCount: Number(act.registered_count) || 0,
          waitlistOpen: s(act.waitlist_status).trim().toLowerCase() !== "closed",
          full: seat.full,
        });
      }
      if (method === "GET" && path === "/api/me/activities") {
        await expireWaitlist(env, null, null);
        const [visits, regs, wls, acts] = await Promise.all([
          env.DB.prepare("SELECT DISTINCT activity_id,action FROM visits WHERE user_id=?").bind(user.userId).all(),
          env.DB.prepare("SELECT activity_id FROM registrations WHERE user_id=?").bind(user.userId).all(),
          env.DB.prepare("SELECT activity_id,status FROM waitlist WHERE user_id=?").bind(user.userId).all(),
          env.DB.prepare("SELECT id,title,date_text,event_date,cover_image FROM activities").all(),
        ]);
        const actMap = Object.fromEntries(acts.results.map((a) => [a.id, a]));
        const seen = new Set(), joinedIds = new Set(), sharedIds = new Set(), wlMap = {};
        for (const v of visits.results) { seen.add(v.activity_id); if (v.action === "joined") joinedIds.add(v.activity_id); if (v.action === "shared") sharedIds.add(v.activity_id); }
        for (const r of regs.results) { joinedIds.add(r.activity_id); seen.add(r.activity_id); }
        for (const w of wls.results) { wlMap[w.activity_id] = w.status; if (w.status === "joined") joinedIds.add(w.activity_id); }
        const today = todayTaipei();
        const result = [];
        for (const aid of new Set([...seen, ...Object.keys(wlMap)])) {
          const act = actMap[aid];
          if (!act) continue;
          const eventDate = s(act.event_date).slice(0, 10);
          result.push({
            activityId: aid, title: s(act.title), date: s(act.date_text), eventDate,
            cover: s(act.cover_image),
            category: joinedIds.has(aid) ? "joined" : wlMap[aid] ? "waitlisted" : sharedIds.has(aid) ? "shared" : "viewed",
            waitlistStatus: wlMap[aid] || null,
            expired: /^\d{4}-\d{2}-\d{2}$/.test(eventDate) && eventDate < today,
          });
        }
        return json(result);
      }
      if (method === "POST" && id && seg[3] === "join") {
        const actBefore = await getActivityRow(env, id);
        if (!actBefore) throw new ApiError(404, "找不到這個活動");
        const existingReg = await env.DB.prepare(
          "SELECT 1 AS x FROM registrations WHERE activity_id=? AND user_id=?")
          .bind(id, user.userId).first();
        if (!existingReg) {
          // 占用車位（含群組搭車推估）達名額自動關報名轉候補；
          // 管理者手動強制開放可覆寫推估造成的自動關。
          const seat = await seatStatusForActivity(env, actBefore)
            .catch(() => computeSeat(actBefore, null));
          if (seat.full) throw new ApiError(409, "活動名額已滿，請改為加入候補名單");
        }
        // 條件式 INSERT 防超賣：capacity=0 不限（GAS 規則）；單一 SQL 原子檢查+寫入
        const ins = await env.DB.prepare(
          `INSERT INTO registrations (activity_id,user_id,display_name,source,created_at)
           SELECT a.id,?,?, 'direct',? FROM activities a
           WHERE a.id=? AND (a.capacity=0 OR COALESCE(a.baseline_joined,0) + (SELECT COUNT(*) FROM registrations r WHERE r.activity_id=a.id) < a.capacity)
           ON CONFLICT(activity_id,user_id) DO NOTHING`
        ).bind(user.userId, displayName, nowIso(), id).run();
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        const groupCheck = await applyRegistrationGroupCheck(env, id, user.userId);
        const inGroup = groupCheck === "member";
        if (ins.meta.changes === 1) {
          await logVisit(env, { activityId: id, userId: user.userId, displayName, action: "joined" });
          ctx.waitUntil(purgeActivityCache(request, id));
          notifyTelegram(ctx, env,
            `🎉 <b>新報名</b>\n活動：${tgEsc(act.title)}${act.date_text ? `\n日期：${tgEsc(act.date_text)}` : ""}` +
            `\n報名者：${tgEsc(displayName || "（未留名）")}` +
            `\n目前人數：${Number(act.joined) || 0}${Number(act.capacity) ? ` / ${Number(act.capacity)}` : ""} 人`,
            "查看活動詳情", liffUrl(env, `page=detail&id=${encodeURIComponent(id)}`));
          return json({ ok: true, already: false, groupUrl: s(act.group_url), inGroup, groupCheck });
        }
        const reg = await env.DB.prepare("SELECT 1 AS x FROM registrations WHERE activity_id=? AND user_id=?")
          .bind(id, user.userId).first();
        if (reg) return json({ ok: true, already: true, groupUrl: s(act.group_url), inGroup, groupCheck });
        throw new ApiError(409, "活動名額已滿，請改為加入候補名單");
      }
      if (method === "POST" && id && seg[3] === "waitlist" && seg.length === 4) {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        await expireWaitlist(env, id, user.userId);
        const reg = await env.DB.prepare("SELECT 1 AS x FROM registrations WHERE activity_id=? AND user_id=?")
          .bind(id, user.userId).first();
        if (reg) return json({ ok: true, already: true, status: "joined" });
        const wl = await env.DB.prepare("SELECT status FROM waitlist WHERE activity_id=? AND user_id=?")
          .bind(id, user.userId).first();
        if (wl && ["waiting", "notified", "joined"].includes(wl.status)) {
          return json({ ok: true, already: true, status: wl.status });
        }
        if (wl) { // expired/cancelled 可重新排（修法，待確認）
          await env.DB.prepare(
            "UPDATE waitlist SET status='waiting',display_name=?,created_at=?,notified_at=NULL,responded_at=NULL WHERE activity_id=? AND user_id=?"
          ).bind(displayName, nowIso(), id, user.userId).run();
        } else {
          await env.DB.prepare(
            "INSERT INTO waitlist (activity_id,user_id,display_name,status,created_at) VALUES (?,?,?,'waiting',?)"
          ).bind(id, user.userId, displayName, nowIso()).run();
        }
        await logVisit(env, { activityId: id, userId: user.userId, displayName, action: "waitlisted" });
        return json({ ok: true, already: false, status: "waiting" });
      }
      if (method === "POST" && id && seg[3] === "waitlist" && seg[4] === "confirm") {
        const decision = body.decision === "cancel" ? "cancel" : "join";
        await expireWaitlist(env, id, user.userId);
        const wl = await env.DB.prepare("SELECT status FROM waitlist WHERE activity_id=? AND user_id=?")
          .bind(id, user.userId).first();
        if (!wl) throw new ApiError(404, "找不到候補紀錄，請先加入候補名單");
        if (wl.status === "expired") throw new ApiError(410, "此次通知已逾24小時，名額可能已釋出給其他人，請聯繫主辦人");
        if (wl.status === "joined" || wl.status === "cancelled") throw new ApiError(409, "您已經回覆過了");
        if (wl.status !== "notified") throw new ApiError(409, "尚未收到遞補通知，無法確認加入"); // 修法，待確認
        if (decision === "cancel") {
          await env.DB.prepare("UPDATE waitlist SET status='cancelled',responded_at=? WHERE activity_id=? AND user_id=? AND status='notified'")
            .bind(nowIso(), id, user.userId).run();
          await logVisit(env, { activityId: id, userId: user.userId, displayName, action: "waitlist_confirmed_cancel" });
          return json({ ok: true, groupUrl: null });
        }
        // 確認當下重查名額（修法，待確認）：條件式 INSERT，滿了不改候補狀態
        const ins = await env.DB.prepare(
          `INSERT INTO registrations (activity_id,user_id,display_name,source,created_at)
           SELECT a.id,?,?, 'waitlist',? FROM activities a
           WHERE a.id=? AND (a.capacity=0 OR COALESCE(a.baseline_joined,0) + (SELECT COUNT(*) FROM registrations r WHERE r.activity_id=a.id) < a.capacity)
           ON CONFLICT(activity_id,user_id) DO NOTHING`
        ).bind(user.userId, displayName, nowIso(), id).run();
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        if (ins.meta.changes !== 1) {
          const reg = await env.DB.prepare("SELECT 1 AS x FROM registrations WHERE activity_id=? AND user_id=?")
            .bind(id, user.userId).first();
          if (!reg) throw new ApiError(409, "名額已滿，請聯繫主辦人");
        }
        await env.DB.prepare("UPDATE waitlist SET status='joined',responded_at=? WHERE activity_id=? AND user_id=?")
          .bind(nowIso(), id, user.userId).run();
        const groupCheck = await applyRegistrationGroupCheck(env, id, user.userId);
        await logVisit(env, { activityId: id, userId: user.userId, displayName, action: "waitlist_confirmed_join" });
        ctx.waitUntil(purgeActivityCache(request, id));
        if (ins.meta.changes === 1) {
          notifyTelegram(ctx, env,
            `🎉 <b>候補遞補報名</b>\n活動：${tgEsc(act.title)}${act.date_text ? `\n日期：${tgEsc(act.date_text)}` : ""}` +
            `\n報名者：${tgEsc(displayName || "（未留名）")}` +
            `\n目前人數：${Number(act.joined) || 0}${Number(act.capacity) ? ` / ${Number(act.capacity)}` : ""} 人`,
            "查看活動詳情", liffUrl(env, `page=detail&id=${encodeURIComponent(id)}`));
        }
        return json({ ok: true, groupUrl: s(act.group_url), inGroup: groupCheck === "member", groupCheck });
      }
      if (id && seg[3] === "payment" && (method === "GET" || method === "PUT")) {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        if (method === "PUT") {
          if (!body.method) throw new ApiError(400, "缺少必要欄位");
          // v162 登記改後 5 碼：欄位仍存 payments.last4（舊 4 碼資料照原值顯示），
          // 新送出 transfer 必須 5 位數字；body.last5 優先、last4 相容舊前端。
          const last5 = s(body.last5 !== undefined ? body.last5 : body.last4).trim();
          if (s(body.method) === "transfer" && !/^\d{5}$/.test(last5)) {
            throw new ApiError(400, "請輸入正確的銀行帳號後 5 碼（5 位數字）");
          }
          const existing = await env.DB.prepare("SELECT 1 AS x FROM payments WHERE activity_id=? AND user_id=?")
            .bind(id, user.userId).first();
          await env.DB.prepare(
            `INSERT INTO payments (activity_id,user_id,display_name,method,last4,created_at,updated_at)
             VALUES (?,?,?,?,?,?,?)
             ON CONFLICT(activity_id,user_id) DO UPDATE SET display_name=excluded.display_name,
               method=excluded.method,last4=excluded.last4,updated_at=excluded.updated_at`
          ).bind(id, user.userId, displayName, s(body.method),
            s(body.method) === "transfer" ? last5 : "", nowIso(), nowIso()).run();
          return json({ ok: true, already: Boolean(existing) });
        }
        const p = await env.DB.prepare("SELECT * FROM payments WHERE activity_id=? AND user_id=?")
          .bind(id, user.userId).first();
        return json({
          ok: true,
          payment: p ? {
            activityId: p.activity_id, userId: p.user_id, displayName: s(p.display_name),
            method: p.method, last4: s(p.last4), last5: s(p.last4),
            createdAt: formatTaipei(p.created_at), updatedAt: formatTaipei(p.updated_at),
          } : null,
          bankInfo: s(act.bank_info), groupUrl: s(act.group_url),
          bankCode: s(act.bank_code), bankName: s(act.bank_name), bankAccount: s(act.bank_account), bankHolder: s(act.bank_holder),
        });
      }
      if (method === "POST" && path === "/api/visits") {
        const action = s(body.action || "open");
        if (!["open", "shared", "confirm_open", "day_open", "poll_open"].includes(action)) throw new ApiError(400, "不支援的 action");
        if (!body.activityId) throw new ApiError(400, "缺少 activityId");
        await logVisit(env, {
          activityId: s(body.activityId), userId: user.userId, displayName, action,
          refUserId: s(body.refUserId), refDisplayName: s(body.refDisplayName).slice(0, 100),
        });
        return json({ ok: true });
      }
      if (method === "GET" && path === "/api/me/manager") {
        const row = await env.DB.prepare("SELECT status FROM managers WHERE user_id=?").bind(user.userId).first();
        return json({ status: row ? row.status : null });
      }
      if (method === "POST" && path === "/api/manager/apply") {
        const row = await env.DB.prepare("SELECT status FROM managers WHERE user_id=?").bind(user.userId).first();
        if (row) return json({ ok: true, already: true, status: row.status });
        await env.DB.prepare("INSERT INTO managers (user_id,display_name,status,applied_at) VALUES (?,?, 'pending',?)")
          .bind(user.userId, displayName, nowIso()).run();
        return json({ ok: true, already: false, status: "pending" });
      }


      // ===== 第二期個人：報到／遲到／名單 =====
      if (method === "POST" && id && seg[3] === "checkins") {
        if (!body.roundNumber) throw new ApiError(400, "缺少必要欄位");
        await env.DB.prepare(
          "INSERT INTO checkins (activity_id,round_number,bus_label,user_id,display_name,roster_number,created_at) VALUES (?,?,?,?,?,?,?)"
        ).bind(id, Number(body.roundNumber), s(body.busLabel), user.userId, displayName, s(body.rosterNumber), nowIso()).run();
        return json({ ok: true });
      }
      if (method === "POST" && id && seg[3] === "delays") {
        if (!body.roundNumber) throw new ApiError(400, "缺少必要欄位");
        const delayMinutes = Number(body.delayMinutes) || 0;
        await env.DB.prepare(
          "INSERT INTO checkin_delays (activity_id,round_number,bus_label,user_id,display_name,delay_minutes,roster_number,created_at) VALUES (?,?,?,?,?,?,?,?)"
        ).bind(id, Number(body.roundNumber), s(body.busLabel), user.userId, displayName, delayMinutes, s(body.rosterNumber), nowIso()).run();
        // 晚到推播（notifyDelay 移植）：發起人＋車長（以車長項次報到過的人），失敗不影響回報
        const notified = { sent: [], failed: [] };
        try {
          const round = await getRoundRow(env, id, body.roundNumber);
          const recipients = [];
          if (round && round.created_by) recipients.push({ role:"發起人", userId: round.created_by });
          const rosterRow = await env.DB.prepare("SELECT leader_no,passengers FROM rosters WHERE activity_id=? AND bus_label=?")
            .bind(id, s(body.busLabel)).first();
          let me = null;
          if (rosterRow) {
            const passengers = JSON.parse(rosterRow.passengers || "[]");
            me = body.rosterNumber ? passengers.find((x) => String(x.no) === String(body.rosterNumber)) : null;
            if (rosterRow.leader_no) {
              const leader = await env.DB.prepare(
                `SELECT user_id FROM checkins WHERE activity_id=? AND bus_label=? AND roster_number=?
                 ORDER BY created_at DESC LIMIT 1`
              ).bind(id, s(body.busLabel), String(rosterRow.leader_no)).first();
              if (leader) recipients.push({ role:"車長", userId: leader.user_id });
            }
          }
          const act = await getActivityRow(env, id);
          const who = me ? `項次${me.no} ${me.name}${displayName && displayName !== me.name ? `（LINE：${displayName}）` : ""}`
            : `${body.rosterNumber ? `項次${body.rosterNumber} ` : ""}${displayName || "（未提供名稱）"}`;
          const hhmm = new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Taipei",hour:"2-digit",minute:"2-digit",hour12:false}).format(new Date());
          const text = `🚶 晚到通知\n${act ? `${s(act.date_text)}｜${s(act.title)}\n` : ""}第 ${body.roundNumber} 次報到｜${s(body.busLabel) || "?"} 車\n${who}\n預計晚到約 ${delayMinutes} 分鐘\n回報時間 ${hhmm}`;
          const seen = new Set();
          for (const r of recipients) {
            if (!r.userId || seen.has(r.userId) || r.userId === user.userId) continue;
            seen.add(r.userId);
            const res = await pushText(env, r.userId, text);
            (res.ok ? notified.sent : notified.failed).push(r.role);
          }
        } catch (e) { console.error("晚到通知失敗", e); }
        return json({ ok: true, notified });
      }
      if (method === "GET" && id && seg[3] === "checkins" && seg[4] === "me") {
        const row = await env.DB.prepare(
          `SELECT * FROM checkins WHERE activity_id=? AND round_number=? AND user_id=?
           ORDER BY created_at DESC LIMIT 1`
        ).bind(id, Number(url.searchParams.get("round")), user.userId).first();
        if (!row) return json(null);
        return json({
          activityId: row.activity_id, roundNumber: Number(row.round_number), busLabel: s(row.bus_label),
          userId: row.user_id, displayName: s(row.display_name), rosterNumber: s(row.roster_number),
          createdAt: formatTaipei(row.created_at),
        });
      }
      if (method === "GET" && id && seg[3] === "me" && seg[4] === "roster-number") {
        const bus = url.searchParams.get("bus") || "";
        const row = await env.DB.prepare(
          `SELECT roster_number FROM checkins WHERE activity_id=? AND user_id=? AND roster_number<>''
           ${bus ? "AND bus_label=?" : ""} ORDER BY created_at DESC LIMIT 1`
        ).bind(...(bus ? [id, user.userId, bus] : [id, user.userId])).first();
        return json({ rosterNumber: row ? s(row.roster_number) : null });
      }
      if (method === "GET" && id && seg[3] === "checkin-log") {
        // 取代公開表 checkin-log gviz：需登入、private；只回雜湊代碼不回 userId/名字
        const [cs, ds] = await Promise.all([
          env.DB.prepare("SELECT round_number,bus_label,user_id,roster_number,created_at FROM checkins WHERE activity_id=? ORDER BY created_at").bind(id).all(),
          env.DB.prepare("SELECT round_number,bus_label,user_id,delay_minutes,roster_number,created_at FROM checkin_delays WHERE activity_id=? ORDER BY created_at").bind(id).all(),
        ]);
        const entries = [];
        for (const r of cs.results) entries.push({
          type:"checkin", activityId:id, round:String(r.round_number), bus:s(r.bus_label),
          u: await checkinUserCode(r.user_id), roster:s(r.roster_number), t:new Date(r.created_at).getTime(),
        });
        for (const r of ds.results) entries.push({
          type:"delay", activityId:id, round:String(r.round_number), bus:s(r.bus_label),
          u: await checkinUserCode(r.user_id), delay:Number(r.delay_minutes)||0, roster:s(r.roster_number),
          t:new Date(r.created_at).getTime(),
        });
        entries.sort((a,b)=>a.t-b.t);
        const uFilter = url.searchParams.get("u");
        return json(uFilter ? entries.filter((e)=>e.u===uFilter) : entries);
      }
      if (method === "GET" && id && seg[3] === "rosters") {
        const { results } = await env.DB.prepare("SELECT * FROM rosters WHERE activity_id=?").bind(id).all();
        const out = {};
        for (const r of results) {
          let passengers = [];
          try { passengers = JSON.parse(r.passengers || "[]"); } catch { passengers = []; }
          out[s(r.bus_label)] = {
            bus: s(r.bus_label), title: s(r.title),
            leaderNo: r.leader_no == null ? null : Number(r.leader_no),
            passengers, updatedAt: s(r.updated_at), updatedBy: s(r.updated_by),
          };
        }
        return json(out);
      }


      // ===== 活動調查：名單／參加／取消（需登入，未報名活動也可 +1）=====
      const pollId = seg[1] === "polls" && seg[2] ? Number(seg[2]) : null;
      if (pollId && method === "GET" && seg.length === 3) {
        const poll = await getPollRow(env, pollId);
        if (!poll) throw new ApiError(404, "找不到這個調查");
        const act = await getActivityRow(env, poll.activity_id);
        await ensurePollCommentedAt(env);
        const [{ results: entries }, { results: events }] = await Promise.all([
          env.DB.prepare("SELECT * FROM poll_entries WHERE poll_id=? ORDER BY created_at, id").bind(pollId).all(),
          env.DB.prepare("SELECT * FROM poll_events WHERE poll_id=? ORDER BY created_at, id").bind(pollId).all(),
        ]);
        await refreshUnknownGroupChecks(env, poll.activity_id, entries,
          "UPDATE poll_entries SET group_check=? WHERE poll_id=? AND user_id=?", [pollId])
          .catch(() => {});
        const pollMemberSources = await memberSourceMap(env, poll.activity_id).catch(() => ({}));
        const firstEndedAt = (events.find((e) => e.type === "ended") || {}).created_at || null;
        const cancelledByUser = {};
        for (const e of entries) {
          if (e.status === "cancelled") cancelledByUser[e.user_id] = e;
        }
        let seq = 0;
        const entryObjs = entries.map((e) => {
          const active = e.status === "active";
          const prevCancel = active ? cancelledByUser[e.user_id] : null;
          return {
            id: Number(e.id), seq: active ? ++seq : null,
            displayName: s(e.display_name), qty: Number(e.qty) || 1,
            noteNames: s(e.note_names), commentedAt: s(e.commented_at), status: e.status,
            choices: (() => { try { return e.choices_json ? JSON.parse(e.choices_json) : null; } catch { return null; } })(),
            isMine: e.user_id === user.userId,
            groupCheck: e.group_check || (Number(e.in_group) === 1 ? "member" : null),
            inGroup: (e.group_check || (Number(e.in_group) === 1 ? "member" : null)) === "member",
            memberSource: pollMemberSources[e.user_id] || null,
            isCreator: e.user_id === poll.created_by,
            afterEnd: Boolean(firstEndedAt && e.created_at > firstEndedAt),
            createdAt: formatTaipei(e.created_at), createdTs: new Date(e.created_at).getTime() || 0,
            cancelledAt: formatTaipei(e.cancelled_at),
            rejoinedFrom: prevCancel && prevCancel.created_at < e.created_at
              ? formatTaipei(prevCancel.cancelled_at || prevCancel.created_at) : null,
          };
        });
        const totals = await pollTotals(env, pollId);
        const pollGroups = parsePollGroups(poll.options_json);
        const optionStats = pollGroups ? pollGroups.map((g) => ({
          name: g.name,
          options: g.options.map((o) => ({ name: o, count: entryObjs
            .filter((e) => e.status === "active" && e.choices && e.choices[g.name] === o)
            .reduce((sum, e) => sum + e.qty, 0) })),
        })) : null;
        const mine = entryObjs.filter((e) => e.isMine && e.status === "active").pop() || null;
        return json({
          poll: pollToObj(poll, { ...totals, optionStats, myChoices: mine ? mine.choices : null, myQty: mine ? mine.qty : null, isCreator: user.userId === poll.created_by, isManager: await isManagerUser(env, user.userId) }),
          activity: act ? { id: act.id, title: s(act.title), date: s(act.date_text), cover: s(act.cover_image) } : null,
          entries: entryObjs,
          events: events.map((e) => ({
            id: Number(e.id), type: e.type,
            total: e.total == null ? null : Number(e.total),
            groups: e.groups == null ? null : Number(e.groups),
            createdAt: formatTaipei(e.created_at), createdTs: new Date(e.created_at).getTime() || 0,
          })),
        });
      }
      if (pollId && method === "POST" && seg[3] === "join") {
        const poll = await getPollRow(env, pollId);
        if (!poll) throw new ApiError(404, "找不到這個調查");
        const qty = Number(body.qty);
        if (!Number.isInteger(qty) || qty < 1 || qty > 4) throw new ApiError(400, "人數請選 +1 到 +4");
        const noteNames = qty >= 2 ? s(body.noteNames).trim().slice(0, 100) : "";
        const choices = normalizePollChoices(parsePollGroups(poll.options_json), body.choices);
        // 真查核：活動綁定群組後打 LINE API 查 userId 是否在群組；
        // 未綁回 null、API 失敗 unknown，都不擋參加
        const groupCheck = await checkActivityGroupMembership(env, poll.activity_id, user.userId)
          .catch(() => "unknown");
        const existing = await env.DB.prepare(
          "SELECT id FROM poll_entries WHERE poll_id=? AND user_id=? AND status='active' ORDER BY created_at DESC, id DESC LIMIT 1"
        ).bind(pollId, user.userId).first();
        const writeCheck = async (entryId) => {
          if (!groupCheck) return;
          try {
            await env.DB.prepare("UPDATE poll_entries SET group_check=? WHERE id=?")
              .bind(groupCheck, entryId).run();
          } catch (err) { if (!groupLogSchemaMissing(err)) throw err; }
          try { // 舊 in_group 欄位若已建，同步維護
            await env.DB.prepare("UPDATE poll_entries SET in_group=? WHERE id=?")
              .bind(groupCheck === "member" ? 1 : 0, entryId).run();
          } catch { /* in_group 未建就略過 */ }
        };
        if (existing) {
          try {
            await env.DB.prepare(choices
              ? "UPDATE poll_entries SET qty=?,note_names=?,display_name=?,choices_json=?,updated_at=? WHERE id=?"
              : "UPDATE poll_entries SET qty=?,note_names=?,display_name=?,updated_at=? WHERE id=?")
              .bind(...(choices ? [qty, noteNames, displayName, JSON.stringify(choices), nowIso(), existing.id]
                                 : [qty, noteNames, displayName, nowIso(), existing.id])).run();
          } catch (err) {
            if (pollOptionsSchemaMissing(err)) throw new ApiError(503, POLL_OPTIONS_503);
            throw err;
          }
          await writeCheck(existing.id);
          return json({ ok: true, updated: true, entryId: Number(existing.id), qty,
            groupCheck, inGroup: groupCheck === "member" });
        }
        let ins;
        try {
          ins = choices
            ? await env.DB.prepare(
                "INSERT INTO poll_entries (poll_id,user_id,display_name,qty,note_names,choices_json,status,created_at,updated_at) VALUES (?,?,?,?,?,?,'active',?,?)"
              ).bind(pollId, user.userId, displayName, qty, noteNames, JSON.stringify(choices), nowIso(), nowIso()).run()
            : await env.DB.prepare(
                "INSERT INTO poll_entries (poll_id,user_id,display_name,qty,note_names,status,created_at,updated_at) VALUES (?,?,?,?,?,'active',?,?)"
              ).bind(pollId, user.userId, displayName, qty, noteNames, nowIso(), nowIso()).run();
        } catch (err) {
          if (pollOptionsSchemaMissing(err)) throw new ApiError(503, POLL_OPTIONS_503);
          throw err;
        }
        await writeCheck(ins.meta.last_row_id);
        return json({ ok: true, updated: false, entryId: Number(ins.meta.last_row_id), qty,
          groupCheck, inGroup: groupCheck === "member" });
      }
      if (pollId && method === "POST" && seg[3] === "cancel") {
        const poll = await getPollRow(env, pollId);
        if (!poll) throw new ApiError(404, "找不到這個調查");
        const res = await env.DB.prepare(
          "UPDATE poll_entries SET status='cancelled',cancelled_at=?,updated_at=? WHERE poll_id=? AND user_id=? AND status='active'"
        ).bind(nowIso(), nowIso(), pollId, user.userId).run();
        if (res.meta.changes < 1) throw new ApiError(409, "目前沒有可取消的參加紀錄");
        return json({ ok: true, cancelledAt: formatTaipei(nowIso()) });
      }


      // ===== 調查回報 JSON 匯入（記事本留言 AI 辨識）：管理者/發起人 =====
      // entries=[{line_name, raw_text, soup, meat, choices, confidence}]
      // 依 line_name 對活動綁 LINE 名單（activity_bus_members）配對：
      // 配到已綁 userId 用該 userId、配到名單未綁用 import:稱呼、配不到用 import:line_name 並回報未配對。
      // confidence=low 不寫入（不要猜），回報 skippedLow。mode=replace 只清先前匯入（note_names 標記），不動本人填的。
      // 份數：同人同鍋合併 quantity、不同鍋拆佔位筆（稱呼+1…）、多次留言全計（退單店家處理）、for_name 為幫報持有人。
      if (pollId && method === "POST" && seg[3] === "import-entries") {
        const poll = await getPollRow(env, pollId);
        if (!poll) throw new ApiError(404, "找不到這個調查");
        if (user.userId !== poll.created_by && !(await isManagerUser(env, user.userId))) {
          throw new ApiError(403, "只有管理者或發起人可匯入回報");
        }
        const groups = parsePollGroups(poll.options_json);
        if (!groups) throw new ApiError(400, "這個調查沒有選項分類，無法匯入回報");
        await ensurePollCommentedAt(env);
        const entries = Array.isArray(body.entries) ? body.entries : [];
        if (!entries.length) throw new ApiError(400, "沒有可匯入的資料");
        if (entries.length > 500) throw new ApiError(400, "一次最多匯入 500 筆");
        const mode = body.mode === "replace" ? "replace" : "append";
        const normName = (v) => s(v).toLowerCase().replace(/[\s　·・.\-_*~～]/g, "")
          .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, "");
        let roster = [];
        try {
          roster = (await env.DB.prepare(
            "SELECT roster_name,line_name,user_id,status FROM activity_bus_members WHERE activity_id=?"
          ).bind(poll.activity_id).all()).results || [];
        } catch (err) { if (!busSchemaMissing(err)) throw err; }
        const byLine = new Map(), byRoster = new Map();
        for (const r of roster) {
          const ln = normName(r.line_name), rn = normName(r.roster_name);
          if (ln) { if (!byLine.has(ln)) byLine.set(ln, []); byLine.get(ln).push(r); }
          if (rn) { if (!byRoster.has(rn)) byRoster.set(rn, []); byRoster.get(rn).push(r); }
        }
        const pickOption = (g, v) => {
          const val = s(v).trim(); if (!val) return null;
          if (g.options.includes(val)) return val;
          const nv = normName(val);
          return g.options.find((o) => normName(o) === nv)
            || g.options.find((o) => nv && (normName(o).includes(nv) || nv.includes(normName(o))))
            || null;
        };
        const soupKeys = ["soup", "湯底", "湯頭", "鍋底"], meatKeys = ["meat", "肉品", "肉類", "主餐"];
        const stmts = [], unmatched = [], skippedLow = [], badChoice = [], addedOptions = [];
        let matched = 0, imported = 0, portions = 0, withCommentedAt = 0;
        // 份數規則（Chuan 定案）：每則留言一筆、同人多次留言全部計入不取最後（退單店家處理）；
        // 同人同鍋物合併 quantity 計份，不同鍋物拆佔位筆（稱呼+1、+2…）；幫報用 for_name 當持有人。
        const holders = new Map(); // baseUserId -> {displayName, matched, rows: Map(sig -> {choices, qty, commentedAts})}
        for (const e of entries) {
          const lineName = s(e && (e.line_name || e.lineName || e.name)).trim().slice(0, 60);
          if (!lineName) continue;
          if (s(e.confidence).toLowerCase() === "low") { skippedLow.push(lineName); continue; }
          const srcChoices = (e.choices && typeof e.choices === "object") ? e.choices : {};
          const choices = {};
          for (const g of groups) {
            let v = srcChoices[g.name];
            if (v == null && /湯|鍋底/.test(g.name)) v = soupKeys.map((k) => e[k]).find((x) => x != null);
            if (v == null && /肉|主餐/.test(g.name)) v = meatKeys.map((k) => e[k]).find((x) => x != null);
            if (v == null || !s(v).trim()) continue; // JSON 沒這分類（如方案）不擋整筆，只匯有資料的分類
            let picked = pickOption(g, v);
            if (!picked) { // 對不到的湯底/肉品自動新增選項，不整筆丟棄
              picked = s(v).trim().slice(0, 50);
              if (g.options.length < 30) { g.options.push(picked); addedOptions.push(g.name + "：" + picked); }
              else { picked = null; }
            }
            if (picked) choices[g.name] = picked;
          }
          if (!Object.keys(choices).length) { badChoice.push(lineName); continue; }
          const forName = s(e.for_name || e.forName || e["幫報對象"]).trim().slice(0, 60);
          const holderName = forName || lineName;
          const hits = byLine.get(normName(holderName)) || byRoster.get(normName(holderName)) || [];
          let userId, displayName, isMatched = false;
          if (hits.length === 1) {
            isMatched = true;
            displayName = s(hits[0].roster_name) || holderName;
            userId = (hits[0].status === "matched" && hits[0].user_id)
              ? hits[0].user_id : "import:" + normName(displayName);
          } else {
            if (!unmatched.includes(holderName)) unmatched.push(holderName);
            displayName = holderName;
            userId = "import:" + normName(holderName);
          }
          const qtyRaw = Number(e.quantity ?? e.qty ?? e["份數"]);
          const qty = Number.isInteger(qtyRaw) ? Math.min(20, Math.max(1, qtyRaw)) : 1;
          if (!holders.has(userId)) holders.set(userId, { displayName, isMatched, rows: new Map() });
          const holder = holders.get(userId);
          const orderNote = extractOrderNote(e);
          const sig = JSON.stringify(choices) + "|" + orderNote;
          if (!holder.rows.has(sig)) holder.rows.set(sig, { choices, qty: 0, commentedAts: [], orderNote });
          const row = holder.rows.get(sig);
          row.qty += qty;
          const commentedAt = s(e.commented_at || e.commentedAt).trim().slice(0, 30);
          if (commentedAt && !row.commentedAts.includes(commentedAt)) row.commentedAts.push(commentedAt);
        }
        for (const [baseUserId, holder] of holders) {
          // 同持有人舊匯入列（本體＋佔位）先刪再插：重匯不重複、其他人不受影響；本人已填的本體列也由記事本回報取代
          stmts.push(env.DB.prepare(
            "DELETE FROM poll_entries WHERE poll_id=? AND status='active' AND (user_id=? OR (note_names='記事本匯入' AND user_id LIKE ?))"
          ).bind(pollId, baseUserId, "import:" + normName(holder.displayName) + "+%"));
          let idx = 0;
          for (const row of holder.rows.values()) {
            const isBase = idx === 0;
            const displayName = isBase ? holder.displayName : holder.displayName + "+" + idx;
            const userId = isBase ? baseUserId : "import:" + normName(holder.displayName) + "+" + idx;
            idx++;
            imported++;
            portions += row.qty;
            if (holder.isMatched) matched++;
            const commentedAt = row.commentedAts.join("、").slice(0, 60);
            if (commentedAt) withCommentedAt++;
            stmts.push(env.DB.prepare(
              `INSERT INTO poll_entries (poll_id,user_id,display_name,qty,note_names,choices_json,commented_at,order_note,status,created_at,updated_at)
               VALUES (?,?,?,?, '記事本匯入',?,?,?,'active',?,?)`
            ).bind(pollId, userId, displayName, row.qty, JSON.stringify(row.choices), commentedAt, row.orderNote || "", nowIso(), nowIso()));
          }
        }
        let cleared = 0;
        try {
          if (mode === "replace" && body.firstBatch !== false) {
            const del = await env.DB.prepare(
              "DELETE FROM poll_entries WHERE poll_id=? AND note_names='記事本匯入'"
            ).bind(pollId).run();
            cleared = Number(del.meta.changes) || 0;
          }
          for (let i = 0; i < stmts.length; i += 50) {
            await env.DB.batch(stmts.slice(i, i + 50));
          }
          if (addedOptions.length) { // 新選項寫回調查，統計/之後填寫都看得到
            await env.DB.prepare("UPDATE polls SET options_json=? WHERE id=?")
              .bind(JSON.stringify(groups), pollId).run();
          }
        } catch (err) {
          if (pollOptionsSchemaMissing(err)) throw new ApiError(503, POLL_OPTIONS_503);
          throw err;
        }
        return json({ ok: true, mode, imported, portions, matched, cleared,
          unmatched, skippedLow, badChoice, addedOptions, withCommentedAt });
      }

      // ===== 群組綁定 / 車長申請（管理者或車長；申請限非管理成員）=====
      // 綁定來源是 webhook 記錄到的群組（bot 進過的群），管理者/車長從清單選。
      if (id && seg[3] === "group-binding" && seg.length === 4 &&
          ["GET", "POST", "DELETE"].includes(method)) {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        const roles = await groupRoles(env, id, user.userId);
        const myApplicationStatus = await myLeaderApplicationStatus(env, id, user.userId);
        let bound = null, groups = [];
        try {
          bound = await env.DB.prepare("SELECT * FROM activity_group_bindings WHERE activity_id=?")
            .bind(id).first();
          if (roles.canManage) {
            const { results } = await env.DB.prepare(
              `SELECT g.*,
                 (SELECT COUNT(*) FROM group_members_seen m WHERE m.group_id=g.group_id) AS member_seen,
                 (SELECT COUNT(*) FROM group_members_seen m WHERE m.group_id=g.group_id AND m.left_at IS NULL) AS member_seen_in_group,
                 (SELECT COUNT(*) FROM group_events e WHERE e.group_id=g.group_id) AS event_count,
                 (SELECT a.title FROM activity_group_bindings b JOIN activities a ON a.id=b.activity_id
                   WHERE b.group_id=g.group_id LIMIT 1) AS bound_activity_title
               FROM group_chats g ORDER BY g.last_seen_at DESC`
            ).all();
            await refreshGroupChatSummaries(env, results).catch(() => {});
            const botCounts = await botCountMap(env).catch(() => ({}));
            groups = results.map((g) => ({
              groupId: g.group_id, groupMasked: maskTailId(g.group_id),
              groupName: s(g.group_name), pictureUrl: s(g.picture_url),
              botCount: botCounts[g.group_id] ?? DEFAULT_BOT_COUNT,
              memberCount: humanMemberCount(g.member_count, botCounts[g.group_id] ?? DEFAULT_BOT_COUNT),
              botPresent: Number(g.bot_present) === 1,
              firstSeenAt: formatTaipei(g.first_seen_at), lastSeenAt: formatTaipei(g.last_seen_at),
              memberSeen: Number(g.member_seen) || 0,
              memberSeenInGroup: Number(g.member_seen_in_group) || 0,
              eventCount: Number(g.event_count) || 0,
              boundActivityTitle: s(g.bound_activity_title),
              isBoundHere: Boolean(bound && bound.group_id === g.group_id),
            }));
          }
        } catch (err) {
          if (groupLogSchemaMissing(err)) {
            throw new ApiError(503, GROUP_BIND_503, { ...roles, myApplicationStatus });
          }
          throw err;
        }
        const boundGroup = bound ? groups.find((g) => g.groupId === bound.group_id) : null;
        const boundInfo = bound ? {
          bound: true, state: "bound", boundGroupMasked: maskTailId(bound.group_id),
          boundGroupName: boundGroup ? boundGroup.groupName : "",
          boundBotCount: boundGroup ? boundGroup.botCount : DEFAULT_BOT_COUNT,
          boundMemberCount: boundGroup ? boundGroup.memberCount : null,
          boundAt: formatTaipei(bound.bound_at),
        } : { bound: false, state: "unbound", boundGroupMasked: "", boundGroupName: "",
              boundMemberCount: null, boundAt: "" };
        if (method === "GET") {
          return json({ ok: true, ...boundInfo, groups, ...roles, myApplicationStatus });
        }
        if (!roles.canManage) throw new ApiError(403, "只有管理者或本活動車長可以綁定/解除群組", { ...roles, myApplicationStatus });
        if (method === "DELETE") {
          await env.DB.prepare("DELETE FROM activity_group_bindings WHERE activity_id=?").bind(id).run();
          await clearActivityMemberChecks(env, id);
          return json({ ok: true, bound: false, state: "unbound", ...roles, myApplicationStatus });
        }
        const groupId = cleanGroupId(body.groupId);
        if (!groupId) throw new ApiError(400, "請從已記錄的群組清單選擇要綁定的群組（bot 需先被拉進該群組）");
        const known = await env.DB.prepare("SELECT group_id FROM group_chats WHERE group_id=?")
          .bind(groupId).first();
        if (!known) throw new ApiError(400, "這個群組還沒有記錄，請先把官方帳號拉進群組並在群組發一則訊息");
        if (bound && bound.group_id === groupId) {
          const tgTopic = await ensureActivityTgTopic(env, act).catch(() => null);
          const discord = await ensureDiscordActivity(env, act).catch(() => null);
          return json({ ok: true, ...boundInfo, already: true,
            tgTopic: tgTopic ? { name: tgTopic.topic_name, threadId: tgTopic.thread_id } : null,
            discord: discord ? { channelId: discord.channel_id, managerChannelId: discord.manager_channel_id } : null,
            ...roles, myApplicationStatus });
        }
        if (bound && body.confirmReplace !== true) {
          throw new ApiError(409, "這個活動已綁定另一個群組，確定要改綁嗎？",
            { ...boundInfo, ...roles, myApplicationStatus });
        }
        await env.DB.prepare(
          `INSERT INTO activity_group_bindings (activity_id,group_id,bound_by,bound_at) VALUES (?,?,?,?)
           ON CONFLICT(activity_id) DO UPDATE SET group_id=excluded.group_id,
             bound_by=excluded.bound_by,bound_at=excluded.bound_at`
        ).bind(id, groupId, user.userId, nowIso()).run();
        await clearActivityMemberChecks(env, id);
        // 綁定新活動群組 → TG 自動建話題；Discord 自動建活動/管理頻道+身分組
        const tgTopic = await ensureActivityTgTopic(env, act).catch(() => null);
        const discord = await ensureDiscordActivity(env, act).catch(() => null);
        return json({ ok: true, bound: true, state: "bound",
          boundGroupMasked: maskTailId(groupId), replaced: Boolean(bound),
          tgTopic: tgTopic ? { name: tgTopic.topic_name, threadId: tgTopic.thread_id } : null,
          discord: discord ? { channelId: discord.channel_id, managerChannelId: discord.manager_channel_id } : null,
          ...roles, myApplicationStatus });
      }
      // ===== 分享 token：發行（分享前）／點擊記錄（點開時）／撤銷 =====
      if (method === "POST" && path === "/api/share-tokens") {
        const activityId = s(body.activityId).trim();
        const purpose = s(body.purpose).trim();
        if (!activityId || !(["activity_detail", "poll", "poll_manage"].includes(purpose) || /^itinerary_day_\d{1,2}$/.test(purpose))) {
          throw new ApiError(400, "缺少 activityId 或 purpose 不正確");
        }
        const act = await getActivityRow(env, activityId);
        if (!act) throw new ApiError(404, "找不到這個活動");
        let pollId = null;
        if (purpose === "poll" || purpose === "poll_manage") {
          pollId = Number(body.pollId) || null;
          const poll = pollId ? await getPollRow(env, pollId) : null;
          if (!poll || poll.activity_id !== activityId) throw new ApiError(404, "找不到這個調查");
        }
        // 只有管理者/已核准車長分享才帶 token（點卡綁定成員）；非管理者分享不帶 token，
        // 卡片照常分享、點開不綁定。調查「管理」按鈕同理：非管理者分享無 token，
        // 點管理仍走車長申請流程（頁面本身判定身分，不靠 token）。
        const roles = await groupRoles(env, activityId, user.userId);
        if (!roles.canManage) {
          return json({ ok: true, token: null, managerShare: false });
        }
        const storedPurpose = purpose === "activity_detail" ? "manager_share"
          : `manager_share_${purpose}`;
        const expiresAt = managerShareExpiry(act);
        const token = await issueShareToken(env, {
          activityId, pollId, purpose: storedPurpose,
          createdBy: user.userId, createdByName: displayName, expiresAt,
        });
        return json({ ok: true, token, managerShare: true, expiresAt, schemaMissing: !token });
      }
      if (method === "POST" && path === "/api/share-tokens/click") {
        const token = s(body.token).trim();
        if (!/^[0-9a-f]{32}$/.test(token)) throw new ApiError(400, "token 格式不正確");
        let row = null;
        try {
          row = await env.DB.prepare("SELECT * FROM share_tokens WHERE token=?").bind(token).first();
        } catch (err) {
          if (groupLogSchemaMissing(err)) throw new ApiError(503, GROUP_LOG_503);
          throw err;
        }
        if (!row) throw new ApiError(404, "找不到這個分享連結");
        if (row.revoked_at) throw new ApiError(410, "這個分享連結已被撤銷");
        if (row.expires_at && Date.parse(row.expires_at) < Date.now()) {
          throw new ApiError(410, "這個分享連結已過期（活動已結束），點擊不再綁定成員");
        }
        const contextType = ["group", "room", "utou", "external", "none"].includes(s(body.contextType))
          ? s(body.contextType) : "none";
        await env.DB.prepare(
          "INSERT INTO share_token_clicks (token,activity_id,poll_id,purpose,user_id,display_name,context_type,clicked_at) VALUES (?,?,?,?,?,?,?,?)"
        ).bind(token, row.activity_id, row.poll_id, row.purpose, user.userId, displayName,
          contextType, nowIso()).run();
        // 管理者分享卡：點開即把點擊者綁為活動成員（重複點不重複綁）
        let bound = false;
        if (String(row.purpose).startsWith("manager_share")) {
          bound = await bindActivityMember(env, row.activity_id, user.userId, displayName, token);
        }
        return json({ ok: true, activityId: row.activity_id, pollId: row.poll_id,
          purpose: row.purpose, contextType, bound,
          memberSource: bound ? "token_click" : null });
      }
      if (method === "DELETE" && seg[1] === "share-tokens" && seg[2] && seg.length === 3) {
        const token = decodeURIComponent(seg[2]);
        let row = null;
        try {
          row = await env.DB.prepare("SELECT * FROM share_tokens WHERE token=?").bind(token).first();
        } catch (err) {
          if (groupLogSchemaMissing(err)) throw new ApiError(503, GROUP_LOG_503);
          throw err;
        }
        if (!row) throw new ApiError(404, "找不到這個分享連結");
        if (row.created_by !== user.userId && !(await isManagerUser(env, user.userId))) {
          throw new ApiError(403, "只有發行者或管理者可以撤銷這個分享連結");
        }
        await env.DB.prepare("UPDATE share_tokens SET revoked_at=? WHERE token=? AND revoked_at IS NULL")
          .bind(nowIso(), token).run();
        return json({ ok: true, revoked: true });
      }
      // 管理者移除點卡綁定成員（移除後該員失去 token 綁定資格，群組查核不受影響）
      if (method === "DELETE" && id && seg[3] === "members" && seg[4] && seg.length === 5) {
        if (!(await isManagerUser(env, user.userId))) {
          throw new ApiError(403, "只有管理者可以移除綁定成員");
        }
        try {
          const res = await env.DB.prepare(
            "DELETE FROM activity_members WHERE activity_id=? AND user_id=?"
          ).bind(id, decodeURIComponent(seg[4])).run();
          if (res.meta.changes !== 1) throw new ApiError(404, "找不到這位綁定成員");
        } catch (err) {
          if (groupLogSchemaMissing(err)) throw new ApiError(503, GROUP_LOG_503);
          throw err;
        }
        return json({ ok: true, removed: true });
      }
      if (method === "GET" && id && seg[3] === "checkin-gate" && seg.length === 4) {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        const roles = await groupRoles(env, id, user.userId);
        const myApplicationStatus = await myLeaderApplicationStatus(env, id, user.userId);
        return json({ ok: true, ...roles, myApplicationStatus });
      }

      if (method === "POST" && id && seg[3] === "discord-code" && seg.length === 4) {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        const roles = await groupRoles(env, id, user.userId);
        const membership = roles.canManage ? { isMember: true }
          : await activityMembership(env, id, user.userId);
        const registered = await env.DB.prepare(
          "SELECT 1 AS x FROM registrations WHERE activity_id=? AND user_id=? LIMIT 1")
          .bind(id, user.userId).first().catch(() => null);
        if (!roles.canManage && !membership.isMember && !registered) {
          throw new ApiError(403, "只有本活動群組成員/已報名者可以取得 Discord 代碼");
        }
        const dc = await ensureDiscordActivity(env, act).catch(() => null);
        if (!dc) throw new ApiError(503, DISCORD_503);
        const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
        const bytes = crypto.getRandomValues(new Uint8Array(8));
        const code = [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
        const tokenBytes = crypto.getRandomValues(new Uint8Array(24));
        const joinToken = [...tokenBytes].map((b) => alphabet[b % alphabet.length]).join("");
        const expiresAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
        try {
          await env.DB.batch([
            env.DB.prepare("UPDATE discord_bind_codes SET used_at=? WHERE activity_id=? AND line_user_id=? AND used_at IS NULL")
              .bind(nowIso(), id, user.userId),
            env.DB.prepare(`INSERT INTO discord_bind_codes
              (code,activity_id,line_user_id,display_name,expires_at,created_at) VALUES (?,?,?,?,?,?)`)
              .bind(code, id, user.userId, displayName, expiresAt, nowIso()),
            env.DB.prepare(`INSERT INTO discord_bind_codes
              (code,activity_id,line_user_id,display_name,expires_at,created_at) VALUES (?,?,?,?,?,?)`)
              .bind(joinToken, id, user.userId, displayName, expiresAt, nowIso()),
          ]);
        } catch (err) {
          if (/no such table/.test(String(err && err.message || err))) throw new ApiError(503, DISCORD_503);
          throw err;
        }
        const cfg = discordConfig(env);
        return json({ ok: true, code, expiresAt: formatTaipei(expiresAt),
          joinUrl: cfg.oauthReady ? `${url.origin}/api/discord/join?state=${joinToken}` : "",
          instruction: "加入 Discord 伺服器後，在任一頻道輸入 /加入活動 代碼" });
      }
      if (method === "POST" && path === "/api/admin/discord-setup") {
        if (!(await isManagerUser(env, user.userId))) throw new ApiError(403, "只有管理者可以設定 Discord");
        const cfg = discordConfig(env);
        if (!cfg.ready) throw new ApiError(503, "Discord secrets 未齊（DISCORD_BOT_TOKEN / DISCORD_GUILD_ID / DISCORD_ACTIVITY_CATEGORY_ID）");
        try {
          const cmd = await registerDiscordCommand(env);
          const diagnostics = await discordDiagnostics(env);
          const { results } = await env.DB.prepare(
            `SELECT a.* FROM activity_group_bindings b JOIN activities a ON a.id=b.activity_id`).all();
          const built = [];
          for (const act of results) {
            const r = await ensureDiscordActivityDetailed(env, act);
            built.push({ activityId: act.id, title: s(act.title), ok: Boolean(r.row),
              step: r.step, error: r.error || "", hint: r.hint || "",
              channelId: r.row ? r.row.channel_id : null,
              managerChannelId: r.row ? r.row.manager_channel_id : null });
          }
          return json({ ok: true, command: cmd.name, built, diagnostics,
            oauthReady: cfg.oauthReady,
            oauthRedirectUri: `${url.origin}/api/discord/oauth/callback`,
            interactionsUrl: `${url.origin}/api/discord/interactions` });
        } catch (e) { throw new ApiError(502, "Discord 設定失敗：" + String(e && e.message || e).slice(0, 200)); }
      }
      if (method === "POST" && id && seg[3] === "leader-application" && seg.length === 4) {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        const roles = await groupRoles(env, id, user.userId);
        if (roles.canManage) {
          return json({ ok: true, already: true, status: "approved", ...roles });
        }
        let existing = null;
        try {
          existing = await env.DB.prepare(
            "SELECT status FROM leader_applications WHERE activity_id=? AND user_id=?"
          ).bind(id, user.userId).first();
        } catch (err) {
          if (groupSchemaMissing(err)) throw new ApiError(503, GROUP_BIND_503, { ...roles });
          throw err;
        }
        if (existing && existing.status === "pending") {
          throw new ApiError(409, "你已申請為本次活動車長，待管理者審核", { status: "pending", ...roles });
        }
        if (existing && existing.status === "approved") {
          return json({ ok: true, already: true, status: "approved", ...roles });
        }
        // 無紀錄或曾被拒絕：建立/重送 pending
        await env.DB.prepare(
          `INSERT INTO leader_applications (activity_id,user_id,display_name,status,created_at)
           VALUES (?,?,?,'pending',?)
           ON CONFLICT(activity_id,user_id) DO UPDATE SET
             display_name=excluded.display_name,status='pending',
             created_at=excluded.created_at,decided_at=NULL,decided_by=NULL`
        ).bind(id, user.userId, displayName, nowIso()).run();
        return json({ ok: true, status: "pending", ...roles });
      }
      if (id && seg[3] === "leader-applications" && seg.length === 4 &&
          ["GET", "PATCH"].includes(method)) {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        if (!(await isManagerUser(env, user.userId))) {
          throw new ApiError(403, "只有管理者可以審核車長申請");
        }
        try {
          if (method === "GET") {
            const { results } = await env.DB.prepare(
              "SELECT user_id,display_name,status,created_at FROM leader_applications WHERE activity_id=? AND status='pending' ORDER BY created_at"
            ).bind(id).all();
            return json(results.map((r) => ({
              userId: r.user_id, displayName: s(r.display_name), status: r.status,
              createdAt: formatTaipei(r.created_at),
            })));
          }
          const target = s(body.userId).trim();
          const decision = body.decision === "approved" ? "approved"
            : body.decision === "rejected" ? "rejected" : "";
          if (!target || !decision) throw new ApiError(400, "缺少申請人或審核結果");
          const res = await env.DB.prepare(
            "UPDATE leader_applications SET status=?,decided_at=?,decided_by=? WHERE activity_id=? AND user_id=? AND status='pending'"
          ).bind(decision, nowIso(), user.userId, id, target).run();
          if (res.meta.changes !== 1) throw new ApiError(409, "這筆申請已審核或不存在");
          return json({ ok: true, userId: target, status: decision });
        } catch (err) {
          if (groupSchemaMissing(err)) throw new ApiError(503, GROUP_BIND_503);
          throw err;
        }
      }


      // ===== 行程群友建議＋讚 =====
      if (id && seg[3] === "day-suggestions" && seg.length === 4 && ["GET", "POST"].includes(method)) {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        const viewerIsManager = await isManagerUser(env, user.userId);
        if (method === "GET") {
          const day = Number(url.searchParams.get("day")) || 1;
          // 開當日行程頁即自動查核並記錄群組成員資格（建議表未建也先記錄）
          const bound = await boundGroupRow(env, id).catch(() => null);
          let groupCheck = null, memberSource = null, isMember = false;
          if (!viewerIsManager) {
            const membership = await activityMembership(env, id, user.userId);
            groupCheck = membership.groupCheck;
            memberSource = membership.source;
            isMember = membership.isMember;
          }
          const { results } = await suggestionQuery(() => env.DB.prepare(
            `SELECT s.*,
               (SELECT COUNT(*) FROM itinerary_suggestion_hearts h WHERE h.suggestion_id=s.id) AS like_count,
               EXISTS(SELECT 1 FROM itinerary_suggestion_hearts h WHERE h.suggestion_id=s.id AND h.user_id=?) AS liked
             FROM itinerary_suggestions s WHERE s.activity_id=? AND s.day_number=?
             ORDER BY like_count DESC, s.created_at, s.id`
          ).bind(user.userId, id, day).all());
          const visible = results.filter((r) =>
            r.status === "approved" || viewerIsManager || r.created_by === user.userId);
          return json({
            dayNumber: day,
            suggestions: visible.map((r) => ({
              ...suggestionToObj(r, r.like_count, Number(r.liked) === 1),
              isMine: r.created_by === user.userId,
            })),
            isManager: viewerIsManager,
            canSuggest: viewerIsManager || isMember,
            groupBound: Boolean(bound), groupCheck, memberSource,
            canLike: await isRegistered(env, id, user.userId),
          });
        }
        // POST 提建議：群組成員或點管理者分享卡綁定成員（管理者亦可）
        if (!viewerIsManager) {
          const membership = await activityMembership(env, id, user.userId);
          if (!membership.isMember) {
            throw new ApiError(403, membership.groupCheck === null
              ? "只有管理者或點管理者分享卡綁定的成員可以提建議"
              : "只有已確認的群組成員或點卡綁定成員可以提建議");
          }
        }
        const day = Number(body.dayNumber);
        const category = s(body.category).trim();
        const name = s(body.name).trim().slice(0, 100);
        if (!Number.isInteger(day) || day < 1 || day > 10) throw new ApiError(400, "天數不正確");
        if (!SUGGESTION_CATEGORIES.includes(category)) throw new ApiError(400, "分類不正確");
        if (!name) throw new ApiError(400, "請輸入名稱");
        const links = normalizePollLinks({ linkUrls: body.links });
        const status = category === "stay" && !viewerIsManager ? "pending" : "approved";
        const res = await suggestionQuery(() => env.DB.prepare(
          `INSERT INTO itinerary_suggestions
           (activity_id,day_number,category,name,links_json,status,created_by,created_by_name,created_at)
           VALUES (?,?,?,?,?,?,?,?,?)`
        ).bind(id, day, category, name, JSON.stringify(links), status,
          user.userId, displayName, nowIso()).run());
        notifyTelegram(ctx, env,
          `💡 <b>新地點建議</b>${status === "pending" ? "（住宿待審核）" : ""}` +
          `\n活動：${tgEsc(act.title)}\n第 ${day} 天・${SUGGESTION_CATEGORY_LABEL[category] || category}` +
          `\n名稱：${tgEsc(name)}\n提供者：${tgEsc(displayName || "（未留名）")}` +
          (links.length ? `\n連結：\n${links.map((u) => tgEsc(u)).join("\n")}` : ""),
          "查看當日行程",
          liffUrl(env, `page=day&id=${encodeURIComponent(id)}&day=${day}&tab=${category}`));
        return json({ ok: true, suggestionId: res.meta.last_row_id, status });
      }
      if (seg[1] === "suggestions" && seg[2] && seg.length >= 3) {
        const sid = Number(seg[2]);
        const row = await suggestionQuery(() =>
          env.DB.prepare("SELECT * FROM itinerary_suggestions WHERE id=?").bind(sid).first());
        if (!row) throw new ApiError(404, "找不到這筆建議");
        const viewerIsManager = await isManagerUser(env, user.userId);
        const isMine = row.created_by === user.userId;
        if (method === "POST" && seg[3] === "like" && seg.length === 4) {
          if (!(await isRegistered(env, row.activity_id, user.userId))) {
            throw new ApiError(403, "只有已報名成功的參加者可以按讚");
          }
          const existing = await env.DB.prepare(
            "SELECT id FROM itinerary_suggestion_hearts WHERE suggestion_id=? AND user_id=?"
          ).bind(sid, user.userId).first();
          if (existing) {
            await env.DB.prepare("DELETE FROM itinerary_suggestion_hearts WHERE id=?").bind(existing.id).run();
          } else {
            await env.DB.prepare(
              "INSERT OR IGNORE INTO itinerary_suggestion_hearts (suggestion_id,user_id,created_at) VALUES (?,?,?)"
            ).bind(sid, user.userId, nowIso()).run();
          }
          const cnt = await env.DB.prepare(
            "SELECT COUNT(*) AS n FROM itinerary_suggestion_hearts WHERE suggestion_id=?"
          ).bind(sid).first();
          return json({ ok: true, liked: !existing, likeCount: Number(cnt.n) || 0 });
        }
        if (method === "PATCH" && seg.length === 3) {
          if (!viewerIsManager && !isMine) throw new ApiError(403, "只有提議者或管理者可以修改");
          const sets = [], vals = [];
          if (body.name !== undefined && s(body.name).trim()) { sets.push("name=?"); vals.push(s(body.name).trim().slice(0, 100)); }
          if (body.links !== undefined) { sets.push("links_json=?"); vals.push(JSON.stringify(normalizePollLinks({ linkUrls: body.links }))); }
          if (viewerIsManager && body.category !== undefined) {
            if (!SUGGESTION_CATEGORIES.includes(s(body.category))) throw new ApiError(400, "分類不正確");
            sets.push("category=?"); vals.push(s(body.category));
            // 改成住宿且原本未核准維持待審；改離住宿直接公開
            if (s(body.category) !== "stay" && row.status === "pending") sets.push("status='approved'");
          }
          if (viewerIsManager && body.managerNote !== undefined) {
            sets.push("manager_memo=?"); vals.push(s(body.managerNote).trim().slice(0, 200));
          }
          if (viewerIsManager && body.approve === true) {
            sets.push("status='approved'", "approved_by=?", "approved_at=?");
            vals.push(user.userId, nowIso());
          }
          if (!sets.length) throw new ApiError(400, "沒有要修改的內容");
          await env.DB.prepare(`UPDATE itinerary_suggestions SET ${sets.join(",")} WHERE id=?`)
            .bind(...vals, sid).run();
          return json({ ok: true });
        }
        if (method === "DELETE" && seg.length === 3) {
          if (!viewerIsManager && !isMine) throw new ApiError(403, "只有提議者或管理者可以刪除");
          await env.DB.batch([
            env.DB.prepare("DELETE FROM itinerary_suggestion_hearts WHERE suggestion_id=?").bind(sid),
            env.DB.prepare("DELETE FROM itinerary_suggestions WHERE id=?").bind(sid),
          ]);
          return json({ ok: true });
        }
      }

      // ===== 活動調查：發起／修改／改狀態／刪除 =====
      // 發起：管理者，或活動已綁群組且查核為群組成員（非管理者同時進行中上限 1 個）；
      // 修改/改狀態/刪除：發起人自己的，或管理者（可刪任何調查）。
      if (method === "POST" && id && seg[3] === "polls" && seg.length === 4) {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        const creatorIsManager = await isManagerUser(env, user.userId);
        if (!creatorIsManager) {
          const membership = await activityMembership(env, id, user.userId);
          if (!membership.isMember) {
            throw new ApiError(403, membership.groupCheck === null
              ? "只有管理者或點管理者分享卡綁定的成員可以發起調查"
              : "只有管理者、本活動群組成員或點卡綁定成員可以發起調查");
          }
          const mine = await pollQuery(() => env.DB.prepare(
            "SELECT COUNT(*) AS n FROM polls WHERE activity_id=? AND created_by=? AND status='open'"
          ).bind(id, user.userId).first());
          if ((Number(mine.n) || 0) >= 1) {
            throw new ApiError(409, "你已有一個進行中的調查，請先結束舊的調查再發起新的");
          }
        }
        const title = s(body.title).trim().slice(0, 100);
        if (!title) throw new ApiError(400, "請輸入調查標題");
        const linkUrls = normalizePollLinks(body);
        const binding = await normalizePollBinding(env, id, body.binding);
        await assertPollPlaceFree(env, id, binding, 0);
        const groups = normalizePollGroups(body.groups);
        const cols = ["activity_id", "title", "link_url", "status", "created_by", "created_by_name", "created_at"];
        const vals = [id, title, JSON.stringify(linkUrls), "open", user.userId, displayName, nowIso()];
        if (binding) { cols.push("day_number", "place_name", "suggestion_id");
          vals.push(binding.dayNumber, binding.placeName, binding.suggestionId); }
        if (groups) { cols.push("options_json"); vals.push(JSON.stringify(groups)); }
        let ins;
        try {
          ins = await pollQuery(() => env.DB.prepare(
            `INSERT INTO polls (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`
          ).bind(...vals).run());
        } catch (err) {
          if (pollOptionsSchemaMissing(err)) throw new ApiError(503, POLL_OPTIONS_503);
          if (pollPlaceSchemaMissing(err)) throw new ApiError(503, POLL_PLACE_503);
          throw err;
        }
        return json({ ok: true, pollId: Number(ins.meta.last_row_id), binding, groups });
      }
      if (pollId && method === "PATCH" && seg.length === 3) {
        const poll = await getPollRow(env, pollId);
        if (!poll) throw new ApiError(404, "找不到這個調查");
        if (poll.created_by !== user.userId && !(await isManagerUser(env, user.userId))) {
          throw new ApiError(403, "只有發起人或管理者可以修改這個調查");
        }
        const title = s(body.title).trim().slice(0, 100);
        if (!title) throw new ApiError(400, "請輸入調查標題");
        const linkUrls = normalizePollLinks(body);
        const sets = ["title=?", "link_url=?"];
        const vals = [title, JSON.stringify(linkUrls)];
        let binding;
        if (Object.prototype.hasOwnProperty.call(body, "binding")) {
          binding = await normalizePollBinding(env, poll.activity_id, body.binding);
          if (poll.status === "open") await assertPollPlaceFree(env, poll.activity_id, binding, pollId);
          sets.push("day_number=?", "place_name=?", "suggestion_id=?");
          vals.push(binding ? binding.dayNumber : null, binding ? binding.placeName : null,
            binding ? binding.suggestionId : null);
        }
        let groups;
        if (Object.prototype.hasOwnProperty.call(body, "groups")) {
          groups = normalizePollGroups(body.groups);
          sets.push("options_json=?");
          vals.push(groups ? JSON.stringify(groups) : null);
        }
        try {
          await pollQuery(() => env.DB.prepare(`UPDATE polls SET ${sets.join(",")} WHERE id=?`)
            .bind(...vals, pollId).run());
        } catch (err) {
          if (pollOptionsSchemaMissing(err)) throw new ApiError(503, POLL_OPTIONS_503);
          if (pollPlaceSchemaMissing(err)) {
            if (binding) throw new ApiError(503, POLL_PLACE_503);
            // 未跑 SQL 本來就沒有綁定，解除綁定退回不含綁定欄位的更新
            const keep = sets.map((x, i) => [x, vals[i]])
              .filter(([x]) => !/day_number|place_name|suggestion_id/.test(x));
            await pollQuery(() => env.DB.prepare(
              `UPDATE polls SET ${keep.map(([x]) => x).join(",")} WHERE id=?`)
              .bind(...keep.map(([, v]) => v), pollId).run());
          } else throw err;
        }
        return json({ ok: true, pollId, title, linkUrls, binding, groups });
      }
      if (pollId && method === "PATCH" && seg[3] === "status") {
        const poll = await getPollRow(env, pollId);
        if (!poll) throw new ApiError(404, "找不到這個調查");
        if (poll.created_by !== user.userId && !(await isManagerUser(env, user.userId))) {
          throw new ApiError(403, "只有發起人或管理者可以改這個調查的狀態");
        }
        const status = s(body.status);
        if (!POLL_STATUSES.includes(status)) throw new ApiError(400, "狀態不正確");
        if (status === poll.status) return json({ ok: true, status, unchanged: true });
        if (status === "open" && poll.day_number != null) {
          await assertPollPlaceFree(env, poll.activity_id, {
            dayNumber: Number(poll.day_number), placeName: s(poll.place_name),
            suggestionId: poll.suggestion_id == null ? null : Number(poll.suggestion_id),
          }, pollId);
        }
        const totals = await pollTotals(env, pollId);
        const stmts = [];
        if (status === "ended") {
          stmts.push(env.DB.prepare("UPDATE polls SET status='ended',ended_at=?,ended_total=? WHERE id=?")
            .bind(nowIso(), totals.total, pollId));
          stmts.push(env.DB.prepare(
            "INSERT INTO poll_events (poll_id,type,total,groups,created_at,created_by) VALUES (?,'ended',?,?,?,?)"
          ).bind(pollId, totals.total, totals.groups, nowIso(), user.userId));
        } else if (status === "booked") {
          stmts.push(env.DB.prepare("UPDATE polls SET status='booked',booked_at=?,booked_total=? WHERE id=?")
            .bind(nowIso(), totals.total, pollId));
          stmts.push(env.DB.prepare(
            "INSERT INTO poll_events (poll_id,type,total,groups,created_at,created_by) VALUES (?,'booked',?,?,?,?)"
          ).bind(pollId, totals.total, totals.groups, nowIso(), user.userId));
        } else {
          // 切回調查中：分隔列保留為歷史紀錄，不刪 poll_events
          stmts.push(env.DB.prepare("UPDATE polls SET status='open' WHERE id=?").bind(pollId));
        }
        await env.DB.batch(stmts);
        return json({ ok: true, status, ...totals });
      }
      if (pollId && method === "DELETE" && seg.length === 3) {
        const poll = await getPollRow(env, pollId);
        if (!poll) throw new ApiError(404, "找不到這個調查");
        if (poll.created_by !== user.userId && !(await isManagerUser(env, user.userId))) {
          throw new ApiError(403, "只有發起人或管理者可以刪除這個調查");
        }
        await env.DB.batch([
          env.DB.prepare("DELETE FROM poll_entries WHERE poll_id=?").bind(pollId),
          env.DB.prepare("DELETE FROM poll_events WHERE poll_id=?").bind(pollId),
          env.DB.prepare("DELETE FROM polls WHERE id=?").bind(pollId),
        ]);
        return json({ ok: true, pollId, title: s(poll.title) });
      }

      // ===== 照片備份同意 / 查看小飛機 =====
      if (id && seg[3] === "backup-consent" && seg.length === 4 && (method === "GET" || method === "POST")) {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        const user = await authenticate(request, env);
        const cardAction = new URL(request.url).searchParams.get("action") || "";
        if (method === "POST" || cardAction === "optout" || cardAction === "view") {
          await recordBackupCardMember(env, id, user.userId, user.displayName);
        }
        if (method === "POST") {
          const consent = body.consent ? 1 : 0;
          let prevConsent = null;
          try {
            const prev = await env.DB.prepare(
              "SELECT consent FROM photo_backup_consent WHERE user_id=?").bind(user.userId).first();
            prevConsent = prev ? Number(prev.consent) : null;
          } catch { /* 表未建，下面會回 503 */ }
          try {
            await env.DB.prepare(`INSERT INTO photo_backup_consent (user_id,display_name,consent,updated_at)
              VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET display_name=excluded.display_name,
              consent=excluded.consent,updated_at=excluded.updated_at`)
              .bind(user.userId, user.displayName || "", consent, nowIso()).run();
          } catch (e) {
            if (/no such table/.test(String(e && e.message || e)))
              throw new ApiError(503, "備份同意功能尚未啟用（請管理者執行 import-backup-consent SQL）");
            throw e;
          }
          // 剛改為不同意（原本同意/未表態）且已有照片進佇列/已送 TG：通知管理者手動刪除
          if (consent === 0 && prevConsent !== 0) {
            const p = notifyOptOutWithPhotos(env, user, s(act.title))
              .catch((e) => console.log("opt-out notify failed", String(e && e.message || e)));
            if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p;
          }
        }
        let row = null, tableReady = true;
        try {
          row = await env.DB.prepare("SELECT consent,updated_at FROM photo_backup_consent WHERE user_id=?")
            .bind(user.userId).first();
        } catch { tableReady = false; }
        const check = await checkActivityGroupMembership(env, id, user.userId).catch(() => "unknown");
        let memberRow = null;
        try {
          memberRow = await env.DB.prepare(
            "SELECT 1 AS x FROM activity_members WHERE activity_id=? AND user_id=? AND source IN ('group','token_click')").bind(id, user.userId).first();
        } catch {}
        const isMgr = await isManagerUser(env, user.userId).catch(() => false);
        return json({ ok: true, tableReady,
          consent: row ? Boolean(Number(row.consent)) : true, // 預設同意
          explicit: Boolean(row), updatedAt: row ? formatTaipei(row.updated_at) : null,
          displayName: user.displayName || "",
          activityTitle: s(act.title),
          isGroupMember: check === "member" || Boolean(memberRow) || isMgr,
          groupCheck: check,
          tgTopicBound: Boolean(await tgTopicBinding(env)) });
      }
      if (id && seg[3] === "tg-invite-code" && seg.length === 4 && method === "POST") {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        const user = await authenticate(request, env);
        const check = await checkActivityGroupMembership(env, id, user.userId).catch(() => "unknown");
        let memberRow = null;
        try {
          memberRow = await env.DB.prepare(
            "SELECT 1 AS x FROM activity_members WHERE activity_id=? AND user_id=? AND source IN ('group','token_click')").bind(id, user.userId).first();
        } catch {}
        const isMgr = await isManagerUser(env, user.userId).catch(() => false);
        if (check !== "member" && !memberRow && !isMgr)
          throw new ApiError(403, "只有活動群組成員可以取得小飛機邀請");
        if (!(await tgTopicBinding(env)))
          throw new ApiError(503, "小飛機群組尚未綁定，請聯繫主辦人");
        const code = [...crypto.getRandomValues(new Uint8Array(12))]
          .map((b) => "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789"[b % 54]).join("");
        try {
          await env.DB.prepare(`INSERT INTO tg_invite_codes
            (code,activity_id,user_id,display_name,expires_at,created_at) VALUES (?,?,?,?,?,?)`)
            .bind(code, id, user.userId, user.displayName || "",
              new Date(Date.now() + 86400000).toISOString(), nowIso()).run();
        } catch (e) {
          if (/no such table/.test(String(e && e.message || e)))
            throw new ApiError(503, "小飛機邀請功能尚未啟用（請管理者執行 import-backup-consent SQL）");
          throw e;
        }
        await recordBackupCardMember(env, id, user.userId, user.displayName);
        return json({ ok: true, botUrl: `https://t.me/rainbow_mission_bot?start=inv_${code}` });
      }


      // ===== 匿名照片牆 =====
      if (id && seg[3] === "anon" && seg.length >= 4) {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        const user = await authenticate(request, env);
        const isMgr = await isManagerUser(env, user.userId).catch(() => false);
        const settings = await anonSettings(env, id);
        if (method === "POST" && seg[4] === "settings") {
          if (!isMgr) throw new ApiError(403, "只有管理者可以開關匿名照片牆");
          const theme = ANON_THEMES[s(body.theme)] ? s(body.theme) : settings.theme;
          await photoQuery(() => env.DB.prepare(
            `INSERT INTO anon_wall_settings (activity_id,enabled,theme,updated_at) VALUES (?,?,?,?)
             ON CONFLICT(activity_id) DO UPDATE SET enabled=excluded.enabled,theme=excluded.theme,updated_at=excluded.updated_at`)
            .bind(id, body.enabled ? 1 : 0, theme, nowIso()).run());
          return json({ ok: true, enabled: Boolean(body.enabled), theme });
        }
        if (!settings.tableReady)
          return json({ ok: true, tableReady: false, enabled: false, isManager: isMgr,
            activityTitle: s(act.title), themes: ANON_THEME_LABELS, posts: [] });
        if (method === "GET" && seg.length === 4) {
          if (settings.enabled || isMgr) {
            if (!(await canAccessAnon(env, id, user)))
              throw new ApiError(403, "僅本活動成員可進入匿名照片牆");
          }
          await cleanupExpiredAnon(env).catch(() => {});
          const ageVerified = await anonAgeVerified(env, id, user.userId);
          let posts = [];
          if (settings.enabled || isMgr) {
            const rows = (await photoQuery(() => env.DB.prepare(
              `SELECT p.*,(SELECT COUNT(*) FROM anon_likes l WHERE l.post_id=p.id) AS like_count
               FROM anon_posts p WHERE p.activity_id=? AND p.expires_at>=? AND p.ai_status<>'removed'
               ORDER BY p.created_at DESC LIMIT 200`).bind(id, nowIso()).all())).results;
            for (const r of rows) {
              const flagged = r.ai_status === "flagged";
              if (flagged && !isMgr && r.user_id !== user.userId) continue; // AI 標記先不上牆
              const comments = (await env.DB.prepare(
                "SELECT user_id,anon_name,text,created_at FROM anon_comments WHERE post_id=? ORDER BY created_at")
                .bind(r.id).all()).results.map((c) => ({
                  anonName: s(c.anon_name), text: s(c.text),
                  createdAt: formatTaipei(c.created_at), mine: c.user_id === user.userId }));
              const myLike = Boolean(await env.DB.prepare(
                "SELECT 1 AS x FROM anon_likes WHERE post_id=? AND user_id=?").bind(r.id, user.userId).first());
              posts.push({ id: r.id, code: anonPostCode(r.id), anonName: s(r.anon_name), caption: s(r.caption),
                likeCount: Number(r.like_count) || 0, myLike, comments,
                mine: r.user_id === user.userId, flagged,
                createdAt: formatTaipei(r.created_at), expiresAt: formatTaipei(r.expires_at),
                // 後端遮罩：未成年驗證前不給真圖 URL
                thumbUrl: ageVerified ? await signedAnonUrl(env, r.id, "thumb") : null,
                largeUrl: ageVerified ? await signedAnonUrl(env, r.id, "large") : null });
            }
          }
          return json({ ok: true, tableReady: true, r2Bound: Boolean(env.PHOTOS),
            enabled: settings.enabled, theme: settings.theme, themes: ANON_THEME_LABELS,
            isManager: isMgr, ageVerified, activityTitle: s(act.title),
            myName: settings.enabled ? await ensureAnonName(env, id, user.userId, settings.theme) : null,
            posts });
        }
        if (method === "POST" && seg[4] === "random-caption") {
          if (!settings.enabled) throw new ApiError(403, "本活動匿名照片牆尚未開啟");
          if (!(await canAccessAnon(env, id, user)))
            throw new ApiError(403, "僅本活動成員可使用匿名照片牆");
          const caption = await allocateAnonCaption(env, id, user.userId, settings.theme);
          return json({ ok: true, caption });
        }
        if (method === "POST" && seg[4] === "age-verify") {
          if (!settings.enabled && !isMgr) throw new ApiError(403, "本活動匿名照片牆尚未開啟");
          const bd = s(body.birthDate).trim();
          const m = bd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
          if (!m) throw new ApiError(400, "請輸入出生年月日");
          const birth = new Date(`${bd}T00:00:00+08:00`);
          if (isNaN(birth) || birth.getTime() > Date.now()) throw new ApiError(400, "出生年月日不正確");
          const ageMs = Date.now() - birth.getTime();
          if (ageMs < 18 * 365.2425 * 86400000) throw new ApiError(403, "未滿 18 歲不可觀看");
          // 只記成年確認，不存出生日期本身
          await photoQuery(() => env.DB.prepare(
            "INSERT OR IGNORE INTO age_confirmations (user_id,activity_id,confirmed_at) VALUES (?,?,?)")
            .bind(user.userId, id, nowIso()).run());
          return json({ ok: true, ageVerified: true });
        }
        if (method === "POST" && seg[4] === "share") {
          if (!isMgr) throw new ApiError(403, "只有管理者可以分享匿名照片牆");
          if (!settings.enabled) throw new ApiError(409, "匿名照片牆尚未開啟");
          return json({ ok: true, flex: anonFlexBubble(env, act), altText: "匿名照片牆" });
        }
        if (method === "POST" && seg[4] === "push") {
          if (!isMgr) throw new ApiError(403, "只有管理者可以推播匿名照片牆");
          if (!settings.enabled) throw new ApiError(409, "匿名照片牆尚未開啟");
          const bound = await boundGroupRow(env, id).catch(() => null);
          if (!bound) throw new ApiError(409, "本活動尚未綁定 LINE 群組");
          const r = await pushFlex(env, bound.group_id, anonFlexBubble(env, act), "匿名照片牆");
          if (!r.ok) throw new ApiError(502, "推播失敗" + (r.error ? "：" + r.error : ""));
          return json({ ok: true, pushed: true });
        }
      }
      if (seg[1] === "anon" && seg[2] && seg[2] !== "file") {
        const postId = decodeURIComponent(seg[2]);
        const user = await authenticate(request, env);
        const row = await photoQuery(() => env.DB.prepare("SELECT * FROM anon_posts WHERE id=?").bind(postId).first());
        if (!row || row.expires_at < nowIso()) throw new ApiError(404, "貼文不存在或已過期");
        const isMgr = await isManagerUser(env, user.userId).catch(() => false);
        if (!(await canAccessAnon(env, row.activity_id, user))) throw new ApiError(403, "僅本活動成員可操作");
        if (method === "POST" && seg[3] === "like") {
          const mine = await env.DB.prepare("SELECT 1 AS x FROM anon_likes WHERE post_id=? AND user_id=?")
            .bind(postId, user.userId).first();
          if (mine) await env.DB.prepare("DELETE FROM anon_likes WHERE post_id=? AND user_id=?").bind(postId, user.userId).run();
          else await env.DB.prepare("INSERT INTO anon_likes (post_id,user_id,created_at) VALUES (?,?,?)")
            .bind(postId, user.userId, nowIso()).run();
          const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM anon_likes WHERE post_id=?").bind(postId).first();
          return json({ ok: true, likeCount: Number(c.n) || 0, myLike: !mine });
        }
        if (method === "POST" && seg[3] === "comment") {
          const text = s(body.text).trim().slice(0, 200);
          if (!text) throw new ApiError(400, "請輸入留言");
          const settings = await anonSettings(env, row.activity_id);
          const anonName = await ensureAnonName(env, row.activity_id, user.userId, settings.theme);
          const ai = await aiReviewText(env, text);
          if (ai.status === "quota")
            notifyTelegram(ctx, env, `🕶️ 匿名牆留言未 AI 審查：編號 #${anonPostCode(row.id)}，匿名名 ${anonName}。今日審查額度已達 ${AI_DAILY_LIMITS.review} 次，未 AI 審查，請人工留意。`);
          if (ai.flagged) {
            notifyTelegram(ctx, env, `🕶️ 匿名牆留言 AI 標記：編號 #${anonPostCode(row.id)}，匿名名 ${anonName}，留言未顯示，請管理者留意。`);
            throw new ApiError(409, "留言經 AI 標記可能不符合規定，未送出");
          }
          await photoQuery(() => env.DB.prepare(
            "INSERT INTO anon_comments (post_id,user_id,anon_name,text,created_at) VALUES (?,?,?,?,?)")
            .bind(postId, user.userId, anonName, text, nowIso()).run());
          return json({ ok: true, anonName });
        }
        if (method === "POST" && seg[3] === "report") {
          try {
            await env.DB.prepare("INSERT INTO anon_reports (post_id,user_id,reason,created_at) VALUES (?,?,?,?)")
              .bind(postId, user.userId, s(body.reason).slice(0, 200), nowIso()).run();
          } catch (e) { if (!photoTableMissing(e)) throw e; }
          const actRow = await getActivityRow(env, row.activity_id).catch(() => null);
          notifyTelegram(ctx, env,
            `🚩 匿名牆檢舉：活動「${actRow ? s(actRow.title) : row.activity_id}」，編號 #${anonPostCode(row.id)}，匿名名 ${s(row.anon_name)}，標題「${s(row.caption) || "（無標題）"}」，請至匿名照片牆管理區處理（下架或不處理）。`);
          return json({ ok: true });
        }
        if (method === "POST" && seg[3] === "moderate") {
          if (!isMgr) throw new ApiError(403, "只有管理者可以處理貼文");
          const action = s(body.action);
          if (action === "remove") {
            await env.DB.prepare("UPDATE anon_posts SET ai_status='removed' WHERE id=?").bind(postId).run();
            if (env.PHOTOS) { await env.PHOTOS.delete(row.thumb_key).catch(() => {});
              await env.PHOTOS.delete(row.large_key).catch(() => {}); }
          } else if (action === "approve") {
            await env.DB.prepare("UPDATE anon_posts SET ai_status='passed' WHERE id=?").bind(postId).run();
          } else throw new ApiError(400, "action 不正確");
          return json({ ok: true, action });
        }
        if (method === "DELETE" && seg.length === 3) {
          if (row.user_id !== user.userId && !isMgr) throw new ApiError(403, "只有發文者或管理者可以刪除");
          if (env.PHOTOS) { await env.PHOTOS.delete(row.thumb_key).catch(() => {});
            await env.PHOTOS.delete(row.large_key).catch(() => {}); }
          await env.DB.batch([
            env.DB.prepare("DELETE FROM anon_likes WHERE post_id=?").bind(postId),
            env.DB.prepare("DELETE FROM anon_comments WHERE post_id=?").bind(postId),
            env.DB.prepare("DELETE FROM anon_posts WHERE id=?").bind(postId),
          ]);
          return json({ ok: true });
        }
      }

      // ===== 活動照片牆 =====
      if (method === "GET" && id && seg[3] === "photos" && seg.length === 4) {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        const viewer = await tryAuthenticate(request, env);
        let rows = [], tableReady = true;
        try {
          rows = (await env.DB.prepare(
            `SELECT p.*,(SELECT COUNT(*) FROM photo_likes l WHERE l.photo_id=p.id) AS like_count,
             (SELECT COUNT(*) FROM photo_comments c WHERE c.photo_id=p.id) AS comment_count
             FROM activity_photos p WHERE p.activity_id=? ORDER BY p.created_at DESC`).bind(id).all()).results;
        } catch (e) { if (photoTableMissing(e)) tableReady = false; else throw e; }
        const viewerIsManager = viewer ? await isManagerUser(env, viewer.userId) : false;
        const visible = rows.filter((r) => r.is_public || viewerIsManager || (viewer && r.uploader_id === viewer.userId) || viewer);
        // 登入者可看不公開（僅限本活動）；未登入只看可公開
        const photos = [];
        for (const r of visible) {
          let myLike = false, tags = [], comments = [];
          if (tableReady) {
            if (viewer) myLike = Boolean(await env.DB.prepare("SELECT 1 AS x FROM photo_likes WHERE photo_id=? AND user_id=?").bind(r.id, viewer.userId).first());
            tags = (await env.DB.prepare("SELECT user_id,display_name FROM photo_tags WHERE photo_id=?").bind(r.id).all()).results
              .map((t) => ({ userId: t.user_id, displayName: s(t.display_name) }));
            comments = (await env.DB.prepare("SELECT user_id,display_name,text,created_at FROM photo_comments WHERE photo_id=? ORDER BY created_at").bind(r.id).all()).results
              .map((c) => ({ userId: c.user_id, displayName: s(c.display_name), text: s(c.text), createdAt: formatTaipei(c.created_at) }));
          }
          photos.push(await photoToObj(env,r, { myLike, tags, comments, mine: Boolean(viewer && r.uploader_id === viewer.userId) }));
        }
        let members = [];
        if (viewer && tableReady) {
          const seen = new Map();
          const add = (uid, name) => { if (uid && !seen.has(uid)) seen.set(uid, s(name) || uid.slice(-6)); };
          try {
            for (const m of (await env.DB.prepare("SELECT user_id,display_name FROM activity_members WHERE activity_id=?").bind(id).all()).results) add(m.user_id, m.display_name);
          } catch {}
          try {
            for (const m of (await env.DB.prepare("SELECT user_id,display_name FROM registrations WHERE activity_id=?").bind(id).all()).results) add(m.user_id, m.display_name);
          } catch {}
          members = [...seen].map(([userId, displayName]) => ({ userId, displayName }));
        }
        const covers = {};
        for (const p of photos) {
          const k = p.placeName || "未分類";
          if (!covers[k]) covers[k] = { placeName: k, dayNumber: p.dayNumber, count: 0, cover: null };
          covers[k].count++;
          if (p.isCover && !covers[k].cover) covers[k].cover = p;
        }
        for (const c of Object.values(covers)) if (!c.cover) c.cover = photos.find((p) => (p.placeName || "未分類") === c.placeName && p.isPublic && !p.masked) || null;
        return json({ ok: true, r2Bound: Boolean(env.PHOTOS), tableReady, isManager: viewerIsManager,
          usage: await photoUsage(env).catch(() => null),
          me: viewer ? { userId: viewer.userId, displayName: viewer.displayName } : null,
          canUpload: viewer ? ((await canUploadPhoto(env, id, viewer).catch(() => false))
            && (viewerIsManager || ["open", "unknown"].includes(photoUploadWindow(act).state))) : false,
          uploadWindow: { ...photoUploadWindow(act), managerExempt: viewerIsManager },
          photos, covers: Object.values(covers), members });
      }
      if (seg[1] === "admin" && seg[2] === "photo-usage") {
        const user = await authenticate(request, env); await requireManager(env, user);
        if (method === "POST") {
          const stop = body.stop ? "1" : "0";
          await photoQuery(() => env.DB.prepare(
            "INSERT INTO photo_settings (key,value) VALUES ('upload_stop',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
            .bind(stop).run());
          if (!body.stop) await env.DB.prepare("DELETE FROM photo_usage_alerts WHERE threshold>=99").run().catch(() => {});
        }
        return json({ ok: true, usage: await photoUsage(env), freeBytes: R2_FREE_BYTES, thresholds: USAGE_THRESHOLDS });
      }
      if (seg[1] === "photos" && seg[2] && seg[2] !== "file" && seg[2] !== "cover") {
        const photoId = decodeURIComponent(seg[2]);
        const row = await getPhotoRow(env, photoId);
        if (!row) throw new ApiError(404, "找不到照片");
        if (method === "GET" && seg[3] === "downloads") {
          const user = await authenticate(request, env);
          if (row.uploader_id !== user.userId && !(await isManagerUser(env, user.userId)))
            throw new ApiError(403, "僅提供者或管理者可看下載名單");
          const list = (await photoQuery(() => env.DB.prepare(
            "SELECT display_name,in_group,created_at FROM photo_downloads WHERE photo_id=? ORDER BY created_at DESC LIMIT 200").bind(photoId).all())).results;
          return json({ ok: true, downloads: list.map((d) => ({ displayName: s(d.display_name) || "訪客",
            inGroup: d.in_group == null ? null : Boolean(d.in_group), createdAt: formatTaipei(d.created_at) })) });
        }
        if (method === "POST" && seg[3] === "download") {
          const viewer = await tryAuthenticate(request, env);
          let inGroup = null;
          if (viewer) {
            const m = await activityMembership(env, row.activity_id, viewer.userId).catch(() => null);
            inGroup = m ? Boolean(m.isMember) : null;
          }
          await photoQuery(() => env.DB.prepare(
            "INSERT INTO photo_downloads (photo_id,user_id,display_name,in_group,created_at) VALUES (?,?,?,?,?)")
            .bind(photoId, viewer ? viewer.userId : "", viewer ? viewer.displayName : "", inGroup == null ? null : (inGroup ? 1 : 0), nowIso()).run());
          await env.DB.prepare("UPDATE activity_photos SET download_count=download_count+1 WHERE id=?").bind(photoId).run();
          const fresh = await getPhotoRow(env, photoId);
          return json({ ok: true, downloadCount: Number(fresh.download_count) || 0 });
        }
        const user = await authenticate(request, env);
        const isOwner = row.uploader_id === user.userId;
        const mgr = await isManagerUser(env, user.userId);
        if (method === "PATCH" && seg.length === 3) {
          if (!isOwner && !mgr) throw new ApiError(403, "僅提供者或管理者可修改");
          if (body.isCover !== undefined && !mgr) throw new ApiError(403, "封面照片由管理者指定");
          const sets = [], binds = [];
          if (body.isPublic !== undefined) { sets.push("is_public=?"); binds.push(body.isPublic && !row.masked ? 1 : 0); }
          if (body.isCover !== undefined) { sets.push("is_cover=?"); binds.push(body.isCover ? 1 : 0); }
          if (body.masked !== undefined) { sets.push("masked=?"); binds.push(body.masked ? 1 : 0); if (body.masked) { sets.push("is_public=0"); } }
          if (body.placeName !== undefined) { sets.push("place_name=?"); binds.push(s(body.placeName).slice(0, 100)); }
          if (body.dayNumber !== undefined) { sets.push("day_number=?"); binds.push(body.dayNumber ? Number(body.dayNumber) : null); }
          if (!sets.length) throw new ApiError(400, "沒有要修改的欄位");
          await photoQuery(() => env.DB.prepare(`UPDATE activity_photos SET ${sets.join(",")} WHERE id=?`).bind(...binds, photoId).run());
          return json({ ok: true, photo: await photoToObj(env, await getPhotoRow(env, photoId)) });
        }
        if (method === "DELETE" && seg.length === 3) {
          if (!isOwner && !mgr) throw new ApiError(403, "僅提供者或管理者可刪除");
          if (env.PHOTOS) { await env.PHOTOS.delete(row.thumb_key).catch(() => {}); await env.PHOTOS.delete(row.large_key).catch(() => {}); }
          await env.DB.batch([
            env.DB.prepare("DELETE FROM photo_likes WHERE photo_id=?").bind(photoId),
            env.DB.prepare("DELETE FROM photo_comments WHERE photo_id=?").bind(photoId),
            env.DB.prepare("DELETE FROM photo_tags WHERE photo_id=?").bind(photoId),
            env.DB.prepare("DELETE FROM photo_downloads WHERE photo_id=?").bind(photoId),
            env.DB.prepare("DELETE FROM activity_photos WHERE id=?").bind(photoId),
          ]);
          return json({ ok: true });
        }
        if (method === "POST" && seg[3] === "like") {
          const mine = await photoQuery(() => env.DB.prepare("SELECT 1 AS x FROM photo_likes WHERE photo_id=? AND user_id=?").bind(photoId, user.userId).first());
          if (mine) await env.DB.prepare("DELETE FROM photo_likes WHERE photo_id=? AND user_id=?").bind(photoId, user.userId).run();
          else await env.DB.prepare("INSERT INTO photo_likes (photo_id,user_id,display_name,created_at) VALUES (?,?,?,?)")
            .bind(photoId, user.userId, user.displayName || "", nowIso()).run();
          const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM photo_likes WHERE photo_id=?").bind(photoId).first();
          return json({ ok: true, liked: !mine, likeCount: Number(c.n) || 0 });
        }
        if (method === "POST" && seg[3] === "comment") {
          const text = s(body.text).trim().slice(0, 200);
          if (!text) throw new ApiError(400, "請輸入評論");
          await photoQuery(() => env.DB.prepare(
            `INSERT INTO photo_comments (photo_id,user_id,display_name,text,created_at) VALUES (?,?,?,?,?)
             ON CONFLICT(photo_id,user_id) DO UPDATE SET text=excluded.text,display_name=excluded.display_name`)
            .bind(photoId, user.userId, user.displayName || "", text, nowIso()).run());
          return json({ ok: true });
        }
        if (method === "DELETE" && seg[3] === "comment") {
          await photoQuery(() => env.DB.prepare("DELETE FROM photo_comments WHERE photo_id=? AND user_id=?").bind(photoId, user.userId).run());
          return json({ ok: true });
        }
        if (method === "POST" && seg[3] === "tags") {
          const targetId = s(body.userId), targetName = s(body.displayName).slice(0, 50);
          if (!targetId) throw new ApiError(400, "缺少標記對象");
          await photoQuery(() => env.DB.prepare(
            "INSERT OR IGNORE INTO photo_tags (photo_id,user_id,display_name,tagged_by,created_at) VALUES (?,?,?,?,?)")
            .bind(photoId, targetId, targetName, user.userId, nowIso()).run());
          return json({ ok: true });
        }
        if (method === "DELETE" && seg[3] === "tags") {
          const targetId = s(body.userId || url.searchParams.get("userId"));
          if (targetId !== user.userId && !isOwner && !mgr) throw new ApiError(403, "僅被標記者、提供者或管理者可移除標記");
          await photoQuery(() => env.DB.prepare("DELETE FROM photo_tags WHERE photo_id=? AND user_id=?").bind(photoId, targetId).run());
          return json({ ok: true });
        }
        if (method === "POST" && seg[3] === "report") {
          await photoQuery(() => env.DB.prepare(
            "INSERT INTO photo_reports (photo_id,user_id,display_name,reason,created_at) VALUES (?,?,?,?,?)")
            .bind(photoId, user.userId, user.displayName || "", s(body.reason).slice(0, 200), nowIso()).run());
          notifyTelegram(ctx, env, `🚩 照片檢舉：活動 ${row.activity_id}，檢舉人 ${user.displayName || user.userId}，請至 photos 頁處理（遮罩或刪除）。`);
          return json({ ok: true });
        }
        if (method === "POST" && seg[3] === "age-confirm") {
          await photoQuery(() => env.DB.prepare(
            "INSERT OR IGNORE INTO age_confirmations (user_id,activity_id,confirmed_at) VALUES (?,?,?)")
            .bind(user.userId, row.activity_id, nowIso()).run());
          return json({ ok: true });
        }
      }


      // ===== 管理者 =====
      await requireManager(env, user);

      // ===== /行程 列表黃底區塊高度等級（v208，管理者）=====
      if (path === "/api/admin/itinerary-summary-level" && (method === "GET" || method === "PUT" || method === "POST")) {
        if (method === "GET") {
          const spec = summaryLevelSpec(await getSummaryLevel(env));
          return json({ ok: true, ...spec });
        }
        const lv = Number(body.level);
        if (!Number.isInteger(lv) || lv < 1 || lv > 10)
          throw new ApiError(400, "等級需為 1-10 的整數");
        await ensureAppSettingsTable(env);
        await env.DB.prepare(`INSERT INTO app_settings (key,value,updated_by,updated_at)
          VALUES ('itinerary_summary_level',?,?,?)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value,
            updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
          .bind(String(lv), user.userId, nowIso()).run();
        return json({ ok: true, ...summaryLevelSpec(lv) });
      }

      // ===== Telegram 通知設定（彩虹出任務，管理者綁定）=====
      if (method === "GET" && path === "/api/admin/telegram") {
        let bindings = [], tableReady = true;
        try {
          const { results } = await env.DB.prepare(
            "SELECT user_id,display_name,tg_name,bound_at FROM telegram_bindings ORDER BY bound_at").all();
          bindings = results.map((r) => ({ userId: r.user_id, displayName: r.display_name || "",
            tgName: r.tg_name || "", boundAt: formatTaipei(r.bound_at), mine: r.user_id === user.userId }));
        } catch { tableReady = false; }
        return json({ tokenSet: Boolean(env.TELEGRAM_BOT_TOKEN),
          chatIdSet: Boolean(env.TELEGRAM_CHAT_ID),
          discordSet: Boolean(s(env.DISCORD_WEBHOOK_MANAGER).trim()), tableReady, bindings });
      }
      if (method === "POST" && path === "/api/admin/telegram/link-code") {
        if (!env.TELEGRAM_BOT_TOKEN) throw new ApiError(400, "尚未設定 TELEGRAM_BOT_TOKEN");
        const code = [...crypto.getRandomValues(new Uint8Array(12))]
          .map((b) => "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789"[b % 56]).join("");
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
        try {
          await env.DB.prepare(
            "INSERT INTO telegram_link_codes (code,user_id,display_name,expires_at,created_at) VALUES (?,?,?,?,?)")
            .bind(code, user.userId, user.displayName || s(body.displayName), expiresAt, nowIso()).run();
        } catch { throw new ApiError(503, "Telegram 綁定資料表尚未建立，請先跑 SQL"); }
        await ensureTelegramWebhook(env, new URL(request.url).origin);
        return json({ ok: true, code, expiresAt,
          url: `https://t.me/rainbow_mission_bot?start=${code}` });
      }
      if (method === "DELETE" && path.startsWith("/api/admin/telegram/binding/")) {
        const target = decodeURIComponent(path.slice("/api/admin/telegram/binding/".length));
        try {
          await env.DB.prepare("DELETE FROM telegram_bindings WHERE user_id=?").bind(target).run();
        } catch { throw new ApiError(503, "Telegram 綁定資料表尚未建立，請先跑 SQL"); }
        return json({ ok: true });
      }
      if (method === "POST" && path === "/api/admin/telegram/test") {
        const r = await sendTelegram(env,
          "🌈 <b>彩虹出任務</b>測試通知\n設定成功，之後活動報名與新地點建議會通知到這裡。");
        if (r.skipped) throw new ApiError(400, r.error);
        if (!r.ok) throw new ApiError(502, `通知送出失敗：Telegram ${r.error || r.status || ""}；Discord ${(r.discord && (r.discord.error || r.discord.status)) || ""}`);
        return json({ ok: true, sent: r.sent, total: r.total,
          discord: r.discord ? { ok: Boolean(r.discord.ok), skipped: Boolean(r.discord.skipped),
            status: r.discord.status || null, error: r.discord.ok ? "" : (r.discord.error || "") } : null });
      }

      // ===== AI 請求記錄（管理者）：今日/近7日統計＋最近記錄 =====
      if (method === "GET" && path === "/api/admin/ai-log") {
        await env.DB.prepare(`CREATE TABLE IF NOT EXISTS ai_request_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, feature TEXT NOT NULL,
          model TEXT DEFAULT '', status TEXT NOT NULL, http_status INTEGER,
          duration_ms INTEGER, input_images INTEGER DEFAULT 0, input_chars INTEGER DEFAULT 0,
          error TEXT DEFAULT '', key_label TEXT DEFAULT 'main')`).run();
        try { await env.DB.prepare("ALTER TABLE ai_request_log ADD COLUMN key_label TEXT DEFAULT 'main'").run(); } catch {}
        const feature = s(url.searchParams.get("feature")).trim();
        const status = s(url.searchParams.get("status")).trim();
        const where = [], binds = [];
        if (feature) { where.push("feature=?"); binds.push(feature); }
        if (status) { where.push("status=?"); binds.push(status); }
        const whereSql = where.length ? " WHERE " + where.join(" AND ") : "";
        // 台北日期：created_at 為 UTC ISO，+8 小時後取日期
        const today = todayTaipei();
        const since7 = new Date(Date.parse(today + "T00:00:00+08:00") - 6 * 86400000).toISOString();
        const [todayRows, weekRows, recent] = await Promise.all([
          env.DB.prepare(`SELECT feature,status,COUNT(*) AS n FROM ai_request_log
            WHERE date(created_at,'+8 hours')=? GROUP BY feature,status`).bind(today).all(),
          env.DB.prepare(`SELECT date(created_at,'+8 hours') AS d,feature,status,COUNT(*) AS n
            FROM ai_request_log WHERE created_at>=? GROUP BY d,feature,status ORDER BY d`)
            .bind(since7).all(),
          env.DB.prepare(`SELECT * FROM ai_request_log${whereSql} ORDER BY id DESC LIMIT 200`)
            .bind(...binds).all(),
        ]);
        const [reviewUsed, ocrUsed] = await Promise.all([
          aiQuotaUsed(env, AI_REVIEW_FEATURES), aiQuotaUsed(env, ["roster_ocr"])]);
        return json({
          today, photoKeySet: Boolean(env.GEMINI_API_KEY_PHOTO),
          quota: { reviewUsed, reviewLimit: AI_DAILY_LIMITS.review,
            ocrUsed, ocrLimit: AI_DAILY_LIMITS.rosterOcr,
            buffer: AI_DAILY_LIMITS.buffer, total: AI_DAILY_LIMITS.total,
            dayStart: pacificDayStartIso() },
          todayStats: todayRows.results.map((r) => ({ feature: r.feature, status: r.status, count: Number(r.n) })),
          weekStats: weekRows.results.map((r) => ({ date: r.d, feature: r.feature, status: r.status, count: Number(r.n) })),
          records: recent.results.map((r) => ({
            id: Number(r.id), createdAt: formatTaipei(r.created_at), feature: r.feature,
            model: s(r.model), status: r.status, httpStatus: r.http_status,
            durationMs: Number(r.duration_ms) || 0, inputImages: Number(r.input_images) || 0,
            inputChars: Number(r.input_chars) || 0, error: s(r.error),
            keyLabel: s(r.key_label) || "main",
          })),
        });
      }

      // ===== 群組記錄（bot 進群/發言者/token 點擊，管理者看 log 情形）=====
      if (method === "GET" && path === "/api/admin/group-log") {
        try {
          // 瘦身：?summary=1 只回群組清單概要（不撈成員/事件/名單明細）；
          // ?groupId= 或 ?activityId= 只撈該群組明細；無參數維持舊全量（相容）。
          const wantSummary = url.searchParams.get("summary") === "1";
          let onlyGroupId = s(url.searchParams.get("groupId")).trim();
          const onlyActivityId = s(url.searchParams.get("activityId")).trim();
          if (!onlyGroupId && onlyActivityId) {
            const brow = await env.DB.prepare(
              "SELECT group_id FROM activity_group_bindings WHERE activity_id=?")
              .bind(onlyActivityId).first().catch(() => null);
            if (!brow) return json({ summary: false, groupId: "", activityId: onlyActivityId,
              notBound: true, groups: [], events: [], memberMoves: [], activities: [], boundMembers: [],
              managerTokens: [], tokenGroups: [], clicks: [], countSchemaReady: true,
              lineTokenSet: Boolean(lineAccessToken(env)), nameBackfill: null });
            onlyGroupId = brow.group_id;
          }
          if (wantSummary) {
            const [{ results: chats }, { results: seenCounts }, { results: bindings },
                   { results: obtainedRows }] = await Promise.all([
              env.DB.prepare("SELECT * FROM group_chats ORDER BY last_seen_at DESC").all(),
              env.DB.prepare(
                `SELECT group_id, COUNT(*) AS seen_total,
                   SUM(CASE WHEN left_at IS NULL THEN 1 ELSE 0 END) AS seen_in_group
                 FROM group_members_seen GROUP BY group_id`).all(),
              env.DB.prepare(
                `SELECT b.group_id,b.activity_id,a.title AS act_title
                 FROM activity_group_bindings b LEFT JOIN activities a ON a.id=b.activity_id`).all(),
              env.DB.prepare(
                `SELECT group_id, COUNT(DISTINCT user_id) AS obtained FROM (
                   SELECT group_id,user_id FROM group_members_seen WHERE left_at IS NULL
                   UNION ALL
                   SELECT b.group_id,m.user_id FROM activity_members m
                   JOIN activity_group_bindings b ON b.activity_id=m.activity_id
                 ) GROUP BY group_id`).all().catch(() => ({ results: [] })),
            ]);
            if (url.searchParams.get("refresh") === "1")
              await refreshGroupChatSummaries(env, chats, { force: true }).catch(() => {});
            const botCountsS = await botCountMap(env).catch(() => ({}));
            const countsS = {}, boundS = {}, obtainedS = {};
            for (const c of seenCounts) countsS[c.group_id] = c;
            for (const b of bindings) (boundS[b.group_id] ||= []).push(
              { activityId: b.activity_id, activityTitle: s(b.act_title) });
            for (const r of obtainedRows) obtainedS[r.group_id] = Number(r.obtained) || 0;
            return json({
              summary: true, lineTokenSet: Boolean(lineAccessToken(env)),
              groups: chats.map((g) => {
                const c = countsS[g.group_id] || {};
                const botCount = botCountsS[g.group_id] ?? DEFAULT_BOT_COUNT;
                const memberCount = humanMemberCount(g.member_count, botCount);
                const obtainedCount = obtainedS[g.group_id] ?? (Number(c.seen_in_group) || 0);
                return {
                  groupId: g.group_id, groupMasked: maskTailId(g.group_id),
                  botPresent: Number(g.bot_present) === 1,
                  groupName: s(g.group_name), pictureUrl: s(g.picture_url),
                  botCount, rawMemberCount: g.member_count == null ? null : Number(g.member_count),
                  memberCount, summaryUpdatedAt: formatTaipei(g.summary_updated_at),
                  summaryError: s(g.summary_error),
                  seenTotal: Number(c.seen_total) || 0, seenInGroup: Number(c.seen_in_group) || 0,
                  seenLeft: (Number(c.seen_total) || 0) - (Number(c.seen_in_group) || 0),
                  boundCount: 0, obtainedCount,
                  missingCount: memberCount == null ? null : Math.max(0, memberCount - obtainedCount),
                  firstSeenAt: formatTaipei(g.first_seen_at), lastSeenAt: formatTaipei(g.last_seen_at),
                  joinedAt: formatTaipei(g.joined_at), leftAt: formatTaipei(g.left_at),
                  lastEventType: s(g.last_event_type),
                  boundActivities: boundS[g.group_id] || [],
                };
              }),
            });
          }
          const gWhere = onlyGroupId ? " WHERE group_id=?" : "";
          const gBind = onlyGroupId ? [onlyGroupId] : [];
          const actIn = onlyGroupId
            ? " WHERE activity_id IN (SELECT activity_id FROM activity_group_bindings WHERE group_id=?)"
            : "";
          const [{ results: chats }, { results: seen }, { results: seenCounts },
                 { results: events }, { results: clicks }, { results: bindings }] = await Promise.all([
            env.DB.prepare(`SELECT * FROM group_chats${gWhere} ORDER BY last_seen_at DESC`).bind(...gBind).all(),
            env.DB.prepare(`SELECT * FROM group_members_seen${gWhere} ORDER BY last_seen_at DESC LIMIT 500`).bind(...gBind).all(),
            env.DB.prepare(
              `SELECT group_id, COUNT(*) AS seen_total,
                 SUM(CASE WHEN left_at IS NULL THEN 1 ELSE 0 END) AS seen_in_group
               FROM group_members_seen${gWhere} GROUP BY group_id`
            ).bind(...gBind).all(),
            env.DB.prepare(`SELECT * FROM group_events${gWhere} ORDER BY created_at DESC, id DESC LIMIT 100`).bind(...gBind).all(),
            env.DB.prepare(
              `SELECT c.*,a.title AS act_title,t.created_by_name AS token_created_by_name,
                 t.created_at AS token_created_at,t.revoked_at AS token_revoked_at
               FROM share_token_clicks c
               LEFT JOIN activities a ON a.id=c.activity_id
               LEFT JOIN share_tokens t ON t.token=c.token
               ${onlyGroupId ? "WHERE c.activity_id IN (SELECT activity_id FROM activity_group_bindings WHERE group_id=?)" : ""}
               ORDER BY c.clicked_at DESC, c.id DESC LIMIT 500`
            ).bind(...gBind).all(),
            env.DB.prepare(
              `SELECT b.*,a.title AS act_title,a.capacity,
                 COALESCE(a.baseline_joined,0) + (SELECT COUNT(*) FROM registrations r WHERE r.activity_id=a.id) AS joined
               FROM activity_group_bindings b
               LEFT JOIN activities a ON a.id=b.activity_id
               ${onlyGroupId ? "WHERE b.group_id=?" : ""}`
            ).bind(...gBind).all(),
          ]);
          // 點卡綁定成員＋管理者分享 token（表/欄位未建就回空，不擋群組記錄頁）
          let boundMembers = [], managerTokens = [];
          try {
            boundMembers = (await env.DB.prepare(
              `SELECT m.*,a.title AS act_title,c.group_check,c.checked_at
               FROM activity_members m
               LEFT JOIN activities a ON a.id=m.activity_id
               LEFT JOIN activity_member_checks c
                 ON c.activity_id=m.activity_id AND c.user_id=m.user_id
               ${onlyGroupId ? "WHERE m.activity_id IN (SELECT activity_id FROM activity_group_bindings WHERE group_id=?)" : ""}
               ORDER BY m.bound_at DESC LIMIT 500`).bind(...gBind).all()).results;
          } catch (e) {
            if (!groupLogSchemaMissing(e)) throw e;
            try { // 查核表未建：退回只查成員名單
              boundMembers = (await env.DB.prepare(
                `SELECT m.*,a.title AS act_title FROM activity_members m
                 LEFT JOIN activities a ON a.id=m.activity_id
                 ${onlyGroupId ? "WHERE m.activity_id IN (SELECT activity_id FROM activity_group_bindings WHERE group_id=?)" : ""}
                 ORDER BY m.bound_at DESC LIMIT 500`).bind(...gBind).all()).results;
            } catch (e2) { if (!groupLogSchemaMissing(e2)) throw e2; }
          }
          // 進行中活動（未過期或未填日期）：群組列「綁定活動」選單用
          const ongoing = (await env.DB.prepare(
            `SELECT a.id,a.title,a.date_text,a.event_date,b.group_id AS bound_group_id
             FROM activities a
             LEFT JOIN activity_group_bindings b ON b.activity_id=a.id
             WHERE a.event_date IS NULL OR a.event_date='' OR substr(a.event_date,1,10)>=?
             ORDER BY (a.event_date IS NULL OR a.event_date=''), a.event_date, a.id`
          ).bind(todayTaipei()).all()).results;
          try {
            managerTokens = (await env.DB.prepare(
              `SELECT t.*,a.title AS act_title,
                 (SELECT COUNT(*) FROM share_token_clicks c WHERE c.token=t.token) AS click_total
               FROM share_tokens t
               LEFT JOIN activities a ON a.id=t.activity_id
               WHERE t.purpose LIKE 'manager_share%'
               ${onlyGroupId ? "AND t.activity_id IN (SELECT activity_id FROM activity_group_bindings WHERE group_id=?)" : ""}
               ORDER BY t.created_at DESC LIMIT 100`).bind(...gBind).all()).results;
          } catch (e) { if (!groupLogSchemaMissing(e)) throw e; }
          // 名稱補齊：本地已知名稱（報名/點卡等留名）先補；按重新整理（refresh=1）
          // 再逐人打 LINE API 重試，失敗原因回傳頁面顯示。
          let nameBackfill = null;
          const missingNames = seen.filter((m) => !s(m.display_name));
          if (missingNames.length) {
            const known = await knownDisplayNames(env, missingNames.map((m) => m.user_id));
            const nameStmts = [];
            for (const m of missingNames) {
              if (known[m.user_id]) {
                m.display_name = known[m.user_id];
                nameStmts.push(env.DB.prepare(
                  "UPDATE group_members_seen SET display_name=? WHERE group_id=? AND user_id=?")
                  .bind(known[m.user_id], m.group_id, m.user_id));
              }
            }
            for (let i = 0; i < nameStmts.length; i += 50)
              await env.DB.batch(nameStmts.slice(i, i + 50)).catch(() => {});
            if (url.searchParams.get("refresh") === "1") {
              nameBackfill = await backfillGroupMemberNames(env, 50).catch((e) =>
                ({ checked: 0, updated: 0, fromLocal: 0,
                   failures: [{ error: String(e && e.message || e), count: 1 }] }));
              const fresh = (await env.DB.prepare(
                "SELECT group_id,user_id,display_name FROM group_members_seen").all()).results;
              const freshMap = {};
              for (const r of fresh) freshMap[r.group_id + "|" + r.user_id] = s(r.display_name);
              for (const m of seen) {
                const n = freshMap[m.group_id + "|" + m.user_id];
                if (n) m.display_name = n;
              }
            }
          }
          const seenByGroup = {};
          for (const m of seen) (seenByGroup[m.group_id] ||= []).push({
            userMasked: maskTailId(m.user_id), displayName: s(m.display_name),
            source: s(m.source), messageCount: Number(m.message_count) || 0,
            firstSeenAt: formatTaipei(m.first_seen_at), lastSeenAt: formatTaipei(m.last_seen_at),
            leftAt: formatTaipei(m.left_at),
          });
          // 群組名稱/人數：v187 讀取只用快取，按重新整理（refresh=1）才打 LINE API，
          // 避免開頁等外部 API（每群 summary+count，逾時 5 秒）拖慢讀取
          if (url.searchParams.get("refresh") === "1")
            await refreshGroupChatSummaries(env, chats, { force: true }).catch(() => {});
          // 人數設定 v2：bot 數（群組）/不搭車名單+未列名+手動覆寫（活動）/換算
          let countSchemaReady = true, noBusRows = [];
          const botCounts = await botCountMap(env).catch(() => ({}));
          try {
            noBusRows = (await env.DB.prepare(
              `SELECT * FROM activity_no_bus${actIn} ORDER BY created_at, id`).bind(...gBind).all()).results;
          } catch (e) {
            if (groupCountSchemaMissing(e)) countSchemaReady = false; else throw e;
          }
          let busSchemaReady = true, busRows = [];
          try {
            busRows = (await env.DB.prepare(
              `SELECT * FROM activity_bus_members${actIn} ORDER BY activity_id, sort_order, id`).bind(...gBind).all()).results;
          } catch (e) {
            if (busSchemaMissing(e)) busSchemaReady = false; else throw e;
          }
          // 種子/匯入後已取得 ID 者開頁自動配對（不必等發言）：
          // v187 批次記憶體比對，不再逐筆查詢（173 筆 pending 曾逾時）
          if (busSchemaReady && busRows.some((r) => r.status !== "matched")) {
            await rematchBusRowsBatch(env, busRows).catch(() => {});
          }
          const seatMap = await seatDataMap(env).catch(() => ({}));
          if (!Object.keys(seatMap).length) countSchemaReady = false;
          const noBusByActivity = {};
          for (const nb of noBusRows) {
            const candidates = nb.status === "matched" ? [] : seen
              .filter((m) => s(m.display_name) === s(nb.display_name) && !m.left_at)
              .map((m) => ({ userId: m.user_id, userMasked: maskTailId(m.user_id),
                groupMasked: maskTailId(m.group_id) }));
            (noBusByActivity[nb.activity_id] ||= []).push({
              id: Number(nb.id), displayName: s(nb.display_name),
              status: s(nb.status) || "pending",
              userMasked: nb.user_id ? maskTailId(nb.user_id) : "",
              matchedAt: formatTaipei(nb.matched_at), candidates,
            });
          }
          const busByActivity = {};
          {
            const matchedIds = busRows.filter((r) => r.user_id).map((r) => r.user_id);
            const knownBus = matchedIds.length
              ? await knownDisplayNames(env, matchedIds).catch(() => ({})) : {};
            const seenNameById = {};
            for (const m of seen) if (s(m.display_name)) seenNameById[m.user_id] = s(m.display_name);
            for (const bm of busRows) {
              const candidates = bm.status === "matched" ? [] : seen
                .filter((m) => !m.left_at && (s(m.display_name) === s(bm.line_name)
                  || (s(bm.line_name).endsWith("…")
                    && s(m.display_name).startsWith(s(bm.line_name).slice(0, -1)))))
                .map((m) => ({ userId: m.user_id, userMasked: maskTailId(m.user_id) }));
              // 顯示名稱以 userId 抓到的為主，其次 LINE 名稱，最後主辦稱呼
              const displayName = (bm.user_id && (seenNameById[bm.user_id] || knownBus[bm.user_id]))
                || s(bm.line_name) || s(bm.roster_name);
              (busByActivity[bm.activity_id] ||= []).push({
                id: Number(bm.id), rosterName: s(bm.roster_name),
                lineName: s(bm.line_name), displayName,
                status: s(bm.status) || "pending",
                userMasked: bm.user_id ? maskTailId(bm.user_id) : "",
                matchedAt: formatTaipei(bm.matched_at), candidates,
              });
            }
          }
          const boundByGroup = {};
          for (const b of bindings) {
            const seat = computeSeat(
              { id: b.activity_id, capacity: b.capacity, joined: b.joined },
              seatMap[b.activity_id]);
            (boundByGroup[b.group_id] ||= []).push({
              activityId: b.activity_id, activityTitle: s(b.act_title),
              boundAt: formatTaipei(b.bound_at),
              capacity: Number(b.capacity) || 0, webJoined: Number(b.joined) || 0,
              unlistedNoBus: seat.unlistedNoBus, override: seat.override,
              noBus: noBusByActivity[b.activity_id] || [],
              busMembers: busByActivity[b.activity_id] || [],
              busSchemaReady,
              seat: {
                groupRawCount: seat.groupRawCount, botCount: seat.botCount,
                humanCount: seat.humanCount, noBusListCount: seat.noBusListCount,
                noBusTotal: seat.noBusTotal, estimate: seat.estimate,
                occupied: seat.occupied, remaining: seat.remaining,
                autoFull: seat.autoFull, full: seat.full, state: seat.state,
              },
            });
          }
          const countsByGroup = {};
          for (const c of seenCounts) countsByGroup[c.group_id] = {
            seenTotal: Number(c.seen_total) || 0, seenInGroup: Number(c.seen_in_group) || 0,
          };
          // 已取得 ID = 群組發言/已見 ∪ 活動成員（點卡/查核/備份卡）去重；
          // 點卡綁定數只算 source='token_click'（v231 修正：舊版混入查核/備份卡）
          const seenIdsByGroup = {}, boundIdsByGroup = {}, memberIdsByGroup = {};
          try {
            const { results: seenIds } = await env.DB.prepare(
              `SELECT group_id,user_id FROM group_members_seen WHERE left_at IS NULL${onlyGroupId ? " AND group_id=?" : ""}`).bind(...gBind).all();
            for (const r of seenIds) (seenIdsByGroup[r.group_id] ||= new Set()).add(r.user_id);
          } catch (e) { if (!groupLogSchemaMissing(e)) throw e; }
          try {
            const { results: boundIds } = await env.DB.prepare(
              `SELECT DISTINCT b.group_id,m.user_id,m.source FROM activity_members m
               JOIN activity_group_bindings b ON b.activity_id=m.activity_id
               ${onlyGroupId ? "WHERE b.group_id=?" : ""}`).bind(...gBind).all();
            for (const r of boundIds) {
              (memberIdsByGroup[r.group_id] ||= new Set()).add(r.user_id);
              if (r.source === "token_click")
                (boundIdsByGroup[r.group_id] ||= new Set()).add(r.user_id);
            }
          } catch (e) { if (!groupLogSchemaMissing(e)) throw e; }
          // token 點擊依 token 分群：管理者 token 全列（含 0 點擊），
          // 非管理者 token 有點擊才出現；每組帶點擊者名單供前端收合展開。
          const tokenGroupMap = new Map();
          const ensureTokenGroup = (key, init) => {
            if (!tokenGroupMap.has(key)) tokenGroupMap.set(key, { ...init, clicks: [] });
            return tokenGroupMap.get(key);
          };
          for (const tk of managerTokens) ensureTokenGroup(tk.token, {
            token: tk.token, tokenMasked: maskTailId(tk.token),
            activityId: tk.activity_id, activityTitle: s(tk.act_title),
            purpose: tk.purpose, createdByName: s(tk.created_by_name),
            createdAt: formatTaipei(tk.created_at), createdAtRaw: s(tk.created_at),
            expiresAt: formatTaipei(tk.expires_at), revokedAt: formatTaipei(tk.revoked_at),
            clickTotal: Number(tk.click_total) || 0, lastClickedAtRaw: "",
          });
          for (const c of clicks) {
            const g = ensureTokenGroup(c.token, {
              token: c.token, tokenMasked: maskTailId(c.token),
              activityId: c.activity_id, activityTitle: s(c.act_title),
              purpose: c.purpose, createdByName: s(c.token_created_by_name),
              createdAt: formatTaipei(c.token_created_at), createdAtRaw: s(c.token_created_at),
              expiresAt: "", revokedAt: formatTaipei(c.token_revoked_at),
              clickTotal: 0, lastClickedAtRaw: "",
            });
            g.clicks.push({
              displayName: s(c.display_name), userMasked: maskTailId(c.user_id),
              contextType: s(c.context_type), clickedAt: formatTaipei(c.clicked_at),
            });
            if (!g.lastClickedAtRaw) g.lastClickedAtRaw = s(c.clicked_at);
            if (g.clickTotal < g.clicks.length) g.clickTotal = g.clicks.length;
          }
          const tokenGroups = [...tokenGroupMap.values()]
            .sort((a, b) => String(b.lastClickedAtRaw || b.createdAtRaw)
              .localeCompare(String(a.lastClickedAtRaw || a.createdAtRaw)))
            .map(({ createdAtRaw, lastClickedAtRaw, ...g }) => g);
          // 最近事件顯示名稱：已見成員/點卡綁定/本地留名交叉補齊
          const eventNameMap = {};
          for (const m of seen) if (s(m.display_name)) eventNameMap[m.user_id] = s(m.display_name);
          for (const m of boundMembers) if (s(m.display_name) && !eventNameMap[m.user_id]) eventNameMap[m.user_id] = s(m.display_name);
          // 人員進出（v171）：表未建（尚無進出事件）回空，不擋明細
          let moveRows = [];
          try {
            await ensureGroupMemberMovesTable(env);
            moveRows = (await env.DB.prepare(
              `SELECT * FROM group_member_moves${gWhere} ORDER BY created_at DESC, id DESC LIMIT 200`
            ).bind(...gBind).all()).results;
          } catch (e) { if (!groupLogSchemaMissing(e)) throw e; }
          // 比對綁 LINE 名單：userId 已配對或名稱等於 line_name 者標稱呼
          const rosterByUser = {}, rosterByLineName = {};
          for (const bm of busRows) {
            if (bm.user_id) rosterByUser[bm.user_id] = s(bm.roster_name);
            if (s(bm.line_name)) rosterByLineName[s(bm.line_name)] = s(bm.roster_name);
          }
          const eventMissingIds = events.map((e) => e.user_id).filter((id) => id && !eventNameMap[id]);
          if (eventMissingIds.length) {
            const knownEv = await knownDisplayNames(env, eventMissingIds).catch(() => ({}));
            Object.assign(eventNameMap, knownEv);
          }
          return json({
            summary: false, groupId: onlyGroupId || "",
            lineTokenSet: Boolean(lineAccessToken(env)),
            nameBackfill,
            countSchemaReady,
            groups: chats.map((g) => {
              const counts = countsByGroup[g.group_id] || { seenTotal: 0, seenInGroup: 0 };
              const botCount = botCounts[g.group_id] ?? DEFAULT_BOT_COUNT;
              const memberCount = humanMemberCount(g.member_count, botCount);
              const seenSet = seenIdsByGroup[g.group_id] || new Set();
              const boundSet = boundIdsByGroup[g.group_id] || new Set();
              const memberSet = memberIdsByGroup[g.group_id] || new Set();
              const obtainedCount = new Set([...seenSet, ...memberSet]).size;
              return {
                groupId: g.group_id,
                groupMasked: maskTailId(g.group_id), botPresent: Number(g.bot_present) === 1,
                groupName: s(g.group_name), pictureUrl: s(g.picture_url),
                botCount, rawMemberCount: g.member_count == null ? null : Number(g.member_count),
                memberCount, summaryUpdatedAt: formatTaipei(g.summary_updated_at),
                summaryError: s(g.summary_error),
                seenTotal: counts.seenTotal, seenInGroup: counts.seenInGroup,
                seenLeft: counts.seenTotal - counts.seenInGroup,
                boundCount: boundSet.size, obtainedCount,
                missingCount: memberCount == null ? null
                  : Math.max(0, memberCount - obtainedCount),
                firstSeenAt: formatTaipei(g.first_seen_at), lastSeenAt: formatTaipei(g.last_seen_at),
                joinedAt: formatTaipei(g.joined_at), leftAt: formatTaipei(g.left_at),
                lastEventType: s(g.last_event_type),
                members: seenByGroup[g.group_id] || [],
                boundActivities: boundByGroup[g.group_id] || [],
              };
            }),
            memberMoves: moveRows.map((mv) => {
              const displayName = s(mv.display_name) ||
                (mv.user_id ? s(eventNameMap[mv.user_id]) : "");
              return {
                groupMasked: maskTailId(mv.group_id), type: mv.type,
                userMasked: mv.user_id ? maskTailId(mv.user_id) : "",
                displayName,
                rosterName: (mv.user_id && rosterByUser[mv.user_id]) ||
                  (displayName && rosterByLineName[displayName]) || "",
                createdAt: formatTaipei(mv.created_at),
              };
            }),
            events: events.map((e) => ({
              groupMasked: maskTailId(e.group_id), type: e.type,
              userMasked: e.user_id ? maskTailId(e.user_id) : "",
              displayName: e.user_id ? s(eventNameMap[e.user_id]) : "",
              createdAt: formatTaipei(e.created_at),
            })),
            activities: ongoing.map((a) => ({
              activityId: a.id, title: s(a.title), dateText: s(a.date_text),
              eventDate: s(a.event_date).slice(0, 10),
              boundGroupMasked: a.bound_group_id ? maskTailId(a.bound_group_id) : "",
            })),
            boundMembers: boundMembers.map((m) => ({
              activityId: m.activity_id, activityTitle: s(m.act_title),
              userId: m.user_id, userMasked: maskTailId(m.user_id),
              displayName: s(m.display_name), source: s(m.source),
              boundAt: formatTaipei(m.bound_at),
              groupCheck: s(m.group_check), checkedAt: formatTaipei(m.checked_at),
            })),
            managerTokens: managerTokens.map((tk) => ({
              token: tk.token, activityId: tk.activity_id, activityTitle: s(tk.act_title),
              purpose: tk.purpose, createdByName: s(tk.created_by_name),
              createdAt: formatTaipei(tk.created_at),
              expiresAt: formatTaipei(tk.expires_at), revokedAt: formatTaipei(tk.revoked_at),
            })),
            tokenGroups,
            clicks: clicks.map((c) => ({
              activityId: c.activity_id, activityTitle: s(c.act_title), pollId: c.poll_id,
              purpose: c.purpose, displayName: s(c.display_name),
              userMasked: maskTailId(c.user_id), contextType: s(c.context_type),
              clickedAt: formatTaipei(c.clicked_at),
            })),
          });
        } catch (err) {
          if (groupLogSchemaMissing(err)) throw new ApiError(503, GROUP_LOG_503);
          throw err;
        }
      }
      if (method === "POST" && path === "/api/admin/group-log/refresh-names") {
        // 補查還沒有顯示名稱的已見成員：本地已知名稱先補，再逐人打 LINE API
        // （含 profile fallback），失敗原因彙總回傳，不再吞掉。
        try {
          const r = await backfillGroupMemberNames(env, 50);
          return json({ ok: true, ...r });
        } catch (err) {
          if (groupLogSchemaMissing(err)) throw new ApiError(503, GROUP_LOG_503);
          throw err;
        }
      }

      // ===== 群組人數設定 v2（管理者）：bot 數/未列名不搭車/手動覆寫/不搭車名單 =====
      if (path.startsWith("/api/admin/group-count/")) {
        const countInt = (v, label) => {
          const n = Number(v);
          if (!Number.isInteger(n) || n < 0 || n > 999) {
            throw new ApiError(400, `${label}必須是 0～999 的整數`);
          }
          return n;
        };
        try {
          if (method === "PUT" && path === "/api/admin/group-count/group") {
            const groupId = cleanGroupId(body.groupId);
            if (!groupId) throw new ApiError(400, "缺少 groupId");
            const botCount = countInt(body.botCount, "bot 數");
            await env.DB.prepare(
              `INSERT INTO group_count_settings (group_id,bot_count,updated_at) VALUES (?,?,?)
               ON CONFLICT(group_id) DO UPDATE SET bot_count=excluded.bot_count,updated_at=excluded.updated_at`
            ).bind(groupId, botCount, nowIso()).run();
            ctx.waitUntil(purgeActivityCache(request, null));
            return json({ ok: true, groupId, botCount });
          }
          if (method === "PUT" && path === "/api/admin/group-count/activity") {
            const activityId = s(body.activityId).trim();
            if (!activityId) throw new ApiError(400, "缺少 activityId");
            const act = await getActivityRow(env, activityId);
            if (!act) throw new ApiError(404, "找不到這個活動");
            const cur = await env.DB.prepare(
              "SELECT * FROM activity_count_settings WHERE activity_id=?").bind(activityId).first();
            const unlisted = body.unlistedNoBus === undefined
              ? (Number(cur && cur.unlisted_no_bus) || 0)
              : countInt(body.unlistedNoBus, "未列名不搭車");
            const override = body.registrationOverride === undefined
              ? (cur && cur.registration_override === "force_open" ? "force_open" : "auto")
              : (body.registrationOverride === "force_open" ? "force_open"
                : body.registrationOverride === "auto" ? "auto" : null);
            if (!override) throw new ApiError(400, "registrationOverride 必須是 auto 或 force_open");
            await env.DB.prepare(
              `INSERT INTO activity_count_settings (activity_id,unlisted_no_bus,registration_override,updated_at)
               VALUES (?,?,?,?)
               ON CONFLICT(activity_id) DO UPDATE SET
                 unlisted_no_bus=excluded.unlisted_no_bus,
                 registration_override=excluded.registration_override,
                 updated_at=excluded.updated_at`
            ).bind(activityId, unlisted, override, nowIso()).run();
            ctx.waitUntil(purgeActivityCache(request, activityId));
            const seat = await seatStatusForActivity(env, act);
            return json({ ok: true, activityId, unlistedNoBus: unlisted,
              registrationOverride: override, seat });
          }
          if (method === "POST" && path === "/api/admin/group-count/no-bus") {
            const activityId = s(body.activityId).trim();
            const displayName = s(body.displayName).trim().slice(0, 100);
            if (!activityId || !displayName) throw new ApiError(400, "缺少 activityId 或 LINE 名稱");
            const act = await getActivityRow(env, activityId);
            if (!act) throw new ApiError(404, "找不到這個活動");
            const candidates = await noBusCandidates(env, activityId, displayName);
            const status = candidates.length === 1 ? "matched"
              : candidates.length > 1 ? "ambiguous" : "pending";
            const ins = await env.DB.prepare(
              `INSERT INTO activity_no_bus (activity_id,display_name,user_id,status,created_at,matched_at)
               VALUES (?,?,?,?,?,?) ON CONFLICT(activity_id,display_name) DO NOTHING`
            ).bind(activityId, displayName, status === "matched" ? candidates[0] : null,
              status, nowIso(), status === "matched" ? nowIso() : null).run();
            if (ins.meta.changes !== 1) throw new ApiError(409, "這個名稱已在不搭車名單中");
            ctx.waitUntil(purgeActivityCache(request, activityId));
            return json({ ok: true, id: Number(ins.meta.last_row_id), displayName,
              status, candidateCount: candidates.length });
          }
          const noBusIdMatch = path.match(/^\/api\/admin\/group-count\/no-bus\/(\d+)(\/confirm)?$/);
          if (noBusIdMatch && method === "DELETE" && !noBusIdMatch[2]) {
            const row = await env.DB.prepare("SELECT activity_id FROM activity_no_bus WHERE id=?")
              .bind(Number(noBusIdMatch[1])).first();
            if (!row) throw new ApiError(404, "找不到這筆不搭車名單");
            await env.DB.prepare("DELETE FROM activity_no_bus WHERE id=?")
              .bind(Number(noBusIdMatch[1])).run();
            ctx.waitUntil(purgeActivityCache(request, row.activity_id));
            return json({ ok: true });
          }
          if (noBusIdMatch && method === "POST" && noBusIdMatch[2]) {
            const userId = s(body.userId).trim();
            if (!userId) throw new ApiError(400, "缺少 userId");
            const row = await env.DB.prepare("SELECT * FROM activity_no_bus WHERE id=?")
              .bind(Number(noBusIdMatch[1])).first();
            if (!row) throw new ApiError(404, "找不到這筆不搭車名單");
            await env.DB.prepare(
              "UPDATE activity_no_bus SET user_id=?,status='matched',matched_at=? WHERE id=?"
            ).bind(userId, nowIso(), row.id).run();
            ctx.waitUntil(purgeActivityCache(request, row.activity_id));
            return json({ ok: true, id: Number(row.id), status: "matched" });
          }
          // 乘車名單：單筆新增／整批匯入（每行「稱呼|LINE名稱」，只寫名稱則兩者相同）／移除／同名確認
          const insertBusMember = async (activityId, rosterName, lineName) => {
            const maxRow = await env.DB.prepare(
              "SELECT COALESCE(MAX(sort_order),0) AS m FROM activity_bus_members WHERE activity_id=?"
            ).bind(activityId).first();
            const ins = await env.DB.prepare(
              `INSERT INTO activity_bus_members
                 (activity_id,roster_name,line_name,status,sort_order,created_at)
               VALUES (?,?,?,'pending',?,?)
               ON CONFLICT(activity_id,roster_name,line_name) DO NOTHING`
            ).bind(activityId, rosterName, lineName,
              (Number(maxRow && maxRow.m) || 0) + 1, nowIso()).run();
            if (ins.meta.changes !== 1) return { skipped: true };
            const id = Number(ins.meta.last_row_id);
            const status = await matchBusEntry(env,
              { id, activity_id: activityId, roster_name: rosterName, line_name: lineName });
            return { id, status };
          };
          if (method === "POST" && path === "/api/admin/group-count/bus-members/ocr") {
            const activityId = s(body.activityId).trim();
            if (!activityId) throw new ApiError(400, "缺少 activityId");
            const act = await getActivityRow(env, activityId);
            if (!act) throw new ApiError(404, "找不到這個活動");
            const groupImages = cleanOcrImages(body.groupImages, "群組成員截圖");
            const rosterImages = cleanOcrImages(body.rosterImages, "乘車名單截圖");
            if (!groupImages.length || !rosterImages.length)
              throw new ApiError(400, "請兩區都上傳截圖：LINE 群組成員截圖與乘車名單截圖（各可多張）");
            if (groupImages.length + rosterImages.length > 20)
              throw new ApiError(400, "一次最多 20 張截圖，請分批辨識");
            const r = await geminiRosterMatch(env, groupImages, rosterImages);
            return json({ ok: true, activityId, ...r });
          }
          if (method === "POST" && path === "/api/admin/group-count/bus-members/import") {
            const activityId = s(body.activityId).trim();
            if (!activityId) throw new ApiError(400, "缺少 activityId");
            const act = await getActivityRow(env, activityId);
            if (!act) throw new ApiError(404, "找不到這個活動");
            // v206 roster_name=null（只有 line_name）可先匯入：稱呼留空佔位，
            // 之後乘車名單配對匯入同 line_name 時補上稱呼、更新同一筆不重複。
            const rawEntries = Array.isArray(body.entries)
              ? body.entries.map((e) => ({
                  rosterName: s(e && (e.rosterName ?? e.roster_name)).trim().slice(0, 100),
                  lineName: s(e && (e.lineName ?? e.line_name)).trim().slice(0, 100),
                })).filter((e) => e.rosterName || e.lineName)
              : s(body.text).split(/\r?\n/).map((x) => x.trim()).filter(Boolean).map((line) => {
                  const parts = line.split(/[|\t]/).map((x) => x.trim());
                  return { rosterName: (parts[0] || "").slice(0, 100),
                    lineName: (parts[1] || parts[0] || "").slice(0, 100) };
                }).filter((e) => e.rosterName || e.lineName);
            const lines = rawEntries.slice(0, 500);
            if (!lines.length) throw new ApiError(400, "沒有可匯入的名單");
            // 匯入模式：append 累積（預設，去重累加）／replace 取代（清舊名單後匯入，
            // DELETE 與 INSERT 同一 D1 batch 原子完成，失敗不留空名單；已綁 userId
            // 隨舊名單清除，匯入時自動再配對）。
            const replaceMode = s(body.mode) === "replace";
            // 批次匯入（v185）：舊版逐筆 INSERT＋逐筆比對，每筆約 9 次 D1 往返，
            // 163 筆逾 1400 次循序查詢超過前端 15 秒逾時。改為：既有名單與候選
            // 一次載入記憶體比對，新筆連同配對結果以 D1 batch 一次寫入。
            // 重複匯入冪等：已存在（稱呼+LINE名稱相同）直接略過。
            const summary = { added: 0, updated: 0, skipped: 0, matched: 0, pending: 0, ambiguous: 0, cleared: 0 };
            const parsed = [];
            const seenPair = new Set();
            for (const e of lines) {
              const rosterName = e.rosterName;
              const lineName = e.lineName || e.rosterName;
              if (!lineName) { summary.skipped++; continue; }
              const key = rosterName + "\u0000" + lineName;
              if (seenPair.has(key)) { summary.skipped++; continue; }
              // 同批已有真稱呼同 line_name 時，空稱呼佔位筆不另建
              if (!rosterName && parsed.some((p) => p.rosterName && p.lineName === lineName)) {
                summary.skipped++; continue;
              }
              // 真稱呼在佔位筆之後出現：移除佔位筆、只留真稱呼
              if (rosterName) {
                const pi = parsed.findIndex((p) => !p.rosterName && p.lineName === lineName);
                if (pi >= 0) { parsed.splice(pi, 1); summary.skipped++; }
              }
              seenPair.add(key);
              parsed.push({ rosterName, lineName });
            }
            if (!parsed.length) throw new ApiError(400, "沒有可匯入的名單");
            const { results: existingAll } = await env.DB.prepare(
              "SELECT id,roster_name,line_name,status,user_id,sort_order FROM activity_bus_members WHERE activity_id=?"
            ).bind(activityId).all();
            // 取代模式：比對視同無既有名單（舊綁定不保留），舊筆數記 cleared
            const existing = replaceMode ? [] : existingAll;
            if (replaceMode) summary.cleared = existingAll.length;
            const existingPair = new Set(existing.map((r) => s(r.roster_name) + "\u0000" + s(r.line_name)));
            const existingByLine = new Map();
            for (const r of existing) {
              const ln = s(r.line_name);
              if (!existingByLine.has(ln)) existingByLine.set(ln, []);
              existingByLine.get(ln).push(r);
            }
            // 空稱呼佔位筆被真稱呼配對：更新 roster_name（保留 user_id/status）
            const updateStmts = [];
            const fresh = parsed.filter((p) => {
              if (existingPair.has(p.rosterName + "\u0000" + p.lineName)) { summary.skipped++; return false; }
              const sameLineRows = existingByLine.get(p.lineName) || [];
              if (!p.rosterName && sameLineRows.length) { summary.skipped++; return false; }
              if (p.rosterName) {
                const ph = sameLineRows.find((r) => !s(r.roster_name).trim());
                if (ph) {
                  updateStmts.push(env.DB.prepare(
                    "UPDATE activity_bus_members SET roster_name=? WHERE id=? AND roster_name=''"
                  ).bind(p.rosterName, ph.id));
                  ph.roster_name = p.rosterName;
                  summary.updated++;
                  return false;
                }
              }
              return true;
            });
            // 候選一次載入：綁定群組已見成員＋活動成員＋網頁報名，名稱→userId 集合
            const candByName = new Map();
            const addCand = (name, userId) => {
              const n = s(name).trim();
              if (!n || !userId) return;
              if (!candByName.has(n)) candByName.set(n, new Set());
              candByName.get(n).add(userId);
            };
            const bound = await boundGroupRow(env, activityId).catch(() => null);
            const candQueries = [];
            if (bound) candQueries.push({
              sql: "SELECT display_name,user_id FROM group_members_seen WHERE group_id=? AND left_at IS NULL",
              binds: [bound.group_id] });
            candQueries.push(
              { sql: "SELECT display_name,user_id FROM activity_members WHERE activity_id=?", binds: [activityId] },
              { sql: "SELECT display_name,user_id FROM registrations WHERE activity_id=?", binds: [activityId] });
            for (const q of candQueries) {
              try {
                const { results } = await env.DB.prepare(q.sql).bind(...q.binds).all();
                for (const r of results) addCand(r.display_name, r.user_id);
              } catch { /* 表未建就略過該來源 */ }
            }
            const candidatesFor = (lineName) => {
              // 名稱以 … 結尾（截圖比對截斷）時改前綴比對，與 noBusCandidates 一致
              if (/[…]$|\.\.\.$/.test(lineName)) {
                const prefix = lineName.replace(/[…]$|\.\.\.$/, "");
                const ids = new Set();
                for (const [name, set] of candByName)
                  if (name.startsWith(prefix)) for (const id of set) ids.add(id);
                return [...ids];
              }
              return [...(candByName.get(lineName) || [])];
            };
            // 同 line_name 筆數（既有＋本次新筆）與已配對 userId，記憶體內逐筆判定
            const lineCount = new Map();
            for (const r of existing) lineCount.set(s(r.line_name), (lineCount.get(s(r.line_name)) || 0) + 1);
            for (const p of fresh) lineCount.set(p.lineName, (lineCount.get(p.lineName) || 0) + 1);
            const takenIds = new Set(existing
              .filter((r) => r.status === "matched" && r.user_id).map((r) => r.user_id));
            let sortOrder = existing.reduce((m, r) => Math.max(m, Number(r.sort_order) || 0), 0);
            const now = nowIso();
            const insertStmts = [];
            for (const p of fresh) {
              let candidates = candidatesFor(p.lineName).filter((id) => !takenIds.has(id));
              const sameLine = lineCount.get(p.lineName) || 1;
              const status = (candidates.length === 1 && sameLine <= 1) ? "matched"
                : (candidates.length > 1 || (candidates.length === 1 && sameLine > 1)) ? "ambiguous"
                : "pending";
              if (status === "matched") takenIds.add(candidates[0]);
              summary.added++; summary[status]++;
              insertStmts.push(env.DB.prepare(
                `INSERT INTO activity_bus_members
                   (activity_id,roster_name,line_name,status,user_id,matched_at,sort_order,created_at)
                 VALUES (?,?,?,?,?,?,?,?)
                 ON CONFLICT(activity_id,roster_name,line_name) DO NOTHING`
              ).bind(activityId, p.rosterName, p.lineName, status,
                status === "matched" ? candidates[0] : null,
                status === "matched" ? now : null, ++sortOrder, now));
            }
            if (replaceMode) {
              // DELETE＋全部 INSERT 同一 batch：D1 batch 為交易，任一失敗全數回復
              await env.DB.batch([
                env.DB.prepare("DELETE FROM activity_bus_members WHERE activity_id=?").bind(activityId),
                ...insertStmts]);
            } else {
              const allStmts = [...updateStmts, ...insertStmts];
              for (let i = 0; i < allStmts.length; i += 50)
                await env.DB.batch(allStmts.slice(i, i + 50));
            }
            // 同 line_name 多筆時，先前已配對者也要降為待確認（兩位 Jeff 情境）：
            // 本次新筆因 sameLine>1 不會配對，只需處理既有已配對列，批次更新。
            const demoteStmts = [];
            const byLine = new Map();
            for (const r of existing) {
              const ln = s(r.line_name);
              if (!byLine.has(ln)) byLine.set(ln, []);
              byLine.get(ln).push(r);
            }
            for (const [ln, rows] of byLine) {
              const total = lineCount.get(ln) || rows.length;
              if (total <= 1) continue;
              const matchedRows = rows.filter((r) => r.status === "matched");
              const distinctUsers = [...new Set(matchedRows.map((r) => r.user_id))];
              if (matchedRows.length >= 1 && distinctUsers.length < total)
                for (const r of matchedRows)
                  demoteStmts.push(env.DB.prepare(
                    "UPDATE activity_bus_members SET user_id=NULL,status='ambiguous',matched_at=NULL WHERE id=?"
                  ).bind(r.id));
            }
            for (let i = 0; i < demoteStmts.length; i += 50)
              await env.DB.batch(demoteStmts.slice(i, i + 50));
            ctx.waitUntil(purgeActivityCache(request, activityId));
            return json({ ok: true, activityId, total: lines.length, ...summary });
          }
          if (method === "POST" && path === "/api/admin/group-count/bus-members") {
            const activityId = s(body.activityId).trim();
            const rosterName = s(body.rosterName).trim().slice(0, 100);
            const lineName = (s(body.lineName).trim() || rosterName).slice(0, 100);
            if (!activityId || !rosterName) throw new ApiError(400, "缺少 activityId 或稱呼");
            const act = await getActivityRow(env, activityId);
            if (!act) throw new ApiError(404, "找不到這個活動");
            const r = await insertBusMember(activityId, rosterName, lineName);
            if (r.skipped) throw new ApiError(409, "這位已在乘車名單中");
            ctx.waitUntil(purgeActivityCache(request, activityId));
            return json({ ok: true, ...r, rosterName, lineName });
          }
                    const busIdMatch = path.match(/^\/api\/admin\/group-count\/bus-members\/(\d+)(\/confirm)?$/);
          if (busIdMatch && method === "PUT" && !busIdMatch[2]) {
            const row = await env.DB.prepare("SELECT * FROM activity_bus_members WHERE id=?")
              .bind(Number(busIdMatch[1])).first();
            if (!row) throw new ApiError(404, "找不到這筆綁 LINE 名單");
            const rosterName = (s(body.rosterName).trim() || s(row.roster_name)).slice(0, 100);
            const lineName = (s(body.lineName).trim() || rosterName).slice(0, 100);
            const dup = await env.DB.prepare(
              "SELECT id FROM activity_bus_members WHERE activity_id=? AND roster_name=? AND line_name=? AND id<>?"
            ).bind(row.activity_id, rosterName, lineName, row.id).first();
            if (dup) throw new ApiError(409, "已有相同稱呼與 LINE 名稱的另一筆");
            await env.DB.prepare(
              "UPDATE activity_bus_members SET roster_name=?,line_name=? WHERE id=?"
            ).bind(rosterName, lineName, row.id).run();
            // 已綁定不丟綁定（成員改名也保留 userId）；未綁定改名後立即重配
            let status = s(row.status) || "pending";
            if (status !== "matched") {
              status = await matchBusEntry(env,
                { id: row.id, activity_id: row.activity_id, roster_name: rosterName, line_name: lineName });
            }
            ctx.waitUntil(purgeActivityCache(request, row.activity_id));
            return json({ ok: true, id: Number(row.id), rosterName, lineName, status });
          }
          if (busIdMatch && method === "DELETE" && !busIdMatch[2]) {
            const row = await env.DB.prepare("SELECT activity_id FROM activity_bus_members WHERE id=?")
              .bind(Number(busIdMatch[1])).first();
            if (!row) throw new ApiError(404, "找不到這筆乘車名單");
            await env.DB.prepare("DELETE FROM activity_bus_members WHERE id=?")
              .bind(Number(busIdMatch[1])).run();
            ctx.waitUntil(purgeActivityCache(request, row.activity_id));
            return json({ ok: true });
          }
          if (busIdMatch && method === "POST" && busIdMatch[2]) {
            const userId = s(body.userId).trim();
            if (!userId) throw new ApiError(400, "缺少 userId");
            const row = await env.DB.prepare("SELECT * FROM activity_bus_members WHERE id=?")
              .bind(Number(busIdMatch[1])).first();
            if (!row) throw new ApiError(404, "找不到這筆乘車名單");
            await env.DB.prepare(
              "UPDATE activity_bus_members SET user_id=?,status='matched',matched_at=? WHERE id=?"
            ).bind(userId, nowIso(), row.id).run();
            ctx.waitUntil(purgeActivityCache(request, row.activity_id));
            return json({ ok: true, id: Number(row.id), status: "matched" });
          }
        } catch (err) {
          if (busSchemaMissing(err)) throw new ApiError(503, BUS_ROSTER_503);
          if (groupCountSchemaMissing(err)) throw new ApiError(503, GROUP_COUNT_503);
          throw err;
        }
        throw new ApiError(404, "找不到這個端點");
      }


      // ===== 第二期管理者 =====
      if (method === "POST" && id && seg[3] === "checkin-rounds" && seg.length === 4) {
        if (!body.checkinType) throw new ApiError(400, "缺少必要欄位");
        const maxRow = await env.DB.prepare(
          "SELECT COALESCE(MAX(round_number),0) AS m FROM checkin_rounds WHERE activity_id=?"
        ).bind(id).first();
        const roundNumber = Number(maxRow.m) + 1;
        const labels = busLabelsFor(body.busCount, body.busLabelStyle);
        const startIso = resolveCheckinDateTime(body.startTime);
        const endIso = new Date(new Date(startIso).getTime() + (Number(body.afterMinutes) || 10) * 60000).toISOString();
        await env.DB.prepare(
          `INSERT INTO checkin_rounds (activity_id,round_number,checkin_type,bus_count,bus_label_style,bus_labels,
             start_time,end_time,stagger_minutes,early_minutes,expected_counts,public_status,created_at,created_by)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        ).bind(id, roundNumber, s(body.checkinType), Number(body.busCount) || 1, s(body.busLabelStyle),
          labels.join(","), startIso, endIso, Number(body.staggerMinutes) || 0, Number(body.earlyMinutes) || 0,
          typeof body.expectedCounts === "string" ? body.expectedCounts : JSON.stringify(body.expectedCounts || {}),
          body.publicStatus ? 1 : 0, nowIso(), user.userId).run();
        return json({ ok: true, roundNumber, busLabels: labels, startTime: startIso, endTime: endIso });
      }
      if (method === "PUT" && id && seg[3] === "checkin-rounds" && seg[5] === "public") {
        const res = await env.DB.prepare(
          "UPDATE checkin_rounds SET public_status=? WHERE activity_id=? AND round_number=?"
        ).bind(body.publicStatus ? 1 : 0, id, Number(seg[4])).run();
        if (res.meta.changes !== 1) throw new ApiError(404, "找不到這次報到調查");
        return json({ ok: true, publicStatus: !!body.publicStatus });
      }
      if (method === "GET" && id && seg[3] === "checkin-rounds" && seg[5] === "status") {
        const round = await getRoundRow(env, id, seg[4]);
        if (!round) throw new ApiError(404, "找不到這次報到調查");
        const [cs, ds] = await Promise.all([
          env.DB.prepare("SELECT * FROM checkins WHERE activity_id=? AND round_number=? ORDER BY created_at").bind(id, Number(seg[4])).all(),
          env.DB.prepare("SELECT * FROM checkin_delays WHERE activity_id=? AND round_number=? ORDER BY created_at").bind(id, Number(seg[4])).all(),
        ]);
        const latest = (rows) => { const m = {}; for (const r of rows) m[r.user_id] = r; return Object.values(m); };
        const delayByUser = {};
        for (const r of latest(ds.results)) delayByUser[r.user_id] = {
          delayMinutes:Number(r.delay_minutes)||0, rosterNumber:s(r.roster_number),
          busLabel:s(r.bus_label), roundNumber:Number(r.round_number), createdAt:formatTaipei(r.created_at),
        };
        const list = latest(cs.results).map((r) => ({
          activityId:id, roundNumber:Number(r.round_number), busLabel:s(r.bus_label), userId:r.user_id,
          displayName:s(r.display_name), rosterNumber:s(r.roster_number), createdAt:formatTaipei(r.created_at),
          delay: delayByUser[r.user_id] || null,
        }));
        const byBus = {};
        for (const o of list) (byBus[o.busLabel || "(未指定車次)"] ||= []).push(o);
        const delays = latest(ds.results).map((r) => ({
          activityId:id, roundNumber:Number(r.round_number), busLabel:s(r.bus_label), userId:r.user_id,
          displayName:s(r.display_name), delayMinutes:Number(r.delay_minutes)||0,
          rosterNumber:s(r.roster_number), createdAt:formatTaipei(r.created_at),
        }));
        return json({ total: list.length, byBus, delays });
      }
      if (method === "GET" && id && seg[3] === "checkin-names") {
        const [cs, ds] = await Promise.all([
          env.DB.prepare("SELECT user_id,display_name FROM checkins WHERE activity_id=?").bind(id).all(),
          env.DB.prepare("SELECT user_id,display_name FROM checkin_delays WHERE activity_id=?").bind(id).all(),
        ]);
        const names = {};
        for (const r of [...cs.results, ...ds.results]) names[await checkinUserCode(r.user_id)] = s(r.display_name);
        return json(names);
      }
      if (method === "GET" && id && seg[3] === "checkin-rounds" && seg[5] === "missing") {
        const round = roundToObj(await getRoundRow(env, id, seg[4]));
        if (!round) throw new ApiError(404, "找不到這次報到調查");
        const [{ results }, delayRes] = await Promise.all([
          env.DB.prepare(
            "SELECT round_number,bus_label,roster_number,display_name,created_at FROM checkins WHERE activity_id=?"
          ).bind(id).all(),
          env.DB.prepare(
            "SELECT * FROM checkin_delays WHERE activity_id=? AND round_number=? ORDER BY created_at"
          ).bind(id, Number(seg[4])).all(),
        ]);
        const delayByBusRoster = {};
        for (const r of delayRes.results) {
          const key = `${s(r.bus_label)}|${s(r.roster_number).trim()}`;
          delayByBusRoster[key] = {
            delayMinutes:Number(r.delay_minutes)||0, rosterNumber:s(r.roster_number),
            busLabel:s(r.bus_label), roundNumber:Number(r.round_number), createdAt:formatTaipei(r.created_at),
          };
        }
        const present = {}, history = {};
        for (const r of results) {
          const bus = s(r.bus_label), num = s(r.roster_number).trim();
          if (!num) continue;
          if (Number(r.round_number) === Number(seg[4])) (present[bus] ||= new Set()).add(num);
          history[bus] ||= {};
          if (!history[bus][num] || r.created_at > history[bus][num].t) history[bus][num] = { name: s(r.display_name), t: r.created_at };
        }
        const byBus = {};
        for (const bus of round.busLabels) {
          const count = Number(round.expectedCounts[bus]) || 0;
          if (!count) continue;
          const missing = [];
          for (let i = 1; i <= count; i++) {
            if (present[bus] && present[bus].has(String(i))) continue;
            missing.push({ rosterNumber: i, displayName: history[bus]?.[String(i)]?.name || "",
              delay: delayByBusRoster[`${bus}|${i}`] || null });
          }
          if (missing.length) byBus[bus] = missing;
        }
        return json({ byBus });
      }
      if (method === "PUT" && id && seg[3] === "rosters") {
        const buses = body.buses || {};
        const busKeys = Object.keys(buses);
        if (!busKeys.length) throw new ApiError(400, "缺少乘客名單");
        const clean = (v) => s(v).trim();
        const stmts = [];
        for (const bus of busKeys) {
          const b = buses[bus] || {};
          const passengers = (b.passengers || []).map((x) => ({
            no: Number(x.no) || 0, name: clean(x.name), note: clean(x.note),
            leader: !!x.leader, noBus: !!x.noBus,
            roomNo: x.roomNo == null || x.roomNo === "" ? null : Number(x.roomNo),
            roomType: x.roomType ? clean(x.roomType) : null,
            roomSize: Number(x.roomSize) || 0,
            roommates: Array.isArray(x.roommates) ? x.roommates.map(Number).filter(Boolean) : [],
          })).filter((x) => x.no > 0 && x.name);
          if (!passengers.length) throw new ApiError(400, `${bus} 車沒有任何乘客`);
          const leader = passengers.find((x) => x.leader);
          stmts.push(env.DB.prepare(
            `INSERT INTO rosters (activity_id,bus_label,title,leader_no,passengers,updated_at,updated_by)
             VALUES (?,?,?,?,?,?,?)
             ON CONFLICT(activity_id,bus_label) DO UPDATE SET title=excluded.title,leader_no=excluded.leader_no,
               passengers=excluded.passengers,updated_at=excluded.updated_at,updated_by=excluded.updated_by`
          ).bind(id, clean(bus), clean(b.title), leader ? leader.no : null,
            JSON.stringify(passengers), nowIso(), displayName));
        }
        await env.DB.batch(stmts);
        return json({ ok: true, buses: busKeys });
      }

      if (method === "GET" && path === "/api/activities/next-id") {
        const { results } = await env.DB.prepare("SELECT id FROM activities").all();
        let max = 0;
        for (const r of results) {
          const m = s(r.id).match(/^trip(\d+)$/i);
          if (m) max = Math.max(max, parseInt(m[1], 10));
        }
        return json({ id: `trip${String(max + 1).padStart(3, "0")}` });
      }
      if (method === "POST" && path === "/api/activities") {
        await ensureActivityBankColumns(env).catch(() => {});
        await ensureActivityOriginalColumn(env).catch(() => {});
        const newId = s(body.id).trim();
        if (!newId) throw new ApiError(400, "缺少活動代碼 id");
        const fields = activityFieldsFromBody(body);
        await applyJoinedTotal(env, body, fields, null);
        const cols = ["id", ...Object.keys(fields), "created_at", "updated_at"];
        try {
          await env.DB.prepare(`INSERT INTO activities (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
            .bind(newId, ...Object.values(fields), nowIso(), nowIso()).run();
        } catch (e) {
          if (String(e).includes("UNIQUE")) throw new ApiError(409, "活動代碼已存在");
          throw e;
        }
        ctx.waitUntil(purgeActivityCache(request, newId));
        return json({ ok: true, id: newId, joined: fields.baseline_joined || 0, baselineJoined: fields.baseline_joined || 0 });
      }
      // 當日行程頁管理員直接編輯主行程：只改該天文字，不碰其他欄位
      // （避免整包 PATCH 把 bankInfo/groupUrl 等未帶欄位洗掉）。
      if (method === "PATCH" && id && seg[3] === "day-itinerary" && seg.length === 4) {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動");
        const dayNumber = Number(body.dayNumber);
        if (!Number.isInteger(dayNumber) || dayNumber < 1 || dayNumber > 10) {
          throw new ApiError(400, "天數不正確");
        }
        if (typeof body.text !== "string") throw new ApiError(400, "缺少行程文字");
        const text = body.text.replace(/\r\n?/g, "\n");
        if (text.length > 20000) throw new ApiError(400, "行程文字太長");
        const totalDays = Number(act.days) || 0;
        if (totalDays > 0) {
          if (dayNumber > totalDays) throw new ApiError(400, `這個活動只有 ${totalDays} 天`);
          let daysArr = [];
          try { daysArr = JSON.parse(act.itinerary_days || "[]"); } catch { daysArr = []; }
          if (!Array.isArray(daysArr)) daysArr = [];
          while (daysArr.length < 10) daysArr.push("");
          daysArr[dayNumber - 1] = text;
          await env.DB.prepare("UPDATE activities SET itinerary_days=?,updated_at=? WHERE id=?")
            .bind(JSON.stringify(daysArr.map((x) => s(x))), nowIso(), id).run();
          ctx.waitUntil(purgeActivityCache(request, id));
          return json({ ok: true, dayNumber, format: "days" });
        }
        // 舊格式：itinerary 以 || 分隔逐日，只換該段，其餘段原樣保留
        const chunks = s(act.itinerary).split("||").map((x) => x.trim()).filter(Boolean);
        if (!chunks.length) throw new ApiError(400, "這個活動還沒有行程，請先在編輯活動頁建立");
        if (dayNumber > chunks.length) throw new ApiError(400, `這個活動只有 ${chunks.length} 天行程`);
        if (text.includes("||")) throw new ApiError(400, "舊格式行程不能包含 ||（那是分天符號）");
        chunks[dayNumber - 1] = text.trim();
        await env.DB.prepare("UPDATE activities SET itinerary=?,updated_at=? WHERE id=?")
          .bind(chunks.join("\n||\n"), nowIso(), id).run();
        ctx.waitUntil(purgeActivityCache(request, id));
        return json({ ok: true, dayNumber, format: "legacy" });
      }
      if (method === "PATCH" && id && seg.length === 3) {
        await ensureActivityBankColumns(env).catch(() => {});
        await ensureActivityOriginalColumn(env).catch(() => {});
        const fields = activityFieldsFromBody(body);
        await applyJoinedTotal(env, body, fields, id);
        const keys = Object.keys(fields);
        if (!keys.length) throw new ApiError(400, "沒有可更新的欄位");
        const res = await env.DB.prepare(
          `UPDATE activities SET ${keys.map((k) => `${k}=?`).join(",")},updated_at=? WHERE id=?`
        ).bind(...Object.values(fields), nowIso(), id).run();
        if (res.meta.changes !== 1) throw new ApiError(404, "找不到這個活動代碼");
        ctx.waitUntil(purgeActivityCache(request, id));
        const updated = await getActivityRow(env, id);
        return json({
          ok: true,
          joined: updated ? Number(updated.joined) || 0 : null,
          baselineJoined: updated ? Number(updated.baseline_joined) || 0 : null,
          registeredCount: updated ? Number(updated.registered_count) || 0 : null,
        });
      }
      if (method === "DELETE" && id && seg.length === 3) {
        const act = await getActivityRow(env, id);
        if (!act) throw new ApiError(404, "找不到這個活動代碼");
        try {
          await env.DB.batch([
            env.DB.prepare("DELETE FROM poll_entries WHERE poll_id IN (SELECT id FROM polls WHERE activity_id=?)").bind(id),
            env.DB.prepare("DELETE FROM poll_events WHERE poll_id IN (SELECT id FROM polls WHERE activity_id=?)").bind(id),
            env.DB.prepare("DELETE FROM polls WHERE activity_id=?").bind(id),
          ]);
        } catch (e) { if (!pollTableMissing(e)) throw e; }
        try {
          await env.DB.batch([
            env.DB.prepare("DELETE FROM share_token_clicks WHERE activity_id=?").bind(id),
            env.DB.prepare("DELETE FROM share_tokens WHERE activity_id=?").bind(id),
            env.DB.prepare("DELETE FROM activity_group_bindings WHERE activity_id=?").bind(id),
            env.DB.prepare("DELETE FROM activity_members WHERE activity_id=?").bind(id),
            env.DB.prepare("DELETE FROM activity_member_checks WHERE activity_id=?").bind(id),
            env.DB.prepare("DELETE FROM leader_applications WHERE activity_id=?").bind(id),
          ]);
        } catch (e) { if (!groupLogSchemaMissing(e) && !groupSchemaMissing(e)) throw e; }
        try {
          await env.DB.batch([
            env.DB.prepare("DELETE FROM activity_no_bus WHERE activity_id=?").bind(id),
            env.DB.prepare("DELETE FROM activity_count_settings WHERE activity_id=?").bind(id),
          ]);
        } catch (e) { if (!groupCountSchemaMissing(e)) throw e; }
        try {
          await env.DB.prepare("DELETE FROM activity_bus_members WHERE activity_id=?").bind(id).run();
        } catch (e) { if (!busSchemaMissing(e)) throw e; }
        // 連帶刪除報名/候補/付款/造訪紀錄（registrations、waitlist 有外鍵參照，
        // 不先刪會刪不掉活動；visits 一併刪避免留下指向不存在活動的孤兒列，
        // 代價是該活動的閱讀/分享統計一併消失）。batch 為原子操作。
        const results = await env.DB.batch([
          env.DB.prepare("DELETE FROM registrations WHERE activity_id=?").bind(id),
          env.DB.prepare("DELETE FROM waitlist WHERE activity_id=?").bind(id),
          env.DB.prepare("DELETE FROM payments WHERE activity_id=?").bind(id),
          env.DB.prepare("DELETE FROM visits WHERE activity_id=?").bind(id),
          env.DB.prepare("DELETE FROM checkins WHERE activity_id=?").bind(id),
          env.DB.prepare("DELETE FROM checkin_delays WHERE activity_id=?").bind(id),
          env.DB.prepare("DELETE FROM checkin_rounds WHERE activity_id=?").bind(id),
          env.DB.prepare("DELETE FROM rosters WHERE activity_id=?").bind(id),
          env.DB.prepare("DELETE FROM activities WHERE id=?").bind(id),
        ]);
        ctx.waitUntil(purgeActivityCache(request, id));
        return json({
          ok: true, id, title: s(act.title),
          deleted: {
            registrations: results[0].meta.changes,
            waitlist: results[1].meta.changes,
            payments: results[2].meta.changes,
            visits: results[3].meta.changes,
            activities: results[8].meta.changes,
          },
        });
      }
      if (method === "GET" && id && seg[3] === "registrations") {
        let regRows;
        try {
          regRows = (await env.DB.prepare(
            "SELECT user_id,display_name,source,created_at,group_check FROM registrations WHERE activity_id=? ORDER BY created_at DESC"
          ).bind(id).all()).results;
        } catch (err) {
          if (!groupLogSchemaMissing(err)) throw err;
          regRows = (await env.DB.prepare(
            "SELECT user_id,display_name,source,created_at FROM registrations WHERE activity_id=? ORDER BY created_at DESC"
          ).bind(id).all()).results;
        }
        await refreshUnknownGroupChecks(env, id, regRows,
          "UPDATE registrations SET group_check=? WHERE activity_id=? AND user_id=?", [id])
          .catch(() => {});
        const regMemberSources = await memberSourceMap(env, id).catch(() => ({}));
        const [delayRes] = await Promise.all([
          env.DB.prepare(
            "SELECT * FROM checkin_delays WHERE activity_id=? ORDER BY created_at"
          ).bind(id).all(),
        ]);
        const delayByUser = {};
        for (const r of delayRes.results) delayByUser[r.user_id] = {
          delayMinutes:Number(r.delay_minutes)||0, rosterNumber:s(r.roster_number),
          busLabel:s(r.bus_label), roundNumber:Number(r.round_number), createdAt:formatTaipei(r.created_at),
        };
        return json(regRows.map((r) => ({
          userId: r.user_id, displayName: s(r.display_name), source: r.source, joinedAt: formatTaipei(r.created_at),
          groupCheck: r.group_check || null,
          inGroup: r.group_check === "member",
          memberSource: regMemberSources[r.user_id] || null,
          delay: delayByUser[r.user_id] || null,
        })));
      }
      if (method === "GET" && ((id && seg[3] === "waitlist" && seg.length === 4) || path === "/api/waitlist")) {
        await expireWaitlist(env, null, null);
        const q = id
          ? env.DB.prepare("SELECT * FROM waitlist WHERE activity_id=? ORDER BY created_at").bind(id)
          : env.DB.prepare("SELECT * FROM waitlist ORDER BY activity_id,created_at");
        const { results } = await q.all();
        return json(results.map((r) => ({
          activityId: r.activity_id, userId: r.user_id, displayName: s(r.display_name), status: r.status,
          createdAt: formatTaipei(r.created_at), notifiedAt: formatTaipei(r.notified_at),
          respondedAt: formatTaipei(r.responded_at),
        })));
      }
      if (method === "GET" && id && seg[3] === "waitlist-count") {
        await expireWaitlist(env, null, null);
        const row = await env.DB.prepare(
          "SELECT COUNT(*) AS c FROM waitlist WHERE activity_id=? AND status IN ('waiting','notified')"
        ).bind(id).first();
        return json({ count: Number(row.c) || 0 });
      }
      if (method === "POST" && id && seg[3] === "waitlist" && seg[4] === "notify") {
        const targetUserId = s(body.targetUserId);
        if (!targetUserId) throw new ApiError(400, "缺少 targetUserId");
        const wl = await env.DB.prepare("SELECT display_name FROM waitlist WHERE activity_id=? AND user_id=?")
          .bind(id, targetUserId).first();
        if (!wl) throw new ApiError(404, "找不到候補紀錄");
        await env.DB.prepare("UPDATE waitlist SET status='notified',notified_at=? WHERE activity_id=? AND user_id=?")
          .bind(nowIso(), id, targetUserId).run();
        await logVisit(env, {
          activityId: id, userId: user.userId, displayName, action: "notified",
          refUserId: targetUserId, refDisplayName: wl.display_name,
        });
        const act = await getActivityRow(env, id);
        const titleWithDate = act ? `${s(act.date_text)}｜${s(act.title)}` : id;
        const site = (env.SITE_URL || url.origin).replace(/\/$/, "");
        const confirmUrl = `${site}/confirm.html?activityId=${encodeURIComponent(id)}`;
        const push = await pushFlex(env, targetUserId, {
          type: "bubble",
          body: { type: "box", layout: "vertical", spacing: "sm", contents: [
            { type: "text", text: "名額釋出通知", weight: "bold", size: "lg" },
            { type: "text", text: `「${titleWithDate}」目前已有名額釋出`, wrap: true },
            { type: "text", text: "請點下方按鈕回覆是否加入", size: "sm", color: "#888888", wrap: true },
            { type: "text", text: `請於 ${NOTIFY_EXPIRE_HOURS} 小時內回覆，逾時視為放棄名額`, size: "xs", color: "#D8572A", wrap: true, margin: "md" },
          ]},
          footer: { type: "box", layout: "vertical", contents: [
            { type: "button", style: "primary", color: "#17233D",
              action: { type: "uri", label: "回覆是否加入", uri: confirmUrl } },
          ]},
        }, `「${titleWithDate}」名額釋出通知，請於${NOTIFY_EXPIRE_HOURS}小時內點擊回覆`);
        return json({ ok: true, push });
      }
      if (method === "GET" && id && seg[3] === "payments") {
        await requireManager(env, user); // 繳費名單管理者限定（v171 後端驗證，非管理者 403）
        const { results } = await env.DB.prepare(
          "SELECT * FROM payments WHERE activity_id=? ORDER BY created_at DESC"
        ).bind(id).all();
        return json(results.map((r) => ({
          activityId: r.activity_id, userId: r.user_id, displayName: s(r.display_name),
          method: r.method, last4: s(r.last4), last5: s(r.last4),
          createdAt: formatTaipei(r.created_at), updatedAt: formatTaipei(r.updated_at),
        })));
      }
      if (method === "GET" && id && seg[3] === "visits") {
        const { results } = await env.DB.prepare(
          `SELECT v.*,a.title AS act_title,a.date_text AS act_date FROM visits v
           LEFT JOIN activities a ON a.id=v.activity_id WHERE v.activity_id=? ORDER BY v.ts DESC LIMIT 1000`
        ).bind(id).all();
        return json(results.map((r) => ({
          timestamp: formatTaipei(r.ts), rawTime: new Date(r.ts).getTime() || 0,
          userId: r.user_id, displayName: s(r.display_name), activityId: r.activity_id,
          activityTitle: r.act_title || r.activity_id, activityDate: s(r.act_date),
          action: r.action, refUserId: s(r.ref_user_id), refDisplayName: s(r.ref_display_name),
        })));
      }
      if (method === "GET" && path === "/api/managers") {
        const { results } = await env.DB.prepare("SELECT * FROM managers ORDER BY applied_at").all();
        return json(results.map((r) => ({
          userId: r.user_id, displayName: s(r.display_name), status: r.status,
          appliedAt: formatTaipei(r.applied_at), decidedAt: formatTaipei(r.decided_at),
        })));
      }
      if (method === "PATCH" && path === "/api/managers") {
        const decision = s(body.decision || body.status);
        if (!body.userId || !["pending", "approved", "rejected"].includes(decision)) {
          throw new ApiError(400, "缺少 userId 或 decision 不正確");
        }
        const res = await env.DB.prepare("UPDATE managers SET status=?,decided_at=? WHERE user_id=?")
          .bind(decision, nowIso(), s(body.userId)).run();
        if (res.meta.changes !== 1) throw new ApiError(404, "找不到這個申請紀錄");
        return json({ ok: true });
      }
      if (method === "DELETE" && path === "/api/managers") {
        const target = s(body.userId || url.searchParams.get("userId"));
        if (!target) throw new ApiError(400, "缺少 userId");
        if (target === user.userId) throw new ApiError(400, "不能刪除自己的管理者身分");
        const res = await env.DB.prepare("DELETE FROM managers WHERE user_id=?").bind(target).run();
        return json(res.meta.changes === 1 ? { ok: true } : { ok: true, already: true });
      }
      // ===== 縮圖管理（cover_images 只有 url 欄位，不改 schema）=====
      if (path === "/api/cover-images" && ["POST", "PATCH", "DELETE"].includes(method)) {
        if (/\/covers\/default\//.test(s(body.url) + s(body.oldUrl)))
          throw new ApiError(400, "預設封面圖不可修改或刪除");
        const validCoverUrl = (u) => {
          const v = s(u).trim();
          return /^https:\/\/[^\s]+\.(png|jpe?g|gif|webp)(\?[^\s]*)?$/i.test(v) ? v : null;
        };
        if (method === "POST") {
          const url2 = validCoverUrl(body.url);
          if (!url2) throw new ApiError(400, "請輸入 https 開頭的圖片網址（png/jpg/gif/webp）");
          const dup = await env.DB.prepare("SELECT 1 AS x FROM cover_images WHERE url=?").bind(url2).first();
          if (dup) throw new ApiError(409, "這張縮圖已經在列表裡了");
          await env.DB.prepare("INSERT INTO cover_images (url) VALUES (?)").bind(url2).run();
          return json({ ok: true, url: url2 });
        }
        if (method === "PATCH") {
          const oldUrl = s(body.oldUrl).trim();
          const newUrl = validCoverUrl(body.newUrl);
          if (!oldUrl || !newUrl) throw new ApiError(400, "請輸入 https 開頭的圖片網址（png/jpg/gif/webp）");
          if (oldUrl === newUrl) return json({ ok: true, url: newUrl });
          const dup = await env.DB.prepare("SELECT 1 AS x FROM cover_images WHERE url=?").bind(newUrl).first();
          if (dup) throw new ApiError(409, "這張縮圖已經在列表裡了");
          const res = await env.DB.prepare("UPDATE cover_images SET url=? WHERE url=?").bind(newUrl, oldUrl).run();
          if (res.meta.changes !== 1) throw new ApiError(404, "找不到這張縮圖");
          return json({ ok: true, url: newUrl });
        }
        const target = s(body.url || url.searchParams.get("url")).trim();
        if (!target) throw new ApiError(400, "缺少 url");
        const res = await env.DB.prepare("DELETE FROM cover_images WHERE url=?").bind(target).run();
        if (res.meta.changes !== 1) throw new ApiError(404, "找不到這張縮圖");
        return json({ ok: true });
      }

      if (method === "POST" && path === "/api/organizer-presets") {
        // 已在管理者區（requireManager 在前）；同名覆蓋、異名新增
        const name = s(body.name).trim().slice(0, 60);
        if (!name && !body.lineUrl) throw new ApiError(400, "請至少填寫名稱或連結");
        await ensureOrganizerPresets(env);
        const vals = [name, s(body.lineUrl).trim().slice(0, 300),
          s(body.bankCode).replace(/\D/g, "").slice(0, 3), s(body.bankName).trim().slice(0, 40),
          s(body.bankAccount).replace(/\D/g, "").slice(0, 30), s(body.bankHolder).trim().slice(0, 60),
          nowIso()];
        let updated = false;
        if (name) {
          const res = await env.DB.prepare(
            "UPDATE organizer_presets SET line_url=?,bank_code=?,bank_name=?,bank_account=?,bank_holder=?,updated_at=? WHERE name=?")
            .bind(vals[1], vals[2], vals[3], vals[4], vals[5], vals[6], name).run();
          updated = res.meta.changes > 0;
        }
        if (!updated) {
          await env.DB.prepare(
            "INSERT INTO organizer_presets (name,line_url,bank_code,bank_name,bank_account,bank_holder,updated_at) VALUES (?,?,?,?,?,?,?)")
            .bind(...vals).run();
        }
        return json({ ok: true, updated });
      }

      throw new ApiError(404, "not_found");
    } catch (err) {
      if (err instanceof ApiError) return json({ error: err.message, ...(err.extra || {}) }, err.status);
      console.error(err);
      return json({ error: String(err && err.message || err) }, 500);
    }
  },
};
