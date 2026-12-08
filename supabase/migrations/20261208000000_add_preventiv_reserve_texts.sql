-- ═══════════════════════════════════════════════════════════════════
-- PREVENTIV — editable "reserve your treatment / deposit" section texts
-- ═══════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.company_preventiv_texts (
  company_id UUID PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  -- Overrides keyed by language ("en" | "it" | "fr"), each a partial PreventivStrings
  -- object covering only the reserve/deposit fields. Missing keys fall back to defaults.
  overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.company_preventiv_texts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "sa_preventiv_texts_all" ON public.company_preventiv_texts FOR ALL
  USING (public.is_super_admin(auth.uid())) WITH CHECK (public.is_super_admin(auth.uid()));

CREATE POLICY "view_preventiv_texts" ON public.company_preventiv_texts FOR SELECT
  USING (company_id IN (SELECT company_id FROM public.user_roles WHERE user_id = auth.uid()));

CREATE POLICY "admin_upsert_preventiv_texts" ON public.company_preventiv_texts FOR INSERT
  WITH CHECK (company_id IN (SELECT company_id FROM public.user_roles WHERE user_id = auth.uid() AND role = 'company_admin'));

CREATE POLICY "admin_update_preventiv_texts" ON public.company_preventiv_texts FOR UPDATE
  USING (company_id IN (SELECT company_id FROM public.user_roles WHERE user_id = auth.uid() AND role = 'company_admin'));

CREATE OR REPLACE FUNCTION public.set_preventiv_texts_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_preventiv_texts_updated_at ON public.company_preventiv_texts;
CREATE TRIGGER trg_preventiv_texts_updated_at
  BEFORE UPDATE ON public.company_preventiv_texts
  FOR EACH ROW EXECUTE FUNCTION public.set_preventiv_texts_updated_at();
