-- HOLD: every live save is still from a client that grants rewards on the
-- device. Tightening the allowance for a save that lacks appliedRewardKeys
-- would refuse honest older tabs. Flip reward_client_strict to true only
-- after those saves have been idle, then apply this file with --include-held.

CREATE TABLE IF NOT EXISTS public.reward_client_gate (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  strict BOOLEAN NOT NULL DEFAULT FALSE
);

INSERT INTO public.reward_client_gate (id, strict)
VALUES (TRUE, FALSE)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.reward_client_gate ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reward_client_gate FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.reward_client_strict()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE((SELECT strict FROM public.reward_client_gate WHERE id), false);
$$;

ALTER FUNCTION public.reward_client_strict() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reward_client_strict() FROM PUBLIC, anon, authenticated;
