-- بناء الخطة: برامج تشترك فيها عدة إدارات، وإدارة مسؤولة لكل مشروع، ومشاريع غير مسكنة، ومرحلة لدمج البرامج.
-- ترقية إضافية لا تحذف أي بيانات، وإعادة تنفيذها آمنة. النسخة السابقة من الواجهة تبقى صالحة معها.

-- الإدارات المشاركة في البرنامج. الفارغ يعني: إدارة البرنامج وإدارات ما دُمج فيه (كما في النسخة السابقة)
alter table public.planner_items add column if not exists depts uuid[];
-- كل مشروع سابق تصبح إدارته المسؤولة إدارة البرنامج الذي سُجّل تحته
update public.planner_items j set dept = p.dept from public.planner_items p
  where j.kind = 'project' and j.dept is null and p.id = j.parent and p.dept is not null;
-- المرحلة 6 هي «الدمج»، وتُعرض ثانيةً. أُضيفت برقم جديد كي لا تتغير مراحل الجلسات السابقة
alter table public.planner_sessions drop constraint if exists planner_sessions_stage_check;
alter table public.planner_sessions add constraint planner_sessions_stage_check check (stage between 1 and 6);

-- الإدارات المشاركة في البرنامج، أو الإدارة المسؤولة عن المشروع
create or replace function public.planner__depts_of(p_id uuid) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select case
    when i.kind = 'project' then array_remove(array[i.dept], null)
    when i.kind = 'program' then coalesce(i.depts, (
      select array_agg(x.d order by x.n, x.d) from (
        select u.d, min(u.n) as n from (
          select i.dept as d, 0 as n
          union all select unnest(coalesce(k.depts, array[k.dept])), 1 from public.planner_items k where k.merged_into = i.id
        ) u where u.d is not null group by u.d) x), '{}')
    else '{}' end
  from public.planner_items i where i.id = p_id;
$$;

-- يتحقق من قائمة الإدارات ويزيل المكرر مع حفظ الترتيب
create or replace function public.planner__check_depts(p_code text, p_depts uuid[]) returns uuid[]
language plpgsql stable security definer set search_path = '' as $$
declare r uuid[];
begin
  select array_agg(d order by n) into r from (select d, min(n) as n from unnest(p_depts) with ordinality u(d,n) where d is not null group by d) x;
  if r is null or (select count(*) from public.planner_depts where code = p_code and id = any(r)) <> array_length(r,1) then raise exception 'NO_DEPT'; end if;
  return r;
end $$;

-- المشارك يضيف المشاريع باسم إدارته في أي مرحلة ما دامت المشاركة مفتوحة، والبرامج في المرحلة الأولى.
-- البرنامج المشترك أو المدموج لا يعدّله ولا يحذفه إلا مدير الجلسة
create or replace function public.planner__gate(p_code text, p_client uuid, p_key text, p_kind text, p_depts uuid[]) returns boolean
language plpgsql security definer set search_path = '' as $$
declare s public.planner_sessions; d uuid;
begin
  select * into s from public.planner_sessions where code = p_code for share;
  if not found then raise exception 'NO_SESSION'; end if;
  if s.final_at is not null then raise exception 'LOCKED'; end if;
  if public.planner__is_admin(p_code, p_key) then return true; end if;
  if not s.open or not (p_kind = 'project' or (p_kind = 'program' and s.stage = 1) or (p_kind = 'goal' and s.stage = 2)) then
    raise exception 'CLOSED'; end if;
  select dept into d from public.planner_members where code = p_code and client = p_client;
  if not found then raise exception 'NOT_JOINED'; end if;
  if p_kind <> 'goal' and (d is null or p_depts is distinct from array[d]) then raise exception 'NOT_YOURS'; end if;
  return false;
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
        'id', r.id, 'kind', r.kind, 'body', r.body, 'note', r.note, 'dept', r.dept, 'depts', to_jsonb(public.planner__depts_of(r.id)),
        'approved', r.approved, 'pos', r.pos, 'at', r.created_at,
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
    if exists (select 1 from public.planner_items where code = p_code and (dept = p_id or p_id = any(depts))) then raise exception 'DEPT_USED'; end if;
    delete from public.planner_depts where id = p_id and code = p_code;
  else
    if char_length(t) > 60 then raise exception 'BAD_TEXT'; end if;
    update public.planner_depts set name = t where id = p_id and code = p_code;
  end if;
end $$;

