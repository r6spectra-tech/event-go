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
function expiryHtml(expiresAt) {
  if (!expiresAt) return "";
  return `｜<span class="gl-expire" data-expires="${escHtml(expiresAt)}"></span>`;
}
function expiryText(expiresAt) {
  const raw = String(expiresAt || "").trim();
  const iso = raw.replace(/\//g, "-").replace(" ", "T");
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + "+08:00");
  if (!Number.isFinite(t)) return escHtml(raw) + " 到期";
  let sec = Math.floor((t - Date.now()) / 1000);
  if (sec <= 0) return `<strong style="color:#D8572A;">已到期</strong>`;
  let n, unit;
  if (sec >= 86400) { n = Math.floor(sec / 86400); unit = "天"; }
  else if (sec >= 3600) { n = Math.floor(sec / 3600); unit = "小時"; }
  else if (sec >= 60) { n = Math.floor(sec / 60); unit = "分"; }
  else { n = sec; unit = "秒"; }
  return `<strong style="color:#D8572A;background:#fff0e6;border-radius:4px;padding:0 4px;">${n}</strong>${unit}到期`;
}
function refreshExpiry() {
  document.querySelectorAll(".gl-expire").forEach((el) => {
    el.innerHTML = expiryText(el.dataset.expires);
  });
}
function statusTagHtml(status) {
  const color = status === "matched" ? "#1d7a4f" : status === "pending" ? "#d92d20" : "#b54708";
  return `<span class="tag" style="color:${color};font-weight:800;">${escHtml(NO_BUS_STATUS_LABEL[status] || status)}</span>`;
}

/* A版：群組卡收合（同時只展開一群）＋區內收合；展開區 C 樣式
   （淡底色＋左綠線＋標題列底色）。已有 LINE 名稱者不顯示 userId 尾碼，
   僅名稱未查得與同名待確認候選按鈕保留尾碼對照。 */
let openGroupKey; // undefined=預設展開第一群；null=全部收合
const openSections = new Set();
const eventPages = {};
const GROUP_LOG_CSS = `<style>
.gl-group-head{cursor:pointer}
.gl-group-body{display:none}
.gl-group.open .gl-group-body{display:block}
.gl-bar{height:7px;background:#eee;border-radius:4px;margin-top:7px;overflow:hidden}
.gl-bar i{display:block;height:100%;background:#2e8b6e;border-radius:4px}
.gl-sec{border-top:1px solid rgba(23,35,61,.1);margin-top:6px}
.gl-sec>summary{cursor:pointer;list-style:none;display:flex;justify-content:space-between;gap:8px;align-items:baseline;padding:11px 2px;font-weight:800;font-size:.95rem}
.gl-sec>summary::-webkit-details-marker{display:none}
.gl-sec>summary .gl-right{color:#999;font-size:.8rem;font-weight:400;white-space:nowrap}
.gl-sec[open]{background:#eef4f8;border:1px solid #d7e3ee;border-left:4px solid #2e8b6e;border-radius:12px;margin:10px -4px 4px;padding:0 12px 10px;overflow:hidden}
.gl-sec[open]>summary{background:#dde9f2;margin:0 -12px 8px;padding:11px 12px}
.gl-sec .gl-nested{margin-top:10px}
</style>`;
function activityLabel(activityId, title) {
  const m = String(activityId || "").match(/(\d+)$/);
  const no = m ? `行程${parseInt(m[1], 10)}` : "";
  return [no, title].filter(Boolean).join("・") || activityId;
}
function sectionHtml(key, title, right, inner) {
  return `<details class="gl-sec" data-sec="${escHtml(key)}" ${openSections.has(key) ? "open" : ""}>
    <summary><span>${title}</span><span class="gl-right">${escHtml(right || "")} ›</span></summary>
    ${inner}</details>`;
}

