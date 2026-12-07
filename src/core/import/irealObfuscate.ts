/**
 * Reversible obfuscation used by iReal Pro's `irealb://` URL scheme.
 * Direct isomorphic TypeScript port (runs identically in browser, Node, macOS, Windows, Android, iOS).
 */
export const IREAL_OBFUSCATION_MAGIC = '1r34LbKcu7';

function reverseStr(s: string): string {
  return s.split('').reverse().join('');
}

/**
 * Symmetric byte-shuffle applied to each leading 50-character segment.
 * Applying `hussle` twice restores the original string.
 */
export function hussleIreal(input: string): string {
  let remaining = input;
  let result = '';
  while (remaining.length > 50) {
    const segment = remaining.slice(0, 50);
    remaining = remaining.slice(50);
    if (remaining.length < 2) {
      result += segment;
      continue;
    }
    result +=
      reverseStr(segment.slice(45, 50)) +
      segment.slice(5, 10) +
      reverseStr(segment.slice(26, 40)) +
      segment.slice(24, 26) +
      reverseStr(segment.slice(10, 24)) +
      segment.slice(40, 45) +
      reverseStr(segment.slice(0, 5));
  }
  return result + remaining;
}

/**
 * Encodes a plain iReal Pro progression into an obfuscated `irealb://` payload.
 */
export function obfuscateIrealProgression(plain: string): string {
  let t = plain;
  t = t.replaceAll('   ', 'XyQ');
  t = t.replaceAll(' |', 'LZ');
  t = t.replaceAll('| x', 'Kcl');
  t = hussleIreal(t);
  return IREAL_OBFUSCATION_MAGIC + t;
}

/**
 * Decodes an obfuscated `irealb://` progression payload back into plain iReal Pro tokens.
 */
export function deobfuscateIrealProgression(payload: string): string {
  let t = payload;
  if (t.startsWith(IREAL_OBFUSCATION_MAGIC)) {
    t = t.slice(IREAL_OBFUSCATION_MAGIC.length);
  }
  t = hussleIreal(t);
  t = t.replaceAll('XyQ', '   ');
  t = t.replaceAll('LZ', ' |');
  t = t.replaceAll('Kcl', '| x');
  return t;
}
