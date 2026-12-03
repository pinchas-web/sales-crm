CREATE TABLE IF NOT EXISTS public.business_therapy_family (
  wp_user_id bigint PRIMARY KEY CHECK (wp_user_id > 0),
  full_name text,
  email text NOT NULL UNIQUE CHECK (email = lower(btrim(email)) AND position('@' in email) > 1),
  crm_lead_id text REFERENCES public.leads(id) ON DELETE SET NULL,
  access_verified_at timestamptz NOT NULL
);
ALTER TABLE public.business_therapy_family ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.business_therapy_family FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.business_therapy_family TO service_role;
