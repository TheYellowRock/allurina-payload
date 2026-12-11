import type { PromoCartStatus, PromoDefinition, PromoLineInput } from "../types"

/**
 * Pack promo (December 2026) — fixed pack prices by item count, delivery offered from
 * the first pack, and a declining per-item price between packs. The pack of 4 is the
 * entry offer (top bar, featured banner chip, cart nudges); the Gold Pack (10) is the
 * top anchor.
 *
 *   1–3 items  : catalog price (85 DH) + standard delivery
 *   4 items    : 280 DH, delivery offered
 *   5 items    : 280 + 70 = 350 DH
 *   6 items    : 390 DH
 *   7–9 items  : 390 + 65 DH per item beyond 6   (455 / 520 / 585)
 *   10 items   : 600 DH — Gold Pack
 *   11+ items  : 600 + 60 DH per item beyond 10
 *
 * Safety net: a pack never costs MORE than the catalog sum of its items — in that case
 * the catalog sum is charged and delivery stays offered.
 */

export type Pack = {
  qty: number
  price: number
  /** Price of each item beyond this pack, until the next pack. */
  extraItemPrice: number
  name?: string
}

export const PACKS: Pack[] = [
  { qty: 4, price: 280, extraItemPrice: 70 },
  { qty: 6, price: 390, extraItemPrice: 65 },
  { qty: 10, price: 600, extraItemPrice: 60, name: "Gold Pack" },
]

const HERO_PACK = PACKS[0]!
const TOP_PACK = PACKS[PACKS.length - 1]!

function itemCountOf(items: PromoLineInput[]): number {
  return items.reduce((sum, i) => sum + i.quantity, 0)
}

function listTotalOf(items: PromoLineInput[]): number {
  return items.reduce((sum, i) => sum + i.price * i.quantity, 0)
}

/** The highest pack whose qty is <= `qty`, or null below the first pack. */
function packReached(qty: number): Pack | null {
  let reached: Pack | null = null
  for (const p of PACKS) {
    if (qty >= p.qty) reached = p
  }
  return reached
}

/** The next pack above `qty`, or null at/past the top pack. */
function nextPack(qty: number): Pack | null {
  return PACKS.find((p) => p.qty > qty) ?? null
}

/** Pack price for `qty` items, or `null` below the first pack. */
export function packPriceFor(qty: number): number | null {
  const pack = packReached(qty)
  if (!pack) return null
  return pack.price + (qty - pack.qty) * pack.extraItemPrice
}

function plural(n: number): string {
  return n > 1 ? "s" : ""
}

function packTitle(p: Pack): string {
  return p.name ? `${p.name} (${p.qty} châles)` : `${p.qty} châles`
}

function buildStatusLine(qty: number): string {
  if (qty < HERO_PACK.qty) {
    const remaining = HERO_PACK.qty - qty
    return `Ajoute encore ${remaining} châle${plural(remaining)} : le pack de ${HERO_PACK.qty} à ${HERO_PACK.price} DH, LIVRAISON OFFERTE`
  }

  const price = packPriceFor(qty)
  const reached = packReached(qty)!
  const next = nextPack(qty)

  if (!next) {
    return `${TOP_PACK.name ?? "Pack"} ✓ ${qty} châles pour ${price} DH, livraison offerte — chaque châle en plus : ${reached.extraItemPrice} DH`
  }

  const remaining = next.qty - qty
  return `${qty} châles pour ${price} DH ✓ Livraison offerte — Ajoute ${remaining} châle${plural(remaining)} : ${packTitle(next)} pour ${next.price} DH`
}

function statusFor(itemCount: number): PromoCartStatus {
  return {
    message: buildStatusLine(itemCount),
    fillPercent: Math.min(100, (itemCount / TOP_PACK.qty) * 100),
  }
}

/** Sticky bottom bar copy — steers toward the pack of 4 first, then the next pack. */
function offerBarFor(itemCount: number): string {
  if (itemCount === 0) {
    return `Pack ${HERO_PACK.qty} châles : ${HERO_PACK.price} DH · livraison offerte`
  }
  if (itemCount < HERO_PACK.qty) {
    const remaining = HERO_PACK.qty - itemCount
    return `Plus que ${remaining} châle${plural(remaining)} → ${HERO_PACK.qty} pour ${HERO_PACK.price} DH, livraison offerte`
  }
  const next = nextPack(itemCount)
  if (next) {
    return `${itemCount} pour ${packPriceFor(itemCount)} DH ✓ — ${next.name ?? `${next.qty} châles`} : ${next.price} DH`
  }
  return `${itemCount} pour ${packPriceFor(itemCount)} DH ✓ livraison offerte`
}

export const packs202612: PromoDefinition = {
  id: "packs-2026-12",
  label: "Packs 4 = 280 DH / 6 = 390 DH / Gold 10 = 600 DH",
  topBar: `Pack ${HERO_PACK.qty} châles : ${HERO_PACK.price} DH · Livraison offerte`,
  banner: {
    subline: "Paiement à la livraison partout au Maroc",
    // The Gold Pack leads with its per-châle price (600/10 = 60) — a small number sells
    // the big pack better than the big total. No footnote about extra-item prices: the
    // cart does that steering; the banner stays three clean numbers.
    chips: [
      {
        value: HERO_PACK.price,
        unit: "DH",
        label: `${HERO_PACK.qty} châles · livraison offerte`,
        highlight: true,
        featured: true,
        badge: "Offre du moment",
      },
      ...PACKS.slice(1, -1).map((p) => ({
        value: p.price,
        unit: "DH",
        label: `${p.qty} châles · livraison offerte`,
      })),
      {
        value: TOP_PACK.price / TOP_PACK.qty,
        unit: "DH / châle",
        label: `${TOP_PACK.qty} châles · livraison offerte`,
        tone: "red" as const,
        highlight: true,
        badge: TOP_PACK.name,
      },
    ],
    footnote: "Plus tu en prends, moins tu paies",
  },
  cart: {
    milestones: PACKS.map((p) => ({
      qty: p.qty,
      label: p.name ? `${p.name} ${p.price} DH` : `${p.price} DH`,
    })),
    statusFor,
    offerBarFor,
  },
  resolve: (items) => {
    const qty = itemCountOf(items)
    const listTotal = Math.round(listTotalOf(items) * 100) / 100
    const packPrice = packPriceFor(qty)

    if (packPrice === null) {
      return { total: listTotal, freeShipping: false, savings: 0, appliedLabel: null }
    }

    const total = Math.min(packPrice, listTotal)
    const savings = Math.max(0, Math.round((listTotal - total) * 100) / 100)
    const reached = packReached(qty)!
    const appliedLabel =
      reached.name && qty >= reached.qty ? `${reached.name} ${qty} châles` : `Pack ${qty} châles`
    return { total, freeShipping: true, savings, appliedLabel }
  },
}
