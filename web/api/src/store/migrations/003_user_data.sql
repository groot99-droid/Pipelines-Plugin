-- What a signed-in visitor keeps: saved items and questionnaire runs.
-- No route uses these tables yet.
create table favourites (
  account_id uuid not null references accounts (id) on delete cascade,
  item_kind text not null check (item_kind in ('scene', 'game', 'prototype', 'tool')),
  item_id text not null check (item_id ~ '^[a-z0-9][a-z0-9._/-]{0,119}$'),
  created_at timestamptz not null default now(),
  primary key (account_id, item_kind, item_id)
);

create table questionnaire_runs (
  id uuid primary key,
  account_id uuid not null references accounts (id) on delete cascade,
  questionnaire text not null,
  version text not null,
  title text,
  status text not null default 'open' check (status in ('open', 'done')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index questionnaire_runs_account on questionnaire_runs (account_id, updated_at desc);

-- Append-only: a changed answer is a new row, and the state is rebuilt from the rows in order.
create table questionnaire_answers (
  run_id uuid not null references questionnaire_runs (id) on delete cascade,
  seq int not null check (seq >= 1),
  stage text,
  question_key text not null,
  question text not null,
  answer jsonb not null,
  created_at timestamptz not null default now(),
  primary key (run_id, seq)
);
