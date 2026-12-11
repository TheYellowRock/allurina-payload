import assert from "node:assert/strict"

// node:test via getBuiltinModule: jiti's resolver doesn't know the "test"
// builtin, and this API (Node 22.3+) bypasses module resolution entirely.
const { test } = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule("node:test") as typeof import("node:test")

import { packPriceFor, packs202612 } from "../definitions/packs-2026-12"

const CATALOG_PRICE = 85

function cartOf(quantity: number) {
  return [{ price: CATALOG_PRICE, quantity }]
}

test("pack totals at catalog price 85 DH", () => {
  const expected: Array<[qty: number, total: number, freeShipping: boolean]> = [
    [1, 85, false],
    [3, 255, false],
    [4, 280, true],
    [5, 350, true],
    [6, 390, true],
    [7, 455, true],
    [9, 585, true],
    [10, 600, true],
    [11, 660, true],
  ]
  for (const [qty, total, freeShipping] of expected) {
    const r = packs202612.resolve(cartOf(qty))
    assert.equal(r.total, total, `total for ${qty} items`)
    assert.equal(r.freeShipping, freeShipping, `freeShipping for ${qty} items`)
    assert.equal(r.savings, Math.max(0, qty * CATALOG_PRICE - total), `savings for ${qty} items`)
  }
})

test("below the first pack nothing applies", () => {
  const r = packs202612.resolve(cartOf(2))
  assert.equal(r.appliedLabel, null)
  assert.equal(r.savings, 0)
})

test("Gold Pack label from 10 items", () => {
  assert.equal(packs202612.resolve(cartOf(10)).appliedLabel, "Gold Pack 10 châles")
  assert.equal(packs202612.resolve(cartOf(4)).appliedLabel, "Pack 4 châles")
})

test("safety net: pack price never exceeds the catalog sum", () => {
  // 4 cheap items: catalog sum 4 × 60 = 240 < pack 280 → charge 240, delivery stays offered.
  const r = packs202612.resolve([{ price: 60, quantity: 4 }])
  assert.equal(r.total, 240)
  assert.equal(r.freeShipping, true)
  assert.equal(r.savings, 0)
})

test("packPriceFor steps", () => {
  assert.equal(packPriceFor(3), null)
  assert.equal(packPriceFor(8), 520)
  assert.equal(packPriceFor(12), 720)
})
