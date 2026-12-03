import type { VercelRequest, VercelResponse } from '@vercel/node';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  validateRequest: vi.fn(),
  from: vi.fn(),
  range: vi.fn(),
}));
vi.mock('../api/_lib/auth', () => ({ validateRequest: mock.validateRequest }));
vi.mock('../api/_lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mock.from } }));

import handler from '../api/state';

function check(method = 'GET') {
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  const req = { method, query: { view: 'family' }, headers: { authorization: 'Bearer test' } } as unknown as VercelRequest;
  return handler(req, res as unknown as VercelResponse).then(() => res);
}

beforeEach(() => {
  vi.clearAllMocks();
  mock.from.mockReturnValue({ select: () => ({ order: () => ({ range: mock.range }) }) });
  mock.range.mockResolvedValue({ data: [{ wp_user_id: 9, full_name: 'חבר לדוגמה', email: 'test@example.org', crm_lead_id: 'lead', access_verified_at: '2026-12-03T14:00:00Z' }], error: null });
});

describe('משפחת ביזנסתרפיה', () => {
  it('does not expose the directory without authentication', async () => {
    mock.validateRequest.mockResolvedValue(null);
    const res = await check();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(mock.from).not.toHaveBeenCalled();
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  });
  it('rejects every non-admin role and writes', async () => {
    for (const role of ['salesperson', 'secretary', 'office_manager', 'other']) {
      mock.validateRequest.mockResolvedValue({ role });
      expect((await check()).status).toHaveBeenCalledWith(403);
    }
    expect((await check('POST')).status).toHaveBeenCalledWith(405);
    expect(mock.from).not.toHaveBeenCalled();
  });
  it('only returns the necessary directory fields to admins', async () => {
    mock.validateRequest.mockResolvedValue({ role: 'admin' });
    const res = await check();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ members: [{ id: 9, name: 'חבר לדוגמה', email: 'test@example.org', linkedInCrm: true, verifiedAt: '2026-12-03T14:00:00Z' }] });
  });
});