/* 瘦身：先只載群組清單概要，展開某群組才載該群組明細（detail ?activityId= 直達該群組） */
let summaryData = null, detailData = null, detailGroupId = "";
const targetActivityId = new URLSearchParams(location.search).get("activityId") || "";
let targetHandled = false;
// 未綁定卡帶入的原指令（如 /行程2）：綁定完成提示回群組再打一次（不推播）。
// 只接受群組專用指令白名單，避免任意文字被塞進提示/複製內容。
const pendingCmd = (() => {
  const raw = (new URLSearchParams(location.search).get("cmd") || "").trim();
  return /^\/(行程|當日行程|調查|點歌|分組|烤肉|繳費)\s*\d{0,3}$/.test(raw) ? raw : "";
})();
let bindDoneHtml = "";
function bindDoneBannerHtml() {
  return bindDoneHtml
    ? `<div style="background:#e6f4ec;border:1px solid #bfe3cf;border-radius:12px;padding:12px 14px;margin-bottom:12px;font-size:.95rem;line-height:1.7;">${bindDoneHtml}</div>`
    : (pendingCmd
      ? `<div style="background:#fff7e6;border:1px solid #f0dcb0;border-radius:12px;padding:12px 14px;margin-bottom:12px;font-size:.95rem;line-height:1.7;">📌 群組尚未綁定，展開下方群組選擇活動綁定後，回群組再打一次 <strong>${escHtml(pendingCmd)}</strong> 即可。</div>`
      : "");
}
async function copyPendingCmd(btn) {
  try { await navigator.clipboard.writeText(pendingCmd); }
  catch {
    const ta = document.createElement("textarea");
    ta.value = pendingCmd; document.body.appendChild(ta);
    ta.select(); document.execCommand("copy"); ta.remove();
  }
  if (btn) { btn.textContent = "✅ 已複製，回群組貼上送出"; }
}
function mergedData() {
  const groups = (summaryData.groups || []).map((g) => {
    if (detailData && g.groupId === detailGroupId) {
      const dg = (detailData.groups || [])[0];
      if (dg) return dg;
    }
    return { ...g, members: [],
      boundActivities: (g.boundActivities || []).map((b) => ({
        activityId: b.activityId, activityTitle: b.activityTitle,
        busMembers: [], noBus: [], seat: {}, unlistedNoBus: 0, webJoined: 0, capacity: 0,
      })) };
  });
  return {
    lineTokenSet: summaryData.lineTokenSet, nameBackfill: detailData?.nameBackfill || null,
    countSchemaReady: detailData ? detailData.countSchemaReady : true,
    groups,
    events: detailData?.events || [], memberMoves: detailData?.memberMoves || [],
    activities: detailData?.activities || [],
    boundMembers: detailData?.boundMembers || [], managerTokens: detailData?.managerTokens || [],
    tokenGroups: detailData?.tokenGroups || [], clicks: detailData?.clicks || [],
  };
}
async function expandGroup(groupId) {
  openGroupKey = groupId;
  if (detailGroupId !== groupId || !detailData) {
    detailData = await fetchGroupLogDetail(groupId);
    detailGroupId = groupId;
  }
  render(mergedData());
}
async function load(refresh) {
  const app = document.getElementById("app");
  try {
    summaryData = await fetchGroupLogSummary(refresh);
    if (!targetHandled && targetActivityId) {
      targetHandled = true;
      const g = (summaryData.groups || []).find((x) =>
        (x.boundActivities || []).some((b) => b.activityId === targetActivityId));
      if (g) { await expandGroup(g.groupId); return; }
      openGroupKey = null;
      render(mergedData());
      const msg = document.getElementById("opMsg");
      if (msg) msg.innerHTML = `<span style="color:#D8572A;font-weight:700;">這個活動尚未綁定群組，請展開下方群組後綁定。</span>`;
      return;
    }
    if (openGroupKey) {
      detailData = await fetchGroupLogDetail(openGroupKey);
      detailGroupId = openGroupKey;
    }
    render(mergedData());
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
const EVENTS_PER_PAGE = 10;
function eventsPageHtml(data, gi, groupMasked) {
  const all = (data.events || []).filter((e) => e.groupMasked === groupMasked);
  const total = all.length;
  const pages = Math.max(1, Math.ceil(total / EVENTS_PER_PAGE));
  let page = eventPages[gi] || 0;
  if (page >= pages) page = pages - 1;
  if (page < 0) page = 0;
  eventPages[gi] = page;
  const rows = all.slice(page * EVENTS_PER_PAGE, (page + 1) * EVENTS_PER_PAGE);
  const list = rows.length ? rows.map((e) => `
    <div style="display:flex;gap:8px;padding:6px 0;border-top:1px solid rgba(23,35,61,.1);font-size:.88rem;">
      <span style="flex:1;">${e.type === "message" ? "" : escHtml(EVENT_LABEL[e.type] || e.type)}${e.displayName ? `${e.type === "message" ? "" : "｜"}<strong>${escHtml(e.displayName)}</strong>` : (e.userMasked ? `${e.type === "message" ? "" : "｜"}userId ${escHtml(e.userMasked)}` : "")}</span>
      <span style="color:#999;white-space:nowrap;">${escHtml(e.createdAt)}</span>
    </div>`).join("") : `<p style="color:#999;">尚無事件</p>`;
  const pager = total > EVENTS_PER_PAGE ? `
    <div style="display:flex;gap:10px;align-items:center;justify-content:center;margin-top:10px;font-size:.88rem;">
      <button class="btn btn-ghost" data-ev-page="${gi}|-1" ${page === 0 ? "disabled" : ""} style="padding:4px 14px;">上一頁</button>
      <span>第 ${page + 1} / ${pages} 頁（共 ${total} 筆）</span>
      <button class="btn btn-ghost" data-ev-page="${gi}|1" ${page >= pages - 1 ? "disabled" : ""} style="padding:4px 14px;">下一頁</button>
    </div>` : "";
  return list + pager;
}
const MOVE_LABEL = {
  memberJoined: "➕ 加入", memberLeft: "➖ 離開",
  join: "🤖 bot 加入", leave: "🤖 bot 離開",
};
function memberMovesHtml(data, groupMasked) {
  const all = (data.memberMoves || []).filter((m) => m.groupMasked === groupMasked);
  if (!all.length) return `<p style="color:#999;font-size:.88rem;">尚無人員進出記錄（v171 起開始記錄，舊資料不補）</p>`;
  const rows = all.slice(0, 50).map((m) => `
    <div style="display:flex;gap:8px;padding:6px 0;border-top:1px solid rgba(23,35,61,.1);font-size:.88rem;">
      <span style="flex:1;">${escHtml(MOVE_LABEL[m.type] || m.type)}｜<strong>${escHtml(m.displayName || "（名稱未查得）")}</strong>${m.displayName ? "" : (m.userMasked ? ` <span style="color:#999;">userId ${escHtml(m.userMasked)}</span>` : "")}${m.rosterName ? ` <span class="tag" style="color:#1d7a4f;font-weight:800;">綁名單：${escHtml(m.rosterName)}</span>` : ""}</span>
      <span style="color:#999;white-space:nowrap;">${escHtml(m.createdAt)}</span>
    </div>`).join("");
  return rows + (all.length > 50 ? `<p style="color:#999;font-size:.8rem;">僅列最近 50 筆（共 ${all.length} 筆）</p>` : "");
}
function bindEventsPager(data) {
  document.querySelectorAll("[data-ev-page]").forEach((btn) => btn.addEventListener("click", () => {
    const [gi, delta] = btn.dataset.evPage.split("|");
    eventPages[gi] = (eventPages[gi] || 0) + Number(delta);
    const g = (data.groups || [])[Number(gi)];
    const box = document.getElementById("eventsList-" + gi);
    if (box && g) { box.innerHTML = eventsPageHtml(data, gi, g.groupMasked); bindEventsPager(data); }
  }));
}
function bindCountHandlers(data) {
  const app = document.getElementById("app");
  app.querySelectorAll("[data-step]").forEach((btn) => btn.addEventListener("click", async () => {
    const [kind, key, delta] = btn.dataset.step.split("|");
    btn.disabled = true;
    try {
      const g = (data.groups || []).find((x) => x.groupId === key);
      const b = (data.groups || []).flatMap((x) => x.boundActivities || [])
        .find((x) => x.activityId === key);
      if (kind === "bot") await updateGroupBotCount(key, Math.max(0, (g.botCount ?? 2) + Number(delta)));
      else await updateActivityCountSettings(key,
        { unlistedNoBus: Math.max(0, (b.unlistedNoBus || 0) + Number(delta)) });
      await load();
    } catch (e) { alert("設定失敗：" + (e.message || e)); btn.disabled = false; }
  }));
  app.querySelectorAll("[data-nobus-add]").forEach((btn) => btn.addEventListener("click", async () => {
    const input = document.getElementById("noBusInput-" + btn.dataset.nobusAdd);
    const name = input && input.value.trim();
    if (!name) { alert("請輸入 LINE 名稱"); return; }
    btn.disabled = true;
    try {
      const r = await addNoBusMember(btn.dataset.nobusAdd, name);
      alert(r.status === "matched" ? `「${name}」已配對到已取得 ID`
        : r.status === "ambiguous" ? `「${name}」同名多人，請在名單列按確認`
        : `「${name}」已加入，之後在群組發言會自動配對`);
      await load();
    } catch (e) { alert("新增失敗：" + (e.message || e)); btn.disabled = false; }
  }));
  app.querySelectorAll("[data-nobus-remove]").forEach((btn) => btn.addEventListener("click", async () => {
    if (!confirm("從不搭車名單移除這位？移除後他會被計入搭車推估。")) return;
    btn.disabled = true;
    try { await removeNoBusMember(btn.dataset.nobusRemove); await load(); }
    catch (e) { alert("移除失敗：" + (e.message || e)); btn.disabled = false; }
  }));
  app.querySelectorAll("[data-nobus-confirm]").forEach((btn) => btn.addEventListener("click", async () => {
    const [id, userId] = btn.dataset.nobusConfirm.split("|");
    btn.disabled = true;
    try { await confirmNoBusMember(id, userId); await load(); }
    catch (e) { alert("確認失敗：" + (e.message || e)); btn.disabled = false; }
  }));
// 分批匯入顯示進度：每批 25 筆循序送，逐批更新「匯入中 done/total（pct%）」，
  // 中途失敗已匯入批次保留（重匯冪等略過），錯誤訊息帶已完成筆數。
  function busImportMode(activityId) {
    const sel = document.querySelector(`input[name="busMode-${activityId}"]:checked`);
    return sel ? sel.value : "append";
  }
  function confirmReplace(activityId, newCount) {
    const box = document.querySelector(`[data-bus-mode-box="${activityId}"]`);
    const cur = box ? Number(box.dataset.current) || 0 : 0;
    return confirm(`取代匯入：將清除目前 ${cur} 人舊名單（含已綁定），改匯入這 ${newCount} 人，匯入時自動重新配對。確定？`);
  }
  async function importBusChunked(activityId, entries, btn, mode) {
    const total = entries.length;
    const agg = { added: 0, updated: 0, skipped: 0, matched: 0, pending: 0, ambiguous: 0, cleared: 0 };
    const show = (done) => { btn.textContent =
      `匯入中 ${done}/${total}（${total ? Math.round(done / total * 100) : 100}%）`; };
    show(0);
    if (mode === "replace") {
      // 取代模式整批一次送：後端清舊＋匯入同一操作完成，失敗不留空名單
      const r = await importBusEntries(activityId, entries, "replace");
      for (const k of Object.keys(agg)) agg[k] += Number(r[k]) || 0;
      show(total);
      return agg;
    }
    for (let i = 0; i < total; i += 25) {
      const chunk = entries.slice(i, i + 25);
      let r;
      try { r = await importBusEntries(activityId, chunk); }
      catch (e) { throw new Error(`${e.message || e}（已完成 ${i}/${total} 筆，重匯會略過已匯入）`); }
      for (const k of Object.keys(agg)) agg[k] += Number(r[k]) || 0;
      show(Math.min(i + chunk.length, total));
    }
    return agg;
  }
  app.querySelectorAll("[data-bus-import]").forEach((btn) => btn.addEventListener("click", async () => {
    const ta = document.getElementById("busImport-" + btn.dataset.busImport);
    const text = ta && ta.value.trim();
    if (!text) { alert("請貼上名單（每行一位「稱呼|LINE名稱」，或 Gemini 配對 JSON）"); return; }
    const origLabel = btn.textContent;
    btn.disabled = true;
    try {
      let entries;
      if (text.startsWith("[")) {
        entries = JSON.parse(text).map((e) => ({
          rosterName: e.roster_name || e.rosterName || "",
          lineName: e.line_name || e.lineName || "" }));
      } else {
        entries = text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).map((line) => {
          const parts = line.split(/[|\t]/).map((x) => x.trim()).filter(Boolean);
          return { rosterName: parts[0] || "", lineName: parts[1] || parts[0] || "" };
        });
      }
      const mode = busImportMode(btn.dataset.busImport);
      if (mode === "replace" && !confirmReplace(btn.dataset.busImport, entries.length)) {
        btn.disabled = false; btn.textContent = origLabel; return;
      }
      const r = await importBusChunked(btn.dataset.busImport, entries, btn, mode);
      alert(`匯入完成：${mode === "replace" ? `已清除舊名單 ${r.cleared} 人，` : ""}新增 ${r.added} 人${r.updated ? `、補稱呼 ${r.updated} 人` : ""}（已綁定 ${r.matched}、待發言綁定 ${r.pending}、同名待確認 ${r.ambiguous}），略過重複 ${r.skipped} 人`);
      await load();
    } catch (e) { alert("匯入失敗：" + (e.message || e)); btn.disabled = false; btn.textContent = origLabel; }
  }));
  app.querySelectorAll("[data-bus-remove]").forEach((btn) => btn.addEventListener("click", async () => {
    if (!confirm("從綁 LINE 名單移除這位？")) return;
    btn.disabled = true;
    try { await removeBusMember(btn.dataset.busRemove); await load(); }
    catch (e) { alert("移除失敗：" + (e.message || e)); btn.disabled = false; }
  }));
  app.querySelectorAll("[data-bus-confirm]").forEach((btn) => btn.addEventListener("click", async () => {
    const [id, userId] = btn.dataset.busConfirm.split("|");
    btn.disabled = true;
    try { await confirmBusMember(id, userId); await load(); }
    catch (e) { alert("確認失敗：" + (e.message || e)); btn.disabled = false; }
  }));

  app.querySelectorAll("[data-bus-edit]").forEach((btn) => btn.addEventListener("click", async () => {
    const [id, rosterName, lineName] = btn.dataset.busEdit.split("|");
    const newLine = prompt(`編輯「${rosterName}」的 LINE 名稱（已綁定不會丟綁定）：`, lineName || rosterName);
    if (newLine == null || !newLine.trim()) return;
    btn.disabled = true;
    try { await updateBusMember(id, rosterName, newLine.trim()); await load(); }
    catch (e) { alert("編輯失敗：" + (e.message || e)); btn.disabled = false; }
  }));
  app.querySelectorAll("[data-bus-search]").forEach((input) => {
    const apply = () => {
      const box = document.getElementById("busList-" + input.dataset.busSearch);
      const sel = document.getElementById("busFilter-" + input.dataset.busSearch);
      const q = input.value.trim().toLowerCase();
      const st = sel ? sel.value : "";
      if (!box) return;
      box.querySelectorAll("[data-bus-row]").forEach((row) => {
        const okQ = !q || row.dataset.busRow.toLowerCase().includes(q);
        const okS = !st || row.dataset.busStatus === st;
        row.style.display = okQ && okS ? "" : "none";
      });
    };
    input.addEventListener("input", apply);
    const sel = document.getElementById("busFilter-" + input.dataset.busSearch);
    if (sel) sel.addEventListener("change", apply);
  });
  app.querySelectorAll("[data-bus-copy-prompt]").forEach((btn) => btn.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(BUS_OCR_PROMPT); alert("描述詞已複製，貼給 Gemini 並附上群組成員截圖＋乘車名單截圖（可多張），再把回傳 JSON 貼回下方匯入"); }
    catch (e) { prompt("請手動複製描述詞：", BUS_OCR_PROMPT); }
  }));
  app.querySelectorAll("[data-bus-ocr]").forEach((btn) => btn.addEventListener("click", async () => {
    const activityId = btn.dataset.busOcr;
    const gFiles = [...(document.getElementById("busOcrGroup-" + activityId)?.files || [])];
    const rFiles = [...(document.getElementById("busOcrRoster-" + activityId)?.files || [])];
    if (!gFiles.length || !rFiles.length) { alert("請兩區都選截圖：LINE 群組成員截圖與乘車名單截圖（各可多張）"); return; }
    if (gFiles.length > 12 || rFiles.length > 12 || gFiles.length + rFiles.length > 20) {
      alert("一次最多：每區 12 張、合計 20 張，請分批辨識"); return;
    }
    btn.disabled = true; btn.textContent = "辨識中…（圖多會久一點）";
    try {
      const [groupImages, rosterImages] = await Promise.all([
        Promise.all(gFiles.map(compressOcrImage)), Promise.all(rFiles.map(compressOcrImage))]);
      const r = await ocrBusRoster(activityId, groupImages, rosterImages);
      ocrState[activityId] = { entries: r.entries || [], warnings: r.warnings || [] };
      alert(`辨識完成：乘車名單 ${r.rosterNameCount} 人、群組成員 ${r.lineNameCount} 人，請在下方確認清單修正後按匯入`);
      await load();
    } catch (e) {
      alert("辨識失敗：" + (e.message || e) + "\n可重試，或用「複製描述詞」給外部 Gemini 後手動貼上匯入");
      btn.disabled = false; btn.textContent = "🤖 Gemini 辨識配對";
    }
  }));
  app.querySelectorAll("[data-ocr-del]").forEach((btn) => btn.addEventListener("click", () => {
    btn.closest("[data-ocr-row]")?.remove();
  }));
  app.querySelectorAll("[data-bus-ocr-import]").forEach((btn) => btn.addEventListener("click", async () => {
    const activityId = btn.dataset.busOcrImport;
    const box = document.getElementById("busOcrConfirm-" + activityId);
    const entries = [...box.querySelectorAll("[data-ocr-row]")].map((row) => ({
      rosterName: row.querySelector("[data-ocr-roster]").value.trim(),
      lineName: row.querySelector("[data-ocr-line]").value.trim(),
    })).filter((e) => e.rosterName);
    if (!entries.length) { alert("確認清單是空的"); return; }
    const origLabel = btn.textContent;
    btn.disabled = true;
    try {
      const mode = busImportMode(activityId);
      if (mode === "replace" && !confirmReplace(activityId, entries.length)) {
        btn.disabled = false; btn.textContent = origLabel; return;
      }
      const r = await importBusChunked(activityId, entries, btn, mode);
      delete ocrState[activityId];
      alert(`匯入完成：${mode === "replace" ? `已清除舊名單 ${r.cleared} 人，` : ""}新增 ${r.added} 人${r.updated ? `、補稱呼 ${r.updated} 人` : ""}（已綁定 ${r.matched}、待發言綁定 ${r.pending}、同名待確認 ${r.ambiguous}），略過重複 ${r.skipped} 人`);
      await load();
    } catch (e) { alert("匯入失敗：" + (e.message || e)); btn.disabled = false; btn.textContent = origLabel; }
  }));
  
  app.querySelectorAll("[data-bus-view]").forEach((btn) => btn.addEventListener("click", () => {
    const activityId = btn.dataset.busView;
    const ta = document.getElementById("busImport-" + activityId);
    if (ta) ta.value = busRosterJson(activityId);
    alert("已讀取目前綁 LINE 名單 " + (busMembersByActivity[activityId] || []).length
      + " 人到下方欄位，可修改後再匯入，或按「複製名單 JSON」。");
  }));
  app.querySelectorAll("[data-bus-copy-json]").forEach((btn) => btn.addEventListener("click", async () => {
    const activityId = btn.dataset.busCopyJson;
    const text = busRosterJson(activityId);
    try { await navigator.clipboard.writeText(text);
      alert("✅ 綁 LINE 名單 JSON 已複製（" + (busMembersByActivity[activityId] || []).length + " 人），可貼給 AI 比對或備份。"); }
    catch (e) { const ta = document.getElementById("busImport-" + activityId);
      if (ta) ta.value = text; alert("複製失敗，名單 JSON 已放進下方欄位，請手動複製。"); }
  }));
  app.querySelectorAll("[data-lodging-prompt]").forEach((btn) => btn.addEventListener("click", async () => {
    const msg = document.getElementById("lodgingMsg-" + btn.dataset.lodgingPrompt);
    try { await navigator.clipboard.writeText(LODGING_PROMPT); if (msg) msg.textContent = "✅ 描述詞已複製，貼給 AI 並附住宿名單圖。"; }
    catch (e) { const ta = document.getElementById("lodgingImport-" + btn.dataset.lodgingPrompt);
      if (ta) ta.value = LODGING_PROMPT; if (msg) msg.textContent = "複製失敗，描述詞已放進下方欄位，請手動複製。"; }
  }));
  app.querySelectorAll("[data-lodging-view]").forEach((btn) => btn.addEventListener("click", async () => {
    const activityId = btn.dataset.lodgingView;
    const ta = document.getElementById("lodgingImport-" + activityId);
    const msg = document.getElementById("lodgingMsg-" + activityId);
    if (msg) msg.textContent = "讀取中…";
    try {
      const d = await cfApi("/api/activities/" + encodeURIComponent(activityId) + "/lodging", { auth: true });
      if (ta) ta.value = JSON.stringify({ nights: (d.nights || []).map((n) => ({
        dateLabel: n.dateLabel, hotel: n.hotel,
        rooms: n.rooms.map((r) => ({ type: r.type,
          members: r.members.map((m) => m.name + (m.note ? "（" + m.note + "）" : "")) })),
      })) }, null, 1);
      lodgingCheckCache[activityId] = d; showLodgingCheck(activityId, d.reconcile);
      if (msg) msg.textContent = "已讀取 " + (d.nights || []).length + " 晚，可修改後再匯入。";
    } catch (e) { if (msg) msg.textContent = "❌ " + (e.message || e); }
  }));
  app.querySelectorAll("[data-lodging-import]").forEach((btn) => btn.addEventListener("click", async () => {
    const activityId = btn.dataset.lodgingImport;
    const ta = document.getElementById("lodgingImport-" + activityId);
    const msg = document.getElementById("lodgingMsg-" + activityId);
    let body;
    try { body = normalizeLodgingJson(JSON.parse(ta && ta.value)); }
    catch (e) { if (msg) msg.textContent = "❌ JSON 格式錯誤：" + (e.message || e); return; }
    if (!confirm("整批取代此活動住宿名單（" + body.nights.length + " 晚）？")) return;
    btn.disabled = true; btn.textContent = "匯入中…";
    try {
      const d = await cfApi("/api/activities/" + encodeURIComponent(activityId) + "/lodging",
        { method: "POST", auth: true, body });
      if (msg) msg.textContent = "✅ 匯入完成：" + d.nights + " 晚、" + d.members + " 人次"
        + (d.matched != null ? "，已配對 LINE 名單 " + d.matched + " 人次" : "")
        + (d.unmatched && d.unmatched.length ? "；未配對稱呼：" + d.unmatched.join("、") + "（綁 LINE 名單後會自動補配對）" : "")
        + (d.aliasApplied && d.aliasApplied.length
          ? "；alias 對照套用 " + d.aliasApplied.length + " 人（"
            + d.aliasApplied.map((x) => x.name + "→" + x.target).join("、") + "）" : "")
        + (d.reconcile && d.reconcile.summary
          ? "；LINE 名單多出 " + d.reconcile.summary.extraLinePeople + " 人（見下方核對）" : "")
        + "。成員到官方帳號一對一打 /住宿 即可查。";
      if (d.reconcile) { delete lodgingCheckCache[activityId]; showLodgingCheck(activityId, d.reconcile); }
    } catch (e) { if (msg) msg.textContent = "❌ " + (e.message || e); }
    finally { btn.disabled = false; btn.textContent = "🛏️ 匯入住宿名單（整批取代）"; }
  }));
  app.querySelectorAll("[data-lodging-check]").forEach((btn) => btn.addEventListener("click", async () => {
    const activityId = btn.dataset.lodgingCheck;
    const msg = document.getElementById("lodgingMsg-" + activityId);
    if (msg) msg.textContent = "核對中…";
    try {
      const d = await cfApi("/api/activities/" + encodeURIComponent(activityId) + "/lodging", { auth: true });
      lodgingCheckCache[activityId] = d; showLodgingCheck(activityId, d.reconcile);
      const s = d.reconcile && d.reconcile.summary;
      if (msg) msg.textContent = s ? "🔍 核對完成：住宿 " + s.lodgingPeople + " 人、未配對 "
        + s.unmatchedPeople + " 人、LINE 名單多出 " + s.extraLinePeople + " 人。" : "核對完成。";
    } catch (e) { if (msg) msg.textContent = "❌ " + (e.message || e); }
  }));
  app.querySelectorAll("[data-lodging-copy-check]").forEach((btn) => btn.addEventListener("click", async () => {
    const activityId = btn.dataset.lodgingCopyCheck;
    const msg = document.getElementById("lodgingMsg-" + activityId);
    try {
      let d = lodgingCheckCache[activityId];
      if (!d || !d.reconcile) {
        d = await cfApi("/api/activities/" + encodeURIComponent(activityId) + "/lodging", { auth: true });
        lodgingCheckCache[activityId] = d; showLodgingCheck(activityId, d.reconcile);
      }
      const text = lodgingCheckCopyText(activityId, d);
      try { await navigator.clipboard.writeText(text);
        if (msg) msg.textContent = "✅ 核對 JSON+描述詞已複製，貼給 AI 即可比對。"; }
      catch (e) { const ta = document.getElementById("lodgingImport-" + activityId);
        if (ta) ta.value = text;
        if (msg) msg.textContent = "複製失敗，核對 JSON+描述詞已放進下方欄位，請手動複製。"; }
    } catch (e) { if (msg) msg.textContent = "❌ " + (e.message || e); }
  }));
  app.querySelectorAll("[data-override]").forEach((btn) => btn.addEventListener("click", async () => {
    const [activityId, override] = btn.dataset.override.split("|");
    const msg = override === "force_open"
      ? "手動強制開放報名？推估達名額也不會自動關閉，直到你恢復自動判斷。"
      : "恢復自動判斷？占用車位達名額時會自動關閉報名轉候補。";
    if (!confirm(msg)) return;
    btn.disabled = true;
    try { await updateActivityCountSettings(activityId, { registrationOverride: override }); await load(); }
    catch (e) { alert("設定失敗：" + (e.message || e)); btn.disabled = false; }
  }));
}

