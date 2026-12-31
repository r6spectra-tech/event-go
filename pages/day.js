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
    ".day-share-btn{margin-left:auto;padding:8px 14px;white-space:nowrap}",
    ".day-switch{display:flex;gap:6px;flex-wrap:wrap}",
    ".day-switch-btn{padding:8px 12px;border-radius:999px;border:1.5px solid #17233D;background:#fff;font-weight:700;cursor:pointer;font-size:.9rem;white-space:nowrap}",
    ".day-switch-btn.on{background:#17233D;color:#F6F1E4}",
    ".day-tabs{display:flex;gap:8px;margin:14px 0}",
    ".day-tab{flex:1;padding:10px 2px;border-radius:999px;border:1.5px solid #17233D;background:#fff;font-weight:700;cursor:pointer;font-size:.92rem;white-space:nowrap}",
    ".day-tab.on{background:#17233D;color:#F6F1E4}",
    ".day-item{display:flex;align-items:center;gap:8px;padding:10px 0;border-bottom:1px dashed rgba(23,35,61,.16)}",
    ".day-item-name{flex:1;min-width:0}",
    ".day-item-memo{color:#888;font-size:.82rem;margin-top:2px}",
    ".day-time{display:inline-block;width:3.4em;flex:0 0 auto;color:#2F7A72;font-weight:700;line-height:1.25}",
    ".day-time-bar{display:block;width:2px;height:10px;background:#B9C4C0;margin:1px 0 1px 1.55em;border-radius:2px}",
    ".day-skip{color:#888}",
    ".day-chip{flex:0 0 auto;font-size:.78rem;font-weight:700;color:#2F7A72;border:1px solid rgba(47,122,114,.5);border-radius:999px;padding:3px 9px;text-decoration:none;background:#fff}",
    ".poll-place-badge{flex:0 0 auto;font-size:.78rem;font-weight:800;color:#2F7A72;background:#E6F2EF;border:1px solid rgba(47,122,114,.45);border-radius:999px;padding:3px 10px;cursor:pointer;white-space:nowrap}",
    ".poll-place-badge.mine{background:#2F7A72;color:#fff}",
    ".poll-create-chip{flex:0 0 auto;font-size:.78rem;font-weight:700;color:#999;border:1px dashed #bbb;border-radius:999px;padding:3px 9px;background:#fff;cursor:pointer;white-space:nowrap}",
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
    ".edit-mode-row{display:flex;gap:6px;margin:10px 0}",
    ".edit-mode-btn{flex:1;padding:9px 4px;border-radius:999px;border:1.5px solid #17233D;background:#fff;font-weight:700;cursor:pointer;font-size:.9rem}",
    ".edit-mode-btn.on{background:#17233D;color:#F6F1E4}",
    ".edit-card{border:1.5px solid rgba(23,35,61,.25);border-radius:14px;padding:10px 12px;margin:0 0 10px;background:#FDFBF6;position:relative}",
    ".edit-card.dragging{opacity:.85;box-shadow:0 8px 24px rgba(23,35,61,.3);z-index:5;border-color:#2F7A72}",
    ".edit-card-top{display:flex;gap:8px;align-items:center}",
    ".edit-drag{flex:0 0 auto;border:none;background:none;font-size:1.25rem;color:#999;cursor:grab;padding:8px 4px;touch-action:none;-webkit-user-select:none;user-select:none}",
    ".edit-time{flex:0 0 7.2em;width:7.2em!important}",
    ".edit-name{flex:1;min-width:0}",
    ".edit-del{flex:0 0 auto;border:none;background:none;color:#C0392B;font-size:1.1rem;cursor:pointer;padding:8px 4px}",
    ".edit-cat-row{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}",
    ".edit-cat-chip{padding:5px 12px;border-radius:999px;border:1.5px solid #bbb;background:#fff;font-weight:700;cursor:pointer;font-size:.85rem;color:#666}",
    ".edit-cat-chip.on{border-color:#2F7A72;background:#E6F2EF;color:#2F7A72}",
    ".edit-memo{margin-top:8px}",
    ".edit-link-row{display:flex;gap:6px;align-items:center;margin-top:8px}",
    ".edit-link-row input{flex:1;min-width:0;font-size:.9rem!important}",
    ".edit-link-del{flex:0 0 auto;border:none;background:none;color:#C0392B;cursor:pointer;padding:6px}",
    ".edit-add-link{margin-top:8px;padding:6px 12px;border-radius:999px;border:1.5px dashed #2F7A72;background:#fff;color:#2F7A72;font-weight:700;cursor:pointer;font-size:.85rem}",
    ".edit-raw-preview{margin-top:10px;border-top:1px dashed rgba(23,35,61,.2);padding-top:8px;color:#555;font-size:.92rem;line-height:1.7}",
  ].join(""),
  html: "<div class=\"day-wrap\" id=\"dayContent\"><div class=\"loading\">載入當日行程中…</div></div>",
  mount: function (root, document) {
    const params = getRealQueryParams();
    const activityId = params.get("id");
    let dayNumber = Math.max(1, Number(params.get("day")) || 1);
    let tab = ["place", "spot", "food", "stay"].includes(params.get("tab")) ? params.get("tab") : "spot";
    const wantSuggest = params.get("suggest") === "1";
    let activity = null, profile = null, suggData = null, pollData = null;
    let autoOpenSuggest = wantSuggest; // suggest=1 進來：首次 render 後直接彈表單，只彈一次
    let showEdit = false, managerChecked = false, editState = null;
    const isManager = () => Boolean((suggData && suggData.isManager) || managerChecked);
    // 該天主行程原始文字：新格式 itineraryDaysRaw；舊格式 || 分段（<br> 還原成換行）
    function dayRawText() {
      if (activity.days > 0) return activity.itineraryDaysRaw[dayNumber - 1] || "";
      return String(activity.itinerary[dayNumber - 1] || "").replace(/<br\s*\/?>/gi, "\n");
    }

    // 調查綁定地點：進行中調查在地點後顯示「+N 人」膠囊（點進調查）；
    // 沒調查且可發起時顯示淡色「＋發起」一鍵開調查（自動綁該地點）
    function openPolls() {
      return ((pollData && pollData.polls) || []).filter((x) => x.status === "open" && x.dayNumber);
    }
    function pollForItem(item) {
      return openPolls().find((x) => !x.suggestionId && x.placeName === item.name &&
        (x.dayNumber === dayNumber || (item.consecutive && x.dayNumber === item.fromDay))) || null;
    }
    function pollForSuggestion(sg) {
      return openPolls().find((x) => x.suggestionId === sg.id) || null;
    }
    function pollBadgeHtml(poll) {
      return `<button type="button" class="poll-place-badge${poll.myQty ? " mine" : ""}" data-poll-badge="${poll.id}" title="查看調查「${escHtml(poll.title)}」">+${poll.total || 0} 人</button>`;
    }
    function pollCreateHtml(preset) {
      if (!pollData || !pollData.canCreatePoll) return "";
      return `<button type="button" class="poll-create-chip" data-poll-create="${escHtml(encodeURIComponent(JSON.stringify(preset)))}">🗳️ 發起</button>`;
    }
    function itemPollHtml(item) {
      const poll = pollForItem(item);
      if (poll) return pollBadgeHtml(poll);
      return pollCreateHtml({ dayNumber: item.consecutive ? item.fromDay : dayNumber,
        placeName: item.name, suggestionId: null });
    }

    function itemRowHtml(item, extra, indent) {
      const chips = linkChipLabels(item.links || []).map((k) =>
        `<a class="day-chip" href="${escHtml(k.url)}" target="_blank" rel="noopener">${k.label}</a>`).join("");
      // 主行程列表：時間欄固定寬，沒寫時間的項目留空欄縮排對齊；
      // 分類分頁 indent=false：不顯示時間、不用縮排，靠左齊
      const timeHtml = indent
        ? (item.skipped
            ? `<span class="day-time day-skip">跳過</span>`
            : `<span class="day-time">${escHtml(item.time || "")}${item.endTime
                ? `<span class="day-time-bar"></span>${escHtml(item.endTime)}` : ""}</span>`)
        : "";
      const memoHtml = item.memo ? `<div class="day-item-memo">${escHtml(item.memo)}</div>` : "";
      return `<div class="day-item">${timeHtml}<span class="day-item-name">${escHtml(item.name)}${extra || ""}${memoHtml}</span>${chips}${itemPollHtml(item)}</div>`;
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
          ${pollForSuggestion(sg) ? pollBadgeHtml(pollForSuggestion(sg))
            : pollCreateHtml({ dayNumber, placeName: sg.name, suggestionId: sg.id })}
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
      const hasTime = items.some((x) => x.time || x.skipped);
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
          <button type="button" class="btn btn-primary day-share-btn" id="dayShareBtn">↗ 分享</button>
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
      `;
      wire();
      if (showEdit && isManager()) renderEditForm();
      if (autoOpenSuggest) { autoOpenSuggest = false; try { openSuggestModal(); } catch (e) { console.warn("提建議彈窗開啟失敗", e); } }
    }

    // 主行程編輯：A 卡片編輯（預設）＋ C 原始文字進階模式，兩邊互轉同一份資料。
    // 存檔序列化回既有格式：時間| [分類]名稱(memo)|連結|連結，解析相容不變。
    const EDIT_CATS = [
      { key: "auto", label: "自動", tag: "" },
      { key: "place", label: "📍 地點", tag: "[地點]" },
      { key: "spot", label: "🌿 景點", tag: "[景點]" },
      { key: "food", label: "🍽️ 餐廳", tag: "[餐廳]" },
      { key: "stay", label: "🏨 住宿", tag: "[住宿]" },
    ];
    function parseEditItems(text) {
      return parseItineraryDayText(text).map((line) => {
        let name = "", links = [];
        if (line.type === "text") name = line.text || "";
        else {
          name = (line.segments || []).filter((x) => x.kind === "text").map((x) => x.text).join(" ").trim();
          links = (line.segments || []).filter((x) => x.kind === "link")
            .flatMap((x) => x.url.split(/[|｜]/)).map((u) => u.trim()).filter((u) => /^https?:\/\//.test(u));
        }
        name = name.replace(/[|｜]\s*$/, "").trim();
        const tagM = name.match(/^\s*\[(地點|景點|餐廳|小吃|住宿)\]\s*/);
        const category = !tagM ? "auto"
          : tagM[1] === "地點" ? "place" : tagM[1] === "景點" ? "spot"
          : tagM[1] === "住宿" ? "stay" : "food";
        const nm = extractNameMemo(tagM ? name.slice(tagM[0].length).trim() : name);
        return { time: line.time || "", endTime: line.endTime || "", skipped: Boolean(line.skipped), name: nm.name, memo: nm.memo, category, links };
      }).filter((x) => x.name || x.links.length || x.time || x.skipped);
    }
    function serializeEditItems(items) {
      return items
        .filter((x) => x.name.trim() || x.links.some((u) => u.trim()) || x.time || x.skipped)
        .map((x) => {
          const tag = (EDIT_CATS.find((c) => c.key === x.category) || EDIT_CATS[0]).tag;
          const name = x.name.trim() + (x.memo.trim() ? `(${x.memo.trim()})` : "");
          const links = x.links.map((u) => u.trim()).filter(Boolean);
          const timePrefix = x.time ? `${x.time}${x.endTime ? "~" + x.endTime : ""}|` : "";
          return (x.skipped ? "[跳過]" : "") + timePrefix + tag + name +
            (links.length ? "|" + links.join("|") : "");
        }).join("\n");
    }
    function ensureEditState() {
      if (!editState || editState.day !== dayNumber) {
        const raw = dayRawText();
        editState = { day: dayNumber, mode: "card", raw, items: parseEditItems(raw) };
        if (!editState.items.length)
          editState.items = [{ time: "", endTime: "", skipped: false, name: "", memo: "", category: "auto", links: [] }];
      }
      return editState;
    }

    function renderEditForm() {
      const box = document.getElementById("dayEditForm");
      if (!box) return;
      const st = ensureEditState();
      const legacy = !(activity.days > 0);
      box.innerHTML = `<div class="day-form sugg-card">
        <label>第 ${dayNumber} 天主行程（管理員）</label>
        <div class="edit-mode-row">
          <button type="button" class="edit-mode-btn${st.mode === "card" ? " on" : ""}" id="dayEditModeCard">🗂️ 卡片編輯</button>
          <button type="button" class="edit-mode-btn${st.mode === "raw" ? " on" : ""}" id="dayEditModeRaw">⌨️ 進階（原始文字）</button>
        </div>
        <div id="dayEditBody"></div>
        <button type="button" class="btn btn-teal btn-block" id="dayEditSave" style="margin-top:10px;">儲存主行程</button>
        <button type="button" class="btn btn-ghost btn-block" id="dayEditCancel" style="margin-top:8px;">取消</button>
        <p class="join-note" id="dayEditMsg"></p>
      </div>`;
      const body = box.querySelector("#dayEditBody");
      const switchMode = (mode) => {
        if (st.mode === mode) return;
        if (mode === "raw") st.raw = serializeEditItems(st.items);
        else {
          st.items = parseEditItems(st.raw);
          if (!st.items.length)
            st.items = [{ time: "", endTime: "", skipped: false, name: "", memo: "", category: "auto", links: [] }];
        }
        st.mode = mode;
        renderEditForm();
      };
      box.querySelector("#dayEditModeCard").addEventListener("click", () => switchMode("card"));
      box.querySelector("#dayEditModeRaw").addEventListener("click", () => switchMode("raw"));
      if (st.mode === "card") renderEditCards(body, st);
      else renderEditRaw(body, st, legacy);
      box.querySelector("#dayEditCancel").addEventListener("click", () => {
        showEdit = false; editState = null; render();
      });
      box.querySelector("#dayEditSave").addEventListener("click", async (e) => {
        const msg = box.querySelector("#dayEditMsg");
        const text = st.mode === "card" ? serializeEditItems(st.items) : st.raw;
        if (st.mode === "card" && st.items.some((x) =>
          !x.name.trim() && (x.time || x.skipped || x.links.some((u) => u.trim())))) {
          msg.textContent = "有項目還沒填名稱，請補上或刪除該卡片。";
          return;
        }
        e.target.disabled = true;
        msg.textContent = "儲存中…";
        try {
          await updateDayItinerary(activityId, dayNumber, text);
          activity = await getActivityById(activityId, true);
          showEdit = false; editState = null;
          render();
          alert("主行程已儲存，當日頁與之後分享的卡片都會是新內容。");
        } catch (err) {
          msg.textContent = "儲存失敗：" + (err.message || err);
          e.target.disabled = false;
        }
      });
    }

    function renderEditCards(body, st) {
      body.innerHTML = `
        <p class="join-note">每張卡片一個行程點：填時間（可空）、結束時間（實際離開，可空）和名稱；沒去的站勾「跳過這站」（顯示只寫跳過、原時間保留）。分類點選（自動＝依名稱判斷），
        小字備註會顯示在名稱下方。按住左邊 ≡ 上下拖曳排序。</p>
        <div id="dayEditCards"></div>
        <button type="button" class="btn btn-ghost btn-block" id="dayEditAdd">＋ 新增項目</button>`;
      const wrap = body.querySelector("#dayEditCards");
      const draw = () => {
        wrap.innerHTML = st.items.map((it, i) => `
        <div class="edit-card" data-edit-card="${i}">
          <div class="edit-card-top">
            <button type="button" class="edit-drag" data-drag="${i}" aria-label="拖曳排序">≡</button>
            <input type="time" class="edit-time" data-f="time" value="${escHtml(it.time)}" aria-label="時間">
            <input type="text" class="edit-name" data-f="name" value="${escHtml(it.name)}" placeholder="地點名稱" aria-label="名稱">
            <button type="button" class="edit-del" data-del="${i}" aria-label="刪除項目">✕</button>
          </div>
          <div class="edit-cat-row" style="align-items:center;">
            <span style="font-size:.85rem;color:#666;">結束</span>
            <input type="time" class="edit-time" data-f="endTime" value="${escHtml(it.endTime || "")}" aria-label="結束時間" style="flex:0 0 7.2em;">
            <label style="font-size:.9rem;font-weight:700;color:#555;display:flex;align-items:center;gap:5px;">
              <input type="checkbox" data-f="skipped" ${it.skipped ? "checked" : ""} style="width:auto;">跳過這站</label>
          </div>
          <div class="edit-cat-row">
            ${EDIT_CATS.map((c) => `<button type="button" class="edit-cat-chip${it.category === c.key ? " on" : ""}" data-cat="${c.key}">${c.label}</button>`).join("")}
          </div>
          <input type="text" class="edit-memo" data-f="memo" value="${escHtml(it.memo)}" placeholder="小字備註（選填，例：近台東火車站）" aria-label="小字備註">
          ${it.links.map((u, li) => `
          <div class="edit-link-row">
            <input type="url" data-link="${li}" value="${escHtml(u)}" placeholder="連結（Map／YouTube／IG／FB／脆）" aria-label="連結">
            <button type="button" class="edit-link-del" data-link-del="${li}" aria-label="刪除連結">✕</button>
          </div>`).join("")}
          <button type="button" class="edit-add-link" data-link-add="${i}">＋ 連結</button>
        </div>`).join("");
        wrap.querySelectorAll("[data-edit-card]").forEach((card) => {
          const i = Number(card.dataset.editCard);
          card.querySelectorAll("[data-f]").forEach((inp) =>
            inp.addEventListener("input", () => { st.items[i][inp.dataset.f] =
              inp.type === "checkbox" ? inp.checked : inp.value; }));
          card.querySelectorAll("[data-link]").forEach((inp) =>
            inp.addEventListener("input", () => { st.items[i].links[Number(inp.dataset.link)] = inp.value; }));
          card.querySelectorAll("[data-cat]").forEach((chip) =>
            chip.addEventListener("click", () => {
              st.items[i].category = chip.dataset.cat;
              card.querySelectorAll("[data-cat]").forEach((c) =>
                c.classList.toggle("on", c === chip));
            }));
          card.querySelector("[data-del]").addEventListener("click", () => {
            st.items.splice(i, 1);
            if (!st.items.length)
              st.items = [{ time: "", endTime: "", skipped: false, name: "", memo: "", category: "auto", links: [] }];
            draw();
          });
          card.querySelector("[data-link-add]").addEventListener("click", () => {
            st.items[i].links.push("");
            draw();
            const inputs = wrap.querySelectorAll(`[data-edit-card="${i}"] [data-link]`);
            if (inputs.length) inputs[inputs.length - 1].focus();
          });
          card.querySelectorAll("[data-link-del]").forEach((btn) =>
            btn.addEventListener("click", () => {
              st.items[i].links.splice(Number(btn.dataset.linkDel), 1);
              draw();
            }));
          wireDrag(card, i);
        });
      };
      // 拖曳排序：按住 ≡ 上下拖，其他卡片即時讓位，放開才寫回順序
      function wireDrag(card, idx) {
        const handle = card.querySelector("[data-drag]");
        handle.addEventListener("pointerdown", (e) => {
          e.preventDefault();
          const cards = [...wrap.querySelectorAll("[data-edit-card]")];
          const rects = cards.map((c) => c.getBoundingClientRect());
          const h = rects[idx].height + 10;
          const startY = e.clientY;
          let newIdx = idx;
          card.classList.add("dragging");
          try { handle.setPointerCapture(e.pointerId); } catch (err) { /* 不支援就靠 move 監聽 */ }
          const onMove = (ev) => {
            const dy = ev.clientY - startY;
            card.style.transform = `translateY(${dy}px)`;
            const center = rects[idx].top + dy + rects[idx].height / 2;
            let pos = 0;
            rects.forEach((r, j) => {
              if (j !== idx && center > r.top + r.height / 2) pos++;
            });
            newIdx = pos;
            cards.forEach((c, j) => {
              if (j === idx) return;
              let shift = 0;
              if (idx < newIdx && j > idx && j <= newIdx) shift = -h;
              else if (idx > newIdx && j < idx && j >= newIdx) shift = h;
              c.style.transform = shift ? `translateY(${shift}px)` : "";
            });
          };
          const onUp = () => {
            handle.removeEventListener("pointermove", onMove);
            handle.removeEventListener("pointerup", onUp);
            handle.removeEventListener("pointercancel", onUp);
            if (newIdx !== idx) {
              const [moved] = st.items.splice(idx, 1);
              st.items.splice(newIdx, 0, moved);
            }
            draw();
          };
          handle.addEventListener("pointermove", onMove);
          handle.addEventListener("pointerup", onUp);
          handle.addEventListener("pointercancel", onUp);
        });
      }
      draw();
      body.querySelector("#dayEditAdd").addEventListener("click", () => {
        st.items.push({ time: "", endTime: "", skipped: false, name: "", memo: "", category: "auto", links: [] });
        draw();
        const names = wrap.querySelectorAll("[data-f='name']");
        const last = names[names.length - 1];
        if (last) { last.scrollIntoView({ behavior: "smooth", block: "center" }); last.focus(); }
      });
    }

    function renderEditRaw(body, st, legacy) {
      body.innerHTML = `
        <textarea id="dayEditText"></textarea>
        <div class="day-insert-row">
          ${["[地點]", "[景點]", "[餐廳]", "[住宿]"].map((t) =>
            `<button type="button" class="day-insert-btn" data-insert="${t}">${t}</button>`).join("")}
          <button type="button" class="day-insert-btn" data-insert="09:00|" data-select="2">09:00|</button>
          <button type="button" class="day-insert-btn" data-insert="[跳過]">[跳過]</button>
        </div>
        <p class="join-note">一行一個行程點。點上方按鈕會在游標處插入分類標記或時間格式。時間寫法：09:00|退房；加結束時間 14:30~15:30|地點；跳過寫 [跳過]14:30|地點（原時間保留、顯示只寫跳過）。連結直接貼在該行後面（Map／YouTube／IG／FB／脆都可，一行可多個）。分類標記可寫行首：[地點] [景點] [餐廳] [住宿]，沒寫自動判斷。名稱後括號內容（如飯店(近車站)）會變成名稱下方小字。${legacy ? "這是舊格式活動：不能輸入 ||（分天符號），只會改這一天。" : ""}</p>
        <div class="edit-raw-preview" id="dayEditPreview"></div>`;
      const ta = body.querySelector("#dayEditText");
      ta.value = st.raw;
      const preview = () => {
        const items = parseEditItems(ta.value);
        body.querySelector("#dayEditPreview").innerHTML =
          `<b>即時預覽</b><br>` + (items.length
            ? items.map((x) => `${x.skipped ? "跳過 " : x.time ? escHtml(x.time) + (x.endTime ? "~" + escHtml(x.endTime) : "") + " " : ""}${escHtml(x.name)}${x.memo ? ` <span style="color:#999">(${escHtml(x.memo)})</span>` : ""}${x.links.length ? ` 🔗×${x.links.length}` : ""}`).join("<br>")
            : "（尚無項目）");
      };
      ta.addEventListener("input", () => { st.raw = ta.value; preview(); });
      preview();
      // 快捷插入：點標記按鈕在游標處插入文字，游標移到插入文字後（時間格式選取小時方便改）
      body.querySelectorAll("[data-insert]").forEach((btn) => {
        btn.addEventListener("mousedown", (e) => e.preventDefault());
        btn.addEventListener("click", () => {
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
          st.raw = ta.value; preview();
        });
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

    function closePollCreateModal() {
      const m = document.getElementById("dayPollModal");
      if (m) m.remove();
    }
    // 地點列「🗳️ 發起」：彈窗發起調查，天數/地點自動帶入（可改），送出進調查頁
    function openPollCreateModal(preset) {
      closePollCreateModal();
      const overlay = document.createElement("div");
      overlay.id = "dayPollModal";
      overlay.className = "day-sugg-overlay";
      overlay.innerHTML = `<div class="day-sugg-card day-form" role="dialog" aria-modal="true" aria-label="發起調查">
        <button type="button" class="day-sugg-close" id="pcClose" aria-label="關閉">✕</button>
        <p class="day-sugg-title">🗳️ 發起調查</p>
        <p class="day-sugg-sub">${escHtml(activity.title)}・第 ${preset.dayNumber} 天・${escHtml(stripCategoryTag(preset.placeName))}</p>
        <label>調查標題</label>
        <input id="pcTitle" type="text" maxlength="100">
        <label>連結（選填，Map／YouTube／IG／FB／脆，可多個）</label>
        <div id="pcLinks">${pollLinkFieldsHtml()}</div>
        <label>綁定每日行程地點</label>
        <div id="pcBind">${pollBindingFieldsHtml()}</div>
        <div id="pcImport" style="margin-top:12px;">${pollImportFieldsHtml()}</div>
        <button type="button" class="btn btn-teal btn-block" id="pcSubmit" style="margin-top:14px;">發起調查</button>
        <button type="button" class="btn btn-ghost btn-block" id="pcCancel" style="margin-top:8px;">取消</button>
        <p class="join-note" id="pcMsg"></p>
      </div>`;
      root.appendChild(overlay);
      const $ = (id) => overlay.querySelector("#" + id);
      overlay.addEventListener("click", (e) => { if (e.target === overlay) closePollCreateModal(); });
      $("pcClose").addEventListener("click", closePollCreateModal);
      $("pcCancel").addEventListener("click", closePollCreateModal);
      const titleInput = $("pcTitle");
      titleInput.value = `${stripCategoryTag(preset.placeName)} 想去的人 +1`;
      const getLinks = wirePollLinkFields($("pcLinks"), []);
      const getBinding = wirePollBindingFields($("pcBind"), activity, preset);
      const getGroups = wirePollImportFields($("pcImport"), null, (t) => { titleInput.value = t; });
      $("pcSubmit").addEventListener("click", async (e) => {
        const title = titleInput.value.trim();
        const msg = $("pcMsg");
        if (!title) { msg.textContent = "請輸入調查標題"; titleInput.focus(); return; }
        const binding = getBinding();
        if (binding && !binding.placeName) { msg.textContent = "請等地點清單載入後選擇要綁定的地點"; return; }
        e.target.disabled = true;
        msg.textContent = "發起中…";
        try {
          const res = await createPoll(activityId, title, getLinks(),
            profile && profile.displayName, binding, getGroups());
          closePollCreateModal();
          goPage("poll", { pollId: res.pollId, activityId });
        } catch (err) {
          msg.textContent = "發起失敗：" + (err.message || err);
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
          dayNumber = d; showEdit = false; editState = null; closeSuggestModal();
          await Promise.all([loadSuggestions(), loadPolls()]); render(); window.scrollTo(0, 0);
          recordPageOpen(activityId, "day_open", `第${dayNumber}天`);
        }));
      document.querySelectorAll("[data-day-tab]").forEach((btn) =>
        btn.addEventListener("click", () => { tab = btn.dataset.dayTab; render(); }));
      const editBtn = document.getElementById("dayEditBtn");
      if (editBtn) editBtn.addEventListener("click", () => { showEdit = !showEdit; render(); });
      document.getElementById("daySuggestBtn").addEventListener("click", openSuggestModal);
      document.querySelectorAll("[data-poll-badge]").forEach((btn) =>
        btn.addEventListener("click", () =>
          goPage("poll", { pollId: btn.dataset.pollBadge, activityId })));
      document.querySelectorAll("[data-poll-create]").forEach((btn) =>
        btn.addEventListener("click", () => {
          try { openPollCreateModal(JSON.parse(decodeURIComponent(btn.dataset.pollCreate))); }
          catch (e) { console.warn("發起調查入口解析失敗", e); }
        }));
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

    async function loadPolls() {
      try { pollData = await fetchPolls(activityId); }
      catch (e) {
        console.warn("調查載入失敗，當日頁不顯示調查膠囊", e);
        pollData = { polls: [], canCreatePoll: false };
      }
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
        await Promise.all([loadSuggestions(), loadPolls()]);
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
