/* Bulk photo upload rules: file checks, matching and CSV. No page or network code here, so Node can test it. */
(function(){
  const MAX_BYTES = 10 * 1024 * 1024, MAX_PIXELS = 40e6, MAP_MAX_BYTES = 2 * 1024 * 1024, MAP_MAX_ROWS = 5000;

  /* ----- files ----- */
  const ascii = (b, at, n) => String.fromCharCode(...b.subarray(at, at + n));
  /* the real type, read from the first bytes; the file name is not trusted */
  function sniff(b){
    if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return "jpg";
    if (b[0] === 0x89 && ascii(b, 1, 3) === "PNG" && b[4] === 0x0D && b[5] === 0x0A && b[6] === 0x1A && b[7] === 0x0A) return "png";
    if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return "webp";
    return null;
  }
  /* size from the header, so a huge image is refused before anything decodes it */
  function dimensions(b, type){
    const be = (at, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[at + i]; return v; };
    const le = (at, n) => { let v = 0; for (let i = n - 1; i >= 0; i--) v = v * 256 + b[at + i]; return v; };
    let size = null;
    if (type === "png" && b.length >= 24) size = { w: be(16, 4), h: be(20, 4) };
    if (type === "webp" && b.length >= 30){
      const kind = ascii(b, 12, 4);
      if (kind === "VP8X") size = { w: le(24, 3) + 1, h: le(27, 3) + 1 };
      if (kind === "VP8 ") size = { w: le(26, 2) & 0x3FFF, h: le(28, 2) & 0x3FFF };
      if (kind === "VP8L"){ const v = le(21, 4); size = { w: (v & 0x3FFF) + 1, h: ((v >>> 14) & 0x3FFF) + 1 }; }
    }
    if (type === "jpg") for (let p = 2; p + 9 < b.length;){
      if (b[p] !== 0xFF) break;
      const m = b[p + 1];
      if (m === 0xFF){ p++; continue; }
      if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC){ size = { w: be(p + 7, 2), h: be(p + 5, 2) }; break; }
      p += (m === 0x01 || (m >= 0xD0 && m <= 0xD9)) ? 2 : 2 + be(p + 2, 2);
    }
    return size && size.w && size.h ? size : null;
  }
  /* checks that need only the name and size, done before the file is read */
  function refuseByName(name, size){
    if (!/\.(jpe?g|png|webp)$/i.test(name.trim())) return "Only WebP, JPG, JPEG and PNG files are accepted.";
    if (!size) return "The file is empty.";
    if (size > MAX_BYTES) return `The file is ${(size / 1048576).toFixed(1)} MB. The limit is ${MAX_BYTES / 1048576} MB.`;
    return "";
  }
  function checkFile(name, size, bytes){
    const early = refuseByName(name, size);
    if (early) return { error: early };
    const type = sniff(bytes);
    if (!type) return { error: "The contents are not a real JPG, PNG or WebP image." };
    const d = dimensions(bytes, type);
    if (!d) return { error: "The image is damaged and its size cannot be read." };
    if (d.w * d.h > MAX_PIXELS) return { error: `The image is ${d.w} x ${d.h} pixels. The limit is ${MAX_PIXELS / 1e6} megapixels.` };
    return { type };
  }
  const isThreeByFour = (w, h) => Math.abs(w / h - 0.75) <= 0.0075;

  /* ----- matching ----- */
  /* case, spaces and punctuation are ignored: codes hold "/" and "*", which file names cannot */
  const norm = s => String(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  function indexProducts(products){
    const index = new Map();
    for (const p of products){
      const k = norm(p.code);
      if (!index.has(k)) index.set(k, []);
      index.get(k).push(p);
    }
    return index;
  }
  const fileKey = name => String(name).trim().toLowerCase();
  const stripExt = name => name.trim().replace(/\.(jpe?g|png|webp)$/i, "").trim();
  /* "ABC123_2.jpg" is extra image 2 of ABC123 */
  function splitName(name){
    const base = stripExt(name), m = base.match(/^(.*?)\s*_\s*(\d+)$/);
    return m ? { base, stem: m[1], n: +m[2] } : { base, stem: base, n: 0 };
  }
  const lookup = (index, text) => (norm(text) && index.get(norm(text))) || [];
  const several = list => `It fits more than one code (${list.map(p => p.code).join(", ")}). Choose the product.`;
  function matchName(name, index, mapping){
    const s = splitName(name);
    const row = mapping && (mapping.get(fileKey(name)) || mapping.get(fileKey(s.base)));
    if (row){
      if (row.error) return { status: "problem", note: row.error };
      return { status: "matched", product: row.product, n: lookup(index, s.stem).includes(row.product) ? s.n : 0 };
    }
    let found = lookup(index, s.stem), n = s.n;
    if (!found.length && s.n){ found = lookup(index, s.base); n = 0; }
    if (found.length > 1) return { status: "problem", note: several(found) };
    return found.length ? { status: "matched", product: found[0], n } : { status: "unmatched", note: "No product has this code." };
  }

  /* ----- mapping file ----- */
  const unescapeCell = v => String(v ?? "").trim().replace(/^'(?=[=+\-@])/, "");   // undoes the escaping in toCsv
  function readMapping(rows, index){
    const head = (rows[0] || []).map(h => String(h).toLowerCase().replace(/[^a-z]/g, ""));
    const fileCol = head.findIndex(h => ["filename", "file", "image"].includes(h));
    const codeCol = head.findIndex(h => ["productcode", "code", "sku"].includes(h));
    const map = new Map(), errors = [];
    if (fileCol < 0 || codeCol < 0) return { map, errors: ['The first row needs the headings "File name" and "Product code".'] };
    if (rows.length - 1 > MAP_MAX_ROWS) return { map, errors: [`The mapping file has more than ${MAP_MAX_ROWS} rows.`] };
    rows.slice(1).forEach((r, i) => {
      if (r.every(v => String(v).trim() === "")) return;
      const line = i + 2, file = unescapeCell(r[fileCol]), code = unescapeCell(r[codeCol]);
      const fail = text => { const error = `Mapping row ${line}: ${text}`; errors.push(error); if (file) map.set(fileKey(file), { error, file, line }); };
      if (!file) return fail("no file name.");
      const before = map.get(fileKey(file));
      if (!code) return fail("no product code.");
      const found = lookup(index, code);
      if (!found.length) return fail(`no product has the code "${code}".`);
      if (found.length > 1) return fail(`"${code}" fits more than one code.`);
      if (before) return before.product === found[0] ? undefined : fail(`"${file}" is already on row ${before.line} with a different code.`);
      map.set(fileKey(file), { product: found[0], file, line });
    });
    return { map, errors };
  }
  /* rows that name a file which was not selected */
  function unusedRows(mapping, names){
    const have = new Set(names.flatMap(n => [fileKey(n), fileKey(stripExt(n))]));
    return [...mapping].filter(([k, v]) => !v.error && !have.has(k)).map(([, v]) => `Mapping row ${v.line}: the file "${v.file}" was not selected.`);
  }

  /* ----- preview ----- */
  /* Sets status, product, note, action and upload on every item.
     item: { name, sha, error?, choice?: product id or "skip", mode?: "keep" | "replace" | "extra" } */
  function classify(items, products, { mapping, mode = "keep" } = {}){
    const index = indexProducts(products), byId = new Map(products.map(p => [p.id, p]));
    for (const it of items){
      Object.assign(it, { product: null, note: "", n: 0, upload: false, action: "" });
      if (it.error){ it.status = "problem"; it.note = it.error; continue; }
      if (it.choice === "skip"){ it.status = "skipped"; continue; }
      const chosen = it.choice && byId.get(it.choice);
      if (chosen){
        const s = splitName(it.name);
        Object.assign(it, { status: "matched", product: chosen, n: lookup(index, s.stem).includes(chosen) ? s.n : 0 });
      } else Object.assign(it, { note: "" }, matchName(it.name, index, mapping));
    }
    const isExtra = it => it.n > 0 || it.mode === "extra";
    const order = items.filter(it => it.status === "matched")
      .sort((a, b) => isExtra(a) - isExtra(b) || a.n - b.n || a.name.localeCompare(b.name));
    const seen = new Set(), mains = new Set();
    /* a selected file that is already the main image holds that place, so another file cannot take it over on a later run */
    for (const { product: p, sha } of order)
      if ((p.product_images || []).some(i => i.sha256 === sha && i.path === p.image_path)) mains.add(p.id);
    for (const it of order){
      const p = it.product, key = p.id + it.sha;
      const stored = (p.product_images || []).some(i => i.sha256 === it.sha && !i.replaced);
      if (stored || seen.has(key)){
        it.status = "duplicate"; it.note = stored ? "Already uploaded to this product." : "Same picture as another selected file."; continue;
      }
      seen.add(key);
      if (!isExtra(it)){
        if (mains.has(p.id)){ it.status = "duplicate"; it.note = "Another file is already the main image for this product."; continue; }
        mains.add(p.id);
      }
      it.action = isExtra(it) ? "extra" : it.mode || mode;
      it.upload = !(p.image_path && it.action === "keep");
      if (!it.upload) it.note = "The product already has an image. Keeping it.";
    }
    return items;
  }
  /* groups of one product stay together and in order; a batch holds about `size` files */
  function batches(items, size = 25){
    const groups = new Map();
    const extra = it => it.action === "extra";
    for (const it of items.filter(i => i.upload).sort((a, b) => extra(a) - extra(b) || a.n - b.n || a.name.localeCompare(b.name))){
      if (!groups.has(it.product.id)) groups.set(it.product.id, []);
      groups.get(it.product.id).push(it);
    }
    const out = []; let batch = [], count = 0;
    for (const g of groups.values()){
      batch.push(g); count += g.length;
      if (count >= size){ out.push(batch); batch = []; count = 0; }
    }
    if (batch.length) out.push(batch);
    return out;
  }

  /* ----- CSV ----- */
  function parseCsv(text){
    text = text.replace(/^\uFEFF/, "");
    const first = text.split(/\r?\n/, 1)[0];
    const sep = first.split(";").length > first.split(",").length ? ";" : ",";   // some Excel languages save with ";"
    const rows = []; let row = [], cell = "", quoted = false;
    for (let i = 0; i < text.length; i++){
      const c = text[i];
      if (quoted){
        if (c !== '"') cell += c;
        else if (text[i + 1] === '"'){ cell += '"'; i++; }
        else quoted = false;
      }
      else if (c === '"' && !cell) quoted = true;
      else if (c === sep){ row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r"){
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); rows.push(row); row = []; cell = "";
      }
      else cell += c;
    }
    if (quoted) throw new Error("The CSV file has a quote that is never closed.");
    if (cell || row.length){ row.push(cell); rows.push(row); }
    return rows;
  }
  /* a cell starting with = + - @ would run as a formula when opened in Excel, so it gets a leading ' */
  const toCsv = rows => "\uFEFF" + rows.map(r => r.map(v => {
    const s = String(v ?? "");
    return '"' + (/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""') + '"';
  }).join(",")).join("\r\n") + "\r\n";

  const api = { MAX_BYTES, MAX_PIXELS, MAP_MAX_BYTES, MAP_MAX_ROWS, sniff, dimensions, refuseByName, checkFile, isThreeByFour,
    norm, indexProducts, splitName, matchName, readMapping, unusedRows, classify, batches, parseCsv, toCsv };
  if (typeof module !== "undefined") module.exports = api; else window.Bulk = api;
})();
