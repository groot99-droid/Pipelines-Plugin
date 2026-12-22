-- What admins did, what was refused, and the one-time making of the first admin.
-- Rows are only ever added: a change, a delete or a truncate raises an error.
create table admin_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor text not null check (actor in ('account', 'cli')),
  actor_account_id uuid,                                    -- no foreign key: the log outlives the account
  action text not null,
  outcome text not null check (outcome in ('ok', 'denied', 'failed')),
  method text,
  path text,
  target_account_id uuid,
  detail jsonb not null default '{}'
);
create index admin_log_at on admin_log (at desc);

create function admin_log_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'admin_log is append-only';
end $$;

create trigger admin_log_no_change before update or delete on admin_log
  for each row execute function admin_log_append_only();
create trigger admin_log_no_truncate before truncate on admin_log
  for each statement execute function admin_log_append_only();
