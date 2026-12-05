-- Offer pages ("maslulim") in Cloudflare D1. Moved from the Supabase project WebSite
-- (supabase/migrations/ has the original). Times are ISO 8601 UTC text with milliseconds.
-- JSON content is stored as text. Who changed what is stored by email.

-- Who may manage the offer pages. Cloudflare Access proves the email; this list decides.
create table offer_admins (
  email        text primary key check (email = lower(email)),
  created_at   text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at text
);

-- Shared content used by every page (brand, contact, about, process, gallery...).
create table offer_site (
  id         integer primary key check (id = 1),
  content    text not null default '{}' check (json_valid(content)),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_by text
);

-- One row per offer page.
create table offer_pages (
  id         text primary key,
  slug       text not null unique check (length(slug) between 1 and 63 and slug not glob '*[^a-z0-9-]*' and substr(slug, 1, 1) <> '-'),
  title      text not null default '',
  content    text not null default '{}' check (json_valid(content)),
  is_public  integer not null default 0 check (is_public in (0, 1)),
  sort_order integer not null default 0,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_by text
);

-- Previous versions, saved on every content change (last 100 per item).
create table offer_history (
  id       integer primary key autoincrement,
  kind     text not null check (kind in ('page', 'site')),
  page_id  text references offer_pages(id) on delete cascade,
  title    text,
  content  text not null,
  saved_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  saved_by text
);
create index offer_history_lookup on offer_history (kind, page_id, saved_at desc);

-- Personal client links with an expiry date.
create table offer_links (
  id              text primary key,
  token           text not null unique,
  page_id         text not null references offer_pages(id) on delete cascade,
  client_name     text not null default '',
  note            text not null default '',
  expires_at      text,
  revoked_at      text,
  open_count      integer not null default 0,
  first_opened_at text,
  last_opened_at  text,
  created_at      text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by      text
);
create index offer_links_page on offer_links (page_id);

-- Keep history in the database itself, like the Supabase trigger did.
create trigger offer_pages_hist after update of content on offer_pages
when old.content is not new.content
begin
  insert into offer_history (kind, page_id, title, content, saved_by)
  values ('page', old.id, old.title, old.content, old.updated_by);
  delete from offer_history
   where kind = 'page' and page_id = old.id
     and id not in (select id from offer_history where kind = 'page' and page_id = old.id
                    order by saved_at desc, id desc limit 100);
end;

create trigger offer_site_hist after update of content on offer_site
when old.content is not new.content
begin
  insert into offer_history (kind, page_id, title, content, saved_by)
  values ('site', null, null, old.content, old.updated_by);
  delete from offer_history
   where kind = 'site' and page_id is null
     and id not in (select id from offer_history where kind = 'site' and page_id is null
                    order by saved_at desc, id desc limit 100);
end;
