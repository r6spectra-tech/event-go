/* 頁面：day（當日行程頁）
   分享單日 Flex 卡點入：左上回活動詳情、旁邊天數切換（第1天/第2天…點了直接跳該天）、
   分類 tabs（地點/景點/餐廳小吃/住宿，點哪張分類卡進來就預設該分頁，
   分類區只列有連結的項目且不帶主行程時間、不縮排，行程列表照常全列含時間縮排）、
   群友建議＋讚（👍一人一次可取消，僅已報名成功者）、我也提建議。
   提建議：已確認群組成員可提，景點/餐廳不審，住宿送審；管理員可刪/改分類/寫資訊/核准。
   分享卡「我也提建議」帶 suggest=1＋分類進來：直接彈窗就是新增表單（預選分類），
   送出後關閉彈窗才看到當日行程頁（停在該分類、捲到群友建議區）；取消回當日頁。
   當日頁內「我也提建議」按鈕同樣開彈窗。 */
window.PAGES = window.PAGES || {};
window.PAGES["day"] = {
  title: "當日行程",
  style: [
    ".day-wrap{max-width:640px;margin:0 auto;padding:16px 16px 48px}",
    ".day-nav{display:flex;align-items:center;gap:8px;margin-bottom:12px;flex-wrap:wrap}",
    ".day-nav .btn{flex:0 0 auto}",
    ".day-switch{display:flex;gap:6px;flex-wrap:wrap}",
    ".day-switch-btn{padding:8px 12px;border-radius:999px;border:1.5px solid #17233D;background:#fff;font-weight:700;cursor:pointer;font-size:.9rem;white-space:nowrap}",
    ".day-switch-btn.on{background:#17233D;color:#F6F1E4}",
    ".day-tabs{display:flex;gap:8px;margin:14px 0}",
    ".day-tab{flex:1;padding:10px 2px;border-radius:999px;border:1.5px solid #17233D;background:#fff;font-weight:700;cursor:pointer;font-size:.92rem;white-space:nowrap}",
    ".day-tab.on{background:#17233D;color:#F6F1E4}",
    ".day-item{display:flex;align-items:center;gap:8px;padding:10px 0;border-bottom:1px dashed rgba(23,35,61,.16)}",
    ".day-item-name{flex:1;min-width:0}",
    ".day-item-memo{color:#888;font-size:.82rem;margin-top:2px}",
    ".day-time{display:inline-block;width:3.4em;flex:0 0 auto;color:#2F7A72;font-weight:700}",
    ".day-chip{flex:0 0 auto;font-size:.78rem;font-weight:700;color:#2F7A72;border:1px solid rgba(47,122,114,.5);border-radius:999px;padding:3px 9px;text-decoration:none;background:#fff}",
    ".sugg-card{border:1.5px solid #17233D;border-radius:14px;padding:12px 14px;margin:10px 0;background:#fff}",
    ".sugg-pending{opacity:.75;border-style:dashed}",
    ".sugg-new{border-color:#2F7A72;box-shadow:0 0 0 3px rgba(47,122,114,.45);transition:box-shadow 1.2s ease}",
    ".like-btn{flex:0 0 auto;border:1.5px solid #ccc;background:#fff;border-radius:999px;padding:5px 12px;font-weight:700;cursor:pointer}",
    ".like-btn.liked{background:#2F7A72;color:#fff;border-color:#2F7A72}",
    ".sugg-meta{color:#666;font-size:.82rem;margin-top:4px}",
    ".sugg-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}",
    ".sugg-actions .btn{flex:0 0 auto;padding:6px 12px;font-size:.85rem}",
    ".day-form label{display:block;font-size:.85rem;font-weight:700;margin:12px 0 6px}",
    ".day-form input,.day-form select,.day-form textarea{width:100%;box-sizing:border-box;padding:10px 12px;border:1.5px solid #ccc;border-radius:10px;font-size:1rem;background:#fff}",
    ".day-form textarea{min-height:220px;line-height:1.6;font-family:inherit}",
    ".day-insert-row{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}",
    ".day-insert-btn{padding:7px 12px;border-radius:999px;border:1.5px solid #2F7A72;background:#fff;color:#2F7A72;font-weight:700;cursor:pointer;font-size:.88rem}",
    ".day-sugg-overlay{position:fixed;inset:0;background:rgba(23,35,61,.55);display:flex;align-items:flex-end;justify-content:center;z-index:60;padding:0}",
    ".day-sugg-card{background:#F6F1E4;border-radius:20px 20px 0 0;padding:20px 18px calc(18px + env(safe-area-inset-bottom));width:100%;max-width:560px;max-height:92dvh;overflow-y:auto;position:relative;box-sizing:border-box}",
    ".day-sugg-title{font-size:1.15rem;font-weight:800;margin:0 36px 2px 0}",
    ".day-sugg-sub{color:#666;font-size:.85rem;margin:0}",
    ".day-sugg-close{position:absolute;top:12px;right:14px;background:none;border:none;font-size:1.15rem;color:#888;cursor:pointer;padding:6px}",
  ].join(""),
  html: "<div class=\"day-wrap\" id=\"dayContent\"><div class=\"loading\">載入當日行程中…</div></div>",
  mount: function (root, document) {
    const params = getRealQueryParams();
    const activityId = params.get("id");
    let dayNumber = Math.max(1, Number(params.get("day")) || 1);
    let tab = ["place", "spot", "food", "stay"].includes(params.get("tab")) ? params.get("tab") : "spot";
    const wantSuggest = params.get("suggest") === "1";
    let activity = null, profile = null, suggData = null;
    let autoOpenSuggest = wantSuggest; // suggest=1 進來：首次 render 後直接彈表單，只彈一次
    let showEdit = false, managerChecked = false;
    const isManager = () => Boolean((suggData && suggData.isManager) || managerChecked);
    // 該天主行程原始文字：新格式 itineraryDaysRaw；舊格式 || 分段（<br> 還原成換行）
    function dayRawText() {
      if (activity.days > 0) return activity.itineraryDaysRaw[dayNumber - 1] || "";
      return String(activity.itinerary[dayNumber - 1] || "").replace(/<br\s*\/?>/gi, "\n");
    }

    function itemRowHtml(item, extra, indent) {
      const chips = linkChipLabels(item.links || []).map((k) =>
        `<a class="day-chip" href="${escHtml(k.url)}" target="_blank" rel="noopener">${k.label}</a>`).join("");
      // 主行程列表：時間欄固定寬，沒寫時間的項目留空欄縮排對齊；
      // 分類分頁 indent=false：不顯示時間、不用縮排，靠左齊
      const timeHtml = indent
        ? `<span class="day-time">${escHtml(item.time || "")}</span>` : "";
      const memoHtml = item.memo ? `<div class="day-item-memo">${escHtml(item.memo)}</div>` : "";
      return `<div class="day-item">${timeHtml}<span class="day-item-name">${escHtml(item.name)}${extra || ""}${memoHtml}</span>${chips}</div>`;
    }

    function suggestionHtml(sg) {
      const chips = linkChipLabels(sg.links || []).map((k) =>
        `<a class="day-chip" href="${escHtml(k.url)}" target="_blank" rel="noopener">${k.label}</a>`).join("");
      const pending = sg.status === "pending";
      const managerBtns = suggData && suggData.isManager ? `
        <div class="sugg-actions">
          ${pending ? `<button type="button" class="btn btn-teal" data-sg-approve="${sg.id}">核准顯示</button>` : ""}
          <button type="button" class="btn btn-ghost" data-sg-note="${sg.id}">寫資訊</button>
          <button type="button" class="btn btn-ghost" data-sg-cat="${sg.id}">改分類</button>
          <button type="button" class="btn btn-ghost" data-sg-del="${sg.id}">刪除</button>
        </div>` : (sg.isMine ? `
        <div class="sugg-actions">
          <button type="button" class="btn btn-ghost" data-sg-del="${sg.id}">刪除我的建議</button>
        </div>` : "");
      return `<div class="sugg-card${pending ? " sugg-pending" : ""}" data-sg-card="${sg.id}">
        <div class="day-item" style="border-bottom:none;padding:0;">
          <span class="day-item-name"><b>${escHtml(sg.name)}</b>${sg.managerNote ? ` ${escHtml(sg.managerNote)}` : ""}</span>
          ${chips}
          <button type="button" class="like-btn${sg.likedByMe ? " liked" : ""}" data-sg-like="${sg.id}">👍 ${sg.likeCount || 0}</button>
        </div>
        <p class="sugg-meta">${escHtml(sg.createdByName || "群友")}提供${pending ? "・待審核（核准後公開）" : ""}</p>
        ${managerBtns}
      </div>`;
    }

    function render() {
      const a = activity;
      const totalDays = Math.max(1, activityDayLines(a).length);
      dayNumber = Math.min(dayNumber, totalDays);
      const items = dayItems(a, dayNumber);
      const hasTime = items.some((x) => x.time);
      // 分類區只列有連結的項目；行程列表本身照常全列
      const catAll = tab === "stay" ? effectiveStayItems(a, dayNumber)
        : items.filter((x) => x.category === tab);
      const catItems = catAll.filter((x) => x.links && x.links.length);
      const sugg = ((suggData && suggData.suggestions) || [])
        .filter((x) => x.category === tab)
        .sort((x, y) => (y.likeCount || 0) - (x.likeCount || 0));
      document.getElementById("dayContent").innerHTML = `
        <div class="day-nav">
          <button type="button" class="btn btn-ghost" id="dayBackBtn">‹ 回活動詳情</button>
          <div class="day-switch">
            ${Array.from({ length: totalDays }, (_, i) => i + 1).map((d) =>
              `<button type="button" class="day-switch-btn${d === dayNumber ? " on" : ""}" data-day-switch="${d}">第${d}天</button>`).join("")}
          </div>
        </div>
        <p class="detail-title">${escHtml(a.title)}</p>
        <p class="detail-meta">🗓️ ${escHtml(dayDateLabel(a, dayNumber))}（共 ${totalDays} 天）</p>
        <span class="section-label">當天行程</span>
        ${items.length ? items.map((it) => itemRowHtml(it, "", hasTime)).join("") : "<p class=\"join-note\">行程資訊準備中</p>"}
        ${isManager() ? `<button type="button" class="btn btn-ghost btn-block" id="dayEditBtn" style="margin-top:10px;">✏️ 編輯主行程（第 ${dayNumber} 天）</button><div id="dayEditForm"></div>` : ""}
        <div class="day-tabs">
          ${DAY_CATEGORIES.map((c) =>
            `<button type="button" class="day-tab${tab === c.key ? " on" : ""}" data-day-tab="${c.key}">${c.icon} ${c.label}</button>`).join("")}
        </div>
        <span class="section-label">${DAY_CATEGORIES.find((c) => c.key === tab).label}</span>
        ${catItems.length ? catItems.map((it) =>
          itemRowHtml(it, it.consecutive ? ` <span style="color:#888;font-size:.82rem;">（連住・第 ${it.fromDay} 天起）</span>` : "", false)).join("")
          : `<p class="join-note">${catAll.length ? "這一類的行程沒有附連結" : "這天沒有列出這一類的行程"}</p>`}
        <span class="section-label" id="daySuggSection" style="margin-top:18px;">💡 群友建議（依讚數排序）</span>
        ${sugg.length ? sugg.map(suggestionHtml).join("") : "<p class=\"join-note\">尚無群友建議，來提第一個吧</p>"}
        <p class="join-note">讚一人一次、可取消，僅已報名成功者可點（不含候補）；離群後讚自動取消。</p>
        <button type="button" class="btn btn-teal btn-block" id="daySuggestBtn" style="margin-top:10px;">＋ 提供個人的地點${tab === "stay" ? "（送審）" : ""}</button>
        <button type="button" class="btn btn-primary btn-block" id="dayShareBtn" style="margin-top:12px;">↗ 分享這天行程</button>
      `;
      wire();
      if (showEdit && isManager()) renderEditForm();
      if (autoOpenSuggest) { autoOpenSuggest = false; try { openSuggestModal(); } catch (e) { console.warn("提建議彈窗開啟失敗", e); } }
    }

    function renderEditForm() {
      const box = document.getElementById("dayEditForm");
      if (!box) return;
      const legacy = !(activity.days > 0);
      box.innerHTML = `<div class="day-form sugg-card">
        <label>第 ${dayNumber} 天主行程（管理員）</label>
        <textarea id="dayEditText"></textarea>
        <div class="day-insert-row">
          ${["[地點]", "[景點]", "[餐廳]", "[住宿]"].map((t) =>
            `<button type="button" class="day-insert-btn" data-insert="${t}">${t}</button>`).join("")}
          <button type="button" class="day-insert-btn" data-insert="09:00|" data-select="2">09:00|</button>
        </div>
        <p class="join-note">一行一個行程點。點上方按鈕會在游標處插入分類標記或時間格式。時間寫法：09:00|退房。連結直接貼在該行後面（Map／YouTube／IG／FB／脆都可，一行可多個）。分類標記可寫行首：[地點] [景點] [餐廳] [住宿]，沒寫自動判斷。名稱後括號內容（如飯店(近車站)）會變成名稱下方小字。${legacy ? "這是舊格式活動：不能輸入 ||（分天符號），只會改這一天。" : ""}</p>
        <button type="button" class="btn btn-teal btn-block" id="dayEditSave" style="margin-top:10px;">儲存主行程</button>
        <button type="button" class="btn btn-ghost btn-block" id="dayEditCancel" style="margin-top:8px;">取消</button>
        <p class="join-note" id="dayEditMsg"></p>
      </div>`;
      document.getElementById("dayEditText").value = dayRawText();
      // 快捷插入：點標記按鈕在游標處插入文字，游標移到插入文字後（時間格式選取小時方便改）
      box.querySelectorAll("[data-insert]").forEach((btn) => {
        btn.addEventListener("mousedown", (e) => e.preventDefault());
        btn.addEventListener("click", () => {
          const ta = document.getElementById("dayEditText");
          const text = btn.getAttribute("data-insert");
          const start = ta.selectionStart == null ? ta.value.length : ta.selectionStart;
          const end = ta.selectionEnd == null ? start : ta.selectionEnd;
          ta.focus();
          if (ta.setRangeText) ta.setRangeText(text, start, end, "end");
          else {
            ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
            ta.selectionStart = ta.selectionEnd = start + text.length;
          }
          const sel = Number(btn.getAttribute("data-select")) || 0;
          if (sel) ta.setSelectionRange(start, start + sel);
        });
      });
      document.getElementById("dayEditCancel").addEventListener("click", () => { showEdit = false; render(); });
      document.getElementById("dayEditSave").addEventListener("click", async (e) => {
        const msg = document.getElementById("dayEditMsg");
        e.target.disabled = true;
        msg.textContent = "儲存中…";
        try {
          await updateDayItinerary(activityId, dayNumber, document.getElementById("dayEditText").value);
          activity = await getActivityById(activityId, true);
          showEdit = false;
          render();
          alert("主行程已儲存，當日頁與之後分享的卡片都會是新內容。");
        } catch (err) {
          msg.textContent = "儲存失敗：" + (err.message || err);
          e.target.disabled = false;
        }
      });
    }

    function closeSuggestModal() {
      const m = document.getElementById("daySuggestModal");
      if (m) m.remove();
    }

    // 提建議彈窗：分享卡 suggest=1 進來直接彈（預選分類），頁內按鈕同樣開彈窗。
    // 送出後關閉彈窗、停在所選分類，焦點捲到新建議那一條並短暫高亮；
    // 關閉可用右上角✕、下方取消按鈕或點背景。
    function openSuggestModal() {
      closeSuggestModal();
      const cat = DAY_CATEGORIES.find((c) => c.key === tab);
      const overlay = document.createElement("div");
      overlay.id = "daySuggestModal";
      overlay.className = "day-sugg-overlay";
      const canSuggest = !(suggData && !suggData.canSuggest);
      overlay.innerHTML = `<div class="day-sugg-card day-form" role="dialog" aria-modal="true" aria-label="提建議">
        <button type="button" class="day-sugg-close" id="sgClose" aria-label="關閉">✕</button>
        <p class="day-sugg-title">💡 提供個人的地點</p>
        <p class="day-sugg-sub">${escHtml(activity.title)}・第 ${dayNumber} 天${cat ? `・${cat.icon} ${cat.label}` : ""}</p>
        ${canSuggest ? `
        <label>分類</label>
        <select id="sgCat">
          ${DAY_CATEGORIES.map((c) => `<option value="${c.key}"${tab === c.key ? " selected" : ""}>${c.icon} ${c.label}${c.key === "stay" ? "（送審）" : ""}</option>`).join("")}
        </select>
        <label>名稱</label>
        <input id="sgName" type="text" maxlength="100" placeholder="例如：加路蘭海岸">
        <label>連結（選填，Map／YouTube／IG／FB／脆，可多個）</label>
        <div id="sgLinks">${pollLinkFieldsHtml()}</div>
        <button type="button" class="btn btn-teal btn-block" id="sgSubmit" style="margin-top:14px;">送出建議</button>
        <button type="button" class="btn btn-ghost btn-block" id="sgCancel" style="margin-top:8px;">取消</button>
        <p class="join-note" id="sgMsg"></p>`
        : `<p class="join-note" style="margin-top:14px;">${suggData.groupBound
            ? "只有已確認的群組成員可以提建議（請先加入本活動群組）。"
            : "這個活動尚未綁定群組，目前只有管理者可以提建議。"}</p>
        <button type="button" class="btn btn-ghost btn-block" id="sgCancel" style="margin-top:8px;">知道了</button>
        `}
      </div>`;
      // 彈窗掛在頁面 root 內（position:fixed 不受影響）：mount 的 document 是 scoped 的，
      // getElementById 只找 root 內，掛 body 會查不到 sgClose 等元素而丟錯、背景變錯誤訊息
      root.appendChild(overlay);
      const $ = (id) => overlay.querySelector("#" + id);
      overlay.addEventListener("click", (e) => { if (e.target === overlay) closeSuggestModal(); });
      $("sgClose").addEventListener("click", closeSuggestModal);
      $("sgCancel").addEventListener("click", closeSuggestModal);
      if (!canSuggest) return;
      const getLinks = wirePollLinkFields($("sgLinks"), []);
      const nameInput = $("sgName");
      setTimeout(() => { try { nameInput.focus({ preventScroll: true }); } catch (e) { /* iOS 需手勢 */ } }, 60);
      $("sgSubmit").addEventListener("click", async (e) => {
        const name = nameInput.value.trim();
        const msg = $("sgMsg");
        if (!name) { msg.textContent = "請輸入名稱"; nameInput.focus(); return; }
        const chosenCat = $("sgCat").value;
        e.target.disabled = true;
        msg.textContent = "送出中…";
        try {
          const res = await createSuggestion(activityId, {
            dayNumber, category: chosenCat,
            name, links: getLinks(), displayName: profile && profile.displayName,
          });
          tab = chosenCat;
          closeSuggestModal();
          await loadSuggestions();
          render();
          // 焦點移到新提出建議的那一條並短暫高亮（找不到才退回捲到建議區）
          const card = res.suggestionId != null
            ? document.querySelectorAll(`[data-sg-card="${res.suggestionId}"]`)[0] : null;
          if (card) {
            card.classList.add("sugg-new");
            card.scrollIntoView({ behavior: "smooth", block: "center" });
            setTimeout(() => card.classList.remove("sugg-new"), 2600);
          } else {
            const sec = document.getElementById("daySuggSection");
            if (sec) sec.scrollIntoView({ behavior: "smooth", block: "start" });
          }
          if (res.status === "pending") alert("住宿建議已送審，管理者核准後公開。");
        } catch (err) {
          msg.textContent = "送出失敗：" + (err.message || err);
          e.target.disabled = false;
        }
      });
    }

    function wire() {
      document.getElementById("dayBackBtn").addEventListener("click", () =>
        goPage("detail", { id: activityId }));
      document.querySelectorAll("[data-day-switch]").forEach((btn) =>
        btn.addEventListener("click", async () => {
          const d = Number(btn.dataset.daySwitch);
          if (!d || d === dayNumber) return;
          dayNumber = d; showEdit = false; closeSuggestModal();
          await loadSuggestions(); render(); window.scrollTo(0, 0);
          recordPageOpen(activityId, "day_open", `第${dayNumber}天`);
        }));
      document.querySelectorAll("[data-day-tab]").forEach((btn) =>
        btn.addEventListener("click", () => { tab = btn.dataset.dayTab; render(); }));
      const editBtn = document.getElementById("dayEditBtn");
      if (editBtn) editBtn.addEventListener("click", () => { showEdit = !showEdit; render(); });
      document.getElementById("daySuggestBtn").addEventListener("click", openSuggestModal);
      document.getElementById("dayShareBtn").addEventListener("click", () => shareDay(activity, dayNumber));
      document.querySelectorAll("[data-sg-like]").forEach((btn) =>
        btn.addEventListener("click", async () => {
          btn.disabled = true;
          try {
            const res = await toggleSuggestionLike(btn.dataset.sgLike);
            const sg = suggData.suggestions.find((x) => String(x.id) === btn.dataset.sgLike);
            if (sg) { sg.likedByMe = res.liked; sg.likeCount = res.likeCount; }
            render();
          } catch (e) { alert(e.message || e); btn.disabled = false; }
        }));
      document.querySelectorAll("[data-sg-del]").forEach((btn) =>
        btn.addEventListener("click", async () => {
          if (!confirm("確定刪除這筆建議？")) return;
          try { await deleteSuggestion(btn.dataset.sgDel); await loadSuggestions(); render(); }
          catch (e) { alert("刪除失敗：" + (e.message || e)); }
        }));
      document.querySelectorAll("[data-sg-approve]").forEach((btn) =>
        btn.addEventListener("click", async () => {
          try { await updateSuggestion(btn.dataset.sgApprove, { approve: true }); await loadSuggestions(); render(); }
          catch (e) { alert("核准失敗：" + (e.message || e)); }
        }));
      document.querySelectorAll("[data-sg-note]").forEach((btn) =>
        btn.addEventListener("click", async () => {
          const sg = suggData.suggestions.find((x) => String(x.id) === btn.dataset.sgNote);
          const note = prompt("寫在名稱後面的資訊（例如：已訂 20 間雙人房，含早餐）", sg ? sg.managerNote || "" : "");
          if (note === null) return;
          try { await updateSuggestion(btn.dataset.sgNote, { managerNote: note }); await loadSuggestions(); render(); }
          catch (e) { alert("儲存失敗：" + (e.message || e)); }
        }));
      document.querySelectorAll("[data-sg-cat]").forEach((btn) =>
        btn.addEventListener("click", async () => {
          const input = prompt("改分類：輸入 地點／景點／餐廳／住宿", "");
          const map = { "地點": "place", "景點": "spot", "餐廳": "food", "小吃": "food", "住宿": "stay" };
          if (!input || !map[input.trim()]) { if (input) alert("分類請輸入地點、景點、餐廳或住宿"); return; }
          try {
            await updateSuggestion(btn.dataset.sgCat, { category: map[input.trim()] });
            tab = map[input.trim()]; await loadSuggestions(); render();
          } catch (e) { alert("改分類失敗：" + (e.message || e)); }
        }));
    }

    async function loadSuggestions() {
      try { suggData = await fetchDaySuggestions(activityId, dayNumber); }
      catch (e) {
        console.warn("群友建議載入失敗", e);
        suggData = { suggestions: [], canSuggest: false, isManager: false, groupBound: false, canLike: false };
      }
    }

    (async function main() {
      if (!activityId) {
        document.getElementById("dayContent").innerHTML = `<div class="empty">缺少活動編號</div>`;
        return;
      }
      try { profile = await requireLogin(); }
      catch (e) { console.warn("LINE 登入未完成", e); }
      try {
        activity = await getActivityById(activityId);
        if (!activity) throw new Error("找不到這個活動");
        await loadSuggestions();
        // 建議端點若未啟用 isManager 會是 false，管理員編輯入口另問一次身分
        if (!suggData.isManager) {
          try { managerChecked = (await checkIsManager()).status === "approved"; } catch (e) { /* 未登入 */ }
        }
        render();
        recordShareTokenClick();
        recordPageOpen(activityId, "day_open", `第${dayNumber}天`);
      } catch (e) {
        document.getElementById("dayContent").innerHTML =
          `<div class="empty">當日行程讀取失敗：${escHtml(e.message || e)}</div>`;
      }
    })();
  },
};
