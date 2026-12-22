/* AI 請求記錄頁（管理者）：Gemini 每次呼叫記錄、今日/近7日統計。
   資料來自 GET /api/admin/ai-log；不含 key/圖片/prompt。 */
let currentProfile = null;
const AI_FEATURE_LABEL = {
  song_lookup: "🎤 查歌手", photo_review: "🖼️ 照片審核",
  anon_review: "🎭 匿名審核", roster_ocr: "📷 名單 OCR",
};
const AI_STATUS_LABEL = { success: "✅ 成功", "429": "⛔ 429 額度", error: "❌ 失敗" };
function escHtml(v) {
  return String(v == null ? "" : v).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
let aiFeature = "", aiStatus = "";
async function loadAiLog() {
  const app = document.getElementById("app");
  try {
    const data = await fetchAiLog(aiFeature, aiStatus);
    renderAiLog(data);
  } catch (e) {
    app.innerHTML = `<div class="empty">讀取失敗：${escHtml(e.message || e)}<br>
      <button class="btn btn-primary" id="aiRetry" style="margin-top:12px;">重新讀取</button></div>`;
    document.getElementById("aiRetry").addEventListener("click", loadAiLog);
  }
}
function statsTable(rows, withDate) {
  if (!rows.length) return `<p style="color:#999;font-size:.88rem;">尚無記錄（功能上線後的新請求才會記錄）</p>`;
  const byKey = {};
  for (const r of rows) {
    const k = (withDate ? r.date + "|" : "") + r.feature;
    byKey[k] ||= { date: r.date, feature: r.feature, success: 0, quota: 0, error: 0 };
    if (r.status === "success") byKey[k].success += r.count;
    else if (r.status === "429") byKey[k].quota += r.count;
    else byKey[k].error += r.count;
  }
  const list = Object.values(byKey).sort((a, b) =>
    String(b.date || "").localeCompare(String(a.date || "")) || a.feature.localeCompare(b.feature));
  return `<div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:.9rem;">
    <tr style="text-align:left;color:#888;">${withDate ? "<th style='padding:6px 4px;'>日期</th>" : ""}
      <th style="padding:6px 4px;">功能</th><th style="padding:6px 4px;">成功</th>
      <th style="padding:6px 4px;">429</th><th style="padding:6px 4px;">失敗</th><th style="padding:6px 4px;">合計</th></tr>
    ${list.map((r) => `<tr style="border-top:1px dashed rgba(23,35,61,.12);">
      ${withDate ? `<td style="padding:6px 4px;white-space:nowrap;">${escHtml(r.date)}</td>` : ""}
      <td style="padding:6px 4px;">${escHtml(AI_FEATURE_LABEL[r.feature] || r.feature)}</td>
      <td style="padding:6px 4px;">${r.success}</td>
      <td style="padding:6px 4px;${r.quota ? "color:#D8572A;font-weight:800;" : ""}">${r.quota}</td>
      <td style="padding:6px 4px;">${r.error}</td>
      <td style="padding:6px 4px;font-weight:800;">${r.success + r.quota + r.error}</td></tr>`).join("")}
  </table></div>`;
}
function quotaBar(label, used, limit) {
  const pct = limit ? Math.min(100, Math.round(used / limit * 100)) : 0;
  const full = used >= limit;
  return `<div style="margin:10px 0;">
    <div style="display:flex;justify-content:space-between;font-size:.9rem;">
      <span>${label}</span><strong style="${full ? "color:#D8572A;" : ""}">${used} / ${limit}${full ? "（已達上限）" : ""}</strong></div>
    <div style="height:10px;border-radius:5px;background:rgba(23,35,61,.12);margin-top:4px;overflow:hidden;">
      <div style="height:100%;width:${pct}%;border-radius:5px;background:${full ? "#D8572A" : "#2F7A72"};"></div></div></div>`;
}
function renderAiLog(data) {
  const app = document.getElementById("app");
  const featureOptions = ["", ...Object.keys(AI_FEATURE_LABEL)].map((f) =>
    `<option value="${f}" ${aiFeature === f ? "selected" : ""}>${f ? AI_FEATURE_LABEL[f] : "全部功能"}</option>`).join("");
  const statusOptions = ["", "success", "429", "error"].map((st) =>
    `<option value="${st}" ${aiStatus === st ? "selected" : ""}>${st ? AI_STATUS_LABEL[st] : "全部狀態"}</option>`).join("");
  app.innerHTML = `
    <div class="panel" style="padding-top:12px;padding-bottom:12px;">
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
        <strong style="flex:1;">🤖 AI 請求記錄</strong>
        <a class="btn btn-ghost" href="group-log.html">👥 群組記錄</a>
        <button class="btn btn-primary" id="aiReload">重新整理</button>
      </div>
      <p style="font-size:.85rem;color:#666;margin:8px 0 0;">
        每次 Gemini 呼叫一筆（查歌手快取命中不打 API、不記錄）。免費額度約：Flash 20 次/日、
        3.1/3.5 Flash-Lite 500 次/日，台北 16:00 重置；實際以 AI Studio Rate limits 為準。<br>
        查歌手用主 key（GEMINI_API_KEY）；照片/匿名審核與名單 OCR 用照片 key（GEMINI_API_KEY_PHOTO）：
        ${data.photoKeySet ? "<strong>已設定，額度分開計算</strong>" : "<strong style='color:#D8572A;'>尚未設定，目前退回主 key 共用額度</strong>"}。</p>
    </div>
    ${data.quota ? `<div class="panel"><p class="panel-title">今日額度用量（太平洋日，台北 16:00 重置）</p>
      ${quotaBar("🖼️ 照片審查（照片＋匿名）", data.quota.reviewUsed, data.quota.reviewLimit)}
      ${quotaBar("📷 名單 OCR", data.quota.ocrUsed, data.quota.ocrLimit)}
      <p style="font-size:.85rem;color:#666;margin:6px 0 0;">緩衝 ${data.quota.buffer} 次保留不用滿（合計 ${data.quota.reviewLimit + data.quota.ocrLimit + data.quota.buffer} / 約 ${data.quota.total} 次）；達上限後審查改人工、OCR 改手動貼上。</p></div>` : ""}
    <div class="panel"><p class="panel-title">今日（${escHtml(data.today)}）各功能次數</p>
      ${statsTable(data.todayStats || [], false)}</div>
    <div class="panel"><p class="panel-title">近 7 日統計</p>
      ${statsTable(data.weekStats || [], true)}</div>
    <div class="panel"><p class="panel-title">最近記錄（最多 200 筆）</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
        <select id="aiFeatureSel" style="padding:8px;border:1.5px solid rgba(23,35,61,.25);border-radius:8px;background:#fff;">${featureOptions}</select>
        <select id="aiStatusSel" style="padding:8px;border:1.5px solid rgba(23,35,61,.25);border-radius:8px;background:#fff;">${statusOptions}</select>
      </div>
      ${(data.records || []).length ? data.records.map((r) => `
        <div style="padding:7px 0;border-top:1px dashed rgba(23,35,61,.12);font-size:.88rem;line-height:1.6;">
          <strong>${escHtml(AI_FEATURE_LABEL[r.feature] || r.feature)}</strong>
          <span style="${r.status === "429" ? "color:#D8572A;font-weight:800;" : ""}">${escHtml(AI_STATUS_LABEL[r.status] || r.status)}</span>
          ｜${escHtml(r.createdAt)}｜${escHtml(r.model)}｜${r.keyLabel === "photo" ? "照片key" : "主key"}
          <br><span style="color:#777;">耗時 ${(r.durationMs / 1000).toFixed(1)} 秒｜輸入 ${r.inputImages} 圖・${r.inputChars} 字${r.httpStatus ? "｜HTTP " + r.httpStatus : ""}</span>
          ${r.error ? `<br><span style="color:#D8572A;">${escHtml(r.error)}</span>` : ""}
        </div>`).join("")
        : `<p style="color:#999;font-size:.88rem;">尚無符合的記錄</p>`}
    </div>`;
  document.getElementById("aiReload").addEventListener("click", loadAiLog);
  document.getElementById("aiFeatureSel").addEventListener("change", (e) => { aiFeature = e.target.value; loadAiLog(); });
  document.getElementById("aiStatusSel").addEventListener("change", (e) => { aiStatus = e.target.value; loadAiLog(); });
}
function renderContent(profile) {
  currentProfile = profile;
  document.getElementById("app").innerHTML = `<div class="loading">讀取 AI 請求記錄中…</div>`;
  loadAiLog();
}
guardManagerPage(document.getElementById("app"), renderContent);
