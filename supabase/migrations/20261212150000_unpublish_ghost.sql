-- Taking a deck off the bar.
--
-- publish_ghost puts a player's deck where strangers and pals can fight it,
-- and nothing took it back: someone who tapped "Leave it on the bar" once
-- stayed fightable for good, and every fight against them moves their public
-- rating. This is the way out for the person who opted in.
--
-- It deletes the caller's own ghost_decks row, and with it the follows that
-- were made through that row's dare code, and nothing else:
--   * the dare code dies with the row (a new publish mints a new one), so a
--     link already pasted into a chat stops answering;
--   * draw_ghost, open_challenge, the cup draw and the pals' lists all read
--     ghost_decks, so nobody can open a new fight against the deck;
--   * a ticket already open keeps the deck it was dealt (the ticket stores
--     its own copy), and report_ladder_result never reads ghost_decks, so a
--     fight begun before the deck came down still settles as before;
--   * the ladder row and its rating are untouched. They are the record of
--     fights that happened, and the weekly board still lists them;
--   * a follow made through that code dies with it. The follower's only
--     handle on a follow is the followee's code (list_follows reads it from
--     ghost_decks and the Drop button sends it to unfollow_player, which
--     resolves it through ghost_decks too), so once the row is gone the follow
--     could never be dropped again: it would sit in "Who you follow" with no
--     code, count against the follower's 40, and keep the followee's
--     friends-only and public replays reaching the follower's feed. Pals are
--     left alone: friendship writes a follow each way (social_befriend,
--     respond_friend) that has nothing to do with a dare, the replay checks
--     read it for a pal's replays, and unfriending leaves it by design. So
--     only followers who are not the caller's pals lose their follow, and the
--     follows the caller made themselves are not touched.
--
-- Part of DBAUTHZ-LADDER-1. How a reported result is trusted is a separate
-- decision and is not changed here.
--
-- No rate limit: a delete of the caller's own row cannot be turned against
-- anyone, publishing again is already limited by publish_ghost, and the
-- siblings that undo a social choice (unblock_player, remove_friend,
-- leave_gang) have none either. Answering ok with removed:false for a player
-- with nothing on the bar keeps the call safe to repeat, so a retry after a
-- dropped connection is not mistaken for a failure. The follows go in the
-- same transaction as the deck and only when a deck was taken down, so the
-- retry that finds nothing on the bar changes nothing.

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

  -- The follows made through the dead code (see the head of this file): every
  -- follower who is not a pal. Pals keep theirs. follows_followee_fk_idx
  -- covers the scan and friendships' primary key the probe.
  IF v_removed > 0 THEN
    DELETE FROM public.follows f
    WHERE f.followee = v_uid
      AND NOT EXISTS (
        SELECT 1 FROM public.friendships fr
        WHERE fr.user_low = LEAST(f.follower, v_uid)
          AND fr.user_high = GREATEST(f.follower, v_uid)
      );
  END IF;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'removed', v_removed > 0);
END;
$$;

REVOKE ALL ON FUNCTION public.unpublish_ghost() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unpublish_ghost() TO authenticated;
