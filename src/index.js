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
function todayTaipei() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(new Date());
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
  baselineJoined: "baseline_joined", baseline_joined: "baseline_joined",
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
  const resp = await fetch("https://api.line.me/v2/bot/message/push", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${lineAccessToken(env)}` },
    body: JSON.stringify({ to: userId, messages: [{ type: "flex", altText, contents: bubble }] }),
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
async function sendTelegram(env, text, buttonText, buttonUrl) {
  if (!env.TELEGRAM_BOT_TOKEN) return { ok: false, skipped: true, error: "尚未設定 TELEGRAM_BOT_TOKEN" };
  const recipients = await tgRecipients(env);
  if (!recipients.length) return { ok: false, skipped: true, error: "尚無已綁定管理者（也未設定 TELEGRAM_CHAT_ID）" };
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
  return sent ? { ok: true, sent, total: recipients.length }
    : { ok: false, error: lastError || "送出失敗", sent: 0, total: recipients.length };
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

// ---------- LINE webhook：文字指令「阿清旅遊」 ----------
// 使用者在官方帳號聊天室輸入「阿清旅遊」→ reply 進行中活動 Flex 輪播（最多 5 個，
// 分享給好友上限 5）。需在 Cloudflare runtime secrets 設 LINE_CHANNEL_SECRET，
// 並在 LINE Developers 後台把 webhook URL 設為 /api/line/webhook、開啟 Use webhook。
// 舊 GAS doPost 有分流 body.events 到 handleLineWebhook，但該函式未定義，舊 webhook 本就無效。
const LIFF_ID_FALLBACK = "2008568136-hwE2jXK5"; // 公開識別碼，同前端 CONFIG.LIFF_ID

async function verifyLineSignature(env, rawBody, signature) {
  if (!env.LINE_CHANNEL_SECRET || !signature) return false;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(env.LINE_CHANNEL_SECRET),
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
function activityFlexBubble(env, r, token) {
  const liffId = env.LIFF_ID || LIFF_ID_FALLBACK;
  const uri = `https://liff.line.me/${liffId}/index.html?page=detail&id=${encodeURIComponent(r.id)}${token ? `&st=${encodeURIComponent(token)}` : ""}`;
  // 卡片不寫可否報名與人數（2026-12-20 Chuan 定）：狀態進活動頁點「查看報名情形」才看，
  // 分享出去的卡片也不會因人數變動過時。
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
  if (cover) bubble.hero = { type: "image", url: cover, size: "full", aspectRatio: "20:13", aspectMode: "cover" };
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
    footer: { type: "box", layout: "vertical", spacing: "sm", contents: (o.buttons || []).map((b) => ({
      type: "button", style: b.style || "primary", color: b.color || "#17233D", height: "sm",
      action: { type: "uri", label: b.label.slice(0, 20), uri: b.uri } })) },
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
function checkinEntryBubble(env, act, round) {
  const liffId = env.LIFF_ID || LIFF_ID_FALLBACK;
  return entryFlexBubble(env, { title: `🚌 上車報到（第 ${round} 次）`, act,
    desc: "集合時點進去按報到，車長看得到誰還沒到；來不及可回報晚到。",
    buttons: [{ label: "立即報到", uri: `https://liff.line.me/${liffId}/register.html?activityId=${encodeURIComponent(act.id)}&view=checkin&round=${round}` }] });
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
const COMMAND_LIST = [
  ["阿清旅遊", "進行中活動列表"],
  ["/行程", "綁定活動當日行程與群友建議"],
  ["/當日行程", "今天行程；後加數字看第 N 天（如 /當日行程 2）"],
  ["/調查", "綁定活動進行中的調查（口味/飲料）"],
  ["/點歌", "綁定活動車上點歌"],
  ["/報到", "上車報到"],
  ["/活動相簿", "活動照片牆"],
  ["/匿名照片", "匿名照片牆（/匿名板同義）"],
  ["/小飛機", "照片備份說明與查看"],
  ["/我的活動", "我參加/候補/分享/看過的活動"],
  ["/指令", "本說明"],
];
function commandListBubble(env) {
  return entryFlexBubble(env, { title: "🤖 可用指令", hero: false,
    desc: COMMAND_LIST.map(([c, d]) => `${c}：${d}`).join("\n") +
      "\n\n/行程、/當日行程、/調查、/點歌僅限已綁定活動的群組使用；其他指令一對一輸入會列進行中活動讓你選。",
    buttons: [{ label: "查看我的活動", uri: liffUrl(env, "page=me") }] });
}
function unboundGroupFlexBubble(env, cmdLabel) {
  const liffId = env.LIFF_ID || LIFF_ID_FALLBACK;
  return entryFlexBubble(env, { title: "⚠️ 此群組尚未綁定", hero: false,
    desc: `「/${cmdLabel}」指令無法使用。\n請管理員點「綁定群組」按鈕，將此群組綁定到活動後再試。`,
    buttons: [{ label: "綁定群組", uri: `https://liff.line.me/${liffId}/admin/group-log.html` }] });
}
async function replyUnboundGroup(env, replyToken, cmdLabel) {
  await replyFlexOrText(env, replyToken, "此群組尚未綁定",
    unboundGroupFlexBubble(env, cmdLabel),
    `⚠️ 此群組尚未綁定，「/${cmdLabel}」指令無法使用。請管理員點「綁定群組」按鈕，將此群組綁定到活動後再試。`);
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
async function replyFlexOrText(env, replyToken, altText, contents, fallbackText) {
  const sent = await replyLine(env, replyToken, [{ type: "flex", altText, contents }]);
  if (!sent.ok && !sent.skipped) await replyLine(env, replyToken, [{ type: "text", text: fallbackText }]);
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
  if (!env.LINE_CHANNEL_ACCESS_TOKEN || !replyToken) return { ok: false, skipped: true };
  const base = env.LINE_API_BASE_URL || "https://api.line.me"; // 本地測試 mock 用，正式不設
  const resp = await fetch(`${base}/v2/bot/message/reply`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${lineAccessToken(env)}` },
    body: JSON.stringify({ replyToken, messages }),
  });
  const detail = resp.ok ? "" : (await resp.text().catch(() => "")).slice(0, 300);
  console.log("line reply", resp.status, detail);
  return { ok: resp.ok, status: resp.status, detail };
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
      `SELECT a.id,a.title,a.event_date FROM activity_group_bindings b
       JOIN activities a ON a.id=b.activity_id WHERE b.group_id=? ORDER BY a.event_date, a.id`
    ).bind(groupId).all();
    acts = results || [];
  } catch (e) { console.log("group image binding lookup failed", String(e && e.message || e)); return; }
  if (!acts.length) return; // 未綁定群組不抓圖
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

async function handleLineWebhook(request, env, ctx) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-line-signature") || "";
  if (!(await verifyLineSignature(env, rawBody, signature))) {
    return json({ error: "invalid signature" }, 401);
  }
  // 驗證通過後一律回 200，避免 LINE 重送風暴；個別事件失敗只記錄。
  let payload = {};
  try { payload = JSON.parse(rawBody || "{}"); } catch { return json({ ok: true }); }
  console.log("line webhook events", (payload.events || []).map((e) => e.type + ":" + (e.message?.type || "")).join(","));
  for (const ev of payload.events || []) {
    try {
      // bot 進群/發言者/成員進出記錄（不記訊息內容）；表未建或失敗不影響指令與 200
      await logGroupWebhookEvent(env, ev).catch((e) =>
        console.error("group log failed", String(e && e.message || e)));
      // 綁定群組圖片 → 背景抓圖轉 Telegram，不拖慢 webhook 回應
      if (ev.type === "message" && ev.message?.type === "image") {
        const p = forwardGroupImageToTelegram(env, ev)
          .catch((e) => console.error("group image forward failed", String(e && e.message || e)));
        if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p;
        continue;
      }
      if (ev.type !== "message" || ev.message?.type !== "text") continue;
      // /活動相簿、/匿名照片（/匿名板同義）：綁定群組回該活動入口卡；
      // 一對一/未綁群組回進行中活動輪播（匿名只列已開啟的），點卡進對應頁。
      const cmd = s(ev.message.text).trim();

      // 新指令：/指令 /行程 /調查 /點歌 /我的活動 /小飛機 /報到（可不加斜線）
      // /行程 /調查 /點歌限定綁定活動，未綁定回未綁定 Flex；
      // 其餘一對一/未綁群組回進行中活動輪播/入口卡。
      const cmdName = cmd.replace(/^\//, "");
      // /當日行程：預設依今天日期算第幾天；後加數字（/當日行程 2）看第 N 天。
      // 同 /行程 僅限綁定活動群組；指定天數不存在回純文字「無第 N 天行程」。
      const dayCmd = cmd.match(/^\/?當日行程(?:\s*第?\s*(\d{1,2})\s*天?)?$/);
      if (dayCmd) {
        const boundAct = await boundActivityForGroup(env, ev.source && ev.source.groupId);
        if (!boundAct) {
          await replyUnboundGroup(env, ev.replyToken, "當日行程");
        } else {
          const totalDays = activityDayCount(boundAct);
          const day = dayCmd[1] ? Number(dayCmd[1]) : currentDayNumber(boundAct);
          if (!day || (totalDays > 0 && day > totalDays)) {
            await replyLine(env, ev.replyToken, [{ type: "text", text: `無第${day}天行程` }]);
          } else {
            await replyFlexOrText(env, ev.replyToken, `第 ${day} 天行程`,
              dayEntryBubble(env, boundAct, day),
              `第 ${day} 天行程\n${liffUrl(env, `page=day&id=${encodeURIComponent(boundAct.id)}&day=${day}`)}`);
          }
        }
        continue;
      }
      if (["指令","說明","行程","調查","點歌","我的活動","小飛機","報到"].includes(cmdName)) {
        const boundAct = await boundActivityForGroup(env, ev.source && ev.source.groupId);
        if (cmdName === "指令" || cmdName === "說明") {
          await replyFlexOrText(env, ev.replyToken, "可用指令", commandListBubble(env),
            "可用指令\n" + COMMAND_LIST.map(([c, d]) => `${c}：${d}`).join("\n"));
        } else if (["行程","調查","點歌"].includes(cmdName) && !boundAct) {
          // 限定綁定活動使用：未綁定（含一對一）不列活動輪播，回未綁定 Flex
          await replyUnboundGroup(env, ev.replyToken, cmdName);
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
          // 行程/點歌/報到/小飛機（一對一）：活動入口輪播
          const acts = boundAct ? [boundAct] : await ongoingActivities(env, 5);
          const bubbles = [], lines = [];
          for (const a of acts) {
            if (cmdName === "行程") {
              bubbles.push(dayEntryBubble(env, a));
              lines.push(`${s(a.title)}\n${liffUrl(env, `page=day&id=${encodeURIComponent(a.id)}&day=${currentDayNumber(a)}`)}`);
            } else if (cmdName === "點歌") {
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
                lines.push(`${s(a.title)}\nhttps://liff.line.me/${liffId}/register.html?activityId=${encodeURIComponent(a.id)}&view=checkin&round=${round}`);
              }
            }
          }
          const label = { "行程": "當日行程", "點歌": "車上點歌", "小飛機": "照片備份到小飛機", "報到": "上車報到" }[cmdName];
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
      const isPhotosCmd = ["/活動相簿","活動相簿"].includes(cmd);
      const isAnonCmd = ["/匿名照片","匿名照片","/匿名板","匿名板"].includes(cmd);
      if (isPhotosCmd || isAnonCmd) {
        const label = isPhotosCmd ? "活動相簿" : "匿名照片牆";
        const page = isPhotosCmd ? "photos" : "anon";
        const bubbleOf = isPhotosCmd ? photosFlexBubble : anonFlexBubble;
        const boundAct = await boundActivityForGroup(env, ev.source && ev.source.groupId);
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
      if (s(ev.message.text).trim() !== "阿清旅遊") continue;
      const results = await ongoingActivities(env, 5);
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
          { type: "flex", altText: "阿清旅遊・進行中活動",
            contents: { type: "carousel", contents: results.map((r) => activityFlexBubble(env, r, tokens[r.id])) } },
        ]);
        if (!sent.ok && !sent.skipped) {
          // Flex 被 LINE 拒絕時 fallback 純文字，確保指令至少有反應（replyToken 失敗後仍可用一次）
          const lines = results.map((r, i) => {
            const liffId = env.LIFF_ID || LIFF_ID_FALLBACK;
            return `${i + 1}. ${s(r.title)}\nhttps://liff.line.me/${liffId}/index.html?page=detail&id=${encodeURIComponent(r.id)}${tokens[r.id] ? `&st=${encodeURIComponent(tokens[r.id])}` : ""}`;
          });
          await replyLine(env, ev.replyToken, [{ type: "text", text: "阿清旅遊・進行中活動\n" + lines.join("\n") }]);
        }
      }
    } catch (err) {
      console.error("line webhook event failed", String(err));
    }
  }
  return json({ ok: true });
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
  const ph = ids.map(() => "?").join(",");
  const queries = [
    `SELECT user_id,display_name FROM registrations WHERE user_id IN (${ph}) AND display_name<>''`,
    `SELECT user_id,display_name FROM waitlist WHERE user_id IN (${ph}) AND display_name<>''`,
    `SELECT user_id,display_name FROM poll_entries WHERE user_id IN (${ph}) AND display_name<>''`,
    `SELECT user_id,display_name FROM share_token_clicks WHERE user_id IN (${ph}) AND display_name<>''`,
    `SELECT user_id,display_name FROM activity_members WHERE user_id IN (${ph}) AND display_name<>''`,
    `SELECT user_id,display_name FROM visits WHERE user_id IN (${ph}) AND display_name<>''`,
    `SELECT user_id,line_name AS display_name FROM activity_bus_members WHERE user_id IN (${ph}) AND line_name<>''`,
  ];
  for (const q of queries) {
    try {
      const { results } = await env.DB.prepare(q).bind(...ids).all();
      for (const r of results) if (!out[r.user_id] && s(r.display_name)) out[r.user_id] = s(r.display_name);
    } catch { /* 表未建就略過 */ }
  }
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
  const truncated = /[…]$|\.\.\.$/.test(displayName);
  const nameCond = truncated ? "display_name LIKE ?" : "display_name=?";
  const nameBind = truncated ? displayName.replace(/[…]$|\.\.\.$/, "") + "%" : displayName;
  const queries = [];
  if (bound) queries.push({
    sql: `SELECT user_id FROM group_members_seen WHERE group_id=? AND ${nameCond} AND left_at IS NULL`,
    binds: [bound.group_id, nameBind] });
  queries.push(
    { sql: `SELECT user_id FROM activity_members WHERE activity_id=? AND ${nameCond}`,
      binds: [activityId, nameBind] },
    { sql: `SELECT user_id FROM registrations WHERE activity_id=? AND ${nameCond}`,
      binds: [activityId, nameBind] });
  for (const q of queries) {
    try {
      const { results } = await env.DB.prepare(q.sql).bind(...q.binds).all();
      for (const r of results) if (r.user_id) ids.add(r.user_id);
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
  const { results: sameLine } = await env.DB.prepare(
    "SELECT id FROM activity_bus_members WHERE activity_id=? AND line_name=?"
  ).bind(entry.activity_id, lineName).all();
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
     WHERE b.group_id=? AND bm.status IN ('pending','ambiguous')
       AND (bm.line_name=? OR (bm.line_name LIKE '%…'
         AND ? LIKE substr(bm.line_name,1,length(bm.line_name)-1) || '%'))`
  ).bind(groupId, name, name).all();
  for (const e of entries) await matchBusEntry(env, e);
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
        await recordGroupSeen(env, groupId, userId,
          { source: type, left: type === "memberLeft" });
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
async function geminiReview(env,parts){
  if(!env.GEMINI_API_KEY) return {status:"skipped",flagged:false};
  const model=env.GEMINI_MODEL||"gemini-2.5-flash-lite";
  const ctrl=new AbortController(); const timer=setTimeout(()=>ctrl.abort(),15000);
  try{
    const res=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,{
      method:"POST",signal:ctrl.signal,
      headers:{"content-type":"application/json","x-goog-api-key":env.GEMINI_API_KEY},
      body:JSON.stringify({contents:[{parts}],
        generationConfig:{temperature:0,maxOutputTokens:200,responseMimeType:"application/json"},
        safetySettings:["HARM_CATEGORY_SEXUALLY_EXPLICIT","HARM_CATEGORY_HATE_SPEECH","HARM_CATEGORY_HARASSMENT","HARM_CATEGORY_DANGEROUS_CONTENT"]
          .map(category=>({category,threshold:"BLOCK_NONE"}))})});
    if(!res.ok){ console.log("gemini review http",res.status); return {status:"error",flagged:false}; }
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
  }catch(e){ console.log("gemini review failed",String(e&&e.message||e)); return {status:"error",flagged:false}; }
  finally{ clearTimeout(timer); }
}
const AI_REVIEW_RULE="你是活動照片牆的內容審查員。判斷內容是否含：色情/裸露/性暗示、暴力血腥、政治煽動、詐騙、仇恨或騷擾、未成年不當內容。泳裝/溫泉/一般旅遊照片不算違規。只回 JSON：{\"flagged\":true或false,\"reason\":\"簡短原因，沒違規填空字串\"}";
async function aiReviewPhoto(env,bytes){
  return geminiReview(env,[{text:AI_REVIEW_RULE+"\n審查這張照片。"},
    {inlineData:{mimeType:"image/jpeg",data:bytesToBase64(bytes)}}]);
}
// 匿名牆照片+標題一次審，省免費額度
async function aiReviewAnon(env,bytes,caption){
  return geminiReview(env,[{text:AI_REVIEW_RULE+"\n審查這張照片與標題，任一違規就 flagged。標題：「"+(caption||"（無標題）")+"」"},
    {inlineData:{mimeType:"image/jpeg",data:bytesToBase64(bytes)}}]);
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
  return geminiReview(env,[{text:AI_REVIEW_RULE+"\n審查這段文字：「"+text+"」"}]);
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
    : `🕶️ 有人發匿名照片：活動「${s(act.title)}」，編號 #${code}，匿名名 ${anonName}，標題「${caption||"（無標題）"}」${ai.status==="error"?"（AI 審查未完成，請人工留意）":""}。`);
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
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    if (!path.startsWith("/api/")) {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response("Not found", { status: 404 });
    }
    try {
      if (path === "/api/health" && method === "GET") {
        let db = false;
        if (env.DB) { try { await env.DB.prepare("SELECT 1").first(); db = true; } catch { db = false; } }
        if (ctx && ctx.waitUntil) ctx.waitUntil(ensureTelegramWebhook(env, url.origin));
        return json({ ok: true, phase: 2, ts: nowIso(), db });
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

      // ===== 公開 =====
      if (method === "GET" && path === "/api/activities") {
        const { results } = await env.DB.prepare(`${ACTIVITY_SELECT} ORDER BY a.event_date, a.id`).all();
        await enrichSeatStatus(env, results).catch(() => {});
        return json(results.map(activityToPublic), 200, CACHE_PUBLIC_LIST);
      }
      if (method === "GET" && path === "/api/cover-images") {
        const { results } = await env.DB.prepare("SELECT url FROM cover_images").all();
        return json(results.map((r) => s(r.url).trim()).filter((u) => /^https?:\/\//.test(u)), 200, CACHE_PUBLIC_LIST);
      }
      if (method === "GET" && path === "/api/organizer-presets") {
        const { results } = await env.DB.prepare("SELECT name,line_url FROM organizer_presets").all();
        return json(results.map((r) => ({ name: s(r.name).trim(), lineUrl: s(r.line_url).trim() }))
          .filter((p) => p.name || p.lineUrl), 200, CACHE_PUBLIC_LIST);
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
          const existing = await env.DB.prepare("SELECT 1 AS x FROM payments WHERE activity_id=? AND user_id=?")
            .bind(id, user.userId).first();
          await env.DB.prepare(
            `INSERT INTO payments (activity_id,user_id,display_name,method,last4,created_at,updated_at)
             VALUES (?,?,?,?,?,?,?)
             ON CONFLICT(activity_id,user_id) DO UPDATE SET display_name=excluded.display_name,
               method=excluded.method,last4=excluded.last4,updated_at=excluded.updated_at`
          ).bind(id, user.userId, displayName, s(body.method), s(body.last4), nowIso(), nowIso()).run();
          return json({ ok: true, already: Boolean(existing) });
        }
        const p = await env.DB.prepare("SELECT * FROM payments WHERE activity_id=? AND user_id=?")
          .bind(id, user.userId).first();
        return json({
          ok: true,
          payment: p ? {
            activityId: p.activity_id, userId: p.user_id, displayName: s(p.display_name),
            method: p.method, last4: s(p.last4),
            createdAt: formatTaipei(p.created_at), updatedAt: formatTaipei(p.updated_at),
          } : null,
          bankInfo: s(act.bank_info), groupUrl: s(act.group_url),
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
            noteNames: s(e.note_names), status: e.status,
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
          return json({ ok: true, ...boundInfo, already: true,
            tgTopic: tgTopic ? { name: tgTopic.topic_name, threadId: tgTopic.thread_id } : null,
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
        // 綁定新活動群組 → TG 自動建該活動話題（年份+標題），相簿分流到該話題
        const tgTopic = await ensureActivityTgTopic(env, act).catch(() => null);
        return json({ ok: true, bound: true, state: "bound",
          boundGroupMasked: maskTailId(groupId), replaced: Boolean(bound),
          tgTopic: tgTopic ? { name: tgTopic.topic_name, threadId: tgTopic.thread_id } : null,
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
          canUpload: viewer ? await canUploadPhoto(env, id, viewer).catch(() => false) : false,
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
          chatIdSet: Boolean(env.TELEGRAM_CHAT_ID), tableReady, bindings });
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
        if (!r.ok) throw new ApiError(502, `Telegram 送出失敗：${r.error || r.status}`);
        return json({ ok: true, sent: r.sent, total: r.total });
      }

      // ===== 群組記錄（bot 進群/發言者/token 點擊，管理者看 log 情形）=====
      if (method === "GET" && path === "/api/admin/group-log") {
        try {
          const [{ results: chats }, { results: seen }, { results: seenCounts },
                 { results: events }, { results: clicks }, { results: bindings }] = await Promise.all([
            env.DB.prepare("SELECT * FROM group_chats ORDER BY last_seen_at DESC").all(),
            env.DB.prepare("SELECT * FROM group_members_seen ORDER BY last_seen_at DESC LIMIT 500").all(),
            // 已取得 ID 人數：distinct userId 分在群內（left_at 空）/曾取得含離群
            env.DB.prepare(
              `SELECT group_id, COUNT(*) AS seen_total,
                 SUM(CASE WHEN left_at IS NULL THEN 1 ELSE 0 END) AS seen_in_group
               FROM group_members_seen GROUP BY group_id`
            ).all(),
            env.DB.prepare("SELECT * FROM group_events ORDER BY created_at DESC, id DESC LIMIT 100").all(),
            env.DB.prepare(
              `SELECT c.*,a.title AS act_title,t.created_by_name AS token_created_by_name,
                 t.created_at AS token_created_at,t.revoked_at AS token_revoked_at
               FROM share_token_clicks c
               LEFT JOIN activities a ON a.id=c.activity_id
               LEFT JOIN share_tokens t ON t.token=c.token
               ORDER BY c.clicked_at DESC, c.id DESC LIMIT 500`
            ).all(),
            env.DB.prepare(
              `SELECT b.*,a.title AS act_title,a.capacity,
                 COALESCE(a.baseline_joined,0) + (SELECT COUNT(*) FROM registrations r WHERE r.activity_id=a.id) AS joined
               FROM activity_group_bindings b
               LEFT JOIN activities a ON a.id=b.activity_id`
            ).all(),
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
               ORDER BY m.bound_at DESC LIMIT 500`).all()).results;
          } catch (e) {
            if (!groupLogSchemaMissing(e)) throw e;
            try { // 查核表未建：退回只查成員名單
              boundMembers = (await env.DB.prepare(
                `SELECT m.*,a.title AS act_title FROM activity_members m
                 LEFT JOIN activities a ON a.id=m.activity_id
                 ORDER BY m.bound_at DESC LIMIT 500`).all()).results;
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
               ORDER BY t.created_at DESC LIMIT 100`).all()).results;
          } catch (e) { if (!groupLogSchemaMissing(e)) throw e; }
          // 名稱補齊：本地已知名稱（報名/點卡等留名）先補；按重新整理（refresh=1）
          // 再逐人打 LINE API 重試，失敗原因回傳頁面顯示。
          let nameBackfill = null;
          const missingNames = seen.filter((m) => !s(m.display_name));
          if (missingNames.length) {
            const known = await knownDisplayNames(env, missingNames.map((m) => m.user_id));
            for (const m of missingNames) {
              if (known[m.user_id]) {
                m.display_name = known[m.user_id];
                await recordGroupSeen(env, m.group_id, m.user_id,
                  { displayName: known[m.user_id], source: s(m.source) || "check" }).catch(() => {});
              }
            }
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
          // 群組名稱/人數即時查 LINE API 並快取；?refresh=1 強制重查
          await refreshGroupChatSummaries(env, chats,
            { force: url.searchParams.get("refresh") === "1" }).catch(() => {});
          // 人數設定 v2：bot 數（群組）/不搭車名單+未列名+手動覆寫（活動）/換算
          let countSchemaReady = true, noBusRows = [];
          const botCounts = await botCountMap(env).catch(() => ({}));
          try {
            noBusRows = (await env.DB.prepare(
              "SELECT * FROM activity_no_bus ORDER BY created_at, id").all()).results;
          } catch (e) {
            if (groupCountSchemaMissing(e)) countSchemaReady = false; else throw e;
          }
          let busSchemaReady = true, busRows = [];
          try {
            busRows = (await env.DB.prepare(
              "SELECT * FROM activity_bus_members ORDER BY activity_id, sort_order, id").all()).results;
          } catch (e) {
            if (busSchemaMissing(e)) busSchemaReady = false; else throw e;
          }
          // 種子/匯入後已取得 ID 者開頁自動配對（不必等發言）
          if (busSchemaReady && busRows.some((r) => r.status !== "matched")) {
            for (const r of busRows.filter((x) => x.status !== "matched").slice(0, 100)) {
              await matchBusEntry(env, r).catch(() => {});
            }
            busRows = (await env.DB.prepare(
              "SELECT * FROM activity_bus_members ORDER BY activity_id, sort_order, id").all()).results;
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
          // 已取得 ID = 群組發言取得 ∪ 點卡綁定成員（綁定該群活動者）去重
          const seenIdsByGroup = {}, boundIdsByGroup = {};
          try {
            const { results: seenIds } = await env.DB.prepare(
              "SELECT group_id,user_id FROM group_members_seen WHERE left_at IS NULL").all();
            for (const r of seenIds) (seenIdsByGroup[r.group_id] ||= new Set()).add(r.user_id);
          } catch (e) { if (!groupLogSchemaMissing(e)) throw e; }
          try {
            const { results: boundIds } = await env.DB.prepare(
              `SELECT DISTINCT b.group_id,m.user_id FROM activity_members m
               JOIN activity_group_bindings b ON b.activity_id=m.activity_id`).all();
            for (const r of boundIds) (boundIdsByGroup[r.group_id] ||= new Set()).add(r.user_id);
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
          const eventMissingIds = events.map((e) => e.user_id).filter((id) => id && !eventNameMap[id]);
          if (eventMissingIds.length) {
            const knownEv = await knownDisplayNames(env, eventMissingIds).catch(() => ({}));
            Object.assign(eventNameMap, knownEv);
          }
          return json({
            lineTokenSet: Boolean(lineAccessToken(env)),
            nameBackfill,
            countSchemaReady,
            groups: chats.map((g) => {
              const counts = countsByGroup[g.group_id] || { seenTotal: 0, seenInGroup: 0 };
              const botCount = botCounts[g.group_id] ?? DEFAULT_BOT_COUNT;
              const memberCount = humanMemberCount(g.member_count, botCount);
              const seenSet = seenIdsByGroup[g.group_id] || new Set();
              const boundSet = boundIdsByGroup[g.group_id] || new Set();
              const obtainedCount = new Set([...seenSet, ...boundSet]).size;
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
          if (method === "POST" && path === "/api/admin/group-count/bus-members/import") {
            const activityId = s(body.activityId).trim();
            if (!activityId) throw new ApiError(400, "缺少 activityId");
            const act = await getActivityRow(env, activityId);
            if (!act) throw new ApiError(404, "找不到這個活動");
            const lines = s(body.text).split(/\r?\n/).map((x) => x.trim()).filter(Boolean).slice(0, 200);
            if (!lines.length) throw new ApiError(400, "沒有可匯入的名單");
            const summary = { added: 0, skipped: 0, matched: 0, pending: 0, ambiguous: 0 };
            for (const line of lines) {
              const parts = line.split(/[|\t]/).map((x) => x.trim()).filter(Boolean);
              const rosterName = (parts[0] || "").slice(0, 100);
              const lineName = (parts[1] || parts[0] || "").slice(0, 100);
              if (!rosterName) { summary.skipped++; continue; }
              const r = await insertBusMember(activityId, rosterName, lineName);
              if (r.skipped) summary.skipped++;
              else { summary.added++; summary[r.status] = (summary[r.status] || 0) + 1; }
            }
            // 同 line_name 多筆時，先前已配對者也要降為待確認（兩位 Jeff 情境）
            const { results: dupLines } = await env.DB.prepare(
              `SELECT line_name FROM activity_bus_members WHERE activity_id=?
               GROUP BY line_name HAVING COUNT(*) > 1`).bind(activityId).all();
            for (const d of dupLines) {
              const { results: dupRows } = await env.DB.prepare(
                "SELECT * FROM activity_bus_members WHERE activity_id=? AND line_name=?"
              ).bind(activityId, d.line_name).all();
              const matchedRows = dupRows.filter((r) => r.status === "matched");
              const distinctUsers = [...new Set(matchedRows.map((r) => r.user_id))];
              if (matchedRows.length >= 1 && distinctUsers.length < dupRows.length) {
                for (const r of matchedRows) {
                  await env.DB.prepare(
                    "UPDATE activity_bus_members SET user_id=NULL,status='ambiguous',matched_at=NULL WHERE id=?"
                  ).bind(r.id).run();
                }
              }
            }
            ctx.waitUntil(purgeActivityCache(request, activityId));
            return json({ ok: true, activityId, ...summary });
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
        const { results } = await env.DB.prepare(
          "SELECT * FROM payments WHERE activity_id=? ORDER BY created_at DESC"
        ).bind(id).all();
        return json(results.map((r) => ({
          activityId: r.activity_id, userId: r.user_id, displayName: s(r.display_name),
          method: r.method, last4: s(r.last4),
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
        if (!body.name && !body.lineUrl) throw new ApiError(400, "請至少填寫名稱或連結");
        await env.DB.prepare("INSERT INTO organizer_presets (name,line_url) VALUES (?,?)")
          .bind(s(body.name), s(body.lineUrl)).run();
        return json({ ok: true });
      }

      throw new ApiError(404, "not_found");
    } catch (err) {
      if (err instanceof ApiError) return json({ error: err.message, ...(err.extra || {}) }, err.status);
      console.error(err);
      return json({ error: String(err && err.message || err) }, 500);
    }
  },
};
