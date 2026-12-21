const test = require("node:test");
const assert = require("node:assert");
const B = require("../bulk-match");
const png = require("./png");
const samples = require("./samples");

const product = (code, extra = {}) => ({ id: code, code, name: code, image_path: null, ...extra });
const products = [product("ABC123"), product("MSPC-BOARD/MAC-0016"), product("Star ODUNC-0002"), product("X-1"), product("X/1")];
const index = B.indexProducts(products);
const run = (names, list = products, opts) => B.classify(names.map((n, i) => typeof n === "string" ? { name: n, sha: `s${i}` } : n), list, opts);

test("case, extra spaces and punctuation are ignored", () => {
  for (const n of ["abc123.jpg", "  ABC123 .JPG", "Abc 123.png"]) assert.equal(B.matchName(n, index).product.code, "ABC123", n);
  for (const n of ["mspc-board-mac-0016.webp", "MSPC BOARD_MAC 0016.jpeg"]) assert.equal(B.matchName(n, index).product.code, "MSPC-BOARD/MAC-0016", n);
  assert.equal(B.matchName("starodunc-0002.jpg", index).product.code, "Star ODUNC-0002");
});

test("_1 and _2 are extra images of the same product", () => {
  const [a, b, c] = run(["ABC123.jpg", "abc123_2.jpg", "ABC123_1.jpg"]);
  assert.deepEqual([a, b, c].map(i => [i.status, i.product.code, i.n, i.action]), [
    ["matched", "ABC123", 0, "keep"], ["matched", "ABC123", 2, "extra"], ["matched", "ABC123", 1, "extra"]]);
  assert.deepEqual(B.batches([b, c, a])[0][0].map(i => i.name), ["ABC123.jpg", "ABC123_1.jpg", "abc123_2.jpg"]);
});

test("a hyphen number is part of the code, not an extra image", () => {
  assert.equal(B.matchName("ABC123-1.jpg", index).status, "unmatched");
});

test("unmatched and ambiguous names are not guessed", () => {
  assert.equal(B.matchName("nothing.jpg", index).status, "unmatched");
  assert.equal(B.matchName("x1.jpg", index).status, "problem");
});

test("duplicates: same picture twice, and two main images for one product", () => {
  const [a, b, c] = run([{ name: "ABC123.jpg", sha: "same" }, { name: "ABC 123.jpg", sha: "same" }, { name: "abc123.png", sha: "other" }]);
  assert.deepEqual([a, b, c].map(i => i.status).sort(), ["duplicate", "duplicate", "matched"]);
});

test("a picture already on the product is a duplicate, so re-selecting a folder resumes", () => {
  const done = [product("ABC123", { image_path: "p", product_images: [{ path: "p", sha256: "s0", replaced: false }] })];
  const [a, b] = run(["ABC123.jpg", "ABC123_1.jpg"], done);
  assert.equal(a.status, "duplicate");
  assert.equal(b.upload, true);
});

test("re-selecting a folder with Replace does not let a second file take over the main image", () => {
  const done = [product("ABC123", { image_path: "p", product_images: [{ path: "p", sha256: "s1", replaced: false }] })];
  const [a, b] = run(["ABC 123.jpg", "abc123.png"].map((name, i) => ({ name, sha: `s${i}` })), done, { mode: "replace" });
  assert.deepEqual([a.status, a.upload, b.status], ["duplicate", false, "duplicate"]);
});

test("an existing image is kept unless told otherwise", () => {
  const has = [product("ABC123", { image_path: "old.jpg" })];
  assert.equal(run(["ABC123.jpg"], has)[0].upload, false);
  assert.equal(run(["ABC123.jpg"], has, { mode: "replace" })[0].action, "replace");
  assert.equal(run(["ABC123.jpg"], has, { mode: "extra" })[0].upload, true);
  assert.equal(run([{ name: "ABC123.jpg", sha: "a", mode: "replace" }], has)[0].action, "replace");
});

test("manual match and skip override the file name", () => {
  const [a, b] = run([{ name: "photo_2.jpg", sha: "a", choice: "ABC123" }, { name: "ABC123.jpg", sha: "b", choice: "skip" }]);
  assert.deepEqual([a.status, a.n, b.status, b.upload], ["matched", 0, "skipped", false]);
});

