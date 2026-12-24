/* 頁面：shop（店家火鍋：申請/後台統計佇列/流水號叫號/認領綁定/我的鍋我到了）v194 */
window.PAGES = window.PAGES || {};
window.PAGES["shop"] = {
  title: "店家火鍋",
  style: [
    ".shop-wrap{max-width:640px;margin:0 auto;padding:16px 20px 60px}",
    ".shop-card{background:#fff;border:1.5px solid var(--line);border-radius:14px;padding:14px;margin:12px 0;text-align:left}",
    ".shop-tabs{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}",
    ".shop-tabs button{flex:1;padding:10px 4px;border-radius:10px;border:1.5px solid var(--ink);background:#fff;font-weight:700;cursor:pointer}",
    ".shop-tabs button.on{background:var(--ink);color:#fff}",
    ".shop-row{display:flex;align-items:center;gap:8px;padding:10px 0;border-bottom:1px solid var(--line)}",
    ".shop-row:last-child{border-bottom:none}",
    ".shop-grow{flex:1;min-width:0;line-height:1.45}",
    ".shop-note{color:#777;font-size:.82rem}",
    ".shop-badge{font-size:.72rem;font-weight:700;border-radius:999px;padding:2px 9px;color:#fff;background:#2F7A72;white-space:nowrap}",
    ".shop-badge-ready{background:#06C755}.shop-badge-cancelled{background:#999}.shop-badge-picked{background:#17233D}",
    ".shop-input{width:100%;box-sizing:border-box;padding:11px 12px;border:1.5px solid #ccc;border-radius:10px;font-size:1rem;margin:6px 0 12px;background:#fff}",
    ".shop-table{width:100%;border-collapse:collapse;font-size:.92rem}",
    ".shop-table th,.shop-table td{border:1px solid var(--line);padding:7px;text-align:center}",
    ".shop-table th{background:#F3EFE6}",
    ".shop-code{font-size:2rem;font-weight:900;letter-spacing:.35em;text-align:center;margin:8px 0}",
    ".shop-arrive{width:100%;padding:16px;font-size:1.15rem;font-weight:900;border-radius:14px;border:none;background:#06C755;color:#fff;cursor:pointer}",
    ".shop-arrive:disabled{background:#bbb}",
    ".shop-danger{color:#D8572A;border-color:#D8572A}",
    ".shop-queue-row{flex-direction:column;align-items:stretch;gap:8px}",
    ".shop-queue-head{display:flex;align-items:flex-start;gap:8px}",
    ".shop-queue-btns{display:flex;flex-wrap:wrap;gap:8px}",
    ".shop-queue-btns .btn{flex:1 1 auto;white-space:nowrap}",
    ".shop-order-note{margin-top:6px;padding:7px 10px;border-radius:9px;background:#FFF1E6;border:1.5px solid #D8572A;color:#B23E14;font-weight:800;line-height:1.45}",
  ].join(""),
  html: `<div class="shop-wrap" id="shopContent"><div class="loading">讀取中…</div></div>`,
  mount: function (root, document) {
    const params = getRealQueryParams();
    const activityId = params.get("activityId") || params.get("id");
    let view = params.get("view") || "";
    let profile = null, data = null, queueTab = "pending", applications = null;
    const STATUS = { pending: "待做", making: "製作中", ready: "已完成待領", picked: "已領", cancelled: "已退單" };
    const api = (suffix, opts) => cfApi(`/api/activities/${encodeURIComponent(activityId)}${suffix}`, opts || { auth: true });

    async function shareInvite() {
      try {
        const r = await cfApi(`/api/activities/${encodeURIComponent(activityId)}/shop-invite-card`);
        const ok = await ensureLiff();
        if (!ok || !liff.isApiAvailable("shareTargetPicker")) { copyLink(location.href); return; }
        await liff.shareTargetPicker([{ type: "flex", altText: r.altText, contents: r.flex }]);
      } catch (e) { alert("分享失敗：" + (e.message || e)); }
    }

    function entryLine(e) {
      return `<b>第${e.queueNo}組</b>・<b>${escHtml(e.displayName)}</b>・${escHtml(e.soup || "未選湯底")}／${escHtml(e.meat || "未選肉品")}・${e.qty}份`
        + (e.orderNote ? `<div class="shop-order-note">📝 備註：${escHtml(e.orderNote)}</div>` : "")
        + (e.boundName ? `<div class="shop-note">🔗 已綁定：${escHtml(e.boundName)}（完成通知送他）</div>` : "")
        + (e.commentedAt ? `<div class="shop-note">留言時間：${escHtml(e.commentedAt)}</div>` : "")
        + (e.proxyName ? `<div class="shop-note">授權代領：${escHtml(e.proxyName)}</div>` : "")
        + (e.arrivedAt ? `<div class="shop-note" style="color:#06C755;font-weight:800;">✅ 客人已到店</div>` : "")
        + (e.shopStatus === "picked" ? `<div class="shop-note">領取：${escHtml(e.pickedBy || "")}</div>` : "");
    }

    function applyHtml() {
      const app = data.application;
      if (app && app.status === "approved") return `<div class="shop-card"><p>✅ 你已是核准店家（${escHtml(app.shopName)}・${escHtml(app.role)}）</p>
        <button type="button" class="btn btn-teal" data-view="backend" style="width:100%;">開啟店家後台</button>
        <button type="button" class="btn btn-ghost" id="shopShareBtn" style="width:100%;margin-top:8px;">分享邀請給員工</button></div>`;
      if (app && app.status === "pending") return `<div class="shop-card"><p>⏳ 申請已送出（${escHtml(app.shopName)}・${escHtml(app.name)}・${escHtml(app.role)}），待管理者確認。確認前不能進店家後台。</p>
        <button type="button" class="btn btn-ghost" id="shopShareBtn" style="width:100%;">分享邀請給員工</button></div>`;
      return `<div class="shop-card"><p style="font-weight:800;margin-top:0;">申請店家</p>
        <p class="shop-note">只看這個活動的鍋物統計與出餐佇列，看不到匯款帳號。員工請各自用自己的 LINE 申請，管理者確認後可用。</p>
        <label>店名</label><input class="shop-input" id="shopNameInput" maxlength="50" placeholder="例如：金山溫泉火鍋">
        <label>姓名／稱呼</label><input class="shop-input" id="shopPersonInput" maxlength="50" value="${escHtml(profile.displayName || "")}">
        <label>身分</label><select class="shop-input" id="shopRoleInput"><option>店長</option><option>員工</option></select>
        <button type="button" class="btn btn-teal" id="shopApplyBtn" style="width:100%;">送出申請</button>
        <button type="button" class="btn btn-ghost" id="shopShareBtn" style="width:100%;margin-top:8px;">分享邀請給員工</button>
        <p class="shop-note" id="shopApplyMsg"></p></div>`;
    }

    function backendHtml() {
      if (!data.stats) return `<div class="shop-card"><p>你還不是核准店家，請先申請並等管理者確認。</p></div>` + applyHtml();
      const st = data.stats;
      const soups = [...new Set([...st.soups, ...Object.keys(st.matrix).map((k) => k.split("|")[0])])];
      const meats = [...new Set([...st.meats, ...Object.keys(st.matrix).map((k) => k.split("|")[1])])];
      const table = `<table class="shop-table"><tr><th>湯底＼肉品</th>${meats.map((m) => `<th>${escHtml(m)}</th>`).join("")}<th>小計</th></tr>`
        + soups.map((s) => {
          const cells = meats.map((m) => st.matrix[s + "|" + m] || 0);
          return `<tr><th>${escHtml(s)}</th>${cells.map((c) => `<td>${c || ""}</td>`).join("")}<td><b>${cells.reduce((a, b) => a + b, 0)}</b></td></tr>`;
        }).join("") + `</table>`;
      const tabs = ["pending", "making", "ready", "picked", "cancelled"].map((t) =>
        `<button type="button" data-qtab="${t}" class="${queueTab === t ? "on" : ""}">${STATUS[t]} ${st.byStatus[t] || 0}份</button>`).join("");
      const rows = (data.queue || []).filter((e) => e.shopStatus === queueTab).map((e) => {
        let btns = "";
        if (e.shopStatus === "pending") btns = `<button type="button" class="btn btn-teal" data-shop-status="making" data-id="${e.id}">開始製作</button>`;
        if (e.shopStatus === "making") btns = `<button type="button" class="btn btn-teal" data-shop-status="ready" data-id="${e.id}">完成，請來用餐</button>`;
        if (e.shopStatus === "ready") btns = `<button type="button" class="btn btn-teal" data-pickup="${e.id}">核對領取</button>
          <button type="button" class="btn btn-ghost" data-share-ready="${e.id}">📣 分享叫號卡到群組</button>`;
        if (["pending", "making", "ready"].includes(e.shopStatus))
          btns += ` <button type="button" class="btn btn-ghost shop-danger" data-shop-status="cancelled" data-id="${e.id}">退單</button>`;
        if (e.shopStatus === "cancelled") btns = `<button type="button" class="btn btn-ghost" data-shop-status="pending" data-id="${e.id}">恢復待做</button>`;
        if (data.isManager && !e.bound && ["pending", "making", "ready"].includes(e.shopStatus))
          btns += ` <button type="button" class="btn btn-ghost" data-manager-pickup="${e.id}">管理者現場核對代按領取</button>`;
        return `<div class="shop-row shop-queue-row">
          <div class="shop-queue-head"><div class="shop-grow">${entryLine(e)}${e.bound ? "" : `<div class="shop-note">未綁定（記事本匯入，完成不會推播；可分享叫號卡到群組）</div>`}</div>
          <span class="shop-badge shop-badge-${e.shopStatus}">${STATUS[e.shopStatus]}</span></div>
          <div class="shop-queue-btns">${btns}</div></div>`;
      }).join("");
      return `<div class="shop-card"><p style="font-weight:800;margin-top:0;">🍲 鍋物統計（共 ${st.totalPortions} 份，不含退單）</p>${table}
        <button type="button" class="btn btn-ghost" id="shopShareBtn" style="width:100%;margin-top:10px;">分享邀請給員工</button></div>
        <div class="shop-tabs">${tabs}</div>
        <div class="shop-card">${rows || `<p class="shop-note">這個狀態目前沒有鍋。</p>`}</div>`;
    }

    function claimHtml() {
      const list = data.claimable || [];
      if (!list.length) return "";
      const rows = list.map((e) => `<div class="shop-row" data-claim-row="${escHtml((e.displayName + e.soup + e.meat).toLowerCase())}">
        <div class="shop-grow"><b>第${e.queueNo}組</b>・<b>${escHtml(e.displayName)}</b>・${escHtml(e.soup || "")}／${escHtml(e.meat || "")}・${e.qty}份
        ${e.orderNote ? `<div class="shop-order-note">📝 備註：${escHtml(e.orderNote)}</div>` : ""}
        ${e.commentedAt ? `<div class="shop-note">留言時間：${escHtml(e.commentedAt)}</div>` : ""}</div>
        <button type="button" class="btn btn-teal" data-claim="${e.id}">這是我的，綁定</button></div>`).join("");
      return `<div class="shop-card"><p style="font-weight:800;margin-top:0;">🔗 綁定我的餐點（記事本回報）</p>
        <p class="shop-note">搜尋你的稱呼認領綁定，店家做好會 LINE 通知你；可綁多筆，幫同行一起綁，通知都送到你這裡。</p>
        <input class="shop-input" id="claimSearch" placeholder="輸入稱呼部分字快速找">
        <div id="claimList">${rows}</div></div>`;
    }
    function mineHtml() {
      const mine = data.myEntries.map((e) => `<div class="shop-card">
        <p style="margin-top:0;">${entryLine(e)} ${e.proxyForMe && !e.mine ? `<span class="shop-badge">代領</span>` : ""}</p>
        <p>狀態：<span class="shop-badge shop-badge-${e.shopStatus}">${STATUS[e.shopStatus]}</span></p>
        ${e.shopStatus !== "picked" && e.shopStatus !== "cancelled" ? `
          <div class="shop-note" style="text-align:center;">你的流水號（店家叫號）</div>
          <div class="shop-code">第${e.queueNo}組</div>
          <button type="button" class="shop-arrive" data-arrive="${e.id}" ${e.arrivedAt ? "disabled" : ""}>${e.arrivedAt ? "✅ 已通知店家我到了" : "我到了（到店再按）"}</button>
          ${e.mine ? `<p style="margin:14px 0 4px;font-weight:700;">📝 備註（店家看得到）</p>
            <div style="display:flex;gap:8px;"><input class="shop-input" style="margin:0;" maxlength="100" id="noteInput-${e.id}" placeholder="例如：不要火鍋料" value="${escHtml(e.orderNote || "")}">
            <button type="button" class="btn btn-ghost" data-note="${e.id}">儲存備註</button></div>` : ""}
          ${e.boundUserId ? `<button type="button" class="btn btn-ghost" data-unclaim="${e.id}" style="width:100%;margin-top:8px;">解除綁定</button>` : ""}
          ${e.mine ? `<p style="margin:14px 0 4px;font-weight:700;">請人代領</p>
            <div style="display:flex;gap:8px;"><input class="shop-input" style="margin:0;" list="shopRoster" id="proxyInput-${e.id}" placeholder="輸入代領人稱呼（部分字可搜尋）" value="${escHtml(e.proxyName || "")}">
            <button type="button" class="btn btn-ghost" data-proxy="${e.id}">授權</button></div>` : ""}` : ""}
      </div>`).join("")
        + (data.myEntries.length ? "" : `<div class="shop-card"><p>還沒有你的鍋。記事本回報的請在下面搜尋稱呼認領綁定。</p></div>`)
        + claimHtml()
        + `<datalist id="shopRoster">${data.rosterNames.map((n) => `<option value="${escHtml(n)}">`).join("")}</datalist>`;
    }

    function manageHtml() {
      if (!data.isManager) return `<div class="shop-card"><p>只有管理者可以確認店家申請。</p></div>`;
      const rows = (applications || []).map((a) => `<div class="shop-row">
        <div class="shop-grow"><b>${escHtml(a.shopName)}</b>・${escHtml(a.name)}・${escHtml(a.role)}
          <div class="shop-note">${escHtml(a.createdAt)} 申請・LINE 已驗證・狀態：${escHtml(a.status)}</div></div>
        ${a.status === "pending" ? `<button type="button" class="btn btn-teal" data-decide="approved" data-user="${escHtml(a.userId)}">確認核准</button>
          <button type="button" class="btn btn-ghost shop-danger" data-decide="rejected" data-user="${escHtml(a.userId)}">拒絕</button>`
        : a.status === "approved" ? `<button type="button" class="btn btn-ghost shop-danger" data-decide="revoked" data-user="${escHtml(a.userId)}">撤銷</button>` : ""}
      </div>`).join("");
      return `<div class="shop-card"><p style="font-weight:800;margin-top:0;">店家申請確認</p>
        <button type="button" class="btn btn-teal" id="shopShareBtn" style="width:100%;margin-bottom:10px;">📣 發店家邀請（分享 Flex）</button>
        ${rows || `<p class="shop-note">目前沒有店家申請。</p>`}</div>`;
    }

    function render() {
      if (!view) view = data.isManager ? "manage" : (data.isShop ? "backend" : (data.myEntries.length ? "mine" : "apply"));
      if (view === "share") { shareInvite(); view = data.isShop ? "backend" : "apply"; }
      const tabs = [["mine", "🍲 我的鍋"], ["backend", "🏪 店家後台"], ["apply", "申請店家"]]
        .concat(data.isManager ? [["manage", "✅ 申請確認"]] : [])
        .map(([v, label]) => `<button type="button" data-view="${v}" class="${view === v ? "on" : ""}">${label}</button>`).join("");
      document.getElementById("shopContent").innerHTML = `
        <a href="index.html?page=detail&id=${encodeURIComponent(activityId)}" style="color:var(--teal);font-weight:700;text-decoration:none;">← 回活動詳情</a>
        <p style="font-size:1.25rem;font-weight:800;margin:8px 0 0;">🍲 店家火鍋</p>
        <p class="shop-note">${escHtml(data.activity.title)}${data.poll ? "・" + escHtml(data.poll.title) : "・尚無鍋物調查"}</p>
        <div class="shop-tabs">${tabs}</div>
        ${view === "backend" ? backendHtml() : view === "mine" ? mineHtml() : view === "manage" ? manageHtml() : applyHtml()}`;
      document.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => { view = b.dataset.view; render(); }));
      document.querySelectorAll("[data-qtab]").forEach((b) => b.addEventListener("click", () => { queueTab = b.dataset.qtab; render(); }));
      const shareBtn = document.getElementById("shopShareBtn");
      if (shareBtn) shareBtn.addEventListener("click", shareInvite);
      const applyBtn = document.getElementById("shopApplyBtn");
      if (applyBtn) applyBtn.addEventListener("click", async () => {
        applyBtn.disabled = true;
        try {
          await api("/shop-apply", { method: "POST", auth: true, body: {
            shopName: document.getElementById("shopNameInput").value.trim(),
            name: document.getElementById("shopPersonInput").value.trim(),
            role: document.getElementById("shopRoleInput").value } });
          await reload();
        } catch (e) { document.getElementById("shopApplyMsg").textContent = "申請失敗：" + (e.message || e); applyBtn.disabled = false; }
      });
      document.querySelectorAll("[data-decide]").forEach((b) => b.addEventListener("click", async () => {
        if (!confirm(`確定${b.dataset.decide === "approved" ? "核准" : b.dataset.decide === "revoked" ? "撤銷" : "拒絕"}這位店家申請嗎？`)) return;
        try { await api(`/shop-applications/${encodeURIComponent(b.dataset.user)}/decide`,
          { method: "POST", auth: true, body: { decision: b.dataset.decide } }); await reload(); }
        catch (e) { alert("操作失敗：" + (e.message || e)); }
      }));
      document.querySelectorAll("[data-shop-status]").forEach((b) => b.addEventListener("click", async () => {
        if (b.dataset.shopStatus === "cancelled" && !confirm("確定退單這鍋嗎？統計會扣除，可再恢復。")) return;
        try { await api(`/shop-entries/${b.dataset.id}/status`,
          { method: "POST", auth: true, body: { status: b.dataset.shopStatus } }); await reload(); }
        catch (e) { alert("操作失敗：" + (e.message || e)); }
      }));
      document.querySelectorAll("[data-pickup]").forEach((b) => b.addEventListener("click", async () => {
        const qno = prompt("核對流水號：客人是第幾組？（只填數字）");
        if (!qno) return;
        const nm = prompt("核對稱呼：客人稱呼？（可留空）") || "";
        try { const r = await api(`/shop-entries/${b.dataset.pickup}/pickup`,
          { method: "POST", auth: true, body: { queueNo: Number(qno), name: nm.trim() } });
          alert(`已領取：${r.pickedBy}`); await reload(); }
        catch (e) { alert("領取失敗：" + (e.message || e)); }
      }));
      document.querySelectorAll("[data-manager-pickup]").forEach((b) => b.addEventListener("click", async () => {
        if (!confirm("管理者現場核對代按：確認本人已領取這鍋嗎？")) return;
        try { await api(`/shop-entries/${b.dataset.managerPickup}/pickup`,
          { method: "POST", auth: true, body: { managerProxy: true } }); await reload(); }
        catch (e) { alert("操作失敗：" + (e.message || e)); }
      }));
      document.querySelectorAll("[data-claim]").forEach((b) => b.addEventListener("click", async () => {
        if (!confirm("綁定這筆餐點到你的 LINE？店家做好會通知你。")) return;
        try { const r = await api(`/shop-entries/${b.dataset.claim}/claim`, { method: "POST", auth: true, body: {} });
          alert(`已綁定，你是第${r.queueNo}組`); await reload(); }
        catch (e) { alert("綁定失敗：" + (e.message || e)); }
      }));
      document.querySelectorAll("[data-unclaim]").forEach((b) => b.addEventListener("click", async () => {
        if (!confirm("解除綁定？之後完成通知不會送到你這裡。")) return;
        try { await api(`/shop-entries/${b.dataset.unclaim}/unclaim`, { method: "POST", auth: true, body: {} }); await reload(); }
        catch (e) { alert("失敗：" + (e.message || e)); }
      }));
      document.querySelectorAll("[data-share-ready]").forEach((b) => b.addEventListener("click", async () => {
        try {
          const r = await api(`/shop-entries/${b.dataset.shareReady}/ready-card`, { method: "POST", auth: true, body: {} });
          const ok = await ensureLiff();
          if (!ok || !liff.isApiAvailable("shareTargetPicker")) { alert("目前環境不支援 LINE 分享"); return; }
          await liff.shareTargetPicker([{ type: "flex", altText: r.altText, contents: r.flex }]);
        } catch (e) { alert("分享失敗：" + (e.message || e)); }
      }));
      const claimSearch = document.getElementById("claimSearch");
      if (claimSearch) claimSearch.addEventListener("input", () => {
        const q = claimSearch.value.trim().toLowerCase();
        document.querySelectorAll("[data-claim-row]").forEach((row) => {
          row.style.display = !q || row.dataset.claimRow.includes(q) ? "" : "none";
        });
      });
      document.querySelectorAll("[data-arrive]").forEach((b) => b.addEventListener("click", async () => {
        b.disabled = true;
        try { await api(`/shop-entries/${b.dataset.arrive}/arrive`, { method: "POST", auth: true, body: {} }); await reload(); }
        catch (e) { alert("失敗：" + (e.message || e)); b.disabled = false; }
      }));
      document.querySelectorAll("[data-note]").forEach((b) => b.addEventListener("click", async () => {
        const val = document.getElementById("noteInput-" + b.dataset.note).value.trim();
        b.disabled = true;
        try { await api(`/shop-entries/${b.dataset.note}/note`,
          { method: "POST", auth: true, body: { orderNote: val } });
          alert(val ? `備註已儲存：${val}` : "備註已清除"); await reload(); }
        catch (e) { alert("儲存失敗：" + (e.message || e)); b.disabled = false; }
      }));
      document.querySelectorAll("[data-proxy]").forEach((b) => b.addEventListener("click", async () => {
        const name = document.getElementById("proxyInput-" + b.dataset.proxy).value.trim();
        try { await api(`/shop-entries/${b.dataset.proxy}/proxy`,
          { method: "POST", auth: true, body: { proxyName: name } });
          alert(name ? `已授權 ${name} 代領` : "已取消代領授權"); await reload(); }
        catch (e) { alert("失敗：" + (e.message || e)); }
      }));
    }

    async function reload() {
      data = await api("/shop-home");
      if (data.isManager) {
        try { applications = (await api("/shop-applications")).applications; } catch (e) { applications = []; }
      }
      render();
    }
    (async function main() {
      if (!activityId) { document.getElementById("shopContent").innerHTML = `<div class="empty">缺少活動編號</div>`; return; }
      try { profile = await requireLogin(); }
      catch (e) { document.getElementById("shopContent").innerHTML = `<div class="empty">需要 LINE 登入</div>`; return; }
      try { await reload(); }
      catch (e) { document.getElementById("shopContent").innerHTML = `<div class="empty">讀取失敗：${escHtml(e.message || e)}</div>`; }
    })();
  },
};
