-- Performance advisor, the three findings still open after
-- 20261114120000_rls_initplan_fk_indexes.sql.
--
-- That pass wrapped every other policy and indexed every other foreign
-- key, and left the money tables alone on purpose. Nothing after it adds
-- a policy or a foreign key (party doors, the atomic rate limit, the
-- pack-spend races). Read against the migrations, the remainder is:
--
-- 1. auth_rls_initplan. purchases_select_own and user_gems_select_own are
--    still `USING (auth.uid() = user_id)`. A bare auth.uid() is planned
--    per row; (SELECT auth.uid()) is an InitPlan, once per statement.
--    Drop and recreate each policy. Same name, FOR SELECT, the default
--    PUBLIC role, permissive (the default), and the same predicate with
--    only the call wrapped. A SELECT policy has no WITH CHECK. No other
--    policy still calls auth.uid() or auth.jwt() directly. auth.role()
--    is not used by a live policy.
--
-- 2. unindexed_foreign_keys. purchases.user_id references auth.users and
--    leads no index. purchases_payment_intent_idx is a different column
--    and is not a covering index for this key. One plain btree. The table
--    is small, so CREATE INDEX takes a short lock and is allowed inside
--    this migration's transaction (CONCURRENTLY is not).
--
-- 3. multiple_permissive_policies. Every live policy was compared by
--    table, role and command. Each pair is unique. The two FOR ALL
--    policies (checkout_holds_service_role, rate_limits_service_role) are
--    the only policy on their table, so they do not overlap a second
--    permissive policy for the same role. PUBLIC on purchases, user_gems
--    and players does not sit beside a second policy for anon or
--    authenticated. There is no pair whose OR would be the same rule, so
--    nothing is merged.
--
-- Unused indexes are not dropped. This file replaces no function, so
-- search_path is untouched.
--
-- Idempotent and safe on rows already stored. DROP POLICY IF EXISTS and
-- then CREATE POLICY is the rewrite, because CREATE POLICY has no
-- IF NOT EXISTS; both statements run in the migration transaction, so
-- other sessions never see the gap. The index is CREATE INDEX IF NOT
-- EXISTS. No row is rewritten.

DROP POLICY IF EXISTS "purchases_select_own" ON public.purchases;
CREATE POLICY "purchases_select_own"
  ON public.purchases
  FOR SELECT
  USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "user_gems_select_own" ON public.user_gems;
CREATE POLICY "user_gems_select_own"
  ON public.user_gems
  FOR SELECT
  USING ((SELECT auth.uid()) = user_id);

CREATE INDEX IF NOT EXISTS purchases_user_id_fk_idx
  ON public.purchases (user_id);
