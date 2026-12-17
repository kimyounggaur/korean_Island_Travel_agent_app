-- 한국 섬 여행 에이전트 v1: Supabase 안의 별도 구역(스키마) island_agent.
-- 다른 스키마와 표는 건드리지 않는다. 바깥에서는 public.ia_* 함수로만 들어온다.
-- 쓰기 함수는 쓰기 비밀값(서버 환경변수 IA_WRITE_SECRET)을 확인한다. 비밀값은 해시로만 저장한다.

create schema if not exists island_agent;
revoke all on schema island_agent from public, anon, authenticated;

create table if not exists island_agent.app_secret (
  id int primary key default 1 check (id = 1),
  write_hash text not null,
  created_at timestamptz not null default now()
);

create table if not exists island_agent.ports (
  port_code text primary key,
  port_name text not null,
  raw jsonb,
  first_seen date not null default current_date,
  last_seen date not null default current_date
);

create table if not exists island_agent.routes (
  route_key text primary key,            -- 운항항로코드, 없으면 이름
  oper_route_code text,
  oper_route_name text,
  license_route_code text,
  license_route_name text,
  last_seen date not null default current_date
);

create table if not exists island_agent.route_stops (
  route_key text not null,
  seq int not null,
  port_code text,
  port_name text,
  primary key (route_key, seq)
);

create table if not exists island_agent.ships (
  ship_name text primary key,
  ship_code text,
  operator text,
  tonnage numeric,
  capacity int,
  last_seen date not null default current_date
);

create table if not exists island_agent.ship_routes (
  ship_name text not null,
  route_name text not null,
  license_route_name text,
  first_seen date not null default current_date,
  last_seen date not null default current_date,
  primary key (ship_name, route_name)
);

create table if not exists island_agent.sailing_results (
  sail_date date not null,
  ship_name text not null,
  depart_time text not null default '',
  route_name text,
  status_raw text,
  status_class text,                     -- ran / controlled / unknown
  control_reason text,
  fetched_at timestamptz not null default now(),
  primary key (sail_date, ship_name, depart_time)
);

-- 판단 기록(설계 12장). 묻는 사람은 남기지 않는다.
create table if not exists island_agent.assessments (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  origin text not null default 'tool',   -- tool / weekend_check
  island_id text not null,
  island_name text,
  direction text,                        -- 가는 편 / 오는 편
  sail_date date not null,
  days_ahead int,
  level text not null,
  signals jsonb,
  ships text[],
  rules_version text not null,
  actual text,                           -- ran / controlled / mixed / no_data
  correct boolean,
  wrong_reason text,
  note text,
  filled_at timestamptz
);
create index if not exists assessments_date_idx on island_agent.assessments (sail_date) where actual is null;

create table if not exists island_agent.data_test_runs (
  id bigint generated always as identity primary key,
  run_at timestamptz not null default now(),
  trigger text,
  summary jsonb,
  results jsonb
);

create table if not exists island_agent.call_counts (
  day date not null,
  source text not null,
  calls int not null default 0,
  primary key (day, source)
);

