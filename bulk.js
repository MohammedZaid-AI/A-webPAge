/* Bulk photo upload on the admin page: preview in the browser, upload only after Confirm.
   Uses products, write, refresh from admin.js and the rules in bulk-match.js. */
(function(){
  const box = $("#bulkUp"), input = $("#bulkFiles"), drop = $("#bulkDrop"), status = $("#bulkStatus"),
        bar = $("#bulkBar"), review = $("#bulkReview"), tbody = $("#bulkRows"), pager = $("#bulkPager"),
        confirmBtn = $("#bulkConfirm"), modeSel = $("#bulkMode"), filterSel = $("#bulkFilter"),
        result = $("#bulkResult"), picker = $("#bulkPick"), pickSearch = $("#bulkPickSearch"), pickList = $("#bulkPickList");
  const PER_PAGE = 50, CHOICES = "gc-bulk-choices";
  const LABEL = { matched: "Matched", unmatched: "Not matched", duplicate: "Duplicate", problem: "Problem", skipped: "Skipped", done: "Uploaded", failed: "Failed" };
  let items = [], mapping = null, mapErrors = [], page = 1, busy = false, stop = false, picking = null, generation = 0;

  /* manual matches and skips survive closing the page; they are keyed by file content, not name */
  const choices = (() => { try { return JSON.parse(store.get(CHOICES)) || {}; } catch(e){ return {}; } })();
  function choose(it, value){
    it.choice = value;
    if (it.sha){ value ? choices[it.sha] = value : delete choices[it.sha]; store.set(CHOICES, JSON.stringify(choices)); }
    update();
  }

  const state = it => it.done ? "done" : it.failed ? "failed" : it.status;
  const toUpload = () => items.filter(it => it.upload && !it.done);

  function update(){
    const open = items.filter(it => !it.done);
    Bulk.classify(open, products, { mapping, mode: modeSel.value });
    render();
  }
  function render(){
    review.hidden = !items.length && !mapErrors.length;
    const errors = mapping ? [...mapErrors, ...Bulk.unusedRows(mapping, items.map(i => i.name))] : mapErrors;
    $("#bulkMapErrors").innerHTML = errors.slice(0, 100).map(e => `<li>${esc(e)}</li>`).join("") + (errors.length > 100 ? `<li>And ${errors.length - 100} more.</li>` : "");
    $("#bulkMapErrors").hidden = !errors.length;

    const counts = {};
    for (const it of items) counts[state(it)] = (counts[state(it)] || 0) + 1;
    const wanted = filterSel.value;
    filterSel.innerHTML = `<option value="">All (${items.length})</option>` +
      Object.keys(LABEL).filter(k => counts[k]).map(k => `<option value="${k}">${LABEL[k]} (${counts[k]})</option>`).join("");
    filterSel.value = counts[wanted] ? wanted : "";

    const shown = items.filter(it => !filterSel.value || state(it) === filterSel.value);
    const pages = Math.max(1, Math.ceil(shown.length / PER_PAGE));
    page = Math.min(page, pages);
    tbody.innerHTML = shown.slice((page - 1) * PER_PAGE, page * PER_PAGE).map(row).join("");
    pager.hidden = pages < 2;
    pager.innerHTML = `<button type="button" data-step="-1" ${page === 1 ? "disabled" : ""}>Previous</button><span class="pager-gap">Page ${page} of ${pages}</span><button type="button" data-step="1" ${page === pages ? "disabled" : ""}>Next</button>`;

    const n = toUpload().length;
    confirmBtn.disabled = busy || !n;
    confirmBtn.textContent = n ? `Confirm and upload ${n} image${n > 1 ? "s" : ""}` : "Nothing to upload";
    for (const el of [input, modeSel, $("#bulkClear")]) el.disabled = busy;
    $("#bulkStop").hidden = !busy;
  }
  function row(it){
    const i = items.indexOf(it), s = state(it), p = it.product, locked = busy || it.done;
    const notes = [it.failed || it.message || it.note, it.ratio].filter(Boolean);
    let controls = "";
    if (!locked && !it.error){
      if (s !== "skipped") controls += `<button class="btn btn-sm btn-ghost" type="button" data-i="${i}" data-act="pick">${p ? "Change" : "Choose"} product</button>`;
      controls += `<button class="btn btn-sm btn-ghost" type="button" data-i="${i}" data-act="${s === "skipped" ? "unskip" : "skip"}">${s === "skipped" ? "Undo skip" : "Skip"}</button>`;
      if (it.status === "duplicate" && it.note.startsWith("Another file"))
        controls += `<button class="btn btn-sm btn-ghost" type="button" data-i="${i}" data-act="extra">Add as extra</button>`;
      if (p && p.image_path && it.n === 0 && it.status === "matched")
        controls += `<select data-i="${i}" aria-label="What to do with ${esc(it.name)}">${[["", "Use the setting above"], ["keep", "Keep old"], ["replace", "Replace"], ["extra", "Add as extra"]]
          .map(([v, t]) => `<option value="${v}"${(it.mode || "") === v ? " selected" : ""}>${t}</option>`).join("")}</select>`;
    }
    return `<tr>
      <td>${it.preview ? `<img src="${esc(it.preview)}" alt="">` : ""}</td>
      <td class="bulk-name">${esc(it.name)}</td>
      <td>${p ? `<b>${esc(p.code)}</b><small>${esc(p.name)}${it.n ? ` · extra ${it.n}` : ""}</small>` : ""}</td>
      <td><span class="bulk-tag" data-s="${s}">${LABEL[s]}</span><small>${esc(notes.join(" "))}</small></td>
      <td><div class="bulk-controls">${controls}</div></td>
    </tr>`;
  }

  /* ----- choosing files: everything here stays in the browser ----- */
  async function inspect(it){
    const file = it.file;
    it.error = Bulk.refuseByName(file.name, file.size);
    if (it.error) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const check = Bulk.checkFile(file.name, file.size, bytes);
      if (check.error) return it.error = check.error;
      it.type = check.type;
      it.sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(b => b.toString(16).padStart(2, "0")).join("");
      const bitmap = await createImageBitmap(file);   // applies the camera's rotation
      if (!Bulk.isThreeByFour(bitmap.width, bitmap.height)) it.ratio = `Warning: ${bitmap.width} x ${bitmap.height} is not 3:4. It will not be changed.`;
      it.preview = URL.createObjectURL(await resize(bitmap, 120));
      bitmap.close();
      if (choices[it.sha]) it.choice = choices[it.sha];
    } catch(e){ it.error = "The image could not be opened. It may be damaged."; }
  }
  async function readMappingFile(file){
    mapping = null; mapErrors = [];
    try {
      if (file.size > Bulk.MAP_MAX_BYTES) throw new Error(`The mapping file is larger than ${Bulk.MAP_MAX_BYTES / 1048576} MB.`);
      const rows = /\.xlsx$/i.test(file.name) ? await readXlsx(file, { noFormulas: true }) : Bulk.parseCsv(await file.text());
      ({ map: mapping, errors: mapErrors } = Bulk.readMapping(rows, Bulk.indexProducts(products)));
    } catch(e){ mapErrors = [`${file.name}: ${e.message}`]; }
  }
  async function addFiles(list){
    if (busy) return;
    const files = [...list], sheets = files.filter(f => /\.(csv|xlsx)$/i.test(f.name));
    const key = f => `${f.name}|${f.size}|${f.lastModified}`, have = new Set(items.map(i => key(i.file)));
    const added = files.filter(f => !sheets.includes(f) && !have.has(key(f))).map(file => ({ file, name: file.name }));
    busy = true; result.hidden = true; const mine = ++generation;
    render();
    if (sheets.length) await readMappingFile(sheets[sheets.length - 1]);
    let next = 0, checked = 0;
    bar.hidden = !added.length; bar.max = added.length; bar.value = 0;
    await Promise.all([0, 1, 2].map(async () => {
      while (next < added.length && mine === generation){
        await inspect(added[next++]);
        bar.value = ++checked; status.textContent = `Checking ${checked} of ${added.length}…`;
      }
    }));
    if (mine !== generation) return;   // cleared or signed out meanwhile
    items.push(...added);
    busy = false; bar.hidden = true;
    status.textContent = "Nothing is saved yet. Check the list, then press Confirm.";
    update();
  }
  function clear(){
    generation++; stop = true; busy = false;
    items.forEach(it => it.preview && URL.revokeObjectURL(it.preview));
    items = []; mapping = null; mapErrors = []; page = 1; input.value = "";
    bar.hidden = true; result.hidden = true; status.textContent = "";
    render();
  }

  /* ----- upload ----- */
  async function resize(bitmap, width){
    const s = Math.min(1, width / bitmap.width), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bitmap.width * s)); c.height = Math.max(1, Math.round(bitmap.height * s));
    const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(bitmap, 0, 0, c.width, c.height);
    return new Promise((ok, fail) => c.toBlob(b => b ? ok(b) : fail(new Error("Could not make a smaller copy.")), "image/webp", .85));
  }
  const MIME = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
  const put = (path, blob, type) => write(`/storage/v1/object/${SB.bucket}/${path}`, { method: "POST", file: blob, headers: { "Content-Type": type, "cache-control": "max-age=31536000" } });
  async function uploadOne(it){
    const path = `${crypto.randomUUID()}.${it.type}`;   // the file name never becomes part of the path
    let attaching = false;
    try {
      await put(path, it.file, MIME[it.type]);   // the original bytes, untouched
      const bitmap = await createImageBitmap(it.file);
      for (const size of [600, 1200]){
        const copy = await resize(bitmap, size);
        await put(copyPath(path, size), copy, copy.type);
      }
      bitmap.close();
      attaching = true;
      const outcome = await write("/rest/v1/rpc/attach_image", { method: "POST", body: { p_product: it.product.id, p_path: path, p_sha: it.sha, p_name: it.name, p_mode: it.action } });
      if (outcome === "kept" || outcome === "already") removeFiles([path]);
      it.done = outcome;
      it.message = { main: "Saved as the product image.", replaced: "Replaced the old image.", extra: "Added as an extra image.",
        kept: "Not uploaded: the product already has an image.", already: "Already uploaded to this product." }[outcome];
    } catch(e){
      /* if the connection dropped while attaching, the row may exist, so the files stay */
      if (!attaching || (e.status >= 400 && e.status < 500)) removeFiles([path]);
      if (e.status === 401 || e.status === 403) stop = true;
      it.failed = e.status ? e.message : "The connection failed. Press Confirm to try again.";
    }
  }
  async function upload(){
    const queue = toUpload();
    if (busy || !queue.length) return;
    busy = true; stop = false; const mine = ++generation;
    queue.forEach(it => delete it.failed);
    result.hidden = true; bar.hidden = false; bar.max = queue.length; bar.value = 0;
    render();
    let count = 0;
    for (const batch of Bulk.batches(queue)){
      let next = 0;
      await Promise.all([0, 1, 2, 3].map(async () => {
        while (next < batch.length){
          let noMain = false;
          for (const it of batch[next++]){   // one product's images go in order, so the main one is first
            if (stop || mine !== generation) return;
            /* an extra must not become the product image just because the main file failed */
            if (noMain) it.failed = "Not uploaded because the main image failed. Press Confirm to try both again.";
            else {
              await uploadOne(it);
              noMain = !!it.failed && it.action !== "extra" && !it.product.image_path;
            }
            bar.value = ++count; status.textContent = `Processed ${count} of ${queue.length}…`;
          }
        }
      }));
      if (mine !== generation) return;
      render();
      if (stop) break;
    }
    busy = false; bar.hidden = true;
    status.textContent = stop ? "Stopped. Finished images are saved. Press Confirm to continue with the rest." : "Finished.";
    await refresh();
    update();
    showResult();
  }

  /* ----- result ----- */
  const reason = it => it.failed || (["problem", "unmatched"].includes(it.status) ? it.note : "");
  const failures = () => items.filter(it => !it.done && reason(it));
  function showResult(){
    const ok = items.filter(it => it.done === "main" || it.done === "replaced" || it.done === "extra"), bad = failures();
    const other = items.length - ok.length - bad.length;
    result.hidden = false;
    $("#bulkSummary").textContent = `${ok.length} uploaded, ${bad.length} failed, ${other} not uploaded (kept, duplicate or skipped).`;
    const lines = list => list.map(([name, text]) => `<li>${esc(name)}: ${esc(text)}</li>`).join("") || "<li>None.</li>";
    $("#bulkOk").innerHTML = lines(ok.map(it => [it.name, `${it.product ? it.product.code + ". " : ""}${it.message}`]));
    $("#bulkFail").innerHTML = lines(bad.map(it => [it.name, reason(it)]));
    $("#bulkCsv").hidden = !bad.length;
  }
  $("#bulkCsv").addEventListener("click", () => {
    const rows = [["File name", "Product code", "Reason"], ...failures().map(it => [it.name, it.product?.code || "", reason(it)])];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([Bulk.toCsv(rows)], { type: "text/csv;charset=utf-8" }));
    a.download = "failed-images.csv"; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  /* ----- manual matching ----- */
  function fillPicker(){
    const q = pickSearch.value.trim().toLowerCase(), n = Bulk.norm(q);
    const found = products.filter(p => `${p.code} ${p.name}`.toLowerCase().includes(q) || (n && Bulk.norm(p.code).includes(n))).slice(0, 20);
    pickList.innerHTML = found.map(p => `<li><button type="button" data-id="${esc(p.id)}"><b>${esc(p.code)}</b> ${esc(p.name)}</button></li>`).join("") || "<li>No products match.</li>";
  }
  pickSearch.addEventListener("input", fillPicker);
  pickList.addEventListener("click", e => {
    const b = e.target.closest("button[data-id]"); if (!b) return;
    picker.close(); choose(picking, b.dataset.id);
  });
  $("#bulkPickClose").addEventListener("click", () => picker.close());

  tbody.addEventListener("click", e => {
    const b = e.target.closest("button[data-act]"); if (!b) return;
    const it = items[b.dataset.i];
    if (b.dataset.act === "pick"){
      picking = it; $("#bulkPickName").textContent = it.name; pickSearch.value = ""; fillPicker(); picker.showModal();
    } else if (b.dataset.act === "extra"){ it.mode = "extra"; update(); }
    else choose(it, b.dataset.act === "skip" ? "skip" : undefined);
  });
  tbody.addEventListener("change", e => {
    if (e.target.tagName !== "SELECT") return;
    items[e.target.dataset.i].mode = e.target.value || undefined; update();
  });
  pager.addEventListener("click", e => {
    const b = e.target.closest("button[data-step]"); if (!b || b.disabled) return;
    page += +b.dataset.step; render();
  });
  filterSel.addEventListener("change", () => { page = 1; render(); });
  modeSel.addEventListener("change", update);
  confirmBtn.addEventListener("click", upload);
  $("#bulkStop").addEventListener("click", () => { stop = true; status.textContent = "Stopping after the images now uploading…"; });
  $("#bulkClear").addEventListener("click", clear);
  input.addEventListener("change", () => { addFiles(input.files).then(() => { input.value = ""; }); });
  for (const type of ["dragenter", "dragover"]) box.addEventListener(type, e => { e.preventDefault(); drop.classList.add("over"); });
  box.addEventListener("dragleave", e => { if (!box.contains(e.relatedTarget)) drop.classList.remove("over"); });
  box.addEventListener("drop", e => { e.preventDefault(); drop.classList.remove("over"); addFiles(e.dataTransfer.files); });
  /* a file dropped just outside the box must not replace the page and lose the list */
  for (const type of ["dragover", "drop"]) window.addEventListener(type, e => { if (!e.target.matches?.('input[type="file"]')) e.preventDefault(); });
  window.addEventListener("beforeunload", e => { if (busy) e.preventDefault(); });
  document.addEventListener("gc-signout", clear);
})();
