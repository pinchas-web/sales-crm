import type { VercelRequest, VercelResponse } from '@vercel/node';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ auth: vi.fn(), db: vi.fn() }));
vi.mock('../api/_lib/auth', () => ({ validateRequest: mock.auth }));
vi.mock('../api/_lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mock.db } }));
import { handleWoo } from '../api/_lib/woocommerce';

async function run(view: string, method = 'POST', body?: unknown) {
  const req = { method, headers: {}, body } as unknown as VercelRequest;
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn(), end: vi.fn() };
  await handleWoo(req, res as unknown as VercelResponse, view);
  return res;
}
beforeEach(() => { vi.clearAllMocks(); vi.stubEnv('WOO_CREDENTIAL_KEY', 'a'.repeat(64)); });
afterEach(() => vi.unstubAllEnvs());

describe('WooCommerce route protections', () => {
  it('does not allow anonymous or non-admin pairing and price edits', async () => {
    for (const v of ['woo-connect', 'woo-product']) {
      mock.auth.mockResolvedValue(null);
      expect((await run(v)).status).toHaveBeenCalledWith(401);
      mock.auth.mockResolvedValue({ role: 'office_manager' });
      expect((await run(v)).status).toHaveBeenCalledWith(403);
    }
    expect(mock.db).not.toHaveBeenCalled();
  });
  it('does not accept an invalid callback or insecure credential', async () => {
    expect((await run('woo-callback', 'GET')).status).toHaveBeenCalledWith(405);
    const res = await run('woo-callback', 'POST', { user_id: 'invalid', consumer_key: 'test' });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(mock.db).not.toHaveBeenCalled();
  });
  it('rejects malformed sale prices before reading a credential or touching the store', async () => {
    mock.auth.mockResolvedValue({ role: 'admin' });
    const res = await run('woo-product', 'POST', { id: 10, expected: 'version', name: 'one', regularPrice: '80', salePrice: '85' });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mock.db).not.toHaveBeenCalled();
  });
});
