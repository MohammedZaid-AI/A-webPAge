let products = [], cat = "All";
const grid = $("#pgrid"), note = $("#pnote"), dlg = $("#pdlg");

const card = (p, i) => `<article class="pcard" style="--i:${Math.min(i, 12)}">
  <button class="pcard-open" type="button" data-id="${esc(p.id)}" aria-label="View details: ${esc(p.name)}">
    <span class="pcard-media">${p.image_path ? `<img src="${esc(photo(p, 600))}" alt="${esc(p.name)}" loading="lazy" decoding="async">` : `<span class="pcard-none">No photo</span>`}</span>
    <span class="pcard-body"><span class="pcard-cat">${esc(p.category)}</span><h3>${esc(p.name)}</h3>
      <span class="pcard-code">Code ${esc(p.code)}</span><span class="pcard-price">${esc(money(p.price))}</span></span>
  </button>
  <a class="btn btn-sm pcard-buy" href="${esc(buyUrl(p))}" target="_blank" rel="noopener noreferrer">Buy Now</a>
</article>`;

const PER_PAGE = 24;
let q = "", page = 1;
const bar = $("#toolbar"), sel = $("#catSel"), search = $("#search"), count = $("#count"), pager = $("#pager");

function render(){
  const term = q.trim().toLowerCase();
  const shown = products.filter(p => (cat === "All" || p.category === cat) &&
    (!term || `${p.name} ${p.code}`.toLowerCase().includes(term)));
  const pages = Math.max(1, Math.ceil(shown.length / PER_PAGE));
  page = Math.min(page, pages);
  const start = (page - 1) * PER_PAGE;
  grid.innerHTML = shown.slice(start, start + PER_PAGE).map(card).join("");
  note.hidden = shown.length > 0;
  if (!shown.length) note.textContent = products.length ? "No products match." : "No products yet. Check back soon, or ask us on WhatsApp.";
  count.textContent = shown.length ? `Showing ${start + 1}-${Math.min(start + PER_PAGE, shown.length)} of ${shown.length}` : "";
  renderPager(pages);
}
function renderPager(pages){
  pager.hidden = pages < 2;
  if (pages < 2) return;
  const nums = [...new Set([1, page - 1, page, page + 1, pages])].filter(n => n >= 1 && n <= pages).sort((a, b) => a - b);
  let html = `<button type="button" data-p="${page - 1}" ${page === 1 ? "disabled" : ""}>Previous</button>`, prev = 0;
  for (const n of nums){
    if (n - prev > 1) html += `<span class="pager-gap">…</span>`;
    html += `<button type="button" data-p="${n}" ${n === page ? 'aria-current="page"' : ""}>${n}</button>`;
    prev = n;
  }
  html += `<button type="button" data-p="${page + 1}" ${page === pages ? "disabled" : ""}>Next</button>`;
  pager.innerHTML = html;
}
function renderChips(){
  const cats = [...new Set(products.map(p => p.category))].sort((a, b) => a.localeCompare(b));
  bar.hidden = !products.length;
  sel.innerHTML = [`<option value="All">All types (${products.length})</option>`,
    ...cats.map(c => `<option value="${esc(c)}">${esc(c)} (${products.filter(p => p.category === c).length})</option>`)].join("");
  sel.value = cat;
}
sel.addEventListener("change", () => { cat = sel.value; page = 1; render(); });
search.addEventListener("input", () => { q = search.value; page = 1; render(); });
pager.addEventListener("click", e => {
  const b = e.target.closest("button[data-p]"); if (!b || b.disabled) return;
  page = +b.dataset.p; render();
  bar.scrollIntoView({ behavior: "smooth", block: "start" });
});

grid.addEventListener("click", e => {
  const b = e.target.closest(".pcard-open"); if (!b) return;
  const p = products.find(x => x.id === b.dataset.id); if (!p) return;
  const extras = extraImages(p);
  const thumbs = !extras.length ? "" : `<div class="pd-thumbs">${[p.image_path, ...extras.map(i => i.path)].filter(Boolean).map((path, i) =>
    `<button type="button" data-src="${esc(photo(p, 1200, path))}" aria-label="Photo ${i + 1}" aria-pressed="${i === 0}"><img src="${esc(photo(p, 600, path))}" alt="" loading="lazy"></button>`).join("")}</div>`;
  $("#pdImg").innerHTML = p.image_path ? `<img class="pd-main" src="${esc(photo(p, 1200))}" alt="${esc(p.name)}">${thumbs}` : `<span class="pcard-none">No photo</span>`;
  $("#pdCat").textContent = p.category;
  $("#pdName").textContent = p.name;
  $("#pdCode").textContent = "Code " + p.code;
  $("#pdPrice").textContent = money(p.price);
  $("#pdDesc").textContent = p.description || "";
  $("#pdBuy").href = buyUrl(p);
  dlg.showModal();
});
$("#pdImg").addEventListener("click", e => {
  const b = e.target.closest("button[data-src]"); if (!b) return;
  $("#pdImg .pd-main").src = b.dataset.src;
  $$("#pdImg button").forEach(x => x.setAttribute("aria-pressed", x === b));
});
$("#pdClose").addEventListener("click", () => dlg.close());
dlg.addEventListener("click", e => { if (e.target === dlg) dlg.close(); });

listProducts().then(rows => { products = rows || []; renderChips(); render(); })
  .catch(err => { note.hidden = false; note.textContent = "We could not load the products. " + err.message; });
