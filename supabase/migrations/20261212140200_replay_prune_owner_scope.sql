-- replay_put pruned one player's tapes by ranking everyone's.
--
-- replay_prune(p_owner) built the ordinary-tape ranking for the whole table
-- and only then narrowed the delete to p_owner, so every save paid for a scan
-- and a window sort over every ordinary row in the game (100,000 rows: tens of
-- milliseconds a save, and growing with the table). The sweep that passes NULL
-- needs the whole ranking. A save does not.
--
-- With a player given, this ranks only that player's tapes (as owner or as the
-- one who sat across), and for each one past their fiftieth asks whether the
-- other player still has it in their own fifty. That is the same rule as the
-- sweep: a tape goes when it is outside the last 50 of everyone in it. The
-- ranking breaks a tie on created_at by id, so a burst written in one
-- transaction keeps a stable fifty instead of an arbitrary one.
--
-- Not changed: what the sweep deletes, who may call this (service_role only),
-- and that starred and shared tapes are never ordinary.
--
-- Idempotent. Function body only. Safe on a live database.

CREATE OR REPLACE FUNCTION public.replay_prune(p_owner UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_n INTEGER;
BEGIN
  IF p_owner IS NULL THEN
    WITH ordinary AS (
      SELECT id, owner_id, opponent_id, created_at
      FROM public.match_replays
      WHERE starred = FALSE AND share_code IS NULL
    ),
    sides AS (
      SELECT id, owner_id AS player, created_at FROM ordinary
      UNION ALL
      SELECT id, opponent_id AS player, created_at FROM ordinary
      WHERE opponent_id IS NOT NULL
    ),
    ranked AS (
      SELECT id, player,
        pg_catalog.row_number() OVER (PARTITION BY player ORDER BY created_at DESC) AS n
      FROM sides
    ),
    doomed AS (
      DELETE FROM public.match_replays r
      WHERE r.starred = FALSE
        AND r.share_code IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM ranked k WHERE k.id = r.id AND k.n <= 50
        )
      RETURNING r.id
    )
    SELECT pg_catalog.count(*) INTO v_n FROM doomed;
    RETURN COALESCE(v_n, 0);
  END IF;

  -- The ids are found first and handed to the DELETE as an array, so the
  -- delete is a handful of primary-key probes. Written as a join against the
  -- ranking, the planner hashed a scan of the whole table to do the same.
  WITH mine AS (
    SELECT m.id,
      CASE WHEN m.owner_id = p_owner THEN m.opponent_id ELSE m.owner_id END AS other,
      pg_catalog.row_number() OVER (ORDER BY m.created_at DESC, m.id) AS n
    FROM public.match_replays m
    WHERE m.starred = FALSE
      AND m.share_code IS NULL
      AND (m.owner_id = p_owner OR m.opponent_id = p_owner)
  ),
  doomed AS (
    DELETE FROM public.match_replays r
    WHERE r.id = ANY (ARRAY(
        SELECT k.id
        FROM mine k
        WHERE k.n > 50
          AND NOT EXISTS (
            SELECT 1 FROM (
              SELECT t.id
              FROM public.match_replays t
              WHERE t.starred = FALSE
                AND t.share_code IS NULL
                AND (t.owner_id = k.other OR t.opponent_id = k.other)
              ORDER BY t.created_at DESC, t.id
              LIMIT 50
            ) top
            WHERE top.id = k.id
          )
      ))
      AND r.starred = FALSE
      AND r.share_code IS NULL
    RETURNING r.id
  )
  SELECT pg_catalog.count(*) INTO v_n FROM doomed;
  RETURN COALESCE(v_n, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.replay_prune(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replay_prune(UUID) TO service_role;
