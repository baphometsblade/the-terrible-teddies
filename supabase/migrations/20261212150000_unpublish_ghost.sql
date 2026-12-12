-- Taking a deck off the bar.
--
-- publish_ghost puts a player's deck where strangers and pals can fight it,
-- and nothing took it back: someone who tapped "Leave it on the bar" once
-- stayed fightable for good, and every fight against them moves their public
-- rating. This is the way out for the person who opted in.
--
-- It deletes the caller's own ghost_decks row and nothing else:
--   * the dare code dies with the row (a new publish mints a new one), so a
--     link already pasted into a chat stops answering;
--   * draw_ghost, open_challenge, the cup draw and the pals' lists all read
--     ghost_decks, so nobody can open a new fight against the deck;
--   * a ticket already open keeps the deck it was dealt (the ticket stores
--     its own copy), and report_ladder_result never reads ghost_decks, so a
--     fight begun before the deck came down still settles as before;
--   * the ladder row and its rating are untouched. They are the record of
--     fights that happened, and the weekly board still lists them.
--
-- Part of DBAUTHZ-LADDER-1. How a reported result is trusted is a separate
-- decision and is not changed here.
--
-- No rate limit: a delete of the caller's own row cannot be turned against
-- anyone, publishing again is already limited by publish_ghost, and the
-- siblings that undo a social choice (unblock_player, remove_friend,
-- leave_gang) have none either. Answering ok with removed:false for a player
-- with nothing on the bar keeps the call safe to repeat, so a retry after a
-- dropped connection is not mistaken for a failure.

CREATE OR REPLACE FUNCTION public.unpublish_ghost()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_removed INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  DELETE FROM public.ghost_decks WHERE user_id = v_uid;
  GET DIAGNOSTICS v_removed = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'removed', v_removed > 0);
END;
$$;

REVOKE ALL ON FUNCTION public.unpublish_ghost() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unpublish_ghost() TO authenticated;