-- تُستبدل الدوال الثلاث التالية بنسخ تقبل قائمة الإدارات. النداءات القديمة تبقى صالحة لأن المعامل الجديد اختياري
drop function if exists public.planner_add(text,uuid,text,text,text,uuid,uuid,text);
create or replace function public.planner_add(p_code text, p_client uuid, p_kind text, p_body text, p_note text default '',
  p_parent uuid default null, p_dept uuid default null, p_key text default null, p_depts uuid[] default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_admin boolean; v_parent public.planner_items; t text := public.planner__clean(p_body); n text := public.planner__clean(p_note); v_dept uuid := p_dept; v_depts uuid[];
begin
  if p_kind is null or p_kind not in ('goal','program','project') then raise exception 'BAD_TEXT'; end if;
  if char_length(t) not between 1 and 200 or char_length(n) > 400 then raise exception 'BAD_TEXT'; end if;
  if p_kind = 'goal' then
    v_dept := null;
    v_admin := public.planner__gate(p_code, p_client, p_key, p_kind, null);
  else
    if p_kind = 'project' and p_parent is not null then
      v_parent := public.planner__item(p_code, p_parent);
      if v_parent.kind <> 'program' then raise exception 'NO_ITEM'; end if;
      v_dept := coalesce(v_dept, v_parent.dept);
    end if;
    v_depts := public.planner__check_depts(p_code, case when p_kind = 'program' then coalesce(p_depts, array[v_dept]) else array[v_dept] end);
    v_dept := v_depts[1];
    v_admin := public.planner__gate(p_code, p_client, p_key, p_kind, v_depts);
  end if;
  if (select count(*) from public.planner_items where code = p_code) >= 1000
     or (not v_admin and (select count(*) from public.planner_items where code = p_code and author = p_client) >= 150) then raise exception 'TOO_MANY'; end if;
  insert into public.planner_items(code,kind,body,note,dept,depts,parent,author)
    values (p_code, p_kind, t, n, v_dept, case when p_kind = 'program' then v_depts end, v_parent.id, case when v_admin then null else p_client end) returning id into v_id;
  return v_id;
end $$;

drop function if exists public.planner_edit(text,uuid,uuid,text,text,uuid,text);
create or replace function public.planner_edit(p_code text, p_client uuid, p_id uuid, p_body text, p_note text default '',
  p_dept uuid default null, p_key text default null, p_depts uuid[] default null) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.planner_items; v_admin boolean; v_depts uuid[]; t text := public.planner__clean(p_body); n text := public.planner__clean(p_note);
begin
  if char_length(t) not between 1 and 200 or char_length(n) > 400 then raise exception 'BAD_TEXT'; end if;
  r := public.planner__item(p_code, p_id);
  v_admin := public.planner__gate(p_code, p_client, p_key, r.kind, public.planner__depts_of(p_id));
  if not v_admin and r.kind = 'goal' and r.author is distinct from p_client then raise exception 'NOT_YOURS'; end if;
  if v_admin and r.kind = 'program' and p_depts is not null then
    v_depts := public.planner__check_depts(p_code, p_depts);
    update public.planner_items set dept = v_depts[1], depts = v_depts where id = p_id;
  elsif v_admin and r.kind <> 'goal' and p_dept is not null and p_dept is distinct from r.dept then
    perform public.planner__check_depts(p_code, array[p_dept]);
    update public.planner_items set dept = p_dept, depts = null where id = p_id;
  end if;
  update public.planner_items set body = t, note = n where id = p_id;
end $$;

-- حذف البرنامج لا يحذف مشاريعه: تعود إلى «غير المسكنة». وحذف الهدف يعيد برامجه إلى غير الموزعة
create or replace function public.planner_delete(p_code text, p_client uuid, p_id uuid, p_key text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.planner_items; v_admin boolean;
begin
  r := public.planner__item(p_code, p_id);
  v_admin := public.planner__gate(p_code, p_client, p_key, r.kind, public.planner__depts_of(p_id));
  if not v_admin and ((r.kind = 'goal' and r.author is distinct from p_client)
     or exists (select 1 from public.planner_items where merged_into = p_id)) then raise exception 'NOT_YOURS'; end if;
  delete from public.planner_items where id = p_id;
end $$;

create or replace function public.planner_move(p_code text, p_key text, p_id uuid, p_parent uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.planner_items; p public.planner_items;
begin
  perform public.planner__admin(p_code, p_key);
  r := public.planner__item(p_code, p_id);
  if r.kind = 'goal' then raise exception 'NO_ITEM'; end if;
  if p_parent is not null then
    p := public.planner__item(p_code, p_parent);
    if not ((r.kind = 'program' and p.kind = 'goal') or (r.kind = 'project' and p.kind = 'program')) then raise exception 'NO_ITEM'; end if;
  end if;
  update public.planner_items set parent = p_parent, pos = clock_timestamp() where id = p_id;
end $$;

-- الدمج: تبقى الأصول ومشاريعها محفوظة تحت العنصر الجديد، ويرث البرنامج إدارات أصوله ما لم تُحدد قائمة
drop function if exists public.planner_merge(text,text,uuid[],text,text,uuid);
create or replace function public.planner_merge(p_code text, p_key text, p_ids uuid[], p_body text, p_note text default '', p_dept uuid default null, p_depts uuid[] default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_new uuid; v_old uuid[]; v_first public.planner_items; v_n int; v_kinds int; v_depts uuid[]; t text := public.planner__clean(p_body); n text := public.planner__clean(p_note);
begin
  perform public.planner__admin(p_code, p_key);
  if char_length(t) not between 1 and 200 or char_length(n) > 400 then raise exception 'BAD_TEXT'; end if;
  perform 1 from public.planner_items where id = any(p_ids) and code = p_code for update;
  select count(*), count(distinct kind) into v_n, v_kinds from public.planner_items where id = any(p_ids) and code = p_code and merged_into is null;
  if v_n < 2 or v_kinds <> 1 or v_n <> (select count(distinct x) from unnest(p_ids) x) then raise exception 'NO_ITEM'; end if;
  select * into v_first from public.planner_items where id = any(p_ids) order by (parent is null), pos limit 1;
  if v_first.kind = 'program' then
    v_depts := public.planner__check_depts(p_code, coalesce(p_depts, array[p_dept] || (
      select array_agg(d) from public.planner_items i, unnest(public.planner__depts_of(i.id)) d where i.id = any(p_ids))));
  elsif v_first.kind = 'project' then
    v_depts := public.planner__check_depts(p_code, array[coalesce(p_dept, v_first.dept)]);
  end if;
  insert into public.planner_items(code,kind,body,note,dept,depts,parent,approved,pos)
    values (p_code, v_first.kind, t, n, v_depts[1], case when v_first.kind = 'program' then v_depts end, v_first.parent,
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

-- الصلاحيات: الدوال العامة فقط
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
