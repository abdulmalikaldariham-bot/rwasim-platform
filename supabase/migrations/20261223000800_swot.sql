-- أداة سوات لجمعية رواسم: قاعدة البيانات
-- يُنفّذ مرة واحدة في Supabase ← SQL Editor. إعادة تنفيذه آمنة ولا تحذف بيانات.
-- كل الأسماء تبدأ بـ swot_ فلا تتعارض مع أي جداول أخرى في المشروع نفسه.
begin;

create table if not exists public.swot_sessions (
  code       text primary key,
  title      text not null check (char_length(title) between 1 and 120),
  phase      text not null default 'collect' check (phase in ('collect','vote','final')),
  votes_per  int  not null default 3 check (votes_per between 1 and 10),
  admin_hash bytea not null,
  created_at timestamptz not null default now()
);
create table if not exists public.swot_cards (
  id          uuid primary key default gen_random_uuid(),
  code        text not null references public.swot_sessions(code) on delete cascade,
  quad        text not null check (quad in ('s','w','o','t')),
  body        text not null check (char_length(body) between 1 and 300),
  author      uuid,
  merged_into uuid references public.swot_cards(id) on delete cascade,
  approved    boolean not null default false,
  created_at  timestamptz not null default clock_timestamp()
);
create index if not exists swot_cards_code on public.swot_cards(code);
create index if not exists swot_cards_parent on public.swot_cards(merged_into);
create table if not exists public.swot_votes (
  card_id uuid not null references public.swot_cards(id) on delete cascade,
  voter   uuid not null,
  primary key (card_id, voter)
);

-- لا وصول مباشر للجداول إطلاقًا؛ كل شيء يمر عبر الدوال أدناه
alter table public.swot_sessions enable row level security;
alter table public.swot_cards    enable row level security;
alter table public.swot_votes    enable row level security;
revoke all on public.swot_sessions, public.swot_cards, public.swot_votes from public, anon, authenticated;

-- ===== دوال داخلية =====
create or replace function public.swot__is_admin(p_code text, p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.swot_sessions
    where code = p_code and admin_hash = sha256(convert_to(coalesce(p_key,''),'UTF8')));
$$;
create or replace function public.swot__need_admin(p_code text, p_key text) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.swot__is_admin(p_code, p_key) then raise exception 'NOT_ADMIN'; end if;
end $$;

-- ===== إنشاء الجلسة وقراءتها =====
create or replace function public.swot_create(p_title text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  abc constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  b bytea; v_code text; v_key text;
begin
  if char_length(btrim(coalesce(p_title,''))) not between 1 and 120 then raise exception 'BAD_TEXT'; end if;
  if (select count(*) from public.swot_sessions where created_at > now() - interval '1 hour') >= 60 then
    raise exception 'TOO_MANY'; end if;
  v_key := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  loop
    b := uuid_send(gen_random_uuid());
    v_code := '';
    for i in 0..5 loop v_code := v_code || substr(abc, get_byte(b,i) % 32 + 1, 1); end loop;
    exit when not exists (select 1 from public.swot_sessions where code = v_code);
  end loop;
  insert into public.swot_sessions(code,title,admin_hash)
    values (v_code, btrim(p_title), sha256(convert_to(v_key,'UTF8')));
  return jsonb_build_object('code', v_code, 'key', v_key);
end $$;

create or replace function public.swot_state(p_code text, p_client uuid, p_key text default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'code', s.code, 'title', s.title, 'phase', s.phase, 'votes_per', s.votes_per,
    'is_admin', public.swot__is_admin(p_code, p_key),
    'voters', (select count(distinct v.voter) from public.swot_votes v
               join public.swot_cards c on c.id = v.card_id where c.code = s.code),
    'cards', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'quad', r.quad, 'body', r.body, 'approved', r.approved, 'at', r.created_at,
        'mine', coalesce(r.author = p_client, false),
        'votes', f.votes, 'voted', f.voted, 'parts', f.parts) order by r.created_at, r.id)
      from public.swot_cards r
      cross join lateral (
        select count(distinct v.voter) as votes,
               coalesce(bool_or(v.voter = p_client), false) as voted,
               coalesce((select jsonb_agg(k.body order by k.created_at)
                         from public.swot_cards k where k.merged_into = r.id), '[]'::jsonb) as parts
        from public.swot_votes v
        where v.card_id = r.id or v.card_id in (select k.id from public.swot_cards k where k.merged_into = r.id)
      ) f
      where r.code = s.code and r.merged_into is null), '[]'::jsonb))
  from public.swot_sessions s where s.code = p_code;
$$;

