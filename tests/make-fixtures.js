/* node tests/make-fixtures.js
   Writes 50 fake photos and a mapping file to tests/fixtures-out/, and the SQL that adds the matching fake products.
   Run that SQL in a TEST Supabase project only, never the live one. */
const fs = require("fs");
const path = require("path");
const png = require("./png");
const samples = require("./samples");
const products = require("./fake-products");

const out = path.join(__dirname, "fixtures-out"), photos = path.join(out, "photos");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(photos, { recursive: true });

const save = (name, data) => fs.writeFileSync(path.join(photos, name), data);
const file = n => products[n - 1].code.replace(/\//g, "-");
const unique = (bytes, n) => Buffer.concat([bytes, Buffer.from(String(n))]);

/* 30 files that should match: PNG, JPG, JPEG and WebP, in mixed case and with extra spaces */
for (let n = 1; n <= 22; n++) if (n !== 6 && n !== 7) save(n % 4 === 0 ? `${file(n).toLowerCase()}.PNG` : n % 5 === 0 ? ` ${file(n)} .png` : `${file(n)}.png`, png(600, 800, n));
for (let n = 23; n <= 26; n++) save(`${file(n)}.${n % 2 ? "jpg" : "jpeg"}`, unique(samples.jpg, n));
for (let n = 27; n <= 30; n++) save(`${file(n)}.webp`, unique(samples.webp, n));
/* 6 extra images */
for (let n = 1; n <= 3; n++) for (let e = 1; e <= 2; e++) save(`${file(n)}_${e}.png`, png(600, 800, 100 + n * 10 + e));
/* 2 matched by the mapping file, 3 that match nothing */
save("IMG_001.png", png(600, 800, 201));
save("IMG_002.png", png(600, 800, 202));
for (let n = 1; n <= 3; n++) save(`unknown-photo-${n}.png`, png(600, 800, 210 + n));
/* 2 duplicates: a copy of another file, and a second main image for one product */
save(`${file(1)}_3.png`, png(600, 800, 1));
for (const n of [8, 9]) save(`${file(n)}_1.png`, png(600, 800, 240 + n));
save(`${file(2)}.jpg`, unique(samples.jpg, 220));
/* 7 that must be refused or warned about */
save("TEST-04-MUG-0004_1.jpg", "this is a text file renamed to .jpg");
save("catalogue.gif", "GIF89a");
save("too-big.png", Buffer.concat([png(600, 800, 230), Buffer.alloc(11 * 1024 * 1024)]));
save("too-many-pixels.png", png(8000, 6000, 231));
save("broken.png", png(600, 800, 232).subarray(0, 40));
save("empty.jpg", "");
save(`${file(5)}_1.png`, png(800, 600, 233));   // not 3:4: a warning, but still uploaded

fs.writeFileSync(path.join(out, "mapping.csv"),
  "File name,Product code\r\n" +
  `IMG_001.png,${products[5].code}\r\n` +
  `IMG_002.png,${products[6].code}\r\n` +
  "unknown-photo-3.png,NO-SUCH-CODE\r\n" +
  "not-selected.png,TEST-01/MUG-0001\r\n" +
  "IMG_003.png,\r\n");

const q = v => v === null ? "null" : `'${String(v).replace(/'/g, "''")}'`;
fs.writeFileSync(path.join(out, "fake-products.sql"),
  "-- TEST project only. Removes nothing; adds 30 fake products.\n" +
  "insert into public.products (id, name, category, code, description, price) values\n" +
  products.map(p => `  (${q(p.id)}, ${q(p.name)}, ${q(p.category)}, ${q(p.code)}, ${q(p.description)}, ${p.price ?? "null"})`).join(",\n") +
  "\non conflict do nothing;\n");

console.log(`${fs.readdirSync(photos).length} files in ${photos}`);
