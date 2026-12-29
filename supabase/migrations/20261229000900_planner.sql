-- أداة «بناء الخطة» ضمن «مساعدك في التخطيط». كل الأسماء تبدأ بـ planner_ ولا تمس جداول swot_ أو جداول المنصة.
-- إعادة التنفيذ آمنة ولا تحذف بيانات.

create table if not exists public.planner_sessions (
  code       text primary key,
  title      text not null check (char_length(title) between 1 and 120),
  stage      int  not null default 1 check (stage between 1 and 5),
  open       boolean not null default true,   -- مشاركة الفريق مفتوحة
  voting     boolean not null default false,  -- التصويت على الأهداف (2) أو ترشيح الهدف الأنسب (3)
  votes_per  int  not null default 5 check (votes_per between 1 and 20),
  target     int  not null default 5 check (target between 1 and 20),
  final_at   timestamptz,
  admin_hash bytea not null,
  created_at timestamptz not null default now()
);
create table if not exists public.planner_depts (
  id    uuid primary key default gen_random_uuid(),
  code  text not null references public.planner_sessions(code) on delete cascade,
  name  text not null check (char_length(name) between 1 and 60),
  color int  not null default 0,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists planner_depts_code on public.planner_depts(code);
create table if not exists public.planner_members (
  code   text not null references public.planner_sessions(code) on delete cascade,
  client uuid not null,
  name   text not null check (char_length(name) between 1 and 60),
  dept   uuid references public.planner_depts(id) on delete set null,
  joined_at timestamptz not null default clock_timestamp(),
  primary key (code, client)
);
create index if not exists planner_members_dept on public.planner_members(dept);
-- الهدف والبرنامج والمشروع في جدول واحد: parent للبرنامج هو الهدف، وللمشروع هو البرنامج
create table if not exists public.planner_items (
  id          uuid primary key default gen_random_uuid(),
  code        text not null references public.planner_sessions(code) on delete cascade,
  kind        text not null check (kind in ('goal','program','project')),
  body        text not null check (char_length(body) between 1 and 200),
  note        text not null default '' check (char_length(note) <= 400),
  dept        uuid references public.planner_depts(id),
  parent      uuid references public.planner_items(id) on delete set null,
  merged_into uuid references public.planner_items(id) on delete cascade,
  author      uuid,
  approved    boolean not null default false,
  pos         timestamptz not null default clock_timestamp(),
  created_at  timestamptz not null default clock_timestamp()
);
create index if not exists planner_items_code on public.planner_items(code);
create index if not exists planner_items_parent on public.planner_items(parent);
create index if not exists planner_items_merged on public.planner_items(merged_into);
create index if not exists planner_items_dept on public.planner_items(dept);
-- صوت لهدف (goal فارغ) أو ترشيح هدف لبرنامج
create table if not exists public.planner_votes (
  item  uuid not null references public.planner_items(id) on delete cascade,
  voter uuid not null,
  goal  uuid references public.planner_items(id) on delete cascade,
  primary key (item, voter)
);
create index if not exists planner_votes_goal on public.planner_votes(goal);
create table if not exists public.planner_polls (
  id       uuid primary key default gen_random_uuid(),
  code     text not null references public.planner_sessions(code) on delete cascade,
  question text not null check (char_length(question) between 1 and 200),
  status   text not null default 'open' check (status in ('open','closed','hidden')),
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists planner_polls_code on public.planner_polls(code);
create table if not exists public.planner_poll_votes (
  poll  uuid not null references public.planner_polls(id) on delete cascade,
  voter uuid not null,
  yes   boolean not null,
  primary key (poll, voter)
);

-- لا وصول مباشر للجداول؛ كل شيء عبر الدوال
do $$
declare t text;
begin
  foreach t in array array['sessions','depts','members','items','votes','polls','poll_votes'] loop
    execute format('alter table public.planner_%s enable row level security', t);
    execute format('revoke all on public.planner_%s from public, anon, authenticated', t);
  end loop;
end $$;

-- ===== دوال داخلية =====
create or replace function public.planner__clean(p text) returns text
language sql immutable set search_path = '' as $$ select btrim(regexp_replace(coalesce(p,''), '\s+', ' ', 'g')) $$;

create or replace function public.planner__is_admin(p_code text, p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.planner_sessions
    where code = p_code and admin_hash = sha256(convert_to(coalesce(p_key,''),'UTF8')));
$$;

-- يتحقق من المدير، ويمنع التعديل بعد اعتماد الخطة
create or replace function public.planner__admin(p_code text, p_key text, p_edit boolean default true) returns void
language plpgsql security definer set search_path = '' as $$
declare f timestamptz;
begin
  if not public.planner__is_admin(p_code, p_key) then raise exception 'NOT_ADMIN'; end if;
  select final_at into f from public.planner_sessions where code = p_code for share;
  if p_edit and f is not null then raise exception 'LOCKED'; end if;
end $$;

create or replace function public.planner__item(p_code text, p_id uuid) returns public.planner_items
language plpgsql stable security definer set search_path = '' as $$
declare r public.planner_items;
begin
  select * into r from public.planner_items where id = p_id and code = p_code and merged_into is null;
  if not found then raise exception 'NO_ITEM'; end if;
  return r;
end $$;

-- إدارات العنصر: إدارته وإدارات ما دُمج فيه. وللمشروع إدارات برنامجه
create or replace function public.planner__depts_of(p_id uuid) returns uuid[]
language sql stable security definer set search_path = '' as $$
  with it as (select i.kind, i.id, i.parent from public.planner_items i where i.id = p_id),
  root as (select case when it.kind = 'project'
             then (select coalesce(p.merged_into, p.id) from public.planner_items p where p.id = it.parent) else it.id end as id from it)
  select coalesce(array_agg(distinct i.dept) filter (where i.dept is not null), '{}')
  from public.planner_items i, root where i.id = root.id or i.merged_into = root.id;
$$;

-- صلاحية الإضافة والتعديل: المدير دائمًا، والمشارك في مرحلته وضمن إدارته. تعيد true للمدير
create or replace function public.planner__gate(p_code text, p_client uuid, p_key text, p_kind text, p_depts uuid[]) returns boolean
language plpgsql security definer set search_path = '' as $$
declare s public.planner_sessions; d uuid;
begin
  select * into s from public.planner_sessions where code = p_code for share;
  if not found then raise exception 'NO_SESSION'; end if;
  if s.final_at is not null then raise exception 'LOCKED'; end if;
  if public.planner__is_admin(p_code, p_key) then return true; end if;
  if not s.open or not ((p_kind = 'program' and s.stage = 1) or (p_kind = 'project' and s.stage in (1,4)) or (p_kind = 'goal' and s.stage = 2)) then
    raise exception 'CLOSED'; end if;
  select dept into d from public.planner_members where code = p_code and client = p_client;
  if not found then raise exception 'NOT_JOINED'; end if;
  if p_kind <> 'goal' and (d is null or not d = any(p_depts)) then raise exception 'NOT_YOURS'; end if;
  return false;
end $$;

-- ===== الجلسة =====
create or replace function public.planner_create(p_title text, p_depts text[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  abc constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  b bytea; v_code text; v_key text; t text := public.planner__clean(p_title); d text; n int := 0;
begin
  if char_length(t) not between 1 and 120 then raise exception 'BAD_TEXT'; end if;
  if coalesce(array_length(p_depts,1),0) > 20 then raise exception 'TOO_MANY'; end if;
  if (select count(*) from public.planner_sessions where created_at > now() - interval '1 hour') >= 60 then raise exception 'TOO_MANY'; end if;
  v_key := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  loop
    b := uuid_send(gen_random_uuid()); v_code := '';
    for i in 0..5 loop v_code := v_code || substr(abc, get_byte(b,i) % 32 + 1, 1); end loop;
    exit when not exists (select 1 from public.planner_sessions where code = v_code);
  end loop;
  insert into public.planner_sessions(code,title,admin_hash) values (v_code, t, sha256(convert_to(v_key,'UTF8')));
  foreach d in array coalesce(p_depts,'{}') loop
    d := public.planner__clean(d);
    if d <> '' then insert into public.planner_depts(code,name,color) values (v_code, left(d,60), n); n := n + 1; end if;
  end loop;
  return jsonb_build_object('code', v_code, 'key', v_key);
end $$;

create or replace function public.planner_state(p_code text, p_client uuid, p_key text default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'code', s.code, 'title', s.title, 'stage', s.stage, 'open', s.open, 'voting', s.voting,
    'votes_per', s.votes_per, 'target', s.target, 'final', s.final_at,
    'is_admin', public.planner__is_admin(p_code, p_key),
    'me', (select jsonb_build_object('name', m.name, 'dept', m.dept) from public.planner_members m where m.code = s.code and m.client = p_client),
    'members', coalesce((select jsonb_agg(jsonb_build_object('name', m.name, 'dept', m.dept) order by m.joined_at)
                from public.planner_members m where m.code = s.code), '[]'::jsonb),
    'depts', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'color', d.color) order by d.created_at)
                from public.planner_depts d where d.code = s.code), '[]'::jsonb),
    'voters', (select count(distinct v.voter) from public.planner_votes v join public.planner_items i on i.id = v.item
               where i.code = s.code and i.kind = case when s.stage = 3 then 'program' else 'goal' end),
    'poll', (select jsonb_build_object('id', p.id, 'question', p.question, 'status', p.status,
                'yes', (select count(*) from public.planner_poll_votes v where v.poll = p.id and v.yes),
                'no',  (select count(*) from public.planner_poll_votes v where v.poll = p.id and not v.yes),
                'mine', (select v.yes from public.planner_poll_votes v where v.poll = p.id and v.voter = p_client))
             from public.planner_polls p where p.code = s.code and p.status <> 'hidden' order by p.created_at desc limit 1),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'kind', r.kind, 'body', r.body, 'note', r.note, 'dept', r.dept, 'approved', r.approved, 'pos', r.pos, 'at', r.created_at,
        'parent', (select coalesce(p.merged_into, p.id) from public.planner_items p where p.id = r.parent),
        'mine', coalesce(r.author = p_client, false),
        'by', (select m.name from public.planner_members m where m.code = s.code and m.client = r.author),
        'parts', coalesce((select jsonb_agg(jsonb_build_object('body', k.body, 'dept', k.dept) order by k.created_at)
                  from public.planner_items k where k.merged_into = r.id), '[]'::jsonb),
        'votes', f.votes, 'voted', f.voted, 'my_goal', f.my_goal,
        'sug', coalesce((select jsonb_object_agg(g.goal, g.n) from (
                  select coalesce(gi.merged_into, gi.id) as goal, count(distinct v.voter) as n
                  from public.planner_votes v join public.planner_items vi on vi.id = v.item join public.planner_items gi on gi.id = v.goal
                  where vi.id = r.id or vi.merged_into = r.id group by 1) g), '{}'::jsonb)
        ) order by r.created_at, r.id)
      from public.planner_items r
      cross join lateral (
        select count(distinct v.voter) filter (where v.goal is null) as votes,
               coalesce(bool_or(v.voter = p_client and v.goal is null), false) as voted,
               (array_agg(coalesce(gi.merged_into, gi.id)) filter (where v.voter = p_client and v.goal is not null))[1] as my_goal
        from public.planner_votes v join public.planner_items vi on vi.id = v.item left join public.planner_items gi on gi.id = v.goal
        where vi.id = r.id or vi.merged_into = r.id
      ) f
      where r.code = s.code and r.merged_into is null), '[]'::jsonb))
  from public.planner_sessions s where s.code = p_code;