create table if not exists island_agent.cache (
  key text primary key,
  value jsonb not null,
  fetched_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table if not exists island_agent.rate_limit (
  bucket text not null,
  window_start timestamptz not null,
  hits int not null default 0,
  primary key (bucket, window_start)
);

do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'island_agent' loop
    execute format('alter table island_agent.%I enable row level security', t);
    execute format('revoke all on island_agent.%I from public, anon, authenticated', t);
  end loop;
end $$;

-- ---- 비밀값 확인 -----------------------------------------------------------
create or replace function island_agent.check_secret(p_secret text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_secret is null or not exists (
    select 1 from island_agent.app_secret
    where write_hash = encode(sha256(convert_to(p_secret, 'UTF8')), 'hex')) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
end $$;
revoke all on function island_agent.check_secret(text) from public, anon, authenticated;

-- ---- 저장본 ----------------------------------------------------------------
create or replace function public.ia_cache_get(p_key text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('value', c.value, 'fetched_at', c.fetched_at, 'expires_at', c.expires_at)
  from island_agent.cache c where c.key = p_key
$$;

create or replace function public.ia_cache_put(p_secret text, p_key text, p_value jsonb, p_ttl_s int) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform island_agent.check_secret(p_secret);
  insert into island_agent.cache(key, value, fetched_at, expires_at)
  values (p_key, p_value, now(), now() + make_interval(secs => greatest(p_ttl_s, 1)))
  on conflict (key) do update set value = excluded.value, fetched_at = excluded.fetched_at, expires_at = excluded.expires_at;
  -- 오래된 저장본 정리(7일 지난 것)
  delete from island_agent.cache where expires_at < now() - interval '7 days';
end $$;

-- ---- 호출 수 ---------------------------------------------------------------
create or replace function public.ia_count_call(p_secret text, p_day date, p_source text, p_n int default 1) returns int
language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  perform island_agent.check_secret(p_secret);
  insert into island_agent.call_counts(day, source, calls) values (p_day, p_source, p_n)
  on conflict (day, source) do update set calls = island_agent.call_counts.calls + excluded.calls
  returning calls into v;
  return v;
end $$;

create or replace function public.ia_get_counts(p_day date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(source, calls), '{}'::jsonb) from island_agent.call_counts where day = p_day
$$;

-- ---- 접속 주소별 호출 제한 -------------------------------------------------
create or replace function public.ia_rate_hit(p_secret text, p_bucket text, p_window_s int, p_limit int) returns boolean
language plpgsql security definer set search_path = '' as $$
declare w timestamptz; v int;
begin
  perform island_agent.check_secret(p_secret);
  w := to_timestamp(floor(extract(epoch from now()) / p_window_s) * p_window_s);
  insert into island_agent.rate_limit(bucket, window_start, hits) values (p_bucket, w, 1)
  on conflict (bucket, window_start) do update set hits = island_agent.rate_limit.hits + 1
  returning hits into v;
  delete from island_agent.rate_limit where window_start < now() - interval '1 day';
  return v <= p_limit;
end $$;

-- ---- 운항상태 쌓기: 여객선, 여객선과 항로, 실제 결과 -----------------------
-- p_rows: [{ship_name, ship_code, depart_time, route_name, license_route_name, status_raw, status_class, control_reason}]
create or replace function public.ia_upsert_sailings(p_secret text, p_date date, p_rows jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare n int := 0; r jsonb;
begin
  perform island_agent.check_secret(p_secret);
  for r in select * from jsonb_array_elements(p_rows) loop
    continue when coalesce(r->>'ship_name', '') = '';
    insert into island_agent.ships(ship_name, ship_code, last_seen) values (r->>'ship_name', r->>'ship_code', p_date)
    on conflict (ship_name) do update set ship_code = coalesce(excluded.ship_code, island_agent.ships.ship_code),
      last_seen = greatest(island_agent.ships.last_seen, excluded.last_seen);
    if coalesce(r->>'route_name', '') <> '' then
      insert into island_agent.ship_routes(ship_name, route_name, license_route_name, first_seen, last_seen)
      values (r->>'ship_name', r->>'route_name', r->>'license_route_name', p_date, p_date)
      on conflict (ship_name, route_name) do update set
        license_route_name = coalesce(excluded.license_route_name, island_agent.ship_routes.license_route_name),
        first_seen = least(island_agent.ship_routes.first_seen, excluded.first_seen),
        last_seen = greatest(island_agent.ship_routes.last_seen, excluded.last_seen);
    end if;
    insert into island_agent.sailing_results(sail_date, ship_name, depart_time, route_name, status_raw, status_class, control_reason, fetched_at)
    values (p_date, r->>'ship_name', coalesce(r->>'depart_time', ''), r->>'route_name', r->>'status_raw', r->>'status_class', r->>'control_reason', now())
    on conflict (sail_date, ship_name, depart_time) do update set
      route_name = excluded.route_name, status_raw = excluded.status_raw, status_class = excluded.status_class,
      control_reason = excluded.control_reason, fetched_at = excluded.fetched_at;
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---- 운항노선 쌓기: 기항지, 항로, 노선 순서 --------------------------------
-- p_rows: [{route_key, oper_route_code, oper_route_name, license_route_code, license_route_name, seq, port_code, port_name}]
create or replace function public.ia_upsert_lines(p_secret text, p_rows jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare n int := 0; r jsonb;
begin
  perform island_agent.check_secret(p_secret);
  for r in select * from jsonb_array_elements(p_rows) loop
    continue when coalesce(r->>'route_key', '') = '';
    insert into island_agent.routes(route_key, oper_route_code, oper_route_name, license_route_code, license_route_name, last_seen)
    values (r->>'route_key', r->>'oper_route_code', r->>'oper_route_name', r->>'license_route_code', r->>'license_route_name', current_date)
    on conflict (route_key) do update set oper_route_name = excluded.oper_route_name, license_route_name = excluded.license_route_name,
      license_route_code = excluded.license_route_code, last_seen = current_date;
    if coalesce(r->>'port_name', '') <> '' then
      if coalesce(r->>'port_code', '') <> '' then
        insert into island_agent.ports(port_code, port_name) values (r->>'port_code', r->>'port_name')
        on conflict (port_code) do update set port_name = excluded.port_name, last_seen = current_date;
      end if;
      insert into island_agent.route_stops(route_key, seq, port_code, port_name)
      values (r->>'route_key', coalesce((r->>'seq')::int, 0), r->>'port_code', r->>'port_name')
      on conflict (route_key, seq) do update set port_code = excluded.port_code, port_name = excluded.port_name;
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---- 읽기: 섬 이름 조각으로 여객선 찾기 ------------------------------------
create or replace function public.ia_ships_for_hints(p_hints text[], p_since date) returns jsonb
language sql stable security definer set search_path = '' as $$
  with r as (
    select distinct sr.ship_name, sr.route_name, sr.license_route_name, sr.last_seen
    from island_agent.ship_routes sr
    where sr.last_seen >= p_since and (
      exists (select 1 from unnest(p_hints) h where sr.route_name like '%' || h || '%' or coalesce(sr.license_route_name, '') like '%' || h || '%')
      or exists (select 1 from island_agent.routes ro join island_agent.route_stops st on st.route_key = ro.route_key
                 where (ro.oper_route_name = sr.route_name or ro.route_key = sr.route_name)
                   and exists (select 1 from unnest(p_hints) h where st.port_name like '%' || h || '%')))
  )
  select coalesce(jsonb_agg(jsonb_build_object('ship', r.ship_name, 'route', r.route_name, 'license_route', r.license_route_name,
    'last_seen', r.last_seen, 'operator', s.operator, 'tonnage', s.tonnage) order by r.last_seen desc), '[]'::jsonb)
  from r left join island_agent.ships s on s.ship_name = r.ship_name
$$;

create or replace function public.ia_find_ports(p_q text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('port_code', p.port_code, 'port_name', p.port_name)), '[]'::jsonb)
  from (select port_code, port_name from island_agent.ports where port_name like '%' || p_q || '%' order by port_name limit 10) p
$$;

create or replace function public.ia_results_for(p_date date, p_ships text[]) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from (
    select ship_name, depart_time, route_name, status_raw, status_class, control_reason, fetched_at
    from island_agent.sailing_results where sail_date = p_date and ship_name = any(p_ships)
    order by depart_time) x
$$;

-- ---- 판단 기록과 실제 결과 -------------------------------------------------
create or replace function public.ia_log_assessment(p_secret text, p_row jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v bigint;
begin
  perform island_agent.check_secret(p_secret);
  insert into island_agent.assessments(origin, island_id, island_name, direction, sail_date, days_ahead, level, signals, ships, rules_version, note)
  values (coalesce(p_row->>'origin', 'tool'), p_row->>'island_id', p_row->>'island_name', p_row->>'direction', (p_row->>'sail_date')::date,
          (p_row->>'days_ahead')::int, p_row->>'level', p_row->'signals',
          array(select jsonb_array_elements_text(coalesce(p_row->'ships', '[]'::jsonb))), p_row->>'rules_version', p_row->>'note')
  returning id into v;
  return v;
end $$;

-- 아직 안 채운 것만 채운다(예약 실행이 두 번 돌아도 괜찮게).
create or replace function public.ia_fill_actuals(p_secret text, p_date date) returns int
language plpgsql security definer set search_path = '' as $$
declare n int := 0; a record; ctl int; ran int;
begin
  perform island_agent.check_secret(p_secret);
  for a in select * from island_agent.assessments where sail_date = p_date and actual is null loop
    select count(*) filter (where status_class = 'controlled'), count(*) filter (where status_class = 'ran')
      into ctl, ran from island_agent.sailing_results where sail_date = p_date and ship_name = any(a.ships);
    update island_agent.assessments set
      actual = case when ctl > 0 and ran > 0 then 'mixed' when ctl > 0 then 'controlled' when ran > 0 then 'ran' else 'no_data' end,
      correct = case
        when ctl + ran = 0 then null
        when a.level = '가능성 높음' then ctl = 0
        when a.level = '가능성 낮음' then ctl > 0
        else null end,
      wrong_reason = case when ctl + ran = 0 then '실제 운항상태 자료 없음 (자료 탓)' else null end,
      filled_at = now()
    where id = a.id;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.ia_save_test_run(p_secret text, p_trigger text, p_summary jsonb, p_results jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v bigint;
begin
  perform island_agent.check_secret(p_secret);
  insert into island_agent.data_test_runs(trigger, summary, results) values (p_trigger, p_summary, p_results) returning id into v;
  return v;
end $$;

-- 보고서는 쓰기 비밀값이 있어야 읽는다(판단 기록은 공개하지 않음).
create or replace function public.ia_report(p_secret text, p_limit int default 50) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform island_agent.check_secret(p_secret);
  return jsonb_build_object(
    'test_runs', (select coalesce(jsonb_agg(to_jsonb(t) order by t.run_at desc), '[]'::jsonb)
                  from (select id, run_at, trigger, summary from island_agent.data_test_runs order by run_at desc limit p_limit) t),
    'assessments', (select coalesce(jsonb_agg(to_jsonb(a) order by a.created_at desc), '[]'::jsonb)
                    from (select * from island_agent.assessments order by created_at desc limit p_limit) a),
    'status_values', (select coalesce(jsonb_object_agg(coalesce(status_raw, '(빈값)'), c), '{}'::jsonb)
                      from (select status_raw, count(*) c from island_agent.sailing_results group by status_raw) s),
    'counts', jsonb_build_object(
      'ports', (select count(*) from island_agent.ports), 'routes', (select count(*) from island_agent.routes),
      'ships', (select count(*) from island_agent.ships), 'ship_routes', (select count(*) from island_agent.ship_routes),
      'sailing_results', (select count(*) from island_agent.sailing_results)));
end $$;

do $$ declare f text; begin
  for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'ia\_%' loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
end $$;
