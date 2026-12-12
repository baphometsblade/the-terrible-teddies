-- A Pub Brawl match with a seat missing can never end.
--
-- pvp_players.user_id is ON DELETE CASCADE, so an account that goes (the
-- player's own delete_my_account, a removal in the dashboard, a cleanup script)
-- takes its seat out of every match it was in and leaves the match itself
-- behind, 'active', with one player or none. Nothing finished it:
--   * every commit on it builds a view row for both seats, so the survivor's
--     moves, forfeit and timeout all threw;
--   * pvp_busy kept the survivor out of the queue and out of every invite;
--   * pvp_due hands the oldest deadline first, so the clock's sweep met it
--     before any healthy match and stopped there.
-- One throwaway account paired with a stranger could do that to the stranger
-- at will.
--
-- pvp_close_orphans finishes every active match that has fewer than two
-- players. The player who is left wins it as a forfeit (the engine's own
-- forfeit: phase over, no turn, the other seat the winner), and a match
-- nobody is left in is closed as abandoned. Neither is settled: there is no
-- rival left to take rating from, so no ladder points move, no slip is
-- written and no replay is saved. pvp_matches.result stays empty, which is
-- what a settle that never ran looks like everywhere that reads it.
--
-- The survivor learns of it on their next sync, which reads the stored state.
-- Their pvp_views row is not rewritten: it holds the opponent's name, and the
-- client stops reading a view once it says over.
--
-- Callers: delete_my_account (next migration), the pvp-timeout sweep once a
-- minute, so an account removed any other way is covered, and the one-off
-- repair at the bottom of this file for matches already stranded.
-- The sweep takes rows with SKIP LOCKED, in id order: a match another
-- transaction is writing is left for the next sweep, and two sweeps (or a
-- deletion and the clock) never wait on each other.
--
-- Idempotent. Safe on a populated database: it looks only at active matches
-- (a partial index covers them) and writes only the ones it closes.

CREATE OR REPLACE FUNCTION public.pvp_close_orphans()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row    RECORD;
  v_closed INTEGER := 0;
BEGIN
  FOR v_row IN
    SELECT
      m.id,
      (SELECT pg_catalog.min(pl.seat) FROM public.pvp_players pl WHERE pl.match_id = m.id) AS keeper
    FROM public.pvp_matches m
    WHERE m.status = 'active'
      AND (SELECT pg_catalog.count(*) FROM public.pvp_players pl WHERE pl.match_id = m.id) < 2
    ORDER BY m.id
    FOR UPDATE OF m SKIP LOCKED
  LOOP
    UPDATE public.pvp_matches
    SET status = 'finished',
        finished_at = pg_catalog.now(),
        deadline = NULL,
        winner_seat = v_row.keeper,
        finish_reason = CASE WHEN v_row.keeper IS NULL THEN 'abandoned' ELSE 'forfeit' END,
        state = CASE
          WHEN v_row.keeper IS NULL THEN state
          ELSE pg_catalog.jsonb_set(
            pg_catalog.jsonb_set(
              pg_catalog.jsonb_set(
                pg_catalog.jsonb_set(state, '{phase}', '"over"'::jsonb),
                '{turn}', 'null'::jsonb),
              '{winner}', pg_catalog.to_jsonb(v_row.keeper)),
            '{reason}', '"forfeit"'::jsonb)
        END
    WHERE id = v_row.id;
    v_closed := v_closed + 1;
  END LOOP;
  RETURN v_closed;
END;
$$;

REVOKE ALL ON FUNCTION public.pvp_close_orphans() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pvp_close_orphans() TO service_role;

-- Matches already stranded by an account that has gone.
SELECT public.pvp_close_orphans();