const SEAT_STATE_LABEL = {
  open: "報名開放中（自動判斷）", auto_full: "已自動關閉報名（轉候補）",
  manual_open: "手動強制開放中", full: "網頁已報名額滿",
};
const NO_BUS_STATUS_LABEL = { matched: "已綁定", pending: "待發言綁定", ambiguous: "同名待確認" };
function stepperHtml(kind, key, value) {
  return `<span style="display:inline-flex;gap:6px;align-items:center;">
    <button class="btn btn-ghost" data-step="${kind}|${escHtml(key)}|-1" style="padding:4px 14px;">−</button>
    <strong style="min-width:2em;text-align:center;">${value}</strong>
    <button class="btn btn-ghost" data-step="${kind}|${escHtml(key)}|1" style="padding:4px 14px;">＋</button></span>`;
}

const ocrState = {};
const BUS_OCR_PROMPT = "附圖：LINE 群組成員名單截圖＋乘車名單截圖（可能多張、內容有重疊）。請把乘車表每個人配對到群組名單的 LINE 名稱，只輸出 JSON 陣列不要說明：[{\"roster_name\":\"乘車表稱呼\",\"line_name\":\"LINE名稱或null\",\"confidence\":\"high或low\"}]。每個乘車表的人都要一筆、重複出現只留一筆；配不到 line_name 給 null；不確定給 low 不要硬配；不要編造圖上沒有的人。";
async function compressOcrImage(file) {
  const bmp = await createImageBitmap(file).catch(() => null);
  const img = bmp || await new Promise((res, rej) => {
    const i = new Image(); i.onload = () => res(i); i.onerror = rej;
    i.src = URL.createObjectURL(file);
  });
  const scale = Math.min(1, 1400 / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
  canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
  let dataUrl = canvas.toDataURL("image/jpeg", 0.82);
  if (dataUrl.length > 900000) dataUrl = canvas.toDataURL("image/jpeg", 0.6);
  return { mimeType: "image/jpeg", data: dataUrl.split(",")[1] };
}
function ocrConfirmHtml(activityId) {
  const st = ocrState[activityId];
  if (!st) return "";
  const rows = st.entries.map((e) => {
    const warn = !e.line_name || e.confidence !== "high";
    return `<div data-ocr-row style="display:flex;gap:6px;align-items:center;padding:5px 6px;border-radius:8px;${warn ? "background:#fff4e5;border:1px solid #f0c36d;" : ""}">
      <input data-ocr-roster value="${escHtml(e.roster_name)}" style="flex:1 1 0;width:0;min-width:0;padding:6px;border:1.5px solid rgba(23,35,61,.25);border-radius:8px;">
      <span style="color:#999;">→</span>
      <input data-ocr-line value="${escHtml(e.line_name || "")}" placeholder="未配對，請補 LINE 名稱" style="flex:1 1 0;width:0;min-width:0;padding:6px;border:1.5px solid ${warn ? "#e8a33d" : "rgba(23,35,61,.25)"};border-radius:8px;">
      ${warn ? `<span class="tag" style="color:#b54708;font-weight:800;white-space:nowrap;">${e.line_name ? "不確定" : "未配對"}</span>` : ""}
      <button class="btn btn-ghost" data-ocr-del style="flex:none;padding:1px 7px;font-size:.72rem;">✕</button>
    </div>`;
  }).join("");
  return `<div id="busOcrConfirm-${escHtml(activityId)}" style="margin-top:10px;border:2px solid #2e8b6e;border-radius:12px;padding:10px;">
    <p style="font-weight:800;margin:0 0 4px;">辨識確認清單（${st.entries.length} 人）</p>
    <p style="color:#999;font-size:.82rem;margin:0 0 8px;">橘底＝不確定或未配對，請修正 LINE 名稱或刪除；確認後才匯入。</p>
    ${(st.warnings || []).map((w) => `<p style="color:#b54708;font-size:.85rem;margin:0 0 6px;">⚠️ ${escHtml(w)}</p>`).join("")}
    <div style="display:grid;gap:6px;">${rows}</div>
    <button class="btn btn-primary" data-bus-ocr-import="${escHtml(activityId)}" style="margin-top:10px;">確認匯入綁 LINE 名單</button>
  </div>`;
}
const busMembersByActivity = {};
function busRosterJson(activityId) {
  return JSON.stringify((busMembersByActivity[activityId] || []).map((m) => ({
    roster_name: m.rosterName || null, line_name: m.lineName || null,
    status: m.status || "pending", confidence: "high" })), null, 1);
}
function busActivityHtml(b) {
const busList = b.busMembers || [];
busMembersByActivity[b.activityId] = busList;
const nMatched = busList.filter((m) => m.status === "matched").length;
const nPending = busList.filter((m) => m.status === "pending").length;
const nAmbiguous = busList.filter((m) => m.status === "ambiguous").length;
const busRows = busList.length ? busList.map((m, i) => `
  <div data-bus-row="${escHtml(m.rosterName + " " + (m.lineName || "") + " " + (m.displayName || ""))}" data-bus-status="${escHtml(m.status)}"
    style="display:flex;gap:8px;align-items:center;padding:5px 0;border-top:1px dashed rgba(23,35,61,.12);font-size:.9rem;flex-wrap:wrap;">
    <span style="flex:1;">${i + 1}. ${escHtml(m.rosterName || m.lineName || m.displayName || "")}${!m.rosterName ? ` <span class="tag" style="color:#b54708;font-weight:800;">待補稱呼</span>` : ""}${m.displayName && m.displayName !== m.rosterName && m.displayName !== m.lineName ? ` <span style="color:#555;">（${escHtml(m.displayName)}）</span>` : ""}
      ${statusTagHtml(m.status)}
</span>
    ${(m.candidates || []).length ? m.candidates.map((c) =>
      `<button class="btn btn-ghost" data-bus-confirm="${m.id}|${escHtml(c.userId)}" style="padding:3px 10px;font-size:.8rem;">確認 ${escHtml(c.userMasked)}</button>`).join("") : ""}
    <button class="btn btn-ghost" data-bus-edit="${m.id}|${escHtml(m.rosterName)}|${escHtml(m.lineName || "")}" style="flex:none;padding:1px 7px;font-size:.72rem;line-height:1.3;">✏️</button>
    <button class="btn btn-ghost" data-bus-remove="${m.id}" style="flex:none;padding:1px 7px;font-size:.72rem;line-height:1.3;">✕</button>
  </div>`).join("") : `<p style="color:#999;font-size:.88rem;margin:6px 0;">尚無綁 LINE 名單，可用下方截圖辨識或整批匯入預建。</p>`;
if (b.busSchemaReady === false)
  return `<p style="font-size:.88rem;color:#D8572A;margin-top:12px;">綁 LINE 名單資料表尚未建立，請先在 D1 執行 import-bus-roster SQL。</p>`;
return `<div>
      <div style="display:flex;gap:8px;text-align:center;margin:6px 0;">
        <div style="flex:1;background:#e6f4ec;border-radius:10px;padding:8px;"><strong style="font-size:1.1rem;color:#1d7a4f;">${nMatched}</strong><br><span style="font-size:.8rem;">已綁定</span></div>
        <div style="flex:1;background:#fdecec;border-radius:10px;padding:8px;"><strong style="font-size:1.1rem;color:#d92d20;">${nPending}</strong><br><span style="font-size:.8rem;">待發言綁定</span></div>
        <div style="flex:1;background:#fff4e5;border-radius:10px;padding:8px;"><strong style="font-size:1.1rem;color:#b54708;">${nAmbiguous}</strong><br><span style="font-size:.8rem;">同名待確認</span></div>
      </div>
      <p style="color:#999;font-size:.82rem;margin:6px 0;">預建稱呼與 LINE 名稱，成員在群組發言就自動綁定；只有 LINE 名稱（roster_name 為 null）也可先匯入，之後配對匯入會補稱呼不重複。同名多人（例如兩位 Jeff）才需要按確認。✏️ 可編輯 LINE 名稱，已綁定不會丟綁定。</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <input data-bus-search="${escHtml(b.activityId)}" placeholder="搜尋稱呼／LINE 名稱…"
          style="flex:1;min-width:150px;padding:8px;border:1.5px solid rgba(23,35,61,.25);border-radius:8px;">
        <select id="busFilter-${escHtml(b.activityId)}" style="padding:8px;border:1.5px solid rgba(23,35,61,.25);border-radius:8px;background:#fff;">
          <option value="">全部狀態</option><option value="matched">已綁定</option>
          <option value="pending">待發言綁定</option><option value="ambiguous">同名待確認</option>
        </select>
      </div>
      <div id="busList-${escHtml(b.activityId)}">${busRows}</div>
      <div style="margin-top:14px;border-top:1px solid rgba(23,35,61,.12);padding-top:10px;">
        <div data-bus-mode-box="${escHtml(b.activityId)}" data-current="${busList.length}"
          style="display:flex;gap:14px;flex-wrap:wrap;align-items:center;background:#f7f3ea;border-radius:10px;padding:8px 10px;margin-bottom:10px;">
          <strong style="font-size:.9rem;">匯入方式</strong>
          <label style="font-size:.9rem;"><input type="radio" name="busMode-${escHtml(b.activityId)}" value="append" checked> 累積匯入（去重累加）</label>
          <label style="font-size:.9rem;color:#b54708;"><input type="radio" name="busMode-${escHtml(b.activityId)}" value="replace"> 取代匯入（清舊 ${busList.length} 人再匯）</label>
        </div>
        <p style="font-weight:800;margin:0 0 4px;">📷 截圖辨識匯入（Gemini）</p>
        <p style="color:#999;font-size:.82rem;margin:0 0 8px;">兩區都可多張（每區最多 12 張、合計 20 張，160 人捲動截圖分段上傳即可）。截圖會送 Gemini 免費 API 辨識，結果先進確認清單、不直接匯入。</p>
        <label style="display:block;font-size:.9rem;font-weight:700;margin:6px 0 2px;">LINE 群組成員截圖（可多張）
          <input type="file" id="busOcrGroup-${escHtml(b.activityId)}" accept="image/*" multiple style="display:block;margin-top:4px;"></label>
        <label style="display:block;font-size:.9rem;font-weight:700;margin:8px 0 2px;">乘車名單截圖（可多張）
          <input type="file" id="busOcrRoster-${escHtml(b.activityId)}" accept="image/*" multiple style="display:block;margin-top:4px;"></label>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
          <button class="btn btn-primary" data-bus-ocr="${escHtml(b.activityId)}">🤖 Gemini 辨識配對</button>
          <button class="btn btn-ghost" data-bus-copy-prompt>複製描述詞（外部 Gemini 用）</button>
        </div>
        ${ocrConfirmHtml(b.activityId)}
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;">
        <button class="btn btn-ghost" data-bus-view="${escHtml(b.activityId)}">讀取目前名單</button>
        <button class="btn btn-ghost" data-bus-copy-json="${escHtml(b.activityId)}">📋 複製名單 JSON</button>
      </div>
      <textarea id="busImport-${escHtml(b.activityId)}" rows="4"
        placeholder="手動匯入：每行一位「稱呼|LINE名稱」，或貼上 Gemini 配對 JSON"
        style="width:100%;box-sizing:border-box;padding:8px;border:1.5px solid rgba(23,35,61,.25);border-radius:8px;margin-top:12px;"></textarea>
      <button class="btn btn-primary" data-bus-import="${escHtml(b.activityId)}" style="margin-top:6px;">匯入綁 LINE 名單</button>
    </div>`;
}

/* 住宿名單匯入（v226）：群組記錄綁定活動卡片內，貼 JSON 整批取代，
   與 detail 群組區同一 API，匯入時配對綁 LINE 名單。 */
const LODGING_PROMPT = "請辨識住宿名單圖片，輸出 JSON，不要說明文字。格式：{\"nights\":[{\"dateLabel\":\"12/30~31\",\"hotel\":\"飯店名\",\"rooms\":[{\"type\":\"雙人房\",\"members\":[\"姓名（備註）\",\"姓名\"]}]}]}。規則：依備註合併格分房，房型照原文（雙人房/雙床房/三床房/4人房/4人房（1大2小）等），姓名照原文含括號註記（素食/不住/台中/高雄/寵物房），不住者放該晚 rooms 最後一組 {\"type\":\"不住\",\"members\":[...]}，多晚依第一晚到最後一晚排序，辨識不清標 ? 不要猜。";
function normalizeLodgingJson(parsed) {
  const nights = Array.isArray(parsed) ? parsed
    : (parsed && (parsed.nights || (parsed.lodging && parsed.lodging.nights)
      || (Array.isArray(parsed.lodging) ? parsed.lodging : null)));
  if (!Array.isArray(nights) || !nights.length)
    throw new Error("JSON 需為 {nights:[...]}、每晚一筆陣列，或含比對結果的 {lodging:{nights:[...]},aliases:[...]}");
  const extra = {};
  if (parsed && !Array.isArray(parsed))
    for (const k of ["aliases","alias","nameAliases","aliasMap","matches","matchedPairs","samePerson","reconcile","comparison","lineComparison"])
      if (parsed[k] != null) extra[k] = parsed[k];
  return { ...extra, nights: nights.map((n) => {
    const rooms = (Array.isArray(n.rooms) ? n.rooms : []).map((r) => Array.isArray(r)
      ? { type: r[0], members: r[1] } : { type: r.type, members: r.members });
    const notStaying = n.not_staying || n.notStaying;
    if (Array.isArray(notStaying) && notStaying.length) rooms.push({ type: "不住", members: notStaying });
    return { dateLabel: n.dateLabel || n.date_label || n.date || "", hotel: n.hotel || "", rooms };
  }) };
}
/* 住宿與 LINE 名單核對（v229）：顯示未配對/多出/每晚缺席，
   並可複製核對 JSON+描述詞給外部 AI 複核（疑似同一人不同稱呼）。 */
const lodgingCheckCache = {};
const LODGING_CHECK_PROMPT = "請比對以下住宿名單與 LINE 名單（綁 LINE 名單），只輸出 JSON、不要說明文字，格式：{\"analysis\":[\"條列結論\"],\"nights\":[原住宿名單每晚原樣保留],\"aliases\":[{\"lodgingName\":\"住宿稱呼\",\"rosterName\":\"LINE名單稱呼或LINE名\"}]}。analysis 條列：1) 住宿有、LINE 名單沒有或未綁定；2) LINE 名單有、住宿任一晚都沒有；3) 每晚缺席與不住是否合理；4) 同晚重複；5) 複核 reconcile 初步結果不一致處；6) obtainedUnmatched（已取得 ID 但未綁進 LINE 名單者）逐一判斷可能是住宿未配對的誰。aliases 只放你判斷為同一人但稱呼不同者（英文名/暱稱/空格/大小寫差異），不確定不要放、不要自行改住宿名單姓名；這份 JSON 可直接貼回住宿匯入，系統會依 aliases 套用配對。\n\nJSON：\n";
function lodgingCheckHtml(rec, activityId) {
  if (!rec || !rec.summary) return "";
  const s = rec.summary;
  const ol = (items, fmt) => items && items.length
    ? `<ol style="margin:2px 0 8px;padding-left:1.6em;">${items.map((u) => `<li style="margin:2px 0;">${escHtml(fmt(u))}</li>`).join("")}</ol>`
    : `<p style="margin:2px 0 8px;">無</p>`;
  const head = (label) => `<p style="margin:8px 0 2px;"><strong>${label}</strong></p>`;
  // v235 手動綁定下拉：住宿未配對稱呼＋LINE 名單未綁定稱呼（去重），
  // 顯示名含稱呼者預選（如顏文字夾 Wade → WADE），管理者確認後按綁定。
  const norm = (v) => String(v || "").toLowerCase().replace(/[\s　·・.\-_*~～]/g, "");
  const bindNames = [];
  for (const n of [...(rec.unmatched || []).map((u) => u.name),
      ...(rec.lineRoster || []).filter((r) => !r.bound).map((r) => r.rosterName || r.lineName)])
    if (n && !bindNames.some((x) => norm(x) === norm(n))) bindNames.push(n);
  const obtainedOl = (items) => items && items.length
    ? `<ol style="margin:2px 0 8px;padding-left:1.6em;">${items.map((u) => {
        const dn = norm(u.displayName);
        const suggest = bindNames.find((n) => dn && norm(n) && (dn.includes(norm(n)) || norm(n).includes(dn)));
        return `<li style="margin:6px 0;">${escHtml(`${u.displayName}（${(u.sources || []).join("/") || "已取得"}，${u.userMasked}；${u.rosterHint}；${u.lodgingHint}）`)}
          ${activityId && bindNames.length ? `<div style="display:flex;gap:6px;margin-top:4px;flex-wrap:wrap;">
            <select data-manual-bind-name="${escHtml(u.userMasked)}" style="flex:1;min-width:140px;padding:6px;border:1.5px solid rgba(23,35,61,.25);border-radius:8px;">
              <option value="">選稱呼手動綁定…</option>
              ${bindNames.map((n) => `<option value="${escHtml(n)}"${n === suggest ? " selected" : ""}>${escHtml(n)}</option>`).join("")}
            </select>
            <button class="btn btn-primary" data-manual-bind="${escHtml(activityId)}|${escHtml(u.userMasked)}" style="padding:6px 14px;">綁定</button>
          </div>` : ""}</li>`;
      }).join("")}</ol>`
    : `<p style="margin:2px 0 8px;">無</p>`;
  return `<div style="background:rgba(47,122,114,.07);border-radius:8px;padding:8px 10px;margin-top:8px;font-size:.86rem;line-height:1.6;">
    <p style="margin:4px 0;"><strong>🔍 核對：</strong>住宿 ${s.lodgingPeople} 人（${s.lodgingPersonNights} 人次）、LINE 名單 ${s.lineRoster} 人（已綁定 ${s.lineBound}）、已配對 ${s.matchedPeople} 人</p>
    ${head("⚠️ 住宿未配對 " + s.unmatchedPeople + " 人")}
    ${ol(rec.unmatched, (u) => `${u.name}（第${u.nights.join("/")}晚，${u.reason}）`)}
    ${s.obtainedIds != null ? head("🆔 已取得 ID " + s.obtainedIds + " 人、未綁進 LINE 名單 " + (s.obtainedUnmatchedPeople || 0) + " 人（可下拉選稱呼手動綁定）")
      + obtainedOl(rec.obtainedUnmatched) : ""}
    ${head("➕ LINE 名單多出 " + s.extraLinePeople + " 人")}
    ${ol(rec.extraLine, (u) => `${u.rosterName || u.lineName}${u.rosterName && u.lineName ? "／" + u.lineName : ""}（${u.bound ? "已綁定" : u.status}）`)}
    ${(rec.perNight || []).map((n) => head(`🌙 第${n.nightNo}晚 ${escHtml(n.dateLabel || "")} ${n.people} 人`)
      + ((n.notStaying && n.notStaying.length) || (n.absent && n.absent.length)
        ? ol([...(n.notStaying || []).map((x) => "不住：" + x), ...(n.absent || []).map((x) => "未列名單：" + x)], (x) => x)
        : `<p style="margin:2px 0 8px;">全員到齊</p>`)).join("")}
    ${rec.duplicates && rec.duplicates.length
      ? head("♻️ 同晚重複") + ol(rec.duplicates, (d) => `${d.name}（第${d.nightNo}晚 x${d.count}）`) : ""}
  </div>`;
}
function showLodgingCheck(activityId, rec) {
  const box = document.getElementById("lodgingCheck-" + activityId);
  if (!box) return;
  box.innerHTML = lodgingCheckHtml(rec, activityId);
  box.querySelectorAll("[data-manual-bind]").forEach((btn) => btn.addEventListener("click", async () => {
    const [actId, userMasked] = btn.dataset.manualBind.split("|");
    const sel = box.querySelector(`[data-manual-bind-name="${CSS.escape(userMasked)}"]`);
    const name = sel && sel.value;
    const msg = document.getElementById("lodgingMsg-" + actId);
    if (!name) { if (msg) msg.textContent = "❌ 請先下拉選擇要綁定的稱呼。"; return; }
    if (!confirm(`把這個已取得 ID（${userMasked}）手動綁定為「${name}」？\n住宿與 LINE 名單會一起綁定。`)) return;
    btn.disabled = true; btn.textContent = "綁定中…";
    try {
      const d = await cfApi("/api/activities/" + encodeURIComponent(actId) + "/lodging/manual-bind",
        { method: "POST", auth: true, body: { userMasked, name } });
      if (msg) msg.textContent = `✅ 已手動綁定：${d.displayName || userMasked} →「${d.name}」，住宿與 LINE 名單已配對。`;
      if (lodgingCheckCache[actId]) lodgingCheckCache[actId].reconcile = d.reconcile;
      showLodgingCheck(actId, d.reconcile);
    } catch (e) {
      if (msg) msg.textContent = "❌ " + (e.message || e);
      btn.disabled = false; btn.textContent = "綁定";
    }
  }));
}
function lodgingCheckCopyText(activityId, d) {
  const payload = { activityId,
    lodging: { nights: (d.nights || []).map((n) => ({ nightNo: n.nightNo,
      dateLabel: n.dateLabel, hotel: n.hotel,
      rooms: (n.rooms || []).map((r) => ({ type: r.type,
        members: (r.members || []).map((m) => m.name + (m.note ? "（" + m.note + "）" : "")) })) })) },
    lineRoster: (d.reconcile && d.reconcile.lineRoster) || [],
    reconcile: d.reconcile || null };
  return LODGING_CHECK_PROMPT + JSON.stringify(payload, null, 1);
}
function lodgingActivityHtml(b) {
  const id = escHtml(b.activityId);
  return `<div>
    <p style="color:#999;font-size:.82rem;margin:6px 0;">貼上 JSON 整批取代本活動住宿名單（一晚一筆），匯入時自動配對綁 LINE 名單；成員到官方帳號一對一打 /住宿 看自己每晚跟誰睡。</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      <button class="btn btn-ghost" data-lodging-prompt="${id}">📋 複製給 AI 的描述詞</button>
      <button class="btn btn-ghost" data-lodging-view="${id}">讀取目前名單</button>
      <button class="btn btn-ghost" data-lodging-check="${id}">🔍 核對 LINE 名單</button>
      <button class="btn btn-ghost" data-lodging-copy-check="${id}">📋 複製核對 JSON+描述詞</button>
    </div>
    <textarea id="lodgingImport-${id}" rows="6"
      placeholder='{"nights":[{"dateLabel":"12/30~31","hotel":"飯店名","rooms":[{"type":"雙人房","members":["姓名（備註）","姓名"]}]}]}'
      style="width:100%;box-sizing:border-box;padding:8px;border:1.5px solid rgba(23,35,61,.25);border-radius:8px;margin-top:10px;font-family:monospace;font-size:12px;"></textarea>
    <button class="btn btn-primary" data-lodging-import="${id}" style="margin-top:6px;">🛏️ 匯入住宿名單（整批取代）</button>
    <p id="lodgingMsg-${id}" style="font-size:.88rem;margin:8px 0 0;line-height:1.7;"></p>
    <div id="lodgingCheck-${id}"></div>
  </div>`;
}
function countSettingsHtml(g, schemaReady, bindHtmlStr) {
  if (!schemaReady) return `<div>${bindHtmlStr || ""}
    <p style="font-size:.88rem;color:#D8572A;">資料表尚未建立，請先在 D1 執行 import-group-count SQL，之後這裡可設定 bot 數與不搭車名單；未跑前報名維持舊判斷。</p></div>`;
  const acts = (g.boundActivities || []).map((b) => {
    const seat = b.seat || {};
    const state = seat.state || "open";
    const noBusRows = (b.noBus || []).length ? b.noBus.map((nb) => `
      <div style="display:flex;gap:8px;align-items:center;padding:6px 0;border-top:1px dashed rgba(23,35,61,.12);font-size:.9rem;flex-wrap:wrap;">
        <span style="flex:1;">${escHtml(nb.displayName)}
          ${statusTagHtml(nb.status)}
</span>
        ${(nb.candidates || []).length > 1 ? nb.candidates.map((c) =>
          `<button class="btn btn-ghost" data-nobus-confirm="${nb.id}|${escHtml(c.userId)}" style="padding:3px 10px;font-size:.8rem;">確認 ${escHtml(c.userMasked)}</button>`).join("") : ""}
        <button class="btn btn-ghost" data-nobus-remove="${nb.id}" style="flex:none;padding:1px 7px;font-size:.72rem;line-height:1.3;">✕</button>
      </div>`).join("") : `<p style="color:#999;font-size:.88rem;margin:6px 0;">尚無不搭車名單</p>`;
    const seatRows = seat.estimate == null
      ? `<p style="font-size:.88rem;color:#999;">群組總數未知，搭車推估未套用，報名以網頁已報名判斷。</p>`
      : `<div style="font-size:.92rem;line-height:1.9;">
          群組總數 <strong>${seat.groupRawCount}</strong> 人 − bot ${seat.botCount}
          − 不搭車合計 ${seat.noBusTotal}（名單 ${seat.noBusListCount}＋未列名 ${b.unlistedNoBus}）
          ＝ 群組搭車推估 <strong>${seat.estimate}</strong> 人<br>
          遊覽車名額 ${b.capacity || "不限"}｜網頁已報名 ${b.webJoined}
          ｜占用車位（取較大）<strong>${seat.occupied}</strong>${seat.remaining != null ? `｜剩餘車位 ${seat.remaining}` : ""}
        </div>`;
    return `<div style="border-top:1px solid rgba(23,35,61,.1);padding-top:10px;margin-top:10px;">
      <p style="font-weight:800;margin:0 0 6px;">${escHtml(b.activityTitle || b.activityId)}・不搭車與報名狀態</p>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:.92rem;">
        <span>未列名不搭車 <span style="color:#999;font-size:.8rem;">（只填名單外的人）</span></span>
        ${stepperHtml("unlisted", b.activityId, b.unlistedNoBus)}
      </div>
      <p style="font-weight:700;margin:12px 0 4px;font-size:.92rem;">不搭車名單（本活動）</p>
      <p style="color:#999;font-size:.82rem;margin:0 0 6px;">新增先比對已取得 ID，沒配到等群組發言自動配對；同名多人待確認。</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <input id="noBusInput-${escHtml(b.activityId)}" placeholder="輸入 LINE 名稱…"
          style="flex:1;min-width:160px;padding:8px;border:1.5px solid rgba(23,35,61,.25);border-radius:8px;">
        <button class="btn btn-primary" data-nobus-add="${escHtml(b.activityId)}">＋ 新增</button>
      </div>
      ${noBusRows}
      <p style="background:rgba(47,122,114,.12);border-radius:8px;padding:6px 10px;font-size:.88rem;">
        不搭車合計 ＝ 名單 ${(b.noBus || []).length} ＋ 未列名 ${b.unlistedNoBus} ＝ ${seat.noBusTotal ?? (b.noBus || []).length + b.unlistedNoBus} 人</p>
      ${seatRows}
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:8px;">
        <span class="tag" style="${state === "auto_full" || state === "full" ? "background:#D8572A;color:#fff;" : ""}">${escHtml(SEAT_STATE_LABEL[state] || state)}</span>
        ${b.override === "force_open"
          ? `<button class="btn btn-ghost" data-override="${escHtml(b.activityId)}|auto">恢復自動判斷</button>`
          : `<button class="btn btn-ghost" data-override="${escHtml(b.activityId)}|force_open">手動強制開放報名</button>`}
      </div>
    </div>`;
  }).join("");
  return `<div>
    ${bindHtmlStr || ""}
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:.92rem;">
      <span>bot 數 <span style="color:#999;font-size:.8rem;">（群組層級，換活動沿用）</span></span>
      ${stepperHtml("bot", g.groupId, g.botCount ?? 2)}
    </div>
    ${acts || `<p style="color:#999;font-size:.88rem;">綁定活動後，這裡可設定不搭車名單與報名開關。</p>`}
  </div>`;
}

function bindControlsHtml(data, g, gi) {
  return `<div style="margin:0 0 10px;">
    ${g.boundActivities.length
      ? `<p style="font-size:.88rem;margin:0 0 8px;">已綁定活動：${g.boundActivities.map((b) =>
          `${escHtml(activityLabel(b.activityId, b.activityTitle))}
           <button class="btn btn-ghost" data-unbind-activity="${escHtml(b.activityId)}"
             data-unbind-title="${escHtml(b.activityTitle || b.activityId)}" style="padding:2px 10px;font-size:.8rem;">解除綁定</button>`).join("、")}</p>`
      : `<p style="font-size:.88rem;margin:0 0 8px;color:#D8572A;font-weight:700;">尚未綁定活動</p>`}
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
      <select id="bindSel-${gi}" style="flex:1;min-width:180px;padding:8px;border:1.5px solid rgba(23,35,61,.25);border-radius:8px;background:#fff;">
        <option value="">選擇要綁定的進行中活動…</option>
        ${(data.activities || [])
          .filter((a) => !g.boundActivities.some((b) => b.activityId === a.activityId))
          .map((a) => `<option value="${escHtml(a.activityId)}"
            data-bound-masked="${escHtml(a.boundGroupMasked || "")}"
            data-title="${escHtml(a.title || a.activityId)}">${escHtml(activityLabel(a.activityId, a.title))}${
            a.dateText || a.eventDate ? `（${escHtml(a.dateText || a.eventDate)}）` : ""}${
            a.boundGroupMasked ? `｜已綁其他群組` : ""}</option>`).join("")}
      </select>
      <button class="btn btn-primary" data-bind-group="${escHtml(g.groupId)}" data-bind-sel="bindSel-${gi}">綁定活動</button>
    </div>
  </div>`;
}
function membersHtml(g) {
  if (!g.members.length) return `<p style="color:#999;font-size:.88rem;">還沒記錄到成員：在群組發一則訊息，或等成員加入/參加調查查核後會出現。</p>`;
  return g.members.map((m) => `
    <div style="display:flex;gap:8px;align-items:baseline;padding:7px 0;border-top:1px dashed rgba(23,35,61,.12);">
      <div style="flex:1;min-width:0;">
        <strong>${escHtml(m.displayName || "（名稱未查得）")}</strong>
        ${m.displayName ? "" : `<span style="color:#999;font-size:.8rem;">userId ${escHtml(m.userMasked)}</span>`}
        <div style="font-size:.8rem;color:#777;">
          發言 ${m.messageCount} 次｜來源 ${escHtml(m.source || "-")}
          ${m.leftAt ? `｜已離群 ${escHtml(m.leftAt)}` : ""}
        </div>
      </div>
    </div>`).join("");
}
function boundMembersHtml(list, showTitle) {
  if (!list.length) return `<p style="color:#999;font-size:.88rem;">尚無成員資格記錄（群友查看活動詳情/當日行程會自動查核記錄，管理者分享卡點開也會綁定）</p>`;
  return list.map((m) => `
    <div style="display:flex;gap:8px;align-items:center;padding:6px 0;border-top:1px dashed rgba(23,35,61,.12);font-size:.88rem;">
      <span style="flex:1;">${escHtml(m.displayName || "（未留名）")}${m.displayName ? "" : `（${escHtml(m.userMasked)}）`}
        ${showTitle ? `｜${escHtml(activityLabel(m.activityId, m.activityTitle))}` : ""}
        ｜${m.source === "group" ? "群組查核確認" : m.source === "backup_card" ? "備份卡點擊" : "點卡綁定"} ${escHtml(m.boundAt)}
        ${m.checkedAt ? `｜最後查核 ${escHtml(m.checkedAt)}` : ""}</span>
      <button class="btn btn-ghost" data-remove-member="${escHtml(m.activityId)}|${escHtml(m.userId)}" style="flex:none;padding:3px 12px;font-size:.8rem;line-height:1.4;">移除</button>
    </div>`).join("");
}
function tokenGroupsHtml(list, showTitle) {
  if (!list.length) return `<p style="color:#999;font-size:.88rem;">尚無管理者分享 token（管理者分享活動/行程/調查卡後會出現，點開後點擊依 token 分群記錄）</p>`;
  return list.map((g) => `
    <details class="gl-nested" style="border-top:1px dashed rgba(23,35,61,.15);padding:6px 0;">
      <summary style="cursor:pointer;font-size:.88rem;line-height:1.6;">
        ${escHtml(purposeLabel(g.purpose))}${showTitle ? `｜${escHtml(activityLabel(g.activityId, g.activityTitle))}` : ""}
        ${g.createdByName ? `｜${escHtml(g.createdByName)} 分享` : ""}
        ${g.createdAt ? `<br>${escHtml(g.createdAt)}` : ""}
        ｜<strong>點擊 ${g.clickTotal} 筆</strong>
        ${expiryHtml(g.expiresAt)}
        ${g.revokedAt ? `｜<strong style="color:#D8572A;">已撤銷 ${escHtml(g.revokedAt)}</strong>` : ""}
      </summary>
      <div style="margin:4px 0 2px 14px;">
        ${g.clicks.length ? g.clicks.map((c) => `
          <div style="display:flex;gap:8px;padding:5px 0;border-top:1px dashed rgba(23,35,61,.12);font-size:.86rem;">
            <span style="flex:1;">${escHtml(c.displayName || "（未留名）")}${c.displayName ? "" : `（${escHtml(c.userMasked)}）`}
              ｜從${escHtml(CONTEXT_LABEL[c.contextType] || c.contextType)}點開</span>
            <span style="color:#999;white-space:nowrap;">${escHtml(c.clickedAt)}</span>
          </div>`).join("")
          : `<p style="color:#999;font-size:.86rem;margin:4px 0;">尚無點擊</p>`}
        ${g.clickTotal > g.clicks.length ? `<p style="color:#999;font-size:.8rem;margin:4px 0;">僅列最近 ${g.clicks.length} 筆</p>` : ""}
        ${g.revokedAt ? "" : `<button class="btn btn-ghost" data-revoke-token="${escHtml(g.token)}" style="margin-top:6px;">撤銷這顆 token</button>`}
      </div>
    </details>`).join("");
}

function render(data) {
  const app = document.getElementById("app");
  const boundActivityIds = new Set((data.groups || []).flatMap((g) =>
    (g.boundActivities || []).map((b) => b.activityId)));
  if (openGroupKey === undefined) openGroupKey = null; // 清單先全收合，展開才載明細
  const groupsHtml = data.groups.length ? data.groups.map((g, gi) => {
    const actIds = new Set((g.boundActivities || []).map((b) => b.activityId));
    const myBound = (data.boundMembers || []).filter((m) => actIds.has(m.activityId));
    const myTokens = (data.tokenGroups || []).filter((t) => actIds.has(t.activityId));
    const myEvents = (data.events || []).filter((e) => e.groupMasked === g.groupMasked);
    const myMoves = (data.memberMoves || []).filter((m) => m.groupMasked === g.groupMasked);
    const busTotal = (g.boundActivities || []).reduce((n, b) => n + (b.busMembers || []).length, 0);
    const busMatched = (g.boundActivities || []).reduce((n, b) =>
      n + (b.busMembers || []).filter((m) => m.status === "matched").length, 0);
    const obtained = g.obtainedCount ?? g.seenInGroup;
    const pct = g.memberCount ? Math.min(100, Math.round(obtained / g.memberCount * 100)) : 0;
    const estimate = (g.boundActivities || []).map((b) => b.seat && b.seat.estimate)
      .filter((v) => v != null)[0];
    const isOpen = openGroupKey === g.groupId;
    return `
    <div class="panel gl-group ${isOpen ? "open" : ""}" data-group-card="${escHtml(g.groupId)}">
      <div class="gl-group-head" data-group-toggle="${escHtml(g.groupId)}">
        <p class="panel-title" style="display:flex;align-items:center;gap:10px;margin-bottom:4px;">
          ${g.pictureUrl ? `<img src="${escHtml(g.pictureUrl)}" alt="" style="width:36px;height:36px;border-radius:50%;object-fit:cover;flex:none;">` : ""}
          <span style="flex:1;">${escHtml(g.groupName || "（群組名稱未查得）")}</span>
          <span class="tag">${g.botPresent ? "bot 在群內" : "bot 已離群"}</span>
          <span style="color:#999;">${isOpen ? "▴" : "▾"}</span></p>
        <p style="font-size:.82rem;color:#888;margin:0;">
          ${g.boundActivities.length
            ? `綁定：${g.boundActivities.map((b) => escHtml(activityLabel(b.activityId, b.activityTitle))).join("、")}`
            : `<span style="color:#D8572A;font-weight:700;">尚未綁定活動</span>`}
          ｜最後活動 ${escHtml(g.lastSeenAt)}</p>
        <p style="font-size:.95rem;margin:8px 0 0;">
          ${g.memberCount != null
            ? `群組真人 <strong>${g.memberCount}</strong> 人（已扣 ${g.botCount ?? 2} 個 bot）｜已取得 ID <strong>${obtained}</strong> 人（發言 ${g.seenInGroup}｜點卡綁定 ${g.boundCount || 0}，重疊不重複計）${
                g.seenLeft ? `（曾取得含離群 ${g.seenTotal} 人）` : ""}${
                g.missingCount != null ? `｜還差 <strong>${g.missingCount}</strong> 人未取得` : ""}`
            : `群組人數未知${g.summaryError ? `（${escHtml(g.summaryError)}）` : "（bot 離群或查詢失敗）"}｜已取得 ID <strong>${obtained}</strong> 人（發言 ${g.seenInGroup}｜點卡綁定 ${g.boundCount || 0}，重疊不重複計）${
                g.seenLeft ? `（曾取得含離群 ${g.seenTotal} 人）` : ""}`}
          ${g.summaryUpdatedAt ? `<span style="color:#999;font-size:.8rem;">｜人數更新 ${escHtml(g.summaryUpdatedAt)}</span>` : ""}
        </p>
        ${g.memberCount ? `<div class="gl-bar"><i style="width:${pct}%;"></i></div>` : ""}
      </div>
      <div class="gl-group-body">
        ${g.boundActivities.length ? "" : bindControlsHtml(data, g, gi)}
        ${sectionHtml(`${g.groupId}|count`, "⚙️ 人數・不搭車・報名狀態",
          estimate != null ? `推估 ${estimate} 人` : "",
          countSettingsHtml(g, data.countSchemaReady,
            g.boundActivities.length ? bindControlsHtml(data, g, gi) : ""))}
        ${g.boundActivities.length ? sectionHtml(`${g.groupId}|bus`, "🔗 綁 LINE 名單",
          `${busTotal} 人｜已綁定 ${busMatched}`,
          g.boundActivities.map((b) => `
            ${g.boundActivities.length > 1 ? `<p style="font-weight:800;margin:8px 0 4px;">${escHtml(activityLabel(b.activityId, b.activityTitle))}</p>` : ""}
            ${busActivityHtml(b)}`).join("")) : ""}
        ${g.boundActivities.length ? sectionHtml(`${g.groupId}|lodging`, "🛏️ 住宿名單匯入",
          "",
          g.boundActivities.map((b) => `
            ${g.boundActivities.length > 1 ? `<p style="font-weight:800;margin:8px 0 4px;">${escHtml(activityLabel(b.activityId, b.activityTitle))}</p>` : ""}
            ${lodgingActivityHtml(b)}`).join("")) : ""}
        ${sectionHtml(`${g.groupId}|members`, "👥 成員名單", `${g.members.length} 人`,
          membersHtml(g))}
        ${g.boundActivities.length ? sectionHtml(`${g.groupId}|bound`, "🎫 成員資格記錄",
          `${myBound.length} 筆`, boundMembersHtml(myBound, g.boundActivities.length > 1)) : ""}
        ${sectionHtml(`${g.groupId}|moves`, "👥 人員進出", `${myMoves.length} 筆`,
          memberMovesHtml(data, g.groupMasked))}
        ${sectionHtml(`${g.groupId}|events`, "🕘 群組事件", `${myEvents.length} 筆`,
          `<div id="eventsList-${gi}">${eventsPageHtml(data, gi, g.groupMasked)}</div>`)}
        ${g.boundActivities.length ? sectionHtml(`${g.groupId}|tokens`, "🔗 分享 token 點擊",
          `${myTokens.length} 顆`, tokenGroupsHtml(myTokens, g.boundActivities.length > 1)) : ""}
      </div>
    </div>`;
  }).join("")
    : `<div class="panel"><p class="panel-title">尚無群組記錄</p>
       <p style="line-height:1.7;">先在 LINE Developers → Messaging API 開啟
       <strong>Allow bot to join group chats</strong>，把官方帳號拉進活動群組，
       再在群組發一則訊息，回來重新整理就會看到群組與發言者記錄。</p></div>`;
  // 未歸群：活動尚未綁任何群組的資格/token，避免改版後消失
  const orphanBound = (data.boundMembers || []).filter((m) => !boundActivityIds.has(m.activityId));
  const orphanTokens = (data.tokenGroups || []).filter((t) => !boundActivityIds.has(t.activityId));
  const orphanHtml = (orphanBound.length || orphanTokens.length) ? `
    <div class="panel">
      <p class="panel-title">未歸群（活動尚未綁定群組）</p>
      ${orphanBound.length ? sectionHtml("orphan|bound", "🎫 成員資格記錄",
        `${orphanBound.length} 筆`, boundMembersHtml(orphanBound, true)) : ""}
      ${orphanTokens.length ? sectionHtml("orphan|tokens", "🔗 分享 token 點擊",
        `${orphanTokens.length} 顆`, tokenGroupsHtml(orphanTokens, true)) : ""}
    </div>` : "";
  const lineErrors = [...new Set((data.groups || []).map((g) => g.summaryError).filter(Boolean))];
  const backfillFailures = (data.nameBackfill && data.nameBackfill.failures) || [];
  const warnHtml = (!data.lineTokenSet || lineErrors.length || backfillFailures.length) ? `
    <div class="panel" style="border:2px solid #D8572A;">
      <p class="panel-title" style="color:#D8572A;">⚠️ LINE API 查詢失敗（名稱/人數查不到的原因）</p>
      <p style="font-size:.9rem;line-height:1.7;margin:0;">
        ${!data.lineTokenSet ? "Cloudflare runtime 變數 <strong>LINE_CHANNEL_ACCESS_TOKEN</strong> 尚未設定。<br>" : ""}
        ${lineErrors.map((e) => escHtml(e)).join("<br>")}
        ${backfillFailures.map((f) => `<br>補查名稱失敗 ${f.count} 位：${escHtml(f.error)}`).join("")}
        <br>請確認後台設的是 Messaging API channel 的 <strong>Channel access token</strong>（long-lived），
        不是 Channel secret，也不是 LINE Login channel 的 token；放在 Worker runtime
        Variables and Secrets（不是 build 變數）。401 通常是 token 錯誤或已重新發行被作廢，
        403 通常是 token 不屬於這個官方帳號。改好後按「重新整理」會自動重試補名與人數。
      </p>
    </div>` : "";
  app.innerHTML = `
    ${GROUP_LOG_CSS}
    ${bindDoneBannerHtml()}
    ${warnHtml}
    <div class="panel" style="padding-top:12px;padding-bottom:12px;">
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
        <strong style="flex:1;">群組記錄</strong>
        <button class="btn btn-primary" id="reloadBtn">重新整理</button>
        <button class="btn btn-ghost" id="refreshNamesBtn">補查成員顯示名稱</button>
        <a class="btn btn-ghost" href="ai-log.html">🤖 AI 請求記錄</a>
      </div>
      <p id="opMsg" style="font-size:.85rem;color:#666;margin:8px 0 0;"></p>
      ${sectionHtml("top|tg", "🌈 Telegram 通知（彩虹出任務）", "", `
        <p style="font-size:.88rem;line-height:1.7;margin:0 0 8px;">
          活動報名、新地點建議會通知到已綁定管理者的 Telegram。
          按「綁定我的 Telegram」會產生一次性隨機碼連結（10 分鐘有效），
          開啟後在 Telegram 按 Start 即完成綁定，不用再貼 chat_id。</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button class="btn btn-primary" id="tgBindBtn">綁定我的 Telegram</button>
          <button class="btn btn-ghost" id="tgTestBtn">送測試通知</button>
          <button class="btn btn-ghost" id="discordSetupBtn">Discord 建頻道/註冊指令</button>
        </div>
        <div id="tgMsg" style="font-size:.88rem;margin-top:8px;line-height:1.7;"></div>
        <div id="tgBindings" style="font-size:.88rem;margin-top:8px;line-height:1.7;">讀取綁定名單中…</div>`)}
    </div>
    ${groupsHtml}
    ${orphanHtml}`;
  refreshExpiry();
  if (window.__glExpireTimer) clearInterval(window.__glExpireTimer);
  window.__glExpireTimer = setInterval(refreshExpiry, 1000);
  // 群組卡收合：同時只展開一群
  app.querySelectorAll("[data-group-toggle]").forEach((head) => head.addEventListener("click", async () => {
    const key = head.dataset.groupToggle;
    if (openGroupKey === key) { openGroupKey = null; render(mergedData()); return; }
    const msg = document.getElementById("opMsg");
    if (msg) msg.textContent = "讀取該群組明細中…";
    try { await expandGroup(key); }
    catch (e) { if (msg) msg.textContent = "明細讀取失敗：" + (e.message || e); }
  }));
  // 區收合狀態跨重新整理保留
  app.querySelectorAll("details[data-sec]").forEach((d) => d.addEventListener("toggle", () => {
    if (d.open) openSections.add(d.dataset.sec); else openSections.delete(d.dataset.sec);
  }));
  document.getElementById("reloadBtn").addEventListener("click", () => load(true));
  bindEventsPager(data);
  bindCountHandlers(data);
  app.querySelectorAll("[data-bind-group]").forEach((btn) => btn.addEventListener("click", async () => {
    const sel = document.getElementById(btn.dataset.bindSel);
    const activityId = sel && sel.value;
    if (!activityId) { alert("請先選擇要綁定的活動"); return; }
    const opt = sel.options[sel.selectedIndex];
    const title = (opt && opt.dataset.title) || activityId;
    const boundMasked = opt && opt.dataset.boundMasked;
    if (boundMasked && !confirm(`「${title}」已綁定其他群組，確定改綁到這個群組嗎？`)) return;
    btn.disabled = true;
    try {
      await bindActivityGroup(activityId, btn.dataset.bindGroup, Boolean(boundMasked));
      bindDoneHtml = pendingCmd
        ? `✅ 已綁定「${escHtml(title)}」，回群組再打一次 <strong>${escHtml(pendingCmd)}</strong> 就會出現了。` +
          `<br><button class="btn btn-primary" id="copyCmdBtn" style="margin-top:8px;">📋 複製 ${escHtml(pendingCmd)}</button>`
        : `✅ 已綁定「${escHtml(title)}」，群組專用指令（/行程、/調查、/點歌、/分組、/繳費）現在可以在該群組使用了。`;
      await load();
      const copyBtn = document.getElementById("copyCmdBtn");
      if (copyBtn) copyBtn.addEventListener("click", () => copyPendingCmd(copyBtn));
      window.scrollTo({ top: 0, behavior: "smooth" });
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
  const loadTgBindings = async () => {
    const box = document.getElementById("tgBindings");
    try {
      const st = await fetchTelegramStatus();
      if (!st.tokenSet) { box.innerHTML = "尚未設定 <strong>TELEGRAM_BOT_TOKEN</strong>，請先到 Cloudflare 後台加 secret。"; return; }
      if (!st.tableReady) { box.textContent = "綁定資料表尚未建立，請先跑 import-telegram-bind SQL。"; return; }
      box.innerHTML = "<strong>已綁定管理者</strong>" + (st.chatIdSet ? "（另有後台變數 chat_id 一併通知）" : "") + "<br>" +
        (st.bindings.length ? st.bindings.map((b) =>
          `${escHtml(b.displayName || "管理者")}${b.tgName ? "（Telegram：" + escHtml(b.tgName) + "）" : ""}` +
          `${b.mine ? "・我" : ""}｜${escHtml(b.boundAt)} ` +
          `<button class="btn btn-ghost" data-tg-unbind="${escHtml(b.userId)}" style="padding:2px 10px;font-size:.8rem;">解除</button>`
        ).join("<br>") : "尚無人綁定。");
      box.querySelectorAll("[data-tg-unbind]").forEach((b) => b.addEventListener("click", async () => {
        if (!confirm("解除這位管理者的 Telegram 綁定？之後不再收到通知。")) return;
        try { await removeTelegramBinding(b.dataset.tgUnbind); loadTgBindings(); }
        catch (e) { alert("解除失敗：" + (e.message || e)); }
      }));
    } catch (e) { box.textContent = "綁定名單讀取失敗：" + (e.message || e); }
  };
  loadTgBindings();
  document.getElementById("tgBindBtn").addEventListener("click", async (ev) => {
    const msg = document.getElementById("tgMsg");
    ev.target.disabled = true;
    msg.textContent = "產生綁定連結中…";
    try {
      const r = await createTelegramLinkCode();
      msg.innerHTML = `綁定連結（10 分鐘有效、只能用一次）：<br>
        <a href="${escHtml(r.url)}" target="_blank" rel="noopener"><strong>${escHtml(r.url)}</strong></a><br>
        開啟後在 Telegram 按 Start，綁定成功 bot 會回訊息；回來按「重新整理」看名單。`;
      if (window.liff && liff.openWindow) liff.openWindow({ url: r.url, external: true });
      else window.open(r.url, "_blank");
    } catch (e) { msg.textContent = "產生失敗：" + (e.message || e); }
    ev.target.disabled = false;
  });
  document.getElementById("tgTestBtn").addEventListener("click", async (ev) => {
    const msg = document.getElementById("tgMsg");
    ev.target.disabled = true;
    try {
      await sendTelegramTest();
      msg.textContent = "測試通知已送出，請看 Telegram 與 Discord 管理通知頻道。";
    } catch (e) { msg.textContent = "送出失敗：" + (e.message || e); }
    ev.target.disabled = false;
  });
  document.getElementById("discordSetupBtn").addEventListener("click", async (ev) => {
    const msg = document.getElementById("tgMsg");
    ev.target.disabled = true; msg.textContent = "Discord 設定中（註冊 /加入活動、為已綁定活動建頻道）…";
    try {
      const r = await discordSetup();
      const d = r.diagnostics || {};
      const yn = (v) => v === null || v === undefined ? "未知" : (v ? "✅ 有" : "❌ 沒有");
      const fails = r.built.filter(b => !b.ok || b.error).map(b =>
        `<br>${b.ok ? "⚠️" : "❌"} ${escHtml(b.title || b.activityId)}：卡在「${escHtml(b.step || "")}」— ${escHtml(b.error || "")}` +
        (b.hint ? `<br>　→ ${escHtml(b.hint)}` : "")).join("");
      msg.innerHTML = `Discord 完成：指令 /${escHtml(r.command)} 已註冊，已綁定活動 ${r.built.filter(b=>b.ok).length}/${r.built.length} 建好頻道。` +
        `<br>伺服器：${escHtml(d.guildName || "（讀不到）")}｜活動類別：${escHtml(d.activityCategory || "")}｜管理類別：${escHtml(d.managerCategory || "")}` +
        `<br>bot 權限：管理頻道 ${yn(d.canManageChannels)}、管理身分組 ${yn(d.canManageRoles)}、建立邀請 ${yn(d.canCreateInvite)}（一鍵加入需要）` +
        `<br>OAuth 一鍵加入：${r.oauthReady ? "✅ 已啟用" : "❌ 未啟用（Cloudflare 加 DISCORD_CLIENT_SECRET，並在 Developer Portal → OAuth2 → Redirects 加下方網址）"}` +
        (r.oauthRedirectUri ? `<br>OAuth Redirect URI：<br><strong>${escHtml(r.oauthRedirectUri)}</strong>` : "") +
        (d.error ? `<br>健檢失敗：${escHtml(d.error)}${d.hint ? " → " + escHtml(d.hint) : ""}` : "") +
        fails +
        `<br>請到 Developer Portal → 一般資訊 → Interactions Endpoint URL 填：<br><strong>${escHtml(r.interactionsUrl)}</strong>`;
    } catch (e) { msg.textContent = "Discord 設定失敗：" + (e.message || e); }
    ev.target.disabled = false;
  });
  document.getElementById("refreshNamesBtn").addEventListener("click", async (ev) => {
    ev.target.disabled = true;
    const msg = document.getElementById("opMsg");
    try {
      const r = await refreshGroupLogNames();
      const failText = (r.failures || []).map((f) => `${f.error}（${f.count} 位）`).join("；");
      msg.textContent = `已查 ${r.checked} 位，補上 ${r.updated} 位顯示名稱` +
        (r.fromLocal ? `（其中 ${r.fromLocal} 位由報名/點卡記錄補上）` : "") +
        (failText ? `。失敗：${failText}` : "。");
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
