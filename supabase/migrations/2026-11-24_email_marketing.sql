-- ════════════════════════════════════════════════════════════════════════════
-- דיוור במייל (שלב 1): טבלאות לדיוורים, לנמענים, לרשימת תפוצה מיובאת ולרשימת הסרה
-- הרץ פעם אחת: Supabase Dashboard → SQL Editor → New Query → הדבק → Run
--
-- בטוח להריץ שוב: כל פעולה בודקת קודם את המצב הקיים.
-- לא נוגע באף טבלה קיימת.
-- ════════════════════════════════════════════════════════════════════════════


-- ─── 1. רשימת הסרה ──────────────────────────────────────────────────────────
-- מי שביקש להסיר, שהמייל שלו חזר (כתובת לא קיימת) או שסימן ספאם.
-- כתובת שמופיעה כאן לא תקבל אף דיוור, מאף רשימה.
CREATE TABLE IF NOT EXISTS public.email_suppressions (
  email       text        PRIMARY KEY,               -- תמיד באותיות קטנות
  reason      text        NOT NULL CHECK (reason IN ('unsubscribed', 'bounced', 'complained', 'manual')),
  detail      text        NOT NULL DEFAULT '',
  campaign_id uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);


-- ─── 2. רשימת תפוצה מיובאת ──────────────────────────────────────────────────
-- אנשים שאינם לידים ב-CRM (למשל הרשימה הגדולה). consent = מאיפה הגיעה ההסכמה.
CREATE TABLE IF NOT EXISTS public.email_subscribers (
  email       text        PRIMARY KEY,               -- תמיד באותיות קטנות
  name        text        NOT NULL DEFAULT '',
  consent     text        NOT NULL DEFAULT '',
  list_name   text        NOT NULL DEFAULT '',
  created_by  text        NOT NULL DEFAULT '',       -- crm_user_id
  created_at  timestamptz NOT NULL DEFAULT now()
);


-- ─── 3. דיוורים ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.email_campaigns (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text        NOT NULL DEFAULT '',
  subject     text        NOT NULL DEFAULT '',
  preheader   text        NOT NULL DEFAULT '',
  body        text        NOT NULL DEFAULT '',
  audience    jsonb       NOT NULL DEFAULT '{}',
  status      text        NOT NULL DEFAULT 'draft'
              CHECK (status IN ('draft', 'sending', 'paused', 'sent')),
  total       int         NOT NULL DEFAULT 0,
  created_by  text        NOT NULL DEFAULT '',       -- crm_user_id
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  started_at  timestamptz,
  finished_at timestamptz
);


-- ─── 4. נמענים של כל דיוור (שורה לכל מייל שנשלח) ───────────────────────────
CREATE TABLE IF NOT EXISTS public.email_sends (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id     uuid        NOT NULL REFERENCES public.email_campaigns(id) ON DELETE CASCADE,
  email           text        NOT NULL,
  name            text        NOT NULL DEFAULT '',
  lead_id         text,
  status          text        NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'uncertain')),
  message_id      text,
  error           text,
  claimed_at      timestamptz,
  sent_at         timestamptz,
  delivered_at    timestamptz,
  opened_at       timestamptz,
  clicked_at      timestamptz,
  bounced_at      timestamptz,
  complained_at   timestamptz,
  unsubscribed_at timestamptz,
  UNIQUE (campaign_id, email)
);

CREATE INDEX IF NOT EXISTS email_sends_campaign_status_idx ON public.email_sends (campaign_id, status);
CREATE INDEX IF NOT EXISTS email_sends_message_id_idx      ON public.email_sends (message_id);


-- ─── 5. הגנת שורות (RLS) ────────────────────────────────────────────────────
-- כמו בשאר הטבלאות: גישה רק דרך השרת (service role). המפתח הציבורי לא רואה כלום.
ALTER TABLE public.email_suppressions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_subscribers  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_campaigns    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_sends        ENABLE ROW LEVEL SECURITY;
