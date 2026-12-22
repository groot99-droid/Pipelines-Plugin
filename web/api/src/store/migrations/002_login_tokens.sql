-- One row for each sign-in link sent by email.
-- id is the SHA-256 of the token in the link; browser is the SHA-256 of a cookie held by the browser that asked,
-- so a link opens only in the browser that asked for it.
create table login_tokens (
  id text primary key check (id ~ '^[0-9a-f]{64}$'),
  email text not null check (email = lower(email) and char_length(email) between 3 and 254),
  browser text not null check (browser ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index login_tokens_email on login_tokens (email, browser, created_at);
create index login_tokens_created on login_tokens (created_at);
