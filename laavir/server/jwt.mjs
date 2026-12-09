// מפתחות הגישה (anon / service_role) נגזרים מהסוד JWT_SECRET, באותה צורה כמו ב-Supabase.
// הסוד עצמו נשמר רק בהגדרות של לאוויר. כאן מחשבים ממנו את המפתחות בזמן ההפעלה, ולא מדפיסים אותם.
import { createHmac } from 'node:crypto';

const b64url = (input) => Buffer.from(input).toString('base64url');

export function signJwt(payload, secret) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

export function supabaseKeys(secret) {
  if (!secret || secret.length < 32) throw new Error('JWT_SECRET is missing or too short');
  const iat = 1735689600; // 2025-01-01, קבוע כדי שהמפתח יהיה זהה בכל הפעלה
  const exp = iat + 20 * 365 * 24 * 3600;
  return {
    anon: signJwt({ role: 'anon', iss: 'supabase', iat, exp }, secret),
    service: signJwt({ role: 'service_role', iss: 'supabase', iat, exp }, secret),
  };
}