$$;

create or replace function public.planner_join(p_code text, p_client uuid, p_name text, p_dept uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare t text := public.planner__clean(p_name);
begin
  if not exists (select 1 from public.planner_sessions where code = p_code) then raise exception 'NO_SESSION'; end if;
  if p_client is null or char_length(t) not between 1 and 60 then raise exception 'BAD_TEXT'; end if;
  if p_dept is not null and not exists (select 1 from public.planner_depts where id = p_dept and code = p_code) then raise exception 'NO_ITEM'; end if;
  if (select count(*) from public.planner_members where code = p_code) >= 300 then raise exception 'TOO_MANY'; end if;
  insert into public.planner_members(code,client,name,dept) values (p_code,p_client,t,p_dept)
    on conflict (code, client) do update set name = excluded.name, dept = excluded.dept;
end $$;

create or replace function public.planner_settings(p_code text, p_key text, p_stage int default null, p_open boolean default null,
  p_voting boolean default null, p_votes_per int default null, p_target int default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.planner__admin(p_code, p_key);
  update public.planner_sessions set stage = coalesce(p_stage, stage), open = coalesce(p_open, open), voting = coalesce(p_voting, voting),
    votes_per = coalesce(p_votes_per, votes_per), target = coalesce(p_target, target) where code = p_code;
end $$;

create or replace function public.planner_finalize(p_code text, p_key text, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.planner__admin(p_code, p_key, false);
  update public.planner_sessions set final_at = case when p_on then now() end,
    stage = 5, open = false, voting = false where code = p_code;
end $$;

-- إضافة إدارة (p_id فارغ) أو تعديل اسمها أو حذفها (p_name فارغ)
create or replace function public.planner_dept(p_code text, p_key text, p_id uuid, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare t text := public.planner__clean(p_name);
begin
  perform public.planner__admin(p_code, p_key);
  if p_id is null then
    if char_length(t) not between 1 and 60 then raise exception 'BAD_TEXT'; end if;
    if (select count(*) from public.planner_depts where code = p_code) >= 20 then raise exception 'TOO_MANY'; end if;
    insert into public.planner_depts(code,name,color)
      select p_code, t, coalesce(max(color)+1,0) from public.planner_depts where code = p_code;
  elsif t = '' then
    if exists (select 1 from public.planner_items where dept = p_id) then raise exception 'DEPT_USED'; end if;
    delete from public.planner_depts where id = p_id and code = p_code;
  else
    if char_length(t) > 60 then raise exception 'BAD_TEXT'; end if;
    update public.planner_depts set name = t where id = p_id and code = p_code;
  end if;
end $$;

-- ===== الأهداف والبرامج والمشاريع =====
create or replace function public.planner_add(p_code text, p_client uuid, p_kind text, p_body text, p_note text default '',
  p_parent uuid default null, p_dept uuid default null, p_key text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_admin boolean; v_parent public.planner_items; t text := public.planner__clean(p_body); n text := public.planner__clean(p_note); v_dept uuid;
begin
  if p_kind is null or p_kind not in ('goal','program','project') then raise exception 'BAD_TEXT'; end if;
  if char_length(t) not between 1 and 200 or char_length(n) > 400 then raise exception 'BAD_TEXT'; end if;
  if p_kind = 'project' then
    v_parent := public.planner__item(p_code, p_parent);
    if v_parent.kind <> 'program' then raise exception 'NO_ITEM'; end if;
    v_admin := public.planner__gate(p_code, p_client, p_key, p_kind, public.planner__depts_of(v_parent.id));
  elsif p_kind = 'program' then
    if not exists (select 1 from public.planner_depts where id = p_dept and code = p_code) then raise exception 'NO_DEPT'; end if;
    v_dept := p_dept;
    v_admin := public.planner__gate(p_code, p_client, p_key, p_kind, array[p_dept]);
  else
    v_admin := public.planner__gate(p_code, p_client, p_key, p_kind, null);
  end if;
  if (select count(*) from public.planner_items where code = p_code) >= 1000
     or (not v_admin and (select count(*) from public.planner_items where code = p_code and author = p_client) >= 150) then raise exception 'TOO_MANY'; end if;
  insert into public.planner_items(code,kind,body,note,dept,parent,author)
    values (p_code, p_kind, t, n, v_dept, v_parent.id, case when v_admin then null else p_client end) returning id into v_id;
  return v_id;
end $$;

create or replace function public.planner_edit(p_code text, p_client uuid, p_id uuid, p_body text, p_note text default '',
  p_dept uuid default null, p_key text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.planner_items; v_admin boolean; t text := public.planner__clean(p_body); n text := public.planner__clean(p_note);
begin
  if char_length(t) not between 1 and 200 or char_length(n) > 400 then raise exception 'BAD_TEXT'; end if;
  r := public.planner__item(p_code, p_id);
  v_admin := public.planner__gate(p_code, p_client, p_key, r.kind, public.planner__depts_of(p_id));
  if not v_admin and r.kind = 'goal' and r.author is distinct from p_client then raise exception 'NOT_YOURS'; end if;
  if p_dept is not null and not exists (select 1 from public.planner_depts where id = p_dept and code = p_code) then raise exception 'NO_DEPT'; end if;
  update public.planner_items set body = t, note = n,
    dept = case when v_admin and r.kind = 'program' then coalesce(p_dept, dept) else dept end where id = p_id;
end $$;

create or replace function public.planner_delete(p_code text, p_client uuid, p_id uuid, p_key text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.planner_items; v_admin boolean;
begin
  r := public.planner__item(p_code, p_id);
  v_admin := public.planner__gate(p_code, p_client, p_key, r.kind, public.planner__depts_of(p_id));
  if not v_admin and r.kind = 'goal' and r.author is distinct from p_client then raise exception 'NOT_YOURS'; end if;
  -- حذف البرنامج يحذف مشاريعه، وحذف الهدف يعيد برامجه إلى غير الموزعة
  if r.kind = 'program' then
    delete from public.planner_items where kind = 'project'
      and parent in (select id from public.planner_items where id = p_id or merged_into = p_id);
  end if;
  delete from public.planner_items where id = p_id;
end $$;

-- نقل برنامج إلى هدف (أو إلى غير الموزعة)، أو مشروع إلى برنامج آخر
create or replace function public.planner_move(p_code text, p_key text, p_id uuid, p_parent uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.planner_items; p public.planner_items;
begin
  perform public.planner__admin(p_code, p_key);
  r := public.planner__item(p_code, p_id);
  if p_parent is not null then
    p := public.planner__item(p_code, p_parent);
    if not ((r.kind = 'program' and p.kind = 'goal') or (r.kind = 'project' and p.kind = 'program')) then raise exception 'NO_ITEM'; end if;
  elsif r.kind <> 'program' then raise exception 'NO_ITEM'; end if;
  update public.planner_items set parent = p_parent, pos = clock_timestamp() where id = p_id;
end $$;

create or replace function public.planner_approve(p_code text, p_key text, p_id uuid, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.planner__admin(p_code, p_key);
  update public.planner_items set approved = p_on, pos = clock_timestamp()
    where id = p_id and code = p_code and kind = 'goal' and merged_into is null and approved <> p_on;
end $$;

-- الدمج: تبقى الأصول محفوظة تحت العنصر الجديد، وتنتقل إليه البرامج أو المشاريع التابعة لها تلقائيًا
create or replace function public.planner_merge(p_code text, p_key text, p_ids uuid[], p_body text, p_note text default '', p_dept uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_new uuid; v_old uuid[]; v_first public.planner_items; v_n int; v_kinds int; t text := public.planner__clean(p_body); n text := public.planner__clean(p_note);
begin
  perform public.planner__admin(p_code, p_key);
  if char_length(t) not between 1 and 200 or char_length(n) > 400 then raise exception 'BAD_TEXT'; end if;
  perform 1 from public.planner_items where id = any(p_ids) and code = p_code for update;
  select count(*), count(distinct kind) into v_n, v_kinds from public.planner_items where id = any(p_ids) and code = p_code and merged_into is null;
  if v_n < 2 or v_kinds <> 1 or v_n <> (select count(distinct x) from unnest(p_ids) x) then raise exception 'NO_ITEM'; end if;
  select * into v_first from public.planner_items where id = any(p_ids) order by (parent is null), pos limit 1;
  if v_first.kind = 'program' and not exists (select 1 from public.planner_items where id = any(p_ids) and dept = p_dept) then raise exception 'NO_DEPT'; end if;
  insert into public.planner_items(code,kind,body,note,dept,parent,approved,pos)
    values (p_code, v_first.kind, t, n, case when v_first.kind = 'program' then p_dept end, v_first.parent,
      (select bool_or(approved) from public.planner_items where id = any(p_ids)),
      coalesce((select min(pos) from public.planner_items where id = any(p_ids) and approved), v_first.pos))
    returning id into v_new;
  -- عناصر مدموجة سابقًا: تنتقل أصولها وتوابعها وأصواتها إلى الجديد ثم تُحذف
  select coalesce(array_agg(distinct merged_into), '{}') into v_old from public.planner_items where merged_into = any(p_ids);
  insert into public.planner_votes(item, voter, goal) select distinct on (voter) v_new, voter, goal from public.planner_votes where item = any(v_old)
    on conflict do nothing;
  update public.planner_votes set goal = v_new where goal = any(v_old);
  update public.planner_items set parent = v_new where parent = any(v_old);
  update public.planner_items set merged_into = v_new where merged_into = any(v_old);
  delete from public.planner_items where id = any(v_old);
  update public.planner_items set merged_into = v_new where id = any(p_ids);
  return v_new;
end $$;

create or replace function public.planner_unmerge(p_code text, p_key text, p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.planner_items; v_first uuid;
begin
  perform public.planner__admin(p_code, p_key);
  r := public.planner__item(p_code, p_id);
  select id into v_first from public.planner_items where merged_into = p_id order by created_at limit 1;
  if v_first is null then raise exception 'NO_ITEM'; end if;
  -- ما أُضيف بعد الدمج يبقى مع أول عنصر أصلي
  update public.planner_items set parent = v_first where parent = p_id;
  update public.planner_votes set goal = v_first where goal = p_id;
  update public.planner_items set merged_into = null, approved = r.approved,
    parent = case when r.kind = 'goal' then null else r.parent end where merged_into = p_id;
  delete from public.planner_items where id = p_id;
end $$;

-- ===== التصويت =====
create or replace function public.planner_vote(p_code text, p_client uuid, p_id uuid, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.planner_sessions; r public.planner_items; used int;
begin
  select * into s from public.planner_sessions where code = p_code for share;
  if not found then raise exception 'NO_SESSION'; end if;
  if s.final_at is not null or s.stage <> 2 or not s.voting then raise exception 'CLOSED'; end if;
  if not exists (select 1 from public.planner_members where code = p_code and client = p_client) then raise exception 'NOT_JOINED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('planner' || p_code || p_client::text, 0));
  r := public.planner__item(p_code, p_id);
  if r.kind <> 'goal' then raise exception 'NO_ITEM'; end if;
  if not p_on then
    delete from public.planner_votes v using public.planner_items i
      where v.item = i.id and v.voter = p_client and (i.id = p_id or i.merged_into = p_id);
    return;
  end if;
  if exists (select 1 from public.planner_votes v join public.planner_items i on i.id = v.item
             where v.voter = p_client and (i.id = p_id or i.merged_into = p_id)) then return; end if;
  select count(distinct coalesce(i.merged_into, i.id)) into used from public.planner_votes v join public.planner_items i on i.id = v.item
    where v.voter = p_client and i.code = p_code and i.kind = 'goal';
  if used >= s.votes_per then raise exception 'NO_VOTES_LEFT'; end if;
  insert into public.planner_votes(item, voter) values (p_id, p_client);
end $$;

-- ترشيح الهدف الأنسب لبرنامج (p_goal فارغ يلغي الترشيح)
create or replace function public.planner_suggest(p_code text, p_client uuid, p_id uuid, p_goal uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.planner_sessions; r public.planner_items; g public.planner_items;
begin
  select * into s from public.planner_sessions where code = p_code for share;
  if not found then raise exception 'NO_SESSION'; end if;
  if s.final_at is not null or s.stage <> 3 or not s.voting then raise exception 'CLOSED'; end if;
  if not exists (select 1 from public.planner_members where code = p_code and client = p_client) then raise exception 'NOT_JOINED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('planner' || p_code || p_client::text, 0));
  r := public.planner__item(p_code, p_id);
  if r.kind <> 'program' then raise exception 'NO_ITEM'; end if;
  delete from public.planner_votes v using public.planner_items i
    where v.item = i.id and v.voter = p_client and (i.id = p_id or i.merged_into = p_id);
  if p_goal is null then return; end if;
  g := public.planner__item(p_code, p_goal);
  if g.kind <> 'goal' or not g.approved then raise exception 'NO_ITEM'; end if;
  insert into public.planner_votes(item, voter, goal) values (p_id, p_client, p_goal);
end $$;

-- تصويت سريع على قرار: موافق أو غير موافق. إنشاء تصويت جديد يخفي السابق
create or replace function public.planner_poll(p_code text, p_key text, p_question text default null, p_id uuid default null, p_status text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare t text := public.planner__clean(p_question);
begin
  perform public.planner__admin(p_code, p_key, false);
  if p_id is null then
    if char_length(t) not between 1 and 200 then raise exception 'BAD_TEXT'; end if;
    update public.planner_polls set status = 'hidden' where code = p_code and status <> 'hidden';
    insert into public.planner_polls(code, question) values (p_code, t);
  else
    update public.planner_polls set status = p_status where id = p_id and code = p_code;
  end if;
end $$;

create or replace function public.planner_poll_vote(p_code text, p_client uuid, p_id uuid, p_yes boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.planner_members where code = p_code and client = p_client) then raise exception 'NOT_JOINED'; end if;
  perform 1 from public.planner_polls where id = p_id and code = p_code and status = 'open' for share;
  if not found then raise exception 'CLOSED'; end if;
  insert into public.planner_poll_votes(poll, voter, yes) values (p_id, p_client, p_yes)
    on conflict (poll, voter) do update set yes = excluded.yes;
end $$;

-- ===== الصلاحيات: الدوال العامة فقط =====
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'planner\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname not like 'planner\_\_%' then
      execute format('grant execute on function %s to anon, authenticated', f.sig);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
