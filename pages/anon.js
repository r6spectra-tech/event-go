/* 頁面：anon（匿名照片牆）?page=anon&id=<activityId>
   24 小時、全遮罩、活動隔離；文字不遮；開遮罩需輸入出生年月日確認成年。
   前台匿名顯示（主題隨機名，每天 00:00 換名，舊貼文不變）。 */
window.PAGES = window.PAGES || {};
window.PAGES["anon"] = {
  title: "匿名照片牆",
  style: [
    ":root{color-scheme:light only}",
    ".an-wrap{max-width:640px;margin:0 auto;padding:16px;color:#17233D;color-scheme:light}",
    ".an-wrap .btn-ghost{background:#fff;color:#17233D;border-color:#17233D}",
    ".an-nav{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px}",
    ".an-card{background:#fff;border:1.5px solid #17233D;border-radius:16px;padding:16px;margin:12px 0;line-height:1.7}",
    ".an-note{background:#fff7e0;color:#17233D;border:1px solid #E7C77A;border-radius:12px;padding:12px;margin:10px 0;font-size:.9rem}",
    ".an-post{background:#fff;border:1px solid #ddd;border-radius:16px;padding:12px;margin:12px 0}",
    ".an-mask{position:relative;aspect-ratio:4/3;border-radius:12px;overflow:hidden;background:#8a8a8a;cursor:pointer;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#fff}",
    ".an-mask img{width:100%;height:100%;object-fit:cover;display:block}",
    ".an-mask i{width:7px;height:7px;border-radius:50%;background:#fff;display:inline-block;margin:3px;animation:anblink 1s infinite alternate}",
    "@keyframes anblink{from{opacity:.2}to{opacity:1}}",
    ".an-row{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0;align-items:center}.an-row .btn{flex:1}",
    ".an-comment{background:#f4f1e8;border-radius:10px;padding:8px 10px;margin:6px 0;font-size:.9rem}",
    "select.an-sel,input.an-in,textarea.an-in{padding:9px 12px;border:1.5px solid #ccc;border-radius:10px;font-size:1rem;background:#fff;color:#17233D;color-scheme:light;width:100%;box-sizing:border-box}",
    ".an-lb{position:fixed;inset:0;width:100vw;height:100vh;height:100dvh;background:#000;z-index:999;overflow:hidden;color:#fff;padding:0;box-sizing:border-box}",
    ".an-lb-close{position:fixed;top:calc(env(safe-area-inset-top,0px) + 10px);left:10px;z-index:3;background:rgba(0,0,0,.55)!important;color:#fff!important;border:1px solid rgba(255,255,255,.65)!important;border-radius:999px;padding:8px 14px}",
    /* 圖片獨立縮放（沿用 photos lightbox）：容器鎖 touch-action，雙指/雙擊/拖曳只動圖片，頁面不跟著放大 */
    ".an-zoom{position:relative;width:100vw;height:100vh;height:100dvh;overflow:hidden;border-radius:0;touch-action:none;background:#000}",
    ".an-lb img.main{position:absolute;left:50%;top:50%;display:block;width:auto;height:auto;max-width:100%;max-height:100%;transform:translate(-50%,-50%);transform-origin:0 0;will-change:transform;user-select:none;-webkit-user-select:none;-webkit-user-drag:none}",
    ".an-lb .btn-ghost{background:#fff;color:#17233D;border-color:#fff}",
    ".an-modal{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:1000;display:flex;align-items:center;justify-content:center;padding:12px;box-sizing:border-box}",
    ".an-modal-box{background:#fff;color:#17233D;border-radius:16px;padding:14px 16px;max-width:420px;width:100%;line-height:1.6;box-sizing:border-box;max-height:calc(100dvh - 24px);overflow-y:auto}",
    /* 上傳預覽限高：直式圖 width:100% 會撐滿整個畫面，把說明欄與上傳鈕推到看不見、
       沒辦法完成上傳；限高 32dvh + contain 讓預覽、文字、宣告、按鈕一頁看完。 */
    ".an-up-preview{display:block;width:auto;max-width:100%;height:auto;max-height:32dvh;object-fit:contain;margin:0 auto;border-radius:12px;background:#f4f1e8}",
    ".an-flag{background:#ffe3e3;border-radius:8px;padding:6px 10px;font-size:.85rem;margin:6px 0}",
    /* 下架/刪除處理中：整篇變灰、不可再點（原按鈕顯示 loading，所以按鈕本身不擋） */
    ".an-post.an-grey{opacity:.45;filter:grayscale(1)}",
    ".an-post.an-grey .an-mask,.an-post.an-grey input,.an-post.an-grey button{pointer-events:none}",
    ".an-post.an-grey button.an-loading{pointer-events:auto}",
    /* 確認狀態：原按鈕變紅底白字「確定？」，再點一次才執行 */
    ".an-confirm{background:#D32F2F!important;color:#fff!important;border-color:#D32F2F!important;font-weight:700}",
    ".an-spin{display:inline-block;width:13px;height:13px;border:2px solid rgba(255,255,255,.4);border-top-color:#fff;border-radius:50%;vertical-align:-2px;margin-right:6px;animation:anspin .7s linear infinite}",
    "@keyframes anspin{to{transform:rotate(360deg)}}",
    /* 上傳懸浮左下角 */
    ".an-fab{position:fixed;left:14px;bottom:calc(env(safe-area-inset-bottom,0px) + 16px);z-index:900;box-shadow:0 4px 16px rgba(0,0,0,.3);border-radius:999px;padding:13px 20px;font-weight:700;cursor:pointer}",
    ".an-wrap{padding-bottom:96px}",
    /* 每 5 張換頁 */
    ".an-pager{display:flex;gap:8px;align-items:center;justify-content:center;margin:16px 0}",
    ".an-pager button{min-width:44px}",
    ".an-pager .an-page-cur{background:#17233D!important;color:#fff!important}",
    /* 管理選單收合放最下面 */
    ".an-mgr{margin-top:20px}",
    ".an-mgr summary{cursor:pointer;font-weight:700;padding:4px 0}",
  ].join(""),
  html: '<div class="an-wrap" id="anRoot">載入匿名照片牆中…</div>',
  mount: function (root, document) {
    const params = getRealQueryParams(); // 經 liff.line.me 進來時 id 可能包在 liff.state 裡
    const activityId = params.get("id") || params.get("activityId") || "";
    const el = () => document.getElementById("anRoot");
    let data = null;
    let pageNo = 1; // 每 5 張換頁
    const PAGE_SIZE = 5;
    // 已檢舉紀錄存本機：檢舉後按鈕變「已檢舉」不可再點，重新整理也不會變回來
    const reportedIds = new Set(JSON.parse(localStorage.getItem("anonReported:" + activityId) || "[]"));
    const revealed = new Set();
    let countdownTimer = null;
    const expiryReloadedIds = new Set();

    // 後端 expiresAt 是台北時間字串（YYYY/MM/DD HH:mm:ss）；也相容 ISO 字串。
    function parseExpiresAt(value) {
      const text = String(value || "").trim();
      const taipei = text.match(/^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})$/);
      if (taipei) {
        return Date.parse(`${taipei[1]}-${taipei[2]}-${taipei[3]}T${taipei[4]}:${taipei[5]}:${taipei[6]}+08:00`);
      }
      return Date.parse(text);
    }

    function formatCountdown(expiresAt) {
      const expiresMs = parseExpiresAt(expiresAt);
      if (!Number.isFinite(expiresMs)) return String(expiresAt || "");
      const remainSeconds = Math.max(0, Math.ceil((expiresMs - Date.now()) / 1000));
      if (remainSeconds > 3600) return `${Math.floor(remainSeconds / 3600)}小時`;
      if (remainSeconds >= 60) return `${Math.floor(remainSeconds / 60)}分鐘`;
      return `00:${String(remainSeconds).padStart(2, "0")}`;
    }

    function updateCountdowns() {
      let hasNewExpired = false;
      el().querySelectorAll("[data-anon-expires]").forEach((node) => {
        const expiresAt = node.getAttribute("data-anon-expires");
        const postId = node.getAttribute("data-anon-post-id");
        node.textContent = `到期清除：${formatCountdown(expiresAt)}`;
        if (parseExpiresAt(expiresAt) <= Date.now() && !expiryReloadedIds.has(postId)) {
          expiryReloadedIds.add(postId);
          hasNewExpired = true;
        }
      });
      if (hasNewExpired) setTimeout(load, 1000);
    }

    function startCountdowns() {
      if (countdownTimer) clearInterval(countdownTimer);
      updateCountdowns();
      countdownTimer = setInterval(updateCountdowns, 1000);
    }

    async function load() {
      try {
        data = await cfApi(`/api/activities/${encodeURIComponent(activityId)}/anon`, { auth: true });
      } catch (e) {
        el().innerHTML = `<p>匿名照片牆載入失敗：${escHtml(e.message)}</p>
          <button class="btn btn-ghost" onclick="history.back()">‹ 返回</button>`;
        return;
      }
      render();
    }

    function declarationHtml() {
      return `<div class="an-card"><h3 style="margin:0 0 8px;">進入匿名照片牆前請先閱讀</h3>
        <p>這裡的照片全部遮罩、<b>24 小時後自動清除</b>，前台以匿名名稱顯示。</p>
        <p>請勿散布色情、暴力、政治、詐騙等不當內容；照片與文字都會送 AI 審核，標記者暫不上牆。</p>
        <p>點開遮罩需輸入出生年月日確認已滿 18 歲，未輸入不可開啟。</p>
        <div class="an-row"><button class="btn btn-teal" id="anAgree">我了解，進入匿名照片牆</button></div></div>`;
    }

    function render() {
      // 同意紀錄放 localStorage：iOS LIFF 選圖時 webview 若重載，sessionStorage 會遺失，
      // 畫面就退回宣告頁（匿名牆首頁），看起來像上傳點完被踢回去。
      const agreed = localStorage.getItem("anonAgreed:" + activityId) === "1";
      let head = `
        <div class="an-nav"><button class="btn btn-ghost" id="anBack">‹ 回活動詳情</button></div>
        <h2 style="margin:4px 0;">🕶️ 匿名照片牆</h2>
        <p style="color:#666;margin:0 0 6px;">${escHtml(data.activityTitle || "")}</p>`;
      // 上傳按鈕懸浮左下角（input 掛 DOM 用 label 觸發，理由同 bindHead 註解）
      const fab = data.enabled ? `<label class="btn btn-teal an-fab" for="anFile">＋ 上傳匿名照片</label>
          <input type="file" id="anFile" accept="image/*" style="display:none;">` : "";
      // 管理選單收合（details 預設不展開，儲存設定後重新 render 也是收合狀態）、放最下面
      const managerHtml = data.isManager ? `<details class="an-card an-mgr"><summary>⚙️ 管理者設定</summary>
          <div style="margin-top:10px;">
          <label><input type="checkbox" id="anEnabled" ${data.enabled ? "checked" : ""}> 開啟本活動匿名照片牆</label>
          <p style="margin:8px 0 4px;">匿名名主題</p>
          <select class="an-sel" id="anTheme">${Object.entries(data.themes || {}).map(([k, v]) =>
            `<option value="${k}" ${data.theme === k ? "selected" : ""}>${escHtml(v)}</option>`).join("")}</select>
          <div class="an-row"><button class="btn btn-teal" id="anSaveSettings">儲存設定</button></div>
          ${data.enabled ? `<div class="an-row">
            <button class="btn btn-ghost" id="anShare">分享匿名牆卡片</button>
            <button class="btn btn-ghost" id="anPush">推播到綁定群組</button></div>
          <p style="color:#888;font-size:.85rem;margin:0;">推播到群組依群組成員人數計算 LINE 訊息額度。</p>` : ""}
          </div></details>` : "";
      if (!data.tableReady) {
        el().innerHTML = head + `<div class="an-note">匿名照片牆尚未啟用，請管理者執行 import-anon SQL。</div>` + managerHtml;
        bindHead(); return;
      }
      if (!data.enabled) {
        el().innerHTML = head + `<div class="an-note">本活動匿名照片牆尚未開啟。</div>` + managerHtml;
        bindHead(); return;
      }
      if (!agreed) {
        el().innerHTML = head + declarationHtml() + managerHtml;
        bindHead();
        document.getElementById("anAgree").addEventListener("click", () => {
          localStorage.setItem("anonAgreed:" + activityId, "1"); render();
        });
        return;
      }
      const allPosts = data.posts || [];
      const totalPages = Math.max(1, Math.ceil(allPosts.length / PAGE_SIZE));
      if (pageNo > totalPages) pageNo = totalPages;
      if (pageNo < 1) pageNo = 1;
      const pagePosts = allPosts.slice((pageNo - 1) * PAGE_SIZE, pageNo * PAGE_SIZE);
      const posts = pagePosts.map((p) => `
        <div class="an-post" data-post="${p.id}">
          <div style="display:flex;justify-content:space-between;gap:8px;">
            <b>${escHtml(p.anonName)}</b> <span style="color:#2F7A72;font-size:.82rem;font-weight:700;">#${escHtml(p.code || "")}</span><span style="color:#888;font-size:.82rem;">${escHtml(p.createdAt)}</span></div>
          ${p.flagged ? '<div class="an-flag">⚠️ AI 標記，暫不上牆（僅你與管理者看得到）</div>' : ""}
          ${p.caption ? `<p style="margin:8px 0;">${escHtml(p.caption)}</p>` : ""}
          <div class="an-mask" data-open="${p.id}">
            ${revealed.has(p.id) && p.thumbUrl
              ? `<img src="${escHtml(p.thumbUrl)}" alt="">`
              : `<span><i></i><i></i><i></i></span><span>點擊顯示</span><span style="font-size:.8rem;">需確認已滿 18 歲</span>`}
          </div>
          <div class="an-row">
            <button class="btn btn-ghost" data-like="${p.id}">${p.myLike ? "❤️" : "🤍"} ${p.likeCount}</button>
            ${reportedIds.has(p.id)
              ? `<button class="btn btn-ghost" disabled>已檢舉</button>`
              : `<button class="btn btn-ghost" data-report="${p.id}" data-code="${escHtml(p.code || "")}">檢舉</button>`}
            ${p.mine ? `<button class="btn btn-ghost" data-del="${p.id}">刪除我的</button>` : ""}
            ${data.isManager && p.flagged ? `<button class="btn btn-teal" data-approve="${p.id}">放行</button>
              <button class="btn" style="background:#D8572A;color:#fff;" data-remove="${p.id}">下架</button>` : ""}
            ${data.isManager && !p.flagged ? `<button class="btn btn-ghost" data-remove="${p.id}">下架</button>` : ""}
          </div>
          <div>${(p.comments || []).map((c) =>
            `<div class="an-comment"><b>${escHtml(c.anonName)}</b>：${escHtml(c.text)}</div>`).join("")}</div>
          <div class="an-row"><input class="an-in" id="anComment-${p.id}" placeholder="匿名留言…" maxlength="200" style="flex:3;">
            <button class="btn btn-teal" data-comment="${p.id}">送出</button></div>
          <p style="color:#aaa;font-size:.78rem;margin:0;" data-anon-expires="${escHtml(p.expiresAt)}" data-anon-post-id="${escHtml(p.id)}">到期清除：${escHtml(formatCountdown(p.expiresAt))}</p>
        </div>`).join("");
      const pager = totalPages > 1 ? `<div class="an-pager">
          <button class="btn btn-ghost" data-page="prev" ${pageNo <= 1 ? "disabled" : ""}>‹ 上一頁</button>
          ${Array.from({ length: totalPages }, (_, i) =>
            `<button class="btn btn-ghost ${i + 1 === pageNo ? "an-page-cur" : ""}" data-page="${i + 1}">${i + 1}</button>`).join("")}
          <button class="btn btn-ghost" data-page="next" ${pageNo >= totalPages ? "disabled" : ""}>下一頁 ›</button>
        </div>` : "";
      el().innerHTML = head + `
        <p>你的匿名名：<b>${escHtml(data.myName || "")}</b>（每天 00:00 換名，舊貼文不變）</p>
        <div class="an-note">照片全遮罩，24 小時後自動清除。文字不遮罩，照片與文字都會送 AI 審核。</div>
        ${posts || '<p style="color:#888;">目前還沒有貼文，來發第一張吧。</p>'}
        ${pager}` + managerHtml + fab;
      bindHead(); bindPosts(); startCountdowns();
      el().querySelectorAll("[data-page]").forEach((b) => b.addEventListener("click", () => {
        const v = b.dataset.page;
        pageNo = v === "prev" ? pageNo - 1 : v === "next" ? pageNo + 1 : Number(v);
        render();
        window.scrollTo(0, 0);
      }));
    }

    function bindHead() {
      const back = document.getElementById("anBack");
      if (back) back.addEventListener("click", () => goPage("detail", { id: activityId }));
      // 選圖 input 直接掛在 DOM 用 label 觸發（不要 detached input + JS click：
      // iOS LIFF 下 detached input 選完圖 change 可能不觸發、webview 還可能重載回首頁）。
      // 開選圖器前記下本頁，webview 若重載 router 會還原回匿名牆。
      const fileInput = document.getElementById("anFile");
      if (fileInput) {
        fileInput.addEventListener("click", () => markPickerPending("anon", activityId));
        fileInput.addEventListener("cancel", clearPickerPending);
        fileInput.addEventListener("change", () => {
          clearPickerPending();
          const file = fileInput.files && fileInput.files[0];
          fileInput.value = ""; // 清掉，下次選同一張也會觸發 change
          if (file) uploadFlow(file);
        });
      }
      const save = document.getElementById("anSaveSettings");
      if (save) save.addEventListener("click", async () => {
        try {
          await cfApi(`/api/activities/${encodeURIComponent(activityId)}/anon/settings`, {
            method: "POST", auth: true,
            body: { enabled: document.getElementById("anEnabled").checked,
                    theme: document.getElementById("anTheme").value } });
          alert("設定已儲存"); load();
        } catch (e) { alert(e.message); }
      });
      const share = document.getElementById("anShare");
      if (share) share.addEventListener("click", async () => {
        try {
          const r = await cfApi(`/api/activities/${encodeURIComponent(activityId)}/anon/share`,
            { method: "POST", auth: true, body: {} });
          const ok = await ensureLiff();
          if (!ok || !liff.isApiAvailable("shareTargetPicker")) { copyLink(
            `https://liff.line.me/${RUNTIME.liffId}/index.html?page=anon&id=${encodeURIComponent(activityId)}`); return; }
          const res = await liff.shareTargetPicker([{ type: "flex", altText: r.altText, contents: r.flex }]);
          if (!res || res.status !== "success") alert("分享未送出（已取消或 LINE 未接受）。");
        } catch (e) { alert(e.message); }
      });
      const push = document.getElementById("anPush");
      if (push) push.addEventListener("click", async () => {
        if (!confirm("推播到綁定群組會依群組成員人數計算 LINE 訊息額度，確定推播？")) return;
        try {
          await cfApi(`/api/activities/${encodeURIComponent(activityId)}/anon/push`,
            { method: "POST", auth: true, body: {} });
          alert("已推播到綁定群組");
        } catch (e) { alert(e.message); }
      });
    }

    /* 下架/刪除/檢舉兩段式：第一次點原按鈕變紅底白字「確定？」，再點一次才執行；
       4 秒沒點自動還原，避免誤觸後一直停在確定狀態。回傳 true 表示這次是確認執行。 */
    function armConfirm(b) {
      if (b.dataset.armed === "1") { b.dataset.armed = ""; return true; }
      b.dataset.armed = "1";
      b.dataset.origText = b.textContent;
      b.textContent = "確定？";
      b.classList.add("an-confirm");
      clearTimeout(b._armTimer);
      b._armTimer = setTimeout(() => {
        if (b.dataset.armed === "1") {
          b.dataset.armed = "";
          b.textContent = b.dataset.origText;
          b.classList.remove("an-confirm");
        }
      }, 4000);
      return false;
    }
    /* 下架/刪除執行中：整篇變灰不可再點，原按鈕跑 loading；失敗還原 */
    function setGreyLoading(b, label) {
      const card = b.closest(".an-post");
      if (card) card.classList.add("an-grey");
      b.disabled = true;
      b.classList.add("an-loading");
      b.innerHTML = `<span class="an-spin"></span>${label}`;
      return card;
    }
    function clearGreyLoading(b, card) {
      if (card) card.classList.remove("an-grey");
      b.disabled = false;
      b.classList.remove("an-loading", "an-confirm");
      b.textContent = b.dataset.origText || b.textContent;
    }

    function bindPosts() {
      el().querySelectorAll("[data-open]").forEach((m) => m.addEventListener("click", () => {
        const p = data.posts.find((x) => x.id === m.dataset.open);
        if (!p) return;
        if (!data.ageVerified) return ageGate(p);
        revealed.add(p.id); openLightbox(p);
      }));
      el().querySelectorAll("[data-like]").forEach((b) => b.addEventListener("click", async () => {
        try { await cfApi(`/api/anon/${b.dataset.like}/like`, { method: "POST", auth: true, body: {} }); load(); }
        catch (e) { alert(e.message); }
      }));
      el().querySelectorAll("[data-comment]").forEach((b) => b.addEventListener("click", async () => {
        const input = document.getElementById("anComment-" + b.dataset.comment);
        const text = input.value.trim(); if (!text) return;
        try { await cfApi(`/api/anon/${b.dataset.comment}/comment`,
          { method: "POST", auth: true, body: { text } }); load(); }
        catch (e) { alert(e.message); }
      }));
      el().querySelectorAll("[data-report]").forEach((b) => b.addEventListener("click", async () => {
        if (!armConfirm(b)) return;
        b.disabled = true;
        b.innerHTML = `<span class="an-spin"></span>檢舉中…`;
        try {
          await cfApi(`/api/anon/${b.dataset.report}/report`, { method: "POST", auth: true, body: {} });
          reportedIds.add(b.dataset.report);
          localStorage.setItem("anonReported:" + activityId, JSON.stringify([...reportedIds]));
          b.classList.remove("an-confirm");
          b.textContent = "已檢舉"; // 維持 disabled，不可再點
        } catch (e) {
          b.disabled = false;
          b.classList.remove("an-confirm");
          b.textContent = b.dataset.origText || "檢舉";
          alert(e.message);
        }
      }));
      el().querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => {
        if (!armConfirm(b)) return;
        const card = setGreyLoading(b, "刪除中…");
        try { await cfApi(`/api/anon/${b.dataset.del}`, { method: "DELETE", auth: true }); load(); }
        catch (e) { clearGreyLoading(b, card); alert(e.message); }
      }));
      el().querySelectorAll("[data-approve]").forEach((b) => b.addEventListener("click", async () => {
        try { await cfApi(`/api/anon/${b.dataset.approve}/moderate`,
          { method: "POST", auth: true, body: { action: "approve" } }); load(); }
        catch (e) { alert(e.message); }
      }));
      el().querySelectorAll("[data-remove]").forEach((b) => b.addEventListener("click", async () => {
        if (!armConfirm(b)) return;
        const card = setGreyLoading(b, "下架中…");
        try { await cfApi(`/api/anon/${b.dataset.remove}/moderate`,
          { method: "POST", auth: true, body: { action: "remove" } }); load(); }
        catch (e) { clearGreyLoading(b, card); alert(e.message); }
      }));
    }

    function ageGate(p) {
      const modal = window.document.createElement("div");
      modal.className = "an-modal";
      modal.innerHTML = `<div class="an-modal-box">
        <h3 style="margin:0 0 8px;">確認成年</h3>
        <p>本照片全遮罩，未滿 18 歲不可觀看。請輸入你的出生年月日確認成年（只確認年齡，不儲存出生日期）。</p>
        <input type="date" class="an-in" id="anBirth">
        <div class="an-row"><button class="btn btn-ghost" id="anAgeCancel">離開</button>
        <button class="btn btn-teal" id="anAgeOk">我已滿 18 歲</button></div></div>`;
      root.appendChild(modal);
      modal.querySelector("#anAgeCancel").addEventListener("click", () => modal.remove());
      modal.querySelector("#anAgeOk").addEventListener("click", async () => {
        const bd = modal.querySelector("#anBirth").value;
        if (!bd) { alert("請輸入出生年月日"); return; }
        try {
          await cfApi(`/api/activities/${encodeURIComponent(activityId)}/anon/age-verify`,
            { method: "POST", auth: true, body: { birthDate: bd } });
          modal.remove(); revealed.add(p.id); await load();
          const fresh = (data.posts || []).find((x) => x.id === p.id);
          if (fresh) openLightbox(fresh);
        } catch (e) { alert(e.message); }
      });
    }

    /* 圖片獨立 pinch zoom / 雙擊放大 / 拖曳平移（沿用 photos lightbox zoom）：
       transform 只套在 img 上，容器 touch-action:none 讓手勢不落到頁面捲動/整頁縮放。 */
    function setupZoom(box, img) {
      let scale = 1, tx = 0, ty = 0;
      let baseW = 0, baseH = 0, baseX = 0, baseY = 0;
      const pointers = new Map();
      let pinchDist = 0, pinchScale = 1, panX = 0, panY = 0, moved = false;
      let lastTap = 0, lastTapX = 0, lastTapY = 0;
      /* 全螢幕舞台：圖片先以 contain 撐滿手機寬或高（不裁切、不受網頁容器 padding 限制），
         之後 pinch/雙擊才在這個全螢幕黑底舞台內自由縮放。 */
      function fit() {
        if (!box.isConnected) return;
        const bw = box.clientWidth, bh = box.clientHeight;
        if (!bw || !bh || !img.naturalWidth || !img.naturalHeight) return;
        const s = Math.min(bw / img.naturalWidth, bh / img.naturalHeight);
        baseW = img.naturalWidth * s; baseH = img.naturalHeight * s;
        baseX = (bw - baseW) / 2; baseY = (bh - baseH) / 2;
        img.style.left = "0px"; img.style.top = "0px";
        img.style.maxWidth = "none"; img.style.maxHeight = "none";
        img.style.width = baseW + "px"; img.style.height = baseH + "px";
        if (scale <= 1) { tx = baseX; ty = baseY; }
        apply();
      }
      function clamp() {
        scale = Math.min(5, Math.max(1, scale));
        if (scale <= 1) { scale = 1; tx = baseX; ty = baseY; return; }
        const bw = box.clientWidth, bh = box.clientHeight;
        const w = baseW * scale, h = baseH * scale;
        tx = w <= bw ? (bw - w) / 2 : Math.min(0, Math.max(bw - w, tx));
        ty = h <= bh ? (bh - h) / 2 : Math.min(0, Math.max(bh - h, ty));
      }
      function apply() {
        clamp();
        img.style.transform = `translate(${tx}px,${ty}px) scale(${scale})`;
        // 未放大時允許上下滑（photos 往下滑看功能區）；放大後鎖定手勢拖曳圖片
        box.style.touchAction = scale > 1 ? "none" : "pan-y";
      }
      function zoomAt(cx, cy, next) {
        next = Math.min(5, Math.max(1, next));
        const r = box.getBoundingClientRect();
        const px = cx - r.left, py = cy - r.top;
        tx = px - (px - tx) * (next / scale);
        ty = py - (py - ty) * (next / scale);
        scale = next;
        apply();
      }
      box.addEventListener("pointerdown", (e) => {
        try { box.setPointerCapture(e.pointerId); } catch (_) {}
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        moved = false;
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()];
          pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
          pinchScale = scale;
        } else if (pointers.size === 1) {
          panX = e.clientX - tx; panY = e.clientY - ty;
        }
      });
      box.addEventListener("pointermove", (e) => {
        if (!pointers.has(e.pointerId)) return;
        const prev = pointers.get(e.pointerId);
        if (Math.abs(e.clientX - prev.x) + Math.abs(e.clientY - prev.y) > 2) moved = true;
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (pinchDist > 0) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, pinchScale * d / pinchDist);
        } else if (pointers.size === 1 && scale > 1) {
          tx = e.clientX - panX; ty = e.clientY - panY;
          apply();
        }
      });
      const endPointer = (e) => {
        const wasSingle = pointers.size === 1;
        pointers.delete(e.pointerId);
        if (pointers.size === 1) {
          const [a] = [...pointers.values()];
          panX = a.x - tx; panY = a.y - ty;
        }
        if (wasSingle && !moved && e.type === "pointerup") {
          const now = Date.now();
          if (now - lastTap < 320 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 40) {
            zoomAt(e.clientX, e.clientY, scale > 1 ? 1 : 2.5);
            lastTap = 0;
          } else {
            lastTap = now; lastTapX = e.clientX; lastTapY = e.clientY;
          }
        }
      };
      box.addEventListener("pointerup", endPointer);
      box.addEventListener("pointercancel", endPointer);
      box.addEventListener("dblclick", (e) => { e.preventDefault(); zoomAt(e.clientX, e.clientY, scale > 1 ? 1 : 2.5); });
      box.addEventListener("wheel", (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        zoomAt(e.clientX, e.clientY, scale * (e.deltaY < 0 ? 1.15 : 0.87));
      }, { passive: false });
      // iOS Safari 的 gesturestart 會觸發整頁縮放，擋下只留圖片縮放
      box.addEventListener("gesturestart", (e) => e.preventDefault());
      box.addEventListener("touchmove", (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
      img.addEventListener("load", fit);
      if (img.complete) fit();
      const view = box.ownerDocument && box.ownerDocument.defaultView;
      if (view) view.addEventListener("resize", fit);
    }

    function openLightbox(p) {
      const lb = window.document.createElement("div");
      lb.className = "an-lb";
      lb.innerHTML = `
        <div class="an-zoom" id="anLbZoom"><img class="main" id="anLbImg" src="${escHtml(p.largeUrl || p.thumbUrl || "")}" alt="" draggable="false"></div>
        <button class="btn an-lb-close" id="anLbClose">✕ 關閉</button>
        `;
      root.appendChild(lb);
      setupZoom(lb.querySelector("#anLbZoom"), lb.querySelector("#anLbImg"));
      window.document.body.style.overflow = "hidden"; // lightbox 開啟時鎖住背景捲動
      lb.querySelector("#anLbClose").addEventListener("click", () => {
        lb.remove(); window.document.body.style.overflow = ""; render();
      });
    }

    /* 沒輸入文字時向後端領隨機標題：同活動同一天所有人不重覆
       （後端句池分配並預留，浮水印與說明文字共用同一句）。 */
    async function allocateRandomCaption() {
      const r = await cfApi(`/api/activities/${encodeURIComponent(activityId)}/anon/random-caption`,
        { method: "POST", auth: true, body: {} });
      if (!r || !r.caption) throw new Error("隨機標題產生失敗，請自己輸入標題");
      return r.caption;
    }
    // 亂數用 crypto（LIFF webview 的 Math.random 曾連續抽到同一角）
    function randInt(n) {
      if (window.crypto && crypto.getRandomValues) {
        const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n;
      }
      return Math.floor(Math.random() * n);
    }
    function nextWatermarkCorners() {
      const pool = [0, 1, 2, 3];
      for (let i = pool.length - 1; i > 0; i--) { const j = randInt(i + 1); const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp; }
      return pool.slice(0, 3);
    }

    /* 浮水印：隨機四個角之一，文字「#編號 標題 by 匿名者 YYYY/MM/DD HH:MM」，不印活動名
       （怕爭議照片扯到活動）。縮圖與大圖用同一個角，壓縮時直接印進 canvas，
       截圖外流也帶著匿名名。 */
    // 隨機編號：與後端同一算法，由上傳前先產生的貼文 UUID 衍生，
    // 浮水印、牆面顯示、檢舉與 TG 通知都是同一個編號。
    function anonPostCode(id) {
      const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
      let h = 2166136261 >>> 0; const str = String(id || "");
      for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
      let code = ""; for (let i = 0; i < 6; i++) code += alphabet[(h >>> (i * 5)) & 31];
      return code;
    }
    function newPostId() {
      if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
      return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = Math.random() * 16 | 0;
        return (c === "x" ? r : (r & 0x3 | 0x8)).toString(16);
      });
    }
    function watermarkParts(caption, code) {
      const t = new Date(Date.now() + 8 * 3600 * 1000);
      const date = t.getUTCFullYear() + "/" + String(t.getUTCMonth() + 1).padStart(2, "0") + "/" + String(t.getUTCDate()).padStart(2, "0");
      const time = String(t.getUTCHours()).padStart(2, "0") + ":" + String(t.getUTCMinutes()).padStart(2, "0");
      const name = (data && data.myName) || "匿名者";
      const title = String(caption || "").trim().replace(/\s+/g, " ");
      return ["#" + code, title ? title + " by " + name : "by " + name, date + " " + time];
    }

    function drawWatermark(ctx, w, h, parts, corners) {
      const boxH = Math.max(50, Math.min(100, Math.round(Math.min(w, h) * 0.12)));
      const fontSize = Math.round(boxH * 0.42);
      ctx.font = "600 " + fontSize + "px sans-serif";
      const pad = Math.round(boxH * 0.28);
      const margin = Math.round(boxH * 0.35);
      parts.forEach(function (text, idx) {
        const corner = corners[idx];
        const maxTextW = w - margin * 2 - pad * 2;
        let shown = text;
        while (shown.length > 4 && ctx.measureText(shown + "…").width > maxTextW) shown = shown.slice(0, -1).trimEnd();
        if (shown !== text) shown += "…";
        const boxW = Math.ceil(ctx.measureText(shown).width) + pad * 2;
        const x = corner % 2 === 0 ? margin : w - margin - boxW;
        const y = corner < 2 ? margin : h - margin - boxH;
        ctx.fillStyle = "rgba(0,0,0,0.45)";
        const r = Math.min(14, boxH / 2);
        ctx.beginPath();
        ctx.moveTo(x + r, y); ctx.arcTo(x + boxW, y, x + boxW, y + boxH, r);
        ctx.arcTo(x + boxW, y + boxH, x, y + boxH, r); ctx.arcTo(x, y + boxH, x, y, r);
        ctx.arcTo(x, y, x + boxW, y, r); ctx.closePath(); ctx.fill();
        ctx.fillStyle = "rgba(255,255,255,0.95)"; ctx.textBaseline = "middle";
        ctx.fillText(shown, x + pad, y + boxH / 2 + 1);
      });
    }

    async function compress(file, maxSide, quality, watermark) {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
      const canvas = window.document.createElement("canvas");
      canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      if (watermark) drawWatermark(ctx, canvas.width, canvas.height, watermark.parts, watermark.corners);
      return new Promise((res) => canvas.toBlob(res, "image/jpeg", quality));
    }

    async function uploadFlow(file) {
        // 先壓縮圖再預覽：直接預覽原圖（尤其 HEIC 大圖）吃記憶體，
        // iOS LIFF webview 可能因此重載，畫面退回匿名牆首頁、選好的圖也消失。
        let thumb = null, previewUrl = "";
        try {
          thumb = await compress(file, 400, 0.7);
          previewUrl = URL.createObjectURL(thumb);
        } catch (e) { previewUrl = URL.createObjectURL(file); }
        const modal = window.document.createElement("div");
        modal.className = "an-modal";
        modal.innerHTML = `<div class="an-modal-box">
          <h3 style="margin:0 0 8px;">上傳匿名照片</h3>
          <img class="an-up-preview" src="${previewUrl}" alt="">
          <p style="margin:8px 0 4px;">說明文字（不遮罩，會送 AI 審核，最多 100 字）</p>
          <textarea class="an-in" id="anCaption" maxlength="100" rows="2" placeholder="想說什麼…（留空由系統隨機產生，今日不重覆）"></textarea>
          <p style="font-size:.85rem;margin:6px 0;">照片全遮罩、24 小時後自動清除，並會印上「#編號 標題 by 你的匿名名 日期 時間」浮水印；沒輸入文字會由系統隨機產生標題（同活動今日不重覆）。請勿散布色情、暴力、政治、詐騙等不當內容，照片與文字都會送 AI 審核。</p>
          <label style="display:flex;gap:8px;align-items:flex-start;">
            <input type="checkbox" id="anDecl" style="width:20px;height:20px;">
            <span>我已閱讀並同意以上宣告</span></label>
          <div class="an-row"><button class="btn btn-ghost" id="anUpCancel">取消</button>
          <button class="btn btn-teal" id="anUpOk" disabled>上傳</button></div>
          <p id="anUpMsg" style="color:#2F7A72;font-weight:700;"></p></div>`;
        root.appendChild(modal);
        const decl = modal.querySelector("#anDecl"), okBtn = modal.querySelector("#anUpOk");
        decl.addEventListener("change", () => { okBtn.disabled = !decl.checked; });
        modal.querySelector("#anUpCancel").addEventListener("click", () => modal.remove());
        okBtn.addEventListener("click", async () => {
          okBtn.disabled = true;
          modal.querySelector("#anUpMsg").textContent = "壓縮上傳中，請勿關閉頁面…";
          try {
            // 沒輸入文字：依主題隨機產生一段，填回欄位讓使用者看得到，
            // 說明文字與浮水印標題用同一句。
            let caption = modal.querySelector("#anCaption").value.trim();
            if (!caption) {
              caption = await allocateRandomCaption();
              modal.querySelector("#anCaption").value = caption;
            }
            // 浮水印含標題，標題確定後才壓：縮圖不用預覽那張，重新壓並印字；
            // 角落每張上傳隨機抽一次，縮圖與大圖同角。
            const postId = newPostId();
            const code = anonPostCode(postId);
            const watermark = { parts: watermarkParts(caption, code), corners: nextWatermarkCorners() };
            thumb = await compress(file, 400, 0.7, watermark);
            const large = await compress(file, 1600, 0.8, watermark);
            const form = new FormData();
            form.append("thumb", thumb, "thumb.jpg");
            form.append("large", large, "large.jpg");
            form.append("caption", caption);
            form.append("postId", postId);
            const id = await getIdToken();
            const res = await fetch(`/api/activities/${encodeURIComponent(activityId)}/anon/upload`, {
              method: "POST",
              headers: id.token ? { Authorization: "Bearer " + id.token }
                : (id.devUserId ? { "X-Dev-User-Id": id.devUserId } : {}),
              body: form });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json.error || "上傳失敗");
            modal.remove(); alert(json.message || "已上傳"); load();
          } catch (e) {
            modal.querySelector("#anUpMsg").textContent = "上傳失敗：" + e.message;
            okBtn.disabled = false;
          }
        });
    }

    load();
  },
};
