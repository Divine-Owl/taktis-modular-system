export type PhoneResult = { ok: true; value: string } | { ok: false; reason: 'empty' | 'invalid' };

const ALLOWED = /^[+0-9()\s.\-]+$/;

export function normalizePhone(raw: string): PhoneResult {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: false, reason: 'empty' };
  if (!ALLOWED.test(trimmed)) return { ok: false, reason: 'invalid' };

  let digits = trimmed.replace(/[^0-9]/g, '');
  if (digits.startsWith('62')) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.startsWith('8') === false && digits.startsWith('1') === false) {
    return { ok: false, reason: 'invalid' };
  }
  if (digits.length < 8 || digits.length > 13) return { ok: false, reason: 'invalid' };
  return { ok: true, value: `+62${digits}` };
}

export function normalizePhoneOrThrow(raw: string): string {
  const result = normalizePhone(raw);
  if (!result.ok) throw new Error(`invalid phone (${result.reason}): ${raw}`);
  return result.value;
}