-- ===== المشاركون =====
create or replace function public.swot_add(p_code text, p_client uuid, p_quad text, p_body text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_phase text; v_id uuid; t text := btrim(regexp_replace(coalesce(p_body,''), '\s+', ' ', 'g'));
begin
  select phase into v_phase from public.swot_sessions where code = p_code for share;
  if not found then raise exception 'NO_SESSION'; end if;
  if v_phase <> 'collect' then raise exception 'BAD_PHASE'; end if;
  if p_client is null or char_length(t) not between 1 and 200 then raise exception 'BAD_TEXT'; end if;
  if (select count(*) from public.swot_cards where code = p_code and author = p_client) >= 60
     or (select count(*) from public.swot_cards where code = p_code) >= 600 then raise exception 'TOO_MANY'; end if;
  insert into public.swot_cards(code,quad,body,author) values (p_code,p_quad,t,p_client) returning id into v_id;
  return v_id;
end $$;

create or replace function public.swot_remove_mine(p_code text, p_client uuid, p_card uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (select phase from public.swot_sessions where code = p_code) is distinct from 'collect' then
    raise exception 'BAD_PHASE'; end if;
  delete from public.swot_cards where id = p_card and code = p_code and author = p_client and merged_into is null;
end $$;

create or replace function public.swot_vote(p_code text, p_client uuid, p_card uuid, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.swot_sessions; v_quad text; used int;
begin
  if p_client is null then raise exception 'BAD_TEXT'; end if;
  select * into s from public.swot_sessions where code = p_code for share;
  if not found then raise exception 'NO_SESSION'; end if;
  if s.phase <> 'vote' then raise exception 'BAD_PHASE'; end if;
  -- يمنع تجاوز الحد عند الضغط المتزامن
  perform pg_advisory_xact_lock(hashtextextended(p_code || p_client::text, 0));
  select quad into v_quad from public.swot_cards where id = p_card and code = p_code and merged_into is null;
  if not found then raise exception 'NO_CARD'; end if;
  if not p_on then
    delete from public.swot_votes v using public.swot_cards c
      where v.card_id = c.id and v.voter = p_client and (c.id = p_card or c.merged_into = p_card);
    return;
  end if;
  if exists (select 1 from public.swot_votes v join public.swot_cards c on c.id = v.card_id
             where v.voter = p_client and (c.id = p_card or c.merged_into = p_card)) then return; end if;
  select count(distinct coalesce(c.merged_into, c.id)) into used
    from public.swot_votes v join public.swot_cards c on c.id = v.card_id
    where v.voter = p_client and c.code = p_code and c.quad = v_quad;
  if used >= s.votes_per then raise exception 'NO_VOTES_LEFT'; end if;
  insert into public.swot_votes values (p_card, p_client);
end $$;

-- ===== مدير الجلسة =====
create or replace function public.swot_settings(p_code text, p_key text, p_phase text, p_votes_per int) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.swot__need_admin(p_code, p_key);
  update public.swot_sessions set phase = coalesce(p_phase, phase), votes_per = coalesce(p_votes_per, votes_per)
    where code = p_code;
end $$;

create or replace function public.swot_edit(p_code text, p_key text, p_card uuid, p_quad text, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare t text := btrim(regexp_replace(coalesce(p_body,''), '\s+', ' ', 'g'));
begin
  perform public.swot__need_admin(p_code, p_key);
  if char_length(t) not between 1 and 300 then raise exception 'BAD_TEXT'; end if;
  update public.swot_cards set body = t, quad = p_quad where id = p_card and code = p_code and merged_into is null;
  if not found then raise exception 'NO_CARD'; end if;
  update public.swot_cards set quad = p_quad where merged_into = p_card;
end $$;

create or replace function public.swot_delete(p_code text, p_key text, p_card uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.swot__need_admin(p_code, p_key);
  delete from public.swot_cards where id = p_card and code = p_code;
end $$;

create or replace function public.swot_approve(p_code text, p_key text, p_card uuid, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.swot__need_admin(p_code, p_key);
  update public.swot_cards set approved = p_on where id = p_card and code = p_code and merged_into is null;
end $$;

-- الدمج: تبقى البطاقات الأصلية محفوظة تحت البطاقة الجديدة، والمصوّت لأكثر من واحدة يُحسب مرة واحدة
create or replace function public.swot_merge(p_code text, p_key text, p_cards uuid[], p_body text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_new uuid; v_old uuid[]; v_n int; v_quads int; v_quad text; t text := btrim(regexp_replace(coalesce(p_body,''), '\s+', ' ', 'g'));
begin
  perform public.swot__need_admin(p_code, p_key);
  if char_length(t) not between 1 and 300 then raise exception 'BAD_TEXT'; end if;
  perform 1 from public.swot_cards where id = any(p_cards) and code = p_code for update;
  select count(*), count(distinct quad), min(quad) into v_n, v_quads, v_quad
    from public.swot_cards where id = any(p_cards) and code = p_code and merged_into is null;
  if v_n < 2 or v_n <> (select count(distinct x) from unnest(p_cards) x) then raise exception 'NO_CARD'; end if;
  if v_quads <> 1 then raise exception 'MIXED_QUADS'; end if;
  insert into public.swot_cards(code,quad,body) values (p_code,v_quad,t) returning id into v_new;
  -- بطاقة مدموجة سابقًا: تنتقل أصولها وأصواتها إلى البطاقة الجديدة ثم تُحذف
  insert into public.swot_votes(card_id, voter)
    select distinct v_new, v.voter from public.swot_votes v
    where v.card_id = any(p_cards)
      and exists (select 1 from public.swot_cards k where k.merged_into = v.card_id)
    on conflict do nothing;
  select coalesce(array_agg(distinct k.merged_into), '{}') into v_old
    from public.swot_cards k where k.merged_into = any(p_cards);
  update public.swot_cards set merged_into = v_new where merged_into = any(p_cards);
  delete from public.swot_cards where id = any(v_old);
  update public.swot_cards set merged_into = v_new, approved = false where id = any(p_cards);
  return v_new;
end $$;

create or replace function public.swot_unmerge(p_code text, p_key text, p_card uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.swot__need_admin(p_code, p_key);
  update public.swot_cards set merged_into = null where merged_into = p_card and code = p_code;
  if not found then raise exception 'NO_CARD'; end if;
  delete from public.swot_cards where id = p_card and code = p_code;
end $$;

-- ===== الصلاحيات: الدوال العامة فقط =====
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p
           join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'swot\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname not like 'swot\_\_%' then
      execute format('grant execute on function %s to anon, authenticated', f.sig);
    end if;
  end loop;
end $$;

commit;
notify pgrst, 'reload schema';
