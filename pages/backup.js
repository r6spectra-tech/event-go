/* 頁面：backup（照片備份同意 / 查看小飛機）?page=backup&id=<activityId>[&action=optout|view]
   預設同意備份；不同意者群組照片不轉 Telegram。查看小飛機：驗證群組成員後
   請加入 TG bot，bot 傳送一次性群組邀請連結。 */
window.PAGES = window.PAGES || {};
window.PAGES["backup"] = {
  title: "照片備份到小飛機",
  style: [
    ":root{color-scheme:light only}",
    ".bk-wrap{max-width:640px;margin:0 auto;padding:16px;color:#17233D;color-scheme:light}",
    ".bk-card{background:#fff;border:1.5px solid #17233D;border-radius:16px;padding:18px;margin:12px 0;line-height:1.75}",
    ".bk-card h3{margin:0 0 8px}",
    ".bk-note{background:#e7f3f1;border-radius:10px;padding:10px 12px;margin:10px 0}",
    ".bk-warn{background:#fff7e0;border:1px solid #E7C77A;border-radius:10px;padding:10px 12px;margin:10px 0}",
    ".bk-row{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}.bk-row .btn{flex:1}",
    ".bk-status{font-weight:700}",
  ].join(""),
  html: '<div class="bk-wrap" id="bkRoot">載入中…</div>',
  mount: function (root, document) {
    const params = new URLSearchParams(location.search);
    const activityId = params.get("id") || params.get("activityId") || "";
    const action = params.get("action") || "";
    const el = () => document.getElementById("bkRoot");
    let state = null;

    async function load() {
      try {
        state = await cfApi(`/api/activities/${encodeURIComponent(activityId)}/backup-consent${action ? `?action=${encodeURIComponent(action)}` : ""}`, { auth: true });
      } catch (e) {
        el().innerHTML = `<p>載入失敗：${escHtml(e.message)}</p>
          <button class="btn btn-ghost" onclick="history.back()">‹ 返回</button>`;
        return;
      }
      if (action === "optout" && state.consent) { await setConsent(false); return; }
      render();
    }
    async function setConsent(v) {
      try {
        state = await cfApi(`/api/activities/${encodeURIComponent(activityId)}/backup-consent`,
          { method: "POST", auth: true, body: { consent: v } });
      } catch (e) { alert(e.message); }
      render();
    }
    function render() {
      const name = state.displayName || "你";
      el().innerHTML = `
        <button class="btn btn-ghost" id="bkBack">‹ 回活動詳情</button>
        <h2 style="margin:10px 0 4px;">✈️ 照片備份到小飛機</h2>
        <p style="color:#666;margin:0;">${escHtml(state.activityTitle || "")}</p>
        ${!state.tableReady ? '<div class="bk-warn">備份同意功能尚未啟用，請管理者執行 import-backup-consent SQL。</div>' : ""}
        <div class="bk-card">
          <h3>${state.consent ? "目前狀態：同意備份" : "目前狀態：不同意備份"}</h3>
          ${state.consent
            ? `<p>${escHtml(name)}，機器人會將活動群組內的照片自動備份到小飛機（Telegram）相簿。</p>
               <p class="bk-status">${state.explicit ? "已記錄你同意自動備份。" : "預設同意備份。"}</p>`
            : `<p>${escHtml(name)}，已記錄你不同意自動備份活動期間自己發的照片到小飛機上。</p>
               <p>之後你在群組貼的照片不會被轉傳，其他人不受影響。</p>`}
          <div class="bk-note">註：未表態視為同意，可隨時回到這一頁進行變更，變更立即生效。</div>
          <div class="bk-row">
            ${state.consent
              ? '<button class="btn" id="bkOptOut" style="background:#D8572A;color:#fff;">不同意備份</button>'
              : '<button class="btn btn-teal" id="bkOptIn">同意備份到小飛機</button>'}
          </div>
        </div>
        <div class="bk-card">
          <h3>也可以自己傳照片</h3>
          <p>你也可以自己傳送你覺得可以的照片到小飛機，自己挑、自己傳。</p>
          <p>自己傳的畫質會更好；機器人自動備份的照片會經過壓縮，畫質不如自己傳的原圖。</p>
        </div>
        <div class="bk-card">
          <h3>查看小飛機</h3>
          ${state.isGroupMember
            ? `<p>已確認你是活動群組成員。</p>
               <p>請加入小飛機的機器人，將會傳送給你群組的連結。</p>
               <div class="bk-row"><button class="btn btn-teal" id="bkJoinBot">加入小飛機機器人</button></div>
               <p style="color:#888;font-size:.85rem;">機器人會傳送一次性群組邀請連結（24 小時有效、請勿轉傳），加入後在話題裡看照片相簿。</p>`
            : `<p>只有活動群組成員可以取得小飛機群組連結。</p>
               <p style="color:#888;font-size:.85rem;">如果你已在群組內，請先在群組發一則訊息，或點主辦人分享的活動卡片後再回來。</p>`}
        </div>
        <div class="bk-row"><button class="btn btn-ghost" id="bkShare">分享備份說明卡到群組</button></div>`;
      document.getElementById("bkBack").addEventListener("click", () => goPage("detail", { id: activityId }));
      const out = document.getElementById("bkOptOut");
      if (out) out.addEventListener("click", () => setConsent(false));
      const inn = document.getElementById("bkOptIn");
      if (inn) inn.addEventListener("click", () => setConsent(true));
      const join = document.getElementById("bkJoinBot");
      if (join) join.addEventListener("click", async () => {
        join.disabled = true; join.textContent = "產生連結中…";
        try {
          const r = await cfApi(`/api/activities/${encodeURIComponent(activityId)}/tg-invite-code`,
            { method: "POST", auth: true, body: {} });
          location.href = r.botUrl;
        } catch (e) { alert(e.message); join.disabled = false; join.textContent = "加入小飛機機器人"; }
      });
      document.getElementById("bkShare").addEventListener("click", shareConsentFlex);
    }
    async function shareConsentFlex() {
      const ok = await ensureLiff();
      const base = `https://liff.line.me/${RUNTIME.liffId}/index.html?page=backup&id=${encodeURIComponent(activityId)}`;
      if (!ok || !liff.isApiAvailable("shareTargetPicker")) { copyLink(base); return; }
      const txt = (text, o) => Object.assign({ type: "text", text, wrap: true }, o || {});
      const viewBtn = { type: "button", style: "primary", color: "#2F7A72", height: "sm",
        action: { type: "uri", label: "查看小飛機", uri: base + "&action=view" } };
      const page = (title, lines, footerBtns) => ({ type: "bubble",
        body: { type: "box", layout: "vertical", spacing: "sm", contents: [
          txt(title, { weight: "bold", size: "lg" }),
          txt(state.activityTitle || "活動照片", { size: "sm", color: "#888888" }),
          ...lines,
        ] },
        footer: { type: "box", layout: "vertical", spacing: "sm", contents: footerBtns } });
      const carousel = { type: "carousel", contents: [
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
      try {
        const res = await liff.shareTargetPicker([{ type: "flex",
          altText: "照片自動備份到小飛機（Telegram），不同意請點按鈕", contents: carousel }]);
        if (!res || res.status !== "success") alert("分享未送出（已取消或 LINE 未接受），請再試一次。");
      } catch (e) { reportShareError(e); }
    }
    load();
  },
};
