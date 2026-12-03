import type { VercelRequest, VercelResponse } from '@vercel/node';
import { validateRequest } from './_lib/auth';
import { supabaseAdmin } from './_lib/supabaseAdmin';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const user = await validateRequest(req.headers.authorization);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    if (user.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    const members = [];
    const pageSize = 300;
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await supabaseAdmin.from('business_therapy_family')
        .select('wp_user_id,full_name,email,crm_lead_id,access_verified_at')
        .order('wp_user_id').range(offset, offset + pageSize - 1);
      if (error || !data) return res.status(500).json({ error: 'Cannot load family members' });
      members.push(...data.map(({ wp_user_id, full_name, email, crm_lead_id, access_verified_at }) => ({
        id: wp_user_id, name: full_name, email, linkedInCrm: Boolean(crm_lead_id), verifiedAt: access_verified_at,
      })));
      if (data.length < pageSize) break;
    }
    return res.status(200).json({ members });
  } catch {
    return res.status(500).json({ error: 'Cannot load family members' });
  }
}
