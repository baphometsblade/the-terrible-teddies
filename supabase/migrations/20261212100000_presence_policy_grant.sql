-- Friends presence: let the signed-in role run what the Realtime policy calls.
--
-- social_presence_select (20261110140000_social_links.sql; created only where
-- Realtime already installed realtime.messages) is evaluated as `authenticated`,
-- and Postgres checks EXECUTE on every function a policy expression names at
-- the evaluating role's privileges. The policy calls public.social_uuid, which
-- that migration revoked from authenticated, so every join to a private
-- presence:<uid> topic, a player's own included, failed with "permission denied
-- for function social_uuid". The client only listens for SUBSCRIBED, so
-- nothing said so, and friends were never shown online.
--
-- social_uuid is a pure text-to-uuid cast: no table access, not SECURITY
-- DEFINER, an empty search_path. Granting it opens nothing. anon stays without
-- it, since the policy is TO authenticated.
--
-- Idempotent: a repeated GRANT or REVOKE changes nothing. One transaction.

REVOKE ALL ON FUNCTION public.social_uuid(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.social_uuid(TEXT) TO authenticated;
