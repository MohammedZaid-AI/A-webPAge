/* Runs the real SQL files in an in-process Postgres, with just enough of Supabase's auth and storage around them. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const fakes = require("./fake-products");

const sql = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const STUB = `
  create role anon; create role authenticated;
  create schema auth; create schema storage;
  create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt() ->> 'sub')::uuid $$;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id serial, bucket_id text, name text);
  alter table storage.objects enable row level security;
  grant usage on schema public, auth, storage to anon, authenticated;
  /* Supabase grants these by default; the migration must take away what should not be there */
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
`;
const ADMIN = { sub: "11111111-1111-4111-8111-111111111111", email: "admin@example.test", app_metadata: { role: "admin" } };
const VISITOR = { sub: "22222222-2222-4222-8222-222222222222", email: "v@example.test", app_metadata: {} };
const uuid = n => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const sha = n => String(n).padStart(64, "0");
const [P1, P2] = [fakes[0].id, fakes[1].id];

let db;
async function as(role, claims, query, params){
  await db.query("select set_config('request.jwt.claims', $1, false)", [claims ? JSON.stringify(claims) : ""]);
  await db.exec(`set role ${role}`);
  try { return (await db.query(query, params)).rows; }
  finally { await db.exec("reset role"); }
}
const attach = async (product, n, mode, claims = ADMIN, role = "authenticated") =>
  (await as(role, claims, "select public.attach_image($1, $2, $3, $4, $5) as r", [product, `${uuid(n)}.jpg`, sha(n), `file${n}.jpg`, mode]))[0].r;
const snapshot = async () => (await db.query("select id, name, category, code, description, price, created_at from public.products order by id")).rows;
const image = async id => (await db.query("select image_path from public.products where id = $1", [id])).rows[0].image_path;

test.before(async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  db = new PGlite();
  await db.exec(STUB);
  await db.exec(sql("supabase.sql"));
  await db.exec(sql("supabase-bulk-images.sql"));
  await db.exec(sql("supabase-bulk-images.sql"));   // running it twice must be safe
  for (const p of fakes) await db.query("insert into public.products (id, name, category, code, description, price) values ($1,$2,$3,$4,$5,$6)",
    [p.id, p.name, p.category, p.code, p.description, p.price]);
});
test.after(() => db.close());

test("uploading changes images only, never names, codes, types, descriptions or prices", async () => {
  const before = await snapshot();
  assert.equal(await attach(P1, 1, "keep"), "main");
  assert.equal(await attach(P1, 2, "keep"), "kept");
  assert.equal(await attach(P1, 3, "extra"), "extra");
  assert.equal(await image(P1), `${uuid(1)}.jpg`);
  assert.equal(await attach(P1, 4, "replace"), "replaced");
  assert.equal(await image(P1), `${uuid(4)}.jpg`);
  assert.equal(await attach(P2, 5, "replace"), "main");
  assert.deepEqual(await snapshot(), before);
});

test("the same picture is not added twice, and a replaced one can come back", async () => {
  assert.equal(await attach(P1, 4, "replace"), "already");
  assert.equal(await attach(P1, 3, "extra"), "already");
  assert.equal(await attach(P1, 1, "replace"), "replaced");
});

test("every saved image is logged with who did it", async () => {
  const log = await as("authenticated", ADMIN, "select actor, actor_email, product_code, file_name, action from public.upload_log order by id");
  assert.equal(log.length, 5);
  assert.deepEqual(log[0], { actor: ADMIN.sub, actor_email: ADMIN.email, product_code: fakes[0].code, file_name: "file1.jpg", action: "main" });
});

test("only an admin can upload, and nobody can write the log or the image table directly", async () => {
  await assert.rejects(attach(P2, 9, "replace", VISITOR), /Only an admin/);
  await assert.rejects(attach(P2, 9, "replace", null, "anon"), /permission denied/);
  await assert.rejects(as("authenticated", ADMIN, "insert into public.upload_log (action) values ('x')"), /permission denied/);
  await assert.rejects(as("authenticated", ADMIN, "update public.product_images set replaced = true"), /permission denied/);
  assert.equal((await as("authenticated", VISITOR, "select * from public.upload_log")).length, 0);
});

test("visitors see which images exist but not file names or who uploaded them", async () => {
  assert.ok((await as("anon", null, "select product_id, path, position, replaced from public.product_images")).length);
  await assert.rejects(as("anon", null, "select file_name from public.product_images"), /permission denied/);
  await assert.rejects(as("anon", null, "select * from public.upload_log"), /permission denied/);
});

test("a file name is never accepted as a storage path", async () => {
  await assert.rejects(as("authenticated", ADMIN, "select public.attach_image($1, '../evil.jpg', $2, 'x', 'extra')", [P2, sha(20)]), /check constraint/);
  assert.equal(await image(P2), `${uuid(5)}.jpg`);
});
