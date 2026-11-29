-- =============================================================================
-- Retention system V1 — sidecar tables (see docs/retention-feasibility.md)
--
-- Run ONCE, by hand, in the Supabase SQL editor. Safe to re-run (idempotent).
-- Lives in the `integrations` schema: Payload's dev schema-push only diffs
-- `public`, so it never sees these tables. The app connects as `postgres`
-- (DATABASE_URL) which bypasses RLS; RLS is enabled so the Supabase anon /
-- authenticated keys can never read customer phone numbers.
--
-- The retention system READS public.orders and integrations.checkout_leads but
-- never writes to them. Identity key everywhere: phone_e164 (+212XXXXXXXXX,
-- normalised by src/lib/phone/moroccan-e164.ts).
--
-- Rollback:
--   drop table if exists integrations.retention_conversions,
--     integrations.retention_daily_list, integrations.retention_events,
--     integrations.retention_opportunities, integrations.retention_customers,
--     integrations.retention_suppressions, integrations.retention_settings;
-- =============================================================================

create schema if not exists integrations;

-- ---------------------------------------------------------------------------
-- Settings: one jsonb row. The app merges it over code defaults
-- (src/lib/retention/config.ts), so a partial config is fine and new keys
-- added in code don't require touching this row.
-- ---------------------------------------------------------------------------
create table if not exists integrations.retention_settings (
  id          int          primary key default 1 check (id = 1),
  config      jsonb        not null default '{}'::jsonb,
  updated_at  timestamptz  not null default now()
);

insert into integrations.retention_settings (id, config)
values (1, '{
  "dailyLimit": 8,
  "minOrdersForAbandoned": 0,
  "holdoutPct": 0,
  "globalMedianIntervalDays": 31
}'::jsonb)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Suppressions: "do not contact", kept OUT of retention_customers so the daily
-- metric rebuild can never wipe one. Never deleted by the system.
-- ---------------------------------------------------------------------------
create table if not exists integrations.retention_suppressions (
  phone_e164  text         primary key,
  reason      text         not null default 'dnc',
  created_at  timestamptz  not null default now()
);

-- ---------------------------------------------------------------------------
-- Customers: derived purchasing metrics, one row per phone, rebuilt daily from
-- public.orders (real statuses only). Fully disposable — truncate + rerun is
-- always safe.
-- ---------------------------------------------------------------------------
create table if not exists integrations.retention_customers (
  phone_e164            text         primary key,
  customer_name         text,
  orders_count          int          not null default 0,
  ltv                   numeric(12,2) not null default 0,
  aov                   numeric(12,2) not null default 0,
  first_order_at        timestamptz,
  last_order_at         timestamptz,
  last_order_items      jsonb        not null default '[]'::jsonb,
  median_interval_days  numeric(8,2),
  interval_cv           numeric(8,4),
  expected_next_at      timestamptz,
  days_overdue          numeric(8,2),
  overdue_ratio         numeric(8,3),
  trend_ratio           numeric(8,3),
  segment               text         not null default 'one_time'
                        check (segment in ('one_time','repeat','loyal','vip')),
  marketing_eligible    boolean      not null default false,
  has_pending_order     boolean      not null default false,
  computed_at           timestamptz  not null default now()
);

create index if not exists retention_customers_segment_idx
  on integrations.retention_customers (segment, overdue_ratio);

-- ---------------------------------------------------------------------------
-- Opportunities: one row per outreach attempt-chain on a customer.
-- Open statuses: open, contacted, interested, snoozed, pending_verification.
-- Terminal: won, closed (closed_reason says why).
-- `type` includes 'second_purchase' and 'followup' now so enabling those pools
-- later needs no schema change (see feasibility §5).
-- ---------------------------------------------------------------------------
create table if not exists integrations.retention_opportunities (
  id                bigserial    primary key,
  phone_e164        text         not null,
  type              text         not null
                    check (type in ('abandoned','vip_reactivation','second_purchase','followup')),
  status            text         not null default 'open'
                    check (status in ('open','contacted','interested','snoozed',
                                      'pending_verification','won','closed')),
  closed_reason     text
                    check (closed_reason is null or closed_reason in
                           ('no_response','not_interested','dnc','expired','converted_elsewhere')),
  attempts          int          not null default 0,
  max_attempts      int          not null default 2,
  source_lead_key   uuid,                       -- checkout_leads.lead_key for abandoned
  offer             jsonb,                      -- current/final offer {kind,percent,label,costDh}
  first_contact_at  timestamptz,
  next_action_at    timestamptz,
  cooldown_until    timestamptz,
  holdout           boolean      not null default false,
  created_at        timestamptz  not null default now(),
  updated_at        timestamptz  not null default now(),
  closed_at         timestamptz
);

