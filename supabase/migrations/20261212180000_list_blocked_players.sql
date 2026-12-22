-- A block with no way back: who a player has blocked, and the way to read it.
--
-- block_player has a twin, unblock_player, and the game never called it,
-- because nothing could tell the client who was blocked. player_blocks has a
-- SELECT policy for its blocker and no grant behind it (20261110140000 revokes
-- every privilege on the table from the client roles, so that all access goes
-- through the functions), which leaves a player unable to read their own rows.
-- The Friends panel had no list to hang an Unblock button on, so a block, once
-- made, was a one-way door, and one tap next to Stand up was enough to make it.
--
-- list_blocked_players is the read. It answers the caller's own blocks, newest
-- first, and nothing else:
--   * Only the rows where the caller is the blocker. The rows where the caller
--     is the one blocked would tell a player who blocked them, which no door
--     of the game does (follow_player answers a block as it answers a dead
--     code, a request answers 'no'). A player who was blocked reads an empty
--     list, exactly as one who blocked nobody does, and blocking someone puts
--     nothing in that someone's list.
--   * The name is ladder_display_name(blocked), the one list_friends and
--     list_friend_requests print: the name the player plays under, never a
--     Discord or X handle they linked, and 'Player_' with eight characters of
--     the id for an account that has no name yet.
--   * The id is the one unblock_player takes. It is the blocker's own knowledge
--     (they chose to block that account), so returning it tells them nothing
--     they did not have.
--   * At most 200 rows. block_player is paced at ten a day, so a longer list is
--     twenty days of blocking. The older blocks past the 200th stay in force
--     and come into the list as newer ones are lifted. Ties on the time (two
--     blocks in one transaction) are ordered by id, so the answer is stable.
--
-- unblock_player is not touched: it deletes the block and nothing else, and
-- the friendship and the follows that block_player ended do not come back. The
-- screen says so.
--
-- A new function and nothing more: no table, policy or grant on a table
-- changes, no row is written, and the read is a range of player_blocks'
-- primary key (blocker leads it), not a scan. It deletes and rewrites nothing,
-- so it is safe in any order with the client: a client that calls it before
-- this is applied reads the missing function as 'no list' and the panel looks
-- as it did; a client from before it never calls it. Idempotent.

CREATE OR REPLACE FUNCTION public.list_blocked_players()
RETURNS TABLE (
  user_id UUID,
  username TEXT,
  blocked_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  RETURN QUERY
  SELECT
    b.blocked,
    public.ladder_display_name(b.blocked),
    b.created_at
  FROM public.player_blocks b
  WHERE b.blocker = v_uid
  ORDER BY b.created_at DESC, b.blocked
  LIMIT 200;
END;
$$;

-- A new function is born executable by anon through default privileges, and
-- REVOKE FROM PUBLIC does not take a direct grant away, so anon is named.
REVOKE ALL ON FUNCTION public.list_blocked_players() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_blocked_players() TO authenticated;
