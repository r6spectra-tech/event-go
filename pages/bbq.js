/* 頁面：bbq（烤肉組隊）?page=bbq&activityId=xx[&teamId=yy]
   自由參加：點「我要組隊」開隊當隊長，其他人點「加入」，上限預設 10 人、隊長可調至 12 人。
   直接加入不用批准、隊長可踢人、+N 同行者整組綁定（後端原子檢查容量）。 */
window.PAGES = window.PAGES || {};
window.PAGES["bbq"] = {
  title: "分組",
  style: [
    ".bbq-wrap{max-width:640px;margin:0 auto;padding:0 0 110px}",
    ".bbq-hd{background:#16283f;color:#fff;padding:20px 18px 14px;border-radius:0 0 18px 18px}",
    ".bbq-hd h1{font-size:1.35rem;margin:0}.bbq-hd p{font-size:.85rem;opacity:.85;margin:4px 0 0}",
    ".bbq-stats{display:flex;gap:10px;margin-top:12px}",
    ".bbq-stat{flex:1;background:rgba(255,255,255,.13);border-radius:12px;padding:8px;text-align:center}",
    ".bbq-stat b{font-size:1.15rem;display:block}.bbq-stat span{font-size:.7rem;opacity:.85}",
    ".bbq-body{padding:14px}",
    ".bbq-search{width:100%;box-sizing:border-box;background:#fff;border:1.5px solid #ddd3bd;border-radius:999px;padding:11px 16px;font-size:.95rem}",
    ".bbq-chips{display:flex;gap:8px;margin:12px 0;flex-wrap:wrap}",
    ".bbq-chip{padding:7px 16px;border-radius:999px;background:#fff;border:1.5px solid #ddd3bd;font-size:.85rem;color:#5a5142;cursor:pointer}",
    ".bbq-chip.on{background:#16283f;color:#fff;border-color:#16283f}",
    ".bbq-card{background:#fff;border-radius:16px;padding:14px;margin-bottom:11px;border:1.5px solid #eee4cd;cursor:pointer}",
    ".bbq-card.mine{border:2.5px solid #2b6cb0;background:#f2f8ff}",
    ".bbq-card.full{opacity:.55;background:#f1eee6}",
    ".bbq-row{display:flex;justify-content:space-between;align-items:center;gap:8px}",
    ".bbq-tname{font-size:1.05rem;font-weight:700}",
    ".bbq-cap{font-size:.8rem;color:#8a7f63;margin-top:2px}",
    ".bbq-badge{font-size:.72rem;padding:3px 9px;border-radius:999px;background:#fff3d6;color:#9a6b00;font-weight:700;white-space:nowrap}",
    ".bbq-badge.blue{background:#dbeafe;color:#1d4ed8}.bbq-badge.grey{background:#e5e0d2;color:#777}",
    ".bbq-bar{height:8px;background:#efe7d2;border-radius:99px;margin:10px 0 8px;overflow:hidden}",
    ".bbq-bar i{display:block;height:100%;background:linear-gradient(90deg,#f59e0b,#ef6c2a);border-radius:99px}",
    ".bbq-avatars{display:flex;align-items:center}",
    ".bbq-av{width:30px;height:30px;border-radius:50%;background:#fde8c8;color:#8a5a12;font-size:.75rem;font-weight:700;display:flex;align-items:center;justify-content:center;border:2px solid #fff;margin-left:-7px}",
    ".bbq-av:first-child{margin-left:0}.bbq-av.more{background:#e8e2d4;color:#776}",
    ".bbq-join{background:#ef6c2a;color:#fff;border:0;border-radius:999px;padding:9px 20px;font-size:.95rem;font-weight:700;cursor:pointer}",
    ".bbq-join:disabled{background:#c9c2ae}",
    ".bbq-note{font-size:.8rem;color:#9a8f74;text-align:center;margin:6px 0}",
    ".bbq-cta{position:fixed;left:14px;right:14px;bottom:calc(14px + env(safe-area-inset-bottom));max-width:612px;margin:0 auto;background:#16283f;color:#fff;border:0;border-radius:999px;padding:16px;text-align:center;font-size:1.05rem;font-weight:700;box-shadow:0 6px 18px rgba(22,40,63,.35);cursor:pointer;z-index:30}",
    ".bbq-cta:disabled{opacity:.5}",
    ".bbq-label{font-size:.85rem;font-weight:700;color:#5a5142;display:block;margin:16px 0 7px}",
    ".bbq-input{width:100%;box-sizing:border-box;background:#fff;border:1.5px solid #ddd3bd;border-radius:13px;padding:13px;font-size:1rem}",
    ".bbq-stepper{display:flex;align-items:center;gap:14px;background:#fff;border:1.5px solid #ddd3bd;border-radius:13px;padding:10px 14px}",
    ".bbq-stepper button{width:36px;height:36px;border-radius:50%;border:1.5px solid #ddd3bd;background:#faf6ec;font-size:1.15rem;cursor:pointer}",
    ".bbq-stepper b{font-size:1.1rem;flex:1;text-align:center}",
    ".bbq-toggle{display:flex;justify-content:space-between;align-items:center;background:#fff;border:1.5px solid #ddd3bd;border-radius:13px;padding:14px;cursor:pointer}",
    ".bbq-sw{width:52px;height:30px;border-radius:99px;background:#c9c2ae;position:relative;flex:0 0 auto}",
    ".bbq-sw.on{background:#2f9e44}.bbq-sw i{position:absolute;left:3px;top:3px;width:24px;height:24px;background:#fff;border-radius:50%;transition:left .15s}",
    ".bbq-sw.on i{left:25px}",
    ".bbq-tagrow{display:flex;gap:8px;flex-wrap:wrap}",
    ".bbq-tag{padding:8px 14px;border-radius:999px;background:#fff;border:1.5px solid #ddd3bd;font-size:.85rem;cursor:pointer}",
    ".bbq-tag.on{background:#fff3d6;border-color:#f59e0b;color:#9a6b00;font-weight:700}",
    ".bbq-member{display:flex;align-items:center;gap:11px;padding:10px 2px;border-bottom:1px solid #f0e8d4}",
    ".bbq-member .nm{flex:1;font-size:.95rem;min-width:0}",
    ".bbq-kick{font-size:.78rem;color:#b3541e;border:1.5px solid #f0c9ae;padding:5px 12px;border-radius:999px;background:#fff;cursor:pointer}",
    ".bbq-alert{background:#fff7e0;border:1.5px dashed #f0c46a;border-radius:13px;padding:12px 14px;font-size:.85rem;color:#7a5a00;margin:12px 0;line-height:1.55}",
    ".bbq-btnrow{display:flex;gap:10px;margin-top:14px;flex-wrap:wrap}",
    ".bbq-btn{flex:1;text-align:center;padding:13px;border-radius:999px;font-size:.95rem;font-weight:700;border:1.5px solid #ddd3bd;background:#fff;color:#5a5142;cursor:pointer;min-width:120px}",
    ".bbq-btn.primary{background:#ef6c2a;color:#fff;border-color:#ef6c2a}",
    ".bbq-btn.dark{background:#16283f;color:#fff;border-color:#16283f}",
    ".bbq-btn:disabled{opacity:.45}",
    ".bbq-small{font-size:.8rem;color:#8a7f63;line-height:1.6}",
    ".bbq-back{display:inline-block;margin:10px 14px 0;color:var(--teal);font-weight:700;text-decoration:none;cursor:pointer}",
    ".bbq-msg{font-size:.88rem;color:#b3541e;margin:10px 0;min-height:1em}",
    ".bbq-merge{background:#f2f8ff;border:1.5px solid #bcd6f5;border-radius:16px;padding:14px;margin-bottom:11px}",
    ".bbq-cand{display:flex;align-items:center;gap:11px;width:100%;text-align:left;background:#fff;border:1.5px solid #eee4cd;border-radius:13px;padding:11px 13px;margin-bottom:8px;cursor:pointer;font-size:.95rem}",
    ".bbq-cand.on{border:2.5px solid #2b6cb0;background:#f2f8ff}.bbq-cand:disabled{opacity:.45;cursor:default}",
    ".bbq-cand .src{margin-left:auto;font-size:.72rem;color:#8a7f63;white-space:nowrap}",
  ].join(""),
  html: `<div class="bbq-wrap" id="bbqContent"><div class="loading" style="padding:30px;text-align:center;">讀取分組中…</div></div>`,
  mount: function (root, document) {
    const params = getRealQueryParams();
    const activityId = params.get("activityId");
    let view = params.get("teamId") ? "detail" : "list";
    let detailTeamId = params.get("teamId");
    let profile = null, activity = null, data = null;
    let filter = "all", keyword = "";
    const TAGS = ["自備飲料", "素食友善", "不吃牛", "海鮮", "親子", "喝酒"];
    const el = () => document.getElementById("bbqContent");
    const initial = (name) => escHtml(String(name || "?").trim().slice(0, 1) || "?");

    async function reload() {
      data = await fetchBbqTeams(activityId);
      render();
    }
    async function act(fn) {
      try { data = await fn(); render(); }
      catch (e) { alert(e.message || String(e)); try { await reload(); } catch {} }
    }
    function teamById(id) { return (data.teams || []).find((t) => t.id === id); }
    function myTeam() { return data.myTeamId ? teamById(data.myTeamId) : null; }

    function header(title, sub) {
      return `<div class="bbq-hd"><h1>${title}</h1><p>${sub}</p>
        <div class="bbq-stats">
          <div class="bbq-stat"><b>${data.totalPeople}</b><span>已組隊人數</span></div>
          <div class="bbq-stat"><b>${data.teamCount}</b><span>隊伍</span></div>
          <div class="bbq-stat"><b>12</b><span>每隊上限（隊長決定）</span></div>
        </div></div>`;
    }
    function teamCard(t) {
      const full = t.remaining <= 0;
      const closed = !t.isOpen || t.locked || data.locked;
      const avatars = t.members.slice(0, 4).map((m) =>
        `<span class="bbq-av">${initial(m.displayName)}</span>`).join("")
        + (t.members.length > 4 ? `<span class="bbq-av more">+${t.total - 4}</span>` : "");
      const badge = t.isMine ? `<span class="bbq-badge blue">你在這隊</span>`
        : full ? `<span class="bbq-badge grey">已滿</span>`
        : closed ? `<span class="bbq-badge grey">停止招募</span>`
        : t.remaining <= 2 ? `<span class="bbq-badge">快滿</span>` : "";
      const joinBtn = t.isMine
        ? `<b style="color:#b3541e">${t.total}/${t.capacity}・剩 ${t.remaining} 位</b>`
        : `<button type="button" class="bbq-join" data-join="${t.id}" ${full || closed ? "disabled" : ""}>${full ? "已滿" : closed ? "停止招募" : `加入・剩${t.remaining}`}</button>`;
      return `<div class="bbq-card${t.isMine ? " mine" : ""}${full || closed ? " full" : ""}" data-team="${t.id}">
        <div class="bbq-row"><div><div class="bbq-tname">${t.seq ? `第 ${t.seq} 組・` : ""}${escHtml(t.name)}</div>
        <div class="bbq-cap">隊長 ${escHtml(t.captainName)}${t.isCaptain ? "（你）" : ""}${t.isProxyCreated ? "・管理者代建" : ""}${isBbq() && t.tags.length ? "・" + t.tags.map(escHtml).join("・") : ""}${t.note ? "・" + escHtml(t.note) : ""}</div></div>${badge}</div>
        <div class="bbq-bar"><i style="width:${Math.min(100, t.total / t.capacity * 100)}%"></i></div>
        <div class="bbq-row"><div class="bbq-avatars">${avatars}</div>${joinBtn}</div></div>`;
    }
    const gname = () => (data && data.groupName) || "烤肉";
    const isBbq = () => gname() === "烤肉";
    function renderSetup() {
      el().innerHTML = header("👥 分組設定", "設定名稱後才開放分組組隊，例如填「烤肉」就開放「烤肉分組」")
        + `<div class="bbq-body">
          <label class="bbq-label">分組名稱</label>
          <input class="bbq-input" id="groupNameInput" maxlength="20" placeholder="例如：烤肉" value="${escHtml(data.groupName || "")}">
          <div class="bbq-btnrow"><button type="button" class="bbq-btn primary" id="groupSaveBtn">儲存並開放分組</button>
          ${data.groupName ? '<button type="button" class="bbq-btn" id="groupCloseBtn">關閉分組</button>' : ""}</div>
          <p class="bbq-small">關閉後一般成員看不到分組卡，隊伍資料保留，重新開放後還在。</p></div>`;
      document.getElementById("groupSaveBtn").addEventListener("click", async () => {
        const name = document.getElementById("groupNameInput").value.trim();
        if (!name) { alert("請先填分組名稱"); return; }
        await act(() => bbqApi(activityId, "/settings", "POST", { groupName: name, enabled: true }));
      });
      const closeBtn = document.getElementById("groupCloseBtn");
      if (closeBtn) closeBtn.addEventListener("click", async () => {
        if (!confirm("關閉分組？一般成員將看不到，隊伍資料保留。")) return;
        await act(() => bbqApi(activityId, "/settings", "POST", { groupName: data.groupName, enabled: false }));
      });
    }
    function renderList() {
      if (!data.groupEnabled) {
        if (data.isManager) { renderSetup(); return; }
        el().innerHTML = `<div class="empty" style="padding:30px;">此活動尚未開放分組</div>`; return;
      }
      let teams = data.teams || [];
      if (filter === "open") teams = teams.filter((t) => t.remaining > 0 && t.isOpen && !t.locked);
      if (filter === "almost") teams = teams.filter((t) => t.remaining > 0 && t.remaining <= 2 && t.isOpen && !t.locked);
      if (filter === "mine") teams = teams.filter((t) => t.isMine);
      if (keyword) {
        const k = keyword.toLowerCase();
        teams = teams.filter((t) => t.name.toLowerCase().includes(k) || t.captainName.toLowerCase().includes(k));
      }
      const mine = myTeam();
      el().innerHTML = header(`🔥 ${escHtml(gname())}分組`, "自由參加，自己組隊或加入；不參加不用回覆")
        + `<div class="bbq-body">
          ${data.locked ? `<div class="bbq-alert">🔒 組隊已鎖定，不能再組隊／加入／換隊${data.isManager ? "（管理者可解鎖）" : ""}。</div>` : ""}
          <input class="bbq-search" id="bbqSearch" type="search" placeholder="🔍 搜尋隊長或隊名" value="${escHtml(keyword)}">
          <div class="bbq-chips">${[["all", "全部"], ["open", "未滿"], ["almost", "快滿"], ["mine", "我的隊"]]
            .map(([v, label]) => `<button type="button" class="bbq-chip${filter === v ? " on" : ""}" data-filter="${v}">${label}</button>`).join("")}</div>
          ${teams.map(teamCard).join("") || `<p class="bbq-note">目前沒有符合的隊伍${mine ? "" : "，點下方「我要組隊」開第一隊"}。</p>`}
          <p class="bbq-note">未滿的隊排前面・沒組隊的人不會被列名單</p>
          ${data.isManager ? managerHtml() : ""}
        </div>
        <button type="button" class="bbq-cta" id="bbqCreateBtn" ${data.locked && !data.isManager ? "disabled" : ""}>${mine ? "你已在「" + escHtml(mine.name) + "」・點看隊伍" : "＋ 我要組隊"}</button>`;
      wireList();
    }
    function managerHtml() {
      const small = (data.teams || []).filter((t) => t.total <= 5);
      const mergeRows = small.map((src) => {
        const target = (data.teams || []).find((t) => t.id !== src.id && t.total + src.total <= t.capacity);
        if (!target) return "";
        return `<div class="bbq-merge"><b>${escHtml(src.name)}（${src.total}人）＋ ${escHtml(target.name)}（${target.total}人）</b>
          <p class="bbq-small">合併後 ${src.total + target.total}/${target.capacity}，${escHtml(src.name)} 全員併入 ${escHtml(target.name)}。</p>
          <div class="bbq-btnrow"><button type="button" class="bbq-btn dark" data-merge="${src.id}|${target.id}">合併這兩隊</button></div></div>`;
      }).join("");
      return `<h2 style="font-size:1rem;margin:18px 0 9px;">🛠 組隊管理（管理者）</h2>
        ${mergeRows || `<p class="bbq-small">沒有可合併的小隊建議。</p>`}
        <div class="bbq-btnrow">
          <button type="button" class="bbq-btn primary" id="bbqProxyBtn">＋ 代建隊伍</button>
          <button type="button" class="bbq-btn" id="bbqExportBtn">複製名單</button>
          <button type="button" class="bbq-btn" id="bbqExcelBtn">⬇ 匯出 Excel</button>
          <button type="button" class="bbq-btn" id="bbqPdfBtn">⬇ 匯出 PDF</button>
          <button type="button" class="bbq-btn" id="bbqGroupSettingBtn">⚙ 分組設定</button>
          <button type="button" class="bbq-btn dark" id="bbqAdminLockBtn">${data.locked ? "🔓 解鎖組隊" : "🔒 鎖定組隊"}</button>
        </div>
        <p class="bbq-small">鎖定後不能再組隊／加入／退出／換隊，只有管理者能調整。沒組隊的人不列名單。</p>`;
    }
    function wireList() {
      const search = document.getElementById("bbqSearch");
      search.addEventListener("input", () => { keyword = search.value.trim(); renderListKeepFocus(); });
      document.querySelectorAll("[data-filter]").forEach((b) =>
        b.addEventListener("click", () => { filter = b.dataset.filter; renderList(); }));
      document.querySelectorAll("[data-team]").forEach((card) =>
        card.addEventListener("click", (e) => {
          if (e.target.closest("[data-join]")) return;
          view = "detail"; detailTeamId = card.dataset.team; render();
        }));
      document.querySelectorAll("[data-join]").forEach((b) =>
        b.addEventListener("click", () => { view = "detail"; detailTeamId = b.dataset.join; render(); }));
      document.getElementById("bbqCreateBtn").addEventListener("click", () => {
        const mine = myTeam();
        if (mine) { view = "detail"; detailTeamId = mine.id; render(); }
        else { view = "create"; render(); }
      });
      const proxyBtn = document.getElementById("bbqProxyBtn");
      if (proxyBtn) proxyBtn.addEventListener("click", () => { view = "proxyCreate"; render(); });
      const gsBtn = document.getElementById("bbqGroupSettingBtn");
      if (gsBtn) gsBtn.addEventListener("click", () => renderSetup());
      const lockBtn = document.getElementById("bbqAdminLockBtn");
      if (lockBtn) lockBtn.addEventListener("click", () => {
        if (!confirm(data.locked ? "解鎖組隊？" : "鎖定組隊？鎖定後不能再組隊／加入／退出／換隊。")) return;
        act(() => bbqApi(activityId, "/admin-lock", "POST", { locked: !data.locked }));
      });
      const exportBtn = document.getElementById("bbqExportBtn");
      if (exportBtn) exportBtn.addEventListener("click", async () => {
        const text = (data.teams || []).map((t) =>
          `【${t.seq ? `第 ${t.seq} 組・` : ""}${t.name}】${t.total}/${t.capacity} 隊長:${t.captainName}\n`
          + t.members.map((m) => `- ${m.displayName}${m.qty > 1 ? ` +${m.qty - 1}${m.companionNote ? `(${m.companionNote})` : ""}` : ""}${isBbq() && m.isGrill ? " 🔥烤手" : ""}`).join("\n")
        ).join("\n\n") || "尚無隊伍";
        try { await navigator.clipboard.writeText(text); alert("名單已複製"); }
        catch { prompt("請手動複製名單：", text); }
      });
      const fetchExport = async () => bbqApi(activityId, "/export", "GET");
      const excelBtn = document.getElementById("bbqExcelBtn");
      if (excelBtn) excelBtn.addEventListener("click", async () => {
        excelBtn.disabled = true;
        try {
          const exp = await fetchExport();
          const blob = bbqXlsxBlob(exp);
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url; a.download = bbqExportFilename(exp, "xlsx");
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 4000);
        } catch (e) { alert("匯出 Excel 失敗：" + (e.message || e)); }
        excelBtn.disabled = false;
      });
      const pdfBtn = document.getElementById("bbqPdfBtn");
      if (pdfBtn) pdfBtn.addEventListener("click", async () => {
        pdfBtn.disabled = true;
        try {
          const exp = await fetchExport();
          const html = bbqPrintHtml(exp);
          const win = window.open("", "_blank");
          if (win) {
            win.document.open(); win.document.write(html); win.document.close();
            setTimeout(() => { try { win.focus(); win.print(); } catch {} }, 400);
          } else {
            const blob = new Blob([html], { type: "text/html" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url; a.download = bbqExportFilename(exp, "html");
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 4000);
            alert("此環境無法開列印視窗，已下載列印版 HTML，開啟後按「列印／另存 PDF」。");
          }
        } catch (e) { alert("匯出 PDF 失敗：" + (e.message || e)); }
        pdfBtn.disabled = false;
      });
      document.querySelectorAll("[data-merge]").forEach((b) =>
        b.addEventListener("click", () => {
          const [sourceId, targetId] = b.dataset.merge.split("|");
          if (!confirm("確定合併？來源隊全員併入目標隊，來源隊解散。")) return;
          act(() => bbqApi(activityId, "/merge", "POST", { sourceId, targetId }));
        }));
    }
    function renderListKeepFocus() {
      const pos = document.getElementById("bbqSearch").selectionStart;
      renderList();
      const s = document.getElementById("bbqSearch");
      s.focus(); try { s.setSelectionRange(pos, pos); } catch {}
    }

    function teamFormHtml(team) {
      const isEdit = !!team;
      return `<div class="bbq-hd"><h1>${isEdit ? "編輯隊伍" : "＋ 我要組隊"}</h1>
        <p>${isEdit ? "隊長可改隊名、上限與招募狀態" : "建立後你就是隊長，隊伍會公開招募"}</p></div>
      <div class="bbq-body">
        <span class="bbq-label">隊名</span>
        <input class="bbq-input" id="bbqName" maxlength="40" value="${escHtml(isEdit ? team.name : ((profile.displayName || "我") + "的" + gname() + "隊"))}">
        <span class="bbq-label">每隊上限（預設 10 人，隊長可調至 12 人）</span>
        <div class="bbq-stepper"><button type="button" id="bbqCapMinus">−</button>
          <b id="bbqCapVal">${isEdit ? team.capacity : 10} 人</b>
          <button type="button" id="bbqCapPlus">＋</button></div>
        <p class="bbq-small">${isBbq() ? "烤爐大小不同可調小" : "人數不同可調小"}${isEdit ? `；不能小於目前人數 ${team.total}` : "；建立後隊長可再改（不能小於目前人數）"}。</p>
        <span class="bbq-label">公開招募</span>
        <div class="bbq-toggle" id="bbqOpenToggle"><div><b>開放加入</b>
          <div class="bbq-small">群裡的人都能直接加入</div></div>
          <div class="bbq-sw${(!isEdit || team.isOpen) ? " on" : ""}" id="bbqOpenSw"><i></i></div></div>
        ${isBbq() ? `<span class="bbq-label">備註標籤（可複選）</span>
        <div class="bbq-tagrow">${TAGS.map((t) =>
          `<button type="button" class="bbq-tag${isEdit && team.tags.includes(t) ? " on" : ""}" data-tag="${t}">${t}</button>`).join("")}</div>` : ""}
        <span class="bbq-label">給隊員的話</span>
        <input class="bbq-input" id="bbqNote" maxlength="200" placeholder="例如：集合時間${isBbq() ? "、想烤什麼" : "、注意事項"}…" value="${escHtml(isEdit ? team.note : "")}">
        <p class="bbq-msg" id="bbqFormMsg"></p>
        <div class="bbq-btnrow">
          <button type="button" class="bbq-btn" id="bbqFormBack">返回</button>
          <button type="button" class="bbq-btn primary" id="bbqFormSubmit">${isEdit ? "儲存" : "建立隊伍・開始招募"}</button>
        </div>
      </div>`;
    }
    function wireTeamForm(team) {
      let capacity = team ? team.capacity : 10;
      let isOpen = !team || team.isOpen;
      const tags = new Set(team ? team.tags : []);
      const capVal = document.getElementById("bbqCapVal");
      document.getElementById("bbqCapMinus").addEventListener("click", () => {
        capacity = Math.max(team ? team.total : 1, capacity - 1); capVal.textContent = capacity + " 人";
      });
      document.getElementById("bbqCapPlus").addEventListener("click", () => {
        capacity = Math.min(12, capacity + 1); capVal.textContent = capacity + " 人";
      });
      document.getElementById("bbqOpenToggle").addEventListener("click", () => {
        isOpen = !isOpen;
        document.getElementById("bbqOpenSw").className = "bbq-sw" + (isOpen ? " on" : "");
      });
      document.querySelectorAll("[data-tag]").forEach((b) => b.addEventListener("click", () => {
        if (tags.has(b.dataset.tag)) tags.delete(b.dataset.tag); else tags.add(b.dataset.tag);
        b.classList.toggle("on");
      }));
      document.getElementById("bbqFormBack").addEventListener("click", () => {
        view = team ? "detail" : "list"; render();
      });
      document.getElementById("bbqFormSubmit").addEventListener("click", async (e) => {
        const body = {
          name: document.getElementById("bbqName").value.trim(),
          capacity, isOpen, tags: [...tags],
          note: document.getElementById("bbqNote").value.trim(),
          displayName: profile.displayName,
        };
        e.target.disabled = true;
        try {
          data = team
            ? await bbqApi(activityId, "/" + encodeURIComponent(team.id), "PATCH", body)
            : await bbqApi(activityId, "", "POST", body);
          detailTeamId = team ? team.id : data.myTeamId;
          view = "detail"; render();
        } catch (err) {
          document.getElementById("bbqFormMsg").textContent = err.message || String(err);
          e.target.disabled = false;
        }
      });
    }

    function renderDetail() {
      const t = teamById(detailTeamId);
      if (!t) { view = "list"; renderList(); return; }
      const mine = myTeam();
      const myMember = t.members.find((m) => m.userId === profile.userId);
      const canManage = t.isCaptain || data.isManager;
      let qty = myMember ? myMember.qty : 1;
      const closed = !t.isOpen || t.locked || data.locked;
      el().innerHTML = `<a class="bbq-back" id="bbqBack">‹ 回隊伍列表</a>
        <div class="bbq-hd" style="margin-top:8px;"><h1>🍖 ${t.seq ? `第 ${t.seq} 組・` : ""}${escHtml(t.name)}</h1>
          <p>隊長 ${escHtml(t.captainName)}${t.isProxyCreated ? "・管理者代建" : ""}${isBbq() && t.tags.length ? "・" + t.tags.map(escHtml).join("・") : ""}${t.note ? "・" + escHtml(t.note) : ""}</p>
          <div class="bbq-stats">
            <div class="bbq-stat"><b>${t.total}/${t.capacity}</b><span>目前人數</span></div>
            <div class="bbq-stat"><b>${t.remaining}</b><span>剩餘名額</span></div>
            <div class="bbq-stat"><b>${closed ? "🔒" : "🔓"}</b><span>${data.locked ? "組隊已鎖定" : t.locked ? "隊長已鎖隊" : t.isOpen ? "招募中" : "停止招募"}</span></div>
          </div></div>
        <div class="bbq-body">
          ${t.members.map((m) => `<div class="bbq-member">
            <span class="bbq-av">${initial(m.displayName)}</span>
            <span class="nm">${escHtml(m.displayName)}${m.isCaptain ? (String(m.userId).startsWith("bbq-placeholder-") ? " 👑 隊長（待本人加入）" : " 👑 隊長") : ""}${isBbq() && m.isGrill ? " 🔥 烤手" : ""}${m.qty > 1 ? ` ＋${m.qty - 1} 同行${m.companionNote ? `（${escHtml(m.companionNote)}）` : ""}` : ""}${m.isProxyAdded ? ` <span style="font-size:.72rem;color:#8a7f63;">管理者代加入</span>` : ""}</span>
            ${isBbq() && (canManage || m.userId === profile.userId) && !data.locked
              ? `<button type="button" class="bbq-kick" data-grill="${escHtml(m.userId)}">${m.isGrill ? "取消烤手" : "標烤手"}</button>` : ""}
            ${canManage && !m.isCaptain && (!data.locked || data.isManager)
              ? `<button type="button" class="bbq-kick" data-transfer="${escHtml(m.userId)}" data-tname="${escHtml(m.displayName)}">設為隊長</button>` : ""}
            ${canManage && !m.isCaptain && !data.locked
              ? `<button type="button" class="bbq-kick" data-kick="${escHtml(m.userId)}">踢出</button>` : ""}
          </div>`).join("")}
          ${myMember ? `<p class="bbq-note">你在這隊${t.isCaptain ? "（隊長退出會轉移給最早加入的隊員，沒人就解散）" : ""}</p>` : ""}
          ${!closed || myMember ? `
          <span class="bbq-label">${myMember ? "調整同行者（整組綁定）" : mine ? `換到這隊，同行者（會退出「${escHtml(mine.name)}」）` : "我要加入，同行者"}</span>
          <div class="bbq-stepper"><button type="button" id="bbqQtyMinus">−</button>
            <b id="bbqQtyVal"></b><button type="button" id="bbqQtyPlus">＋</button></div>
          <input class="bbq-input" id="bbqCompanion" maxlength="100" style="margin-top:10px;"
            placeholder="同行者名字（選填）" value="${escHtml(myMember ? myMember.companionNote : "")}">
          <div class="bbq-alert" id="bbqQtyAlert" style="display:none;"></div>` : ""}
          <p class="bbq-msg" id="bbqDetailMsg"></p>
          <div class="bbq-btnrow">
            ${myMember && !data.locked ? `<button type="button" class="bbq-btn" id="bbqLeaveBtn">退出這隊</button>` : ""}
            ${!closed ? `<button type="button" class="bbq-btn primary" id="bbqJoinBtn">${myMember ? "儲存人數" : mine ? "換到這隊" : "加入這隊"}</button>` : ""}
          </div>
          <div class="bbq-btnrow">
            <button type="button" class="bbq-btn" id="bbqShareBtn">分享到群組招募</button>
            ${canManage ? `<button type="button" class="bbq-btn" id="bbqEditBtn">編輯隊伍</button>` : ""}
          </div>
          ${canManage ? `<div class="bbq-btnrow">
            <button type="button" class="bbq-btn" id="bbqLockBtn">${t.locked ? "🔓 解鎖招募" : "🔒 鎖隊（停止招募）"}</button>
            <button type="button" class="bbq-btn" id="bbqDissolveBtn">解散隊伍</button>
          </div>` : ""}
          ${data.isManager ? `<div class="bbq-btnrow">
            <button type="button" class="bbq-btn dark" id="bbqProxyJoinBtn">＋ 代加入成員（管理者）</button>
          </div><div id="bbqProxyJoinPanel"></div>` : ""}
        </div>`;
      document.getElementById("bbqBack").addEventListener("click", () => { view = "list"; render(); });
      const qtyVal = document.getElementById("bbqQtyVal");
      const joinBtn = document.getElementById("bbqJoinBtn");
      const paintQty = () => {
        if (!qtyVal) return;
        qtyVal.textContent = qty === 1 ? "我 1 人" : `我 ＋ ${qty - 1} 人（共 ${qty} 人）`;
        const others = t.total - (myMember ? myMember.qty : 0);
        const over = others + qty > t.capacity;
        const alertBox = document.getElementById("bbqQtyAlert");
        alertBox.style.display = over ? "" : "none";
        if (over) alertBox.textContent = `⚠️ 這隊只剩 ${t.capacity - others} 位，你這組共 ${qty} 人，整組加入會超額。可以減少同行者，或選其他未滿的隊。`;
        if (joinBtn) joinBtn.disabled = over;
      };
      paintQty();
      const minus = document.getElementById("bbqQtyMinus"), plus = document.getElementById("bbqQtyPlus");
      if (minus) minus.addEventListener("click", () => { qty = Math.max(1, qty - 1); paintQty(); });
      if (plus) plus.addEventListener("click", () => { qty = Math.min(4, qty + 1); paintQty(); });
      if (joinBtn) joinBtn.addEventListener("click", async () => {
        joinBtn.disabled = true;
        try {
          data = await bbqApi(activityId, "/" + encodeURIComponent(t.id) + "/join", "POST", {
            qty, companionNote: document.getElementById("bbqCompanion").value.trim(),
            displayName: profile.displayName,
          });
          render();
        } catch (e) {
          document.getElementById("bbqDetailMsg").textContent = e.message || String(e);
          joinBtn.disabled = false;
          try { await reload(); } catch {}
        }
      });
      const leaveBtn = document.getElementById("bbqLeaveBtn");
      if (leaveBtn) leaveBtn.addEventListener("click", () => {
        if (!confirm(t.isCaptain ? "退出這隊？隊長會轉移給最早加入的隊員，沒人就解散。" : "退出這隊？同行者會一起退出。")) return;
        act(async () => { const r = await bbqApi(activityId, "/leave", "POST", {}); view = "list"; return r; });
      });
      document.querySelectorAll("[data-transfer]").forEach((b) => b.addEventListener("click", () => {
        if (!confirm(`把「${b.dataset.tname}」設為隊長？原隊長降為一般成員${String(t.captainId).startsWith("bbq-placeholder-") ? "，佔位隊長會被移除、不佔名額" : ""}。`)) return;
        act(() => bbqApi(activityId, "/" + encodeURIComponent(t.id) + "/transfer-captain", "POST", { userId: b.dataset.transfer }));
      }));
      document.querySelectorAll("[data-kick]").forEach((b) => b.addEventListener("click", () => {
        if (!confirm("踢出這位成員？同行者會一起踢出。")) return;
        act(() => bbqApi(activityId, "/" + encodeURIComponent(t.id) + "/kick", "POST", { userId: b.dataset.kick }));
      }));
      document.querySelectorAll("[data-grill]").forEach((b) => b.addEventListener("click", () => {
        const m = t.members.find((x) => x.userId === b.dataset.grill);
        act(() => bbqApi(activityId, "/" + encodeURIComponent(t.id) + "/grill", "POST",
          { userId: b.dataset.grill, isGrill: !(m && m.isGrill) }));
      }));
      document.getElementById("bbqShareBtn").addEventListener("click", () =>
        shareBbqTeam(activity || { id: activityId, title: "" }, t, gname()));
      const editBtn = document.getElementById("bbqEditBtn");
      if (editBtn) editBtn.addEventListener("click", () => { view = "edit"; render(); });
      const lockBtn = document.getElementById("bbqLockBtn");
      if (lockBtn) lockBtn.addEventListener("click", () =>
        act(() => bbqApi(activityId, "/" + encodeURIComponent(t.id) + "/lock", "POST", { locked: !t.locked })));
      const proxyJoinBtn = document.getElementById("bbqProxyJoinBtn");
      if (proxyJoinBtn) proxyJoinBtn.addEventListener("click", () => {
        const panel = document.getElementById("bbqProxyJoinPanel");
        if (panel.innerHTML) { panel.innerHTML = ""; return; }
        let selected = null, pqty = 1, timer = null;
        panel.innerHTML = `<div class="bbq-merge" style="margin-top:12px;">
          <b>代加入成員到這隊</b>
          <p class="bbq-small">搜尋報名者／群組成員／已知使用者；已在其他隊的人不能代加入（不自動換隊）。找不到人可只填名字佔位。</p>
          <input class="bbq-search" id="bbqPjSearch" type="search" placeholder="🔍 搜尋名字">
          <div id="bbqPjList" style="margin-top:10px;"><p class="bbq-note">讀取候選名單中…</p></div>
          <input class="bbq-input" id="bbqPjPlaceholder" maxlength="50" placeholder="或只填名字佔位加入">
          <span class="bbq-label">同行者（整組加入）</span>
          <div class="bbq-stepper"><button type="button" id="bbqPjMinus">−</button>
            <b id="bbqPjQtyVal">1 人</b><button type="button" id="bbqPjPlus">＋</button></div>
          <input class="bbq-input" id="bbqPjCompanion" maxlength="100" style="margin-top:10px;" placeholder="同行者名字（選填）">
          <p class="bbq-msg" id="bbqPjMsg"></p>
          <div class="bbq-btnrow"><button type="button" class="bbq-btn primary" id="bbqPjSubmit">代加入這隊</button></div>
        </div>`;
        const listEl = document.getElementById("bbqPjList");
        async function loadCands(q) {
          try {
            const r = await bbqApi(activityId, "/candidates" + (q ? "?q=" + encodeURIComponent(q) : ""), "GET", null);
            const list = r.candidates || [];
            listEl.innerHTML = list.length ? list.map((c) =>
              `<button type="button" class="bbq-cand" data-pjcand="${escHtml(c.userId)}" data-name="${escHtml(c.displayName)}" ${c.inTeamName ? "disabled" : ""}>
                <span class="bbq-av">${initial(c.displayName)}</span><span>${escHtml(c.displayName)}</span>
                <span class="src">${c.inTeamName ? `已在第 ${c.inTeamSeq} 組` : c.sources.map(escHtml).join("・")}</span></button>`).join("")
              : `<p class="bbq-note">找不到這個人，可在下方只填名字佔位加入。</p>`;
            listEl.querySelectorAll("[data-pjcand]").forEach((b) => b.addEventListener("click", () => {
              selected = { userId: b.dataset.pjcand, displayName: b.dataset.name };
              document.getElementById("bbqPjPlaceholder").value = "";
              listEl.querySelectorAll("[data-pjcand]").forEach((x) => x.classList.toggle("on", x === b));
            }));
          } catch (e) { listEl.innerHTML = `<p class="bbq-note">候選名單讀取失敗：${escHtml(e.message || e)}</p>`; }
        }
        loadCands("");
        document.getElementById("bbqPjSearch").addEventListener("input", (e) => {
          clearTimeout(timer); timer = setTimeout(() => loadCands(e.target.value.trim()), 300);
        });
        document.getElementById("bbqPjPlaceholder").addEventListener("input", (e) => {
          if (e.target.value.trim()) { selected = null;
            listEl.querySelectorAll("[data-pjcand]").forEach((x) => x.classList.remove("on")); }
        });
        const qtyVal2 = document.getElementById("bbqPjQtyVal");
        document.getElementById("bbqPjMinus").addEventListener("click", () => {
          pqty = Math.max(1, pqty - 1); qtyVal2.textContent = pqty + " 人"; });
        document.getElementById("bbqPjPlus").addEventListener("click", () => {
          pqty = Math.min(4, pqty + 1); qtyVal2.textContent = pqty + " 人"; });
        document.getElementById("bbqPjSubmit").addEventListener("click", async (e) => {
          const ph = document.getElementById("bbqPjPlaceholder").value.trim();
          const msg = document.getElementById("bbqPjMsg");
          if (!selected && !ph) { msg.textContent = "請先選擇成員，或填名字佔位加入"; return; }
          e.target.disabled = true;
          try {
            data = await bbqApi(activityId, "/" + encodeURIComponent(t.id) + "/proxy-join", "POST", {
              userId: selected ? selected.userId : "",
              displayName: selected ? selected.displayName : ph,
              qty: pqty,
              companionNote: document.getElementById("bbqPjCompanion").value.trim(),
              managerName: profile.displayName,
            });
            render();
          } catch (err) { msg.textContent = err.message || String(err); e.target.disabled = false; }
        });
        panel.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      const dissolveBtn = document.getElementById("bbqDissolveBtn");
      if (dissolveBtn) dissolveBtn.addEventListener("click", () => {
        if (!confirm("解散這隊？全員會被移出。")) return;
        act(async () => {
          const r = await bbqApi(activityId, "/" + encodeURIComponent(t.id), "DELETE", {});
          view = "list"; return r;
        });
      });
    }

    function renderProxyCreate() {
      let selected = null, capacity = 10, isOpen = true;
      const tags = new Set();
      el().innerHTML = `<div class="bbq-hd"><h1>＋ 代建隊伍</h1>
        <p>管理者幫別人開隊：隊長是被指定的人，你不佔名額</p></div>
      <div class="bbq-body">
        <span class="bbq-label">選擇隊長（報名者／群組成員／已知使用者）</span>
        <input class="bbq-search" id="bbqCandSearch" type="search" placeholder="🔍 搜尋名字">
        <div id="bbqCandList" style="margin-top:10px;"><p class="bbq-note">讀取候選名單中…</p></div>
        <span class="bbq-label">或只填隊長名字先建隊（隊長之後加入，你再把他設為隊長）</span>
        <input class="bbq-input" id="bbqPlaceholderName" maxlength="50" placeholder="例如：阿清（還沒登入過系統）">
        <span class="bbq-label">隊名</span>
        <input class="bbq-input" id="bbqName" maxlength="40" placeholder="選隊長後自動帶入">
        <span class="bbq-label">每隊上限（預設 10 人，隊長可調至 12 人）</span>
        <div class="bbq-stepper"><button type="button" id="bbqCapMinus">−</button>
          <b id="bbqCapVal">10 人</b><button type="button" id="bbqCapPlus">＋</button></div>
        <span class="bbq-label">公開招募</span>
        <div class="bbq-toggle" id="bbqOpenToggle"><div><b>開放加入</b>
          <div class="bbq-small">群裡的人都能直接加入</div></div>
          <div class="bbq-sw on" id="bbqOpenSw"><i></i></div></div>
        ${isBbq() ? `<span class="bbq-label">備註標籤（可複選）</span>
        <div class="bbq-tagrow">${TAGS.map((t) =>
          `<button type="button" class="bbq-tag" data-tag="${t}">${t}</button>`).join("")}</div>` : ""}
        <span class="bbq-label">給隊員的話</span>
        <input class="bbq-input" id="bbqNote" maxlength="200" placeholder="例如：集合時間${isBbq() ? "、想烤什麼" : "、注意事項"}…">
        <p class="bbq-msg" id="bbqFormMsg"></p>
        <div class="bbq-btnrow">
          <button type="button" class="bbq-btn" id="bbqFormBack">返回</button>
          <button type="button" class="bbq-btn primary" id="bbqFormSubmit">代建隊伍</button>
        </div>
      </div>`;
      const listEl = document.getElementById("bbqCandList");
      let timer = null;
      async function loadCandidates(q) {
        try {
          const r = await bbqApi(activityId, "/candidates" + (q ? "?q=" + encodeURIComponent(q) : ""), "GET", null);
          const list = r.candidates || [];
          listEl.innerHTML = list.length ? list.map((c) =>
            `<button type="button" class="bbq-cand${selected && selected.userId === c.userId ? " on" : ""}"
              data-cand="${escHtml(c.userId)}" data-name="${escHtml(c.displayName)}" ${c.inTeamName ? "disabled" : ""}>
              <span class="bbq-av">${initial(c.displayName)}</span><span>${escHtml(c.displayName)}</span>
              <span class="src">${c.inTeamName ? `已在第 ${c.inTeamSeq} 組` : c.sources.map(escHtml).join("・")}</span></button>`).join("")
            : `<p class="bbq-note">找不到這個人。隊長需先報名活動、加入綁定群組或登入過系統，才會出現在名單。</p>`;
          listEl.querySelectorAll("[data-cand]").forEach((b) => b.addEventListener("click", () => {
            selected = { userId: b.dataset.cand, displayName: b.dataset.name };
            document.getElementById("bbqPlaceholderName").value = "";
            listEl.querySelectorAll("[data-cand]").forEach((x) => x.classList.toggle("on", x === b));
            const nameInput = document.getElementById("bbqName");
            if (!nameInput.value.trim() || nameInput.dataset.auto === "1") {
              nameInput.value = selected.displayName + "的" + gname() + "隊";
              nameInput.dataset.auto = "1";
            }
          }));
        } catch (e) {
          listEl.innerHTML = `<p class="bbq-note">候選名單讀取失敗：${escHtml(e.message || e)}</p>`;
        }
      }
      loadCandidates("");
      document.getElementById("bbqCandSearch").addEventListener("input", (e) => {
        clearTimeout(timer);
        timer = setTimeout(() => loadCandidates(e.target.value.trim()), 300);
      });
      document.getElementById("bbqName").addEventListener("input", (e) => { e.target.dataset.auto = ""; });
      document.getElementById("bbqPlaceholderName").addEventListener("input", (e) => {
        if (!e.target.value.trim()) return;
        selected = null;
        listEl.querySelectorAll("[data-cand]").forEach((x) => x.classList.remove("on"));
        const nameInput = document.getElementById("bbqName");
        if (!nameInput.value.trim() || nameInput.dataset.auto === "1") {
          nameInput.value = e.target.value.trim() + "的" + gname() + "隊";
          nameInput.dataset.auto = "1";
        }
      });
      const capVal = document.getElementById("bbqCapVal");
      document.getElementById("bbqCapMinus").addEventListener("click", () => {
        capacity = Math.max(1, capacity - 1); capVal.textContent = capacity + " 人";
      });
      document.getElementById("bbqCapPlus").addEventListener("click", () => {
        capacity = Math.min(12, capacity + 1); capVal.textContent = capacity + " 人";
      });
      document.getElementById("bbqOpenToggle").addEventListener("click", () => {
        isOpen = !isOpen;
        document.getElementById("bbqOpenSw").className = "bbq-sw" + (isOpen ? " on" : "");
      });
      document.querySelectorAll("[data-tag]").forEach((b) => b.addEventListener("click", () => {
        if (tags.has(b.dataset.tag)) tags.delete(b.dataset.tag); else tags.add(b.dataset.tag);
        b.classList.toggle("on");
      }));
      document.getElementById("bbqFormBack").addEventListener("click", () => { view = "list"; render(); });
      document.getElementById("bbqFormSubmit").addEventListener("click", async (e) => {
        const msg = document.getElementById("bbqFormMsg");
        const placeholderName = document.getElementById("bbqPlaceholderName").value.trim();
        if (!selected && !placeholderName) { msg.textContent = "請先選擇隊長，或填隊長名字先建隊"; return; }
        e.target.disabled = true;
        try {
          data = await bbqApi(activityId, "/proxy-create", "POST", {
            captainId: selected ? selected.userId : "",
            captainName: selected ? selected.displayName : placeholderName,
            name: document.getElementById("bbqName").value.trim(),
            capacity, isOpen, tags: [...tags],
            note: document.getElementById("bbqNote").value.trim(),
            displayName: profile.displayName,
          });
          detailTeamId = data.teamId; view = "detail"; render();
        } catch (err) {
          msg.textContent = err.message || String(err);
          e.target.disabled = false;
        }
      });
    }

    function render() {
      if (view === "create") { el().innerHTML = teamFormHtml(null); wireTeamForm(null); window.scrollTo(0, 0); }
      else if (view === "edit") { const t = teamById(detailTeamId); el().innerHTML = teamFormHtml(t); wireTeamForm(t); window.scrollTo(0, 0); }
      else if (view === "proxyCreate") { renderProxyCreate(); window.scrollTo(0, 0); }
      else if (view === "detail") { renderDetail(); }
      else renderList();
    }

    (async function () {
      if (!activityId) { el().innerHTML = `<div class="empty" style="padding:30px;">缺少活動編號</div>`; return; }
      try { profile = await requireLogin(); }
      catch (e) { el().innerHTML = `<div class="empty" style="padding:30px;">需要 LINE 登入才能分組組隊</div>`; return; }
      try {
        activity = await getActivityById(activityId).catch(() => null);
        await reload();
      } catch (e) {
        el().innerHTML = `<div class="empty" style="padding:30px;">分組讀取失敗：${escHtml(e.message || e)}</div>`;
      }
    })();
  },
};
