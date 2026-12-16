// event-go Cloudflare Worker 入口（搬遷第一期骨架）
//
// 現況：路由骨架。/api/health 可用；第一期端點先回 501 not_implemented 佔位，
// 之後逐支接上 D1（binding 名稱 DB）與 LINE ID token 驗證。
// 非 /api 路徑交給 static assets（wrangler.jsonc 的 run_worker_first 只攔 /api/*，
// 這裡的 fallback 是保險）。
//
// 快取分層（定案）：
// - 公開活動列表/內容可 edge 快取，內容不含 bank_info / group_url / 個人狀態。
// - 個人狀態（my-status 等）一律 private, no-store，且只在使用者點
//   「查看報名情形」後才由前端呼叫，detail 首屏不查。
// - 報名寫入當下在 D1 條件式檢查名額，快取內容不決定是否超賣。

const CACHE_PUBLIC_LIST = "public, s-maxage=60, stale-while-revalidate=300";
const CACHE_PUBLIC_DETAIL = "public, s-maxage=120, stale-while-revalidate=600";
const CACHE_PRIVATE = "private, no-store";

// 第一期端點表（依《第一期對照表》action → 端點）。
// auth: "public" 可快取；"user" 需 LINE ID token；"manager" 另需 managers.status=approved。
const ROUTES = [
  // 公開、可快取
  { method: "GET", pattern: /^\/api\/activities$/, name: "GET /api/activities", auth: "public", cache: CACHE_PUBLIC_LIST },
  { method: "GET", pattern: /^\/api\/activities\/next-id$/, name: "GET /api/activities/next-id", auth: "manager", cache: CACHE_PRIVATE },
  { method: "GET", pattern: /^\/api\/activities\/([^/]+)$/, name: "GET /api/activities/:id", auth: "public", cache: CACHE_PUBLIC_DETAIL },
  { method: "GET", pattern: /^\/api\/cover-images$/, name: "GET /api/cover-images", auth: "public", cache: CACHE_PUBLIC_LIST },
  { method: "GET", pattern: /^\/api\/organizer-presets$/, name: "GET /api/organizer-presets", auth: "public", cache: CACHE_PUBLIC_LIST },

  // 需 LINE ID token、no-store
  { method: "GET", pattern: /^\/api\/activities\/([^/]+)\/my-status$/, name: "GET /api/activities/:id/my-status", auth: "user", cache: CACHE_PRIVATE },
  { method: "GET", pattern: /^\/api\/me\/activities$/, name: "GET /api/me/activities", auth: "user", cache: CACHE_PRIVATE },
  { method: "POST", pattern: /^\/api\/activities\/([^/]+)\/join$/, name: "POST /api/activities/:id/join", auth: "user", cache: CACHE_PRIVATE },
  { method: "POST", pattern: /^\/api\/activities\/([^/]+)\/waitlist$/, name: "POST /api/activities/:id/waitlist", auth: "user", cache: CACHE_PRIVATE },
  { method: "POST", pattern: /^\/api\/activities\/([^/]+)\/waitlist\/confirm$/, name: "POST /api/activities/:id/waitlist/confirm", auth: "user", cache: CACHE_PRIVATE },
  { method: "GET", pattern: /^\/api\/activities\/([^/]+)\/payment$/, name: "GET /api/activities/:id/payment", auth: "user", cache: CACHE_PRIVATE },
  { method: "PUT", pattern: /^\/api\/activities\/([^/]+)\/payment$/, name: "PUT /api/activities/:id/payment", auth: "user", cache: CACHE_PRIVATE },
  { method: "POST", pattern: /^\/api\/visits$/, name: "POST /api/visits", auth: "user", cache: CACHE_PRIVATE },
  { method: "GET", pattern: /^\/api\/me\/manager$/, name: "GET /api/me/manager", auth: "user", cache: CACHE_PRIVATE },
  { method: "POST", pattern: /^\/api\/manager\/apply$/, name: "POST /api/manager/apply", auth: "user", cache: CACHE_PRIVATE },

  // 管理者（token 驗證 + managers.status=approved）
  { method: "POST", pattern: /^\/api\/activities$/, name: "POST /api/activities", auth: "manager", cache: CACHE_PRIVATE },
  { method: "PATCH", pattern: /^\/api\/activities\/([^/]+)$/, name: "PATCH /api/activities/:id", auth: "manager", cache: CACHE_PRIVATE },
  { method: "GET", pattern: /^\/api\/activities\/([^/]+)\/registrations$/, name: "GET /api/activities/:id/registrations", auth: "manager", cache: CACHE_PRIVATE },
  { method: "GET", pattern: /^\/api\/activities\/([^/]+)\/waitlist$/, name: "GET /api/activities/:id/waitlist", auth: "manager", cache: CACHE_PRIVATE },
  { method: "GET", pattern: /^\/api\/waitlist$/, name: "GET /api/waitlist", auth: "manager", cache: CACHE_PRIVATE },
  { method: "POST", pattern: /^\/api\/activities\/([^/]+)\/waitlist\/notify$/, name: "POST /api/activities/:id/waitlist/notify", auth: "manager", cache: CACHE_PRIVATE },
  { method: "GET", pattern: /^\/api\/activities\/([^/]+)\/payments$/, name: "GET /api/activities/:id/payments", auth: "manager", cache: CACHE_PRIVATE },
  { method: "GET", pattern: /^\/api\/activities\/([^/]+)\/visits$/, name: "GET /api/activities/:id/visits", auth: "manager", cache: CACHE_PRIVATE },
  { method: "GET", pattern: /^\/api\/managers$/, name: "GET /api/managers", auth: "manager", cache: CACHE_PRIVATE },
  { method: "PATCH", pattern: /^\/api\/managers$/, name: "PATCH /api/managers", auth: "manager", cache: CACHE_PRIVATE },
  { method: "DELETE", pattern: /^\/api\/managers$/, name: "DELETE /api/managers", auth: "manager", cache: CACHE_PRIVATE },
  { method: "POST", pattern: /^\/api\/organizer-presets$/, name: "POST /api/organizer-presets", auth: "manager", cache: CACHE_PRIVATE },
];

function json(body, status, cacheControl) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": cacheControl || CACHE_PRIVATE,
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (!path.startsWith("/api/")) {
      // 理論上 run_worker_first 只攔 /api/*，這裡是保險 fallback。
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response("Not found", { status: 404 });
    }

    if (path === "/api/health" && request.method === "GET") {
      return json(
        { ok: true, phase: 1, ts: new Date().toISOString(), db: Boolean(env.DB) },
        200,
        CACHE_PRIVATE
      );
    }

    for (const route of ROUTES) {
      if (route.method === request.method && route.pattern.test(path)) {
        return json(
          { error: "not_implemented", endpoint: route.name, auth: route.auth },
          501,
          route.cache
        );
      }
    }

    return json({ error: "not_found", path }, 404, CACHE_PRIVATE);
  },
};
