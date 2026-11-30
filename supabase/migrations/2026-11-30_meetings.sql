-- ════════════════════════════════════════════════════════════════════
-- פגישות בתוך ה-CRM
-- טבלה חדשה אחת (meetings) + עמודה אחת בטבלת הלקוחות (מצב תשלום על החבילה).
-- בטוח להריץ שוב. לא מוחק ולא משנה שום נתון קיים.
-- איך מריצים: Supabase ← SQL Editor ← New query ← מדביקים הכל ← Run.
-- ════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.meetings (
  id                     text        PRIMARY KEY,
  lead_id                text        NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  client_id              text        REFERENCES public.clients(id) ON DELETE SET NULL,
  product_id             text,
  date                   text        NOT NULL,              -- YYYY-MM-DD, שעון ישראל
  time                   text        NOT NULL DEFAULT '10:00', -- HH:MM, שעון ישראל
  duration_min           integer     NOT NULL DEFAULT 60,
  place                  text,
  link                   text,
  status                 text        NOT NULL DEFAULT 'scheduled'
                         CHECK (status IN ('scheduled', 'held', 'postponed', 'cancelled')),
  summary                text,
  homework               text,
  payment_status         text        CHECK (payment_status IS NULL OR payment_status IN ('', 'paid', 'waiting', 'cancelled')),
  assigned_to            text        NOT NULL DEFAULT '',
  follow_up_task_id      text,
  wa_reminder_sent_at    timestamptz,
  email_reminder_sent_at timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS meetings_lead_id_idx ON public.meetings(lead_id);
CREATE INDEX IF NOT EXISTS meetings_date_idx    ON public.meetings(date);

-- כמו כל שאר הטבלאות: גישה רק מהשרת (service role). בלי מדיניות = הדפדפן לא ניגש ישירות.
ALTER TABLE public.meetings ENABLE ROW LEVEL SECURITY;

-- מצב התשלום על חבילה (רכישה במסך הקליטה)
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS payment_status text;
