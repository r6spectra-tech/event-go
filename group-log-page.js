/* 群組記錄頁（管理者）：bot 進過哪些群組、各群組看過哪些 userId、
   webhook 事件與分享 token 點擊記錄。資料來自 GET /api/admin/group-log。
   groupId/userId 只顯示尾碼遮罩。 */
let currentProfile = null;
const EVENT_LABEL = {
  join: "bot 加入群組", leave: "bot 離開群組",
  memberJoined: "成員加入", memberLeft: "成員離開", message: "群組發言",
};
const PURPOSE_LABEL = {
  activity_detail: "活動詳情", poll: "查看調查名單", poll_manage: "調查管理",
  manager_share: "管理者分享・活動", manager_share_poll: "管理者分享・調查",
  manager_share_poll_manage: "管理者分享・調查管理",
};
function purposeLabel(p) {
  if (/^manager_share_itinerary_day_(\d+)$/.test(p || "")) return `管理者分享・第 ${RegExp.$1} 天行程`;
  if (/^itinerary_day_(\d+)$/.test(p || "")) return `第 ${RegExp.$1} 天行程`;
  return PURPOSE_LABEL[p] || p;
}
const CONTEXT_LABEL = {
  group: "群組", room: "多人聊天", utou: "一對一", external: "外部瀏覽器", none: "未知",
};
function escHtml(v) {
  return String(v == null ? "" : v).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
async function load(refresh) {
  const app = document.getElementById("app");
  try {
    const data = await fetchGroupLog(refresh);
    render(data);
  } catch (e) {
    app.innerHTML = `<div class="empty">讀取失敗：${escHtml(e.message || e)}<br>
      若是尚未啟用，請先在 D1 執行 import-group-log SQL，再把官方帳號拉進群組測試。<br>
      <button class="btn btn-primary" id="retryBtn" style="margin-top:12px;">重新讀取</button></div>`;
    document.getElementById("retryBtn").addEventListener("click", () => {
      app.innerHTML = `<div class="loading">讀取群組記錄中…</div>`;
      load();
    });
  }
}
function render(data) {
  const app = document.getElementById("app");
  const groupsHtml = data.groups.length ? data.groups.map((g, gi) => `
    <div class="panel">
      <p class="panel-title" style="display:flex;align-items:center;gap:10px;">
        ${g.pictureUrl ? `<img src="${escHtml(g.pictureUrl)}" alt="" style="width:36px;height:36px;border-radius:50%;object-fit:cover;flex:none;">` : ""}
        <span>${escHtml(g.groupName || `群組 ${g.groupMasked}`)}</span>
        <span class="tag">${g.botPresent ? "bot 在群內" : "bot 已離群"}</span></p>
      <p style="font-size:.95rem;margin:0 0 6px;">
        ${g.memberCount != null
          ? `群組 <strong>${g.memberCount}</strong> 人｜已取得 ID <strong>${g.seenInGroup}</strong> 人${
              g.seenLeft ? `（曾取得含離群 ${g.seenTotal} 人）` : ""}${
              g.missingCount != null ? `｜還差 <strong>${g.missingCount}</strong> 人未取得` : ""}`
          : `群組人數未知（bot 離群或查詢失敗）｜已取得 ID <strong>${g.seenInGroup}</strong> 人${
              g.seenLeft ? `（曾取得含離群 ${g.seenTotal} 人）` : ""}`}
        ${g.summaryUpdatedAt ? `<span style="color:#999;font-size:.8rem;">｜人數更新 ${escHtml(g.summaryUpdatedAt)}</span>` : ""}
      </p>
      <p style="font-size:.85rem;color:#666;margin:0 0 8px;">
        群組 ${escHtml(g.groupMasked)}｜
        首次記錄 ${escHtml(g.firstSeenAt)}｜最後活動 ${escHtml(g.lastSeenAt)}
        ${g.joinedAt ? `｜bot 加入 ${escHtml(g.joinedAt)}` : ""}
        ${g.leftAt ? `｜bot 離開 ${escHtml(g.leftAt)}` : ""}
        ${g.boundActivities.length
          ? `<br>已綁定活動：${g.boundActivities.map((b) =>
              `${escHtml(b.activityTitle || b.activityId)}
               <button class="btn btn-ghost" data-unbind-activity="${escHtml(b.activityId)}"
                 data-unbind-title="${escHtml(b.activityTitle || b.activityId)}">解除綁定</button>`).join("、")}`
          : "<br>尚未綁定活動"}
      </p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:0 0 10px;">
        <select id="bindSel-${gi}" style="flex:1;min-width:180px;padding:8px;border:1.5px solid rgba(23,35,61,.25);border-radius:8px;background:#fff;">
          <option value="">選擇要綁定的進行中活動…</option>
          ${(data.activities || [])
            .filter((a) => !g.boundActivities.some((b) => b.activityId === a.activityId))
            .map((a) => `<option value="${escHtml(a.activityId)}"
              data-bound-masked="${escHtml(a.boundGroupMasked || "")}"
              data-title="${escHtml(a.title || a.activityId)}">${escHtml(a.title || a.activityId)}${
              a.dateText || a.eventDate ? `（${escHtml(a.dateText || a.eventDate)}）` : ""}${
              a.boundGroupMasked ? `｜已綁其他群組 ${escHtml(a.boundGroupMasked)}` : ""}</option>`).join("")}
        </select>
        <button class="btn btn-primary" data-bind-group="${escHtml(g.groupId)}" data-bind-sel="bindSel-${gi}">綁定活動</button>
      </div>
      ${g.members.length ? `<div>${g.members.map((m) => `
        <div style="display:flex;gap:8px;align-items:baseline;padding:7px 0;border-top:1px solid rgba(23,35,61,.1);">
          <div style="flex:1;min-width:0;">
            <strong>${escHtml(m.displayName || "（名稱未查得）")}</strong>
            <span style="color:#999;font-size:.8rem;">userId ${escHtml(m.userMasked)}</span>
            <div style="font-size:.8rem;color:#777;">
              首次 ${escHtml(m.firstSeenAt)}｜最後 ${escHtml(m.lastSeenAt)}｜發言 ${m.messageCount} 次｜來源 ${escHtml(m.source || "-")}
              ${m.leftAt ? `｜已離群 ${escHtml(m.leftAt)}` : ""}
            </div>
          </div>
        </div>`).join("")}</div>`
        : `<p style="color:#999;font-size:.88rem;">還沒記錄到成員：在群組發一則訊息，或等成員加入/參加調查查核後會出現。</p>`}
    </div>`).join("")
    : `<div class="panel"><p class="panel-title">尚無群組記錄</p>
       <p style="line-height:1.7;">先在 LINE Developers → Messaging API 開啟
       <strong>Allow bot to join group chats</strong>，把官方帳號拉進活動群組，
       再在群組發一則訊息，回來重新整理就會看到群組與發言者 userId 記錄。</p></div>`;
  const eventsHtml = data.events.length ? data.events.map((e) => `
    <div style="display:flex;gap:8px;padding:6px 0;border-top:1px solid rgba(23,35,61,.1);font-size:.88rem;">
      <span style="flex:1;">${escHtml(EVENT_LABEL[e.type] || e.type)}｜群組 ${escHtml(e.groupMasked)}${e.userMasked ? `｜userId ${escHtml(e.userMasked)}` : ""}</span>
      <span style="color:#999;">${escHtml(e.createdAt)}</span>
    </div>`).join("") : `<p style="color:#999;">尚無事件</p>`;
  const boundHtml = (data.boundMembers || []).length ? data.boundMembers.map((m) => `
    <div style="display:flex;gap:8px;align-items:center;padding:6px 0;border-top:1px solid rgba(23,35,61,.1);font-size:.88rem;">
      <span style="flex:1;">${escHtml(m.displayName || "（未留名）")}（${escHtml(m.userMasked)}）
        ｜${escHtml(m.activityTitle || m.activityId)}
        ｜${m.source === "group" ? "群組查核確認" : "點卡綁定"} ${escHtml(m.boundAt)}
        ${m.checkedAt ? `｜最後查核 ${escHtml(m.checkedAt)}` : ""}</span>
      <button class="btn btn-ghost" data-remove-member="${escHtml(m.activityId)}|${escHtml(m.userId)}">移除</button>
    </div>`).join("") : `<p style="color:#999;">尚無成員資格記錄（群友查看活動詳情/當日行程會自動查核記錄，管理者分享卡點開也會綁定）</p>`;
  // 管理者分享 token＋最近點擊整合：依 token 分群，預設收合，標題顯示點擊筆數
  const tokenGroupsHtml = (data.tokenGroups || []).length ? data.tokenGroups.map((g) => `
    <details style="border-top:1px solid rgba(23,35,61,.1);padding:6px 0;">
      <summary style="cursor:pointer;font-size:.88rem;line-height:1.6;">
        ${escHtml(purposeLabel(g.purpose))}｜${escHtml(g.activityTitle || g.activityId)}
        ${g.createdByName ? `｜${escHtml(g.createdByName)} 分享` : ""}${g.createdAt ? ` ${escHtml(g.createdAt)}` : ""}
        ｜<strong>點擊 ${g.clickTotal} 筆</strong>
        ${g.expiresAt ? `｜${escHtml(g.expiresAt)} 失效` : ""}
        ${g.revokedAt ? `｜<strong style="color:#D8572A;">已撤銷 ${escHtml(g.revokedAt)}</strong>` : ""}
      </summary>
      <div style="margin:4px 0 2px 14px;">
        ${g.clicks.length ? g.clicks.map((c) => `
          <div style="display:flex;gap:8px;padding:5px 0;border-top:1px dashed rgba(23,35,61,.12);font-size:.86rem;">
            <span style="flex:1;">${escHtml(c.displayName || "（未留名）")}（${escHtml(c.userMasked)}）
              ｜從${escHtml(CONTEXT_LABEL[c.contextType] || c.contextType)}點開</span>
            <span style="color:#999;">${escHtml(c.clickedAt)}</span>
          </div>`).join("")
          : `<p style="color:#999;font-size:.86rem;margin:4px 0;">尚無點擊</p>`}
        ${g.clickTotal > g.clicks.length ? `<p style="color:#999;font-size:.8rem;margin:4px 0;">僅列最近 ${g.clicks.length} 筆</p>` : ""}
        ${g.revokedAt ? "" : `<button class="btn btn-ghost" data-revoke-token="${escHtml(g.token)}" style="margin-top:6px;">撤銷這顆 token</button>`}
      </div>
    </details>`).join("")
    : `<p style="color:#999;">尚無管理者分享 token（管理者分享活動/行程/調查卡後會出現，點開後點擊依 token 分群記錄）</p>`;
  app.innerHTML = `
    <div class="panel">
      <p class="panel-title">操作</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap;">
        <button class="btn btn-primary" id="reloadBtn">重新整理</button>
        <button class="btn btn-ghost" id="refreshNamesBtn">補查成員顯示名稱</button>
      </div>
      <p id="opMsg" style="font-size:.85rem;color:#666;margin:8px 0 0;"></p>
    </div>
    ${groupsHtml}
    <div class="panel"><p class="panel-title">最近群組事件</p>${eventsHtml}</div>
    <div class="panel"><p class="panel-title">成員資格記錄</p>${boundHtml}</div>
    <div class="panel"><p class="panel-title">管理者分享 token・最近點擊（依 token 分群）</p>${tokenGroupsHtml}</div>`;
  document.getElementById("reloadBtn").addEventListener("click", () => load(true));
  app.querySelectorAll("[data-bind-group]").forEach((btn) => btn.addEventListener("click", async () => {
    const sel = document.getElementById(btn.dataset.bindSel);
    const activityId = sel && sel.value;
    if (!activityId) { alert("請先選擇要綁定的活動"); return; }
    const opt = sel.options[sel.selectedIndex];
    const title = (opt && opt.dataset.title) || activityId;
    const boundMasked = opt && opt.dataset.boundMasked;
    if (boundMasked && !confirm(`「${title}」已綁定其他群組（${boundMasked}），確定改綁到這個群組嗎？`)) return;
    btn.disabled = true;
    try {
      await bindActivityGroup(activityId, btn.dataset.bindGroup, Boolean(boundMasked));
      await load();
    } catch (e) { alert("綁定失敗：" + (e.message || e)); btn.disabled = false; }
  }));
  app.querySelectorAll("[data-unbind-activity]").forEach((btn) => btn.addEventListener("click", async () => {
    if (!confirm(`解除「${btn.dataset.unbindTitle}」與這個群組的綁定？解除後群組成員資格查核停止（點卡綁定不受影響）。`)) return;
    btn.disabled = true;
    try { await unbindActivityGroup(btn.dataset.unbindActivity); await load(); }
    catch (e) { alert("解除失敗：" + (e.message || e)); btn.disabled = false; }
  }));
  app.querySelectorAll("[data-remove-member]").forEach((btn) => btn.addEventListener("click", async () => {
    const [activityId, userId] = btn.dataset.removeMember.split("|");
    if (!confirm("移除這位綁定成員？移除後他失去這筆成員資格（下次查看詳情/當日行程會重新查核）。")) return;
    btn.disabled = true;
    try { await removeBoundMember(activityId, userId); await load(); }
    catch (e) { alert("移除失敗：" + (e.message || e)); btn.disabled = false; }
  }));
  app.querySelectorAll("[data-revoke-token]").forEach((btn) => btn.addEventListener("click", async () => {
    if (!confirm("撤銷這顆分享 token？撤銷後再點該卡不再綁定成員（已綁定者不受影響）。")) return;
    btn.disabled = true;
    try { await revokeShareToken(btn.dataset.revokeToken); await load(); }
    catch (e) { alert("撤銷失敗：" + (e.message || e)); btn.disabled = false; }
  }));
  document.getElementById("refreshNamesBtn").addEventListener("click", async (ev) => {
    ev.target.disabled = true;
    const msg = document.getElementById("opMsg");
    try {
      const r = await refreshGroupLogNames();
      msg.textContent = `已查 ${r.checked} 位，補上 ${r.updated} 位顯示名稱。`;
      await load();
    } catch (e) {
      msg.textContent = "補查失敗：" + (e.message || e);
      ev.target.disabled = false;
    }
  });
}
function renderContent(profile) {
  currentProfile = profile;
  document.getElementById("app").innerHTML = `<div class="loading">讀取群組記錄中…</div>`;
  load();
}
guardManagerPage(document.getElementById("app"), renderContent);
