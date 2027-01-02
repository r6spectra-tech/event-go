/* 頁面：song（車上點歌，三頁版：點歌／正在播／遙控台）
   index.html?page=song&activityId=xxx&bus=B[&dj=1]
   - 乘客：輸入音圓編號（歌名、原唱選填）、升降 Key、女／男 Key，一鍵送出；我的歌單、大家常點可直接點
   - 拿遙控器的人：第一個按「我要拿遙控器」的人；可以把每首歌標成 已輸入／正在唱／唱完了／沒這首歌
   - 沒人拿遙控器時，點的歌照樣上傳，但顯示「尚未排隊」，並統計幾人準備了幾首；有人拿起遙控器就依點歌時間開始排隊；
     遙控器被交出時暫停排隊，「當時未唱完首數（含正在唱）× 5 分鐘」內沒人接手，交出前已存在的歌（含正在唱）就清空
   - 管理者：沒帶 bus 時可以選車、分享每台車的點歌入口 flex
   資料都在公開表（song-log／song-dj），用 gviz 讀；送出時先記在手機、背景送 GAS，失敗自動重送。 */
window.PAGES = window.PAGES || {};
window.PAGES["song"] = {
  title: "車上點歌",
  style: `
    .song-wrap { max-width: 640px; margin: 0 auto; padding: 0 16px 60px; }
    .song-card { background:#fff; border-radius:14px; padding:16px; margin-top:14px; box-shadow:0 6px 16px rgba(23,35,61,.06); }
    .song-card h3 { margin:0 0 10px; font-size:1rem; }
    .song-row { display:flex; gap:8px; margin-bottom:8px; }
    .song-row input { flex:1; min-width:0; padding:10px; border:1.5px solid var(--line); border-radius:8px; font-size:1rem; }
    .song-key { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin:6px 0 10px; }
    .song-key .val { min-width:4.5em; text-align:center; font-weight:700; }
    .song-key button.on { background:var(--teal); color:#fff; border-color:var(--teal); }
    .song-chip { display:flex; justify-content:space-between; align-items:center; gap:8px; padding:9px 10px; border-bottom:1px solid #f0f0f0; cursor:pointer; }
    .song-chip:last-child { border-bottom:none; }
    .song-no { font-family:'IBM Plex Mono',monospace; font-weight:700; color:var(--teal); }
    .song-meta { font-size:.78rem; color:#888; }
    .song-item { padding:10px 0; border-bottom:1px dashed var(--line); }
    .song-item:last-child { border-bottom:none; }
    .song-badge { display:inline-block; font-size:.72rem; font-weight:700; padding:2px 8px; border-radius:10px; background:#eef2f7; color:#555; }
    .song-badge.pending { background:#fff3e0; color:#c2632f; }
    .song-badge.queued { background:rgba(47,122,114,.14); color:var(--teal); }
    .song-badge.playing { background:var(--stamp); color:#fff; }
    .song-badge.sending { background:#e0e7ff; color:#3c4fc8; }
    .song-badge.failed { background:#fde2e2; color:#c22; }
    .song-actions { display:flex; gap:6px; flex-wrap:wrap; margin-top:6px; }
    .song-actions button { padding:6px 10px; font-size:.78rem; }
    .song-now { background:linear-gradient(135deg,#17233D,#2F7A72); color:#fff; }
    .song-now .song-meta { color:#dfe; }
    .song-tabs { display:flex; gap:6px; margin-bottom:8px; }
    .song-tabs button { flex:1; padding:8px; font-size:.85rem; }
    .song-tabs button.on { background:var(--ink); color:var(--paper); }
    .song-hide { background:none; border:none; color:#b0b3b8; font-size:1rem; padding:2px 8px; cursor:pointer; flex-shrink:0; }
    .song-badge.waiting { background:#f3f4f6; color:#666; }
    .song-menu { margin-top:10px; border:1.5px solid var(--line); border-radius:10px; padding:10px; }
    .song-menu .lbl { font-size:.78rem; font-weight:700; color:#888; margin:6px 0 4px; }
    .song-menu .lbl:first-child { margin-top:0; }
    .song-chips { display:flex; flex-wrap:wrap; gap:6px; }
    .song-chips button { padding:6px 10px; font-size:.85rem; border-radius:999px; }
    .song-chips button.on { background:var(--teal); color:#fff; border-color:var(--teal); }
    .song-edit { display:flex; gap:6px; margin-top:6px; flex-wrap:wrap; }
    .song-edit input { flex:1; min-width:110px; padding:8px; border:1.5px solid var(--line); border-radius:8px; font-size:.95rem; }
    .song-chip .fill-btn { flex-shrink:0; padding:5px 10px; font-size:.78rem; border-radius:999px; }
    .song-chip .edit-btn { flex-shrink:0; background:none; border:none; color:#b0b3b8; font-size:.95rem; padding:2px 6px; cursor:pointer; }
    .song-list-edit { padding:8px 10px 12px; border-bottom:1px solid #f0f0f0; }
    .song-badge.missing-no { background:#eeeeee; color:#666; }
    .song-ai-msg { font-size:.82rem; color:#555; margin-top:6px; line-height:1.5; }
    .song-main-tabs { display:flex; gap:6px; margin-top:14px; position:sticky; top:8px; z-index:4; background:var(--paper); padding:6px 0; }
    .song-main-tabs button { flex:1; padding:12px 4px; font-size:1rem; font-weight:700; border-radius:12px; box-shadow:0 6px 16px rgba(23,35,61,.08); background:#fff; color:var(--ink); }
    .song-main-tabs button.on { background:var(--ink); color:var(--paper); border-color:var(--ink); }
    .song-panel[hidden] { display:none; }
    .song-subtabs { display:flex; gap:6px; margin-bottom:10px; }
    .song-subtabs button { flex:1; padding:9px 4px; font-size:.9rem; font-weight:700; border-radius:999px; }
    .song-subtabs button.on { background:var(--teal); color:#fff; border-color:var(--teal); }
    .song-compact { display:flex; align-items:center; gap:8px; padding:8px 2px; border-bottom:1px solid #f0f0f0; }
    .song-compact:last-child { border-bottom:none; }
    .song-compact .grow { flex:1; min-width:0; }
    .song-compact .ord { flex:0 0 auto; width:26px; height:26px; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:.8rem; font-weight:700; background:#eef2f7; color:#555; }
    .song-compact .ord.onmachine { background:rgba(47,122,114,.16); color:var(--teal); }
    .song-compact .ord.pending { background:#fff3e0; color:#c2632f; }
    .song-first { border:2px solid #e7c77a; background:#fffaf0; border-radius:12px; padding:10px; margin-bottom:8px; }
    .song-first .song-actions button { flex:1; padding:12px; font-size:1rem; font-weight:700; }
    .song-first.syncing, .song-item.syncing { border-color:#c9ced6; background:#eef0f3; color:#777; }
    .song-first.syncing .song-no, .song-item.syncing .song-no, .song-compact.syncing .song-no { color:#777; }
    .song-first.syncing .song-actions button:disabled { background:#d8dce2; border-color:#c9ced6; color:#777; cursor:default; opacity:1; }
    .song-item.syncing { border-radius:12px; padding-left:10px; padding-right:10px; }
    .song-compact.syncing { background:#eef0f3; color:#777; border-radius:10px; padding-left:8px; padding-right:8px; }
    .song-badge.syncing { background:#d8dce2; color:#666; }
    .song-flow.syncing { filter:saturate(.3) brightness(.82); }
    .song-flow.syncing::before, .song-flow.syncing::after, .song-flow.syncing .shine { animation-play-state:paused; }
    .song-card.syncing { background:#eef0f3; color:#777; }
    .song-control-row button:disabled { opacity:.45; }
    .song-collapsed { margin-top:12px; border:1.5px dashed #ccc; border-radius:12px; padding:10px 12px; background:#fafafa; }
    .song-collapsed summary { cursor:pointer; color:#666; font-weight:700; font-size:.9rem; }
    .song-grey { color:#888; }
    .song-grey .song-no { color:#999; text-decoration:line-through; }
    .song-flow { position:relative; overflow:hidden; border-radius:14px; color:#fff; padding:18px 16px 14px; margin-top:14px; isolation:isolate; transition:background .8s ease, filter .4s ease; box-shadow:0 10px 24px rgba(23,35,61,.18); }
    .song-flow::before, .song-flow::after { content:""; position:absolute; width:70%; height:160%; border-radius:50%; filter:blur(28px); opacity:.55; z-index:-1; pointer-events:none; }
    .song-flow::before { left:-18%; top:-55%; background:radial-gradient(circle, rgba(255,255,255,.75), transparent 65%); animation:songDrift 9s ease-in-out infinite alternate; }
    .song-flow::after { right:-22%; bottom:-70%; background:radial-gradient(circle, rgba(0,0,0,.45), transparent 65%); animation:songDrift2 11s ease-in-out infinite alternate; }
    .song-flow .shine { position:absolute; top:-20%; bottom:-20%; width:34%; left:-45%; z-index:-1; pointer-events:none;
      background:linear-gradient(105deg, transparent, rgba(255,255,255,.28), transparent); transform:skewX(-18deg); animation:songShine 5.5s ease-in-out infinite; }
    @keyframes songDrift { from { transform:translate(0,0) scale(1); } to { transform:translate(46%,26%) scale(1.18); } }
    @keyframes songDrift2 { from { transform:translate(0,0) scale(1.1); } to { transform:translate(-38%,-24%) scale(.92); } }
    @keyframes songShine { 0%,55% { left:-45%; } 88%,100% { left:115%; } }
    .song-flow[data-palette="0"] { background:linear-gradient(135deg,#17233d,#3b2f7a 55%,#2f7a72); }
    .song-flow[data-palette="1"] { background:linear-gradient(135deg,#0f4c5c,#1b9aaa 55%,#7fd1ae); }
    .song-flow[data-palette="2"] { background:linear-gradient(135deg,#7a2e4d,#d8572a 55%,#e7c77a); }
    .song-flow[data-palette="3"] { background:linear-gradient(135deg,#274156,#3c6ec8 55%,#8ecae6); }
    .song-flow[data-palette="4"] { background:linear-gradient(135deg,#3d2c5a,#8e5bb5 55%,#e5989b); }
    .song-flow[data-palette="5"] { background:linear-gradient(135deg,#14532d,#2f7a72 55%,#b7e4c7); }
    .song-flow[data-palette="6"] { background:linear-gradient(135deg,#5a2d0c,#c2632f 55%,#f2cc8f); }
    .song-flow[data-palette="7"] { background:linear-gradient(135deg,#22223b,#4a4e69 55%,#9a8c98); }
    .song-flow.paused { filter:saturate(.3) brightness(.82); }
    .song-flow.paused::before, .song-flow.paused::after, .song-flow.paused .shine { animation-play-state:paused; }
    .song-flow .now-title { font-size:1.45rem; font-weight:800; line-height:1.3; text-shadow:0 2px 10px rgba(0,0,0,.35); margin:6px 0 2px; }
    .song-flow .now-meta { color:rgba(255,255,255,.88); font-size:.9rem; text-shadow:0 1px 6px rgba(0,0,0,.3); }
    .song-flow .paused-big { font-size:1.3rem; font-weight:800; letter-spacing:.5em; margin-top:8px; }
    .song-control-row { display:flex; gap:8px; margin-top:14px; padding-top:12px; border-top:1px solid rgba(255,255,255,.4); }
    .song-control-row button { flex:1; padding:12px 1px; font-size:.88rem; white-space:nowrap; font-weight:700; border-radius:12px; border:1.5px solid rgba(255,255,255,.65); background:rgba(255,255,255,.16); color:#fff; cursor:pointer; }
    .song-control-row button.main { background:#fff; color:#17233d; border-color:#fff; flex:1.25; }
    .song-control-row button.resume { background:#f4c542; color:#17233d; border-color:#f4c542; }
    .song-control-row button:disabled { opacity:.38; cursor:default; }
    .song-control-row button.timing { background:#f4c542; color:#17233d; border-color:#f4c542; }
    .song-clap-row { display:flex; align-items:center; gap:14px; margin-top:14px; padding-top:12px; border-top:1px solid rgba(255,255,255,.4); }
    .song-clap-btn { position:relative; flex:0 0 auto; width:86px; height:86px; border-radius:50%; border:3px solid rgba(255,255,255,.8);
      background:rgba(255,255,255,.18); color:#fff; font-size:1rem; font-weight:800; cursor:pointer; }
    .song-clap-btn:active { transform:scale(.93); background:#f4c542; color:#17233d; }
    .clap-float { position:absolute; right:18px; bottom:96px; font-size:1.5rem; pointer-events:none; animation:clapUp 1.1s ease-out forwards; z-index:3; }
    @keyframes clapUp { from { transform:translateY(0) scale(1); opacity:1; } to { transform:translateY(-110px) scale(1.35) rotate(10deg); opacity:0; } }
    .song-dur { display:flex; gap:6px; align-items:center; margin-top:6px; flex-wrap:wrap; }
    .song-dur input { width:110px; padding:8px; border:1.5px solid var(--line); border-radius:8px; font-size:.95rem; }
    @media (prefers-reduced-motion: reduce) {
      .song-flow::before, .song-flow::after, .song-flow .shine, .clap-float { animation:none; }
    }
  `,
  html: `
    <div class="song-wrap" id="songApp"><div class="spinner-wrap"><div class="spinner"></div></div></div>
  `,
  mount: function (root, document) {
    const params = getRealQueryParams();
    const activityId = params.get("activityId");
    const bus = (params.get("bus") || "").trim();
    const wantDj = params.get("dj") === "1";
    const app = document.getElementById("songApp");
    const esc = v => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
    const alive = () => root.isConnected;
    const timers = [];
    const every = (ms, fn) => { const id = setInterval(() => { if (!alive()) { timers.forEach(clearInterval); return; } fn(); }, ms); timers.push(id); };

    let profile = null, activity = null, myCode = null, isMgr = false;
    let dj = null, events = [], mySongs = [], popular = [], listTab = "mine";
    let keyShift = 0, keyGender = "";
    let heldStats = null;       // 沒人拿遙控器時：{ people, songs }
    let finishedOpen = false;
    let lookupLang = "國";      // 音圓分類 menu 目前選的語言
    let infoOverrides = [];     // 這台車每一首點歌補填的歌名/歌手（Cloudflare）
    let catalogOverrides = [];  // 依曲號的全域歌名/歌手（大家常點補的，Cloudflare）
    let editingId = null;       // 正在編輯歌名/歌手的點歌 id
    let editingListNo = null;   // 大家常點/我的歌單裡正在編輯的曲號
    let missingNos = new Set();
    // Gemini 每日額度以太平洋時間午夜重置（台北冬季隔日 16:00、夏令 15:00），
    // 所以 aiQuotaDate 存太平洋日期，過太平洋午夜按鈕自動恢復；用 timeZone 判斷，夏令時間自動正確。
    const pacificToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
    // AI 額度用完(429)後隱藏查歌手按鈕，過太平洋午夜自動恢復。
    // 每次 render 都重算日期，頁面開著跨過重置時間也會恢復；舊版存的台北日期
    // 若與當下太平洋日期相同（例：2026-12-21 晚間台北撞 429，太平洋也是 12/21），照樣隱藏到重置。
    let aiQuotaExhaustedDate = (() => { try { return localStorage.getItem("aiQuotaDate"); } catch (e) { return null; } })();
    const aiQuotaExhausted = () => aiQuotaExhaustedDate === pacificToday(); // 已記錄「無此歌曲」的曲號（遙控器的人查完標沒這首歌）
    let lastQueueHtml = "";     // 清單內容沒變就不重畫，避免收合、捲動位置被重設
    // 三頁版狀態
    let activeTab = wantDj ? "remote" : "request"; // request 點歌 / now 正在播 / remote 遙控台
    let remoteTab = "pending";  // pending 待輸入機台 / onmachine 已上機等唱
    let playback = { paused: false, songId: "" }; // 暫停狀態（Cloudflare）
    let clapsById = {};         // songId -> { total, myCount, recent }
    let pendingClaps = 0, clapFlushTimer = null, clapSongId = null;
    let songTimer = null;       // { songId, no, title, singer, accumMs, startedAt } 計時中
    let remoteMsg = "";
    let missingOpen = false, endedOpenRemote = false;
    const lastBoxHtml = {};
    // 遙控台全部樂觀更新＋灰底同步鎖：已上機/無此歌曲/上一首/下一首/結束/復原都先照新狀態顯示並灰底停用，
    // 公開清單還沒同步到、讀到舊資料也不會被拉回造成一上一下。已上機先灰底留在原位（holding），
    // 送出後移到已上機灰底（locked），之後轉 silent 只留防跳鎖不擋操作；確認到事件或送出失敗才解除。
    // 存 localStorage，關掉重開也不跳。
    const statusSyncKey = `songStatusSync:${activityId}:${bus}`;
    let statusSync = (() => {
      try {
        const raw = JSON.parse(localStorage.getItem(statusSyncKey) || localStorage.getItem(`songQueuedSync:${activityId}:${bus}`) || "{}");
        const out = {};
        Object.entries(raw).forEach(([id, v]) => {
          if (v && Number(v.at) > Date.now() - 10 * 60000) out[id] = {
            at: Number(v.at), status: v.status || "queued",
            phase: ["holding", "locked", "silent"].includes(v.phase) ? v.phase : "holding",
          };
        });
        return out;
      } catch (e) { return {}; }
    })();
    const saveStatusSync = () => { try { localStorage.setItem(statusSyncKey, JSON.stringify(statusSync)); } catch (e) {} };
    const isSyncingId = id => !!(statusSync[id] && statusSync[id].phase !== "silent");
    const anyGraySync = () => Object.values(statusSync).some(v => v.phase !== "silent");
    let lastStatusSyncRefresh = 0;
    let manualCooldownUntil = 0; // 手動更新冷卻 30 秒
    let pauseSyncing = false, timerSyncing = false, djSyncing = false;

    async function main() {
      if (!activityId) { app.innerHTML = `<div class="empty">缺少活動代碼</div>`; return; }
      try { profile = await requireLogin(); }
      catch (e) { app.innerHTML = `<div class="empty">請先登入 LINE 才能點歌</div>`; return; }
      try { activity = await getActivityById(activityId); } catch (e) {}
      if (!activity) { app.innerHTML = `<div class="empty">找不到這個活動</div>`; return; }
      myCode = await checkinUserCode(profile.userId);
      checkIsManager(profile.userId).then(r => { isMgr = r && r.status === "approved"; if (alive()) renderAll(); }).catch(() => {});
      if (!bus) return renderBusChooser();
      document.title = `${bus} 車點歌｜${activity.title}`;
      await askNameIfNeeded();
      renderShell();
      setDjPresent(); // 還不知道有沒有人拿遙控器之前，先當作沒有（點的歌先記著，不會漏）
      await Promise.all([refreshDj(), refreshQueue(), refreshLists()]);
      if (wantDj) await claimDj();
      flushSongOutbox(() => alive() && refreshQueue());
      every(90000, () => { if (document.visibilityState === "visible") { refreshQueue(); refreshDj(); } }); // 自動輪詢 90 秒（原 10 秒）：一首歌約 4 分鐘，佇列不需秒級更新，省 gviz/GAS 流量；要即時按「更新佇列」
      every(3000, () => flushSongOutbox(() => alive() && renderQueue()));
      every(4000, () => { if (undoInfo && undoInfo.expires <= Date.now()) { undoInfo = null; renderQueue(); } });
      every(500, () => { // 已上機同步中：定時確認公開清單，灰底到確認/逾時才解除
        if (!Object.keys(statusSync).length) return;
        const changed = reconcileStatusSync();
        if (changed) { Object.keys(lastBoxHtml).forEach(k => delete lastBoxHtml[k]); renderQueue(); }
        if (document.visibilityState === "visible" && Date.now() - lastStatusSyncRefresh >= 2000) {
          lastStatusSyncRefresh = Date.now();
          refreshQueue();
        }
      });
      every(1000, () => { if (readSongOutbox().some(i => i.notBefore && i.notBefore > Date.now() - 1000)) renderQueue(); }); // 倒數秒數
      every(1000, () => { // 計時器秒數直接更新按鈕文字，不重畫整頁
        if (!songTimer || !songTimer.startedAt) return;
        const el = document.querySelector(".timer-btn");
        if (el) el.textContent = `⏱ ${songDurationText(timerElapsedSec())}`;
      });
    }

    // ---------- 先選名字：這台車有乘客名單、但這支手機還沒在報到時選過名字 ----------
    // 選好的名字跟上車報到共用（下次報到會自動帶出），點歌清單上也會顯示這個名字
    const rosterKey = `rosterNumberCache:${activityId}:${bus}`;
    const skipKey = `songNameSkip:${activityId}:${bus}`;
    async function askNameIfNeeded() {
      let roster = null;
      try { const all = await fetchRosters(activityId); roster = all && all[bus]; } catch (e) {}
      const ps = roster && roster.passengers ? sortRosterPassengers(roster.passengers).filter(p => !p.noBus) : [];
      if (!ps.length) return;
      try { if (localStorage.getItem(rosterKey) || localStorage.getItem(skipKey)) return; } catch (e) { return; }
      await new Promise(resolve => {
        app.innerHTML = `
          <div class="song-card">
            <h3>👋 你是哪一位？</h3>
            <p class="text-small">先從 ${esc(bus)} 車的名單選你的名字，點歌清單上會顯示這個名字，之後上車報到也會自動帶出。</p>
            <input id="namePickSearch" placeholder="🔍 搜尋名字或項次" style="width:100%; box-sizing:border-box; padding:10px; border:1.5px solid var(--line); border-radius:8px; margin:6px 0;">
            <div id="namePickList" style="max-height:55vh; overflow:auto; display:flex; flex-direction:column; gap:6px;">
              ${ps.map(p => `<button type="button" class="btn btn-ghost name-pick" data-no="${esc(p.no)}" data-key="${esc((p.no + " " + p.name + " " + (p.note || "")).toLowerCase())}" style="text-align:left; padding:10px 12px;">
                <strong>${esc(p.no)}.</strong> ${esc(p.name)}${p.note ? ` <span class="song-meta">（${esc(p.note)}）</span>` : ""}</button>`).join("")}
            </div>
            <button type="button" class="btn btn-ghost btn-block" id="nameSkip" style="margin-top:10px;">名單上找不到我，用 LINE 名稱就好</button>
          </div>`;
        document.getElementById("namePickSearch").addEventListener("input", e => {
          const q = e.target.value.trim().toLowerCase();
          document.querySelectorAll(".name-pick").forEach(b => { b.style.display = !q || b.dataset.key.includes(q) ? "" : "none"; });
        });
        document.querySelectorAll(".name-pick").forEach(b => b.addEventListener("click", () => {
          try { localStorage.setItem(rosterKey, JSON.stringify(b.dataset.no)); } catch (e) {}
          resolve();
        }));
        document.getElementById("nameSkip").addEventListener("click", () => {
          try { localStorage.setItem(skipKey, "1"); } catch (e) {}
          resolve();
        });
      });
    }

    // ---------- 沒有指定車：選車（管理者可分享每台車的入口） ----------
    async function renderBusChooser() {
      let buses = [];
      try { const r = await fetchRosters(activityId); buses = Object.keys(r || {}).sort(); } catch (e) {}
      if (!buses.length) buses = ["A", "B", "C", "D", "E"];
      const mgr = await checkIsManager(profile.userId).then(r => r.status === "approved").catch(() => false);
      app.innerHTML = `
        <div class="song-card">
          <h3>${esc(activity.date)}｜${esc(activity.title)}</h3>
          <p class="text-small">選擇你搭的車：</p>
          ${buses.map(b => `
            <div class="song-row">
              <a class="btn btn-primary" style="flex:2;" href="index.html?page=song&activityId=${encodeURIComponent(activityId)}&bus=${encodeURIComponent(b)}">🎵 ${esc(b)} 車點歌</a>
              ${mgr ? `<button type="button" class="btn btn-ghost share-bus" data-bus="${esc(b)}" style="flex:1;">📤 分享入口</button>` : ""}
            </div>`).join("")}
          ${mgr ? `<p class="text-small" style="margin-top:8px;">「分享入口」會產生這台車的點歌卡片，傳到那台車的 LINE 群組。不同車的點歌清單各自獨立。</p>` : ""}
        </div>`;
      app.querySelectorAll(".share-bus").forEach(b => b.addEventListener("click", () => shareSongEntry(activity, b.dataset.bus)));
    }

    // ---------- 主畫面（三頁：點歌／正在播／遙控台） ----------
    function setTab(tab) {
      activeTab = tab;
      document.querySelectorAll(".song-main-tabs button").forEach(b => b.classList.toggle("on", b.dataset.mtab === tab));
      ["request", "now", "remote"].forEach(t => {
        const el = document.getElementById("panel-" + t);
        if (el) el.hidden = t !== tab;
      });
      renderQueue();
    }
    function renderShell() {
      app.innerHTML = `
        <div class="song-main-tabs">
          <button type="button" class="btn btn-ghost" data-mtab="request">🎤 點歌</button>
          <button type="button" class="btn btn-ghost" data-mtab="now">📺 正在播</button>
          <button type="button" class="btn btn-ghost" data-mtab="remote">🎛️ 遙控台</button>
        </div>
        <div style="display:flex; align-items:center; gap:8px; margin-top:8px;">
          <button type="button" class="btn btn-ghost" id="manualRefresh" style="flex:0 0 auto;">🔄 更新佇列</button>
          <span class="text-small" id="refreshHint">自動更新每 90 秒</span>
        </div>
        <div class="song-panel" id="panel-request">
        <div class="song-card">
          <h3>🎵 我要點歌</h3>
          <p class="text-small" style="margin:0 0 8px;">送出點歌只是排隊，還沒輸入機台；拿遙控器的人輸入後才會上機等唱。</p>
          <div class="song-menu">
            <div class="lbl">🔍 音圓查詢直達（選語言，點分類直接開該頁）</div>
            <div class="song-chips" id="langChips">${SONG_LANGS.map(([code, label]) => `<button type="button" class="btn btn-ghost lang-chip${code === "國" ? " on" : ""}" data-lang="${code}">${label}</button>`).join("")}</div>
            <div class="song-chips" id="navChips" style="margin-top:6px;">${SONG_NAVS.map(nav => `<button type="button" class="btn btn-ghost nav-chip" data-nav="${nav}">${nav} ↗</button>`).join("")}</div>
            <div class="lbl">🎤 依歌手查歌單</div>
            <div class="song-row" style="margin-bottom:0;">
              <input id="singerSearch" placeholder="輸入歌手全名，如：翁立友">
              <button type="button" class="btn btn-primary" id="singerGo" style="flex:0 0 auto;">查歌單 ↗</button>
            </div>
            <div id="singerChips"></div>
          </div>
          <textarea id="fPaste" rows="3" placeholder="📋 在音圓網頁選取那首歌（編號到歌手）複製，貼在這裡，編號、歌名、原唱會自動填好"
            style="width:100%; margin-top:10px; padding:10px; border:1.5px dashed var(--line); border-radius:8px; font-size:.9rem;"></textarea>
          <p class="text-small" id="pasteMsg" style="margin:4px 0 0;"></p>
          <div class="song-row" style="margin-top:10px;">
            <input id="fNo" inputmode="numeric" placeholder="歌曲編號（必填）">
          </div>
          <div class="song-row">
            <input id="fTitle" placeholder="歌名（選填）">
            <input id="fSinger" placeholder="原唱（選填）">
          </div>
          <div class="song-key">
            <button type="button" class="btn btn-ghost" id="keyDown">降 Key －</button>
            <span class="val" id="keyVal">原調</span>
            <button type="button" class="btn btn-ghost" id="keyUp">升 Key ＋</button>
          </div>
          <div class="song-key">
            <button type="button" class="btn btn-ghost key-g" data-g="女">女 Key</button>
            <button type="button" class="btn btn-ghost key-g" data-g="男">男 Key</button>
            <span class="text-small">再點一次可以取消</span>
          </div>
          <button type="button" class="btn btn-primary btn-block" id="sendBtn">🎤 送出點歌</button>
          <p class="text-small" id="sendMsg" style="margin-top:6px;"></p>
        </div>
        <div class="song-card">
          <div class="song-tabs">
            <button type="button" class="btn btn-ghost" data-tab="mine">我的歌單</button>
            <button type="button" class="btn btn-ghost" data-tab="popular">大家常點</button>
          </div>
          <div id="songLists"><div class="text-small">載入中…</div></div>
        </div>
        <div class="song-card"><h3>🙋 我點的進度</h3><div id="myBox"><div class="text-small">載入中…</div></div></div>
        </div>
        <div class="song-panel" id="panel-now">
          <div id="nowBox"><div class="song-card"><div class="text-small">載入中…</div></div></div>
        </div>
        <div class="song-panel" id="panel-remote">
          <div class="song-card" id="djCard"></div>
          <div id="remoteBox"></div>
          <div id="mgrBox"></div>
        </div>`;
      document.querySelectorAll(".song-main-tabs button").forEach(b => b.addEventListener("click", () => setTab(b.dataset.mtab)));
      document.getElementById("manualRefresh").addEventListener("click", async e => {
        if (Date.now() < manualCooldownUntil) return;
        manualCooldownUntil = Date.now() + 30000;
        const btn = e.currentTarget, hint = document.getElementById("refreshHint");
        btn.disabled = true; btn.textContent = "更新中…";
        try { await Promise.all([refreshQueue(), refreshDj()]); } catch (err) {}
        const tick = () => {
          const left = Math.ceil((manualCooldownUntil - Date.now()) / 1000);
          if (!alive() || !document.getElementById("manualRefresh")) return;
          if (left <= 0) { btn.disabled = false; btn.textContent = "🔄 更新佇列"; if (hint) hint.textContent = "自動更新每 90 秒"; return; }
          btn.textContent = `🔄 更新佇列（${left} 秒）`;
          if (hint) hint.textContent = "剛更新過，冷卻中";
          setTimeout(tick, 500);
        };
        tick();
      });
      document.querySelectorAll(".lang-chip").forEach(b => b.addEventListener("click", () => {
        lookupLang = b.dataset.lang;
        document.querySelectorAll(".lang-chip").forEach(x => x.classList.toggle("on", x === b));
      }));
      document.querySelectorAll(".nav-chip").forEach(b => b.addEventListener("click", () => openSongLookup(songLookupUrl(lookupLang, b.dataset.nav))));
      const goSinger = name => {
        name = String(name || "").trim();
        if (!name) { alert("請輸入歌手全名"); return; }
        recordSingerHistory(name); renderSingerChips();
        openSongLookup(songSingerUrl(name));
      };
      document.getElementById("singerGo").addEventListener("click", () => goSinger(document.getElementById("singerSearch").value));
      document.getElementById("singerSearch").addEventListener("keydown", e => { if (e.key === "Enter") goSinger(e.target.value); });
      renderSingerChips();
      document.getElementById("keyUp").addEventListener("click", () => { keyShift = Math.min(12, keyShift + 1); renderKey(); });
      document.getElementById("keyDown").addEventListener("click", () => { keyShift = Math.max(-12, keyShift - 1); renderKey(); });
      document.querySelectorAll(".key-g").forEach(b => b.addEventListener("click", () => { keyGender = keyGender === b.dataset.g ? "" : b.dataset.g; renderKey(); }));
      document.getElementById("sendBtn").addEventListener("click", sendSong);
      document.getElementById("fNo").addEventListener("input", e => {
        const no = e.target.value.trim();
        document.getElementById("sendMsg").textContent = missingNos.has(no)
          ? `⚠️ 編號 ${no} 先前查過：無此歌曲。請確認編號有沒有打錯。` : "";
      });
      document.getElementById("fPaste").addEventListener("input", onPaste);
      document.querySelectorAll(".song-tabs button").forEach(b => b.addEventListener("click", () => { listTab = b.dataset.tab; b.blur(); renderLists(true); }));
      renderKey();
      setTab(activeTab);
    }

    function renderAll() { if (!bus || !document.getElementById("djCard")) return; renderDj(); renderQueue(); renderMgr(); }

    function renderKey() {
      document.getElementById("keyVal").textContent = keyShift === 0 ? "原調" : `${keyShift > 0 ? "升" : "降"} ${Math.abs(keyShift)}`;
      document.querySelectorAll(".key-g").forEach(b => b.classList.toggle("on", b.dataset.g === keyGender));
    }

    // 顯示的名字：這台車名單上選過的名字，沒有就用 LINE 名稱
    function myNick() {
      try {
        const no = JSON.parse(localStorage.getItem(`rosterNumberCache:${activityId}:${bus}`) || "null");
        const cached = JSON.parse(localStorage.getItem("pub:rosters") || "null");
        const roster = cached && cached.data && cached.data[`${activityId}:${bus}`];
        const p = roster && no ? (roster.passengers || []).find(x => String(x.no) === String(no)) : null;
        if (p) return p.name;
      } catch (e) {}
      return profile.displayName || "";
    }

    // 貼上音圓複製的內容：一首就直接填進欄位（還可以再調 Key）；好幾首就提示送出時一次點
    let pastedMany = [];
    function onPaste() {
      const box = document.getElementById("fPaste");
      const msg = document.getElementById("pasteMsg");
      const songs = parseSongPaste(box.value);
      pastedMany = [];
      if (!box.value.trim()) { msg.textContent = ""; return; }
      if (!songs.length) { msg.textContent = "看不出歌曲編號，請確認有選到編號那一行"; return; }
      if (songs.length === 1) {
        const x = songs[0];
        document.getElementById("fNo").value = x.no;
        document.getElementById("fTitle").value = x.title;
        document.getElementById("fSinger").value = x.singer;
        box.value = "";
        msg.textContent = `✅ 已帶入：${x.no} ${x.title}${x.singer ? "｜" + x.singer : ""}（要調 Key 可以再按下面的按鈕）`;
        return;
      }
      pastedMany = songs;
      msg.textContent = `偵測到 ${songs.length} 首：${songs.map(x => x.no + " " + x.title).join("、")}。按「送出點歌」會一次點這 ${songs.length} 首`;
    }

    function queueOne(x) {
      return queueSongAction("requestSong", {
        activityId, bus, userId: profile.userId, displayName: profile.displayName, nick: myNick(),
        id: `${myCode}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        no: x.no, title: x.title || "", singer: x.singer || "", keyShift, keyGender,
      });
    }
    function rememberMine(x) {
      if (!mySongs.some(s => String(s.no) === String(x.no))) mySongs.unshift({ no: x.no, title: x.title, singer: x.singer, count: 1 });
    }
    const waitText = notBefore => {
      const sec = Math.ceil((notBefore - Date.now()) / 1000);
      return sec > 1 ? `，${sec} 秒後送出（同一個人每 30 秒送出一首）` : "";
    };

    function sendSong() {
      if (pastedMany.length > 1) {
        const missMany = pastedMany.filter(x => missingNos.has(String(x.no)));
        if (missMany.length && !confirm(`⚠️ ${missMany.map(x => x.no).join("、")} 先前查過：無此歌曲。\n還是要一起點嗎？（按取消可先檢查編號）`)) return;
        const keyTxt = songKeyText({ keyShift, keyGender });
        if (!confirm(`一次點這 ${pastedMany.length} 首？${keyTxt ? `\n（每首都會${keyTxt}）` : ""}`)) return;
        let lastAt = 0;
        pastedMany.forEach(x => { lastAt = queueOne(x); rememberMine(x); });
        document.getElementById("sendMsg").textContent = `已排入：${pastedMany.map(x => x.no).join("、")}` +
          (pastedMany.length > 1 ? `（同一個人每 30 秒送出一首，最後一首約 ${Math.max(0, Math.ceil((lastAt - Date.now()) / 1000))} 秒後送出）` : "");
        pastedMany = [];
        document.getElementById("fPaste").value = "";
        document.getElementById("pasteMsg").textContent = "";
        keyShift = 0; keyGender = ""; renderKey();
        renderQueue(); renderLists();
        setTimeout(() => alive() && flushSongOutbox(() => alive() && refreshQueue()), 50);
        return;
      }
      if (document.getElementById("fPaste").value.trim()) onPaste(); // 貼了但還沒自動帶入的，送出前再解析一次
      const no = document.getElementById("fNo").value.trim();
      if (!/^\d{1,10}$/.test(no)) { alert("請輸入歌曲編號（數字）"); return; }
      if (missingNos.has(no) && !confirm(`⚠️ 編號 ${no} 先前查過：無此歌曲。\n請確認編號有沒有打錯，還是要點這首嗎？`)) return;
      const payload = {
        activityId, bus, userId: profile.userId, displayName: profile.displayName, nick: myNick(),
        id: `${myCode}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        no, title: document.getElementById("fTitle").value.trim(), singer: document.getElementById("fSinger").value.trim(),
        keyShift, keyGender,
      };
      const notBefore = queueSongAction("requestSong", payload);
      // 我的歌單先在本機加上（下一次讀公開表時會自動對齊）
      rememberMine(payload);
      ["fNo", "fTitle", "fSinger"].forEach(id => { document.getElementById(id).value = ""; });
      keyShift = 0; keyGender = ""; renderKey();
      document.getElementById("sendMsg").textContent = dj
        ? `已排入點歌清單：${no}${payload.title ? " " + payload.title : ""}${waitText(notBefore)}`
        : `已點：${no}${payload.title ? " " + payload.title : ""}${waitText(notBefore)}。目前沒人拿遙控器，有人拿起來後就會開始排隊`;
      renderQueue(); renderLists();
      setTimeout(() => alive() && flushSongOutbox(() => alive() && refreshQueue()), 50);
    }

    // ---------- 我的歌單／大家常點 ----------
    function renderSingerChips() {
      const box = document.getElementById("singerChips");
      if (!box) return;
      const hist = readSingerHistory();
      const hot = hotSingers(popular.filter(s => !missingNos.has(String(s.no)))).filter(n => !hist.some(h => h.name === n));
      const chip = n => `<button type="button" class="btn btn-ghost singer-chip" data-name="${esc(n)}">${esc(n)}</button>`;
      box.innerHTML =
        (hist.length ? `<div class="lbl">最近搜尋</div><div class="song-chips">${hist.slice(0, 8).map(h => chip(h.name)).join("")}</div>` : "") +
        (hot.length ? `<div class="lbl">🔥 熱門歌手（大家常點）</div><div class="song-chips">${hot.map(chip).join("")}</div>` : "");
      box.querySelectorAll(".singer-chip").forEach(b => b.addEventListener("click", () => {
        document.getElementById("singerSearch").value = b.dataset.name;
        recordSingerHistory(b.dataset.name); renderSingerChips();
        openSongLookup(songSingerUrl(b.dataset.name));
      }));
    }
    async function refreshLists() {
      const [mine, pop] = await Promise.all([fetchMySongs(profile.userId), fetchPopularSongs()]);
      if (mine) mySongs = mine;
      if (pop) popular = pop;
      renderLists(); renderSingerChips();
    }
    // 依曲號補填/編輯過的歌名歌手，套到大家常點/我的歌單（蓋過公開表上的舊資料）
    function applyCatalog(list) {
      (list || []).forEach(s => {
        const c = catalogOverrides.find(o => String(o.no) === String(s.no));
        if (c) { s.title = c.title || ""; s.singer = c.singer || ""; s.durationSec = c.durationSec || null; }
      });
      return list;
    }
    function catalogDuration(no) {
      const c = catalogOverrides.find(o => String(o.no) === String(no));
      return c && c.durationSec ? Number(c.durationSec) : null;
    }
    function durationHtml(no) {
      const d = catalogDuration(no);
      return d ? ` <span class="song-meta">⏱ ${songDurationText(d)}</span>` : "";
    }
    // 編輯表單的歌曲長度欄（計時記錄後可調整秒數，清空＝刪掉記錄）
    function durationFieldHtml(no) {
      const d = catalogDuration(no);
      return `<div class="song-dur">
            <span class="song-meta">歌曲長度（秒）</span>
            <input class="edit-duration" inputmode="numeric" placeholder="如 222" value="${d || ""}">
            <button type="button" class="btn btn-ghost dur-adj" data-d="-10">－10秒</button>
            <button type="button" class="btn btn-ghost dur-adj" data-d="10">＋10秒</button>
            <span class="song-meta dur-text">${d ? songDurationText(d) : ""}</span>
          </div>`;
    }
    function wireDurationField(scope) {
      if (!scope) return;
      const input = scope.querySelector(".edit-duration");
      if (!input) return;
      const sync = () => { const t = scope.querySelector(".dur-text"); if (t) t.textContent = songDurationText(input.value); };
      input.addEventListener("input", sync);
      scope.querySelectorAll(".dur-adj").forEach(b => b.addEventListener("click", () => {
        const v = Math.max(0, (Math.round(Number(input.value)) || 0) + Number(b.dataset.d));
        input.value = v || ""; sync();
      }));
    }
    function readDurationField(scope) {
      const input = scope && scope.querySelector(".edit-duration");
      if (!input) return undefined;
      const v = input.value.trim();
      return v === "" ? null : Math.max(1, Math.min(7200, Math.round(Number(v)) || 0)) || null;
    }
    // 編輯歌名/歌手共用工具列：查 AI 填欄位（不自動存）＋查音圓人工確認＋標記無此歌曲
    function editToolsHtml(no) {
      return `<div class="song-actions">
            ${aiQuotaExhausted() ? "" : `<button type="button" class="btn btn-ghost ai-lookup-btn" data-no="${esc(no)}">🤖 查歌手</button>`}
            <button type="button" class="btn btn-ghost corp-lookup-btn" data-no="${esc(no)}">🔍 查音圓 ↗</button>
            <button type="button" class="btn btn-ghost mark-missing-btn" data-no="${esc(no)}">✕ 無此歌曲</button>
          </div>
          <div class="song-ai-msg" hidden></div>`;
    }
    // scope: 編輯區塊元素；titleInput/singerInput: 該區塊的歌名/歌手欄位
    function wireEditTools(scope, titleInput, singerInput, onMarked) {
      if (!scope) return;
      const msg = scope.querySelector(".song-ai-msg");
      const showMsg = html => { if (msg) { msg.innerHTML = html; msg.hidden = !html; } };
      const corpBtn = scope.querySelector(".corp-lookup-btn");
      if (corpBtn) corpBtn.addEventListener("click", () => openSongLookup(songKeywordUrl(corpBtn.dataset.no)));
      const aiBtn = scope.querySelector(".ai-lookup-btn");
      if (aiBtn) aiBtn.addEventListener("click", async () => {
        aiBtn.disabled = true; aiBtn.textContent = "🤖 AI 查詢中…";
        showMsg("AI 搜尋中，約需幾秒…");
        try {
          const r = await lookupSongAi(activityId, aiBtn.dataset.no);
          if (r && r.found && (r.title || r.singer)) {
            if (r.title && titleInput) titleInput.value = r.title;
            if (r.singer && singerInput) singerInput.value = r.singer;
            showMsg(`🤖 AI 查到：<strong>${esc(r.title || "（無歌名）")}</strong>${r.singer ? "｜" + esc(r.singer) : ""}` +
              `${r.note ? `<br>依據：${esc(r.note)}` : ""}<br>⚠️ AI 可能答錯，請按「🔍 查音圓」確認正確後再按儲存。`);
          } else {
            showMsg(`🤖 AI 查不到編號 ${esc(aiBtn.dataset.no)}${r && r.note ? "（" + esc(r.note) + "）" : ""}。` +
              `請按「🔍 查音圓」確認；音圓也沒有的話，按「✕ 無此歌曲」記下來，下次有人輸入會直接提示。`);
          }
        } catch (e) {
          if (e.status === 429 || /額度/.test(e.message || "")) {
            aiQuotaExhaustedDate = pacificToday();
            try { localStorage.setItem("aiQuotaDate", aiQuotaExhaustedDate); } catch (err) {}
            document.querySelectorAll(".ai-lookup-btn").forEach(b => { b.style.display = "none"; });
          }
          showMsg("🤖 " + esc(e.message || "AI 查詢失敗") + "。可按「🔍 查音圓」人工查詢。");
        } finally {
          if (aiQuotaExhausted()) aiBtn.style.display = "none";
          else { aiBtn.disabled = false; aiBtn.textContent = "🤖 查歌手"; }
        }
      });
      const markBtn = scope.querySelector(".mark-missing-btn");
      if (markBtn) markBtn.addEventListener("click", async () => {
        if (!confirm(`確定編號 ${markBtn.dataset.no} 無此歌曲？\n記下來後，下次有人輸入這個編號會直接跳出「無此歌曲」提示。`)) return;
        markBtn.disabled = true; markBtn.textContent = "記錄中…";
        try {
          await recordSongMissing(activityId, markBtn.dataset.no, true);
          missingNos.add(String(markBtn.dataset.no));
          if (onMarked) onMarked();
          renderLists(); Object.keys(lastBoxHtml).forEach(k => delete lastBoxHtml[k]); renderQueue();
        } catch (e) { alert("記錄失敗：" + e.message); markBtn.disabled = false; markBtn.textContent = "✕ 無此歌曲"; }
      });
    }
    function renderLists(keepScroll) {
      const box = document.getElementById("songLists");
      if (!box) return;
      // 切換我的歌單/大家常點時，清單高度改變會讓 iOS 把畫面拉回上方；
      // 記住切換按鈕在畫面中的位置，重畫後補回位移，讓區塊停在原處（圖2的位置）。
      const tabsEl = document.querySelector(".song-tabs");
      const anchorTop = keepScroll && tabsEl ? tabsEl.getBoundingClientRect().top : null;
      const restoreAnchor = () => {
        if (anchorTop == null || !tabsEl) return;
        const adjust = () => { const d = tabsEl.getBoundingClientRect().top - anchorTop; if (Math.abs(d) > 1) window.scrollBy(0, d); };
        adjust(); requestAnimationFrame(adjust);
      };
      document.querySelectorAll(".song-tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === listTab));
      const list = applyCatalog(listTab === "mine" ? mySongs : popular.filter(s => !missingNos.has(String(s.no)))); // 無此歌曲不列大家常點
      if (!list.length) {
        box.innerHTML = `<div class="text-small">${listTab === "mine" ? "你還沒點過歌，點過的歌會留在這裡，下次一鍵再點" : "還沒有人點過歌"}</div>`;
        restoreAnchor();
        return;
      }
      box.innerHTML = list.map(s => {
        const missing = !s.title || !s.singer;
        const editing = editingListNo != null && String(editingListNo) === String(s.no);
        return `
        <div class="song-chip" data-no="${esc(s.no)}" data-title="${esc(s.title)}" data-singer="${esc(s.singer)}">
          <div><span class="song-no">${esc(s.no)}</span> ${esc(s.title)}${s.singer ? `<span class="song-meta">｜${esc(s.singer)}</span>` : ""}${missingNos.has(String(s.no)) ? ` <span class="song-badge missing-no">無此歌曲</span>` : ""}${durationHtml(s.no)}</div>
          ${missing
            ? `<button type="button" class="btn btn-ghost fill-btn" data-no="${esc(s.no)}">✏️ 補${!s.title ? "歌名" : "歌手"}</button>`
            : `<button type="button" class="edit-btn" data-no="${esc(s.no)}" aria-label="編輯歌名/歌手">✏️</button>`}
          ${listTab === "popular" ? `<span class="song-meta">${s.count} 次</span>`
            : `<button type="button" class="song-hide" data-no="${esc(s.no)}" aria-label="從我的歌單移除">✕</button>`}
        </div>${editing ? `
        <div class="song-list-edit">
          <div class="song-edit" style="margin-top:0;">
            <input class="list-edit-title" placeholder="歌名" value="${esc(s.title || "")}">
            <input class="list-edit-singer" placeholder="歌手" value="${esc(s.singer || "")}">
          </div>
          ${durationFieldHtml(s.no)}
          ${editToolsHtml(s.no)}
          <div class="song-actions">
            <button type="button" class="btn btn-primary save-list-info-btn" data-no="${esc(s.no)}">儲存</button>
            <button type="button" class="btn btn-ghost cancel-list-info-btn">取消</button>
            <span class="song-meta">存好後大家常點、我的歌單、排隊清單都會同步</span>
          </div>
        </div>` : ""}`;
      }).join("");
      box.querySelectorAll(".song-hide").forEach(b => b.addEventListener("click", e => {
        e.stopPropagation();
        const s0 = mySongs.find(x => String(x.no) === b.dataset.no);
        if (!confirm(`從我的歌單移除「${b.dataset.no}${s0 && s0.title ? " " + s0.title : ""}」？\n（之後再點這首，會自動回到歌單）`)) return;
        hideMySong(activityId, bus, profile.userId, b.dataset.no);
        mySongs = mySongs.filter(x => String(x.no) !== b.dataset.no);
        renderLists();
      }));
      const openListEdit = no => { editingListNo = no; renderLists(); const i = box.querySelector(".list-edit-title"); if (i) i.focus(); };
      box.querySelectorAll(".fill-btn, .edit-btn").forEach(b => b.addEventListener("click", e => {
        e.stopPropagation();
        openListEdit(b.dataset.no);
      }));
      box.querySelectorAll(".cancel-list-info-btn").forEach(b => b.addEventListener("click", () => { editingListNo = null; renderLists(); }));
      box.querySelectorAll(".song-list-edit").forEach(wrap => { wireDurationField(wrap); wireEditTools(wrap,
        wrap.querySelector(".list-edit-title"), wrap.querySelector(".list-edit-singer"),
        () => { editingListNo = null; }); });
      box.querySelectorAll(".save-list-info-btn").forEach(b => b.addEventListener("click", async () => {
        const wrap = b.closest(".song-list-edit");
        const title = wrap.querySelector(".list-edit-title").value.trim().slice(0, 60);
        const singer = wrap.querySelector(".list-edit-singer").value.trim().slice(0, 60);
        const durationSec = readDurationField(wrap);
        if (!title && !singer && durationSec == null) { alert("請至少填歌名或歌手"); return; }
        b.disabled = true; b.textContent = "儲存中…"; { const it=b.closest(".song-item,.song-compact,.song-first,.song-list-edit"); if(it) it.classList.add("syncing"); }
        try {
          await saveSongInfo(activityId, bus, { songId: `no:${b.dataset.no}`, no: b.dataset.no, title, singer, durationSec });
          catalogOverrides = catalogOverrides.filter(o => String(o.no) !== String(b.dataset.no))
            .concat([{ no: b.dataset.no, title, singer, durationSec, updatedAt: new Date().toISOString() }]);
          missingNos.delete(String(b.dataset.no)); // 存了歌名/歌手＝有這首歌，清掉無此歌曲記錄
          editingListNo = null; Object.keys(lastBoxHtml).forEach(k => delete lastBoxHtml[k]);
          renderLists(); renderQueue(); renderSingerChips();
        } catch (e) { alert("儲存失敗：" + e.message); b.disabled = false; b.textContent = "儲存"; }
      }));
      box.querySelectorAll(".song-chip").forEach(c => c.addEventListener("click", () => {
        // 缺歌名的直接點曲號就能補；有歌名的點了是帶入點歌欄位（✏️ 可編輯改錯）
        if (!c.dataset.title) { openListEdit(c.dataset.no); return; }
        document.getElementById("fNo").value = c.dataset.no;
        document.getElementById("fTitle").value = c.dataset.title;
        document.getElementById("fSinger").value = c.dataset.singer;
        document.getElementById("sendMsg").textContent = missingNos.has(String(c.dataset.no))
          ? `⚠️ 編號 ${c.dataset.no} 先前查過：無此歌曲。請確認編號有沒有打錯。` : "";
        document.getElementById("fNo").scrollIntoView({ behavior: "smooth", block: "center" });
      }));
      restoreAnchor();
    }

    // ---------- 遙控器 ----------
    const amDj = () => !!(dj && myCode && dj.u === myCode);
    // 告訴送出暫存：這台車現在有沒有人拿遙控器（沒有就先不上傳點歌）
    const setDjPresent = () => { window.SONG_DJ_PRESENT = window.SONG_DJ_PRESENT || {}; window.SONG_DJ_PRESENT[`${activityId}:${bus}`] = !!dj; };
    async function refreshDj() {
      if (djSyncing) return; // 樂觀更新同步中，不被舊資料蓋掉
      const had = !!dj;
      try { dj = await fetchSongDj(activityId, bus); } catch (e) {}
      setDjPresent();
      if (!had && dj) flushSongOutbox(() => alive() && refreshQueue()); // 有人拿起遙控器：先前記著的歌開始上傳
      renderDj(); renderQueue();
    }
    function renderDj(msg) {
      const box = document.getElementById("djCard");
      if (!box) return;
      let html;
      if (amDj()) {
        html = `🎛️ <strong>你正拿遙控器</strong>，請依清單幫大家輸入歌曲並更新狀態。
          <button type="button" class="btn btn-ghost btn-block" id="releaseDj" style="margin-top:8px;">交出遙控器</button>`;
      } else if (dj) {
        html = `🎛️ 目前拿遙控器的是：<strong>${esc(dj.nick || "（未命名）")}</strong>`;
        if (isMgr) html += `<button type="button" class="btn btn-ghost btn-block" id="releaseDj" style="margin-top:8px;">（管理者）收回遙控器</button>`;
      } else {
        html = `🎛️ 目前沒有人拿遙控器
          <button type="button" class="btn btn-ghost btn-block" id="claimDj" style="margin-top:8px;">我要拿遙控器</button>
          ${heldStats ? `<p style="margin:8px 0 0; font-weight:700; color:var(--stamp);">🎶 已有 ${heldStats.people} 人準備了 ${heldStats.songs} 首歌，等待有人拿起遙控器</p>` : ""}
          <p class="text-small" style="margin:6px 0 0; color:#888;">拿遙控器的人：坐司機旁邊，用遙控器幫大家輸入歌曲</p>`;
      }
      box.innerHTML = (msg ? `<p style="margin:0 0 8px; color:var(--stamp); font-weight:700;">${msg}</p>` : "") + html;
      box.style.background = djSyncing ? "#eef0f3" : "";
      box.style.color = djSyncing ? "#777" : "";
      const c = document.getElementById("claimDj"); if (c) { c.disabled = djSyncing; if (djSyncing) c.textContent = "同步中…"; c.addEventListener("click", claimDj); }
      const r = document.getElementById("releaseDj"); if (r) { r.disabled = djSyncing; if (djSyncing) r.textContent = "同步中…"; r.addEventListener("click", releaseDj); }
    }
    async function claimDj() {
      if (djSyncing) return;
      const prevDj = dj;
      dj = { u: myCode, nick: myNick() }; // 樂觀更新＋灰底同步中
      djSyncing = true; setDjPresent(); renderDj("同步中…"); renderQueue();
      try {
        const res = await apiClaimSongDj({ activityId, bus, userId: profile.userId, displayName: profile.displayName, nick: myNick() });
        djSyncing = false;
        if (res.status === "occupied") {
          dj = prevDj; setDjPresent();
          await refreshDj();
          renderDj(`目前是 ${esc(res.dj && res.dj.nick || "其他人")} 拿著遙控器，請他先交出，你才能接手`);
          return;
        }
        dj = { u: myCode, nick: res.dj && res.dj.nick, since: res.dj && res.dj.since };
        setDjPresent();
        try { localStorage.removeItem("pub:song-dj"); } catch (e) {}
        renderDj(res.status === "already" ? "你已經拿著遙控器了" : "你拿到遙控器了，開始排隊！");
        remoteTab = "pending"; if (document.getElementById("panel-remote")) setTab("remote");
        flushSongOutbox(() => alive() && refreshQueue());
        renderQueue();
      } catch (e) { djSyncing = false; dj = prevDj; setDjPresent(); renderDj("沒有成功：" + esc(e.message)); renderQueue(); }
    }
    async function releaseDj() {
      if (djSyncing) return;
      const mine = amDj();
      const prevDj = dj;
      const n = deriveSongQueue(baseEvents()).filter(x => x.status === "pending" || x.status === "queued" || x.status === "playing").length;
      const warn = n ? `\n\n交出後暫停排隊；目前未唱完的 ${n} 首（含正在唱），如果 ${n * SONG_CLEAR_MINUTES_PER_SONG} 分鐘內沒人接手就會清空。` : "";
      if (!confirm((mine ? "確定要交出遙控器嗎？" : "確定要收回遙控器嗎？") + warn)) return;
      dj = null; djSyncing = true; setDjPresent(); renderDj("同步中…"); renderQueue(); // 樂觀更新＋灰底
      try {
        await clearPause();
        await apiReleaseSongDj({ activityId, bus, userId: profile.userId });
        djSyncing = false;
        try { localStorage.removeItem("pub:song-dj"); } catch (e) {}
        renderDj(mine ? "你已交出遙控器" : "已收回遙控器");
        refreshQueue();
        renderQueue();
      } catch (e) { djSyncing = false; dj = prevDj; setDjPresent(); renderDj("沒有成功：" + esc(e.message)); renderQueue(); }
    }

    // ---------- 點歌清單 ----------
    async function refreshQueue() {
      const [ev, ov] = await Promise.all([loadSongLogVersioned(activityId, bus), fetchSongInfoOverrides(activityId, bus)]);
      if (ev) events = ev;
      if (ov) {
        infoOverrides = ov.items || [];
        const catJson = JSON.stringify(ov.catalog || []);
        if (catJson !== JSON.stringify(catalogOverrides)) {
          catalogOverrides = ov.catalog || [];
          if (editingListNo == null) { renderLists(); renderSingerChips(); } // 編輯中不重畫，免得輸入被洗掉
        }
        if (ov.playback && !pauseSyncing) { // 暫停樂觀更新同步中，不被舊資料蓋掉
          const wasPaused = playback.paused;
          playback = ov.playback;
          // 別人按了暫停/播放：本機計時跟著停/繼續（歌沒在唱不累計）
          if (songTimer && wasPaused !== playback.paused && playback.songId === songTimer.songId) {
            if (playback.paused && songTimer.startedAt) { songTimer.accumMs += Date.now() - songTimer.startedAt; songTimer.startedAt = null; }
            else if (!playback.paused && !songTimer.startedAt) songTimer.startedAt = Date.now();
          }
        }
        if (ov.claps) {
          const next = {};
          ov.claps.forEach(c => { next[c.songId] = c; });
          // 本機還沒送出的鼓掌先加上，避免總數倒退
          if (clapSongId && pendingClaps) {
            const cur = next[clapSongId] || { songId: clapSongId, total: 0, myCount: 0, recent: [] };
            cur.total = Math.max(cur.total, (clapsById[clapSongId] ? clapsById[clapSongId].total : 0));
            cur.myCount = Math.max(cur.myCount, (clapsById[clapSongId] ? clapsById[clapSongId].myCount : 0));
            next[clapSongId] = cur;
          }
          clapsById = next;
        }
        const missSet = new Set((ov.missing || []).map(o => String(o.no)));
        if (JSON.stringify([...missSet].sort()) !== JSON.stringify([...missingNos].sort())) {
          missingNos = missSet;
          if (editingListNo == null) renderLists();
          if (editingId == null) Object.keys(lastBoxHtml).forEach(k => delete lastBoxHtml[k]); // 警示跟著更新；編輯中不重畫
        }
      }
      renderQueue();
    }
    // 遙控台同步鎖的確認/逾時處理；回傳是否有變化（需要重畫）
    function reconcileStatusSync() {
      const ids = Object.keys(statusSync);
      if (!ids.length) return false;
      const outbox = readSongOutbox().filter(i => i.action === "setSongStatus" &&
        i.payload.activityId === activityId && i.payload.bus === bus);
      let changed = false;
      ids.forEach(id => {
        const lock = statusSync[id];
        const age = Date.now() - lock.at;
        const confirmed = events.some(e => e.type === "status" && String(e.id) === String(id) &&
          e.status === lock.status && Number(e.t) >= lock.at - 10000);
        const mine = outbox.filter(i => String(i.payload.id) === String(id) && i.payload.status === lock.status);
        if (confirmed || age > 10 * 60000) { delete statusSync[id]; changed = true; }
        else if (mine.length && mine.every(i => i.failed)) {
          delete statusSync[id]; changed = true;
          remoteMsg = "剛剛的操作沒有送成功，請再按一次。";
        } else if (lock.phase === "holding" && ((!mine.length && age >= 2500) || age >= 7000)) {
          lock.phase = "locked"; changed = true; // 已上機：移到已上機灰底
        } else if (lock.phase === "locked" && !mine.length && age >= 3500) {
          lock.phase = "silent"; changed = true; // 灰底解除，只留防跳鎖不擋操作
        }
      });
      if (changed) saveStatusSync();
      return changed;
    }
    // 公開表上的事件，加上手機上還沒送出的狀態變更（點歌人剛按的，先照實際效果顯示）
    function baseEvents() {
      reconcileStatusSync();
      const extra = readSongOutbox()
        .filter(i => i.action === "setSongStatus" && i.payload.activityId === activityId && i.payload.bus === bus)
        // holding 期間先留在待輸入灰底，不讓 outbox 的樂觀更新把歌先移走又被舊資料拉回
        .filter(i => !(i.payload.status === "queued" && statusSync[i.payload.id] && statusSync[i.payload.id].phase === "holding"))
        .map((i, n) => ({ type: "status", id: i.payload.id, status: i.payload.status, t: (Number(String(i.key).split("-")[0]) || Date.now()) + n / 1000 }));
      const maxT = events.reduce((m, e) => Math.max(m, Number(e.t) || 0), 0);
      // 本機的變更一定排在公開表已知事件之後
      const edits = infoOverrides.map(o => ({ type: "edit", id: o.songId, title: o.title || "", singer: o.singer || "", t: Date.parse(o.updatedAt) || 0 }));
      // 依曲號的全域資料（大家常點補的）也套到排隊清單；同一首的個別補填排在後面、同時間以個別為準
      const catEdits = catalogOverrides.map(o => ({ type: "edit", no: o.no, title: o.title || "", singer: o.singer || "", t: Date.parse(o.updatedAt) || 0 }));
      // locked/silent：公開清單還沒同步到也維持樂觀新狀態，不被舊資料拉回
      const locks = Object.entries(statusSync).filter(([, v]) => v.phase !== "holding")
        .map(([id, v], n) => ({ type: "status", id, status: v.status, t: maxT + 1000 + n }));
      return events.concat(catEdits, edits, extra.map((e, n) => Object.assign(e, { t: Math.max(e.t, maxT + 1 + n) })), locks);
    }

    // 點歌人改狀態：送出，並記下「改之前」的樣子，讓誤按時可以一鍵復原
    let undoInfo = null;
    const UNDO_MS = 20000;
    function djApply(actions, isUndo, opts) {
      const before = {};
      const beforeList = deriveSongQueue(baseEvents());
      beforeList.forEach(x => { before[x.id] = x.status; });
      const t = Date.now() + 10;
      const after = {};
      deriveSongQueue(baseEvents().concat(actions.map((a, i) => ({ type: "status", id: a.id, status: a.status, t: t + i }))))
        .forEach(x => { after[x.id] = x.status; });
      // 遙控台全部樂觀更新＋灰底：每個狀態操作都建立同步鎖，新狀態取代舊鎖。
      // 只有「已上機」先 holding 灰底留在原位；其他立刻移到新位置灰底（locked）。
      actions.forEach(a => {
        statusSync[a.id] = { at: Date.now(), status: a.status,
          phase: (opts && opts.holdQueued && a.status === "queued") ? "holding" : "locked" };
      });
      saveStatusSync();
      actions.forEach(a => queueSongAction("setSongStatus", { activityId, bus, userId: profile.userId, id: a.id, status: a.status }));
      const changed = Object.keys(after).filter(id => before[id] !== after[id]);
      if (!isUndo && changed.length) {
        // 復原順序：先把原本在唱的那首設回目前的歌，再把其他首改回原狀態
        const ops = changed.filter(id => before[id] === "playing").map(id => ({ id, status: "playing" }))
          .concat(changed.filter(id => before[id] !== "playing").map(id => ({ id, status: before[id] })));
        const byId = {}; beforeList.forEach(x => { byId[x.id] = x; });
        const label = changed.map(id => `${byId[id].no}${byId[id].title ? " " + byId[id].title : ""}：${SONG_STATUS_LABEL[before[id]]} → ${SONG_STATUS_LABEL[after[id]]}`).join("、");
        undoInfo = { ops, label, expires: Date.now() + UNDO_MS };
      } else if (isUndo) {
        undoInfo = null;
      }
      renderQueue();
      setTimeout(() => alive() && flushSongOutbox(() => alive() && refreshQueue()), 50);
    }

    // ---------- 三頁版共用：光影主色／暫停／計時／鼓掌 ----------
    function songPalette(no, prevNo) {
      const idx = n => { let h = 0; String(n || "").split("").forEach(c => { h = (h * 31 + c.charCodeAt(0)) % 997; }); return h % 8; };
      let i = idx(no);
      if (prevNo != null && String(prevNo) !== String(no) && idx(prevNo) === i) i = (i + 1) % 8; // 避開跟上一首同色
      return i;
    }
    const isPausedNow = nowSong => !!(nowSong && playback.paused && playback.songId === nowSong.id);
    function timerElapsedSec() {
      if (!songTimer) return 0;
      return Math.round((songTimer.accumMs + (songTimer.startedAt ? Date.now() - songTimer.startedAt : 0)) / 1000);
    }
    async function recordTimer() {
      if (!songTimer) return;
      const t = songTimer, sec = timerElapsedSec();
      songTimer = null;
      if (sec < 1) return;
      timerSyncing = true; // 樂觀灰底：記錄中控制列停用
      try {
        await saveSongState(activityId, bus, { action: "duration", songId: t.songId, no: t.no, title: t.title, singer: t.singer, durationSec: sec });
        catalogOverrides = catalogOverrides.filter(o => String(o.no) !== String(t.no))
          .concat([{ no: t.no, title: t.title, singer: t.singer, durationSec: sec, updatedAt: new Date().toISOString() }]);
        remoteMsg = `⏱ 已記錄 ${t.no}${t.title ? " " + t.title : ""} ${songDurationText(sec)}（${sec} 秒）`;
      } catch (e) { remoteMsg = "⏱ 秒數記錄失敗：" + e.message; }
      finally { timerSyncing = false; }
    }
    async function clearPause() {
      if (!playback.paused) return;
      playback = { paused: false, songId: "" };
      try { await saveSongState(activityId, bus, { action: "pause", paused: false, songId: "" }); } catch (e) {}
    }
    async function togglePause(nowSong) {
      if (!nowSong || pauseSyncing) return;
      const next = !isPausedNow(nowSong);
      const prev = playback;
      playback = { paused: next, songId: nowSong.id }; // 樂觀更新＋灰底同步中
      pauseSyncing = true;
      if (songTimer && songTimer.songId === nowSong.id) {
        if (next && songTimer.startedAt) { songTimer.accumMs += Date.now() - songTimer.startedAt; songTimer.startedAt = null; }
        else if (!next && !songTimer.startedAt) songTimer.startedAt = Date.now();
      }
      renderQueue();
      try { await saveSongState(activityId, bus, { action: "pause", paused: next, songId: nowSong.id }); }
      catch (e) { playback = prev; alert("暫停切換失敗：" + e.message); }
      finally { pauseSyncing = false; renderQueue(); }
    }
    let lastRenderedClap = { songId: null, total: 0 };
    function spawnClapFloats(n) {
      const btn = document.querySelector(".song-clap-btn");
      if (!btn) return;
      for (let i = 0; i < Math.min(5, n); i++) {
        const el = document.createElement("span");
        el.className = "clap-float";
        el.textContent = "👏";
        el.style.right = (8 + Math.random() * 36) + "px";
        el.style.animationDelay = (i * 0.12) + "s";
        btn.parentElement.appendChild(el);
        setTimeout(() => el.remove(), 1600);
      }
    }
    function flushClaps() {
      if (!pendingClaps || !clapSongId) return;
      const count = pendingClaps, songId = clapSongId;
      pendingClaps = 0;
      saveSongState(activityId, bus, { action: "clap", songId, no: (clapsById[songId] && clapsById[songId].no) || "", count, nick: myNick() })
        .then(r => {
          const cur = clapsById[songId] || { songId, total: 0, myCount: 0, recent: [] };
          cur.total = Math.max(cur.total, Number(r.total) || 0);
          cur.myCount = Math.max(cur.myCount, Number(r.myCount) || 0);
          clapsById[songId] = cur;
        })
        .catch(() => { pendingClaps += count; clapFlushTimer = setTimeout(flushClaps, 3000); });
    }
    function clap(nowSong) {
      if (!nowSong) return;
      const cur = clapsById[nowSong.id] || { songId: nowSong.id, no: nowSong.no, total: 0, myCount: 0, recent: [] };
      cur.total++; cur.myCount++;
      clapsById[nowSong.id] = cur;
      lastRenderedClap = { songId: nowSong.id, total: cur.total };
      const totalEl = document.querySelector(".clap-total");
      if (totalEl) totalEl.textContent = `👏 ${cur.total}`;
      const myEl = document.querySelector(".clap-my");
      if (myEl) myEl.textContent = `你已鼓掌 ${cur.myCount} 次`;
      spawnClapFloats(1);
      clapSongId = nowSong.id;
      pendingClaps++;
      clearTimeout(clapFlushTimer);
      clapFlushTimer = setTimeout(flushClaps, 800); // 批次送出，避免連點一按一請求
    }

    function renderQueue() {
      const list = deriveSongQueue(baseEvents());
      // 沒人拿遙控器：交出之後（或從來沒人拿過）才點的歌 → 尚未排隊（等有人拿起遙控器才排）
      if (!dj) {
        const ld = list.meta.lastDj;
        const cutoff = !ld ? -Infinity : ld.act === "release" ? ld.t : Infinity;
        list.forEach(x => { if (x.status === "pending" && Number(x.t) > cutoff) x.status = "held"; });
      }
      const known = new Set(list.map(x => x.id));
      const outbox = readSongOutbox().filter(i => i.action === "requestSong" && i.payload.activityId === activityId && i.payload.bus === bus && !known.has(i.payload.id));
      const sending = outbox.map(i => Object.assign({}, i.payload, { u: myCode,
        status: i.failed ? "failed" : !dj ? "held" : (i.notBefore && i.notBefore > Date.now() ? "waiting" : "sending"),
        waitSec: Math.ceil(((i.notBefore || 0) - Date.now()) / 1000), t: Date.now(), _outbox: i }));

      const canControl = amDj() || isMgr;
      const nowSong = list.find(x => x.status === "playing") || null;
      const queuedList = list.filter(x => x.status === "queued");
      const pendingList = list.filter(x => x.status === "pending");
      const heldList = list.filter(x => x.status === "held").concat(!dj ? sending : []);
      const sendingList = dj ? sending : [];
      const doneList = list.filter(x => x.status === "done").sort((a, b) => Number(b.statusT) - Number(a.statusT));
      const missingList = list.filter(x => x.status === "missing").sort((a, b) => Number(b.statusT) - Number(a.statusT));
      const endedList = list.filter(x => ["done", "missing", "cancelled", "cleared"].includes(x.status))
        .sort((a, b) => Number(b.statusT) - Number(a.statusT));
      const stats = !dj && heldList.length ? { people: new Set(heldList.map(x => x.u)).size, songs: heldList.length } : null;
      if (JSON.stringify(stats) !== JSON.stringify(heldStats)) { heldStats = stats; renderDj(); }
      const paused = isPausedNow(nowSong);
      if (songTimer && (!nowSong || songTimer.songId !== nowSong.id)) {
        recordTimer().then(() => { delete lastBoxHtml.remoteBox; if (alive()) renderQueue(); });
      }
      const prevDone = doneList[0] || null;
      const nextSong = queuedList[0] || pendingList[0] || null;

      const badgeText = x => isSyncingId(x.id) ? `${SONG_STATUS_LABEL[statusSync[x.id].status] || statusSync[x.id].status}・同步中` : x.status === "sending" ? "送出中…" : x.status === "failed" ? "送出失敗"
        : x.status === "held" ? "尚未排隊" : x.status === "waiting" ? `⏳ ${x.waitSec} 秒後送出`
        : SONG_STATUS_LABEL[x.status] || x.status;
      const clapOf = x => clapsById[x.id] || { total: 0, myCount: 0, recent: [] };
      const editBlock = x => editingId !== x.id ? "" : `
          <div class="song-edit">
            <input class="edit-title" placeholder="歌名" value="${esc(x.title || "")}">
            <input class="edit-singer" placeholder="歌手" value="${esc(x.singer || "")}">
          </div>
          ${durationFieldHtml(x.no)}
          ${editToolsHtml(x.no)}
          <div class="song-actions">
            <button type="button" class="btn btn-primary save-info-btn" data-id="${esc(x.id)}" data-no="${esc(x.no)}">儲存</button>
            <button type="button" class="btn btn-ghost cancel-info-btn">取消</button>
          </div>`;
      const canEdit = x => (x.u === myCode || canControl) &&
        ["pending", "queued", "playing", "held", "waiting", "sending", "done", "missing"].includes(x.status);
      const editBtn = x => canEdit(x) && editingId !== x.id
        ? `<button type="button" class="btn btn-ghost edit-info-btn" data-id="${esc(x.id)}">✏️ ${(!x.title || !x.singer) ? "補歌名／歌手" : "編輯"}</button>` : "";
      const editBtnSmall = x => canEdit(x) && editingId !== x.id
        ? `<button type="button" class="edit-btn edit-info-btn" data-id="${esc(x.id)}" aria-label="編輯歌名/歌手" style="flex-shrink:0;">✏️</button>` : "";
      const titleLine = x => `<span class="song-no">${esc(x.no)}</span> ${esc(x.title || "")}` +
        `${x.singer ? `<span class="song-meta">｜${esc(x.singer)}</span>` : ""}${durationHtml(x.no)}` +
        `${missingNos.has(String(x.no)) && x.status !== "missing" ? ` <span class="song-badge missing-no">無此歌曲（先前查無）</span>` : ""}`;
      const metaLine = x => {
        const key = songKeyText(x);
        return `<div class="song-meta">${key ? `🎚️ ${esc(key)}｜` : ""}點歌：${esc(x.nick || "乘客")}${x.u === myCode ? "（我）" : ""}</div>`;
      };
      // 緊湊列（正在播/遙控台清單）：編號圈＋曲號歌名＋歌手點歌人
      const compactRow = (x, ord, ordClass, extra) => `
        <div class="song-compact${isSyncingId(x.id) ? " syncing" : ""}${["done", "missing", "cancelled", "cleared"].includes(x.status) ? " song-grey" : ""}">
          ${ord != null ? `<span class="ord ${ordClass || ""}">${ord}</span>` : ""}
          <div class="grow"><div>${titleLine(x)}${isSyncingId(x.id) ? ` <span class="song-badge syncing">同步中</span>` : ""}</div>${metaLine(x)}${editBlock(x)}</div>
          ${extra || ""}
        </div>`;
      const fullItem = (x, actions) => `
        <div class="song-item${isSyncingId(x.id) ? " syncing" : ""}${["done", "missing", "cancelled", "cleared"].includes(x.status) ? " song-grey" : ""}">
          <div>${titleLine(x)} <span class="song-badge ${isSyncingId(x.id) ? "syncing" : esc(x.status)}">${esc(badgeText(x))}</span></div>
          ${metaLine(x)}
          ${actions || ""}
          ${editBlock(x)}
        </div>`;

      const p = list.meta && list.meta.paused;
      const hm = t => { const d = new Date(t); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
      const remoteBar = dj ? "" : p
        ? `<div style="background:#fff3e0; border-radius:10px; padding:10px; margin-bottom:10px; font-size:.85rem;">
            🎛️ <strong>遙控器被交出了，暫停排隊</strong><br>
            未唱完的 ${p.count} 首（含正在唱），如果到 ${hm(p.clearAt)}（約 ${Math.max(1, Math.ceil((p.clearAt - Date.now()) / 60000))} 分鐘後）還沒人拿起遙控器就會清空。</div>`
        : `<div style="background:#f3f4f6; border-radius:10px; padding:10px; margin-bottom:10px; font-size:.85rem;">
            🎛️ <strong>目前沒有人拿遙控器</strong><br>可以先點歌，有人拿起遙控器後就開始排隊。</div>`;
      const undoBar = canControl && undoInfo && undoInfo.expires > Date.now() ? `
        <div style="background:#fff7e6; border-radius:10px; padding:10px; margin-bottom:10px; font-size:.85rem;">
          剛剛：${esc(undoInfo.label)}
          <button type="button" class="btn btn-ghost btn-block" id="undoBtn" style="margin-top:6px;">↩️ 按錯了，復原</button>
        </div>` : "";

      // 正在播光影區塊（正在播頁含鼓掌；遙控台含控制列）
      const controlSyncing = anyGraySync() || pauseSyncing || timerSyncing;
      const flowHtml = withControls => {
        if (!nowSong) return `<div class="song-card${controlSyncing ? " syncing" : ""}"><h3>🎤 目前沒有正在唱的歌${controlSyncing ? "・同步中" : ""}</h3>
          <p class="text-small">${queuedList.length ? `已上機 ${queuedList.length} 首等唱${withControls && canControl ? "，按「下一首」開始" : ""}。`
            : pendingList.length ? `有 ${pendingList.length} 首等輸入機台。` : "還沒有人點歌，到「點歌」頁送出第一首吧。"}</p>
          ${withControls && canControl ? `<div class="song-control-row" style="border-top:none; margin-top:6px; padding-top:0;">
            <button type="button" class="prev-btn" ${prevDone && !controlSyncing ? "" : "disabled"} style="border-color:var(--line); color:var(--ink); background:#fff;">⏮ 上一首</button>
            <button type="button" class="main next-btn" ${queuedList.length && !controlSyncing ? "" : "disabled"} style="background:var(--ink); color:#fff;">下一首 ⏭</button>
          </div>` : ""}</div>`;
        const clap = clapOf(nowSong);
        const timing = songTimer && songTimer.songId === nowSong.id;
        const flowSyncing = isSyncingId(nowSong.id) || pauseSyncing;
        return `<div class="song-flow${paused ? " paused" : ""}${flowSyncing ? " syncing" : ""}" data-palette="${songPalette(nowSong.no, prevDone && prevDone.no)}">
          <div class="shine"></div>
          <span class="song-badge ${paused ? "" : "playing"}">${paused ? "⏸ 暫停中" : "🎤 正在播"}${flowSyncing ? "・同步中" : ""}</span>
          <div class="now-title">${esc(nowSong.no)} ${esc(nowSong.title || "")}</div>
          <div class="now-meta">${nowSong.singer ? esc(nowSong.singer) + "｜" : ""}點歌：${esc(nowSong.nick || "乘客")}${songKeyText(nowSong) ? "｜🎚️ " + esc(songKeyText(nowSong)) : ""}${durationHtml(nowSong.no)}</div>
          ${paused ? `<div class="paused-big">暫 停 中</div>` : ""}
          <div class="now-meta" style="margin-top:6px;">${nextSong ? `下一首：${esc(nextSong.no)} ${esc(nextSong.title || "")}${nextSong.status === "pending" ? "（等輸入機台）" : ""}` : "最後一首，唱完按「結束」"}</div>
          ${withControls ? `<div class="song-control-row">
            <button type="button" class="prev-btn" ${prevDone && !controlSyncing ? "" : "disabled"}>⏮ 上一首</button>
            <button type="button" class="main pause-btn${paused ? " resume" : ""}" ${controlSyncing ? "disabled" : ""}>${paused ? "▶ 播放" : "❚❚ 暫停"}</button>
            <button type="button" class="next-btn" ${controlSyncing ? "disabled" : ""}>${queuedList.length ? "下一首 ⏭" : "結束 ⏹"}</button>
            <button type="button" class="timer-btn${timing ? " timing" : ""}" ${controlSyncing ? "disabled" : ""}>${timing ? `⏱ ${songDurationText(timerElapsedSec()) || "0:00"}` : "⏱ 計時"}</button>
          </div>` : `<div class="song-clap-row">
            <div style="flex:1; min-width:0;">
              <div class="clap-total" style="font-size:1.3rem; font-weight:800;">👏 ${clap.total}</div>
              <div class="now-meta">唱得好就按鼓掌，可以連點！</div>
              <div class="now-meta clap-my">${clap.myCount ? `你已鼓掌 ${clap.myCount} 次` : ""}</div>
              ${clap.recent && clap.recent.length ? `<div class="now-meta">${clap.recent.map(n => esc(n) + " 👏").join("、")}</div>` : ""}
            </div>
            <button type="button" class="song-clap-btn">👏<br>鼓掌</button>
          </div>`}
        </div>`;
      };

      // ----- ① 點歌頁：我點的進度 -----
      const myList = list.filter(x => x.u === myCode).concat(sending)
        .sort((a, b) => Number(a.t) - Number(b.t));
      const myHtml = remoteBar + (myList.length ? myList.map(x => {
        let actions = "";
        if ((x.status === "pending" || x.status === "held") && !statusSync[x.id])
          actions += `<div class="song-actions"><button type="button" class="btn btn-ghost cancel-btn" data-id="${esc(x.id)}">取消我點的這首</button></div>`;
        if (x.status === "held" || x.status === "waiting")
          actions += `<div class="song-actions"><button type="button" class="btn btn-ghost unqueue-btn" data-id="${esc(x.id)}">取消（還沒${x.status === "held" ? "排隊" : "送出"}）</button></div>`;
        if (x.status === "cleared")
          actions += `<div class="song-actions"><button type="button" class="btn btn-ghost again-btn" data-id="${esc(x.id)}">🔁 重新點</button></div>`;
        if (x.status === "failed")
          actions += `<div class="song-actions"><button type="button" class="btn btn-ghost retry-btn" data-id="${esc(x.id)}">重新送出</button></div>`;
        if (editBtn(x)) actions += `<div class="song-actions">${editBtn(x)}</div>`;
        const clap = clapOf(x);
        return fullItem(x, actions + (clap.total ? `<div class="song-meta">👏 ${clap.total}</div>` : ""));
      }).join("") : `<div class="text-small">你還沒點歌，送出後進度會顯示在這裡（等輸入機台 → 已上機等唱 → 正在唱）。</div>`);

      // ----- ② 正在播頁（全車看＋鼓掌） -----
      const nowHtml = flowHtml(false) + `
        <div class="song-card">
          <div class="song-chips" style="margin-bottom:8px;">
            <span class="song-badge queued">已上機等唱 ${queuedList.length} 首</span>
            <span class="song-badge pending">排隊等輸入 ${pendingList.length + heldList.length} 首</span>
            <span class="song-badge">已結束 ${endedList.length} 首</span>
            <span class="song-badge">${dj ? "🎛️ 遙控器：" + esc(dj.nick || "（未命名）") : "🎛️ 沒人拿遙控器"}</span>
          </div>
          ${remoteBar}
          ${queuedList.length ? `<div><strong>已上機等唱</strong></div>${queuedList.map((x, i) => compactRow(x, i + 1, "onmachine")).join("")}` : ""}
          ${pendingList.length || heldList.length || sendingList.length ? `<div style="margin-top:10px;"><strong>排隊等輸入機台</strong></div>${
            pendingList.concat(heldList, sendingList).map((x, i) => compactRow(x, queuedList.length + i + 1, "pending")).join("")}` : ""}
          ${!queuedList.length && !pendingList.length && !heldList.length ? `<div class="text-small">目前沒有排隊的歌</div>` : ""}
          ${endedList.length ? `<details class="song-collapsed" id="endedBoxNow"${finishedOpen ? " open" : ""}>
            <summary>✓ 已結束（${endedList.length}）⌄ 點開</summary>
            ${endedList.slice(0, 30).map(x => compactRow(x, null, "",
              `<span class="song-meta">${x.status === "missing" ? "無此歌曲" : x.status === "done" ? "已唱完" : badgeText(x)}${clapOf(x).total ? ` 👏 ${clapOf(x).total}` : ""}</span>`)).join("")}
          </details>` : ""}
        </div>`;

      // ----- ③ 遙控台 -----
      let remoteHtml;
      if (!canControl) {
        remoteHtml = `<div class="song-card"><p class="text-small" style="margin:0;">
          ${dj ? `目前是 <strong>${esc(dj.nick || "其他人")}</strong> 拿著遙控器，請他交出後你才能接手。`
               : "按上面「我要拿遙控器」，就能在這裡依序把大家點的歌輸入機台。"}
          </p><p class="text-small">已上機等唱 ${queuedList.length} 首・等輸入機台 ${pendingList.length + heldList.length} 首</p></div>`;
      } else if (remoteTab === "pending") {
        const waitList = pendingList.concat(heldList, sendingList);
        remoteHtml = `<div class="song-card">${undoBar}${remoteBar}
          ${remoteMsg ? `<div style="background:#e6f4ea; border-radius:10px; padding:10px; margin-bottom:10px; font-size:.9rem;">${esc(remoteMsg)}</div>` : ""}
          <div class="song-subtabs">
            <button type="button" class="btn btn-ghost on" data-rtab="pending">待輸入機台 ${waitList.length} 首</button>
            <button type="button" class="btn btn-ghost" data-rtab="onmachine">已上機等唱 ${queuedList.length} 首</button>
          </div>
          ${waitList.length ? waitList.map((x, i) => i === 0 ? `
            <div class="song-first${isSyncingId(x.id) ? " syncing" : ""}">
              <div>${titleLine(x)} <span class="song-badge ${isSyncingId(x.id) ? "syncing" : "pending"}">${esc(badgeText(x))}</span></div>
              ${metaLine(x)}
              ${["sending", "waiting", "failed"].includes(x.status)
                ? `<div class="song-meta" style="margin-top:6px;">送出後就能輸入機台</div>`
                : `<div class="song-actions">
                <button type="button" class="btn btn-ghost st-btn" data-id="${esc(x.id)}" data-st="missing" ${isSyncingId(x.id) ? "disabled" : ""}>✕ 無此歌曲</button>
                <button type="button" class="btn btn-primary st-btn" data-id="${esc(x.id)}" data-st="queued" ${isSyncingId(x.id) ? "disabled" : ""}>${isSyncingId(x.id) ? "✓ 已上機・同步中" : "✓ 已上機"}</button>
              </div>`}
              ${!isSyncingId(x.id) && editBtn(x) ? `<div class="song-actions">${editBtn(x)}</div>` : ""}
              ${editBlock(x)}
            </div>` : compactRow(x, queuedList.length + i + 1, "pending", editBtnSmall(x))).join("")
            : `<div class="text-small">沒有等輸入機台的歌</div>`}
          <details class="song-collapsed" id="missingBoxRemote"${missingOpen ? " open" : ""}>
            <summary>✕ 無此歌曲（${missingList.length}）${missingList.some(x => isSyncingId(x.id)) ? "・同步中" : ""} ⌄ 點開</summary>
            ${missingList.length ? missingList.map(x => fullItem(x, `<div class="song-actions">
                <button type="button" class="btn btn-ghost st-btn" data-id="${esc(x.id)}" data-st="pending" ${isSyncingId(x.id) ? "disabled" : ""}>↩️ 復原誤按</button>
                <button type="button" class="btn btn-ghost corp-lookup-btn2" data-no="${esc(x.no)}">🔍 查音圓</button>
                ${isSyncingId(x.id) ? "" : editBtn(x)}
              </div>`)).join("") : `<div class="text-small" style="padding:6px 0;">輸入機台時查無編號的歌會移到這裡，不佔排隊。</div>`}
          </details>
        </div>`;
      } else {
        remoteHtml = flowHtml(true) + `<div class="song-card">${undoBar}${remoteBar}
          ${remoteMsg ? `<div style="background:#e6f4ea; border-radius:10px; padding:10px; margin-bottom:10px; font-size:.9rem;">${esc(remoteMsg)}</div>` : ""}
          <div class="song-subtabs">
            <button type="button" class="btn btn-ghost" data-rtab="pending">待輸入機台 ${pendingList.length + heldList.length} 首</button>
            <button type="button" class="btn btn-ghost on" data-rtab="onmachine">已上機等唱 ${queuedList.length} 首</button>
          </div>
          ${queuedList.length ? queuedList.map((x, i) => compactRow(x, i + 1, "onmachine", editBtnSmall(x))).join("")
            : `<div class="text-small">沒有已上機等唱的歌，先到「待輸入機台」把歌輸入機台。</div>`}
          <details class="song-collapsed" id="endedBoxRemote"${endedOpenRemote ? " open" : ""}>
            <summary>✓ 已結束（${doneList.length}）已唱完${doneList.some(x => isSyncingId(x.id)) ? "・同步中" : ""} ⌄ 點開</summary>
            ${doneList.length ? doneList.slice(0, 30).map(x => compactRow(x, null, "",
              `<span class="song-meta">${clapOf(x).total ? `👏 ${clapOf(x).total} ` : ""}</span>${isSyncingId(x.id) ? "" : editBtnSmall(x)}`)).join("")
              : `<div class="text-small" style="padding:6px 0;">唱完的歌會移到這裡。無此歌曲不在這裡，在「待輸入機台」最下面。</div>`}
          </details>
        </div>`;
      }

      const ctx = { list, nowSong, queuedList, pendingList, doneList, canControl };
      setBox("myBox", myHtml, ctx);
      setBox("nowBox", nowHtml, ctx);
      setBox("remoteBox", remoteHtml, ctx);
      // 別人鼓掌：總數增加時在正在播頁飄 👏
      if (nowSong) {
        const total = clapOf(nowSong).total;
        if (lastRenderedClap.songId === nowSong.id && total > lastRenderedClap.total && activeTab === "now")
          spawnClapFloats(total - lastRenderedClap.total);
        if (lastRenderedClap.songId !== nowSong.id || total > lastRenderedClap.total)
          lastRenderedClap = { songId: nowSong.id, total };
      }
    }

    function setBox(id, html, ctx) {
      const box = document.getElementById(id);
      if (!box) return;
      if (lastBoxHtml[id] === html && box.innerHTML) return;
      // 編輯中不重畫含編輯表單的區塊，避免輸入被洗掉
      if (editingId && box.querySelector(".edit-title")) return;
      lastBoxHtml[id] = html;
      box.innerHTML = html;
      wireQueueBox(box, ctx);
    }

    function wireQueueBox(box, ctx) {
      const { list, nowSong, queuedList, doneList } = ctx;
      box.querySelectorAll("[data-rtab]").forEach(b => b.addEventListener("click", () => {
        remoteTab = b.dataset.rtab; delete lastBoxHtml.remoteBox; renderQueue();
      }));
      const missBox = box.querySelector("#missingBoxRemote");
      if (missBox) missBox.addEventListener("toggle", () => { missingOpen = missBox.open; });
      const endR = box.querySelector("#endedBoxRemote");
      if (endR) endR.addEventListener("toggle", () => { endedOpenRemote = endR.open; });
      const endN = box.querySelector("#endedBoxNow");
      if (endN) endN.addEventListener("toggle", () => { finishedOpen = endN.open; });
      const undoBtn = box.querySelector("#undoBtn");
      if (undoBtn) undoBtn.addEventListener("click", () => {
        if (!undoInfo || undoBtn.disabled) return;
        undoBtn.disabled = true; undoBtn.textContent = "↩️ 復原・同步中"; undoBtn.parentElement.style.background = "#eef0f3";
        undoInfo.ops.forEach(op => {
          const x = list.find(y => y.id === op.id);
          if (x && op.status !== "missing" && missingNos.has(String(x.no))) {
            missingNos.delete(String(x.no));
            recordSongMissing(activityId, x.no, false).catch(() => {});
          }
        });
        djApply(undoInfo.ops, true); renderLists();
      });
      const pauseBtn = box.querySelector(".pause-btn");
      if (pauseBtn) pauseBtn.addEventListener("click", () => togglePause(nowSong));
      const timerBtn = box.querySelector(".timer-btn");
      if (timerBtn) timerBtn.addEventListener("click", async () => {
        if (!nowSong) return;
        if (songTimer && songTimer.songId === nowSong.id) { await recordTimer(); }
        else {
          if (songTimer) await recordTimer();
          songTimer = { songId: nowSong.id, no: nowSong.no, title: nowSong.title || "", singer: nowSong.singer || "",
            accumMs: 0, startedAt: isPausedNow(nowSong) ? null : Date.now() };
          remoteMsg = "";
        }
        delete lastBoxHtml.remoteBox; renderQueue();
      });
      const nextBtn = box.querySelector(".next-btn");
      if (nextBtn) nextBtn.addEventListener("click", async () => {
        if (nextBtn.disabled) return;
        if (!queuedList.length && !nowSong) return;
        nextBtn.disabled = true; // 防連點；最後一首時這顆是「結束」
        if (songTimer && nowSong && songTimer.songId === nowSong.id) await recordTimer();
        await clearPause();
        const actions = [];
        if (nowSong) actions.push({ id: nowSong.id, status: "done" });
        // 只拉已上機的第一首，不拉還沒輸入機台的；沒有已上機＝最後一首，只結束目前這首
        if (queuedList.length) actions.push({ id: queuedList[0].id, status: "playing" });
        djApply(actions);
      });
      const prevBtn = box.querySelector(".prev-btn");
      if (prevBtn) prevBtn.addEventListener("click", async () => {
        if (!doneList.length) return;
        if (songTimer && nowSong && songTimer.songId === nowSong.id) await recordTimer();
        await clearPause();
        const actions = [];
        if (nowSong) actions.push({ id: nowSong.id, status: "queued" }); // 目前這首退回已上機最前面
        actions.push({ id: doneList[0].id, status: "playing" });
        djApply(actions);
      });
      const clapBtn = box.querySelector(".song-clap-btn");
      if (clapBtn) clapBtn.addEventListener("click", () => clap(nowSong));
      box.querySelectorAll(".corp-lookup-btn2").forEach(b => b.addEventListener("click", () => openSongLookup(songKeywordUrl(b.dataset.no))));
      box.querySelectorAll(".st-btn").forEach(b => b.addEventListener("click", () => {
        if (b.disabled || isSyncingId(b.dataset.id)) return; // 同步中灰底，防重複點
        if (b.classList.contains("btn-primary") && b.dataset.st !== "queued") return;
        { // 立刻灰底停用，不等重畫（已上機/無此歌曲/復原誤按都一樣）
          const card = b.closest(".song-first, .song-item, .song-compact");
          if (card) {
            card.classList.add("syncing");
            card.querySelectorAll(".st-btn").forEach(x => { x.disabled = true; });
            b.textContent = `${b.textContent}・同步中`;
          }
        }
        djApply([{ id: b.dataset.id, status: b.dataset.st }], false, { holdQueued: b.dataset.st === "queued" });
        const target = list.find(x => x.id === b.dataset.id);
        if (target && /^\d{1,10}$/.test(String(target.no))) {
          if (b.dataset.st === "missing") {
            missingNos.add(String(target.no));
            recordSongMissing(activityId, target.no, true).catch(() => {});
            renderLists();
          } else if (["queued", "playing", "done", "pending"].includes(b.dataset.st) && missingNos.has(String(target.no))) {
            missingNos.delete(String(target.no));
            recordSongMissing(activityId, target.no, false).catch(() => {});
            renderLists();
          }
        }
      }));
      box.querySelectorAll(".cancel-btn").forEach(b => b.addEventListener("click", () => {
        if (!confirm("確定要取消這首嗎？")) return;
        queueSongAction("cancelSong", { activityId, bus, userId: profile.userId, id: b.dataset.id });
        events = events.concat([{ type: "cancel", id: b.dataset.id, u: myCode, t: Date.now() }]);
        renderQueue();
      }));
      box.querySelectorAll(".again-btn").forEach(b => b.addEventListener("click", () => {
        const x = list.find(y => y.id === b.dataset.id);
        if (!x) return;
        const prevKey = keyShift, prevG = keyGender;
        keyShift = Number(x.keyShift) || 0; keyGender = x.keyGender || "";
        queueOne({ no: x.no, title: x.title, singer: x.singer });
        keyShift = prevKey; keyGender = prevG;
        document.getElementById("sendMsg").textContent = `已重新點：${x.no}${x.title ? " " + x.title : ""}`;
        renderQueue();
      }));
      box.querySelectorAll(".unqueue-btn").forEach(b => b.addEventListener("click", () => {
        removeQueuedSong(b.dataset.id);
        renderQueue();
      }));
      box.querySelectorAll(".edit-info-btn").forEach(b => b.addEventListener("click", () => { editingId = b.dataset.id; renderQueue(); }));
      box.querySelectorAll(".song-item, .song-compact, .song-first").forEach(itemEl => {
        if (itemEl.querySelector(".edit-title")) {
          wireDurationField(itemEl);
          wireEditTools(itemEl, itemEl.querySelector(".edit-title"), itemEl.querySelector(".edit-singer"),
            () => { editingId = null; Object.keys(lastBoxHtml).forEach(k => delete lastBoxHtml[k]); });
        }
      });
      box.querySelectorAll(".cancel-info-btn").forEach(b => b.addEventListener("click", () => {
        editingId = null; Object.keys(lastBoxHtml).forEach(k => delete lastBoxHtml[k]); renderQueue();
      }));
      box.querySelectorAll(".save-info-btn").forEach(b => b.addEventListener("click", async () => {
        const itemEl = b.closest(".song-item, .song-compact, .song-first");
        const title = itemEl.querySelector(".edit-title").value.trim().slice(0, 60);
        const singer = itemEl.querySelector(".edit-singer").value.trim().slice(0, 60);
        const durationSec = readDurationField(itemEl);
        if (!title && !singer && durationSec == null) { alert("請至少填歌名或歌手"); return; }
        b.disabled = true; b.textContent = "儲存中…"; { const it=b.closest(".song-item,.song-compact,.song-first,.song-list-edit"); if(it) it.classList.add("syncing"); }
        try {
          const out = readSongOutbox(); const hit = out.find(i => i.action === "requestSong" && i.payload.id === b.dataset.id);
          if (hit) { hit.payload.title = title; hit.payload.singer = singer; writeSongOutbox(out);
            recordSongMissing(activityId, b.dataset.no, false).catch(() => {}); }
          else {
            await saveSongInfo(activityId, bus, { songId: b.dataset.id, no: b.dataset.no, title, singer, durationSec });
            const at = new Date().toISOString();
            infoOverrides = infoOverrides.filter(o => o.songId !== b.dataset.id)
              .concat([{ songId: b.dataset.id, no: b.dataset.no, title, singer, updatedAt: at }]);
            catalogOverrides = catalogOverrides.filter(o => String(o.no) !== String(b.dataset.no))
              .concat([{ no: b.dataset.no, title, singer, durationSec, updatedAt: at }]);
          }
          if (title || singer) missingNos.delete(String(b.dataset.no));
          [mySongs, popular].forEach(list2 => list2.forEach(s2 => {
            if (String(s2.no) === String(b.dataset.no)) { s2.title = title; s2.singer = singer; s2.durationSec = durationSec; }
          }));
          editingId = null; Object.keys(lastBoxHtml).forEach(k => delete lastBoxHtml[k]);
          renderQueue(); renderLists(); renderSingerChips();
        } catch (e) { alert("儲存失敗：" + e.message); b.disabled = false; b.textContent = "儲存"; }
      }));
      box.querySelectorAll(".retry-btn").forEach(b => b.addEventListener("click", () => {
        const list2 = readSongOutbox();
        list2.forEach(i => { if (i.payload.id === b.dataset.id) { i.failed = false; i.tries = 0; i.next = 0; } });
        writeSongOutbox(list2);
        flushSongOutbox(() => alive() && refreshQueue());
        renderQueue();
      }));
    }

    // ---------- 管理者：分享這台車的入口 ----------
    function renderMgr() {
      const box = document.getElementById("mgrBox");
      if (!box) return;
      box.innerHTML = isMgr ? `
        <div class="song-card">
          <h3>🛠️ 管理者</h3>
          <button type="button" class="btn btn-ghost btn-block" id="shareEntry">📤 分享 ${esc(bus)} 車點歌入口（卡片）</button>
          <a class="btn btn-ghost btn-block" style="margin-top:8px;" href="index.html?page=song&activityId=${encodeURIComponent(activityId)}">其他車</a>
        </div>` : "";
      const b = document.getElementById("shareEntry");
      if (b) b.addEventListener("click", () => shareSongEntry(activity, bus));
    }

    main();
  },
};
