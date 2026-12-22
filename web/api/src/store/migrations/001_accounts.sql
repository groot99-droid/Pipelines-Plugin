-- Accounts, the ways to sign in to one, and sessions.
-- An account exists only after a successful sign-in. A visit alone never makes one.
create table accounts (
  id uuid primary key,
  display_name text check (display_name is null or char_length(display_name) between 1 and 40),
  role text not null default 'user' check (role in ('user', 'admin')),
  banned_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (role <> 'admin' or banned_at is null)              -- an admin is never banned: demote first
);

-- provider_user_id: for 'email' the lower-cased address, for 'discord' the Discord user id.
-- No provider token is kept.
create table identities (
  id uuid primary key,
  account_id uuid not null references accounts (id) on delete cascade,
  provider text not null check (provider in ('email', 'discord')),
  provider_user_id text not null check (char_length(provider_user_id) between 1 and 254),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  unique (provider, provider_user_id),
  check (provider <> 'email' or provider_user_id = lower(provider_user_id))
);
create index identities_account on identities (account_id);

-- id is the SHA-256 of the id in the cookie, so a copy of this table holds no usable cookie.
-- expires_at is fixed when the session is made and is never moved.
create table sessions (
  id text primary key check (id ~ '^[0-9a-f]{64}$'),
  account_id uuid not null references accounts (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_seen_at timestamptz not null default now()
);
create index sessions_account on sessions (account_id);
create index sessions_expiry on sessions (expires_at);
