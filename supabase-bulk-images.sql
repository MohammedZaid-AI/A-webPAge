-- Bulk photo upload. Run once in Supabase (SQL Editor > New query > paste > Run), after supabase.sql.
-- Safe to run again. It does not change any product's name, type, code, description or price.
begin;

-- Originals are stored untouched, so allow PNG and WebP names and bigger files.
alter table public.products drop constraint if exists products_image_path_check;
alter table public.products drop constraint if exists products_image_path_format;
alter table public.products add constraint products_image_path_format
  check (image_path is null or image_path ~ '^[0-9a-f-]{36}\.(jpg|png|webp)$') not valid;
update storage.buckets set file_size_limit = 10485760 where id = 'product-images';

-- Storage needs "select" as well as "delete" before an admin can remove a file.
drop policy if exists "list photos" on storage.objects;
create policy "list photos" on storage.objects for select to authenticated using (bucket_id = 'product-images' and ((select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'));

-- One row per uploaded original. products.image_path stays the main photo; other rows that are not "replaced" are extras.
-- Smaller copies sit beside the original as <uuid>_600.webp and <uuid>_1200.webp.
create table if not exists public.product_images (
  id          uuid primary key default gen_random_uuid(),
  product_id  uuid not null references public.products (id) on delete cascade,
  path        text not null unique check (path ~ '^[0-9a-f-]{36}\.(jpg|png|webp)$'),
  sha256      text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  file_name   text not null check (char_length(file_name) <= 200),
  position    int  not null,
  replaced    boolean not null default false,
  uploaded_by uuid,
  created_at  timestamptz not null default now(),
  unique (product_id, sha256)
);
alter table public.product_images enable row level security;
revoke all on public.product_images from anon, authenticated;
grant select (id, product_id, path, position, replaced) on public.product_images to anon;
grant select, delete on public.product_images to authenticated;
drop policy if exists "read images" on public.product_images;
create policy "read images" on public.product_images for select to anon, authenticated using (true);
drop policy if exists "delete images" on public.product_images;
create policy "delete images" on public.product_images for delete to authenticated using ((select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

-- Activity log: who added which photo to what. Admins can read it; only attach_image() can write it.
create table if not exists public.upload_log (
  id           bigint generated always as identity primary key,
  at           timestamptz not null default now(),
  actor        uuid,
  actor_email  text,
  product_id   uuid,
  product_code text,
  file_name    text,
  path         text,
  old_path     text,
  action       text
);
alter table public.upload_log enable row level security;
revoke all on public.upload_log from anon, authenticated;
grant select on public.upload_log to authenticated;
drop policy if exists "read log" on public.upload_log;
create policy "read log" on public.upload_log for select to authenticated using ((select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

-- The only way to attach a bulk upload: saves the image and its log line together.
-- The only product column it can write is image_path.
create or replace function public.attach_image(p_product uuid, p_path text, p_sha text, p_name text, p_mode text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_old text; v_code text; v_outcome text; v_position int;
begin
  if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'admin' then
    raise exception 'Only an admin can add photos' using errcode = '42501';
  end if;
  if p_mode is null or p_mode not in ('keep', 'replace', 'extra') then
    raise exception 'Unknown mode' using errcode = '22023';
  end if;

  select image_path, code into v_old, v_code from public.products where id = p_product for update;
  if not found then raise exception 'That product no longer exists' using errcode = 'P0002'; end if;

  if exists (select 1 from public.product_images where product_id = p_product and sha256 = p_sha and not replaced) then
    return 'already';
  end if;

  v_outcome := case when v_old is null then 'main' when p_mode = 'replace' then 'replaced' when p_mode = 'extra' then 'extra' else 'kept' end;
  if v_outcome = 'kept' then return v_outcome; end if;

  -- the old file is kept in storage, so a replace can be undone
  if v_outcome = 'replaced' then
    update public.product_images set replaced = true where product_id = p_product and path = v_old;
  end if;

  select coalesce(max(position), 0) + 1 into v_position from public.product_images where product_id = p_product;
  insert into public.product_images (product_id, path, sha256, file_name, position, uploaded_by)
  values (p_product, p_path, p_sha, left(p_name, 200), v_position, auth.uid())
  on conflict (product_id, sha256) do update
    set path = excluded.path, file_name = excluded.file_name, position = excluded.position,
        uploaded_by = excluded.uploaded_by, replaced = false, created_at = now();

  if v_outcome <> 'extra' then update public.products set image_path = p_path where id = p_product; end if;

  insert into public.upload_log (actor, actor_email, product_id, product_code, file_name, path, old_path, action)
  values (auth.uid(), auth.jwt() ->> 'email', p_product, v_code, left(p_name, 200), p_path, v_old, v_outcome);
  return v_outcome;
end $$;
revoke all on function public.attach_image(uuid, text, text, text, text) from public, anon;
grant execute on function public.attach_image(uuid, text, text, text, text) to authenticated;

commit;
notify pgrst, 'reload schema';
