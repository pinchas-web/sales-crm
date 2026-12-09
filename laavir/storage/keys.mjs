// מחשב את מפתחות הגישה מ-AUTH_JWT_SECRET ומדפיס אותם כפקודות export לשורת ההפעלה בלבד (לא ליומן).
import { createHmac } from 'node:crypto';

const secret = process.env.AUTH_JWT_SECRET || '';
if (secret.length < 32) { console.error('AUTH_JWT_SECRET missing'); process.exit(1); }
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const sign = (payload) => {
  const head = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}`;
  return `${head}.${createHmac('sha256', secret).update(head).digest('base64url')}`;
};
const iat = 1735689600;
const exp = iat + 20 * 365 * 24 * 3600;
process.stdout.write(`export ANON_KEY='${sign({ role: 'anon', iss: 'supabase', iat, exp })}'\n`);
process.stdout.write(`export SERVICE_KEY='${sign({ role: 'service_role', iss: 'supabase', iat, exp })}'\n`);
