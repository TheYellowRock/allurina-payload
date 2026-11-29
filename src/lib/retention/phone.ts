/**
 * Retention identity key = normalised Moroccan phone. Single canonical
 * implementation, re-exported so every retention module imports from here.
 * (NOT meta-normalize.ts — its normalizePhone has a known `+212 0X…` bug.)
 *
 * Imports are relative (not `@/…`) so jiti scripts and the node:test runner can
 * load these files — same convention as src/lib/leads/checkout-leads.ts.
 */
export { toMoroccanE164 } from "../phone/moroccan-e164"
