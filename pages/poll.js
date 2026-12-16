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
  ].join(""),
  html: `<div class="topbar topbar-compact"><div><span class="eyebrow">Poll</span></div></div>
<div class="poll-wrap" id="pollContent"><div class="loading">讀取調查中…</div></div>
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
    let profile = null;
    let data = null;
    let selectedQty = 1;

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
      const creator = e.isCreator ? `<span class="poll-creator-badge">發起人</span>` : "";
      const rejoin = e.rejoinedFrom
        ? `<div class="poll-rejoin">${shortDate(e.rejoinedFrom)} 取消後再參加</div>` : "";
      const cancelBadge = cancelled
        ? `<span class="poll-cancel-date">${shortDate(e.cancelledAt)} 已取消</span>` : "";
      const cancelBtn = (!cancelled && e.isMine)
        ? `<button type="button" class="poll-cancel-btn" id="pollCancelBtn">取消</button>` : "";
      return `<div class="poll-row${cancelled ? " poll-row-cancelled" : ""}">
        ${seqHtml}
        <div class="poll-name">${escHtml(e.displayName || "（未留名）")}${creator}${note} <span class="poll-qty">+${e.qty}</span>${rejoin}</div>
        ${cancelBadge}${cancelBtn}
      </div>`;
    }

    function dividerRow(ev) {
      const label = ev.type === "booked" ? "已訂位" : "結束調查";
      return `<div class="poll-divider${ev.type === "booked" ? " poll-divider-booked" : ""}">
        <span>${fullDate(ev.createdAt)} ${label}${ev.total != null ? `（共 ${ev.total} 人）` : ""}</span>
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
        <p class="poll-total">共 ${poll.total} 人（${poll.groups} 組）${poll.myQty ? `・我已 +${poll.myQty}` : ""}</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button type="button" class="btn btn-teal" id="pollShareBtn" style="flex:1;">分享給好友</button>
          ${canManage ? `<button type="button" class="btn btn-ghost" id="pollEditBtn">✏️ 修改調查</button>
          <button type="button" class="btn btn-ghost poll-danger" id="pollDeleteBtn">刪除調查</button>` : ""}
        </div>
        ${canManage ? `<div id="pollEditForm" style="display:none;text-align:left;margin-top:14px;">
          <label style="display:block;font-size:.85rem;font-weight:700;margin:0 0 6px;">調查標題</label>
          <input id="pollEditTitle" type="text" maxlength="100" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1.5px solid #ccc;border-radius:10px;font-size:1rem;">
          <label style="display:block;font-size:.85rem;font-weight:700;margin:12px 0 0;">連結（IG／YouTube／Map，可多個）</label>
          <div id="pollEditLinks">${pollLinkFieldsHtml()}</div>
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
        <div class="poll-list">
          ${timeline.length ? timeline.map((t) => t.html).join("") : `<p class="join-note">還沒有人參加，來當第一個 +1 的人！</p>`}
        </div>
        <p class="join-note">+N 是含自己共 N 人；取消後名字會保留並顯示取消日期，可再重新參加。</p>
      `;
      document.getElementById("pollShareBtn").addEventListener("click", () =>
        sharePoll(activity || { title: "" }, poll));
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
        document.getElementById("pollEditCancel").onclick = () => { form.style.display = "none"; };
        document.getElementById("pollEditSave").onclick = async (ev) => {
          const title = document.getElementById("pollEditTitle").value.trim();
          const msg = document.getElementById("pollEditMsg");
          if (!title) { msg.textContent = "請輸入調查標題"; return; }
          ev.target.disabled = true;
          try {
            await updatePoll(pollId, title, getLinks());
            await reload();
          } catch (e) {
            msg.textContent = "修改失敗：" + (e.message || e);
            ev.target.disabled = false;
          }
        };
        form.scrollIntoView({ behavior: "smooth", block: "center" });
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
        document.getElementById("pollNoteInput").value = mine.noteNames || "";
      }
      document.querySelectorAll("#pollQtyRow .qty").forEach((btn) =>
        btn.classList.toggle("on", Number(btn.dataset.qty) === selectedQty));
      document.getElementById("pollNoteInput").style.display = selectedQty >= 2 ? "block" : "none";
      document.getElementById("pollJoinBtn").textContent = mine ? "更新人數" : "我要參加";
    }

    async function reload() {
      data = await fetchPoll(pollId);
      // 發起人必為管理者；其他管理者也給狀態/刪除權限，背景確認
      data.isManager = false;
      render();
      checkIsManager(profile && profile.userId).then(({ status }) => {
        if (status === "approved" && !data.isManager) { data.isManager = true; render(); }
      }).catch(() => {});
    }

    async function onJoin() {
      const btn = document.getElementById("pollJoinBtn");
      const msg = document.getElementById("pollJoinMsg");
      btn.disabled = true;
      msg.textContent = "";
      try {
        await joinPoll(pollId, selectedQty,
          document.getElementById("pollNoteInput").value.trim(),
          profile && profile.displayName);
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
      } catch (e) {
        document.getElementById("pollContent").innerHTML =
          `<div class="empty">調查讀取失敗：${escHtml(e.message || e)}</div>`;
      }
    })();
  },
};
