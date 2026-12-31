/* 頁面：photos（活動照片牆）?page=photos&id=<activityId>[&place=][&uploader=][&photo=]
   上傳：挑照片→選地點→逐張公開/不公開→一頁式宣告→上傳中標記人物（30K縮圖+300K大圖，canvas手機端）。
   R2 未綁定 / SQL 未跑時顯示友善提示，不擋其他功能。 */
window.PAGES = window.PAGES || {};
window.PAGES["photos"] = {
  title: "活動照片",
  style: [
    /* 強制淺色：LINE 深色模式下避免 WebView 自動反黑（黑底+深色字看不清） */
    ":root{color-scheme:light only}",
    ".ph-wrap{max-width:640px;margin:0 auto;padding:16px;color:#17233D;color-scheme:light}",
    ".ph-wrap h2,.ph-wrap h3{color:#17233D}",
    ".ph-wrap .btn-ghost{background:#fff;color:#17233D;border-color:#17233D}",
    ".ph-nav{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px}",
    ".ph-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}",
    ".ph-cell{position:relative;aspect-ratio:1;border-radius:10px;overflow:hidden;background:#ddd;cursor:pointer}",
    ".ph-cell img{width:100%;height:100%;object-fit:cover;display:block}",
    ".ph-like{position:absolute;left:4px;bottom:4px;background:rgba(0,0,0,.55);color:#fff;border-radius:999px;padding:1px 8px;font-size:.75rem}",
    ".ph-cached{position:absolute;right:4px;top:4px;background:#2F7A72;color:#fff;border-radius:50%;width:20px;height:20px;text-align:center;font-size:.7rem;line-height:20px}",
    ".ph-cover-badge{position:absolute;left:4px;top:4px;background:#D8572A;color:#fff;border-radius:999px;padding:1px 8px;font-size:.7rem}",
    ".ph-mask{position:absolute;inset:0;background:#8a8a8a;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#fff;font-size:.85rem}",
    ".ph-mask i{width:6px;height:6px;border-radius:50%;background:#fff;display:inline-block;margin:2px;animation:phblink 1s infinite alternate}",
    "@keyframes phblink{from{opacity:.2}to{opacity:1}}",
    ".ph-chips{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0}",
    ".ph-chip{border:1.5px solid #17233D;border-radius:999px;padding:4px 12px;background:#fff;color:#17233D;cursor:pointer;font-size:.85rem}",
    ".ph-chip.on{background:#17233D;color:#fff}",
    ".ph-note{background:#fff7e0;color:#17233D;border:1px solid #E7C77A;border-radius:12px;padding:12px;margin:10px 0;font-size:.9rem}",
    /* lightbox 全屏不透明黑底，背景頁完全不透出；內部按鈕改白底深字確保對比 */
    ".ph-lb{position:fixed;inset:0;width:100vw;height:100vh;height:100dvh;background:#000;z-index:999;overflow:auto;color:#fff;padding:0;box-sizing:border-box;color-scheme:light}",
    ".ph-lb-close{position:fixed;top:calc(env(safe-area-inset-top,0px) + 10px);left:10px;z-index:3;background:rgba(0,0,0,.55)!important;color:#fff!important;border:1px solid rgba(255,255,255,.65)!important;border-radius:999px;padding:8px 14px}",
    ".ph-lb-title{position:absolute;top:calc(env(safe-area-inset-top,0px) + 10px);right:10px;z-index:2;max-width:62vw;background:rgba(0,0,0,.55);color:#fff;border-radius:999px;padding:8px 12px;font-size:.85rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none}",
    ".ph-lb-hint{position:absolute;left:0;right:0;bottom:calc(env(safe-area-inset-bottom,0px) + 10px);z-index:2;margin:0;text-align:center;color:#eee;text-shadow:0 1px 4px #000;pointer-events:none}",
    ".ph-lb-panel{padding:14px;background:#111;color:#fff}",
    ".ph-lb h3{color:#fff}",
    ".ph-lb .btn-ghost{background:#fff;color:#17233D;border-color:#fff}",
    ".ph-lb .ph-chip{background:#fff;color:#17233D;border-color:#fff}",
    /* 圖片獨立縮放：容器鎖 touch-action，雙指/雙擊/拖曳只動圖片，頁面不跟著放大 */
    ".ph-zoom{position:relative;width:100vw;height:100vh;height:100dvh;overflow:hidden;border-radius:0;touch-action:pan-y;background:#000}",
    ".ph-lb img.main{position:absolute;left:50%;top:50%;display:block;width:auto;height:auto;max-width:100%;max-height:100%;transform:translate(-50%,-50%);transform-origin:0 0;will-change:transform;user-select:none;-webkit-user-select:none;-webkit-user-drag:none}",
    ".ph-zoom-hint{font-size:.78rem;color:#bbb;text-align:center;margin:6px 0 0}",
    ".ph-row{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}.ph-row .btn{flex:1}",
    ".ph-comment{background:rgba(255,255,255,.16);color:#fff;border-radius:10px;padding:8px 10px;margin:6px 0;font-size:.9rem}",
    ".ph-up-row{display:flex;gap:10px;align-items:center;background:#fff;color:#17233D;border-radius:12px;padding:8px;margin:8px 0}",
    ".ph-up-row img{width:56px;height:56px;object-fit:cover;border-radius:8px}",
    ".ph-up-row.dup{opacity:.45}",
    "select.ph-sel,input.ph-in{padding:9px 12px;border:1.5px solid #ccc;border-radius:10px;font-size:1rem;background:#fff;color:#17233D;color-scheme:light;width:100%;box-sizing:border-box}",
    ".ph-step{font-size:.82rem;color:#2F7A72;font-weight:700;letter-spacing:.04em;margin:2px 0 8px}",
    ".ph-decl{background:#fff;color:#17233D;border:1.5px solid #17233D;border-radius:16px;padding:18px;margin:12px 0;line-height:1.75}",
    ".ph-decl h3{margin:0 0 10px;font-size:1.15rem}",
    ".ph-decl ul{margin:8px 0;padding-left:22px}",
    ".ph-decl .line-rule{background:#e7f3f1;border-radius:10px;padding:10px 12px;font-weight:700}",
    ".ph-agree{display:flex;gap:10px;align-items:flex-start;background:#fff;border:1.5px solid #ccc;border-radius:12px;padding:14px;margin:12px 0;font-weight:700;cursor:pointer}",
    ".ph-agree input{width:22px;height:22px;flex:none;margin-top:1px}",
    ".ph-tag-chip{display:inline-block;background:#e7f3f1;color:#17233D;border-radius:999px;padding:2px 10px;margin:2px 4px 2px 0;font-size:.82rem}",
    ".ph-tag-chip.pending{background:#fff7e0}",
    ".ph-up-status{font-size:.82rem;color:#2F7A72;font-weight:700}",
    /* 上傳傳輸動畫：雲朵＋上升箭頭＋流動進度條＋轉圈（LIFF WebView 純 CSS 動畫） */
    ".ph-up-prog{background:#fff;color:#17233D;border:1.5px solid #2F7A72;border-radius:14px;padding:12px 14px;margin:10px 0}",
    ".ph-up-prog-top{display:flex;align-items:center;gap:10px}",
    ".ph-up-cloud{flex:none;width:44px;height:44px}",
    ".ph-up-cloud .cloud{fill:#e7f3f1;stroke:#2F7A72;stroke-width:2}",
    ".ph-up-cloud .arrow{fill:none;stroke:#2F7A72;stroke-width:3;stroke-linecap:round;stroke-linejoin:round;animation:phUpArrow 1.1s ease-in-out infinite}",
    "@keyframes phUpArrow{0%,100%{transform:translateY(3px);opacity:.55}50%{transform:translateY(-3px);opacity:1}}",
    ".ph-up-prog.done .arrow{animation:none;transform:none;opacity:1}",
    ".ph-up-prog-txt{flex:1;min-width:0;font-weight:700;font-size:.95rem}",
    ".ph-up-prog-pct{flex:none;font-size:1.35rem;font-weight:800;color:#2F7A72;font-variant-numeric:tabular-nums}",
    ".ph-up-track{height:14px;border-radius:999px;background:#e7f3f1;overflow:hidden;margin-top:10px}",
    ".ph-up-fill{height:100%;width:0%;border-radius:999px;background:repeating-linear-gradient(45deg,#2F7A72 0 12px,#3d968c 12px 24px);background-size:34px 100%;animation:phUpStripe .7s linear infinite;transition:width .25s ease}",
    "@keyframes phUpStripe{from{background-position:0 0}to{background-position:34px 0}}",
    ".ph-up-prog.done .ph-up-fill{animation:none}",
    ".ph-spin{display:inline-block;width:14px;height:14px;border:2.5px solid rgba(47,122,114,.25);border-top-color:#2F7A72;border-radius:50%;vertical-align:-2px;margin-right:6px;animation:phSpin .8s linear infinite}",
    ".ph-spin.light{border-color:rgba(255,255,255,.35);border-top-color:#fff}",
    "@keyframes phSpin{to{transform:rotate(360deg)}}",
    "@media (prefers-reduced-motion:reduce){.ph-up-cloud .arrow,.ph-up-fill,.ph-spin{animation:none}}",
  ].join(""),
  html: '<div class="ph-wrap" id="phRoot">載入活動照片中…</div>',
  mount: function (root, document) {
    const params = getRealQueryParams();
    const activityId = params.get("id") || params.get("activityId") || "";
    let filterPlace = params.get("place") || "";
    let filterUploader = params.get("uploader") || "";
    let filterMode = params.get("mode") || ""; // mentioned | mine
    let data = null, activity = null;
    const blobCache = new Map(); // photoId -> Blob（本機暫存大圖）
    const revealed = new Set();
    const el = () => document.getElementById("phRoot");

    async function load() {
      try {
        activity = await getActivityById(activityId);
        data = await cfApi(`/api/activities/${encodeURIComponent(activityId)}/photos`, { auth: true });
      } catch (e) {
        el().innerHTML = `<p>活動照片載入失敗：${escHtml(e.message)}</p>
          <button class="btn btn-ghost" onclick="history.back()">‹ 返回</button>`;
        return;
      }
      render();
      const pid = params.get("photo");
      if (pid) { const p = data.photos.find((x) => x.id === pid); if (p) openLightbox(p); }
    }

    function places() {
      const map = new Map();
      (data.photos || []).forEach((p) => {
        const k = p.placeName || "未分類";
        map.set(k, (map.get(k) || 0) + 1);
      });
      return [...map.entries()];
    }
    function uploaders() {
      const map = new Map();
      (data.photos || []).forEach((p) => map.set(p.uploaderId, { name: p.uploaderName || "群友", n: (map.get(p.uploaderId)?.n || 0) + 1 }));
      return [...map.entries()];
    }
    function visiblePhotos() {
      return (data.photos || []).filter((p) => {
        if (filterPlace && (p.placeName || "未分類") !== filterPlace) return false;
        if (filterUploader && p.uploaderId !== filterUploader) return false;
        if (filterMode === "mine" && !p.mine) return false;
        if (filterMode === "mentioned" && !(data.me && p.tags.some((t) => t.userId === data.me.userId))) return false;
        return true;
      });
    }

    function render() {
      const photos = visiblePhotos();
      const setupNote = (!data.tableReady || !data.r2Bound)
        ? `<div class="ph-note">📷 照片功能尚未啟用：${!data.tableReady ? "資料表未建立（請管理者執行 import-photos SQL）" : ""}${!data.tableReady && !data.r2Bound ? "；" : ""}${!data.r2Bound ? "R2 儲存未綁定（請管理者在 Cloudflare 後台啟用 R2 並綁定 PHOTOS）" : ""}。</div>` : "";
      el().innerHTML = `
        <div class="ph-nav">
          <button class="btn btn-ghost" id="phBack">‹ 回活動詳情</button>
          ${data.canUpload && data.r2Bound && data.tableReady ? `<label class="btn btn-teal" for="phFile">＋ 上傳照片</label>
          <input type="file" id="phFile" accept="image/*" multiple style="display:none;">` : ""}
        </div>
        <h2 style="margin:4px 0;">活動照片（${(data.photos || []).length}）</h2>
        <p style="color:#666;margin:0 0 6px;">${escHtml(activity ? activity.title : "")}</p>
        ${setupNote}
        ${data.uploadWindow && !data.isManager && data.uploadWindow.state === "before"
          ? `<div class="ph-note">📷 照片上傳尚未開放：可上傳期間 ${escHtml(data.uploadWindow.startDate)} 至 ${escHtml(data.uploadWindow.deadlineDate)} 23:59。</div>` : ""}
        ${data.uploadWindow && !data.isManager && data.uploadWindow.state === "closed"
          ? `<div class="ph-note">📷 照片上傳已截止（截止 ${escHtml(data.uploadWindow.deadlineDate)} 23:59），逾期請聯繫管理者。</div>` : ""}
        ${data.uploadWindow && data.isManager && (data.uploadWindow.state === "before" || data.uploadWindow.state === "closed")
          ? `<div class="ph-note">📷 一般上傳${data.uploadWindow.state === "before" ? "尚未開放" : "已截止"}（${escHtml(data.uploadWindow.startDate)} 至 ${escHtml(data.uploadWindow.deadlineDate)} 23:59），管理者不受限。</div>` : ""}
        ${data.isManager && data.r2Bound ? `<label class="btn btn-ghost btn-block" for="phCoverFile">🖼️ 上傳活動封面照片（管理者）</label>
        <input type="file" id="phCoverFile" accept="image/*" style="display:none;">` : ""}
        <div class="ph-chips">
          <button class="ph-chip ${!filterPlace ? "on" : ""}" data-place="">全部</button>
          ${places().map(([name, n]) => `<button class="ph-chip ${filterPlace === name ? "on" : ""}" data-place="${escHtml(name)}">${escHtml(name)} ${n}</button>`).join("")}
        </div>
        <div class="ph-chips">
          <button class="ph-chip ${!filterMode ? "on" : ""}" data-mode="">全部照片</button>
          <button class="ph-chip ${filterMode === "mentioned" ? "on" : ""}" data-mode="mentioned">＠ 提及我的</button>
          <button class="ph-chip ${filterMode === "mine" ? "on" : ""}" data-mode="mine">我上傳的</button>
        </div>
        <label style="font-size:.85rem;font-weight:700;">上傳者
          <select class="ph-sel" id="phUploaderSel">
            <option value="">全部上傳者</option>
            ${data.me ? `<option value="${escHtml(data.me.userId)}" ${filterUploader === data.me.userId ? "selected" : ""}>我上傳的</option>` : ""}
            ${uploaders().map(([uid, u]) => `<option value="${escHtml(uid)}" ${filterUploader === uid ? "selected" : ""}>${escHtml(u.name)}（${u.n}）</option>`).join("")}
          </select></label>
        <div class="ph-grid" style="margin-top:12px;">
          ${photos.map((p) => `
            <div class="ph-cell" data-photo="${p.id}">
              ${p.masked && !revealed.has(p.id)
                ? `<div class="ph-mask"><span><i></i><i></i><i></i></span>點擊顯示</div>`
                : `<img loading="lazy" src="${p.thumbUrl}" alt="">`}
              ${p.isCover ? '<span class="ph-cover-badge">封面</span>' : ""}
              ${blobCache.has(p.id) ? '<span class="ph-cached" title="大圖已在本機暫存">⬇</span>' : ""}
              <span class="ph-like">♥ ${p.likeCount}</span>
            </div>`).join("") || '<p style="grid-column:1/-1;color:#777;">尚無照片，點「＋ 上傳照片」分享第一張。</p>'}
        </div>
        <div class="ph-row">
          <button class="btn btn-ghost" id="phShareWall">分享照片牆</button>
          <button class="btn btn-ghost" id="phSharePlace">地點集 Flex</button>
          <button class="btn btn-ghost" id="phShareMine">我的最新照片</button>
          <button class="btn btn-ghost" id="phBackup">✈️ 備份到小飛機</button>
          <button class="btn btn-ghost" id="phAnon">🕶️ 匿名照片牆</button>
        </div>
        <div class="ph-row">
          <button class="btn btn-ghost" id="phDownloadPlace">依地點下載</button>
          <button class="btn btn-ghost" id="phDownloadAll">下載全部</button>
        </div>
        <p style="color:#888;font-size:.82rem;">點縮圖放大・愛心數在左下角・右上角 ⬇ 表示大圖已在本機暫存，下載直接存相簿。</p>`;
      document.getElementById("phBack").addEventListener("click", () => goPage("detail", { id: activityId }));
      // 選圖 input 掛 DOM 用 label 觸發＋記待選圖頁面，防 iOS LIFF 選圖重載跳回首頁（同 anon）
      const up = document.getElementById("phFile");
      if (up) {
        up.addEventListener("click", () => markPickerPending("photos", activityId));
        up.addEventListener("cancel", clearPickerPending);
        up.addEventListener("change", () => { clearPickerPending(); openUpload(up); });
      }
      const cov = document.getElementById("phCoverFile");
      if (cov) {
        cov.addEventListener("click", () => markPickerPending("photos", activityId));
        cov.addEventListener("cancel", clearPickerPending);
        cov.addEventListener("change", () => { clearPickerPending(); coverUpload(cov); });
      }
      el().querySelectorAll("[data-place]").forEach((b) => b.addEventListener("click", () => { filterPlace = b.dataset.place; render(); }));
      el().querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => { filterMode = b.dataset.mode; render(); }));
      document.getElementById("phUploaderSel").addEventListener("change", (e) => { filterUploader = e.target.value; render(); });
      el().querySelectorAll("[data-photo]").forEach((c) => c.addEventListener("click", () => {
        const p = data.photos.find((x) => x.id === c.dataset.photo);
        if (p) openLightbox(p);
      }));
      document.getElementById("phShareWall").addEventListener("click", () => shareGrid(data.photos.filter((p) => p.isPublic && !p.masked).slice(0, 9), "活動照片牆"));
      document.getElementById("phSharePlace").addEventListener("click", () => {
        if (!filterPlace) { alert("先點上方地點，再分享地點集 Flex。"); return; }
        const list = data.photos.filter((p) => p.isPublic && !p.masked && (p.placeName || "未分類") === filterPlace)
          .sort((a, b) => (b.isCover - a.isCover)).slice(0, 9);
        shareGrid(list, `${filterPlace}・活動照片`);
      });
      document.getElementById("phShareMine").addEventListener("click", () => {
        const list = data.photos.filter((p) => p.mine && p.isPublic && !p.masked).slice(0, 9);
        shareGrid(list, "我上傳了新的活動照片");
      });
      document.getElementById("phBackup").addEventListener("click", () => goPage("backup", { id: activityId }));
      document.getElementById("phAnon").addEventListener("click", () => goPage("anon", { id: activityId }));
      document.getElementById("phDownloadPlace").addEventListener("click", () => {
        if (!filterPlace) { alert("先點上方地點，再下載該地點全部照片。"); return; }
        downloadZip(visiblePhotos(), `${filterPlace}-photos.zip`);
      });
      document.getElementById("phDownloadAll").addEventListener("click", () => downloadZip(visiblePhotos(), "activity-photos.zip"));
    }

    function photosUrl(extra) {
      return `https://liff.line.me/${RUNTIME.liffId}/index.html?page=photos&id=${encodeURIComponent(activityId)}${extra || ""}`;
    }
    async function shareGrid(list, title) {
      if (!list.length) { alert("沒有可公開的照片可分享（不公開／遮罩照片不進 Flex）。"); return; }
      const ok = await ensureLiff();
      if (!ok || !liff.isApiAvailable("shareTargetPicker")) { copyLink(photosUrl()); return; }
      const rows = [];
      for (let i = 0; i < list.length; i += 3) {
        rows.push({ type: "box", layout: "horizontal", spacing: "xs",
          contents: list.slice(i, i + 3).map((p) => ({ type: "image", url: /^https?:/.test(p.thumbUrl) ? p.thumbUrl : location.origin + p.thumbUrl,
            size: "full", aspectMode: "cover", aspectRatio: "1:1", flex: 1 })) });
      }
      const bubble = { type: "bubble", size: "mega",
        body: { type: "box", layout: "vertical", spacing: "sm", contents: [
          { type: "text", text: flexText(title, "活動照片", 60), weight: "bold", size: "lg", wrap: true },
          { type: "text", text: flexText(activity ? activity.title : "", "", 80), size: "sm", color: "#888888", wrap: true },
          ...rows,
        ] },
        footer: { type: "box", layout: "vertical", contents: [
          { type: "button", style: "primary", color: "#2F7A72",
            action: { type: "uri", label: "查看活動照片", uri: photosUrl() } }] } };
      try {
        const res = await liff.shareTargetPicker([{ type: "flex", altText: title, contents: bubble }]);
        if (!res || res.status !== "success") alert("分享未送出（已取消或 LINE 未接受），請再試一次。");
      } catch (e) { reportShareError(e); }
    }
    async function shareSingle(p) {
      if (!p.isPublic || p.masked) { alert("只有可公開照片可分享單張 Flex。"); return; }
      const ok = await ensureLiff();
      if (!ok || !liff.isApiAvailable("shareTargetPicker")) { copyLink(photosUrl(`&photo=${p.id}`)); return; }
      const stats = [
        p.likeCount ? `♥ ${p.likeCount}` : "",
        p.downloadCount ? `⬇ 下載 ${p.downloadCount}` : "",
        p.commentCount ? `評論 ${p.commentCount}` : "",
      ].filter(Boolean).join("・");
      const bubble = { type: "bubble", size: "mega",
        hero: { type: "image", url: /^https?:/.test(p.largeUrl) ? p.largeUrl : location.origin + p.largeUrl, size: "full", aspectMode: "cover", aspectRatio: "4:3" },
        body: { type: "box", layout: "vertical", spacing: "sm", contents: [
          { type: "text", text: flexText(p.placeName || "活動照片", "活動照片", 60), weight: "bold", size: "lg", wrap: true },
          { type: "text", text: flexText(activity ? activity.title : "", "", 80), size: "sm", color: "#888888", wrap: true },
          { type: "text", text: `提供者：${p.uploaderName || "群友"}`, size: "sm", wrap: true },
          ...(stats ? [{ type: "text", text: stats, size: "sm", color: "#2F7A72", wrap: true }] : []),
        ] },
        footer: { type: "box", layout: "vertical", spacing: "sm", contents: [
          { type: "button", style: "primary", color: "#2F7A72",
            action: { type: "uri", label: "看這張照片", uri: photosUrl(`&photo=${p.id}`) } },
          { type: "button", style: "secondary",
            action: { type: "uri", label: "查看活動照片牆", uri: photosUrl() } }] } };
      try {
        const res = await liff.shareTargetPicker([{ type: "flex", altText: "活動照片", contents: bubble }]);
        if (!res || res.status !== "success") alert("分享未送出（已取消或 LINE 未接受），請再試一次。");
      } catch (e) { reportShareError(e); }
    }

    async function fetchLargeBlob(p) {
      if (blobCache.has(p.id)) return blobCache.get(p.id);
      const res = await fetch(p.largeUrl);
      if (!res.ok) throw new Error("大圖下載失敗");
      const blob = await res.blob();
      blobCache.set(p.id, blob);
      return blob;
    }
    async function downloadOne(p) {
      try {
        const blob = await fetchLargeBlob(p); // 已暫存就不再請求
        cfApi(`/api/photos/${p.id}/download`, { method: "POST", auth: true, body: {} })
          .then((r) => { p.downloadCount = r.downloadCount; }).catch(() => {});
        const file = new File([blob], `photo-${p.id}.jpg`, { type: "image/jpeg" });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file] }); // iOS 分享功能表「儲存影像」存相簿
        } else {
          const a = window.document.createElement("a");
          a.href = URL.createObjectURL(blob); a.download = file.name; a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        }
      } catch (e) { if (e.name !== "AbortError") alert(e.message); }
    }
    // ZIP：store 模式（不壓縮，JPEG 本來就壓過），用暫存圖優先
    async function downloadZip(list, filename) {
      const items = list.filter((p) => !p.masked || revealed.has(p.id)).slice(0, 100);
      if (!items.length) { alert("沒有可下載的照片。"); return; }
      if (!confirm(`下載 ${items.length} 張照片打包 ZIP？`)) return;
      try {
        const files = [];
        for (const p of items) files.push({ name: `${p.placeName || "photo"}-${p.id.slice(0, 8)}.jpg`, blob: await fetchLargeBlob(p) });
        const zip = await makeZip(files);
        const file = new File([zip], filename, { type: "application/zip" });
        if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file] });
        else {
          const a = window.document.createElement("a");
          a.href = URL.createObjectURL(zip); a.download = filename; a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        }
        items.forEach((p) => cfApi(`/api/photos/${p.id}/download`, { method: "POST", auth: true, body: {} }).catch(() => {}));
      } catch (e) { if (e.name !== "AbortError") alert("打包下載失敗：" + e.message); }
    }
    async function makeZip(files) {
      const enc = new TextEncoder(); const chunks = []; const central = []; let offset = 0;
      const crcTable = makeZip.crc || (makeZip.crc = Array.from({ length: 256 }, (_, n) => {
        let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0;
      }));
      const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
      for (const f of files) {
        const data = new Uint8Array(await f.blob.arrayBuffer());
        const name = enc.encode(f.name); const crc = crc32(data);
        const head = new DataView(new ArrayBuffer(30));
        head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true); head.setUint16(6, 0x800, true);
        head.setUint32(14, crc, true); head.setUint32(18, data.length, true); head.setUint32(22, data.length, true);
        head.setUint16(26, name.length, true);
        chunks.push(new Uint8Array(head.buffer), name, data);
        const cen = new DataView(new ArrayBuffer(46));
        cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true);
        cen.setUint16(8, 0x800, true); cen.setUint32(16, crc, true);
        cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
        cen.setUint16(28, name.length, true); cen.setUint32(42, offset, true);
        central.push(new Uint8Array(cen.buffer), name);
        offset += 30 + name.length + data.length;
      }
      const cenSize = central.reduce((n, c) => n + c.length, 0);
      const end = new DataView(new ArrayBuffer(22));
      end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
      end.setUint32(12, cenSize, true); end.setUint32(16, offset, true);
      return new Blob([...chunks, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
    }

    /* 圖片獨立 pinch zoom / 雙擊放大 / 拖曳平移：transform 只套在 img 上，
       容器 touch-action:none 讓手勢不落到頁面捲動/整頁縮放。 */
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
      if (p.masked && !revealed.has(p.id)) {
        const first = !localStorage.getItem("ageConfirmed:" + activityId);
        const msg = first
          ? "本照片經 AI 審核，可能是情色或裸露照片，未滿 18 歲不可觀看。"
          : "本照片有遮罩，確定要顯示嗎？";
        if (!confirm(msg + (first ? "\n按確定表示我已滿 18 歲。" : ""))) return;
        revealed.add(p.id);
        if (first) {
          localStorage.setItem("ageConfirmed:" + activityId, "1");
          cfApi(`/api/photos/${p.id}/age-confirm`, { method: "POST", auth: true, body: {} }).catch(() => {});
        }
      }
      const lb = window.document.createElement("div");
      lb.className = "ph-lb";
      const myComment = data.me ? p.comments.find((c) => c.userId === data.me.userId) : null;
      lb.innerHTML = `
        <div class="ph-zoom" id="lbZoom"><img class="main" id="lbImg" src="${p.largeUrl}" alt="" draggable="false"></div>
        <button class="btn ph-lb-close" id="lbClose">✕ 關閉</button>
        <div class="ph-lb-title">${escHtml(p.placeName || "")}・${escHtml(p.uploaderName || "群友")} 提供</div>
        <p class="ph-zoom-hint ph-lb-hint">雙指自由縮放・雙擊放大／還原・放大後拖曳移動・往下滑看功能</p>
        <div class="ph-lb-panel">
        <div class="ph-row">
          <button class="btn ${p.myLike ? "btn-primary" : "btn-ghost"}" id="lbLike">♥ ${p.likeCount}</button>
          <button class="btn btn-ghost" id="lbDownload">⬇ 下載</button>
          <button class="btn btn-ghost" id="lbShare">分享這張</button>
        </div>
        <p style="font-size:.88rem;">下載 <button class="ph-chip" id="lbDownloads">${p.downloadCount} 次</button>
          ・評論 ${p.commentCount} 條${p.isPublic ? "・可公開" : "・不公開（僅本活動）"}${p.isCover ? "・封面" : ""}</p>
        <div id="lbDownloadList"></div>
        <p style="font-size:.9rem;">照片中：${p.tags.map((t) => escHtml(t.displayName)).join("、") || "尚未標記"}</p>
        <div class="ph-row">
          <select class="ph-sel" id="lbTagSel" style="flex:2;">
            <option value="">＠ 標記群組成員…</option>
            ${(data.members || []).map((m) => `<option value="${escHtml(m.userId)}" data-name="${escHtml(m.displayName)}">${escHtml(m.displayName)}</option>`).join("")}
          </select>
          <button class="btn btn-ghost" id="lbTagBtn">標記</button>
        </div>
        <h3>評論（每人限 1 條）</h3>
        <div>${p.comments.map((c) => `<div class="ph-comment"><b>${escHtml(c.displayName || "群友")}</b>：${escHtml(c.text)}</div>`).join("") || '<p style="color:#bbb;">尚無評論</p>'}</div>
        <div class="ph-row">
          <input class="ph-in" id="lbCommentIn" maxlength="200" placeholder="${myComment ? "修改我的評論…" : "寫評論…"}" value="${myComment ? escHtml(myComment.text) : ""}" style="flex:3;">
          <button class="btn btn-teal" id="lbCommentBtn">${myComment ? "修改" : "送出"}</button>
        </div>
        ${data.isManager ? `<div class="ph-row">
          <select class="ph-sel" id="lbPlaceSel" style="flex:2;">
            ${placeOptions().map((o, i) => `<option value="${i}" ${(o.day || null) === (p.dayNumber || null) && o.name === (p.placeName || "未分類") ? "selected" : ""}>${o.day ? `第 ${o.day} 天・` : ""}${escHtml(o.name)}</option>`).join("")}
          </select>
          <button class="btn btn-ghost" id="lbPlaceBtn">調整地點（管理者）</button>
        </div>` : ""}
        <div class="ph-row">
          ${data.isManager ? `<button class="btn btn-ghost" id="lbCover">${p.isCover ? "取消封面" : "設為地點封面"}</button>` : ""}
          ${p.mine || data.isManager ? `<button class="btn btn-ghost" id="lbPublic">${p.isPublic ? "改不公開" : "改可公開"}</button>
          <button class="btn btn-ghost" id="lbMask">${p.masked ? "解除遮罩" : "上遮罩"}</button>
          <button class="btn btn-ghost" id="lbDelete" style="color:#ff9a8a;">刪除照片</button>` : ""}
          <button class="btn btn-ghost" id="lbReport">檢舉</button>
        </div></div>`;
      root.appendChild(lb);
      setupZoom(lb.querySelector("#lbZoom"), lb.querySelector("#lbImg"));
      window.document.body.style.overflow = "hidden"; // lightbox 開啟時鎖住背景捲動，避免背景頁跟著滑
      fetchLargeBlob(p).catch(() => {}); // 看大圖就先抓到本機暫存
      const close = () => { lb.remove(); window.document.body.style.overflow = ""; render(); };
      lb.querySelector("#lbClose").addEventListener("click", close);
      lb.querySelector("#lbLike").addEventListener("click", async () => {
        try {
          const r = await cfApi(`/api/photos/${p.id}/like`, { method: "POST", auth: true, body: {} });
          p.myLike = r.liked; p.likeCount = r.likeCount;
          lb.querySelector("#lbLike").textContent = `♥ ${p.likeCount}`;
        } catch (e) { alert(e.message); }
      });
      lb.querySelector("#lbDownload").addEventListener("click", () => downloadOne(p));
      lb.querySelector("#lbShare").addEventListener("click", () => shareSingle(p));
      lb.querySelector("#lbDownloads").addEventListener("click", async () => {
        try {
          const r = await cfApi(`/api/photos/${p.id}/downloads`, { auth: true });
          lb.querySelector("#lbDownloadList").innerHTML = r.downloads.map((d) =>
            `<div class="ph-comment">${escHtml(d.displayName)}・${d.inGroup == null ? "未知" : d.inGroup ? "群組內" : "群組外"}・${escHtml(d.createdAt)}</div>`).join("") || "尚無下載記錄";
        } catch (e) { alert(e.message); }
      });
      lb.querySelector("#lbTagBtn").addEventListener("click", async () => {
        const sel = lb.querySelector("#lbTagSel");
        if (!sel.value) { alert("先選要標記的成員（系統已綁定者）。"); return; }
        try {
          await cfApi(`/api/photos/${p.id}/tags`, { method: "POST", auth: true,
            body: { userId: sel.value, displayName: sel.selectedOptions[0].dataset.name } });
          alert("已標記。"); close(); load();
        } catch (e) { alert(e.message); }
      });
      lb.querySelector("#lbCommentBtn").addEventListener("click", async () => {
        const text = lb.querySelector("#lbCommentIn").value.trim();
        if (!text) return;
        try {
          await cfApi(`/api/photos/${p.id}/comment`, { method: "POST", auth: true, body: { text } });
          close(); load();
        } catch (e) { alert(e.message); }
      });
      const patch = async (body) => {
        try { await cfApi(`/api/photos/${p.id}`, { method: "PATCH", auth: true, body }); close(); load(); }
        catch (e) { alert(e.message); }
      };
      const placeBtn = lb.querySelector("#lbPlaceBtn");
      if (placeBtn) placeBtn.addEventListener("click", () => {
        const o = placeOptions()[Number(lb.querySelector("#lbPlaceSel").value) || 0];
        if (!o) return;
        if ((o.day || null) === (p.dayNumber || null) && o.name === (p.placeName || "未分類")) { alert("地點未變更。"); return; }
        patch({ placeName: o.name, dayNumber: o.day || null });
      });
      const coverBtn = lb.querySelector("#lbCover");
      if (coverBtn) coverBtn.addEventListener("click", () => patch({ isCover: !p.isCover }));
      const pubBtn = lb.querySelector("#lbPublic");
      if (pubBtn) pubBtn.addEventListener("click", () => patch({ isPublic: !p.isPublic }));
      const maskBtn = lb.querySelector("#lbMask");
      if (maskBtn) maskBtn.addEventListener("click", () => patch({ masked: !p.masked }));
      const delBtn = lb.querySelector("#lbDelete");
      if (delBtn) delBtn.addEventListener("click", async () => {
        if (!confirm("確定刪除這張照片？")) return;
        try { await cfApi(`/api/photos/${p.id}`, { method: "DELETE", auth: true, body: {} }); close(); load(); }
        catch (e) { alert(e.message); }
      });
      lb.querySelector("#lbReport").addEventListener("click", async () => {
        if (!confirm("檢舉這張照片給管理者？")) return;
        try {
          await cfApi(`/api/photos/${p.id}/report`, { method: "POST", auth: true, body: {} });
          alert("已檢舉，管理者會處理。");
        } catch (e) { alert(e.message); }
      });
    }

    // ---------- 上傳 ----------
    function placeOptions() {
      const opts = [{ day: null, name: "未分類" }];
      const days = activity && activity.days > 0 ? activity.days : 1;
      for (let d = 1; d <= days; d++) {
        dayItems(activity, d).forEach((it) => { if (it.name) opts.push({ day: d, name: it.name, time: it.time || "", skipped: Boolean(it.skipped) }); });
      }
      return opts;
    }
    /* 預設地點：依現在時間（台北）找行程中時間最近的地點，再往前一個（拍完才上傳，
       如 11:19 最近是彌陀漁港，預選其上一個漯底山）；最近的是第一個地點時就預選它。
       有寫時間的項目用該時間；沒寫時間的在前後有時間項目之間均分插值，
       首尾沒時間的往外推 1 小時/項，整天都沒時間則 09:00 起均分到 18:00。
       無活動日期或無行程地點時回 0（未分類）。 */
    function defaultPlaceIdx(opts) {
      const m = activity && String(activity.eventDate || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (!m || opts.length < 2) return 0;
      const base = Date.UTC(+m[1], +m[2] - 1, +m[3]);
      const parts = {};
      new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit",
        day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
        .formatToParts(new Date()).forEach((p) => { parts[p.type] = +p.value; });
      const now = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
      const mins = (t) => { const x = String(t || "").match(/(\d{1,2})[:：](\d{2})/); return x ? +x[1] * 60 + +x[2] : null; };
      let nearest = 0, nearestDiff = Infinity;
      const byDay = new Map();
      opts.forEach((o, i) => { if (o.day) { if (!byDay.has(o.day)) byDay.set(o.day, []); byDay.get(o.day).push(i); } });
      byDay.forEach((idxs, day) => {
        const est = idxs.map((i) => mins(opts[i].time));
        if (est.every((v) => v == null)) {
          idxs.forEach((_, k) => { est[k] = 9 * 60 + (idxs.length > 1 ? (9 * 60 * k) / (idxs.length - 1) : 0); });
        } else {
          for (let k = 0; k < est.length; k++) {
            if (est[k] != null) continue;
            let p = k - 1; while (p >= 0 && est[p] == null) p--;
            let n = k + 1; while (n < est.length && est[n] == null) n++;
            if (p >= 0 && n < est.length) est[k] = est[p] + ((est[n] - est[p]) * (k - p)) / (n - p);
            else if (p >= 0) est[k] = est[p] + 60 * (k - p);
            else est[k] = est[n] - 60 * (n - k);
          }
        }
        idxs.forEach((i, k) => {
          if (opts[i].skipped) return; // 跳過的站不當預設地點（下拉仍可手選）
          const at = base + (day - 1) * 86400000 + est[k] * 60000;
          if (Math.abs(at - now) < nearestDiff) { nearestDiff = Math.abs(at - now); nearest = i; }
        });
      });
      let prev = nearest - 1;
      while (prev > 0 && opts[prev].skipped) prev--;
      return prev > 0 ? prev : nearest; // opts[0] 是未分類，第一個地點沒有上一個就用它
    }
    async function compress(file, maxSide, quality) {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
      const canvas = window.document.createElement("canvas");
      canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
      canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
      return new Promise((res) => canvas.toBlob(res, "image/jpeg", quality));
    }
    async function sha256(blob) {
      const buf = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
      return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
    }
    async function authHeaders() {
      const id = await getIdToken();
      const h = {};
      if (id.token) h.Authorization = "Bearer " + id.token;
      else if (id.devUserId) h["X-Dev-User-Id"] = id.devUserId;
      return h;
    }
    /* XHR 上傳（fetch 拿不到上傳進度）：onProgress(0~1) 回報實際傳輸比例。 */
    async function uploadForm(url, form, onProgress) {
      const headers = await authHeaders();
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", url);
        Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));
        xhr.upload.addEventListener("progress", (e) => {
          if (e.lengthComputable && e.total > 0 && onProgress) onProgress(e.loaded / e.total);
        });
        xhr.addEventListener("load", () => {
          let json = {};
          try { json = JSON.parse(xhr.responseText || "{}"); } catch (_) {}
          if (xhr.status >= 200 && xhr.status < 300) resolve(json);
          else reject(new Error(json.error || `上傳失敗（${xhr.status}）`));
        });
        xhr.addEventListener("error", () => reject(new Error("網路連線失敗，請檢查網路後重新上傳")));
        xhr.addEventListener("timeout", () => reject(new Error("上傳逾時，請檢查網路後重新上傳")));
        xhr.timeout = 120000;
        xhr.send(form);
      });
    }
    async function openUpload(input) {
      const files = [...input.files].slice(0, 50);
      input.value = "";
      if (!files.length) return;
      const items = [];
      for (const f of files) {
        const thumb = await compress(f, 400, 0.7); // 約30K
        const hash = await sha256(thumb);
        const dup = (data.photos || []).some((p) => p.hash === hash);
        items.push({ file: f, thumb, hash, dup, isPublic: false, url: URL.createObjectURL(thumb) });
      }
      renderUploadForm(items);
    }
    function renderUploadForm(items, placeIdx) {
      const opts = placeOptions();
      const autoIdx = placeIdx == null ? defaultPlaceIdx(opts) : null;
      const selIdx = Math.min(Math.max(placeIdx == null ? autoIdx : placeIdx, 0), opts.length - 1);
      el().innerHTML = `
        <div class="ph-nav"><button class="btn btn-ghost" id="upBack">‹ 返回照片牆</button></div>
        <p class="ph-step">上傳步驟 1 / 3・選地點與公開權限</p>
        <h2>上傳照片（${items.length} 張）</h2>
        <label style="font-size:.85rem;font-weight:700;">選地點（一批同地點）
          <select class="ph-sel" id="upPlace">
            ${opts.map((o, i) => `<option value="${i}" ${i === selIdx ? "selected" : ""}>${o.day ? `第 ${o.day} 天・` : ""}${escHtml(o.name)}</option>`).join("")}
          </select></label>
        ${autoIdx > 0 ? `<p style="font-size:.82rem;color:#2F7A72;margin:4px 0 0;">已依現在時間預選最近地點的再上一個行程地點，可再改。</p>` : ""}
        <p style="font-size:.88rem;color:#555;">逐張選公開權限：可公開可能被做成照片牆活動照片卡片、分享到活動群組以外；不公開僅限本活動使用，外部不開放，做照片牆時也不列出可選擇。</p>
        <div class="ph-row">
          <button class="btn btn-ghost" id="upAllPrivate">全部不公開</button>
          <button class="btn btn-ghost" id="upAllPublic">全部可公開</button>
        </div>
        <div id="upList">${items.map((it, i) => `
          <div class="ph-up-row ${it.dup ? "dup" : ""}">
            <img src="${it.url}" alt="">
            <div style="flex:1;">${it.dup ? "已上傳過（重複，不可送出）" : `照片 ${i + 1}`}
              <div>
                <label><input type="radio" name="pub${i}" value="0" ${it.isPublic ? "" : "checked"} ${it.dup ? "disabled" : ""}> 不公開</label>
                <label style="margin-left:12px;"><input type="radio" name="pub${i}" value="1" ${it.isPublic ? "checked" : ""} ${it.dup ? "disabled" : ""}> 可公開</label>
              </div>
            </div>
          </div>`).join("")}</div>
        <button class="btn btn-teal btn-block" id="upNext">下一步：照片內容宣告</button>
        <p id="upMsg" style="font-size:.9rem;"></p>`;
      window.scrollTo(0, 0);
      document.getElementById("upBack").addEventListener("click", render);
      const setAll = (v) => items.forEach((it, i) => {
        if (!it.dup) el().querySelector(`input[name="pub${i}"][value="${v}"]`).checked = true;
      });
      document.getElementById("upAllPrivate").addEventListener("click", () => setAll(0));
      document.getElementById("upAllPublic").addEventListener("click", () => setAll(1));
      document.getElementById("upNext").addEventListener("click", () => {
        const idx = Number(document.getElementById("upPlace").value) || 0;
        items.forEach((it, i) => {
          const sel = el().querySelector(`input[name="pub${i}"]:checked`);
          it.isPublic = !!(sel && sel.value === "1");
        });
        if (!items.some((it) => !it.dup)) {
          document.getElementById("upMsg").textContent = "這批照片都已上傳過，沒有可上傳的照片。";
          return;
        }
        renderDeclaration(items, opts[idx] || opts[0], idx);
      });
    }
    /* 一頁式免責聲明：整頁呈現（非彈窗），勾選同意後才開始上傳。 */
    function renderDeclaration(items, place, placeIdx) {
      const sendable = items.filter((it) => !it.dup);
      const pubN = sendable.filter((it) => it.isPublic).length;
      el().innerHTML = `
        <div class="ph-nav"><button class="btn btn-ghost" id="declBack">‹ 回上一步</button></div>
        <p class="ph-step">上傳步驟 2 / 3・照片內容宣告</p>
        <h2>照片內容宣告</h2>
        <p style="color:#555;">地點：${place.day ? `第 ${place.day} 天・` : ""}${escHtml(place.name)}・共 ${sendable.length} 張（可公開 ${pubN} 張／不公開 ${sendable.length - pubN} 張）${items.length > sendable.length ? `・重複略過 ${items.length - sendable.length} 張` : ""}</p>
        <div class="ph-decl">
          <h3>我宣告本次上傳的照片：</h3>
          <ul>
            <li>不含情色、裸露或性暗示內容；</li>
            <li>不含未成年人的不當影像；</li>
            <li>不含暴力血腥或其他違法內容；</li>
            <li>不侵害他人權利，且已取得入鏡者同意。</li>
          </ul>
          <p>違規照片管理者可不經通知刪除，法律責任由上傳者自負。</p>
          <p class="line-rule">本系統建置於 LINE 平台上，請大家遵守 LINE 的使用規定。</p>
          <p style="margin-bottom:0;">同意後開始上傳；上傳進行中可先標記照片中的人物，也可事後再進行標記作業。</p>
        </div>
        <label class="ph-agree"><input type="checkbox" id="declAgree">
          <span>我已閱讀並同意以上宣告</span></label>
        <button class="btn btn-teal btn-block" id="declSubmit" disabled style="opacity:.45;">同意並開始上傳</button>`;
      window.scrollTo(0, 0);
      document.getElementById("declBack").addEventListener("click", () => renderUploadForm(items, placeIdx));
      const agree = document.getElementById("declAgree");
      const submit = document.getElementById("declSubmit");
      agree.addEventListener("change", () => {
        submit.disabled = !agree.checked;
        submit.style.opacity = agree.checked ? "1" : ".45";
      });
      submit.addEventListener("click", () => {
        if (!agree.checked) return;
        startUploadWithTagging(items, place);
      });
    }
    /* 上傳中標記人物：每張照片有標記欄位；照片還沒上傳完先排隊，
       拿到 photoId 後自動套用；已上傳完成則立即標記。 */
    function startUploadWithTagging(items, place) {
      const members = data.members || [];
      items.forEach((it) => {
        it.photoId = null; it.pendingTags = it.pendingTags || []; it.appliedTags = it.appliedTags || [];
      });
      el().innerHTML = `
        <p class="ph-step">上傳步驟 3 / 3・上傳中標記人物</p>
        <h2 id="upTitle">上傳中…</h2>
        <p id="upMsg" style="font-size:.92rem;">現在還在上傳，你可以先做照片標記人物，完成上傳後會提示你，也可事後再進行標記作業。請勿關閉頁面。</p>
        <div class="ph-up-prog" id="upProg" role="progressbar" aria-label="上傳進度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
          <div class="ph-up-prog-top">
            <svg class="ph-up-cloud" viewBox="0 0 48 48" aria-hidden="true"><path class="cloud" d="M14 38h20a8 8 0 0 0 1.6-15.8A12 12 0 0 0 12.4 25 7.5 7.5 0 0 0 14 38z"/><path class="arrow" d="M24 34V20M17.5 26.5 24 20l6.5 6.5"/></svg>
            <div class="ph-up-prog-txt" id="upProgText">準備上傳…</div>
            <div class="ph-up-prog-pct" id="upProgPct">0%</div>
          </div>
          <div class="ph-up-track"><div class="ph-up-fill" id="upProgFill"></div></div>
        </div>
        <div id="upTagList">${items.map((it, i) => `
          <div class="ph-up-row ${it.dup ? "dup" : ""}" style="align-items:flex-start;">
            <img src="${it.url}" alt="">
            <div style="flex:1;min-width:0;">
              <div>照片 ${i + 1}・${it.isPublic ? "可公開" : "不公開"}
                <span class="ph-up-status" id="upStatus${i}">${it.dup ? "已上傳過，略過" : "等待上傳"}</span></div>
              ${it.dup ? "" : `
              <div class="ph-row" style="margin:6px 0;">
                <select class="ph-sel" id="upTagSel${i}" style="flex:2;" ${members.length ? "" : "disabled"}>
                  <option value="">＠ 標記照片中的人物…</option>
                  ${members.map((m) => `<option value="${escHtml(m.userId)}" data-name="${escHtml(m.displayName)}">${escHtml(m.displayName)}</option>`).join("")}
                </select>
                <button class="btn btn-ghost" id="upTagBtn${i}" ${members.length ? "" : "disabled"}>標記</button>
              </div>
              ${members.length ? "" : '<p style="font-size:.82rem;color:#888;margin:4px 0;">尚無已綁定成員可標記，可事後再標記。</p>'}
              <div id="upTags${i}"></div>
              <p id="upTagMsg${i}" style="font-size:.82rem;color:#b33;margin:2px 0;"></p>`}
            </div>
          </div>`).join("")}</div>
        <button class="btn btn-teal btn-block" id="upDone" disabled style="opacity:.45;"><span class="ph-spin light"></span><span id="upDoneText">上傳中，請稍候…</span></button>`;
      window.scrollTo(0, 0);
      const renderTags = (it, i) => {
        const box = document.getElementById("upTags" + i);
        if (!box) return;
        box.innerHTML =
          it.appliedTags.map((t) => `<span class="ph-tag-chip">＠${escHtml(t.displayName)}</span>`).join("") +
          it.pendingTags.map((t) => `<span class="ph-tag-chip pending">＠${escHtml(t.displayName)}（待套用）</span>`).join("");
      };
      const applyTag = async (it, i, tag) => {
        await cfApi(`/api/photos/${it.photoId}/tags`, { method: "POST", auth: true,
          body: { userId: tag.userId, displayName: tag.displayName } });
        it.appliedTags.push(tag);
      };
      items.forEach((it, i) => {
        if (it.dup) return;
        renderTags(it, i);
        document.getElementById("upTagBtn" + i).addEventListener("click", async () => {
          const sel = document.getElementById("upTagSel" + i);
          const msgEl = document.getElementById("upTagMsg" + i);
          if (!sel.value) { msgEl.textContent = "先選要標記的成員（系統已綁定者）。"; return; }
          const tag = { userId: sel.value, displayName: sel.selectedOptions[0].dataset.name };
          if (it.appliedTags.some((t) => t.userId === tag.userId) ||
              it.pendingTags.some((t) => t.userId === tag.userId)) {
            msgEl.textContent = "這位成員已標記在這張照片。"; return;
          }
          msgEl.textContent = "";
          sel.value = "";
          if (!it.photoId) { // 還在上傳：先排隊，完成後自動套用
            it.pendingTags.push(tag); renderTags(it, i); return;
          }
          try { await applyTag(it, i, tag); renderTags(it, i); }
          catch (e) { msgEl.textContent = "標記失敗：" + e.message; }
        });
      });
      (async () => {
        const msg = document.getElementById("upMsg");
        let ok = 0, flagged = 0, finished = 0; const failed = [];
        const queue = items.map((it, i) => ({ it, i })).filter((x) => !x.it.dup);
        /* 整批進度：已完成張數＋目前這張實際傳輸比例，再除以總張數。 */
        const setProgress = (frac, label) => {
          const pct = queue.length ? Math.min(100, Math.round(((finished + Math.max(0, Math.min(1, frac))) / queue.length) * 100)) : 100;
          const fill = document.getElementById("upProgFill");
          const pctEl = document.getElementById("upProgPct");
          const txtEl = document.getElementById("upProgText");
          const bar = document.getElementById("upProg");
          const doneTxt = document.getElementById("upDoneText");
          if (fill) fill.style.width = pct + "%";
          if (pctEl) pctEl.textContent = pct + "%";
          if (bar) bar.setAttribute("aria-valuenow", String(pct));
          if (label && txtEl) txtEl.textContent = label;
          if (doneTxt) doneTxt.textContent = `上傳中 ${finished} / ${queue.length} 張（${pct}%），請稍候…`;
        };
        setProgress(0, `準備上傳 ${queue.length} 張…`);
        for (const { it, i } of queue) {
          const status = document.getElementById("upStatus" + i);
          try {
            status.innerHTML = '<span class="ph-spin"></span>壓縮中…';
            setProgress(0, `壓縮照片 ${i + 1}（已完成 ${finished} / ${queue.length} 張）…`);
            const large = await compress(it.file, 1600, 0.8); // 約300K
            const form = new FormData();
            form.append("thumb", it.thumb, "thumb.jpg");
            form.append("large", large, "large.jpg");
            form.append("hash", it.hash);
            form.append("placeName", place.name);
            if (place.day) form.append("dayNumber", String(place.day));
            form.append("isPublic", it.isPublic ? "1" : "0");
            form.append("displayName", data.me ? data.me.displayName : "");
            status.innerHTML = '<span class="ph-spin"></span>傳輸中… 0%';
            const json = await uploadForm(`/api/activities/${encodeURIComponent(activityId)}/photos/upload`, form, (frac) => {
              const p = Math.round(frac * 100);
              status.innerHTML = `<span class="ph-spin"></span>傳輸中… ${p}%`;
              setProgress(frac, `傳輸照片 ${i + 1}… ${p}%（已完成 ${finished} / ${queue.length} 張）`);
            });
            ok++; if (json.aiFlagged) flagged++;
            it.photoId = json.photo && json.photo.id;
            status.textContent = json.aiFlagged ? "已上傳（AI 標記，強制遮罩）" : "已上傳 ✓";
            // 套用上傳中先選好的標記
            if (it.photoId && it.pendingTags.length) {
              const pending = it.pendingTags.splice(0);
              for (const tag of pending) {
                try { await applyTag(it, i, tag); }
                catch (e) {
                  document.getElementById("upTagMsg" + i).textContent = "標記套用失敗，可事後在單張照片再標記：" + e.message;
                }
              }
              renderTags(it, i);
            }
            finished++;
            setProgress(0, `已完成 ${finished} / ${queue.length} 張${finished < queue.length ? "，接著下一張…" : ""}`);
            msg.textContent = `上傳中…已完成 ${ok} / ${queue.length} 張，你可以繼續標記人物，請勿關閉頁面。`;
          } catch (e) {
            failed.push(e.message);
            finished++;
            setProgress(0, `已完成 ${finished} / ${queue.length} 張（失敗 ${failed.length} 張）`);
            status.textContent = "上傳失敗 ✗";
            if (it.pendingTags.length) {
              document.getElementById("upTagMsg" + i).textContent = "照片上傳失敗，標記未套用；可事後重新上傳再標記。";
            }
          }
        }
        setProgress(0, failed.length ? `傳輸結束：成功 ${ok} 張、失敗 ${failed.length} 張` : `全部 ${ok} 張上傳完成 ✓`);
        const progCard = document.getElementById("upProg");
        if (progCard) progCard.classList.add("done");
        document.getElementById("upTitle").textContent = "上傳完成";
        msg.textContent = `上傳完成 ${ok} 張${flagged ? `，其中 ${flagged} 張被 AI 標記已強制上遮罩，點擊後才可見` : ""}${failed.length ? `；失敗 ${failed.length} 張：${failed[0]}` : ""}。還可以繼續在上方標記人物，標記完再回照片牆。`;
        const done = document.getElementById("upDone");
        done.disabled = false; done.style.opacity = "1"; done.textContent = "完成，回照片牆";
        done.addEventListener("click", load);
      })();
    }
    async function coverUpload(input) {
      const f = input.files[0]; input.value = ""; if (!f) return;
      try {
        const img = await compress(f, 1600, 0.8);
        const form = new FormData(); form.append("image", img, "cover.jpg");
        const res = await fetch(`/api/activities/${encodeURIComponent(activityId)}/cover-upload`,
          { method: "POST", headers: await authHeaders(), body: form });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || "封面上傳失敗");
        alert("活動封面已更新。");
      } catch (e) { alert(e.message); }
    }

    if (!activityId) { el().innerHTML = "缺少活動編號。"; return; }
    load();
  },
};
