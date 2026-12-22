-- A night's names are two short strings, whatever the log says.
--
-- replay_summary copied the log's own `names` into the list the Social Room
-- and Player Stats draw, as it came. The log is the player's: a save from the
-- edge function walks it, but a row written before that check, or by a build
-- that did not run it, can hold anything under that key, and a string where a
-- list is expected broke the feed for every follower of the owner (the page
-- joins the names, and a string has no join). Now it answers a list of at
-- most two strings, none longer than 24 characters (the longest a name can be
-- on the bar), and an empty list when the log has none.
--
-- A well-formed row reads back exactly as before.
--
-- Idempotent. Function body only.

CREATE OR REPLACE FUNCTION public.replay_summary(p_row public.match_replays)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'id', p_row.id,
    'kind', p_row.kind,
    'privacy', p_row.privacy,
    'starred', p_row.starred,
    'names', CASE
      WHEN pg_catalog.jsonb_typeof(p_row.log->'names') = 'array' THEN COALESCE((
        SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(pg_catalog.left(n.name, 24)) ORDER BY n.ord)
        FROM (
          SELECT e.value #>> '{}' AS name, e.ord
          FROM pg_catalog.jsonb_array_elements(p_row.log->'names') WITH ORDINALITY AS e(value, ord)
          WHERE pg_catalog.jsonb_typeof(e.value) = 'string'
          ORDER BY e.ord
          LIMIT 2
        ) n
      ), '[]'::jsonb)
      ELSE '[]'::jsonb
    END,
    'created_at', p_row.created_at
  );
$$;

REVOKE ALL ON FUNCTION public.replay_summary(public.match_replays) FROM PUBLIC, anon, authenticated;
