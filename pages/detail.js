/* 頁面：detail（原 detail.html）
   由 index.html 的路由在 ?page=detail 時呼叫 mount()。
   mount 裡的 document 是「只看這一頁畫面」的版本：離開這頁後，還在跑的背景工作
   不會改到下一頁同 id 的元素。 */
window.PAGES = window.PAGES || {};
window.PAGES["detail"] = {
  title: "活動詳情",
  style: ".skl{border-radius:14px;background:linear-gradient(100deg,#e8e4d8 40%,#f4f0e4 50%,#e8e4d8 60%);background-size:200% 100%;animation:skl 1.2s infinite}@keyframes skl{to{background-position:-200% 0}}.skl-hero{height:200px;margin-bottom:16px}.skl-line{height:18px;margin:10px 0}"
    + ".poll-card{border:1.5px solid #17233D;border-radius:14px;padding:14px 16px;margin:12px 0;background:#fff}"
    + ".poll-card-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}"
    + ".poll-title{font-weight:700;font-size:1.02rem}"
    + ".poll-badge{font-size:.72rem;font-weight:700;border-radius:999px;padding:2px 9px;color:#fff;background:#2F7A72}"
    + ".poll-badge-ended{background:#D8572A}.poll-badge-booked{background:#17233D}"
    + ".poll-meta{color:#555;font-size:.88rem;margin:8px 0}"
    + ".poll-actions{display:flex;gap:10px;flex-wrap:wrap}.poll-actions .btn{flex:1}"
    + ".poll-form label{display:block;font-size:.85rem;font-weight:700;margin:12px 0 6px}"
    + ".poll-form input,.poll-form select{width:100%;box-sizing:border-box;padding:10px 12px;border:1.5px solid #ccc;border-radius:10px;font-size:1rem;background:#fff}"
    + ".poll-link-kind{font-size:.82rem;color:#2F7A72;margin-top:6px;min-height:1.1em}"
    + ".manager-popover{max-height:calc(100dvh - 110px);overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain}"
    + ".manager-toolbar>a:first-child{position:sticky;top:-14px;background:#fff;z-index:1}",
  html: "<div class=\"detail-wrap\" id=\"content\" aria-busy=\"true\">\n  <div class=\"skl skl-hero\"></div><div class=\"skl skl-line\" style=\"width:70%\"></div><div class=\"skl skl-line\"></div><div class=\"skl skl-line\" style=\"width:85%\"></div>\n</div>\n\n<div id=\"rsvpModal\" class=\"modal-overlay\" style=\"display:none;\">\n  <div class=\"modal-card modal-card-half\">\n    <button type=\"button\" class=\"modal-close\" id=\"rsvpModalClose\">✕</button>\n    <p class=\"big\" style=\"text-align:left;\">報名情形</p>\n    <div id=\"rsvpModalBody\" style=\"text-align:left;\"></div>\n  </div>\n</div>\n\n<button type=\"button\" id=\"managerFab\" class=\"manager-fab\" style=\"display:none;\">⚙️</button>\n<div id=\"managerPopover\" class=\"manager-popover\" style=\"display:none;\">\n  <div id=\"managerPopoverContent\"></div>\n</div>",
  mount: function (root, document) {
    // YouTube / Google Map 都用同一種「文字 chip，點了才跳轉」的呈現方式，多筆就並排、超出邊界自動換行
    function chipRow(items, icon){
      if(!items.length) return "";
      return `<div class="chip-row">
        ${items.map(item => `<a class="chip-link" href="${item.url}" target="_blank" rel="noopener">${icon} ${item.label}</a>`).join("")}
      </div>`;
    }

    function videoBlock(a){
      if(!a.youtubeItems.length) return "";
      return `<span class="section-label">活動影片</span>${chipRow(a.youtubeItems, "▶")}`;
    }

    function mapBlock(a){
      if(!a.mapItems.length) return "";
      return `<span class="section-label">地點 / Google Map</span>${chipRow(a.mapItems, "📍")}`;
    }

    function joinBlock(a){
      const myStatus = a.myStatus || {};
      if(!a.isFull){
        if(myStatus.joined){
          return `
          <p class="join-note">您已經參加這個活動了！</p>
          ${(myStatus.groupUrl || a.groupUrl)
            ? `<a class="btn btn-teal btn-block" href="${myStatus.groupUrl || a.groupUrl}" target="_blank" rel="noopener">加入揪團群組 →</a>`
            : `<p class="join-note">主辦人尚未提供群組連結，請透過主辦人 LINE 聯繫。</p>`}`;
        }
        return `
        ${Number(a.capacity) > 0 ? `<p class="join-note">目前占用車位 ${a.occupiedCount ?? a.joined} / ${a.capacity} 人，尚有名額。${a.registrationState === "manual_open" ? "（管理者手動開放報名中）" : ""}</p>` : ""}
        <button class="btn btn-teal btn-block" id="joinBtn">參加活動</button>
        <div id="joinResult" style="margin-top:10px;"></div>`;
      }
      if(!a.waitlistOpen){
        return `<p class="join-note">此活動人數已滿（${a.occupiedCount ?? a.joined}/${a.capacity}），目前未開放候補，請直接聯繫主辦人。</p>`;
      }
      if(myStatus.waitlistStatus === "waiting" || myStatus.waitlistStatus === "notified"){
        return `<p class="join-note">您已經在候補名單中，請耐心等候 LINE 通知（記得先加官方帳號好友，不然收不到通知）。</p>`;
      }
      if(myStatus.waitlistStatus === "expired" || myStatus.waitlistStatus === "cancelled"){
        const why = myStatus.waitlistStatus === "expired"
          ? "您先前收到的候補通知已逾期。" : "您先前已選擇不加入這個活動的候補。";
        return `<p class="join-note">${why}如果還想參加，可以重新加入候補名單排隊。</p>
        <button class="btn btn-stamp btn-block" id="waitlistBtn" style="margin-top:10px;">重新加入候補名單</button>
        <p class="join-note" id="waitlistStatus"></p>`;
      }
      return `
        <p class="join-note">此活動人數已滿（${a.occupiedCount ?? a.joined}/${a.capacity}），可加入候補名單排隊。有名額釋出時，
        主辦人會透過 LINE 通知您，請於通知後 24 小時內回覆，逾時視為放棄名額。</p>
        <div class="oa-reminder">
          ⚠️ <b>請務必先加 LINE 官方帳號好友</b>，候補通知是用官方帳號推播的，沒加好友會收不到通知！
          <a class="btn btn-teal btn-block" href="${CONFIG.OA_LINE_URL}" target="_blank" rel="noopener" style="margin-top:8px;">加 LINE 官方帳號好友</a>
        </div>
        <button class="btn btn-stamp btn-block" id="waitlistBtn" style="margin-top:10px;">加入候補名單</button>
        <p class="join-note" id="waitlistStatus"></p>`;
    }

    // 行程逐行渲染：文字行照常顯示（綠點），連結行改用豎線標記；
    // 偵測到 YouTube／Instagram／Google Map／Apple Map 這幾種連結，只把「網址」本身換成小圖示連結，
    // 網址前後原本寫的說明文字照樣顯示，不會整行只剩圖示；點圖示開新分頁打開網址。
    // 其他沒辨識出來的網址，維持舊行為：有文字就整段文字變連結，沒文字才用 🔗 圖示。
    // 行程逐行渲染：文字行照常顯示（綠點），連結行改用豎線標記；
    // 一行裡不管有幾個網址，每一個都各自處理：認得的（YouTube／Instagram／Google Map／Apple Map）
    // 換成對應小圖示，認不出來的網址也換成 🔗 圖示（多網址情境下不再區分「有沒有寫說明文字」，
    // 一律圖示化，文字段落單純當文字顯示，不會被吃進連結裡）；點圖示開新分頁打開網址。
    function itineraryLineHtml(item){
      // v262 A 方案：結束時間在原時間下方、短豎線（10px）連接；跳過不顯示原時間、只寫「跳過」
      // （無紅點紅字、站名不劃線不變灰，時間軸圓點維持原色）。
      const timeHtml = item.skipped
        ? `<span class="itinerary-time itinerary-skip">跳過</span>`
        : item.time ? `<span class="itinerary-time">${item.time}${item.endTime
            ? `<span class="itinerary-time-bar"></span>${item.endTime}` : ""}</span>` : "";
      // 名稱括號內容抽成 memo 小字放名稱下方（與分享卡/當日頁一致）
      const memoHtml = (memo) => memo
        ? `<div style="color:#888;font-size:.82rem;margin-top:2px;">${memo}</div>` : "";
      if(item.type === "text"){
        const nm = extractNameMemo(stripCategoryTag(item.text));
        return `<li>${timeHtml}${nm.name}${memoHtml(nm.memo)}</li>`;
      }

      const memos = [];
      const parts = item.segments.map(seg => {
        if (seg.kind === "text"){
          const nm = extractNameMemo(stripCategoryTag(seg.text));
          if (nm.memo) memos.push(nm.memo);
          return nm.name;
        }
        let icon = "🔗";
        if(seg.isYoutube) icon = "▶️";
        else if(seg.isMap) icon = "📍";
        else if(seg.isInstagram) icon = "📷";
        else if(seg.isAppleMap) icon = "🗺️";
        else if(seg.isThreads) icon = "🧵";
        else if(seg.isFacebook) icon = "📘";
        return `<a class="itinerary-inline-link" href="${seg.url}" target="_blank" rel="noopener">${icon}</a>`;
      });
      return `<li class="link-line">${timeHtml}${parts.join(" ")}${memoHtml(memos.join("・"))}</li>`;
    }

    function itineraryBlock(a){
      // 新格式：有指定天數，每天各自一個區塊
      if(a.days > 0 && a.itineraryDays.length){
        return a.itineraryDays.map(day => `
          <div class="itinerary-day">
            <span class="section-label itinerary-day-title">第 ${day.dayNumber} 天行程</span>
            <button type="button" class="btn btn-ghost" data-share-day="${day.dayNumber}" style="padding:4px 12px;font-size:.82rem;margin-left:8px;">↗ 分享這天</button>
            <button type="button" class="btn btn-ghost" data-open-day="${day.dayNumber}" style="padding:4px 12px;font-size:.82rem;">當日行程・群友建議</button>
            <ul class="itinerary-list">
              ${day.lines.length ? day.lines.map(itineraryLineHtml).join("") : "<li>行程資訊準備中</li>"}
            </ul>
          </div>
        `).join("");
      }
      // 舊格式：單一欄位用 || 分隔
      return `<ul class="itinerary-list">
        ${a.itinerary.length ? a.itinerary.map(step=>`<li>${String(step).replace(/(^|<br\s*\/?>|\n)\s*\[(地點|景點|餐廳|小吃|住宿)\]\s*/g,"$1")}</li>`).join("") : "<li>行程資訊準備中</li>"}
      </ul>`;
    }

    function render(a){
      // 標題只靠 LIFF 彈窗自己的原生標題列顯示，頁面裡不再重複顯示一次活動標題
      document.title = a.title;
      document.getElementById("content").innerHTML = `
        ${a.cover ? `<img class="hero-img" src="${a.cover}" alt="${a.title}">` : ""}
        <p class="detail-title">${a.title}</p>
        <p class="detail-meta">${a.area}｜${a.date}${a.price ? `｜NT$ ${a.price}` : ""}</p>

        ${a.notes ? `<span class="section-label">備註</span><div class="notes-box">${a.notes.split("\n").map(l=>`<p>${l}</p>`).join("")}</div>` : ""}

        <span class="section-label">活動行程</span>
        ${itineraryBlock(a)}

        ${videoBlock(a)}
        ${mapBlock(a)}

        <div id="bbqSection"></div>

        <div id="pollSection"></div>

        <div id="lodgingSection"></div>

        <div id="photoSection"></div>
        <div class="footer-card" style="margin-top:14px;">
          <strong>Discord 活動頻道</strong>
          <p class="join-note" style="margin:6px 0;">群組成員取得專屬一次性加入連結，點開授權後自動加入 Discord 伺服器並開放本活動頻道（車長另開管理頻道），不用打代碼。連結 24 小時有效、只能用一次，請勿轉給他人。</p>
          <button type="button" class="btn btn-ghost btn-block" id="discordCodeBtn">取得 Discord 一次性加入連結</button>
          <div id="discordCodeMsg" style="font-size:.92rem;margin-top:8px;line-height:1.7;"></div>
        </div>

        <div class="footer-card">
          <div class="organizer-row">
            <div class="organizer-avatar"></div>
            <div>
              <strong>${a.organizerName}</strong><br>
              <span style="font-size:0.8rem;color:#777;">活動主辦人</span>
            </div>
          </div>
          ${a.organizerLineUrl ? `<a class="btn btn-ghost btn-block" href="${a.organizerLineUrl}" target="_blank" rel="noopener">加主辦人 LINE 好友</a>` : ""}
          <div style="margin-top:16px; display:flex; gap:10px; flex-wrap:wrap;">
            <button type="button" class="btn btn-teal btn-block" id="openRsvpBtn">查看本活動的報名情形</button>
            <a class="btn btn-ghost btn-block" href="index.html?page=me">我的活動</a>
          </div>
        </div>

        <div class="actions" style="padding:20px 0 0;">
          <button class="btn btn-primary" id="shareBtn">分享這個行程</button>
        </div>
      `;
      document.getElementById("shareBtn").addEventListener("click", ()=> shareOne(a));
      document.querySelectorAll("[data-share-day]").forEach(btn =>
        btn.addEventListener("click", ()=> shareDay(a, Number(btn.dataset.shareDay))));
      document.querySelectorAll("[data-open-day]").forEach(btn =>
        btn.addEventListener("click", ()=> goPage("day", { id: a.id, day: btn.dataset.openDay })));
      document.getElementById("openRsvpBtn").addEventListener("click", ()=> openRsvpModal(a));
      document.getElementById("discordCodeBtn").addEventListener("click", async (ev) => {
        const msg = document.getElementById("discordCodeMsg");
        ev.target.disabled = true; msg.textContent = "產生連結中…";
        try {
          const r = await fetchDiscordCode(a.id);
          const command = `/加入活動 代碼 ${r.code}`;
          msg.innerHTML = (r.joinUrl
              ? `<a class="btn btn-teal btn-block" href="${escHtml(r.joinUrl)}" target="_blank" rel="noopener" style="text-decoration:none;">🚀 一鍵加入 Discord（自動綁定）</a>`
                + `<div style="margin-top:8px;">點上方按鈕，在 Discord 授權頁按「授權」即自動加入並開放頻道。連結 24 小時有效、只能用一次。</div>`
              : `<div>一鍵加入尚未啟用，請用下方代碼加入。</div>`)
            + `<div style="margin-top:12px;">備用代碼（24 小時有效）：<strong style="font-size:1.25rem;letter-spacing:2px;">${escHtml(r.code)}</strong><br>${escHtml(r.instruction)} ${escHtml(r.code)}</div>`
            + `<button type="button" class="btn btn-ghost btn-block" id="discordCopyBtn" style="margin-top:10px;">📋 一鍵複製 ${escHtml(command)}</button>`;
          const copyBtn = msg.querySelector("#discordCopyBtn");
          copyBtn.addEventListener("click", async () => {
            const original = copyBtn.textContent;
            try {
              if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(command);
              } else {
                const ta = window.document.createElement("textarea");
                ta.value = command;
                ta.style.position = "fixed";
                ta.style.opacity = "0";
                window.document.body.appendChild(ta);
                ta.select();
                const ok = window.document.execCommand && window.document.execCommand("copy");
                ta.remove();
                if (!ok) throw new Error("copy failed");
              }
              copyBtn.textContent = "已複製 ✓";
            } catch (e) {
              prompt("請手動複製：", command);
              copyBtn.textContent = original;
              return;
            }
            setTimeout(() => { copyBtn.textContent = original; }, 2000);
          });
        } catch (e) { msg.textContent = e.message || String(e); }
        ev.target.disabled = false;
      });
      loadBbq(a);
      loadPolls(a);
      loadPhotos(a);
    }



    // 活動照片：detail 只放管理者勾選的各地點封面，完整牆在 ?page=photos
    async function loadPhotos(a){
      const section = document.getElementById("photoSection");
      if(!section) return;
      let data;
      try{ data = await cfApi(`/api/activities/${encodeURIComponent(a.id)}/photos`, { auth: true }); }
      catch(e){ section.innerHTML = ""; return; }
      const covers = (data.covers || []).filter(c => c.cover);
      section.innerHTML = `<span class="section-label">活動照片（${(data.photos||[]).length}）</span>`
        + (data.uploadWindow && !data.isManager && data.uploadWindow.state === "before"
            ? `<p class="join-note">📷 照片上傳尚未開放：${escHtml(data.uploadWindow.startDate)} 至 ${escHtml(data.uploadWindow.deadlineDate)} 23:59 可上傳。</p>` : "")
        + (data.uploadWindow && !data.isManager && data.uploadWindow.state === "closed"
            ? `<p class="join-note">📷 照片上傳已截止（截止 ${escHtml(data.uploadWindow.deadlineDate)} 23:59）。</p>` : "")
        + (!data.tableReady || !data.r2Bound
            ? `<p class="join-note">照片功能尚未啟用${!data.r2Bound ? "（R2 未綁定）" : ""}。</p>` : "")
        + (covers.length ? `<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">`
            + covers.map(c => `<div data-photo-place="${escHtml(c.placeName)}" style="cursor:pointer;">
                <img src="${c.cover.thumbUrl}" alt="" style="width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:12px;display:block;">
                <div style="font-size:.88rem;margin-top:4px;"><b>${escHtml(c.placeName)}</b>・${c.count} 張</div></div>`).join("")
            + `</div>` : "")
        + `<div style="display:flex;gap:10px;margin-top:10px;">
             <button type="button" class="btn btn-teal" id="photoWallBtn" style="flex:1;">查看全部照片 ›</button>
             ${data.canUpload && data.r2Bound && data.tableReady ? '<button type="button" class="btn btn-ghost" id="photoUploadBtn" style="flex:1;">＋ 上傳照片</button>' : ""}
           </div>`;
      section.querySelectorAll("[data-photo-place]").forEach(elm =>
        elm.addEventListener("click", () => goPage("photos", { id: a.id, place: elm.dataset.photoPlace })));
      const wallBtn = document.getElementById("photoWallBtn");
      if(wallBtn) wallBtn.addEventListener("click", () => goPage("photos", { id: a.id }));
      const upBtn = document.getElementById("photoUploadBtn");
      if(upBtn) upBtn.addEventListener("click", () => goPage("photos", { id: a.id }));
    }

    // 烤肉組隊入口卡：自由參加，點進組隊列表；讀不到統計也顯示入口
    async function loadBbq(a){
      const section = document.getElementById("bbqSection");
      if(!section) return;
      let d = null;
      try{ d = await fetchBbqTeams(a.id); }catch(e){ section.innerHTML = ""; return; }
      if(!d.groupEnabled){
        // 未設定分組名稱：一般成員看不到，管理者看設定入口
        if(!d.isManager){ section.innerHTML = ""; return; }
        section.innerHTML = `<span class="section-label">分組</span>
          <div class="poll-card"><div class="poll-actions">
            <button type="button" class="btn btn-ghost" id="bbqOpenBtn">＋ 設定分組（管理者）</button>
          </div></div>`;
      } else {
        const gname = d.groupName || "烤肉";
        const stats = `已組隊 ${d.totalPeople} 人・${d.teamCount} 隊${d.myTeamId ? "・你已在隊伍裡" : ""}${d.locked ? "・已鎖定" : ""}`;
        section.innerHTML = `<span class="section-label">${escHtml(gname)}分組</span>
          <div class="poll-card">
            <div class="poll-card-head"><span class="poll-title">🔥 ${escHtml(gname)}分組</span>
            <span class="poll-badge">每隊上限 12 人</span></div>
            <p class="poll-meta">${escHtml(stats)}・不參加不用回覆</p>
            <div class="poll-actions">
              <button type="button" class="btn btn-teal" id="bbqOpenBtn">查看隊伍／我要組隊</button>
            </div>
          </div>`;
      }
      document.getElementById("bbqOpenBtn").addEventListener("click", ()=>
        goPage("bbq", { activityId: a.id }));
    }

    // 調查摘要卡：首屏後非同步載入，不擋 detail 內容；沒有調查或功能未啟用（503）就不顯示區塊
    async function loadPolls(a){
      const section = document.getElementById("pollSection");
      if(!section) return;
      let data;
      try{
        data = await fetchPolls(a.id);
      }catch(e){
        console.warn("調查列表載入失敗", e);
        section.innerHTML = "";
        return;
      }
      const polls = Array.isArray(data) ? data : (data.polls || []);
      // 發起按鈕：後端查核管理者或綁定群組成員才回 canCreatePoll（登入後才顯示，不進公開快取）
      const canCreate = !Array.isArray(data) && data.canCreatePoll;
      const createBtn = canCreate
        ? `<button type="button" class="btn btn-teal btn-block" id="pollCreateSectionBtn" style="margin:4px 0 12px;">🗳️ 發起調查</button>` : "";
      if(!polls.length && !canCreate){ section.innerHTML = ""; return; }
      section.innerHTML = `<span class="section-label">活動調查</span>` + createBtn + polls.map(poll => {
        const links = pollLinks(poll);
        const linkChips = links.map(u => { const k = pollLinkKind(u);
          return `<a class="chip-link" href="${escHtml(u)}" target="_blank" rel="noopener">${k.icon} ${k.label}</a>`; }).join("");
        return `<div class="poll-card">
          <div class="poll-card-head">
            <span class="poll-title">🗳️ ${escHtml(poll.title)}</span>
            <span class="poll-badge poll-badge-${poll.status}">${pollStatusLabel(poll.status)}</span>
          </div>
          ${poll.optionGroups && poll.optionGroups.length ? `<p class="poll-meta">🍲 ${poll.optionGroups.map(g => escHtml(g.name)).join("／")}（每類選一項）</p>` : ""}
          <p class="poll-meta">${pollPlaceLabel(poll) ? `📍 ${escHtml(pollPlaceLabel(poll))}・` : ""}共 ${poll.total} 人（${poll.groups} 組）${poll.myQty ? `・我已 +${poll.myQty}` : ""}${poll.createdByName ? `・發起人：${escHtml(poll.createdByName)}` : ""}</p>
          ${linkChips ? `<div class="chip-row">${linkChips}</div>` : ""}
          <div class="poll-actions">
            <button type="button" class="btn btn-teal" data-poll-open="${poll.id}">查看調查名單</button>
            <button type="button" class="btn btn-ghost" data-poll-share="${poll.id}">分享給好友</button>
          </div>
        </div>`;
      }).join("");
      section.querySelectorAll("[data-poll-open]").forEach(btn => {
        btn.addEventListener("click", ()=> goPage("poll", { pollId: btn.dataset.pollOpen, activityId: a.id }));
      });
      section.querySelectorAll("[data-poll-share]").forEach(btn => {
        btn.addEventListener("click", ()=>{
          const poll = polls.find(p => String(p.id) === btn.dataset.pollShare);
          if(poll) sharePoll(a, poll);
        });
      });
      const createSectionBtn = document.getElementById("pollCreateSectionBtn");
      if(createSectionBtn) createSectionBtn.addEventListener("click", ()=> openPollCreate(a, currentProfile));
      // 住宿名單匯入（v224）：放 detail 群組選單區（非管理者齒輪選單），
      // 管理者或綁定群組成員（canCreate 同權限）可見可匯入，後端同查核。
      const lodgingSection = document.getElementById("lodgingSection");
      if(lodgingSection){
        lodgingSection.innerHTML = canCreate
          ? `<span class="section-label">住宿分房</span>
             <button type="button" class="btn btn-teal btn-block" id="lodgingImportBtn" style="margin:4px 0 12px;">🛏️ 住宿名單匯入</button>`
          : "";
        const lodgingBtn = document.getElementById("lodgingImportBtn");
        if(lodgingBtn) lodgingBtn.addEventListener("click", ()=> openLodgingImport(a));
      }
    }

    // 齒輪選單「發起本活動的調查」表單（modal 首次開啟時才注入 DOM）
    function ensurePollCreateModal(){
      let modal = document.getElementById("pollCreateModal");
      if(modal) return modal;
      modal = document.createElement("div");
      modal.id = "pollCreateModal";
      modal.className = "modal-overlay";
      modal.style.display = "none";
      modal.innerHTML = `
        <div class="modal-card modal-card-half">
          <button type="button" class="modal-close" id="pollCreateClose">✕</button>
          <p class="big" style="text-align:left;">🗳️ 發起本活動的調查</p>
          <div class="poll-form" style="text-align:left;">
            <label for="pollTitleInput">調查標題</label>
            <input id="pollTitleInput" type="text" maxlength="100" placeholder="例如：第二天午餐吃這家要訂位，要的 +1">
            <label>連結（選填，IG／YouTube／Map，可多個）</label>
            <div id="pollLinkFields">${pollLinkFieldsHtml()}</div>
            <label>綁定每日行程地點（選填）</label>
            <div id="pollBindFields">${pollBindingFieldsHtml()}</div>
            <div id="pollImportFields" style="margin-top:12px;">${pollImportFieldsHtml()}</div>
            <button type="button" class="btn btn-teal btn-block" id="pollCreateSubmit" style="margin-top:14px;">發起調查</button>
            <p class="join-note" id="pollCreateMsg"></p>
          </div>
        </div>`;
      root.appendChild(modal);
      document.getElementById("pollCreateClose").addEventListener("click", ()=>{ modal.style.display = "none"; });
      modal.addEventListener("click", (e)=>{ if(e.target === modal) modal.style.display = "none"; });
      return modal;
    }

    // 住宿名單匯入（v224，detail 群組選單區，管理者或綁定群組成員）：貼 JSON 整批取代本活動住宿名單，
    // 可讀取目前名單修改再匯入；接受 {nights:[...]} 或 AI 產的陣列格式
    // [{night,date,hotel,rooms:[{type,members}],not_staying:[...]}] 自動轉換。
    function ensureLodgingImportModal(){
      let modal = document.getElementById("lodgingImportModal");
      if(modal) return modal;
      modal = document.createElement("div");
      modal.id = "lodgingImportModal";
      modal.className = "modal-overlay";
      modal.style.display = "none";
      modal.innerHTML = `
        <div class="modal-card modal-card-half">
          <button type="button" class="modal-close" id="lodgingImportClose">✕</button>
          <p class="big" style="text-align:left;">🛏️ 住宿名單匯入</p>
          <div class="poll-form" style="text-align:left;">
            <p class="join-note">貼上 JSON 整批取代本活動住宿名單（一晚一筆，成員查 /住宿 看自己每晚跟誰睡）。</p>
            <button type="button" class="btn btn-ghost btn-block" id="lodgingPromptBtn">📋 複製給 AI 的描述詞（附住宿名單圖）</button>
            <label for="lodgingJsonInput" style="margin-top:10px;">住宿名單 JSON</label>
            <textarea id="lodgingJsonInput" rows="12" style="width:100%;box-sizing:border-box;font-family:monospace;font-size:12px;" placeholder='{"nights":[{"dateLabel":"12/30~31","hotel":"飯店名","rooms":[{"type":"雙人房","members":["姓名（備註）","姓名"]}]}]}'></textarea>
            <button type="button" class="btn btn-ghost btn-block" id="lodgingViewBtn" style="margin-top:10px;">讀取目前名單</button>
            <button type="button" class="btn btn-teal btn-block" id="lodgingImportSubmit" style="margin-top:10px;">匯入（整批取代）</button>
            <p class="join-note" id="lodgingImportMsg"></p>
          </div>
        </div>`;
      root.appendChild(modal);
      document.getElementById("lodgingImportClose").addEventListener("click", ()=>{ modal.style.display = "none"; });
      modal.addEventListener("click", (e)=>{ if(e.target === modal) modal.style.display = "none"; });
      return modal;
    }

    function normalizeLodgingJson(parsed){
      const nights = Array.isArray(parsed) ? parsed
        : (parsed && (parsed.nights || (parsed.lodging && parsed.lodging.nights)
          || (Array.isArray(parsed.lodging) ? parsed.lodging : null)));
      if(!Array.isArray(nights) || !nights.length)
        throw new Error("JSON 需為 {nights:[...]}、每晚一筆陣列，或含比對結果的 {lodging:{nights:[...]},aliases:[...]}");
      const extra = {};
      if(parsed && !Array.isArray(parsed))
        for(const k of ["aliases","alias","nameAliases","aliasMap","matches","matchedPairs","samePerson","reconcile","comparison","lineComparison"])
          if(parsed[k] != null) extra[k] = parsed[k];
      return { ...extra, nights: nights.map((n)=>{
        const rooms = (Array.isArray(n.rooms) ? n.rooms : []).map((r)=> Array.isArray(r)
          ? { type: r[0], members: r[1] } : { type: r.type, members: r.members });
        const notStaying = n.not_staying || n.notStaying;
        if(Array.isArray(notStaying) && notStaying.length) rooms.push({ type: "不住", members: notStaying });
        return { dateLabel: n.dateLabel || n.date_label || n.date || "", hotel: n.hotel || "", rooms };
      }) };
    }

    function openLodgingImport(a){
      const modal = ensureLodgingImportModal();
      const input = document.getElementById("lodgingJsonInput");
      const msgEl = document.getElementById("lodgingImportMsg");
      const submitBtn = document.getElementById("lodgingImportSubmit");
      msgEl.textContent = "";
      modal.style.display = "flex";
      document.getElementById("lodgingPromptBtn").onclick = async ()=>{
        const prompt = "請辨識住宿名單圖片，輸出 JSON，不要說明文字。格式：{\"nights\":[{\"dateLabel\":\"12/30~31\",\"hotel\":\"飯店名\",\"rooms\":[{\"type\":\"雙人房\",\"members\":[\"姓名（備註）\",\"姓名\"]}]}]}。規則：依備註合併格分房，房型照原文（雙人房/雙床房/三床房/4人房/4人房（1大2小）等），姓名照原文含括號註記（素食/不住/台中/高雄/寵物房），不住者放該晚 rooms 最後一組 {\"type\":\"不住\",\"members\":[...]}，多晚依第一晚到最後一晚排序，辨識不清標 ? 不要猜。";
        try{ await navigator.clipboard.writeText(prompt); msgEl.textContent = "✅ 描述詞已複製，貼給 AI 並附住宿名單圖。"; }
        catch(e){ input.value = prompt; msgEl.textContent = "複製失敗，描述詞已放進下方欄位，請手動複製。"; }
      };
      document.getElementById("lodgingViewBtn").onclick = async ()=>{
        msgEl.textContent = "讀取中…";
        try{
          const d = await cfApi("/api/activities/" + encodeURIComponent(a.id) + "/lodging", { auth: true });
          input.value = JSON.stringify({ nights: (d.nights || []).map((n)=>({
            dateLabel: n.dateLabel, hotel: n.hotel,
            rooms: n.rooms.map((r)=>({ type: r.type,
              members: r.members.map((m)=> m.name + (m.note ? "（" + m.note + "）" : "")) })),
          })) }, null, 1);
          msgEl.textContent = "已讀取 " + (d.nights || []).length + " 晚，可修改後再匯入。";
        }catch(e){ msgEl.textContent = "❌ " + (e.message || e); }
      };
      submitBtn.onclick = async ()=>{
        let body;
        try{ body = normalizeLodgingJson(JSON.parse(input.value)); }
        catch(e){ msgEl.textContent = "❌ JSON 格式錯誤：" + (e.message || e); return; }
        if(!confirm("整批取代此活動住宿名單（" + body.nights.length + " 晚）？")) return;
        submitBtn.disabled = true; submitBtn.textContent = "匯入中…";
        try{
          const d = await cfApi("/api/activities/" + encodeURIComponent(a.id) + "/lodging",
            { method: "POST", auth: true, body });
          msgEl.textContent = "✅ 匯入完成：" + d.nights + " 晚、" + d.members + " 人次"
            + (d.matched != null ? "，已配對 LINE 名單 " + d.matched + " 人次" : "")
            + (d.aliasApplied && d.aliasApplied.length ? "；alias 對照套用 " + d.aliasApplied.length + " 人（" + d.aliasApplied.map((x)=>x.name+"→"+x.target).join("、") + "）" : "")
            + (d.unmatched && d.unmatched.length ? "；未配對稱呼：" + d.unmatched.join("、") + "（綁 LINE 名單後會自動補配對）" : "")
            + "。成員到官方帳號一對一打 /住宿 即可查。";
        }catch(e){ msgEl.textContent = "❌ " + (e.message || e); }
        finally{ submitBtn.disabled = false; submitBtn.textContent = "匯入（整批取代）"; }
      };
    }

    function openPollCreate(a, profile){
      const modal = ensurePollCreateModal();
      const titleInput = document.getElementById("pollTitleInput");
      const msgEl = document.getElementById("pollCreateMsg");
      const submitBtn = document.getElementById("pollCreateSubmit");
      titleInput.value = ""; msgEl.textContent = "";
      const getLinks = wirePollLinkFields(document.getElementById("pollLinkFields"), []);
      const getBinding = wirePollBindingFields(document.getElementById("pollBindFields"), a, null);
      const getGroups = wirePollImportFields(document.getElementById("pollImportFields"), null,
        (t) => { titleInput.value = t; });
      modal.style.display = "flex";
      submitBtn.onclick = async ()=>{
        const title = titleInput.value.trim();
        if(!title){ msgEl.textContent = "請輸入調查標題"; return; }
        const binding = getBinding();
        if(binding && !binding.placeName){ msgEl.textContent = "請等地點清單載入後選擇要綁定的地點"; return; }
        submitBtn.disabled = true;
        submitBtn.textContent = "發起中…";
        try{
          const res = await createPoll(a.id, title, getLinks(), profile && profile.displayName, binding, getGroups());
          modal.style.display = "none";
          goPage("poll", { pollId: res.pollId, activityId: a.id });
        }catch(e){
          msgEl.textContent = "發起失敗：" + (e.message || e);
        }finally{
          submitBtn.disabled = false;
          submitBtn.textContent = "發起調查";
        }
      };
    }

    // 定案設計：detail 首屏不查個人狀態/即時名額，點「查看報名情形」才打 my-status
    // （公開詳情可 edge 快取，個人狀態 private,no-store）。失敗顯示重試。
    async function openRsvpModal(a){
      const body = document.getElementById("rsvpModalBody");
      document.getElementById("rsvpModal").style.display = "flex";
      body.innerHTML = `<p class="join-note">讀取報名情形中…</p>`;
      try{
        const status = await getMyActivityStatus(a.id);
        a.myStatus = status;
        // 以 my-status 的即時數字為準（公開快取的人數可能稍舊）
        a.joined = status.joinedCount;
        a.occupiedCount = status.occupiedCount ?? status.joinedCount;
        a.registrationState = status.registrationState || "open";
        a.capacity = status.capacity;
        a.isFull = status.full;
        a.waitlistOpen = status.waitlistOpen;
        body.innerHTML = joinBlock(a);
        wireJoinButtons(a);
      }catch(e){
        console.warn("讀取個人狀態失敗", e);
        body.innerHTML = `<p class="join-note">讀取失敗：${e.message || e}</p>
          <button class="btn btn-teal btn-block" id="rsvpRetryBtn">重新讀取</button>`;
        document.getElementById("rsvpRetryBtn").addEventListener("click", ()=> openRsvpModal(a));
      }
    }

    function closeRsvpModal(){
      document.getElementById("rsvpModal").style.display = "none";
    }

    function wireJoinButtons(a){
      const joinBtn = document.getElementById("joinBtn");
      if(joinBtn){
        joinBtn.addEventListener("click", async ()=>{
          joinBtn.disabled = true;
          joinBtn.textContent = "處理中…";
          const resultEl = document.getElementById("joinResult");
          try{
            const res = await joinActivity(a.id);
            joinBtn.style.display = "none";
            a.myStatus = a.myStatus || {};
            a.myStatus.joined = true;
            resultEl.innerHTML = `
              <p class="join-note">${res.already ? "您已經參加這個活動了！" : "已為您報名這個活動！"}</p>
              ${res.groupUrl
                ? `<a class="btn btn-teal btn-block" href="${res.groupUrl}" target="_blank" rel="noopener">加入揪團群組 →</a>`
                : `<p class="join-note">主辦人尚未提供群組連結，請透過主辦人 LINE 聯繫。</p>`}
            `;
          }catch(e){
            console.error(e);
            if(e.status === 409){
              // 剛好被搶完：重新讀報名情形，畫面會切到候補流程
              resultEl.innerHTML = `<p class="join-note">${e.message}，正在更新報名情形…</p>`;
              openRsvpModal(a);
              return;
            }
            resultEl.innerHTML = `<p class="join-note">報名失敗：${e.message}</p>`;
            joinBtn.disabled = false;
            joinBtn.textContent = "參加活動";
          }
        });
      }

      const waitlistBtn = document.getElementById("waitlistBtn");
      if(waitlistBtn){
        waitlistBtn.addEventListener("click", async ()=>{
          waitlistBtn.disabled = true;
          waitlistBtn.textContent = "處理中…";
          const statusEl = document.getElementById("waitlistStatus");
          try{
            const res = await joinWaitlist(a.id);
            a.myStatus = a.myStatus || {};
            a.myStatus.waitlistStatus = "waiting";
            statusEl.innerHTML = res.already
              ? "您已經在候補名單中，請耐心等候通知。"
              : `已加入候補名單！有名額釋出時，主辦人會用 LINE 通知您（通知後請於 24 小時內回覆）。<br>
                 <b>別忘了加 LINE 官方帳號好友</b>，不然收不到通知：
                 <a href="${CONFIG.OA_LINE_URL}" target="_blank" rel="noopener">點此加好友</a>`;
            waitlistBtn.textContent = "已加入候補";
          }catch(e){
            console.error(e);
            statusEl.textContent = "加入候補失敗，請稍後再試或聯繫主辦人。";
            waitlistBtn.disabled = false;
            waitlistBtn.textContent = "加入候補名單";
          }
        });
      }
    }

    async function loadManagerToolbar(a, userId, profile){
      const fab = document.getElementById("managerFab");
      const content = document.getElementById("managerPopoverContent");
      if(!fab || !content) return;
      try{
        const { status } = await checkIsManager(userId);
        if(status !== "approved") return; // 不是管理者就完全不顯示 FAB，一般使用者不受影響
        content.innerHTML = `
          <div class="manager-toolbar">
            <a class="btn btn-ghost" href="index.html">← 回清單</a>
            <a class="btn btn-ghost" href="admin/edit-activity.html?id=${encodeURIComponent(a.id)}">✏️ 編輯此活動</a>
            <a class="btn btn-ghost" href="register.html?activityId=${encodeURIComponent(a.id)}&view=registrations">📝 報名名單</a>
            <a class="btn btn-ghost" href="register.html?activityId=${encodeURIComponent(a.id)}&view=payAdmin">💰 匯款通知</a>
            <a class="btn btn-ghost" href="register.html?activityId=${encodeURIComponent(a.id)}&view=checkinAdmin">🚌 上車報到調查</a>
            <a class="btn btn-ghost" href="index.html?page=song&activityId=${encodeURIComponent(a.id)}">🎤 車上點歌</a>
            <a class="btn btn-ghost" href="admin/group-log.html?activityId=${encodeURIComponent(a.id)}">👥 群組記錄</a>
            <a class="btn btn-ghost" href="admin/ai-log.html">🤖 AI 請求記錄</a>
            <a class="btn btn-ghost" href="index.html?page=shop&activityId=${encodeURIComponent(a.id)}&view=manage">🍲 店家邀請／申請確認</a>
            <a class="btn btn-ghost" href="index.html?page=shop&activityId=${encodeURIComponent(a.id)}&view=backend">🏪 店家後台</a>
            <a class="btn btn-ghost" id="waitlistCountLink" href="admin/waitlist.html?id=${encodeURIComponent(a.id)}">候補 … 人</a>
            <a class="btn btn-ghost" id="visitLogLink" href="admin/visit-log.html?activityId=${encodeURIComponent(a.id)}">閱讀記錄 …</a>
            <button type="button" class="btn btn-ghost" id="pollCreateBtn">🗳️ 發起本活動的調查</button>
            <button type="button" class="btn waitlist-toggle" id="waitlistToggleBtn"></button>
          </div>
        `;
        fab.style.display = "flex"; // 背景驗證完成、確定是管理者，才把 FAB 顯示出來
        document.getElementById("pollCreateBtn").addEventListener("click", ()=>{
          document.getElementById("managerPopover").style.display = "none";
          openPollCreate(a, profile);
        });
        try{
          const { count } = await adminGetWaitlistCount(a.id, userId);
          document.getElementById("waitlistCountLink").textContent = `候補 ${count} 人 →`;
        }catch(e){ console.warn("候補人數載入失敗", e); }
        try{
          const log = await adminGetVisitLog(userId, a.id);
          document.getElementById("visitLogLink").textContent = `閱讀記錄 (${log.length}) →`;
        }catch(e){ console.warn("閱讀記錄筆數載入失敗", e); }

        renderWaitlistToggle(a, userId);
      }catch(e){
        console.warn("管理者狀態載入失敗", e);
      }
    }

    function toggleManagerPopover(){
      const popover = document.getElementById("managerPopover");
      const isOpen = popover.style.display !== "none";
      popover.style.display = isOpen ? "none" : "block";
    }

    function renderWaitlistToggle(a, userId){
      const btn = document.getElementById("waitlistToggleBtn");
      if(!btn) return;
      function paint(){
        btn.textContent = a.waitlistOpen ? "候補：開放中 ⇄" : "候補：已關閉 ⇄";
        btn.classList.toggle("waitlist-toggle-on", a.waitlistOpen);
        btn.classList.toggle("waitlist-toggle-off", !a.waitlistOpen);
      }
      paint();
      btn.addEventListener("click", async ()=>{
        btn.disabled = true;
        const newValue = a.waitlistOpen ? "closed" : "";
        try{
          await adminUpdateActivity({ id: a.id, waitlist_status: newValue }, userId);
          a.waitlistOpen = !a.waitlistOpen;
          paint();
          // 候補開關會影響「加入候補名單」區塊是否顯示，如果報名情形彈窗現在是開著的就重新畫一次
          const modalBody = document.getElementById("rsvpModalBody");
          if(modalBody && document.getElementById("rsvpModal").style.display !== "none"){
            modalBody.innerHTML = joinBlock(a);
            wireJoinButtons(a);
          }
        }catch(e){
          alert("切換失敗：" + e.message);
        }finally{
          btn.disabled = false;
        }
      });
    }

    // 回頁面自動重抓：重打 /api 公開詳情，跟目前畫面不同才重畫
    let currentActivity = null;
    async function refreshActivity(id){
      const a = await getActivityById(id);
      if(!a) return { changed: false, fetchedAt: Date.now() };
      const changed = JSON.stringify(currentActivity) !== JSON.stringify(a);
      return { changed, activity: a, fetchedAt: Date.now() };
    }

    let currentProfile = null;
    // 先把頁面主要內容渲染出來，不等任何額外的 API 呼叫——一般使用者馬上就能看到活動內容跟照片。
    // 個人狀態（已參加/候補中...）在背景抓，抓到才局部更新「報名情形」彈窗（如果剛好開著）；
    // 管理員權限檢查完全排到背景執行（idle 時段），不會拖慢一般使用者的載入體驗。
    function renderActivity(a, profile){
      currentActivity = a;
      currentProfile = profile;
      render(a);

      if(profile){
        // 個人狀態不在首屏抓（點「查看報名情形」才查）；管理員工具列仍排背景
        scheduleIdle(() => loadManagerToolbar(a, profile.userId, profile));
      }
    }


    async function main(){
      // 開啟本頁一律先登入 LINE，取得 userId（候補/參加/進站記錄都需要識別使用者）
      let profile = null;
      try{
        profile = await requireLogin();
      }catch(e){
        console.warn("LINE 登入未完成，部分功能將無法使用", e);
      }

      const id = getRealQueryParams().get("id");
      if(!id){
        document.getElementById("content").innerHTML = `<div class="empty">缺少活動 id</div>`;
        return;
      }
      try{
        const a = await getActivityById(id); // 載入中 content 先顯示 skeleton
        if(!a){
          document.getElementById("content").innerHTML = `<div class="empty">找不到這個活動</div>`;
          return;
        }
        renderActivity(a, profile);

        // 如果是點了別人分享的連結進來（網址帶 refId/refName），記錄下來給「閱讀記錄」頁用
        const params = getRealQueryParams();
        const refUserId = params.get("refId");
        const refDisplayName = params.get("refName");
        recordVisit(a.id, refUserId ? { refUserId, refDisplayName } : null);
        recordShareTokenClick(); // 分享卡 token 點擊記錄（活動詳情綁 token）

        setupAutoRefresh(root, async ()=>{
          const modal = document.getElementById("rsvpModal");
          if(modal && modal.style.display !== "none") return; // 報名彈窗開著不重繪，下次回頁面再查
          const result = await refreshActivity(id);
          if(!result.changed || !result.activity) return;
          const y = window.scrollY;
          renderActivity(result.activity, profile);
          window.scrollTo(0, y);
        });
      }catch(e){
        console.error(e);
        document.getElementById("content").innerHTML = `<div class="empty">活動資料讀取失敗：${e.message || e}</div>`;
      }
    }

    main();

    document.getElementById("rsvpModalClose").addEventListener("click", closeRsvpModal);
    document.getElementById("rsvpModal").addEventListener("click", (e)=>{
      if(e.target.id === "rsvpModal") closeRsvpModal(); // 點背景遮罩也能關閉
    });
    document.getElementById("managerFab").addEventListener("click", toggleManagerPopover);
  },
};
