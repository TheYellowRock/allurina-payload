# Retention system — feasibility report (Prompt 0)

*Read-only recon run 29 Nov 2026 against the production database. No files changed except this report.*

## 1. Where the data lives (exact names)

**Orders** — `public.orders` (Payload collection `orders`, `src/collections/Orders.ts`):

| Concept | Column | Notes |
|---|---|---|
| Phone | `phone` (varchar) | Raw, as typed. 0 unnormalisable rows out of 536 with `toMoroccanE164` |
| Total | `grand_total` (numeric) | Items + delivery. Also `subtotal`, `delivery_fee`, `volume_discount` |
| Status | `status` (enum) | `pending / confirmed / packing / shipped / delivered / cancelled` |
| Created | `created_at` (timestamptz) | |
| City | `city` (varchar) | |
| Items | `items` (jsonb) | Cart lines — usable for `{last_product}` in templates |
| Name | `customer_name` (varchar) | For `{first_name}` |

**Checkout leads** — `integrations.checkout_leads`: **still alive** (newest row today; the respond.io *sync* was removed, the capture was not). Columns: `phone_e164` (already normalised), `customer_name`, `items` (jsonb), `cart_total`, `status` (`new`/`converted`), `order_reference`, `converted_at`, `created_at`. The `respondio_*` columns are dead. Conversion-marking still works.

**Phone normaliser** — `src/lib/phone/moroccan-e164.ts` (`toMoroccanE164`). The plan's reference to `src/lib/respondio/config.ts` is stale — that directory was deleted with the respond.io removal. Do **not** use `meta-normalize.ts`.

**History depth** — the DB starts **14 May 2026** (536 orders). The 1,784-order / 3-year history exists only in the Instagram carrier export, not in this database. All metrics below are from 6.5 months of data.

## 2. Which statuses count as a "real" purchase

| Status | Rows | DH | Verdict |
|---|---|---|---|
| delivered | 467 | 131,191 | ✅ real |
| shipped | 10 | 2,940 | ✅ real (in transit) |
| confirmed | 5 | 1,250 | ✅ real (COD confirmed by phone) |
| pending | 24 | 6,025 | ❌ not yet — all < 5 days old, awaiting confirmation. Treat as "recent activity" for the no-contact gate, not as LTV |
| cancelled | 30 | 7,464 | ❌ excluded |

**Recommendation:** `real = confirmed | packing | shipped | delivered`. A `pending` order should still block outreach (`recent_purchase_days` gate) — don't message someone whose order you're about to call about anyway.

## 3. Customer base (by normalised phone)

| Real orders | Customers |
|---|---|
| 0 (only pending/cancelled) | 44 |
| 1 | **318** |
| 2 | 42 |
| 3 | 9 |
| 4+ | 10 |

**Repeat base = 61 customers.** Top LTVs: 1,710 DH (8 orders, 15-day median rhythm!), 880, 765, 730, 675…

**Intervals** (96 gaps across the 61): median **31 days**, p25 16d, p75 68d. Histogram: 0–30d: 48 · 30–60d: 22 · 60–90d: 11 · 90–120d: 9 · 120–150d: 3 · 150–180d: 1 · 180–210d: 2. Half the gaps are under a month — scarves at 65–95 DH behave closer to a repeat-accessory than I expected; the rhythm concept is valid.

**Overdue right now** (vs own median): not overdue 37 · 1.2–1.5× 2 · 1.5–2.5× 7 · 2.5–4× 3 · 4×+ (lapsed) 8.
→ **12 actionable VIP-reactivation candidates today**, plus 8 lapsed (different strategy per spec).

## 4. Abandoned checkout pool

- Last 30 days: 215 leads → **208 converted, 7 `new`** (~0.2/day). The two-step checkout leaks almost nobody: people who give name+phone nearly always finish.
- Of the 6 unique `new` phones (30d): **0 have any prior order** and 0 ordered later.

**Consequence:** the spec's gate "existing customers only" (`min_orders_for_abandoned ≥ 1`) empties this pool entirely. Recommendation: set `min_orders_for_abandoned = 0` — there are so few abandons (~2/week) that contacting all of them costs nothing and they are the hottest leads available. First-time abandons get the "abandoned" template, no discount beyond free delivery if basket < 250.

## 5. Is 20/day reachable? **No — and it shouldn't be padded.**

| Pool | Stock today | Steady-state flow |
|---|---|---|
| Abandoned (all, not just existing customers) | 7 | ~0.2/day |
| VIP reactivation (1.2–4×) | 12 | ~1–3/week newly overdue |
| Follow-ups | 0 (none contacted yet) | ≈ 50–70% of contacts, 2–4 days later |
| **Realistic daily list** | — | **~3–6/day after the first week** |

Day 1 would show ~15 cards (the backlog); by week 2 it's a handful per day. That matches the plan's own principle: *show fewer than 20 rather than pad*.

**The untapped mass is the 318 one-time buyers.** October alone brought 176 new phones. A fourth pool — `second_purchase` (one-time buyer, 30–90 days after their single order, since the global median is 31d) — holds ~150+ eligible customers today and refills at ~5/day from current ad volume. This is where a 10–20/day list actually comes from, if wanted. Suggest adding it as a config-gated pool type in Prompt 3 (same gates, its own templates and base rate) — but it can also wait for V2.

## 6. Recommended settings (deltas from plan defaults)

| Setting | Plan default | Recommended | Why |
|---|---|---|---|
| `daily_limit` | 20 | **8** | Matches real flow; raise if `second_purchase` pool is enabled |
| `min_orders_for_abandoned` | 1 | **0** | §4 — the ≥1 gate empties the pool |
| `holdout_pct` | 10% | **0%** | 12 VIP candidates → a holdout of ~1 teaches nothing and costs a likely sale (open decision #3: resolved by data) |
| `min_overdue_ratio` | 1.2 | 1.2 ✅ | 12 candidates is a workable start |
| `lost_ratio` | 4 | 4 ✅ | 8 lapsed — park for a later win-back campaign |
| `recent_purchase_days` | 14 | 14 ✅ | also gate on any `pending` order |
| `max_attempts` | 2 | 2 ✅ | |
| Global median interval (shrinkage prior) | — | **31 days** | From §3 |
| Outlet (65 DH) max discount | — | **0%** (open decision #4: recommend yes) | 65 is already the floor price |

## 7. Verdict

**Build it — with the smaller numbers.** The metrics layer (rhythm, overdue ratio, segments) is statistically meaningful for the 61 repeat customers and the median-31d rhythm is real. The daily list will be ~3–6 cards, not 20; the one-time-buyer `second_purchase` pool is the lever to scale volume when ready. Proceed to Prompt 1 with the schema as planned (the extra pool type only needs one more enum value in the `type` CHECK constraint — include `second_purchase` in it now so no schema change is needed later).
