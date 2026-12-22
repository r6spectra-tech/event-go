let currentProfile = null;
let coverUrls = [];

function escHtml(v) {
  return String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function cardHtml(url, idx) {
  const isDefault = url.includes("/covers/default/");
  return `
  <div class="cover-card">
    <img src="${escHtml(url)}" alt="縮圖 ${idx + 1}" loading="lazy"
      onerror="this.style.opacity=0.25;this.alt='圖片載入失敗'">
    <div class="cover-url">${isDefault ? "預設封面・" : ""}${escHtml(url)}</div>
    ${isDefault ? "" : `<div class="cover-actions">
      <button class="btn btn-ghost editBtn" data-idx="${idx}">修改</button>
      <button class="btn btn-ghost deleteBtn" data-idx="${idx}"
        style="color:var(--stamp);border-color:var(--stamp);">刪除</button>
    </div>`}
  </div>`;
}

async function load() {
  const grid = document.getElementById("grid");
  grid.innerHTML = '<div class="spinner-wrap"><div class="spinner"></div></div>';
  try {
    coverUrls = await fetchCoverImages();
    document.getElementById("count").textContent = `共 ${coverUrls.length} 張`;
    grid.innerHTML = coverUrls.length
      ? coverUrls.map(cardHtml).join("")
      : '<div class="empty">目前沒有縮圖，先在上方新增一張</div>';
    grid.querySelectorAll(".editBtn").forEach((b) =>
      b.addEventListener("click", () => editCover(Number(b.dataset.idx))));
    grid.querySelectorAll(".deleteBtn").forEach((b) =>
      b.addEventListener("click", () => deleteCover(Number(b.dataset.idx))));
  } catch (e) {
    console.error(e);
    grid.innerHTML = `<div class="empty">讀取失敗：${escHtml(e.message)}</div>`;
  }
}

async function addCover() {
  const input = document.getElementById("newUrl");
  const url = input.value.trim();
  if (!url) { alert("請先貼上圖片網址"); return; }
  const btn = document.getElementById("addBtn");
  btn.disabled = true; btn.textContent = "新增中…";
  try {
    await adminAddCoverImage(url);
    input.value = "";
    document.getElementById("preview").style.display = "none";
    await load();
  } catch (e) {
    alert("新增失敗：" + e.message);
  } finally {
    btn.disabled = false; btn.textContent = "新增縮圖";
  }
}

async function editCover(idx) {
  const oldUrl = coverUrls[idx];
  const newUrl = prompt("修改縮圖網址：", oldUrl);
  if (newUrl == null) return;
  const v = newUrl.trim();
  if (!v || v === oldUrl) return;
  try {
    await adminUpdateCoverImage(oldUrl, v);
    await load();
  } catch (e) {
    alert("修改失敗：" + e.message);
  }
}

async function deleteCover(idx) {
  const url = coverUrls[idx];
  if (!confirm(`確定要刪除這張縮圖嗎？\n${url}\n已使用這張圖的活動不會受影響，只是之後選圖時看不到。`)) return;
  try {
    await adminDeleteCoverImage(url);
    await load();
  } catch (e) {
    alert("刪除失敗：" + e.message);
  }
}

function renderContent(profile) {
  currentProfile = profile;
  document.getElementById("app").innerHTML = `
    <div class="panel">
      <p class="panel-title">新增縮圖</p>
      <div class="field">
        <input id="newUrl" type="url" inputmode="url" placeholder="貼上 https 圖片網址（png/jpg/gif/webp）">
      </div>
      <img id="preview" alt="預覽" style="display:none;width:100%;aspect-ratio:20/11;object-fit:cover;border-radius:10px;margin:8px 0;">
      <button class="btn btn-primary btn-block" id="addBtn">新增縮圖</button>
      <p style="font-size:0.72rem;color:#999;margin:6px 0 0;">新增後，新增/編輯活動的選圖處會即時出現這張圖。</p>
    </div>
    <div class="panel">
      <p class="panel-title">縮圖列表 <span class="tag" id="count"></span></p>
      <div id="grid" class="cover-grid"></div>
    </div>
  `;
  const input = document.getElementById("newUrl");
  const preview = document.getElementById("preview");
  input.addEventListener("input", () => {
    const v = input.value.trim();
    if (/^https:\/\//.test(v)) { preview.src = v; preview.style.display = "block"; }
    else preview.style.display = "none";
  });
  preview.addEventListener("error", () => { preview.style.display = "none"; });
  document.getElementById("addBtn").addEventListener("click", addCover);
  load();
}

guardManagerPage(document.getElementById("app"), renderContent);
