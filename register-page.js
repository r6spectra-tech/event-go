/* register.html 頁面 script 的可讀 source（2026-12-16 由打包版還原）。
   改完要用 terser -c -m 重新打包進 register.html 的最後一個 script 區塊，
   不要直接在 HTML 裡改 minified。 */
const params = getRealQueryParams(),
  activityId = params.get("activityId"),
  view = params.get("view") || "payInfo";
let activity = null,
  profile = null;
function methodLabel(e) {
  return { transfer: "轉帳匯款", linepay: "LINE PAY", cash: "現金" }[e] || e;
}
function copyText(e) {
  navigator.clipboard?.writeText(e).then(
    () => alert("已複製：" + e),
    () => prompt("請手動複製：", e),
  );
}
function renderPayInfo() {
  const e = document.getElementById("app"),
    bankText = [[activity.bankCode, activity.bankName].filter(Boolean).join(" "), activity.bankAccount, activity.bankHolder ? "戶名：" + activity.bankHolder : ""].filter(Boolean).join("\n") || activity.bankInfo,
    t = bankText
      ? `<div class="field mt-2">\n         <div class="copy-field">\n           <span class="copy-text">${bankText}</span>\n           <button type="button" class="btn btn-ghost" id="copyBankBtn" style="padding: 8px 12px;">📋 複製帳號</button>\n         </div>\n         <div class="notice-box">\n           ⭐ 匯款後請記得點下方按鈕進行「已支付登記」並填寫帳號後 5 碼。\n         </div>\n       </div>`
      : '<div class="text-small" style="color:#999;">主辦人尚未設定匯款帳號資訊。</div>',
    n = activity.organizerLineUrl
      ? `<div class="field">\n         <a class="btn btn-teal btn-block" href="${activity.organizerLineUrl}" target="_blank" rel="noopener">\n           <span style="font-weight:900; margin-right:8px;">LINE Pay</span> 前往轉帳\n         </a>\n         <p class="text-small mt-2" style="text-align:center;">請先加主辦人 LINE 好友，再進行轉帳</p>\n       </div>`
      : '<p class="text-small" style="color:#999;">主辦人尚未設定 LINE Pay 連結。</p>';
  ((e.innerHTML = `\n    <div class="activity-header">\n        <span class="eyebrow">${activity.date}</span>\n        <h2 class="panel-title" style="border:none; padding:0; margin-top:4px;">${activity.title}</h2>\n        <p style="font-size:1.2rem; font-weight:900; margin:10px 0 0 0;">應付費用：NT$ ${activity.price || "-"}</p>\n    </div>\n\n    <div class="panel">\n      <h3 class="panel-title" style="display:flex; align-items:center; gap:6px;">\n        <span>💳</span> 請選擇以下<strong>其中一種方式</strong>完成付款\n      </h3>\n      <p class="text-small" style="color:var(--text-secondary); margin-bottom: 16px;">完成付款後，別忘了點擊下方按鈕回報登記。</p>\n\n      \x3c!-- 方式一：轉帳匯款 --\x3e\n      <div style="border: 2px solid var(--border); border-radius: var(--radius-md); padding: 16px; margin-bottom: 14px; background: #fafafa;">\n        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">\n          <span style="font-weight: 700; font-size: 0.95rem;">選項 A：轉帳匯款</span>\n          <span style="font-size: 0.75rem; background: #e0e0e0; padding: 2px 8px; border-radius: 10px;">ATM / 網銀</span>\n        </div>\n        <div class="text-small" style="margin-bottom: 4px;">匯款銀行與帳號：</div>\n        ${t}\n      </div>\n\n      \x3c!-- 分隔提示 --\x3e\n      <div style="text-align: center; margin: 10px 0; position: relative;">\n        <span style="background: white; padding: 0 12px; font-size: 0.8rem; color: #999; position: relative; z-index: 1;">或者</span>\n        <div style="position: absolute; top: 50%; left: 0; right: 0; height: 1px; background: var(--border); z-index: 0;"></div>\n      </div>\n\n      \x3c!-- 方式二：LINE Pay --\x3e\n      <div style="border: 2px solid var(--border); border-radius: var(--radius-md); padding: 16px; margin-top: 14px; background: #fafafa;">\n        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">\n          <span style="font-weight: 700; font-size: 0.95rem;">選項 B：LINE Pay 轉帳</span>\n          <span style="font-size: 0.75rem; background: #e0f2f1; color: var(--teal); padding: 2px 8px; border-radius: 10px;">線上支付</span>\n        </div>\n        ${n}\n      </div>\n    </div>\n\n    <div style="margin-top: 20px;">\n      <a class="btn btn-primary btn-block" id="goFormBtn" style="margin-bottom: 10px; padding: 14px;">✏️ 我已付款，前往登記帳號後 5 碼</a>\n      <a class="btn btn-ghost btn-block" id="goDetailBtn">📄 返回活動詳情</a>\n    </div>\n  `),
    bankText &&
      document
        .getElementById("copyBankBtn")
        .addEventListener("click", () =>
          copyText(String(activity.bankAccount || bankText).replace(/\D/g, "") || bankText)),
    document.getElementById("goFormBtn").addEventListener("click", () => {
      location.href = `register.html?activityId=${encodeURIComponent(activityId)}&view=payForm`;
    }),
    document.getElementById("goDetailBtn").addEventListener("click", () => {
      location.href = `index.html?page=detail&id=${encodeURIComponent(activityId)}`;
    }));
}
async function renderPayForm() {
  const e = document.getElementById("app");
  let t = null;
  try {
    t = await apiGetMyPayment(activityId, profile.userId);
  } catch (e) {
    console.warn(e);
  }
  e.innerHTML = `\n    <div class="activity-header">\n        <span class="eyebrow">Payment Form</span>\n        <h2 class="panel-title" style="border:none; padding:0; margin-top:4px;">已支付登記</h2>\n    </div>\n\n    <div class="panel">\n      <div class="text-small" style="margin-bottom: 16px;">活動：${activity.date}｜${activity.title}</div>\n\n      <div class="field">\n        <label class="field-label">請選擇支付方式</label>\n        <select id="method">\n          <option value="transfer">轉帳匯款</option>\n          <option value="linepay">LINE PAY</option>\n          <option value="cash">現金</option>\n        </select>\n      </div>\n      <div class="field" id="last4Field">\n        <label class="field-label">轉帳（匯款）銀行帳號後 5 碼</label>\n        <input type="text" id="last4" maxlength="5" inputmode="numeric" placeholder="例如 12345">\n      </div>\n      <div class="field">\n        <label class="field-label">匯款人姓名</label>\n        <input type="text" id="payerName" value="${profile.displayName || ""}">\n      </div>\n\n      <button class="btn btn-primary btn-block mt-4" id="submitBtn">送出登記</button>\n      <p id="msg" class="text-small mt-2" style="text-align:center; color:var(--stamp);"></p>\n    </div>\n  `;
  const n = document.getElementById("method"),
    i = document.getElementById("last4Field");
  function a() {
    i.style.display = "transfer" === n.value ? "block" : "none";
  }
  (n.addEventListener("change", a),
    a(),
    t &&
      ((n.value = t.method || "transfer"),
      (document.getElementById("last4").value = t.last4 || ""),
      (document.getElementById("payerName").value =
        t.displayName || profile.displayName || ""),
      a(),
      (document.getElementById("msg").textContent =
        `💡 您於 (${t.updatedAt}) 登記過，重新送出將會覆蓋更新。`)),
    ["transfer", "linepay", "cash"].includes(params.get("method")) &&
      ((n.value = params.get("method")), a()),
    document.getElementById("submitBtn").addEventListener("click", async () => {
      const t = n.value,
        i = document.getElementById("last4").value.trim(),
        a = document.getElementById("payerName").value.trim();
      if ("transfer" === t && !/^\d{5}$/.test(i))
        return void alert("請輸入正確的銀行帳號後 5 碼（5 位數字）");
      const s = document.getElementById("submitBtn");
      ((s.disabled = !0), (s.textContent = "送出中…"));
      try {
        (await apiSubmitPayment(
          activityId,
          profile.userId,
          a,
          t,
          "transfer" === t ? i : "",
        ),
          (e.innerHTML = `\n        <div class="panel" style="text-align:center; padding: 40px 24px;">\n          <span class="success-icon">✅</span>\n          <h3 style="margin: 0 0 8px 0; font-size: 1.25rem;">登記完成</h3>\n          <p class="text-small" style="margin-bottom: 24px;">${activity.title}｜${methodLabel(t)}</p>\n          <a class="btn btn-ghost btn-block" href="index.html?page=detail&id=${encodeURIComponent(activityId)}">返回活動詳情</a>\n        </div>\n      `));
      } catch (e) {
        (alert("送出失敗：" + e.message),
          (s.disabled = !1),
          (s.textContent = "送出登記"));
      }
    }));
}
async function renderPayShare() {
  await fillPaymentInfo(activity);
  const e = document.getElementById("app");
  e.innerHTML = `
    <div class="panel" style="text-align:center; padding: 36px 24px;">
      <h3 style="margin: 0 0 8px 0; font-size: 1.25rem;">📣 分享匯款通知</h3>
      <p class="text-small" style="margin-bottom: 24px;">${activity.date || ""}｜${activity.title}<br>選擇好友或群組，分享同一份繳費卡。</p>
      <button class="btn btn-primary btn-block" id="payShareBtn">選擇好友／群組分享</button>
      <a class="btn btn-ghost btn-block" style="margin-top:10px;" href="index.html?page=detail&id=${encodeURIComponent(activityId)}">返回活動詳情</a>
    </div>`;
  document.getElementById("payShareBtn").addEventListener("click", () => sharePaymentNotice(activity));
  // 開頁直接觸發分享選單；取消或失敗時保留按鈕可再按
  setTimeout(() => sharePaymentNotice(activity), 350);
}
let regListNameMap = {};
function paintRegistrationList(e) {
  const t = document.getElementById("regList");
  e && e.length
    ? (t.innerHTML =
        `<div style="background: #f9f9f9; padding: 8px 16px; font-size: 0.8rem; color: var(--text-secondary); border-bottom: 1px solid var(--border);">共 ${e.length} 人已報名</div>` +
        e
          .map(
            (e) =>
              `\n    <div class="waitlist-row" style="display:flex;justify-content:space-between;align-items:center;gap:10px;">\n      <div>\n        <div class="name">${shortNameHtml(resolveDisplayName(e, regListNameMap))}${groupCheckBadgeHtml(e.groupCheck || (e.inGroup ? "member" : null), e.memberSource)}</div>\n        <div class="meta">報名時間：${e.joinedAt}</div>${e.delay ? `<div class="meta" style="color:#e08a00;">🚶 第 ${e.delay.roundNumber} 次報到｜${e.delay.busLabel} 車項次${e.delay.rosterNumber}｜${(delayTimeParts(e.delay) || {}).hhmm || ""} 回報晚到約 ${e.delay.delayMinutes} 分鐘</div>` : ""}\n      </div>${delayBadgeHtml(e.delay)}\n    </div>\n  `,
          )
          .join(""))
    : (t.innerHTML =
        '<div class="empty" style="border:none;">目前還沒有人報名</div>');
}
async function loadRegistrationList(e) {
  const t = document.getElementById("regList");
  t.innerHTML =
    '<div class="welcome-loader" style="padding: 20px;"><div class="spinner-pulse"></div></div>';
  try {
    paintRegistrationList(
      await apiGetRegistrations(profile.userId, activityId),
    );
  } catch (n) {
    t.innerHTML = `<div class="empty" style="border:none; color:var(--stamp);">讀取失敗：${n.message}</div>`;
  }
}
async function renderRegistrations() {
  const e = document.getElementById("app"),
    { status: t } = await checkIsManager(profile.userId);
  "approved" === t
    ? ((e.innerHTML = `\n    <div class="panel">\n      <h3 class="panel-title">📝 報名名單</h3>\n      <div class="text-small" style="margin-bottom: 12px;">${activity.date}｜${activity.title}</div>\n      <button class="btn btn-ghost btn-block" id="refreshRegBtn">🔄 重新整理（強制向伺服器查詢最新）</button>\n      <div id="regList" style="margin-top:16px; border: 1px solid var(--border); border-radius: var(--radius-sm); overflow:hidden;"></div>\n    </div>\n  `),
      document
        .getElementById("refreshRegBtn")
        .addEventListener("click", () => loadRegistrationList(!0)),
      loadRegistrationList(!1))
    : (e.innerHTML = '<div class="empty">🔒 此頁面僅限核准管理者使用</div>');
}
async function renderPayAdmin() {
  await fillPaymentInfo(activity);
  const e = document.getElementById("app"),
    { status: t } = await checkIsManager(profile.userId);
  "approved" === t
    ? ((e.innerHTML = `\n    <div class="panel">\n      <h3 class="panel-title">🛡️ 匯款通知／支付登記管理</h3>\n      <div class="text-small" style="margin-bottom: 12px;">${activity.date}｜${activity.title}｜費用 NT$ ${activity.price || "-"}</div>\n      ${(activity.bankInfo || activity.bankAccount) ? "" : '<div class="notice-box">⚠️ 這個活動還沒設定匯款帳號（請至「編輯活動」補上），通知內將只會顯示 LINE Pay 選項。</div>'}\n      <div style="display: flex; flex-direction: column; gap: 8px; margin-top: 16px;">\n        <button class="btn btn-primary btn-block" id="sendBtn">📣 分享匯款通知（選好友／群組）</button>\n        <button class="btn btn-ghost btn-block" id="refreshBtn">🔄 重新整理名單</button>\n      </div>\n      <div id="list" style="margin-top:16px; border: 1px solid var(--border); border-radius: var(--radius-sm); overflow:hidden;"></div>\n    </div>\n  `),
      document
        .getElementById("sendBtn")
        .addEventListener("click", () => sharePaymentNotice(activity)),
      document
        .getElementById("refreshBtn")
        .addEventListener("click", () => loadPaymentList(!0)),
      loadPaymentList())
    : (e.innerHTML = '<div class="empty">🔒 此頁面僅限核准管理者使用</div>');
}
let payListNameMap = {};
function paintPaymentList(e) {
  const t = document.getElementById("list");
  e && e.length
    ? (t.innerHTML =
        `<div style="background: #f9f9f9; padding: 8px 16px; font-size: 0.8rem; color: var(--text-secondary); border-bottom: 1px solid var(--border);">共 ${e.length} 人已登記</div>` +
        e
          .map(
            (e) =>
              `\n    <div class="waitlist-row">\n      <div>\n        <div class="name">${resolveDisplayName(e, payListNameMap)}</div>\n        <div class="meta">${methodLabel(e.method)}${e.last4 ? "／" + (String(e.last4).length === 4 ? "末 4 碼（舊）" : "後 5 碼") + " <span style='font-family:monospace; font-weight:bold; color:#333;'>" + e.last4 + "</span>" : ""}｜${e.updatedAt}</div>\n      </div>\n    </div>\n  `,
          )
          .join(""))
    : (t.innerHTML =
        '<div class="empty" style="border:none;">目前還沒有人登記支付</div>');
}
async function loadPaymentList(e) {
  const t = document.getElementById("list");
  t.innerHTML =
    '<div class="welcome-loader" style="padding: 20px;"><div class="spinner-pulse"></div></div>';
  try {
    paintPaymentList(await apiGetPayments(profile.userId, activityId));
  } catch (n) {
    t.innerHTML = `<div class="empty" style="border:none; color:var(--stamp);">讀取失敗：${n.message}</div>`;
  }
}
function fmtHM(e) {
  return `${String(e.getHours()).padStart(2, "0")}:${String(e.getMinutes()).padStart(2, "0")}`;
}
function hmToDate(e) {
  const [t, n] = e.split(":").map(Number),
    i = new Date();
  return (i.setHours(t, n, 0, 0), i);
}
function roundUpToNextHalfHour(e) {
  const t = new Date(e);
  return (
    t.setSeconds(0, 0),
    t.getMinutes() < 30
      ? t.setMinutes(30)
      : (t.setMinutes(0), t.setHours(t.getHours() + 1)),
    t
  );
}
function roundUpToNextHour(e) {
  const t = new Date(e);
  return (t.setSeconds(0, 0), t.setMinutes(0), t.setHours(t.getHours() + 1), t);
}
function nextHalfOrHourDate() {
  return roundUpToNextHalfHour(new Date());
}
function defaultCheckinWindow() {
  return { startStr: fmtHM(nextHalfOrHourDate()) };
}
async function renderCheckinAdmin() {
  const e = document.getElementById("app"),
    { status: t } = await checkIsManager(profile.userId);
  if ("approved" !== t)
    return void (e.innerHTML =
      '<div class="empty">🔒 此頁面僅限核准管理者使用</div>');
  const n = defaultCheckinWindow(),
    i = `firstBusConfigCache:${activityId}`;
  let a = readLocalJson(i);
  const s = a ? a.busCount : 1,
    r = a ? a.busLabelStyle : "ABC";
  function o() {
    const e = document.getElementById("startTime").value,
      t = Number(document.getElementById("earlyMinutes").value) || 0,
      n = Number(document.getElementById("afterMinutes").value) || 0;
    if (!e)
      return void (document.getElementById("windowPreview").textContent = "");
    const i = hmToDate(e),
      a = new Date(i.getTime() - 6e4 * t),
      s = new Date(i.getTime() + 6e4 * n);
    document.getElementById("windowPreview").textContent =
      `📋 實際可報名區間：${fmtHM(a)} ~ ${fmtHM(s)}（每台車依序錯開的話，各車開放時間還會再往後推）`;
  }
  function l() {
    const e = Math.max(
        1,
        Math.min(9, Number(document.getElementById("busCount").value) || 1),
      ),
      t = document.getElementById("busLabelStyle").value,
      n = ["A", "B", "C", "D", "E", "F", "G", "H", "I"],
      i = [];
    for (let a = 0; a < e; a++) i.push("123" === t ? String(a + 1) : n[a]);
    return i;
  }
  function d() {
    const e = l();
    document.getElementById("busOrderHint").textContent =
      `目前車次順序：${e.join("、")}（上面請依這個順序輸入 ${e.length} 個數字）`;
  }
  if (
    ((e.innerHTML = `\n    <div class="panel">\n      <h3 class="panel-title">🚌 建立上車（出發）報到調查</h3>\n      <div class="text-small" style="margin-bottom: 16px;">${activity.date}｜${activity.title}</div>\n      <p class="text-small" id="busConfigHint" style="margin-bottom:12px;">${a ? "💡 已沿用這個活動第一次建立報到調查時的車輛設定，如需調整可直接修改下方選項。" : ""}</p>\n\n      <div class="field">\n        <label class="field-label">選擇報到調查別</label>\n        <select id="checkinType">\n          <option value="departure">出發報到調查</option>\n          <option value="boarding">上車報到調查</option>\n        </select>\n      </div>\n      <div class="field">\n        <label class="field-label">選擇遊覽車數量</label>\n        <select id="busCount">${Array.from({ length: 9 }, (e, t) => `<option value="${t + 1}" ${t + 1 === s ? "selected" : ""}>${t + 1} 台</option>`).join("")}</select>\n      </div>\n      <div class="field">\n        <label class="field-label">遊覽車編號方式</label>\n        <select id="busLabelStyle">\n          <option value="ABC" ${"ABC" === r ? "selected" : ""}>ABC</option>\n          <option value="123" ${"123" === r ? "selected" : ""}>123</option>\n        </select>\n      </div>\n      <div class="field">\n        <label class="field-label">報到調查開始時間</label>\n        <input id="startTime" type="time" value="${n.startStr}">\n        <div style="display:flex; gap:6px; margin-top:8px;">\n          <button type="button" class="btn btn-ghost quickTimeBtn" data-mode="plus" data-val="30" style="flex:1; padding:8px 4px; font-size:0.82rem;">+30分</button>\n          <button type="button" class="btn btn-ghost quickTimeBtn" data-mode="plus" data-val="60" style="flex:1; padding:8px 4px; font-size:0.82rem;">+60分</button>\n          <button type="button" class="btn btn-ghost quickTimeBtn" data-mode="plus" data-val="120" style="flex:1; padding:8px 4px; font-size:0.82rem;">+120分</button>\n        </div>\n        <div style="display:flex; gap:6px; margin-top:6px;">\n          <button type="button" class="btn btn-ghost quickTimeBtn" data-mode="halfhour" style="flex:1; padding:8px 4px; font-size:0.82rem;">下個半點</button>\n          <button type="button" class="btn btn-ghost quickTimeBtn" data-mode="hour" style="flex:1; padding:8px 4px; font-size:0.82rem;">下個整點</button>\n          <button type="button" class="btn btn-ghost quickTimeBtn" data-mode="now" style="flex:1; padding:8px 4px; font-size:0.82rem;">目前時間</button>\n        </div>\n        <p class="text-small" style="margin-top:6px;">💡 上排 3 個是累加的（可以連按疊加）；下排「下個半點／下個整點」是把目前欄位裡的時間無條件進位，「目前時間」會直接重置成現在，清掉之前疊加的結果。</p>\n      </div>\n      <div class="field">\n        <label class="field-label">報到調查開始前 N 分鐘可以報名</label>\n        <input id="earlyMinutes" type="number" min="0" max="60" value="5">\n      </div>\n      <div class="field">\n        <label class="field-label">報到調查開始後 N 分鐘結束報名</label>\n        <input id="afterMinutes" type="number" min="1" max="180" value="10">\n      </div>\n      <p class="text-small" id="windowPreview" style="margin-top:-8px;"></p>\n      <div class="field">\n        <label class="field-label">每台車依序錯開幾分鐘開放報名</label>\n        <input id="staggerMinutes" type="number" min="0" max="30" value="2">\n      </div>\n      <div class="field">\n        <label style="display:flex; align-items:center; gap:8px; font-size:.9rem;">\n          <input type="checkbox" id="publicStatus" style="width:auto;"> 開放所有人看「登記情形」（唯讀，未報到只顯示人數；不勾的話只有管理者和車長看得到）\n        </label>\n      </div>\n      <div class="field">\n        <label class="field-label">各車預期人數（用逗號分隔，順序對應車次；不填的話會改用「這個活動之前所有輪次記錄過的不重複人數」當基礎名單來產生未報到名單）</label>\n        <input id="expectedCounts" placeholder="例如 42,43">\n        <p class="text-small" id="busOrderHint" style="margin-top:4px;"></p>\n      </div>\n\n      <button class="btn btn-primary btn-block mt-4" id="createBtn">建立並分享</button>\n      <div id="result" style="margin-top:16px;"></div>\n    </div>\n  `),
    initRosterPanel(e),
    ["startTime", "earlyMinutes", "afterMinutes"].forEach((e) => {
      document.getElementById(e).addEventListener("input", o);
    }),
    o(),
    ["busCount", "busLabelStyle"].forEach((e) => {
      document.getElementById(e).addEventListener("change", d);
    }),
    d(),
    !a)
  ) {
    let e = !1;
    (["busCount", "busLabelStyle"].forEach((t) => {
      document.getElementById(t).addEventListener(
        "change",
        () => {
          e = !0;
        },
        { once: !0 },
      );
    }),
      (async () => {
        let t = null;
        try {
          t = await fetchFirstBusConfigFile(activityId);
        } catch (e) {}
        if (!t)
          try {
            t = await apiGetFirstCheckinBusConfig(activityId);
          } catch (e) {}
        t &&
          (writeLocalJson(i, t),
          e ||
            ((document.getElementById("busCount").value = t.busCount),
            (document.getElementById("busLabelStyle").value = t.busLabelStyle),
            (document.getElementById("busConfigHint").textContent =
              "💡 已沿用這個活動第一次建立報到調查時的車輛設定，如需調整可直接修改下方選項。"),
            d()));
      })());
  }
  (document.querySelectorAll(".quickTimeBtn").forEach((e) => {
    e.addEventListener("click", () => {
      const t = e.dataset.mode,
        n = document.getElementById("startTime");
      let i;
      if ("plus" === t) {
        const t = n.value ? hmToDate(n.value) : new Date();
        i = new Date(t.getTime() + 6e4 * Number(e.dataset.val));
      } else if ("halfhour" === t) {
        i = roundUpToNextHalfHour(n.value ? hmToDate(n.value) : new Date());
      } else if ("hour" === t) {
        i = roundUpToNextHour(n.value ? hmToDate(n.value) : new Date());
      } else i = new Date();
      (i.setSeconds(0, 0), (n.value = fmtHM(i)), o());
    });
  }),
    document.getElementById("createBtn").addEventListener("click", async () => {
      const e = document.getElementById("createBtn");
      ((e.disabled = !0), (e.textContent = "建立中…"));
      const t = document.getElementById("checkinType").value,
        n = document.getElementById("busCount").value,
        i = document.getElementById("busLabelStyle").value,
        a = document.getElementById("startTime").value,
        s = document.getElementById("earlyMinutes").value,
        r = document.getElementById("afterMinutes").value,
        o = document.getElementById("staggerMinutes").value,
        d = document.getElementById("expectedCounts").value.trim(),
        c = l(),
        p = {};
      d &&
        d
          .split(",")
          .map((e) => e.trim())
          .forEach((e, t) => {
            c[t] && e && (p[c[t]] = Number(e) || 0);
          });
      try {
        const l = await apiCreateCheckinRound(
            activityId,
            t,
            n,
            i,
            a,
            o,
            s,
            r,
            p,
            profile.userId,
            document.getElementById("publicStatus").checked,
          ),
          d = {
            roundNumber: l.roundNumber,
            busLabels: l.busLabels,
            checkinType: t,
            startTime: l.startTime,
            endTime: l.endTime,
            staggerMinutes: Number(o) || 0,
            earlyMinutes: Number(s) || 0,
          },
          c = l.startTime
            ? `（實際時間：${fmtCheckinDateTime(l.startTime)} ~ ${fmtCheckinDateTime(l.endTime)}）`
            : "";
        ((document.getElementById("result").innerHTML =
          `\n        <div class="notice-box" style="background:#e0f2f1; color:var(--teal); border-left-color:var(--teal);">✅ 已建立第 ${l.roundNumber} 次報到調查（${l.busLabels.join("、")} 車）${c}</div>\n        <button class="btn btn-teal btn-block mt-2" id="shareRoundBtn">📣 分享報到調查訊息到群組</button>\n        <a class="btn btn-ghost btn-block mt-2" href="register.html?activityId=${encodeURIComponent(activityId)}&view=checkinStatus&round=${l.roundNumber}">查看登記情形 →</a>\n      `),
          document
            .getElementById("shareRoundBtn")
            .addEventListener("click", () => shareCheckinRound(activity, d)),
          (e.textContent = "✅ 已建立第 " + l.roundNumber + " 次"));
      } catch (t) {
        (alert("建立失敗：" + t.message),
          (e.disabled = !1),
          (e.textContent = "建立並分享"));
      }
    }));
}
function pendingCheckinKey(e, t, n) {
  return `checkinPending:${e}:${t}:${n}`;
}
function submitCheckinWithRetry(e, t, n, i, a, s) {
  const r = pendingCheckinKey(e, t, i),
    o = {
      activityId: e,
      roundNumber: t,
      busLabel: n,
      userId: i,
      displayName: a,
      rosterNumber: s || "",
    };
  try {
    localStorage.setItem(r, JSON.stringify(o));
  } catch (e) {}
  return attemptCheckinSend(o, r, 0);
}
async function attemptCheckinSend(e, t, n) {
  try {
    await apiSubmitCheckin(e);
    try {
      localStorage.removeItem(t);
    } catch (e) {}
    return !0;
  } catch (i) {
    return (
      n < 5 && setTimeout(() => attemptCheckinSend(e, t, n + 1), 5e3), !1
    );
  }
}
function flushPendingCheckins() {
  try {
    Object.keys(localStorage)
      .filter((e) => e.startsWith("checkinPending:"))
      .forEach((e) => {
        try {
          attemptCheckinSend(JSON.parse(localStorage.getItem(e)), e, 0);
        } catch (e) {}
      });
  } catch (e) {}
}
function checkinRoundCacheKey(e, t) {
  return `checkinRoundCache:${e}:${t}`;
}
function checkinDoneCacheKey(e, t) {
  return `checkinDoneCache:${e}:${t}`;
}
function rosterNumberCacheKey(e, t) {
  return `rosterNumberCache:${e}:${t}`;
}
const CHECKIN_DONE_TTL_MS = 432e5;
function readLocalJson(e) {
  try {
    const t = localStorage.getItem(e);
    return t ? JSON.parse(t) : null;
  } catch (e) {
    return null;
  }
}
function writeLocalJson(e, t) {
  try {
    localStorage.setItem(e, JSON.stringify(t));
  } catch (e) {}
}
async function renderCheckin() {
  const e = document.getElementById("app"),
    t = params.get("round"),
    n = params.get("bus") || "";
  if (params.get("gate") === "leader") {
    let gate = null;
    try { gate = await fetchCheckinGate(activityId); } catch (err) {
      e.innerHTML = `<div class="panel" style="text-align:center; padding:32px 20px;">
        <p style="font-weight:800; font-size:1.1rem;">🔒 本頁面僅限管理者跟車長</p>
        <p class="text-small" style="margin:10px 0 16px;">身分確認失敗：${err.message || err}</p>
        <button type="button" class="btn btn-primary btn-block" onclick="location.reload()">重新確認</button></div>`;
      return;
    }
    if (!gate || !gate.canManage) {
      const st = gate && gate.myApplicationStatus;
      e.innerHTML = `<div class="panel" style="text-align:center; padding:32px 20px;">
        <div style="font-size:2.4rem;">🔒</div>
        <p style="font-weight:800; font-size:1.15rem; margin:10px 0;">本頁面僅限管理者跟車長</p>
        <p class="text-small" style="margin-bottom:18px;">一般乘客請用車長分享的報到卡報到。</p>
        ${st === "pending"
          ? '<p class="text-small">你已申請為本次活動車長，待管理者審核。</p>'
          : `<button type="button" class="btn btn-primary btn-block" id="applyLeaderBtn">申請車長</button>
             <p class="text-small" id="applyLeaderMsg" style="margin-top:10px;">${st === "rejected" ? "上次申請未核准，可重新申請。" : ""}</p>`}
      </div>`;
      const btn = document.getElementById("applyLeaderBtn");
      if (btn) btn.addEventListener("click", async () => {
        btn.disabled = true; btn.textContent = "申請中…";
        try {
          await applyLeader(activityId, profile.displayName);
          btn.textContent = "已申請，待管理者審核";
          document.getElementById("applyLeaderMsg").textContent = "管理者核准後，再點「/報到」即可進入。";
        } catch (err) {
          btn.disabled = false; btn.textContent = "申請車長";
          document.getElementById("applyLeaderMsg").textContent = "申請失敗：" + (err.message || err);
        }
      });
      return;
    }
  }
  if (!t)
    return void (e.innerHTML = '<div class="empty">❌ 缺少報到次別參數</div>');
  function i(i) {
    const done = i.doneAt ? new Date(i.doneAt) : null,
      hm =
        done && !isNaN(done.getTime())
          ? ` ${String(done.getHours()).padStart(2, "0")}:${String(done.getMinutes()).padStart(2, "0")}`
          : "",
      bus = i.busLabel || n;
    e.innerHTML = `\n      <div class="panel" style="text-align:center; padding: 24px 20px; min-height:calc(100dvh - 190px); display:flex; flex-direction:column;">\n        <div class="text-small" style="margin-bottom: 6px;">${activity.date}｜${activity.title}</div>\n        <div style="font-size:0.9rem; color:var(--text-secondary); margin-bottom: 16px;">第 ${t} 次${i.checkinTypeLabel ? "｜" + i.checkinTypeLabel : ""}</div>\n        <div style="font-size: 2.5rem; font-weight: 900; color: var(--teal); margin: 16px 0; background: #e0f2f1; padding: 12px; border-radius: var(--radius-md);">${bus} 車</div>\n        <div style="flex:1;"></div>\n        <div style="background:#009900; color:#fff; border-radius:14px; padding:26px 12px; font-size:1.75rem; font-weight:900;">✓ 已報到${hm}</div>\n        <div style="margin-top:16px; display:flex; gap:8px; justify-content:center; flex-wrap:wrap;">\n          <span style="background:#e2f4f2; color:#0a8f83; padding:8px 16px; border-radius:999px; font-weight:800;">${bus} 車</span>\n          ${i.rosterNumber ? `<span style="background:#eef1f3; color:#555; padding:8px 16px; border-radius:999px; font-weight:800;">項次 ${i.rosterNumber}</span>` : ""}\n          <span style="background:#e8f8ec; color:#009900; padding:8px 16px; border-radius:999px; font-weight:800;">第 ${t} 次${i.checkinTypeLabel ? i.checkinTypeLabel.replace("報到", "") : ""}</span>\n        </div>\n        <p class="text-small" style="margin-top:16px;">報到登記完成，一路順風</p>\n      </div>\n    `;
  }
  let a = null;
  try {
    a = await fetchCheckinRoundFile(activityId, t);
  } catch (e) {}
  if ((a || (a = readLocalJson(checkinRoundCacheKey(activityId, t))), !a))
    try {
      a = await apiGetCheckinRound(activityId, t);
    } catch (e) {}
  a && writeLocalJson(checkinRoundCacheKey(activityId, t), a);
  const s = readLocalJson(checkinDoneCacheKey(activityId, t));
  if (
    a &&
    s &&
    Date.now() - s.doneAt < 432e5 &&
    (!s.roundStart || s.roundStart === a.startTime)
  )
    return void i(s);
  if (!a)
    return void (e.innerHTML = `\n      <div class="panel" style="text-align:center; padding: 32px 20px;">\n        <div class="text-small" style="margin-bottom: 6px;">${activity.date}｜${activity.title}</div>\n        <p style="font-weight:700; font-size:1.1rem; color:var(--text-secondary);">🚫 目前未發起上車報到</p>\n      </div>\n    `);
  let r = null;
  if (a.startTime) {
    const e = (a.busLabels || []).indexOf(n),
      t = safeMinutes(a.staggerMinutes);
    ((r = new Date(a.startTime)),
      e > 0 && t > 0 && (r = new Date(r.getTime() + e * t * 6e4)),
      isNaN(r.getTime()) && (r = null));
  }
  const o = safeMinutes(a.earlyMinutes);
  let l = r ? new Date(r.getTime() - 6e4 * o) : null;
  l && isNaN(l.getTime()) && (l = null);
  let d = a.endTime ? new Date(a.endTime) : null;
  d && isNaN(d.getTime()) && (d = null);
  const c = new Date(),
    p = l && c < l,
    u = d && c > d,
    m = l ? fmtCheckinDateTime(l) : "";
  if (u)
    return void (e.innerHTML = `\n      <div class="panel" style="text-align:center; padding: 32px 20px;">\n        <div class="text-small" style="margin-bottom: 6px;">${activity.date}｜${activity.title}</div>\n        <div style="font-size:0.9rem; color:var(--text-secondary); margin-bottom: 16px;">第 ${t} 次｜${checkinTypeLabel(a.checkinType)}</div>\n        <p style="font-weight:700; font-size:1.1rem; color:var(--stamp);">⏰ 已超過報到時間</p>\n        <p class="text-small" style="margin-top:6px;">報到時間：${fmtCheckinDateTime(a.startTime)} ~ ${fmtCheckinDateTime(a.endTime)}</p>\n      </div>\n    `);
  let y = readLocalJson(rosterNumberCacheKey(activityId, n)),
    b = null;
  try {
    const e = await checkinUserCode(profile.userId);
    e && (b = await fetchCheckinLog({ activityId: activityId, u: e }));
  } catch (e) {}
  if ((b && (b = filterRoundEntries(b, a, t)), b)) {
    const e = b
      .filter((e) => "checkin" === e.type && String(e.round) === String(t))
      .sort((e, t) => Number(t.t) - Number(e.t))[0];
    if (e) {
      const n = {
        doneAt: Number(e.t) || Date.now(),
        busLabel: e.bus,
        rosterNumber: e.roster,
        checkinTypeLabel: checkinTypeLabel(a.checkinType),
        roundStart: a.startTime,
      };
      return (writeLocalJson(checkinDoneCacheKey(activityId, t), n), void i(n));
    }
    if (!y) {
      const e = b
        .filter(
          (e) =>
            "checkin" === e.type && String(e.bus) === String(n) && e.roster,
        )
        .sort((e, t) => Number(t.t) - Number(e.t))[0];
      e &&
        ((y = e.roster),
        writeLocalJson(rosterNumberCacheKey(activityId, n), y));
    }
  } else if (!y)
    try {
      ((y = await apiGetMyRosterNumber(activityId, n, profile.userId)),
        y && writeLocalJson(rosterNumberCacheKey(activityId, n), y));
    } catch (e) {}
  let v = null;
  try {
    const e = await fetchRosters(activityId),
      t = e && e[n];
    t &&
      t.passengers &&
      t.passengers.length &&
      (v = sortRosterPassengers(t.passengers));
  } catch (e) {}
  const g = (e) =>
      String(null == e ? "" : e).replace(
        /[&<>"']/g,
        (e) =>
          ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
          })[e],
      ),
    f = v && y ? v.find((e) => String(e.no) === String(y)) : null,
    h = (e) => `項次 ${e.no}｜${g(e.name)}`;
  let x;
  x = v
    ? `\n      <div style="margin-top:14px; text-align:left;">\n        <p class="text-small" id="pickedLine">${f ? `你是：<strong>${h(f)}</strong>　<a href="#" id="changePick">不是我？</a>` : y ? `你是：<strong>項次 ${g(y)}</strong>　<a href="#" id="changePick">重新選擇</a>` : "請在下面選你的名字："}</p>\n        <div id="pickList" style="display:${y ? "none" : "block"};">\n          <input id="pickSearch" placeholder="🔍 搜尋名字或項次" style="width:100%; margin:6px 0;">\n          <div id="pickItems" style="max-height:320px; overflow:auto; display:flex; flex-direction:column; gap:6px;">\n            ${v.map((e) => `\n              <button type="button" class="btn btn-ghost pick-item" data-no="${e.no}" data-key="${g((e.no + " " + e.name + " " + e.note).toLowerCase())}"\n                ${e.noBus ? "disabled" : ""} style="text-align:left; padding:10px 12px;">\n                <strong>${e.no}.</strong> ${g(e.name)}\n                ${e.note ? `<span style="font-size:.78rem; color:#888;">（${g(e.note)}）</span>` : ""}\n                ${e.leader ? '<span style="font-size:.72rem; color:var(--teal);">車長</span>' : ""}\n                ${e.noBus ? '<span style="font-size:.72rem; color:var(--stamp);">不搭車</span>' : ""}\n              </button>`).join("")}\n          </div>\n          <p class="text-small" style="margin-top:8px;"><a href="#" id="notInList">名單上找不到我 → 改輸入項次</a></p>\n          <div id="manualNo" style="display:none;">\n            <input id="rosterNumberInput" type="number" min="1" placeholder="輸入你的項次，例如 5" style="width:100%;">\n          </div>\n        </div>\n      </div>`
    : y
      ? `<p class="text-small" style="margin-top:10px;">項次：<strong>${y}</strong>（沿用你上次填的號碼）</p>`
      : '<div class="field" style="margin-top:16px; text-align:left;">\n           <label class="field-label">請輸入你的項次（名單編號，第一次填之後每次會自動帶出）</label>\n           <input id="rosterNumberInput" type="number" min="1" placeholder="例如 5">\n         </div>';
  let k = null;
  if (
    ((e.innerHTML = `\n    <div class="panel" style="text-align:center; padding: 24px 20px; min-height:calc(100dvh - 190px); display:flex; flex-direction:column;">\n      <div class="text-small" style="margin-bottom: 6px;">${activity.date}｜${activity.title}</div>\n      <div style="font-size:0.9rem; color:var(--text-secondary); margin-bottom: 16px;">第 ${t} 次｜${checkinTypeLabel(a.checkinType)}</div>\n      <div style="font-size: 2.5rem; font-weight: 900; color: var(--teal); margin: 16px 0; background: #e0f2f1; padding: 12px; border-radius: var(--radius-md);">${n} 車</div>\n      ${x}\n      <div style="flex:1; min-height:16px;"></div>\n      <button class="btn btn-primary btn-block mt-4" id="checkinBtn" style="font-size:1.1rem; padding:16px;" ${p ? "disabled" : ""}>\n        ${p ? `⏳ 尚未開放（${m} 開放）` : "🚀 立即上車登記"}\n      </button>\n      <div id="checkinTags" style="display:none; margin-top:16px; gap:8px; justify-content:center; flex-wrap:wrap;"></div>\n      <button class="btn btn-ghost btn-block mt-2" id="onWayBtn">🚶 我在路上</button>\n      <div id="onWayOptions" style="display:none; gap:8px; margin-top:8px;">\n        <button class="btn btn-ghost delayBtn" data-min="3" style="flex:1;">晚到 3 分</button>\n        <button class="btn btn-ghost delayBtn" data-min="5" style="flex:1;">晚到 5 分</button>\n        <button class="btn btn-ghost delayBtn" data-min="10" style="flex:1;">晚到 10 分</button>\n      </div>\n      <p id="checkinResult" style="margin-top:16px;"></p>\n    </div>\n  `),
    p)
  ) {
    const e = l.getTime() - Date.now();
    setTimeout(
      () => {
        const e = document.getElementById("checkinBtn");
        e && ((e.disabled = !1), (e.textContent = "🚀 立即上車登記"));
      },
      Math.max(0, e),
    );
  }
  if (v) {
    const e = document.getElementById("pickList"),
      t = document.getElementById("pickedLine"),
      n = () => {
        const t = document.getElementById("changePick");
        t &&
          t.addEventListener("click", (t) => {
            (t.preventDefault(), (e.style.display = "block"));
          });
      };
    (n(),
      document.querySelectorAll(".pick-item").forEach((i) =>
        i.addEventListener("click", () => {
          const a = v.find((e) => String(e.no) === i.dataset.no);
          ((k = String(a.no)),
            (document.getElementById("rosterNumberInput").value = ""),
            (t.innerHTML = `你是：<strong>${h(a)}</strong>　<a href="#" id="changePick">不是我？</a>`),
            (e.style.display = "none"),
            n());
        }),
      ),
      document.getElementById("pickSearch").addEventListener("input", (e) => {
        const t = e.target.value.trim().toLowerCase();
        document.querySelectorAll(".pick-item").forEach((e) => {
          e.style.display = !t || e.dataset.key.includes(t) ? "" : "none";
        });
      }),
      document.getElementById("notInList").addEventListener("click", (e) => {
        (e.preventDefault(),
          (document.getElementById("manualNo").style.display = "block"),
          document.getElementById("rosterNumberInput").focus());
      }));
  }
  document
    .getElementById("checkinBtn")
    .addEventListener("click", async () => {
      const e = document.getElementById("checkinBtn");
      if (e.disabled) return;
      const i = document.getElementById("rosterNumberInput");
      let s = (i ? i.value.trim() : "") || k || y;
      if (!s)
        return void alert(
          v
            ? "請先在名單上選你的名字（找不到的話可以輸入項次）再登記"
            : "請先輸入你的項次（名單編號）再登記",
        );
      s !== y && writeLocalJson(rosterNumberCacheKey(activityId, n), s);
      const onWay = document.getElementById("onWayBtn"),
        result = document.getElementById("checkinResult"),
        origStyle = e.getAttribute("style") || "";
      // 方案 B：原位 loading → 成功深綠大字；失敗恢復原按鈕可重試
      e.disabled = !0;
      onWay.disabled = !0;
      e.textContent = "◌ 報到中…";
      e.style.background = "#f0f0f0";
      e.style.color = "#888";
      result.innerHTML = "";
      const ok = await Promise.race([
        submitCheckinWithRetry(
          activityId,
          t,
          n,
          profile.userId,
          profile.displayName,
          s,
        ),
        new Promise((resolve) => setTimeout(() => resolve(!1), 15000)),
      ]);
      if (ok) {
        const doneAt = Date.now(),
          d = new Date(doneAt),
          hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
        writeLocalJson(checkinDoneCacheKey(activityId, t), {
          roundStart: a.startTime,
          doneAt,
          busLabel: n,
          rosterNumber: s,
          checkinTypeLabel: checkinTypeLabel(a.checkinType),
        });
        e.textContent = `✓ 已報到 ${hm}`;
        e.style.background = "#009900";
        e.style.color = "#fff";
        e.style.fontSize = "1.75rem";
        e.style.fontWeight = "900";
        e.style.padding = "26px 12px";
        e.style.borderRadius = "14px";
        e.style.opacity = "1";
        onWay.style.display = "none";
        document.getElementById("onWayOptions").style.display = "none";
        const tags = document.getElementById("checkinTags");
        tags.style.display = "flex";
        tags.innerHTML = `
          <span style="background:#e2f4f2; color:#0a8f83; padding:8px 16px; border-radius:999px; font-weight:800;">${n} 車</span>
          <span style="background:#eef1f3; color:#555; padding:8px 16px; border-radius:999px; font-weight:800;">項次 ${s}</span>
          <span style="background:#e8f8ec; color:#009900; padding:8px 16px; border-radius:999px; font-weight:800;">第 ${t} 次${checkinTypeLabel(a.checkinType).replace("報到", "")}</span>`;
        result.innerHTML =
          '<span style="color:var(--teal); font-weight:700;">報到登記完成，一路順風</span>';
      } else {
        e.disabled = !1;
        onWay.disabled = !1;
        e.textContent = "🚀 立即上車登記";
        e.setAttribute("style", origStyle);
        result.innerHTML =
          '<span style="color:var(--stamp); font-weight:700;">報到送出失敗，請再按一次（背景也會自動重送）</span>';
      }
    });
  const I = document.getElementById("onWayBtn"),
    w = document.getElementById("onWayOptions");
  (I.addEventListener("click", () => {
    w.style.display = "none" === w.style.display ? "flex" : "none";
  }),
    document.querySelectorAll(".delayBtn").forEach((e) => {
      e.addEventListener("click", async () => {
        const i = e.dataset.min;
        w.style.display = "none";
        const a = document.getElementById("checkinResult");
        a.innerHTML = `<span style="color:#e08a00; font-weight:700;">🚶 已回報晚到約 ${i} 分鐘</span><br><span class="text-small">通知發送中…</span>`;
        const s = document.getElementById("rosterNumberInput"),
          r = (s && s.value.trim()) || k || y || "";
        try {
          const e = await apiSubmitDelay({
              activityId: activityId,
              roundNumber: t,
              busLabel: n,
              userId: profile.userId,
              displayName: profile.displayName,
              delayMinutes: i,
              rosterNumber: r,
            }),
            s = (e && e.notified && e.notified.sent) || [];
          a.innerHTML = `<span style="color:#e08a00; font-weight:700;">🚶 已回報晚到約 ${i} 分鐘</span><br><span class="text-small">${s.length ? `已通知：${s.join("、")}` : "已記錄，管理者可在登記情形看到"}</span>`;
        } catch (e) {
          (console.warn("回報晚到失敗", e),
            (a.innerHTML = `<span style="color:var(--stamp); font-weight:700;">回報失敗，請再按一次（${e.message}）</span>`));
        }
      });
    }));
}
async function initRosterPanel(e) {
  const t = (e) =>
    String(null == e ? "" : e).replace(
      /[&<>"']/g,
      (e) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[e],
    );
  (e.insertAdjacentHTML(
    "beforeend",
    '\n    <style>\n      .rr-bus { margin-top:14px; }\n      .rr-bushead { display:flex; align-items:center; gap:8px; background:#eef0f3; border:1px solid #dfe2e7; border-radius:12px; padding:12px 14px; font-weight:700; font-size:1.05rem; }\n      .rr-busname { flex:1; }\n      .rr-businput { flex:1; font-size:1rem; padding:6px 8px; border:1.5px solid var(--line); border-radius:8px; }\n      .rr-icon { background:none; border:none; font-size:1.1rem; cursor:pointer; padding:2px 4px; }\n      .rr-link { background:none; border:none; color:#999; font-size:.75rem; cursor:pointer; text-decoration:underline; }\n      .rr-card { display:flex; gap:10px; padding:12px 0; border-bottom:1px solid #e6e8ec; }\n      .rr-card.rr-unsure { background:#fffbe6; }\n      .rr-card.rr-nobus { opacity:.65; }\n      .rr-numcol { width:3.6rem; flex-shrink:0; display:flex; flex-direction:column; align-items:center; gap:8px; background:#f3f4f6; border-radius:10px; padding:6px 0; }\n      .rr-numcol input.rr-num { width:100%; box-sizing:border-box; text-align:center; background:#8e9095 !important; color:#fff !important; -webkit-text-fill-color:#fff; border:none !important; border-radius:8px; padding:8px 2px; font-size:1.15rem; font-weight:700; -moz-appearance:textfield; box-shadow:none; }\n      .rr-num::-webkit-inner-spin-button, .rr-num::-webkit-outer-spin-button { -webkit-appearance:none; margin:0; }\n      .rr-del { background:none; border:none; color:#b0b3b8; font-size:.9rem; cursor:pointer; margin-top:auto; }\n      .rr-main { flex:1; min-width:0; }\n      .rr-name { width:100%; box-sizing:border-box; padding:10px 12px; border:1.5px solid #d5d8dd; border-radius:10px; font-size:1.05rem; background:#fff; }\n      .rr-grid { display:grid; grid-template-columns:1.1fr 1fr .9fr; gap:6px; margin-top:8px; border-top:1px dashed #e3e5e8; padding-top:8px; }\n      .rr-cell { display:flex; flex-direction:column; gap:6px; min-width:0; }\n      .rr-label { background:#eef0f3; border:1px solid #dfe2e7; border-radius:8px; padding:6px 8px; font-size:.82rem; color:#555; }\n      .rr-note { width:100%; box-sizing:border-box; background:#eef0f3; border:1px solid #dfe2e7; border-radius:8px; padding:6px 8px; font-size:.85rem; }\n      .rr-toggles { align-items:stretch; }\n      .rr-switch, .rr-pill { position:relative; display:flex; align-items:center; justify-content:center; gap:6px; border-radius:999px; padding:6px 10px; font-size:.82rem; font-weight:700; cursor:pointer; user-select:none; }\n      .rr-switch input, .rr-pill input { position:absolute; opacity:0; pointer-events:none; }\n      .rr-switch { background:#d5d8dd; color:#fff; justify-content:space-between; }\n      .rr-switch i { width:1.2rem; height:1.2rem; border-radius:50%; background:#fff; box-shadow:0 1px 2px rgba(0,0,0,.2); }\n      .rr-switch:not(.on) { flex-direction:row-reverse; }\n      .rr-switch.on { background:#3f8f4b; }\n      .rr-pill { background:#eef0f3; color:#888; border:1px solid #dfe2e7; }\n      .rr-pill.on { background:#6b6e73; color:#fff; border-color:#6b6e73; }\n      .rr-room { display:flex; align-items:center; background:#fff; border:1px solid #d5d8dd; border-radius:8px; padding:6px 8px; font-size:.85rem; }\n      .rr-room input { width:100%; min-width:0; border:none; padding:0; font-size:.85rem; background:transparent; }\n      .rr-roomtype { background:#e3f0fb; color:#2a5d8f; border-radius:8px; padding:6px 8px; font-size:.78rem; line-height:1.3; text-align:center; word-break:break-all; }\n      .rr-add { display:block; width:100%; margin:12px 0 4px; padding:12px; background:#f3f4f6; border:1px solid #dfe2e7; border-radius:12px; font-size:1rem; cursor:pointer; }\n      .rr-savebar { position:sticky; bottom:0; display:flex; gap:8px; padding:12px 0 calc(12px + env(safe-area-inset-bottom)); background:linear-gradient(to top, #fff 75%, rgba(255,255,255,0)); margin-top:12px; z-index:5; }\n      .rr-savebar .btn { flex:1; }\n      .rr-save { flex:2.4; background:#3f8f4b; color:#fff; border:none; border-radius:12px; padding:14px; font-size:1.05rem; font-weight:700; cursor:pointer; }\n      .rr-save:disabled { opacity:.6; }\n    </style>\n    <div class="panel" id="rosterPanel">\n      <h3 class="panel-title">👥 乘客名單（報到時可以選自己的名字）</h3>\n      <div id="rosterCurrent" class="text-small">讀取目前名單中…</div>\n      <div id="lineRosterSource" class="text-small" style="margin-top:12px; background:#f0f9ff; border-radius:8px; padding:10px;">讀取綁 LINE 名單中…</div>\n      <div style="display:flex; gap:8px; margin-top:12px;">\n        <button type="button" class="btn btn-ghost" id="copyPromptBtn" style="flex:1;">📋 複製 AI 描述詞</button>\n        <button type="button" class="btn btn-ghost" id="togglePromptBtn" style="flex:1;">👀 看描述詞</button>\n      </div>\n      <pre id="promptBox" style="display:none; white-space:pre-wrap; font-size:.72rem; max-height:260px; overflow:auto; background:#f8fafc; padding:10px; border-radius:8px; margin-top:8px;"></pre>\n      <p class="text-small" style="margin-top:8px;">或貼 JSON 另外匯入：把描述詞和名單圖片（一台車一張）一起交給其他 AI，把它回覆的 JSON 貼到下面。只匯入部分車次時，其他車的名單維持不變。</p>\n      <textarea id="rosterJson" rows="5" placeholder="在這裡貼上 AI 輸出的 JSON" style="width:100%; margin-top:8px; font-family:monospace; font-size:.8rem;"></textarea>\n      <button type="button" class="btn btn-primary btn-block mt-2" id="parseRosterBtn">匯入並檢視</button>\n      <div id="rosterPreview" style="margin-top:12px;"></div>\n    </div>',
  ),
    (document.getElementById("promptBox").textContent = ROSTER_AI_PROMPT),
    document.getElementById("togglePromptBtn").addEventListener("click", () => {
      const e = document.getElementById("promptBox");
      e.style.display = "none" === e.style.display ? "block" : "none";
    }),
    document
      .getElementById("copyPromptBtn")
      .addEventListener("click", async () => {
        try {
          (await navigator.clipboard.writeText(ROSTER_AI_PROMPT),
            alert("已複製描述詞，貼給其他 AI 並附上名單圖片即可"));
        } catch (e) {
          ((document.getElementById("promptBox").style.display = "block"),
            alert("這支手機不能自動複製，請長按下方描述詞手動複製"));
        }
      }));
  let n = {};
  async function i() {
    const e = document.getElementById("rosterCurrent");
    try {
      n = (await fetchRosters(activityId)) || {};
    } catch (e) {
      n = {};
    }
    const i = Object.keys(n).sort();
    ((e.innerHTML = i.length
      ? "目前已有名單：" +
        i
          .map((e) => {
            const i = n[e].passengers || [],
              a = i.filter((e) => e.noBus).length,
              s = i.find((e) => e.leader);
            return `<div style="display:flex; align-items:center; gap:8px; padding:6px 0; border-bottom:1px solid #f0f0f0;">\n            <span style="flex:1;">🚌 <strong>${t(e)} 車</strong> ${i.length} 人${a ? `（不搭車 ${a}）` : ""}${s ? `｜車長 ${s.no} ${t(s.name)}` : ""}</span>\n            <button type="button" class="btn btn-ghost edit-bus" data-bus="${t(e)}" style="padding:4px 10px; font-size:.78rem;">✏️ 編輯</button>\n          </div>`;
          })
          .join("") +
        (i.length > 1
          ? '<button type="button" class="btn btn-ghost btn-block edit-bus" data-bus="*" style="margin-top:8px;">✏️ 編輯全部車</button>'
          : "")
      : "這個活動還沒有匯入乘客名單"),
      e.querySelectorAll(".edit-bus").forEach((e) =>
        e.addEventListener("click", () =>
          (function (e) {
            if (
              a &&
              !confirm(
                "目前還有沒存檔的匯入內容，要放棄並改成編輯已存檔的名單嗎？",
              )
            )
              return;
            const t = "*" === e ? Object.keys(n) : [e];
            ((a = { title: "", editing: !0, buses: {} }),
              t.forEach((e) => {
                const t = n[e];
                t &&
                  (a.buses[e] = {
                    bus: e,
                    title: t.title || "",
                    expectedCount: null,
                    expectedLeaderNo: null,
                    passengers: JSON.parse(
                      JSON.stringify(t.passengers || []),
                    ).map((e) =>
                      Object.assign(
                        { note: "", leader: !1, noBus: !1, roomNo: null },
                        e,
                      ),
                    ),
                  });
              }),
              r(),
              s.scrollIntoView({ behavior: "smooth", block: "start" }));
          })(e.dataset.bus),
        ),
      ));
  }
  i();
  let a = null;
  const s = document.getElementById("rosterPreview");
  function r() {
    if (!a) return void (s.innerHTML = "");
    const e = Object.keys(a.buses).sort(),
      i = Object.keys(n)
        .filter((e) => !a.buses[e])
        .sort(),
      r = checkRosterProblems(a.buses);
    s.innerHTML = `\n      <div style="background:#f0f9ff; border-radius:8px; padding:10px; font-size:.85rem;">\n        ${a.title ? `<div>活動：<strong>${t(a.title)}</strong></div>` : ""}\n        ${a.editing ? "<div>✏️ 編輯已存檔的名單</div>" : ""}
        ${a.source === "line" ? "<div>來源：綁 LINE 名單</div>" : ""}\n        <div>這次會更新：<strong>${e.map((e) => t(e) + " 車").join("、")}</strong></div>\n        ${i.length ? `<div>維持不變：${i.map((e) => t(e) + " 車").join("、")}</div>` : ""}\n      </div>\n      ${r.length ? `<div style="background:#fff7e6; border-radius:8px; padding:10px; margin-top:8px; font-size:.82rem;">⚠️ 請確認：<br>${r.map(t).join("<br>")}</div>` : ""}\n      ${e
      .map((e) => {
        const n = a.buses[e],
          i = sortRosterPassengers(n.passengers),
          s = i.filter((e) => e.noBus).length;
        return `\n        <div class="rr-bus">\n          <div class="rr-bushead">\n            <span class="rr-busname">${t(e)} 車（${n.passengers.length} 人${s ? `，不搭車 ${s}` : ""}）</span>\n            <input class="r-bus rr-businput" data-bus="${t(e)}" value="${t(e)}" style="display:none;" aria-label="車號">\n            <button type="button" class="rr-icon r-editbus" title="修改車號" aria-label="修改車號">✏️</button>\n            <button type="button" class="rr-link r-delbus" data-bus="${t(e)}">這車不存</button>\n          </div>\n          ${i
          .map((i) => {
            const a = n.passengers.indexOf(i);
            return `\n            <div class="r-row rr-card${i.uncertain ? " rr-unsure" : ""}${i.noBus ? " rr-nobus" : ""}" data-bus="${t(e)}" data-i="${a}">\n              <div class="rr-numcol">\n                <input class="r-f rr-num" data-f="no" type="number" inputmode="numeric" value="${t(i.no)}" aria-label="項次">\n                <button type="button" class="r-del rr-del" aria-label="刪除這位">✕</button>\n              </div>\n              <div class="rr-main">\n                <input class="r-f rr-name" data-f="name" value="${t(i.name)}" placeholder="名字">\n                <div class="rr-grid">\n                  <div class="rr-cell">\n                    <span class="rr-label">備註</span>\n                    <input class="r-f rr-note" data-f="note" value="${t(i.note)}" placeholder="—">\n                  </div>\n                  <div class="rr-cell rr-toggles">\n                    <label class="rr-switch${i.leader ? " on" : ""}">\n                      <input type="checkbox" class="r-f" data-f="leader" ${i.leader ? "checked" : ""}>\n                      <span>車長</span><i></i>\n                    </label>\n                    <label class="rr-pill${i.noBus ? " on" : ""}">\n                      <input type="checkbox" class="r-f" data-f="noBus" ${i.noBus ? "checked" : ""}>\n                      <span>不搭車</span>\n                    </label>\n                  </div>\n                  <div class="rr-cell">\n                    <label class="rr-room">房：<input class="r-f" data-f="roomNo" type="number" inputmode="numeric" value="${null == i.roomNo ? "" : t(i.roomNo)}" placeholder="-"></label>\n                    ${i.roomType ? `<span class="rr-roomtype">${t(i.roomType)}</span>` : ""}\n                  </div>\n                </div>\n              </div>\n            </div>`;
          })
          .join(
            "",
          )}\n          <button type="button" class="rr-add r-add" data-bus="${t(e)}">＋ 新增一位</button>\n        </div>`;
      })
      .join(
        "",
      )}\n      <div class="rr-savebar">\n        <button type="button" class="btn btn-ghost" id="cancelRosterBtn">取消</button>\n        <button type="button" class="rr-save" id="saveRosterBtn">確認無誤，存檔</button>\n      </div>`;
  }
  (s.addEventListener("input", (e) => {
    const t = e.target;
    if (t.classList.contains("r-f")) {
      const e = t.closest(".r-row");
      if ("checkbox" === t.type) {
        const e = t.closest(".rr-switch, .rr-pill");
        e && e.classList.toggle("on", t.checked);
      }
      const n = a.buses[e.dataset.bus].passengers[Number(e.dataset.i)],
        i = t.dataset.f;
      ("checkbox" === t.type
        ? (n[i] = t.checked)
        : "no" === i
          ? (n.no = Number(t.value) || 0)
          : "roomNo" === i
            ? (n.roomNo = "" === t.value ? null : Number(t.value))
            : (n[i] = t.value),
        ("name" !== i && "note" !== i) || (n.uncertain = !1));
    }
  }),
    s.addEventListener("change", (e) => {
      const t = e.target;
      if (
        (t.classList.contains("r-f") && "noBus" === t.dataset.f && r(),
        t.classList.contains("r-bus"))
      ) {
        const e = t.dataset.bus,
          n = t.value.trim().replace(/車$/, "");
        if (!n || n === e) return void (t.value = e);
        if (a.buses[n]) return (alert(`已經有 ${n} 車了`), void (t.value = e));
        ((a.buses[n] = Object.assign(a.buses[e], { bus: n })),
          delete a.buses[e],
          r());
      }
    }),
    s.addEventListener("click", async (e) => {
      const t = e.target.closest("button") || e.target;
      if (t.classList.contains("r-editbus")) {
        const e = t.closest(".rr-bushead");
        e.querySelector(".rr-busname").style.display = "none";
        const n = e.querySelector(".rr-businput");
        return ((n.style.display = ""), void n.focus());
      }
      if (t.classList.contains("r-del")) {
        const e = t.closest(".r-row");
        (a.buses[e.dataset.bus].passengers.splice(Number(e.dataset.i), 1), r());
      } else if (t.classList.contains("r-add")) {
        const e = a.buses[t.dataset.bus].passengers,
          n = e.reduce((e, t) => Math.max(e, Number(t.no) || 0), 0) + 1;
        (e.push({
          no: n,
          name: "",
          note: "",
          leader: !1,
          noBus: !1,
          roomNo: null,
          roomType: null,
          roomSize: 0,
          roommates: [],
        }),
          r());
      } else if (t.classList.contains("r-delbus"))
        (delete a.buses[t.dataset.bus],
          Object.keys(a.buses).length || (a = null),
          r());
      else if ("cancelRosterBtn" === t.id) ((a = null), r());
      else if ("saveRosterBtn" === t.id) {
        if (
          Object.values(a.buses).some((e) =>
            e.passengers.some((e) => !e.name || !e.no),
          )
        )
          return void alert("有乘客沒有名字或項次，請補上或刪除");
        const e = Object.keys(a.buses)
          .sort()
          .map((e) => e + " 車")
          .join("、");
        if (!confirm(`確定要存檔嗎？\n會覆蓋：${e}\n其他車的名單不會變動。`))
          return;
        ((t.disabled = !0), (t.textContent = "存檔中…"));
        try {
          recomputeRooms(a.buses);
          const e = {};
          Object.keys(a.buses).forEach((t) => {
            const n = a.buses[t];
            e[t] = {
              title: n.title,
              passengers: n.passengers.map((e) => ({
                no: e.no,
                name: e.name.trim(),
                note: (e.note || "").trim(),
                leader: !!e.leader,
                noBus: !!e.noBus,
                roomNo: e.roomNo,
                roomType: e.roomType,
                roomSize: e.roomSize,
                roommates: e.roommates,
              })),
            };
          });
          const t = await apiSaveRoster(
            profile.userId,
            profile.displayName,
            activityId,
            e,
          );
          (alert(`已存檔：${(t.buses || []).map((e) => e + " 車").join("、")}`),
            (a = null),
            (document.getElementById("rosterJson").value = ""),
            r(),
            i());
        } catch (e) {
          (alert("存檔失敗：" + e.message),
            (t.disabled = !1),
            (t.textContent = "確認無誤，存檔"));
        }
      }
    }),

    // v257：名單來源——有匯綁 LINE 名單可選用，或貼 JSON 另外匯入（下方）
    (async () => {
      const box = document.getElementById("lineRosterSource");
      if (!box) return;
      try {
        const src = await cfApi(`/api/activities/${encodeURIComponent(activityId)}/checkin-roster-line-source`, { auth: true });
        if (!src || !src.available) {
          box.innerHTML = "這個活動還沒有匯入綁 LINE 名單，可用下方貼 JSON 匯入乘客名單。";
          return;
        }
        box.innerHTML = `已匯入綁 LINE 名單 <strong>${src.total} 人</strong>（已綁定 ${src.matched} 人）。` +
          `<button type="button" class="btn btn-primary btn-block mt-2" id="useLineRosterBtn">使用 LINE 名單作為乘客名單</button>` +
          `<div style="margin-top:6px;">按了先預覽（依名單順序編項次，存檔前可改車號、車長、不搭車），確認存檔才生效；也可改用下方貼 JSON 另外匯入。</div>`;
        document.getElementById("useLineRosterBtn").addEventListener("click", () => {
          if (a && !confirm("目前還有沒存檔的匯入內容，要放棄並改用 LINE 名單嗎？")) return;
          const bus = Object.keys(n).sort()[0] || "A";
          a = { title: "", source: "line", buses: { [bus]: { bus, title: "", expectedCount: null, expectedLeaderNo: null,
            passengers: src.members.map((m, idx) => ({ no: idx + 1, name: m.name,
              note: m.lineName && m.lineName !== m.name ? "LINE：" + m.lineName : "",
              leader: false, noBus: false, roomNo: null, roomType: null, roomSize: 0, roommates: [] })) } } };
          r();
          s.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      } catch (e) {
        box.innerHTML = "綁 LINE 名單讀取失敗，可用下方貼 JSON 匯入乘客名單。";
      }
    })(),
        document.getElementById("parseRosterBtn").addEventListener("click", () => {
      const e = document.getElementById("rosterJson").value;
      if (e.trim())
        try {
          ((a = parseRosterJson(e)),
            r(),
            s.scrollIntoView({ behavior: "smooth", block: "start" }));
        } catch (e) {
          alert(
            "JSON 格式看不懂：" + e.message + "\n請確認是完整複製 AI 的輸出",
          );
        }
      else alert("請先貼上 AI 輸出的 JSON");
    }));
}
async function renderCheckinStatus() {
  const e = document.getElementById("app"),
    t = params.get("round");
  let n = {};
  if (!t)
    return void (e.innerHTML =
      '<div class="empty">❌ 缺少報到調查次別參數</div>');
  const { status: i } = await checkIsManager(profile.userId),
    a = "approved" === i;
  let s = null,
    r = !1,
    o = null;
  try {
    r = await fetchCheckinPublic(activityId, t);
  } catch (e) {}
  if (!a) {
    try {
      o = await fetchRosters(activityId);
    } catch (e) {}
    const t = Object.keys(o || {}).filter((e) => o[e] && o[e].leaderNo);
    if (
      ((s =
        t.find(
          (e) =>
            String(readLocalJson(rosterNumberCacheKey(activityId, e)) || "") ===
            String(o[e].leaderNo),
        ) || null),
      !s && t.length)
    )
      try {
        const e = await checkinUserCode(profile.userId),
          n = e
            ? await fetchCheckinLog({ activityId: activityId, u: e })
            : null;
        s =
          t.find((e) =>
            (n || []).some(
              (t) =>
                "checkin" === t.type &&
                String(t.bus) === e &&
                String(t.roster) === String(o[e].leaderNo),
            ),
          ) || null;
      } catch (e) {}
    if (!s && !r)
      return void (e.innerHTML =
        '<div class="empty">🔒 登記情形目前只開放給管理者和車長<br><span class="text-small">車長要先在報到時從名單選自己的名字，才看得到自己那台車</span></div>');
  }
  const l = a
    ? ""
    : s
      ? `<div class="text-small" style="margin-bottom:10px; color:var(--teal);">👀 唯讀｜你是 ${s} 車車長${r ? "（其他車：管理者已開放）" : ""}</div>`
      : '<div class="text-small" style="margin-bottom:10px; color:var(--teal);">👀 唯讀｜管理者已開放登記情形</div>';
  function d(e, t) {
    const i = document.getElementById("statusBody");
    if (e && e.total) {
      const t = "";
      i.innerHTML =
        `<div style="font-weight:700; margin-bottom:10px; font-size: 0.9rem; color: var(--text-secondary);">共 ${e.total} 人已完成報到調查</div>` +
        Object.keys(e.byBus)
          .sort()
          .map((t) => {
            return `\n          <div class="waitlist-activity-section">\n            <p class="waitlist-activity-title">🚌 ${t} 車（${e.byBus[t].length} 人）</p>\n            ${((i = e.byBus[t]), [...i].sort((e, t) => (Number(e.rosterNumber) || 999999) - (Number(t.rosterNumber) || 999999))).map((e) => `\n              <div class="waitlist-row" style="display:flex;justify-content:space-between;align-items:center;gap:10px;">\n                <div>\n                  <div class="name">${e.rosterNumber ? `項次${e.rosterNumber}｜` : ""}${resolveDisplayName(e, n)}</div>\n                  <div class="meta">報到調查時間：${e.createdAt}</div>${e.delay ? `<div class="meta" style="color:#e08a00;">🚶 ${(delayTimeParts(e.delay) || {}).hhmm || ""} 回報晚到約 ${e.delay.delayMinutes} 分鐘</div>` : ""}\n                </div>${delayBadgeHtml(e.delay)}\n              </div>\n            `).join("")}\n          </div>\n        `;
            var i;
          })
          .join("") +
        t;
    } else if (e && e.delays && e.delays.length)
      i.innerHTML =
        '<div class="empty" style="border:none;">目前還沒有人登記</div>' +
        e.delays.map((e) => `\n          <div class="waitlist-row" style="display:flex;justify-content:space-between;align-items:center;gap:10px;">\n            <div>\n              <div class="name">${e.rosterNumber ? `項次${e.rosterNumber}｜` : ""}${resolveDisplayName(e, n)}</div>\n              <div class="meta" style="color:#e08a00;">🚶 ${(delayTimeParts(e) || {}).hhmm || ""} 回報晚到約 ${e.delayMinutes} 分鐘</div>\n            </div>${delayBadgeHtml(e)}\n          </div>\n        `).join("");
    else
      i.innerHTML =
        '<div class="empty" style="border:none;">目前還沒有人登記</div>';
  }
  async function c() {
    const e = document.getElementById("missingBody");
    e.innerHTML =
      '<div class="spinner-wrap" style="padding:10px 0;"><div class="spinner"></div></div>';
    try {
      p(await apiGetMissingRoster(profile.userId, activityId, t));
    } catch (t) {
      e.innerHTML = `<div class="text-small" style="color:var(--stamp);">讀取未報到名單失敗：${t.message}</div>`;
    }
  }
  function p(e) {
    const n = document.getElementById("missingBody");
    {
      const i = Object.keys(e.byBus || {}).filter((e) => a || r || e === s);
      if (!i.length)
        return void (n.innerHTML =
          '<div class="text-small">目前沒有未報到名單（可能是全員已到齊，或這是這個活動第一次報到調查、還沒有歷史名單可以比對）</div>');
      ((n.innerHTML = i
        .map((n) => {
          const i = e.byBus[n];
          if (!a && n !== s)
            return `<div class="waitlist-activity-section" style="border-color:var(--stamp);">\n            <p class="waitlist-activity-title" style="background:#ffece5;">🚌 ${n} 車（${i.length} 人未報到）</p></div>`;
          const r = i.map((e) => {
              const base = e.rosterNumber
                ? e.displayName
                  ? `項次${e.rosterNumber} ${e.displayName} 未報到`
                  : `項次${e.rosterNumber} 未報到`
                : `${e.displayName || "(未提供名稱)"} 未報到`;
              const dp = e.delay ? delayTimeParts(e.delay) : null;
              return e.delay ? `${base}（🚶 ${dp ? dp.hhmm + " " : ""}回報晚到約 ${e.delay.delayMinutes} 分鐘${dp ? "，預計 " + dp.eta + " 到" : ""}）` : base;
            }),
            o =
              `【${activity.title}】第${t}次上車報到｜${n}車未報到名單\n` +
              r.join("\n");
          return `\n          <div class="waitlist-activity-section" style="border-color:var(--stamp);">\n            <p class="waitlist-activity-title" style="background:#ffece5;">🚌 ${n} 車（${i.length} 人未報到）</p>\n            ${i.map((e) => `\n              <div class="waitlist-row" style="display:flex;justify-content:space-between;align-items:center;gap:10px;">\n                <div>\n                  <div class="name">${e.rosterNumber ? (e.displayName ? (e.delay ? `項次${e.rosterNumber} ${e.displayName}` : `項次${e.rosterNumber} ${e.displayName} 未報到`) : `項次${e.rosterNumber} 未報到`) : `${e.displayName || "(未提供名稱)"} 未報到`}</div>${e.delay ? `<div class="meta" style="color:#e08a00;">🚶 ${(delayTimeParts(e.delay) || {}).hhmm || ""} 回報晚到約 ${e.delay.delayMinutes} 分鐘｜預計 ${(delayTimeParts(e.delay) || {}).eta || ""} 到</div>` : ""}\n                </div>${delayBadgeHtml(e.delay)}\n              </div>\n            `).join("")}\n            <div style="padding:10px 16px;">\n              <button class="btn btn-teal btn-block sendMissingBtn" data-text="${encodeURIComponent(o)}">📤 透過 LINE 傳送這台車的未報到名單</button>\n            </div>\n          </div>\n        `;
        })
        .join("")),
        document.querySelectorAll(".sendMissingBtn").forEach((e) => {
          e.addEventListener("click", () =>
            shareTextToTarget(decodeURIComponent(e.dataset.text)),
          );
        }));
    }
  }
  e.innerHTML = `\n    <div class="panel">\n      <h3 class="panel-title">📋 報到調查登記情形：第 ${t} 次</h3>\n      <div class="text-small" style="margin-bottom: 12px;">${activity.date}｜${activity.title}</div>\n      ${l}\n      ${a ? `<label style="display:flex; align-items:center; gap:8px; font-size:.88rem; margin-bottom:10px;">\n        <input type="checkbox" id="publicToggle" style="width:auto;" ${r ? "checked" : ""}> 開放所有人看登記情形（唯讀，未報到只顯示人數）\n      </label>` : ""}\n      <button class="btn btn-ghost btn-block" id="refreshStatusBtn">🔄 重新整理</button>\n      <p class="text-small" id="statusStamp" style="margin-top:6px;"></p>\n      <div id="statusBody" style="margin-top:14px;"></div>\n    </div>\n    <div class="panel">\n      <h3 class="panel-title">🧭 未報到名單</h3>\n      <div id="missingBody"><div class="text-small">載入中…</div></div>\n    </div>\n  `;
  const u = `checkinNames:${activityId}`;
  let m = readLocalJson(u) || {},
    y = 0,
    b = null;
  async function v() {
    if (b) return b;
    try {
      b = await fetchCheckinRoundFile(activityId, t);
    } catch (e) {}
    if ((b || (b = readLocalJson(checkinRoundCacheKey(activityId, t))), !b))
      try {
        b = await apiGetCheckinRound(activityId, t);
      } catch (e) {}
    return (b && writeLocalJson(checkinRoundCacheKey(activityId, t), b), b);
  }
  function g(e, t) {
    const n = (e) => String(e).padStart(2, "0"),
      i = (e) => `${n(e.getHours())}:${n(e.getMinutes())}:${n(e.getSeconds())}`,
      a = document.getElementById("statusStamp");
    a.textContent =
      "public" === e
        ? (t ? `資料最後更新 ${i(new Date(t))}｜` : "") +
          `檢查時間 ${i(new Date())}｜即時更新（每 30 秒自動重新整理）`
        : `更新時間 ${i(new Date())}｜資料來源：伺服器`;
  }
  let f = !1;
  async function h() {
    if (f) return;
    f = !0;
    const e = document.getElementById("refreshStatusBtn"),
      n = document.getElementById("statusBody");
    ((e.disabled = !0),
      (e.textContent = "更新中…"),
      n.innerHTML.trim() ||
        (n.innerHTML =
          '<div class="welcome-loader" style="padding: 20px;"><div class="spinner-pulse"></div></div>'));
    try {
      const [e, i, l] = await Promise.all([
          v(),
          loadCheckinLogVersioned(activityId),
          o ? Promise.resolve(o) : fetchRosters(activityId).catch(() => null),
        ]),
        b = i ? filterRoundEntries(i.entries, e, t) : null;
      if (null === b)
        return a
          ? (await (async function () {
              (d(await apiGetCheckinStatus(profile.userId, activityId, t)),
                c());
            })(),
            void g("gas"))
          : void (n.innerHTML =
              '<div class="empty" style="border:none;">暫時讀不到登記資料，請稍後按重新整理</div>');
      const f = (e) => {
          const t = l && l[e.busLabel],
            n =
              t && e.rosterNumber
                ? (t.passengers || []).find(
                    (t) => String(t.no) === String(e.rosterNumber),
                  )
                : null;
          return (
            n &&
              (e.displayName =
                n.name +
                (e.displayName && e.displayName !== n.name
                  ? `（${e.displayName}）`
                  : "")),
            e
          );
        },
        h = () => {
          const n = buildCheckinStatusFromLog(b, t, m);
          (a ||
            r ||
            !s ||
            (Object.keys(n.byBus).forEach((e) => {
              e !== s && delete n.byBus[e];
            }),
            (n.delays = n.delays.filter((e) => e.busLabel === s)),
            (n.total = Object.values(n.byBus).reduce(
              (e, t) => e + t.length,
              0,
            ))),
            Object.values(n.byBus).forEach((e) => e.forEach(f)),
            n.delays.forEach(f),
            d(n),
            e && p(buildMissingRosterFromLog(b, e, t, m, l || {})));
        };
      (h(),
        !e && a && c(),
        g("public", i.version),
        a &&
          (await (async function (e) {
            if (!e.filter((e) => e && !(e in m)).length || Date.now() - y < 3e4)
              return !1;
            y = Date.now();
            try {
              const e = await apiGetCheckinNames(profile.userId, activityId);
              return (
                (m = Object.assign(m, e || {})),
                writeLocalJson(u, m),
                !0
              );
            } catch (e) {
              return !1;
            }
          })(b.map((e) => e.u))) &&
          h());
    } catch (e) {
      document.querySelector(".waitlist-activity-section") ||
        (n.innerHTML = `<div class="empty" style="border:none; color:var(--stamp);">讀取失敗：${e.message}</div>`);
    } finally {
      ((f = !1), (e.disabled = !1), (e.textContent = "🔄 重新整理"));
    }
  }
  document
    .getElementById("refreshStatusBtn")
    .addEventListener("click", () => h());
  const x = document.getElementById("publicToggle");
  function k() {
    if (!b || !b.startTime) return !1;
    const e =
        new Date(b.startTime).getTime() - 6e4 * safeMinutes(b.earlyMinutes),
      t = b.endTime ? new Date(b.endTime).getTime() : e + 36e5,
      n = Date.now();
    return !isNaN(e) && n >= e - 9e5 && n <= t + 18e5;
  }
  (x &&
    x.addEventListener("change", async () => {
      const e = x.checked;
      x.disabled = !0;
      try {
        (await apiSetCheckinPublic(profile.userId, activityId, t, e),
          (r = e),
          alert(
            e
              ? "已開放：所有人都能看登記情形（唯讀，未報到只顯示人數）"
              : "已關閉：只有管理者和車長看得到",
          ));
      } catch (t) {
        ((x.checked = !e),
          alert(
            "設定失敗：" +
              t.message +
              (/unknown action/.test(t.message)
                ? "\n（伺服器不認得這個操作，請聯繫主辦人）"
                : ""),
          ));
      } finally {
        x.disabled = !1;
      }
    }),
    h(),
    setInterval(() => {
      "visible" === document.visibilityState && k() && h();
    }, 3e4));
}
async function main() {
  if (!activityId)
    return void (document.getElementById("app").innerHTML =
      '<div class="empty">❌ 缺少活動 ID</div>');
  try {
    profile = await requireLogin();
  } catch (e) {
    return void (document.getElementById("app").innerHTML =
      '<div class="empty">🔒 請先登入 LINE 才能使用這個功能</div>');
  }
  let e = "讀取活動資料";
  try {
    if (((activity = await getActivityById(activityId)), !activity))
      return void (document.getElementById("app").innerHTML =
        '<div class="empty">❌ 找不到這個活動</div>');
    const t = {
      payAdmin: "匯款通知管理",
      payShare: "分享匯款通知",
      payForm: "已支付登記",
      payInfo: "支付說明",
      checkinAdmin: "建立上車報到調查",
      checkin: "上車登記",
      checkinStatus: "報到調查情形",
      registrations: "報名名單",
    };
    (((document.getElementById("pageTitle")||{}).textContent = t[view] || "支付登記"),
      (e = "顯示頁面（" + (t[view] || view || "支付說明") + "）"),
      "payAdmin" === view
        ? await renderPayAdmin()
        : "payShare" === view
          ? await renderPayShare()
        : "payForm" === view
          ? await renderPayForm()
          : "checkinAdmin" === view
            ? await renderCheckinAdmin()
            : "checkin" === view
              ? (await renderCheckin(), flushPendingCheckins())
              : "checkinStatus" === view
                ? await renderCheckinStatus()
                : "registrations" === view
                  ? await renderRegistrations()
                  : (await fillPaymentInfo(activity), renderPayInfo()));
  } catch (t) {
    console.error(t);
    const n =
      String((t && t.stack) || "")
        .split("\n")
        .find((e) => /\d+:\d+/.test(e)) || "";
    document.getElementById("app").innerHTML =
      `<div class="empty">載入失敗：${t.message}<br>\n      <small style="color:#999">步驟：${e}｜${(t && t.name) || "Error"}${n ? "｜" + n.trim().slice(0, 120) : ""}</small></div>`;
  }
}
main();