-- At most ONE open opportunity per phone.
create unique index if not exists retention_opportunities_one_open_idx
  on integrations.retention_opportunities (phone_e164)
  where status in ('open','contacted','interested','snoozed','pending_verification');

create index if not exists retention_opportunities_status_idx
  on integrations.retention_opportunities (status, next_action_at);
create index if not exists retention_opportunities_phone_idx
  on integrations.retention_opportunities (phone_e164, created_at desc);

-- ---------------------------------------------------------------------------
-- Events: append-only log of every operator and system action (also versions
-- settings changes: action = 'settings_updated' with the new config in payload).
-- ---------------------------------------------------------------------------
create table if not exists integrations.retention_events (
  id              bigserial    primary key,
  opportunity_id  bigint       references integrations.retention_opportunities (id),
  action          text         not null,
  message_text    text,
  offer           jsonb,
  payload         jsonb,
  actor           text         not null default 'system',   -- 'system' | staff email
  at              timestamptz  not null default now()
);

create index if not exists retention_events_opportunity_idx
  on integrations.retention_events (opportunity_id, at desc);
create index if not exists retention_events_action_idx
  on integrations.retention_events (action, at desc);

-- ---------------------------------------------------------------------------
-- Daily list: what the operator sees, one build per day. Unique per
-- (list_date, phone_e164) so a double run cannot duplicate a card.
-- replaced_by points at the row that took this card's slot after Skip/Replace.
-- ---------------------------------------------------------------------------
create table if not exists integrations.retention_daily_list (
  id                 bigserial    primary key,
  list_date          date         not null,
  rank               int          not null,
  opportunity_id     bigint       not null references integrations.retention_opportunities (id),
  phone_e164         text         not null,
  score              numeric(12,4) not null default 0,
  reasoning          jsonb        not null default '{}'::jsonb,
  recommended_offer  jsonb,
  draft_message      text,
  replaced_by        bigint       references integrations.retention_daily_list (id),
  created_at         timestamptz  not null default now(),
  constraint retention_daily_list_unique unique (list_date, phone_e164)
);

create index if not exists retention_daily_list_date_idx
  on integrations.retention_daily_list (list_date, rank);

-- ---------------------------------------------------------------------------
-- Conversions: orders matched to opportunities. unique(order_id): one order
-- can never be credited twice.
-- ---------------------------------------------------------------------------
create table if not exists integrations.retention_conversions (
  id               bigserial    primary key,
  opportunity_id   bigint       not null references integrations.retention_opportunities (id),
  order_id         int          not null unique,
  order_reference  text,
  order_total      numeric(12,2) not null default 0,
  ordered_at       timestamptz  not null,
  attribution      text         not null
                   check (attribution in ('assisted','confirmed','holdout_organic')),
  incentive_cost   numeric(12,2) not null default 0,
  created_at       timestamptz  not null default now()
);

create index if not exists retention_conversions_opportunity_idx
  on integrations.retention_conversions (opportunity_id);

-- ---------------------------------------------------------------------------
-- RLS on everything (the app's postgres connection bypasses it).
-- ---------------------------------------------------------------------------
alter table integrations.retention_settings      enable row level security;
alter table integrations.retention_suppressions  enable row level security;
alter table integrations.retention_customers     enable row level security;
alter table integrations.retention_opportunities enable row level security;
alter table integrations.retention_events        enable row level security;
alter table integrations.retention_daily_list    enable row level security;
alter table integrations.retention_conversions   enable row level security;

-- updated_at touch trigger for opportunities
create or replace function integrations.retention_touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists retention_opportunities_touch on integrations.retention_opportunities;
create trigger retention_opportunities_touch
  before update on integrations.retention_opportunities
  for each row execute function integrations.retention_touch_updated_at();

-- Sanity checks:
-- select count(*) from integrations.retention_settings;   -- 1
-- select config from integrations.retention_settings;
