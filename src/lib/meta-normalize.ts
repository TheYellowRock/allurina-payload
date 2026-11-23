/**
 * Meta-required field normalization only — no hashing here, and this file is safe to
 * import from both server and client code. Two very different consumers depend on it
 * producing identical output for the same input, or their match rates silently diverge:
 * - `src/lib/meta-hash.ts` (server-only) — hashes AFTER normalizing, for the Conversions API.
 * - `src/lib/meta-advanced-matching.ts` (browser-only) — hands these PLAIN normalized
 *   values to `fbq('init', ...)`; the Pixel script hashes them itself. Never hash a value
 *   before passing it there — pre-hashed input gets hashed a second time and silently
 *   breaks matching.
 */

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

/**
 * Morocco-only: digits, country code, no `+`, no leading 0 (0612345678 -> 212612345678).
 * Strips a leading 0 both before AND after removing the "212" prefix — "+212 06…" has one
 * on each side of it, and dropping only the first used to leave a stray 0 after "212".
 */
export function normalizePhone(phone: string): string {
  let digits = phone.replace(/\D/g, "").replace(/^0+/, "")
  if (digits.startsWith("212")) digits = digits.slice(3).replace(/^0+/, "")
  return `212${digits}`
}

export function normalizeName(name: string): string {
  return name.trim().toLowerCase()
}

/** Meta's `ct` format: lowercase, spaces removed (not just trimmed). */
export function normalizeCity(city: string): string {
  return city.trim().toLowerCase().replace(/\s+/g, "")
}

/**
 * Stable first-party `external_id` for Meta. Every COD checkout collects a phone number,
 * but most customers give no email, so an email-keyed client id left `external_id` empty
 * on most Purchases. The same value must go to both the Pixel (advanced matching) and the
 * Conversions API so the two events dedupe and match as one person.
 */
export function buildExternalId(phone: string): string | undefined {
  const digits = normalizePhone(phone)
  return digits.length > 3 ? `ph_${digits}` : undefined
}
