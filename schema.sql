-- PT Mirai Energy Supply - Open Trading
-- Jalankan sekali di Supabase: SQL Editor > New query > Run

create table if not exists public.demands (
  id                uuid primary key default gen_random_uuid(),
  code              text not null unique,
  name              text not null,
  category          text not null check (category in
                      ('srf','wood_pellet','cangkang_sawit','sekam_padi','bonggol_jagung','lainnya')),
  volume            numeric not null check (volume > 0),
  unit              text not null default 'Ton/Bulan',
  min_cv            integer not null check (min_cv between 500 and 9000),
  max_moisture      numeric not null check (max_moisture between 0 and 80),
  max_ash           numeric not null check (max_ash between 0 and 80),
  size_spec         text not null default '',
  delivery_term     text not null check (delivery_term in ('Franco Pabrik','Franco Pelabuhan','FOB')),
  delivery_location text not null default '',
  region            text not null default '',
  payment_terms     text not null default '',
  price_value       numeric check (price_value is null or price_value >= 0),
  price_unit        text not null default 'Rp/kg' check (price_unit in ('Rp/kg','Rp/Ton')),
  closing_date      date not null,
  status            text not null default 'open' check (status in ('open','urgent','closed')),
  notes             text not null default '',
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

alter table public.demands enable row level security;

-- Publik (anon) hanya boleh MEMBACA
drop policy if exists "demands_public_read" on public.demands;
create policy "demands_public_read" on public.demands
  for select to anon, authenticated using (true);

-- Hanya user yang login (admin) boleh menulis
drop policy if exists "demands_admin_insert" on public.demands;
create policy "demands_admin_insert" on public.demands
  for insert to authenticated with check (true);

drop policy if exists "demands_admin_update" on public.demands;
create policy "demands_admin_update" on public.demands
  for update to authenticated using (true) with check (true);

drop policy if exists "demands_admin_delete" on public.demands;
create policy "demands_admin_delete" on public.demands
  for delete to authenticated using (true);

-- PENTING: Authentication > Providers > Email > matikan "Allow new users to sign up",
-- lalu buat user admin secara manual (Authentication > Users > Add user).
-- Opsi lebih ketat: ganti `with check (true)` / `using (true)` di atas dengan
--   (auth.jwt() ->> 'email') = 'admin@perusahaan-anda.com'
