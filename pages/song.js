/* 頁面：song（車上點歌）
   index.html?page=song&activityId=xxx&bus=B[&dj=1]
   - 乘客：輸入音圓編號（歌名、原唱選填）、升降 Key、女／男 Key，一鍵送出；我的歌單、大家常點可直接點
   - 拿遙控器的人：第一個按「我要拿遙控器」的人；可以把每首歌標成 已輸入／正在唱／唱完了／沒這首歌
   - 沒人拿遙控器時，點的歌照樣上傳，但顯示「尚未排隊」，並統計幾人準備了幾首；有人拿起遙控器就依點歌時間開始排隊；
     遙控器被交出時暫停排隊，「當時排隊首數 × 5 分鐘」內沒人接手，排隊中的歌就清空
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
    .song-badge.missing-no { background:#fde2e2; color:#c22; }
    .song-ai-msg { font-size:.82rem; color:#555; margin-top:6px; line-height:1.5; }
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
      every(10000, () => { if (document.visibilityState === "visible") { refreshQueue(); refreshDj(); } });
      every(3000, () => flushSongOutbox(() => alive() && renderQueue()));
      every(4000, () => { if (undoInfo && undoInfo.expires <= Date.now()) { undoInfo = null; renderQueue(); } });
      every(1000, () => { if (readSongOutbox().some(i => i.notBefore && i.notBefore > Date.now() - 1000)) renderQueue(); }); // 倒數秒數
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

    // ---------- 主畫面 ----------
    function renderShell() {
      app.innerHTML = `
        <div class="song-card" id="djCard"></div>
        <div class="song-card">
          <h3>🎵 我要點歌</h3>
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
        <div class="song-card"><h3>📋 ${esc(bus)} 車點歌清單</h3><div id="queueBox"><div class="text-small">載入中…</div></div></div>
        ${""}
        <div id="mgrBox"></div>`;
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
      document.querySelectorAll(".song-tabs button").forEach(b => b.addEventListener("click", () => { listTab = b.dataset.tab; renderLists(); }));
      renderKey();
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
        if (c) { s.title = c.title || ""; s.singer = c.singer || ""; }
      });
      return list;
    }
    // 編輯歌名/歌手共用工具列：查 AI 填欄位（不自動存）＋查音圓人工確認＋標記無此歌曲
    function editToolsHtml(no) {
      return `<div class="song-actions">
            ${aiQuotaExhausted() ? "" : `<button type="button" class="btn btn-ghost ai-lookup-btn" data-no="${esc(no)}">🤖 查歌手</button>`}
            <button type="button" class="btn btn-ghost corp-lookup-btn" data-no="${esc(no)}">🔍 查音圓 ↗</button>
            <button type="button" class="btn btn-ghost mark-missing-btn" data-no="${esc(no)}">🚫 無此歌曲</button>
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
              `請按「🔍 查音圓」確認；音圓也沒有的話，按「🚫 無此歌曲」記下來，下次有人輸入會直接提示。`);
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
          renderLists(); lastQueueHtml = ""; renderQueue();
        } catch (e) { alert("記錄失敗：" + e.message); markBtn.disabled = false; markBtn.textContent = "🚫 無此歌曲"; }
      });
    }
    function renderLists() {
      const box = document.getElementById("songLists");
      if (!box) return;
      document.querySelectorAll(".song-tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === listTab));
      const list = applyCatalog(listTab === "mine" ? mySongs : popular.filter(s => !missingNos.has(String(s.no)))); // 無此歌曲不列大家常點
      if (!list.length) {
        box.innerHTML = `<div class="text-small">${listTab === "mine" ? "你還沒點過歌，點過的歌會留在這裡，下次一鍵再點" : "還沒有人點過歌"}</div>`;
        return;
      }
      box.innerHTML = list.map(s => {
        const missing = !s.title || !s.singer;
        const editing = editingListNo != null && String(editingListNo) === String(s.no);
        return `
        <div class="song-chip" data-no="${esc(s.no)}" data-title="${esc(s.title)}" data-singer="${esc(s.singer)}">
          <div><span class="song-no">${esc(s.no)}</span> ${esc(s.title)}${s.singer ? `<span class="song-meta">｜${esc(s.singer)}</span>` : ""}${missingNos.has(String(s.no)) ? ` <span class="song-badge missing-no">無此歌曲</span>` : ""}</div>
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
      box.querySelectorAll(".song-list-edit").forEach(wrap => wireEditTools(wrap,
        wrap.querySelector(".list-edit-title"), wrap.querySelector(".list-edit-singer"),
        () => { editingListNo = null; }));
      box.querySelectorAll(".save-list-info-btn").forEach(b => b.addEventListener("click", async () => {
        const wrap = b.closest(".song-list-edit");
        const title = wrap.querySelector(".list-edit-title").value.trim().slice(0, 60);
        const singer = wrap.querySelector(".list-edit-singer").value.trim().slice(0, 60);
        if (!title && !singer) { alert("請至少填歌名或歌手"); return; }
        b.disabled = true; b.textContent = "儲存中…";
        try {
          await saveSongInfo(activityId, bus, { songId: `no:${b.dataset.no}`, no: b.dataset.no, title, singer });
          catalogOverrides = catalogOverrides.filter(o => String(o.no) !== String(b.dataset.no))
            .concat([{ no: b.dataset.no, title, singer, updatedAt: new Date().toISOString() }]);
          missingNos.delete(String(b.dataset.no)); // 存了歌名/歌手＝有這首歌，清掉無此歌曲記錄
          editingListNo = null; lastQueueHtml = "";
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
    }

    // ---------- 遙控器 ----------
    const amDj = () => !!(dj && myCode && dj.u === myCode);
    // 告訴送出暫存：這台車現在有沒有人拿遙控器（沒有就先不上傳點歌）
    const setDjPresent = () => { window.SONG_DJ_PRESENT = window.SONG_DJ_PRESENT || {}; window.SONG_DJ_PRESENT[`${activityId}:${bus}`] = !!dj; };
    async function refreshDj() {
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
      const c = document.getElementById("claimDj"); if (c) c.addEventListener("click", claimDj);
      const r = document.getElementById("releaseDj"); if (r) r.addEventListener("click", releaseDj);
    }
    async function claimDj() {
      renderDj("處理中…");
      try {
        const res = await apiClaimSongDj({ activityId, bus, userId: profile.userId, displayName: profile.displayName, nick: myNick() });
        if (res.status === "occupied") {
          await refreshDj();
          renderDj(`目前是 ${esc(res.dj && res.dj.nick || "其他人")} 拿著遙控器，請他先交出，你才能接手`);
          return;
        }
        dj = { u: myCode, nick: res.dj && res.dj.nick, since: res.dj && res.dj.since };
        setDjPresent();
        try { localStorage.removeItem("pub:song-dj"); } catch (e) {}
        renderDj(res.status === "already" ? "你已經拿著遙控器了" : "你拿到遙控器了，開始排隊！");
        flushSongOutbox(() => alive() && refreshQueue());
        renderQueue();
      } catch (e) { renderDj("沒有成功：" + esc(e.message)); }
    }
    async function releaseDj() {
      const mine = amDj();
      const n = deriveSongQueue(baseEvents()).filter(x => x.status === "pending" || x.status === "queued").length;
      const warn = n ? `\n\n交出後暫停排隊；目前排隊的 ${n} 首，如果 ${n * SONG_CLEAR_MINUTES_PER_SONG} 分鐘內沒人接手就會清空。` : "";
      if (!confirm((mine ? "確定要交出遙控器嗎？" : "確定要收回遙控器嗎？") + warn)) return;
      try {
        await apiReleaseSongDj({ activityId, bus, userId: profile.userId });
        dj = null;
        setDjPresent();
        try { localStorage.removeItem("pub:song-dj"); } catch (e) {}
        renderDj(mine ? "你已交出遙控器" : "已收回遙控器");
        refreshQueue();
        renderQueue();
      } catch (e) { renderDj("沒有成功：" + esc(e.message)); }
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
        const missSet = new Set((ov.missing || []).map(o => String(o.no)));
        if (JSON.stringify([...missSet].sort()) !== JSON.stringify([...missingNos].sort())) {
          missingNos = missSet;
          if (editingListNo == null) renderLists();
          if (editingId == null) lastQueueHtml = ""; // 排隊清單警示跟著更新；編輯中不重畫免洗掉輸入
        }
      }
      renderQueue();
    }
    // 公開表上的事件，加上手機上還沒送出的狀態變更（點歌人剛按的，先照實際效果顯示）
    function baseEvents() {
      const extra = readSongOutbox()
        .filter(i => i.action === "setSongStatus" && i.payload.activityId === activityId && i.payload.bus === bus)
        .map((i, n) => ({ type: "status", id: i.payload.id, status: i.payload.status, t: (Number(String(i.key).split("-")[0]) || Date.now()) + n / 1000 }));
      const maxT = events.reduce((m, e) => Math.max(m, Number(e.t) || 0), 0);
      // 本機的變更一定排在公開表已知事件之後
      const edits = infoOverrides.map(o => ({ type: "edit", id: o.songId, title: o.title || "", singer: o.singer || "", t: Date.parse(o.updatedAt) || 0 }));
      // 依曲號的全域資料（大家常點補的）也套到排隊清單；同一首的個別補填排在後面、同時間以個別為準
      const catEdits = catalogOverrides.map(o => ({ type: "edit", no: o.no, title: o.title || "", singer: o.singer || "", t: Date.parse(o.updatedAt) || 0 }));
      return events.concat(catEdits, edits, extra.map((e, n) => Object.assign(e, { t: Math.max(e.t, maxT + 1 + n) })));
    }

    // 點歌人改狀態：送出，並記下「改之前」的樣子，讓誤按時可以一鍵復原
    let undoInfo = null;
    const UNDO_MS = 20000;
    function djApply(actions, isUndo) {
      const before = {};
      const beforeList = deriveSongQueue(baseEvents());
      beforeList.forEach(x => { before[x.id] = x.status; });
      const t = Date.now() + 10;
      const after = {};
      deriveSongQueue(baseEvents().concat(actions.map((a, i) => ({ type: "status", id: a.id, status: a.status, t: t + i }))))
        .forEach(x => { after[x.id] = x.status; });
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

    function renderQueue() {
      const box = document.getElementById("queueBox");
      if (!box) return;
      const list = deriveSongQueue(baseEvents());
      // 沒人拿遙控器：交出之後（或從來沒人拿過）才點的歌 → 尚未排隊（等有人拿起遙控器才排）
      if (!dj) {
        const ld = list.meta.lastDj;
        const cutoff = !ld ? -Infinity : ld.act === "release" ? ld.t : Infinity;
        list.forEach(x => { if (x.status === "pending" && Number(x.t) > cutoff) x.status = "held"; });
      }
      const known = new Set(list.map(x => x.id));
      // 還在手機上等著送出的點歌，也先顯示在清單裡
      const outbox = readSongOutbox().filter(i => i.action === "requestSong" && i.payload.activityId === activityId && i.payload.bus === bus && !known.has(i.payload.id));
      const sending = outbox.map(i => Object.assign({}, i.payload, { u: myCode,
        status: i.failed ? "failed" : !dj ? "held" : (i.notBefore && i.notBefore > Date.now() ? "waiting" : "sending"),
        waitSec: Math.ceil(((i.notBefore || 0) - Date.now()) / 1000), t: Date.now(), _outbox: i }));

      const canControl = amDj() || isMgr;
      const now = list.filter(x => x.status === "playing");
      const heldList = list.filter(x => x.status === "held").concat(!dj ? sending : []);
      const waiting = list.filter(x => x.status === "pending" || x.status === "queued").concat(dj ? sending : []);
      // 統計：幾人準備了幾首（顯示在「我要拿遙控器」按鈕下面）
      const stats = !dj && heldList.length ? { people: new Set(heldList.map(x => x.u)).size, songs: heldList.length } : null;
      if (JSON.stringify(stats) !== JSON.stringify(heldStats)) { heldStats = stats; renderDj(); }
      const finished = list.filter(x => ["done", "missing", "cancelled", "cleared"].includes(x.status)).sort((a, b) => Number(b.statusT) - Number(a.statusT));
      const item = (x, i) => {
        const key = songKeyText(x);
        const badge = x.status === "sending" ? "送出中…" : x.status === "failed" ? "送出失敗"
          : x.status === "held" ? "尚未排隊" : x.status === "waiting" ? `⏳ ${x.waitSec} 秒後送出` : SONG_STATUS_LABEL[x.status];
        const mine = x.u === myCode;
        let actions = "";
        if (canControl && !["sending", "failed", "waiting", "held", "cancelled", "cleared"].includes(x.status)) {
          actions = `<div class="song-actions">
            ${[["queued", "已輸入"], ["playing", "正在唱"], ["done", "唱完了"], ["missing", "沒這首歌"]].map(([st, label]) =>
              `<button type="button" class="btn ${x.status === st ? "btn-primary" : "btn-ghost"} st-btn" data-id="${esc(x.id)}" data-st="${st}">${label}</button>`).join("")}
            ${["playing", "done", "missing", "queued"].includes(x.status)
              ? `<button type="button" class="btn btn-ghost st-btn" data-id="${esc(x.id)}" data-st="pending">↩ 退回排隊</button>` : ""}
          </div>`;
        }
        if (mine && (x.status === "pending" || x.status === "held")) actions += `<div class="song-actions"><button type="button" class="btn btn-ghost cancel-btn" data-id="${esc(x.id)}">取消我點的這首</button></div>`;
        if (x.status === "held") actions += `<div class="song-actions"><button type="button" class="btn btn-ghost unqueue-btn" data-id="${esc(x.id)}">取消（還沒排隊）</button></div>`;
        if (mine && x.status === "cleared") actions += `<div class="song-actions"><button type="button" class="btn btn-ghost again-btn" data-id="${esc(x.id)}">🔁 重新點</button></div>`;
        if (x.status === "waiting") actions += `<div class="song-actions"><button type="button" class="btn btn-ghost unqueue-btn" data-id="${esc(x.id)}">取消（還沒送出）</button></div>`;
        if (x.status === "failed") actions += `<div class="song-actions"><button type="button" class="btn btn-ghost retry-btn" data-id="${esc(x.id)}">重新送出</button></div>`;
        const canEditInfo = (mine || canControl) && ["pending", "queued", "playing", "held", "waiting", "sending", "done", "missing"].includes(x.status);
        if (canEditInfo && editingId !== x.id)
          actions += `<div class="song-actions"><button type="button" class="btn btn-ghost edit-info-btn" data-id="${esc(x.id)}">✏️ ${(!x.title || !x.singer) ? "補歌名／歌手" : "編輯歌名／歌手"}</button></div>`;
        if (editingId === x.id) actions += `
          <div class="song-edit">
            <input class="edit-title" placeholder="歌名" value="${esc(x.title || "")}">
            <input class="edit-singer" placeholder="歌手" value="${esc(x.singer || "")}">
          </div>
          ${editToolsHtml(x.no)}
          <div class="song-actions">
            <button type="button" class="btn btn-primary save-info-btn" data-id="${esc(x.id)}" data-no="${esc(x.no)}">儲存</button>
            <button type="button" class="btn btn-ghost cancel-info-btn">取消</button>
          </div>`;
        return `
          <div class="song-item">
            <div>${i != null ? `<span class="song-meta">${i + 1}.</span> ` : ""}<span class="song-no">${esc(x.no)}</span> ${esc(x.title || "")}
              ${x.singer ? `<span class="song-meta">｜${esc(x.singer)}</span>` : ""}
              <span class="song-badge ${esc(x.status)}">${esc(badge)}</span>${missingNos.has(String(x.no)) && x.status !== "missing" ? ` <span class="song-badge missing-no">⚠️ 無此歌曲（先前查無）</span>` : ""}</div>
            <div class="song-meta">${key ? `🎚️ ${esc(key)}｜` : ""}點歌：${esc(x.nick || "乘客")}${mine ? "（我）" : ""}</div>
            ${actions}
          </div>`;
      };
      const undoBar = canControl && undoInfo && undoInfo.expires > Date.now() ? `
        <div style="background:#fff7e6; border-radius:10px; padding:10px; margin-bottom:10px; font-size:.85rem;">
          剛剛：${esc(undoInfo.label)}
          <button type="button" class="btn btn-ghost btn-block" id="undoBtn" style="margin-top:6px;">↩️ 按錯了，復原</button>
        </div>` : "";
      // 遙控器狀態提示
      const p = list.meta && list.meta.paused;
      const hm = t => { const d = new Date(t); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
      const remoteBar = dj ? "" : p
        ? `<div style="background:#fff3e0; border-radius:10px; padding:10px; margin-bottom:10px; font-size:.85rem;">
            🎛️ <strong>遙控器被交出了，暫停排隊</strong><br>
            排隊中的 ${p.count} 首，如果到 ${hm(p.clearAt)}（約 ${Math.max(1, Math.ceil((p.clearAt - Date.now()) / 60000))} 分鐘後）還沒人拿起遙控器就會清空。</div>`
        : `<div style="background:#f3f4f6; border-radius:10px; padding:10px; margin-bottom:10px; font-size:.85rem;">
            🎛️ <strong>目前沒有人拿遙控器</strong><br>可以先點歌，有人拿起遙控器後就開始排隊。</div>`;
      const html = remoteBar + undoBar + `
        ${now.length ? `<div class="song-card song-now" style="margin:0 0 10px;">🎤 正在唱${now.map(x => item(x)).join("")}</div>` : ""}
        <div><strong>排隊中（${waiting.length}）${p && waiting.length ? "｜暫停中" : ""}</strong></div>
        ${waiting.length ? waiting.map((x, i) => item(x, i)).join("") : `<div class="text-small" style="padding:8px 0;">目前沒有排隊的歌</div>`}
        ${heldList.length ? `<div style="margin-top:12px;"><strong>📝 尚未排隊（${heldList.length}）</strong>
          <span class="text-small">等有人拿起遙控器，就依點歌時間開始排隊</span></div>
          ${heldList.map(x => item(x)).join("")}` : ""}
        ${finished.length ? `<details id="finishedBox" style="margin-top:10px;"${finishedOpen ? " open" : ""}><summary class="text-small">已結束（${finished.length}）</summary>${finished.slice(0, 30).map(x => item(x)).join("")}</details>` : ""}`;
      if (html === lastQueueHtml && box.innerHTML) return; // 內容一樣，不動畫面
      lastQueueHtml = html;
      box.innerHTML = html;
      const fin = document.getElementById("finishedBox");
      if (fin) fin.addEventListener("toggle", () => { finishedOpen = fin.open; lastQueueHtml = ""; });
      const undoBtn = document.getElementById("undoBtn");
      if (undoBtn) undoBtn.addEventListener("click", () => {
        if (!undoInfo) return;
        // 復原「沒這首歌」的誤按時，一併清掉無此歌曲記錄
        undoInfo.ops.forEach(op => {
          const x = list.find(y => y.id === op.id);
          if (x && op.status !== "missing" && missingNos.has(String(x.no))) {
            missingNos.delete(String(x.no));
            recordSongMissing(activityId, x.no, false).catch(() => {});
          }
        });
        djApply(undoInfo.ops, true); renderLists();
      });
      box.querySelectorAll(".st-btn").forEach(b => b.addEventListener("click", () => {
        if (b.classList.contains("btn-primary")) return; // 已經是這個狀態
        const actions = [{ id: b.dataset.id, status: b.dataset.st }];
        // 「唱完了」：如果這首是正在唱的歌（或現在沒有在唱的歌），自動把排隊第 1 首換成正在唱
        if (b.dataset.st === "done") {
          const target = list.find(x => x.id === b.dataset.id);
          const nextSong = waiting.find(x => (x.status === "pending" || x.status === "queued") && x.id !== b.dataset.id);
          if (nextSong && target && (target.status === "playing" || !now.length)) actions.push({ id: nextSong.id, status: "playing" });
        }
        djApply(actions);
        // 遙控器的人查完標「沒這首歌」→ 記入無此歌曲資料庫，下次有人輸入直接提示；
        // 標已輸入/正在唱/唱完了代表查到有歌，清掉記錄
        const target = list.find(x => x.id === b.dataset.id);
        if (target && /^\d{1,10}$/.test(String(target.no))) {
          if (b.dataset.st === "missing") {
            missingNos.add(String(target.no));
            recordSongMissing(activityId, target.no, true).catch(() => {});
            renderLists();
          } else if (["queued", "playing", "done"].includes(b.dataset.st) && missingNos.has(String(target.no))) {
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
      box.querySelectorAll(".edit-info-btn").forEach(b => b.addEventListener("click", () => { editingId = b.dataset.id; lastQueueHtml = ""; renderQueue(); }));
      box.querySelectorAll(".song-item").forEach(itemEl => {
        if (itemEl.querySelector(".ai-lookup-btn")) wireEditTools(itemEl,
          itemEl.querySelector(".edit-title"), itemEl.querySelector(".edit-singer"),
          () => { editingId = null; });
      });
      box.querySelectorAll(".cancel-info-btn").forEach(b => b.addEventListener("click", () => { editingId = null; lastQueueHtml = ""; renderQueue(); }));
      box.querySelectorAll(".save-info-btn").forEach(b => b.addEventListener("click", async () => {
        const itemEl = b.closest(".song-item");
        const title = itemEl.querySelector(".edit-title").value.trim().slice(0, 60);
        const singer = itemEl.querySelector(".edit-singer").value.trim().slice(0, 60);
        if (!title && !singer) { alert("請至少填歌名或歌手"); return; }
        b.disabled = true; b.textContent = "儲存中…";
        try {
          // 還沒送出的點歌直接改本機暫存；已上線的存 Cloudflare，全車＋大家常點同步（整欄取代，清空＝清掉填錯的）
          const out = readSongOutbox(); const hit = out.find(i => i.action === "requestSong" && i.payload.id === b.dataset.id);
          if (hit) { hit.payload.title = title; hit.payload.singer = singer; writeSongOutbox(out);
            recordSongMissing(activityId, b.dataset.no, false).catch(() => {}); }
          else {
            await saveSongInfo(activityId, bus, { songId: b.dataset.id, no: b.dataset.no, title, singer });
            const at = new Date().toISOString();
            infoOverrides = infoOverrides.filter(o => o.songId !== b.dataset.id)
              .concat([{ songId: b.dataset.id, no: b.dataset.no, title, singer, updatedAt: at }]);
            catalogOverrides = catalogOverrides.filter(o => String(o.no) !== String(b.dataset.no))
              .concat([{ no: b.dataset.no, title, singer, updatedAt: at }]);
          }
          missingNos.delete(String(b.dataset.no)); // 存了歌名/歌手＝有這首歌
          [mySongs, popular].forEach(list2 => list2.forEach(s2 => {
            if (String(s2.no) === String(b.dataset.no)) { s2.title = title; s2.singer = singer; }
          }));
          editingId = null; lastQueueHtml = ""; renderQueue(); renderLists(); renderSingerChips();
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