test("mapping file wins over the name, and bad rows say why", () => {
  const { map, errors } = B.readMapping(B.parseCsv("\uFEFFFile name;Product code\nIMG_001.jpg;abc 123\nb.jpg;NOPE\n;ABC123\nc.jpg;\nd.jpg;x1\ne.jpg;X-1\n"), index);
  assert.equal(errors.length, 5);
  for (const [i, text] of [/row 3.*no product/, /row 4.*no file name/, /row 5.*no product code/, /row 6.*more than one/, /row 7.*more than one/].entries()) assert.match(errors[i], text);
  assert.equal(B.matchName("b.jpg", index, map).status, "problem");
  assert.equal(B.unusedRows(map, ["b.jpg", "c.jpg", "d.jpg"]).length, 1);
});

test("one file on two rows with different codes is an error", () => {
  const { errors } = B.readMapping([["File", "Code"], ["a.jpg", "ABC123"], ["a.jpg", "MSPC-BOARD/MAC-0016"]], index);
  assert.match(errors[0], /row 3.*already on row 2/);
});

test("a camera-style name matched by the mapping is a main image", () => {
  const { map } = B.readMapping([["File", "Code"], ["IMG_001.jpg", "ABC123"]], index);
  assert.equal(B.matchName("img_001.jpg", index, map).n, 0);
});

test("accepted files", () => {
  for (const [name, bytes, type] of [["a.png", png(3, 4, 1), "png"], ["a.JPG", samples.jpg, "jpg"], ["a.jpeg", samples.jpg, "jpg"], ["a.webp", samples.webp, "webp"]])
    assert.deepEqual(B.checkFile(name, bytes.length, bytes), { type }, name);
  assert.deepEqual(B.dimensions(samples.jpg, "jpg"), { w: 30, h: 40 });
  assert.deepEqual(B.dimensions(samples.webp, "webp"), { w: 30, h: 40 });
});

test("refused files, each with a reason", () => {
  const why = (name, bytes, size = bytes.length) => B.checkFile(name, size, bytes).error;
  assert.match(why("a.gif", Buffer.from("GIF89a")), /Only WebP, JPG/);
  assert.match(why("a.jpg", Buffer.from("just some text")), /not a real/);
  assert.match(why("a.jpg", Buffer.from("<svg xmlns='x'/>")), /not a real/);
  assert.match(why("a.jpg", Buffer.alloc(0)), /empty/);
  assert.match(why("a.png", png(3, 4, 1), B.MAX_BYTES + 1), /limit is 10 MB/);
  assert.match(why("a.png", png(3, 4, 1).subarray(0, 12)), /damaged/);
  const huge = Buffer.from(png(3, 4, 1)); huge.writeUInt32BE(30000, 16); huge.writeUInt32BE(30000, 20);
  assert.match(why("a.png", huge), /megapixels/);
});

test("3:4 check", () => {
  assert.ok(B.isThreeByFour(3000, 4000) && B.isThreeByFour(1001, 1334));
  assert.ok(!B.isThreeByFour(4000, 3000) && !B.isThreeByFour(1000, 1000));
});

test("batches hold about 25 files and keep a product together", () => {
  const items = Array.from({ length: 60 }, (_, i) => ({ name: `f${i}`, n: 0, upload: true, product: { id: Math.floor(i / 3) } }));
  const out = B.batches(items);
  assert.deepEqual(out.map(b => b.flat().length), [27, 27, 6]);
});

test("CSV reads quotes and escapes formulas", () => {
  assert.deepEqual(B.parseCsv('a,"b,""c""\nd"\r\n1,2'), [["a", 'b,"c"\nd'], ["1", "2"]]);
  assert.throws(() => B.parseCsv('a,"b'), /never closed/);
  const text = B.toCsv([["=1+1", "@x", "-a.jpg", "ok"]]);
  assert.deepEqual(B.parseCsv(text)[0], ["'=1+1", "'@x", "'-a.jpg", "ok"]);
});
