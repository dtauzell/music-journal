const passwordIterations = 100_000

const fromBase64Url = (s: string) => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0))

async function derivePassword(password: string, salt: Uint8Array, pepper: string) {
  const pepperKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const peppered = new Uint8Array(await crypto.subtle.sign('HMAC', pepperKey, new TextEncoder().encode(password)))
  const key = await crypto.subtle.importKey('raw', peppered, 'PBKDF2', false, ['deriveBits'])
  peppered.fill(0)
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: passwordIterations }, key, 256))
}

function equalBytes(a: Uint8Array, b: Uint8Array) {
  let diff = a.length ^ b.length
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] || 0) ^ (b[i] || 0)
  return diff === 0
}

export async function verifyPassword(password: string, stored: string, pepper: string) {
  let salt = new Uint8Array(16), expected = new Uint8Array(32), valid = false
  try {
    const [scheme, count, saltText, digestText, ...rest] = stored.split('$')
    if (scheme === 'pbkdf2-sha256' && count === String(passwordIterations) && saltText && digestText && !rest.length) {
      const parsedSalt = fromBase64Url(saltText), parsedDigest = fromBase64Url(digestText)
      if (parsedSalt.length === 16 && parsedDigest.length === 32) {
        salt = parsedSalt
        expected = parsedDigest
        valid = true
      }
    }
  } catch { /* Malformed/legacy hashes still pay the normal derivation cost. */ }
  const actual = await derivePassword(password, salt, pepper), matches = equalBytes(actual, expected)
  actual.fill(0)
  expected.fill(0)
  return valid && matches
}
