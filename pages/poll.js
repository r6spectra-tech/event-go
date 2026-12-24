/* 頁面：poll（活動調查清單）
   由 index.html 路由在 ?page=poll&pollId=xx&activityId=yy 時呼叫 mount()。
   detail 摘要卡點「查看調查名單」另跳本頁；分享 Flex 卡也直接開本頁。
   規則：+N = 含自己共 N 人（+1~+4），+2 以上可備註另外人員名稱；
   依參加時間編號；取消顯示取消日期、名字保留不編號，取消後可再參加
   （舊取消紀錄保留，同人兩列）；發起人名字旁註記，發起人/管理者可改狀態
   （調查中/結束調查/已訂位），結束/已訂位在當時最後編號下插分隔列，
   之後參加者編號續排在分隔線下（橘色編號）；狀態切回調查中分隔列保留。 */
window.PAGES = window.PAGES || {};
window.PAGES["poll"] = {
  title: "活動調查",
  style: [
    ".poll-wrap{max-width:640px;margin:0 auto;padding:16px 20px 150px}",
    ".poll-back{display:inline-block;margin-bottom:10px;color:var(--teal);font-weight:700;text-decoration:none}",
    ".poll-act{color:#777;font-size:.88rem;margin:0 0 4px}",
    ".poll-head-title{font-size:1.25rem;font-weight:800;margin:0 0 8px;line-height:1.35}",
    ".poll-badge{font-size:.72rem;font-weight:700;border-radius:999px;padding:2px 9px;color:#fff;background:#2F7A72;vertical-align:middle}",
    ".poll-badge-ended{background:#D8572A}.poll-badge-booked{background:#17233D}",
    ".poll-total{font-size:1rem;font-weight:700;margin:8px 0}",
    ".poll-creator-badge{font-size:.68rem;font-weight:700;background:var(--sand);color:var(--ink);border-radius:999px;padding:1px 7px;margin-left:6px;vertical-align:middle}",
    ".poll-status-switch{display:flex;gap:8px;margin:14px 0;flex-wrap:wrap}",
    ".poll-status-switch button{flex:1;padding:10px 6px;border-radius:10px;border:1.5px solid var(--ink);background:#fff;font-weight:700;font-size:.9rem;cursor:pointer}",
    ".poll-status-switch button.on{background:var(--ink);color:#fff}",
    ".poll-status-switch button:disabled{opacity:.5}",
    ".poll-list{background:#fff;border:1.5px solid var(--line);border-radius:14px;padding:6px 14px;margin:12px 0}",
    ".poll-row{display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid var(--line)}",
    ".poll-row:last-child{border-bottom:none}",
    ".poll-seq{flex:0 0 30px;height:30px;border-radius:50%;background:var(--ink);color:#fff;font-weight:700;display:flex;align-items:center;justify-content:center;font-size:.85rem}",
    ".poll-seq-after{background:#D8572A}",
    ".poll-seq-none{background:#ddd;color:#999}",
    ".poll-name{flex:1;min-width:0;line-height:1.4}",
    ".poll-note{color:#777;font-size:.82rem}",
    ".poll-qty{font-weight:800;color:var(--teal)}",
    ".poll-row-cancelled .poll-name{color:#aaa;text-decoration:line-through}",
    ".poll-cancel-date{font-size:.72rem;font-weight:700;color:#D8572A;background:rgba(216,87,42,.12);border-radius:999px;padding:2px 8px;white-space:nowrap}",
    ".poll-rejoin{font-size:.72rem;color:#888}",
    ".poll-cancel-btn{flex:0 0 auto;border:1.5px solid #D8572A;color:#D8572A;background:#fff;border-radius:999px;padding:5px 12px;font-weight:700;cursor:pointer}",
    ".poll-cancel-btn:disabled{opacity:.5}",
    ".poll-divider{display:flex;align-items:center;gap:10px;margin:12px 0;color:#D8572A;font-weight:800;font-size:.88rem}",
    ".poll-divider::before,.poll-divider::after{content:'';flex:1;border-top:2px dashed #D8572A}",
    ".poll-divider-booked{color:var(--ink)}.poll-divider-booked::before,.poll-divider-booked::after{border-top-color:var(--ink)}",
    ".poll-joinbar{position:fixed;left:0;right:0;bottom:0;z-index:30;background:#fff;border-top:1.5px solid var(--line);padding:12px 16px calc(12px + env(safe-area-inset-bottom));box-shadow:0 -6px 20px rgba(23,35,61,.12)}",
    ".poll-joinbar-inner{max-width:640px;margin:0 auto}",
    ".poll-qty-row{display:flex;gap:8px;align-items:center}",
    ".poll-qty-row button.qty{flex:1;padding:11px 0;border-radius:10px;border:1.5px solid var(--ink);background:#fff;font-weight:800;font-size:1rem;cursor:pointer}",
    ".poll-qty-row button.qty.on{background:var(--ink);color:#fff}",
    ".poll-note-input{width:100%;box-sizing:border-box;margin-top:10px;padding:10px 12px;border:1.5px solid #ccc;border-radius:10px;font-size:1rem}",
    ".poll-join-msg{font-size:.85rem;color:#D8572A;margin:8px 0 0;min-height:1em}",
    ".poll-danger{color:#D8572A;border-color:#D8572A}",
    ".poll-group-badge{font-size:.68rem;font-weight:700;background:rgba(47,122,114,.14);color:#2F7A72;border:1px solid rgba(47,122,114,.45);border-radius:999px;padding:1px 7px;margin-left:6px;vertical-align:middle;white-space:nowrap}",
    ".poll-group-area{border:1.5px solid var(--line);border-radius:14px;padding:12px 14px;margin:14px 0;background:#fff;text-align:left}",
    ".poll-group-area p{margin:0 0 10px;line-height:1.5}",
    ".poll-group-actions{display:flex;gap:10px;flex-wrap:wrap}",
    ".poll-app-row{display:flex;align-items:center;gap:8px;padding:8px 0;border-top:1px solid var(--line)}",
    ".poll-app-row .poll-app-name{flex:1;min-width:0;line-height:1.4}",
    ".poll-app-row button{flex:0 0 auto}",
    ".poll-opt-group{margin:12px 0}",
    ".poll-opt-name{font-weight:800;margin:0 0 8px}",
    ".poll-opt-chips{display:flex;flex-wrap:wrap;gap:8px}",
    ".poll-opt-chip{border:1.5px solid var(--ink);background:#fff;border-radius:999px;padding:8px 14px;font-weight:700;cursor:pointer;font-size:.95rem}",
    ".poll-opt-chip.on{background:var(--teal);border-color:var(--teal);color:#fff}",
    ".poll-opt-chip .cnt{opacity:.75;font-weight:600;margin-left:4px}",
    ".poll-choices{color:var(--teal);font-size:.85rem;font-weight:700}",
  ].join(""),
  html: `<div class="poll-wrap" id="pollContent"><div class="loading">讀取調查中…</div></div>
<div class="poll-joinbar" id="pollJoinBar" style="display:none;">
  <div class="poll-joinbar-inner">
    <div class="poll-qty-row" id="pollQtyRow">
      <button type="button" class="qty" data-qty="1">+1</button>
      <button type="button" class="qty" data-qty="2">+2</button>
      <button type="button" class="qty" data-qty="3">+3</button>
      <button type="button" class="qty" data-qty="4">+4</button>
      <button type="button" class="btn btn-teal" id="pollJoinBtn" style="flex:1.4;padding:11px 0;">我要參加</button>
    </div>
    <input class="poll-note-input" id="pollNoteInput" type="text" maxlength="100"
      placeholder="另外人員名稱（例如：小華、美玲）" style="display:none;">
    <p class="poll-join-msg" id="pollJoinMsg"></p>
  </div>
</div>`,
  mount: function (root, document) {
    const params = getRealQueryParams();
    const pollId = params.get("pollId");
    const bindIntent = params.get("bind") === "1"; // 分享卡「管理」按鈕帶 bind=1
    let profile = null;
    let data = null;
    let selectedQty = 1;
    let selectedChoices = {};
    let groupBinding = null;  // 後端回的綁定狀態/身分/已記錄群組清單（bot webhook 記錄）
    let leaderApps = null;    // 管理者看的待審車長申請
    let bindHandled = false;
    let applyDismissed = false;
    let shopStatus = null;    // 店家身分（火鍋調查頁店家選單）：null=讀取中

    function shortDate(formatted) {
      // formatTaipei: yyyy/M/d HH:mm:ss → M/d
      const m = String(formatted || "").match(/^\d{4}\/(\d{1,2}\/\d{1,2})/);
      return m ? m[1] : String(formatted || "");
    }
    function fullDate(formatted) {
      const m = String(formatted || "").match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
      return m ? `${m[1]}/${m[2].padStart(2, "0")}/${m[3].padStart(2, "0")}` : String(formatted || "");
    }

    function entryRow(e) {
      const cancelled = e.status === "cancelled";
      const seqHtml = cancelled
        ? `<span class="poll-seq poll-seq-none">–</span>`
        : `<span class="poll-seq${e.afterEnd ? " poll-seq-after" : ""}">${e.seq}</span>`;
      const note = e.noteNames ? `<span class="poll-note">（${escHtml(e.noteNames)}）</span>` : "";
      const commented = e.noteNames === "記事本匯入"
        ? `<div class="poll-choices">留言時間：${e.commentedAt ? escHtml(e.commentedAt) : "無留言時間"}</div>` : "";
      const choices = e.choices && data.poll.optionGroups
        ? `<div class="poll-choices">${data.poll.optionGroups.map((g) => `${escHtml(g.name)}：${escHtml(e.choices[g.name] || "—")}`).join("・")}</div>` : "";
      const creator = e.isCreator ? `<span class="poll-creator-badge">發起人</span>` : "";
      const inGroup = groupCheckBadgeHtml(e.groupCheck || (e.inGroup ? "member" : null), e.memberSource);
      const rejoin = e.rejoinedFrom
        ? `<div class="poll-rejoin">${shortDate(e.rejoinedFrom)} 取消後再參加</div>` : "";
      const cancelBadge = cancelled
        ? `<span class="poll-cancel-date">${shortDate(e.cancelledAt)} 已取消</span>` : "";
      const cancelBtn = (!cancelled && e.isMine)
        ? `<button type="button" class="poll-cancel-btn" id="pollCancelBtn">取消</button>` : "";
      return `<div class="poll-row${cancelled ? " poll-row-cancelled" : ""}">
        ${seqHtml}
        <div class="poll-name">${shortNameHtml(e.displayName || "（未留名）")}${creator}${inGroup}${note} <span class="poll-qty">${e.noteNames === "記事本匯入" ? e.qty + "份" : "+" + e.qty}</span>${choices}${commented}${rejoin}</div>
        ${cancelBadge}${cancelBtn}
      </div>`;
    }

    function dividerRow(ev) {
      const label = ev.type === "booked" ? "已訂位" : "結束調查";
      return `<div class="poll-divider${ev.type === "booked" ? " poll-divider-booked" : ""}">
        <span>${fullDate(ev.createdAt)} ${label}${ev.total != null ? `（共 ${ev.total} 人）` : ""}</span>
      </div>`;
    }

    function groupAreaHtml() {
      if (!groupBinding) return "";
      if (groupBinding.canManage) {
        const groups = groupBinding.groups || [];
        const statusText = groupBinding.bound
          ? `已綁定群組 ${escHtml(groupBinding.boundGroupName || groupBinding.boundGroupMasked || "")}${groupBinding.boundMemberCount != null ? `（真人 ${groupBinding.boundMemberCount} 人，已扣 ${groupBinding.boundBotCount ?? 2} 個 bot）` : ""}（${escHtml(groupBinding.boundAt || "")} 綁定）。參加調查/報名時後端會查核是否為該群組成員並標記。`
          : "尚未綁定群組。先把官方帳號拉進活動群組（LINE Developers 開啟 Allow bot to join group chats），bot 進群後這裡會出現該群組可選綁定。";
        const options = groups.map((g) =>
          `<option value="${escHtml(g.groupId)}" ${g.isBoundHere ? "selected" : ""}>${escHtml(g.groupName || `群組 ${g.groupMasked}`)}｜${g.memberCount != null ? `群組真人 ${g.memberCount} 人（已扣 ${g.botCount ?? 2} bot）` : "人數未知"}｜已取得 ID ${g.memberSeenInGroup != null ? g.memberSeenInGroup : g.memberSeen} 人｜${g.botPresent ? "bot 在群內" : "bot 已離群"}｜最後活動 ${escHtml(g.lastSeenAt)}${g.boundActivityTitle && !g.isBoundHere ? `｜已綁「${escHtml(g.boundActivityTitle)}」` : ""}</option>`).join("");
        const bindControls = groups.length
          ? `<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
              <select id="groupBindSelect" style="flex:1;min-width:200px;padding:10px;border:1.5px solid #ccc;border-radius:10px;font-size:.95rem;">${options}</select>
              <button type="button" class="btn btn-teal" id="groupBindBtn">${groupBinding.bound ? "改綁所選群組" : "綁定所選群組"}</button>
              ${groupBinding.bound ? `<button type="button" class="btn btn-ghost poll-danger" id="groupUnbindBtn">解除綁定</button>` : ""}
            </div>`
          : `<p class="poll-note">尚無已記錄的群組：把官方帳號拉進活動群組後，在群組發一則訊息，再回來重新整理。</p>
             ${groupBinding.bound ? `<div class="poll-group-actions"><button type="button" class="btn btn-ghost poll-danger" id="groupUnbindBtn">解除綁定</button></div>` : ""}`;
        const apps = groupBinding.isManager && leaderApps && leaderApps.length
          ? `<p style="margin-top:14px;font-weight:800;">待審車長申請（${leaderApps.length}）</p>` +
            leaderApps.map((a) => `<div class="poll-app-row">
              <div class="poll-app-name">${escHtml(a.displayName || "（未留名）")}
                <div class="poll-note">${escHtml(a.createdAt)} 申請</div></div>
              <button type="button" class="btn btn-teal" data-app-decide="approved" data-app-user="${escHtml(a.userId)}" data-app-name="${escHtml(a.displayName || "")}">核准</button>
              <button type="button" class="btn btn-ghost poll-danger" data-app-decide="rejected" data-app-user="${escHtml(a.userId)}" data-app-name="${escHtml(a.displayName || "")}">拒絕</button>
            </div>`).join("")
          : "";
        const summaryText = groupBinding.bound
          ? `群組綁定：已綁定 ${escHtml(groupBinding.boundGroupName || groupBinding.boundGroupMasked || "")}${groupBinding.boundMemberCount != null ? `（真人 ${groupBinding.boundMemberCount} 人）` : ""}`
          : "群組綁定：尚未綁定";
        return `<details class="poll-group-area" id="pollGroupArea">
          <summary style="cursor:pointer;font-weight:800;">${summaryText}</summary>
          <p style="margin-top:10px;">${statusText}</p>
          ${bindControls}
          ${groupBinding.isManager ? `<p style="margin-top:10px;"><a href="admin/group-log.html">查看群組記錄（bot 進群/發言者/token 點擊）</a></p>` : ""}
          ${apps}
        </details>`;
      }
      if (bindIntent && !applyDismissed) {
        if (groupBinding.myApplicationStatus === "pending") {
          return `<div class="poll-group-area">
            <p>你已申請為本次活動的車長，待管理者審核。核准後就能綁定活動群組。</p>
            <div class="poll-group-actions">
              <button type="button" class="btn btn-ghost" id="leaderApplyDismiss">知道了</button>
            </div>
          </div>`;
        }
        const rejected = groupBinding.myApplicationStatus === "rejected"
          ? "你之前的車長申請已被拒絕，可以重新申請。" : "";
        return `<div class="poll-group-area">
          <p>你非管理成員，要申請為本次活動的車長嗎？${rejected}</p>
          <div class="poll-group-actions">
            <button type="button" class="btn btn-teal" id="leaderApplyBtn">申請成為車長</button>
            <button type="button" class="btn btn-ghost" id="leaderApplyDismiss">稍後再說</button>
          </div>
        </div>`;
      }
      return "";
    }

    function shopMenuHtml(activity) {
      if (!activity || !(data.poll.optionGroups && data.poll.optionGroups.length)) return "";
      const base = `index.html?page=shop&activityId=${encodeURIComponent(activity.id)}`;
      let inner;
      if (!shopStatus) {
        inner = `<span class="poll-note">🏪 店家身分讀取中…</span>`;
      } else if (shopStatus.isManager) {
        inner = `<a class="btn btn-teal" href="${base}&view=backend" style="flex:1;">🏪 進入店家後台</a>
          <a class="btn btn-ghost" href="${base}&view=manage">✅ 店家申請確認</a>`;
      } else if (shopStatus.isShop) {
        const app = shopStatus.application || {};
        inner = `<a class="btn btn-teal" href="${base}&view=backend" style="flex:1;">🏪 進入店家後台（${escHtml(app.shopName || "店家")}・${escHtml(app.role || "員工")}）</a>`;
      } else if (shopStatus.application && shopStatus.application.status === "pending") {
        inner = `<span class="btn btn-ghost" style="flex:1;text-align:center;opacity:.75;">⏳ 店家申請審核中（${escHtml(shopStatus.application.shopName || "")}・${escHtml(shopStatus.application.role || "")}），待管理者確認</span>`;
      } else {
        inner = `<a class="btn btn-ghost" href="${base}&view=apply" style="flex:1;">🏪 申請店家員工身分</a>`;
      }
      return `<div class="poll-group-area" style="margin-top:12px;">
        <p style="font-weight:800;margin:0 0 8px;">🏪 店家</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">${inner}</div>
      </div>`;
    }

    function render() {
      const { poll, activity, entries, events } = data;
      document.title = poll.title;
      const links = pollLinks(poll);
      const linkChips = links.map((u) => { const k = pollLinkKind(u);
        return `<a class="chip-link" href="${escHtml(u)}" target="_blank" rel="noopener">${k.icon} ${k.label} 連結</a>`; }).join("");
      // 名單與分隔列依時間交錯：分隔列排在當時已參加者之後、之後參加者之前
      const timeline = [
        ...entries.map((e) => ({ ts: e.createdTs, order: 0, html: entryRow(e) })),
        ...events.map((ev) => ({ ts: ev.createdTs, order: 1, html: dividerRow(ev) })),
      ].sort((x, y) => (x.ts - y.ts) || (x.order - y.order));
      const canManage = poll.isCreator || data.isManager;
      document.getElementById("pollContent").innerHTML = `
        ${activity ? `<a class="poll-back" href="index.html?page=detail&id=${encodeURIComponent(activity.id)}">← 回活動詳情</a>
        <p class="poll-act">${escHtml(activity.date)}｜${escHtml(activity.title)}</p>` : ""}
        <p class="poll-head-title">🗳️ ${escHtml(poll.title)}
          <span class="poll-badge poll-badge-${poll.status}">${pollStatusLabel(poll.status)}</span></p>
        ${linkChips ? `<div class="chip-row">${linkChips}</div>` : ""}
        ${pollPlaceLabel(poll) ? `<p class="poll-note" style="margin:4px 0;">📍 綁定地點：<a href="index.html?page=day&id=${encodeURIComponent(poll.activityId)}&day=${poll.dayNumber}">${escHtml(pollPlaceLabel(poll))}</a></p>` : ""}
        <p class="poll-total">${poll.optionGroups && poll.optionGroups.length ? `共 ${poll.total} 份（${poll.groups} 筆）` : `共 ${poll.total} 人（${poll.groups} 組）`}${poll.myQty ? `・我已 +${poll.myQty}` : ""}${poll.createdByName ? `・發起人：${escHtml(poll.createdByName)}` : ""}</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button type="button" class="btn btn-teal" id="pollShareBtn" style="flex:1;">分享給好友</button>
          ${activity ? `<a class="btn btn-ghost" href="index.html?page=shop&activityId=${encodeURIComponent(activity.id)}&view=mine">🍲 我的鍋／我到了</a>` : ""}
          ${canManage ? `<button type="button" class="btn btn-ghost" id="pollEditBtn">✏️ 修改調查</button>
          <button type="button" class="btn btn-ghost poll-danger" id="pollDeleteBtn">刪除調查</button>` : ""}
        </div>
        ${activity && poll.optionGroups && poll.optionGroups.length ? `<a class="btn btn-teal" href="index.html?page=shop&activityId=${encodeURIComponent(activity.id)}&view=mine" style="display:block;text-align:center;margin-top:10px;">🔗 綁定我的餐點（認領記事本回報，店家做好通知你）</a>` : ""}
        ${shopMenuHtml(activity)}
        ${groupAreaHtml()}
        ${canManage ? `<div id="pollEditForm" style="display:none;text-align:left;margin-top:14px;">
          <label style="display:block;font-size:.85rem;font-weight:700;margin:0 0 6px;">調查標題</label>
          <input id="pollEditTitle" type="text" maxlength="100" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1.5px solid #ccc;border-radius:10px;font-size:1rem;">
          <label style="display:block;font-size:.85rem;font-weight:700;margin:12px 0 0;">連結（IG／YouTube／Map，可多個）</label>
          <div id="pollEditLinks">${pollLinkFieldsHtml()}</div>
          <label style="display:block;font-size:.85rem;font-weight:700;margin:12px 0 6px;">綁定每日行程地點</label>
          <div id="pollEditBind">${pollBindingFieldsHtml()}</div>
          <div id="pollEditImport" style="margin-top:12px;">${pollImportFieldsHtml()}</div>
          <style>#pollEditBind select{box-sizing:border-box;padding:10px 12px;border:1.5px solid #ccc;border-radius:10px;font-size:1rem;background:#fff}</style>
          <div style="display:flex;gap:10px;margin-top:14px;">
            <button type="button" class="btn btn-teal" id="pollEditSave" style="flex:1;">儲存修改</button>
            <button type="button" class="btn btn-ghost" id="pollEditCancel">取消</button>
          </div>
          <p class="poll-join-msg" id="pollEditMsg"></p>
        </div>` : ""}
        ${canManage ? `<div class="poll-status-switch" id="pollStatusSwitch">
          ${[["open", "調查中"], ["ended", "結束調查"], ["booked", "已訂位"]].map(([v, label]) =>
            `<button type="button" data-status="${v}" class="${poll.status === v ? "on" : ""}">${label}</button>`).join("")}
        </div>` : ""}
        ${canManage && poll.optionGroups && poll.optionGroups.length ? `<div class="poll-list" style="padding:14px;text-align:left;">
          <p style="font-weight:800;margin:0 0 6px;">📥 匯入記事本回報（JSON）</p>
          <p class="join-note" style="margin:0 0 10px;">把記事本留言截圖交給 AI 辨識：複製描述詞連同截圖貼給 AI，再把回的 JSON 貼上或選檔匯入。依 LINE 名稱對綁 LINE 名單配對；confidence=low 不匯入。同人同鍋合併份數、不同鍋拆「稱呼+1」佔位筆、多次留言全部計入（退單由店家處理）。</p>
          <button type="button" class="btn btn-ghost" id="pollImportPromptBtn">📋 複製 AI 描述詞</button>
          <div style="display:flex;gap:14px;margin:12px 0 8px;flex-wrap:wrap;">
            <label><input type="radio" name="pollImportMode" value="append" checked> 累積匯入</label>
            <label><input type="radio" name="pollImportMode" value="replace"> 取代匯入（清先前匯入）</label>
          </div>
          <textarea id="pollImportText" rows="5" placeholder='[{"line_name":"kai","raw_text":"昆布高湯豬肉","soup":"昆布高湯","meat":"豬肉","quantity":1,"for_name":null,"commented_at":"12/3 09:43","confidence":"high"}]' style="width:100%;box-sizing:border-box;padding:10px 12px;border:1.5px solid #ccc;border-radius:10px;font-size:.9rem;"></textarea>
          <div style="display:flex;gap:10px;margin-top:10px;flex-wrap:wrap;align-items:center;">
            <input type="file" id="pollImportFile" accept=".json,application/json,text/plain">
            <button type="button" class="btn btn-teal" id="pollImportBtn" style="flex:1;">匯入回報</button>
          </div>
          <p class="poll-join-msg" id="pollImportMsg" style="color:var(--ink);white-space:pre-wrap;"></p>
        </div>` : ""}
        ${poll.optionGroups && poll.optionGroups.length ? `<div class="poll-list" style="padding:14px;">
          <p style="font-weight:800;margin:0;">🍲 選項統計（依份數）・點選你的選擇</p>
          ${poll.optionGroups.map((g) => {
            const stat = (poll.optionStats || []).find((x) => x.name === g.name);
            return `<div class="poll-opt-group"><p class="poll-opt-name">${escHtml(g.name)}</p>
              <div class="poll-opt-chips">${g.options.map((o) => {
                const c = stat ? (stat.options.find((x) => x.name === o) || {}).count || 0 : 0;
                return `<button type="button" class="poll-opt-chip${selectedChoices[g.name] === o ? " on" : ""}" data-opt-group="${escHtml(g.name)}" data-opt-value="${escHtml(o)}">${escHtml(o)}<span class="cnt">${c}份</span></button>`;
              }).join("")}</div></div>`;
          }).join("")}
        </div>` : ""}
        <div class="poll-list">
          ${timeline.length ? timeline.map((t) => t.html).join("") : `<p class="join-note">還沒有人參加，來當第一個 +1 的人！</p>`}
        </div>
        <p class="join-note">+N 是含自己共 N 人；取消後名字會保留並顯示取消日期，可再重新參加。</p>
      `;
      document.getElementById("pollShareBtn").addEventListener("click", () =>
        sharePoll(activity || { title: "" }, poll));
      const groupBindBtn = document.getElementById("groupBindBtn");
      if (groupBindBtn) groupBindBtn.addEventListener("click", () => {
        const sel = document.getElementById("groupBindSelect");
        const gid = sel && sel.value;
        if (!gid) { alert("請先選擇要綁定的群組"); return; }
        const label = sel.options[sel.selectedIndex].textContent;
        if (groupBinding.bound) {
          if (confirm(`這個活動已綁定群組 ${groupBinding.boundGroupMasked || ""}，確定改綁到所選群組嗎？\n${label}`)) doBind(gid, true);
        } else if (confirm(`把所選群組綁定為這個活動的群組嗎？之後參加調查/報名會查核是否為該群組成員。\n${label}`)) {
          doBind(gid, false);
        }
      });
      const groupUnbindBtn = document.getElementById("groupUnbindBtn");
      if (groupUnbindBtn) groupUnbindBtn.addEventListener("click", onUnbind);
      const leaderApplyBtn = document.getElementById("leaderApplyBtn");
      if (leaderApplyBtn) leaderApplyBtn.addEventListener("click", onApplyLeader);
      const leaderApplyDismiss = document.getElementById("leaderApplyDismiss");
      if (leaderApplyDismiss) leaderApplyDismiss.addEventListener("click", () => {
        applyDismissed = true;
        render();
      });
      document.querySelectorAll("[data-opt-group]").forEach((btn) =>
        btn.addEventListener("click", () => {
          selectedChoices[btn.dataset.optGroup] = btn.dataset.optValue;
          render();
        }));
      document.querySelectorAll("[data-app-decide]").forEach((btn) =>
        btn.addEventListener("click", () =>
          onDecideLeader(btn.dataset.appUser, btn.dataset.appDecide, btn.dataset.appName)));
      const cancelBtn = document.getElementById("pollCancelBtn");
      if (cancelBtn) cancelBtn.addEventListener("click", onCancel);
      const delBtn = document.getElementById("pollDeleteBtn");
      if (delBtn) delBtn.addEventListener("click", onDelete);
      const editBtn = document.getElementById("pollEditBtn");
      if (editBtn) editBtn.addEventListener("click", () => {
        const form = document.getElementById("pollEditForm");
        form.style.display = "block";
        document.getElementById("pollEditTitle").value = poll.title;
        const getLinks = wirePollLinkFields(document.getElementById("pollEditLinks"), links);
        const getGroups = wirePollImportFields(document.getElementById("pollEditImport"),
          poll.optionGroups || null, (t) => { document.getElementById("pollEditTitle").value = t; });
        const initialBinding = poll.dayNumber
          ? { dayNumber: poll.dayNumber, placeName: poll.placeName || "", suggestionId: poll.suggestionId || null } : null;
        let getBinding = () => initialBinding;
        getActivityById(poll.activityId).then((act) => {
          if (act) getBinding = wirePollBindingFields(document.getElementById("pollEditBind"), act, initialBinding);
        }).catch(() => {});
        document.getElementById("pollEditCancel").onclick = () => { form.style.display = "none"; };
        document.getElementById("pollEditSave").onclick = async (ev) => {
          const title = document.getElementById("pollEditTitle").value.trim();
          const msg = document.getElementById("pollEditMsg");
          if (!title) { msg.textContent = "請輸入調查標題"; return; }
          const binding = getBinding();
          if (binding && !binding.placeName) { msg.textContent = "請等地點清單載入後選擇要綁定的地點"; return; }
          ev.target.disabled = true;
          try {
            await updatePoll(pollId, title, getLinks(), binding, getGroups());
            await reload();
          } catch (e) {
            msg.textContent = "修改失敗：" + (e.message || e);
            ev.target.disabled = false;
          }
        };
        form.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      const impPromptBtn = document.getElementById("pollImportPromptBtn");
      if (impPromptBtn) impPromptBtn.addEventListener("click", async () => {
        const txt = "請辨認我附上的 LINE 群組記事本留言截圖（火鍋口味回報），把每一則留言整理成 JSON 陣列輸出。\n\n規則：\n1. 只輸出 JSON 陣列，不要任何說明文字、不要 markdown code block。\n2. 每則留言一筆，不要合併、不要省略：同一個人有多則留言，每一則都各出一筆（全部計入，退單由店家處理，不要只保留最後一則）。\n3. 每筆欄位：line_name（留言者 LINE 名稱，照截圖原樣，含 emoji）、raw_text（留言原文）、soup（湯底）、meat（肉品）、quantity（這筆份數，沒寫填 1）、for_name（幫別人報時填被幫報者的名字，自己報填 null）、commented_at（留言日期時間，照截圖原樣抄如「12/3 09:43」，沒看到填 null）、note（備註，如「不要火鍋料」，留言有寫才填、沒寫填 null）、confidence（\"high\" 或 \"low\"）。\n4. soup 填湯底名稱，照留言寫法補完整：留言寫「昆布」填「昆布高湯」，「牛奶起司鍋」填「牛奶起司」，「麻油雞」填「麻油雞」。留言沒寫湯底就填 null。\n5. meat 填肉品名稱：牛肉、豬肉、雞肉、海鮮、素食等，照留言填。留言沒寫肉品就填 null。\n6. 一則留言幫多人報、或寫多種鍋：拆成多筆。一人一種鍋一筆，for_name 填那個人；同一個人同種鍋多份（例如「昆布高湯-牛肉*2人」）用 quantity 填份數，不要拆筆；不同種鍋各一筆（例如「牛奶起司牛肉 2、昆布高湯豬肉 2」拆兩筆，quantity 各 2）。\n7. 名字或內容辨認不清、湯底或肉品沒寫清楚的，confidence 填 \"low\"，不要猜、不要自己補。\n8. 截圖裡看不到的不要編造；留言者名稱被截斷就照看到的寫，confidence 填 \"low\"；留言總則數要對得上，少一則就是漏了。\n\n輸出範例：\n[{\"line_name\":\"Parker Yang\",\"raw_text\":\"昆布高湯牛肉\",\"soup\":\"昆布高湯\",\"meat\":\"牛肉\",\"quantity\":1,\"for_name\":null,\"commented_at\":\"12/1 22:16\",\"confidence\":\"high\"},{\"line_name\":\"丫山\",\"raw_text\":\"昆布高湯-牛肉*2人\",\"soup\":\"昆布高湯\",\"meat\":\"牛肉\",\"quantity\":2,\"for_name\":null,\"commented_at\":null,\"confidence\":\"high\"}]";
        try { await navigator.clipboard.writeText(txt); impPromptBtn.textContent = "✓ 已複製描述詞"; }
        catch { prompt("複製描述詞：", txt); }
      });
      const impFile = document.getElementById("pollImportFile");
      if (impFile) impFile.addEventListener("change", async () => {
        const f = impFile.files && impFile.files[0]; if (!f) return;
        document.getElementById("pollImportText").value = await f.text();
      });
      const impBtn = document.getElementById("pollImportBtn");
      if (impBtn) impBtn.addEventListener("click", async () => {
        const msg = document.getElementById("pollImportMsg");
        let entries;
        try {
          const raw = document.getElementById("pollImportText").value.trim()
            .replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
          entries = JSON.parse(raw);
          if (!Array.isArray(entries)) throw new Error("需為 JSON 陣列");
        } catch (e) { msg.textContent = "JSON 解析失敗：" + e.message; return; }
        const mode = (document.querySelector('input[name="pollImportMode"]:checked') || {}).value || "append";
        if (mode === "replace" && !confirm(`取代匯入：清掉先前匯入的回報，改匯入這 ${entries.length} 筆？本人自己填的不受影響。`)) return;
        impBtn.disabled = true;
        const agg = { imported: 0, portions: 0, matched: 0, cleared: 0, unmatched: [], skippedLow: [], badChoice: [], addedOptions: [], withCommentedAt: 0 };
        try {
          // 整批一次送：同人同鍋合併份數/異鍋拆佔位需要看到全部留言，分批會拆散同一人
          msg.textContent = `匯入中 0/${entries.length}（0%）`;
          const r = await cfApi(`/api/polls/${pollId}/import-entries`, { method: "POST", auth: true,
            body: { entries, mode, firstBatch: true } });
          agg.imported = r.imported; agg.portions = r.portions || r.imported; agg.matched = r.matched; agg.cleared = r.cleared || 0;
          agg.unmatched = r.unmatched || []; agg.skippedLow = r.skippedLow || [];
          agg.badChoice = r.badChoice || []; agg.addedOptions = r.addedOptions || []; agg.withCommentedAt = r.withCommentedAt || 0;
          msg.textContent = `完成：匯入 ${agg.imported} 筆共 ${agg.portions} 份（配對名單 ${agg.matched}，含留言時間 ${agg.withCommentedAt} 筆${agg.imported > agg.withCommentedAt ? `，無留言時間 ${agg.imported - agg.withCommentedAt} 筆` : ""}）`
            + (agg.cleared ? `，清除先前匯入 ${agg.cleared} 筆` : "")
            + (agg.unmatched.length ? `\n未配對名單（已匯入，顯示 LINE 名稱）：${agg.unmatched.join("、")}` : "")
            + (agg.skippedLow.length ? `\nlow 未匯入：${agg.skippedLow.join("、")}` : "")
            + (agg.addedOptions.length ? `\n已自動新增選項：${[...new Set(agg.addedOptions)].join("、")}` : "")
            + (agg.badChoice.length ? `\n選項對不到未匯入：${agg.badChoice.join("、")}` : "");
          await reload();
          const m2 = document.getElementById("pollImportMsg");
          if (m2) m2.textContent = msg.textContent;
        } catch (e) {
          msg.textContent = "匯入失敗：" + (e.message || e);
          impBtn.disabled = false;
        }
      });
      const sw = document.getElementById("pollStatusSwitch");
      if (sw) sw.querySelectorAll("[data-status]").forEach((btn) =>
        btn.addEventListener("click", () => onStatus(btn.dataset.status, btn)));
      paintJoinBar();
    }

    function paintJoinBar() {
      const bar = document.getElementById("pollJoinBar");
      bar.style.display = "block";
      const mine = data.entries.filter((e) => e.isMine && e.status === "active").pop();
      if (mine && !paintJoinBar.touched) {
        selectedQty = mine.qty;
        if (mine.choices) selectedChoices = { ...mine.choices };
        document.getElementById("pollNoteInput").value = mine.noteNames || "";
      }
      document.querySelectorAll("#pollQtyRow .qty").forEach((btn) =>
        btn.classList.toggle("on", Number(btn.dataset.qty) === selectedQty));
      document.getElementById("pollNoteInput").style.display = selectedQty >= 2 ? "block" : "none";
      document.getElementById("pollJoinBtn").textContent = mine ? "更新人數" : "我要參加";
    }

    async function reload() {
      data = await fetchPoll(pollId);
      // 發起人可管理自己的調查；管理者可管理任何調查（後端回 isManager，背景再確認一次）
      data.isManager = Boolean(data.poll && data.poll.isManager);
      render();
      checkIsManager(profile && profile.userId).then(({ status }) => {
        if (status === "approved" && !data.isManager) { data.isManager = true; render(); }
      }).catch(() => {});
    }

    function activityIdOf() {
      return (data && data.activity && data.activity.id) || params.get("activityId");
    }

    async function refreshGroupBinding(handleBind) {
      const actId = activityIdOf();
      if (!actId) return;
      try {
        groupBinding = await fetchGroupBinding(actId);
      } catch (e) {
        if (e.status === 503 && e.data) {
          // SQL 未跑：仍依後端回的身分顯示申請提示/管理區，實際操作時後端回 503 文案
          groupBinding = {
            bound: false, state: "unbound", schemaMissing: true, groups: [],
            isManager: Boolean(e.data.isManager), isLeader: Boolean(e.data.isLeader),
            canManage: Boolean(e.data.canManage),
            myApplicationStatus: e.data.myApplicationStatus || null,
          };
          render();
          if (handleBind && bindIntent && groupBinding.canManage && !bindHandled) {
            bindHandled = true;
            alert("群組記錄功能尚未啟用，請管理者先在 D1 執行 import-group-log SQL。");
          }
        }
        return;
      }
      if (groupBinding.isManager) {
        try { leaderApps = await fetchLeaderApplications(actId); } catch (e) { leaderApps = null; }
      }
      render();
      if (handleBind && bindIntent && !bindHandled) {
        bindHandled = true;
        handleBindIntent();
      }
    }

    function handleBindIntent() {
      if (!groupBinding || !groupBinding.canManage) return; // 非管理成員：申請提示已顯示在頁面上
      const area = document.getElementById("pollGroupArea");
      if (area) area.scrollIntoView({ behavior: "smooth", block: "center" });
      if (groupBinding.bound) {
        alert(`這個活動已綁定群組 ${groupBinding.boundGroupMasked || ""}。參加調查/報名時會查核是否為該群組成員。`);
      } else if ((groupBinding.groups || []).length) {
        alert("請在下方「群組綁定」區選擇 bot 已加入的活動群組，再按綁定。");
      } else {
        alert("尚無已記錄的群組。請先在 LINE Developers 開啟 Allow bot to join group chats，把官方帳號拉進活動群組並在群組發一則訊息，再回來綁定。");
      }
    }

    async function doBind(groupId, confirmReplace) {
      const actId = activityIdOf();
      if (!actId || !groupId) return;
      try {
        await bindActivityGroup(actId, groupId, confirmReplace);
        alert("已綁定所選群組。參加調查/報名時會查核是否為該群組成員。");
        await refreshGroupBinding(false);
      } catch (e) {
        if (e.status === 409 && !confirmReplace) {
          if (confirm("這個活動已綁定另一個群組，確定要改綁到所選群組嗎？")) doBind(groupId, true);
          return;
        }
        alert("綁定失敗：" + (e.message || e));
      }
    }

    async function onUnbind() {
      const actId = activityIdOf();
      if (!actId) return;
      if (!confirm("確定解除群組綁定嗎？已查核的標籤會保留，之後參加不再查核群組成員。")) return;
      try {
        await unbindActivityGroup(actId);
        alert("已解除群組綁定。");
        await refreshGroupBinding(false);
      } catch (e) {
        alert("解除綁定失敗：" + (e.message || e));
      }
    }

    async function onApplyLeader(ev) {
      const actId = activityIdOf();
      if (!actId) return;
      ev.target.disabled = true;
      try {
        await applyLeader(actId, profile && profile.displayName);
        groupBinding.myApplicationStatus = "pending";
        render();
        alert("已送出車長申請，待管理者審核。核准後就能選群組綁定。");
      } catch (e) {
        if (e.status === 409 && e.data && e.data.status === "pending") {
          groupBinding.myApplicationStatus = "pending";
          render();
          alert("你已申請為本次活動車長，待管理者審核。");
          return;
        }
        alert("申請失敗：" + (e.message || e));
        ev.target.disabled = false;
      }
    }

    async function onDecideLeader(userId, decision, name) {
      const actId = activityIdOf();
      if (!actId) return;
      const label = decision === "approved" ? "核准" : "拒絕";
      if (!confirm(`確定${label}「${name || "這位申請人"}」的車長申請嗎？${decision === "approved" ? "核准後他就是本次活動車長，可以綁定群組。" : ""}`)) return;
      try {
        await decideLeaderApplication(actId, userId, decision);
        alert(`已${label}車長申請。`);
        await refreshGroupBinding(false);
      } catch (e) {
        alert("審核失敗：" + (e.message || e));
      }
    }

    async function onJoin() {
      const btn = document.getElementById("pollJoinBtn");
      const msg = document.getElementById("pollJoinMsg");
      btn.disabled = true;
      msg.textContent = "";
      const groups = data.poll.optionGroups || [];
      for (const g of groups) {
        if (!selectedChoices[g.name]) { msg.textContent = `請先選擇「${g.name}」`; btn.disabled = false; return; }
      }
      try {
        await joinPoll(pollId, selectedQty,
          document.getElementById("pollNoteInput").value.trim(),
          profile && profile.displayName, groups.length ? selectedChoices : null);
        paintJoinBar.touched = false;
        await reload();
      } catch (e) {
        msg.textContent = "參加失敗：" + (e.message || e);
      } finally {
        btn.disabled = false;
      }
    }

    async function onCancel() {
      if (!confirm("確定要取消參加這個調查嗎？取消紀錄會保留在名單上。")) return;
      const btn = document.getElementById("pollCancelBtn");
      if (btn) btn.disabled = true;
      try {
        await cancelPollEntry(pollId);
        paintJoinBar.touched = false;
        await reload();
      } catch (e) {
        alert("取消失敗：" + (e.message || e));
        if (btn) btn.disabled = false;
      }
    }

    async function onStatus(status, btn) {
      if (data.poll.status === status) return;
      const label = pollStatusLabel(status);
      if (!confirm(`確定把調查狀態改為「${label}」嗎？${status !== "open" ? "會在目前最後一位下方插入分隔列，之後參加的人列在分隔線下。" : "分隔列會保留為歷史紀錄。"}`)) return;
      btn.disabled = true;
      try {
        await setPollStatus(pollId, status);
        await reload();
      } catch (e) {
        alert("改狀態失敗：" + (e.message || e));
        btn.disabled = false;
      }
    }

    async function onDelete() {
      if (!confirm("確定刪除這個調查嗎？名單與紀錄會一起刪除，無法復原。")) return;
      if (!confirm("再確認一次：真的要刪除「" + data.poll.title + "」？")) return;
      try {
        await deletePoll(pollId);
        const actId = data.activity && data.activity.id;
        if (actId) goPage("detail", { id: actId });
        else goPage("list", {});
      } catch (e) {
        alert("刪除失敗：" + (e.message || e));
      }
    }

    document.querySelectorAll("#pollQtyRow .qty").forEach((btn) =>
      btn.addEventListener("click", () => {
        selectedQty = Number(btn.dataset.qty);
        paintJoinBar.touched = true;
        paintJoinBar();
      }));
    document.getElementById("pollJoinBtn").addEventListener("click", onJoin);

    (async function main() {
      if (!pollId) {
        document.getElementById("pollContent").innerHTML = `<div class="empty">缺少調查編號</div>`;
        return;
      }
      try {
        profile = await requireLogin();
      } catch (e) {
        document.getElementById("pollContent").innerHTML =
          `<div class="empty">需要 LINE 登入才能查看調查名單與 +1</div>`;
        return;
      }
      try {
        await reload();
        recordShareTokenClick(); // 分享卡 token 點擊記錄
        recordPageOpen(activityIdOf(), "poll_open", data && data.poll ? data.poll.title : "");
        // 群組綁定狀態/車長申請提示；bind=1（管理按鈕）時引導選群組綁定
        refreshGroupBinding(true).catch(() => {});
        // 店家選單身分（火鍋/選項調查才顯示，背景讀不擋名單）
        const shopActId = activityIdOf();
        if (shopActId && data.poll.optionGroups && data.poll.optionGroups.length) {
          cfApi(`/api/activities/${encodeURIComponent(shopActId)}/shop-status`, { auth: true })
            .then((r) => { shopStatus = r; render(); })
            .catch(() => { shopStatus = { isManager: false, isShop: false, application: null }; render(); });
        }
      } catch (e) {
        document.getElementById("pollContent").innerHTML =
          `<div class="empty">調查讀取失敗：${escHtml(e.message || e)}</div>`;
      }
    })();
  },
};
