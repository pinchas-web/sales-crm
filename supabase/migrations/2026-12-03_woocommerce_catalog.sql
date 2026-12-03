CREATE TABLE IF NOT EXISTS public.woo_crm_connector (
  id integer PRIMARY KEY CHECK (id = 1),
  credential text,
  pending_hash text,
  pending_until timestamptz,
  snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  refreshed_at timestamptz
);
ALTER TABLE public.woo_crm_connector ADD COLUMN IF NOT EXISTS legacy_links jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.woo_crm_connector ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.woo_crm_connector FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.woo_crm_connector TO service_role;
INSERT INTO public.woo_crm_connector (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
