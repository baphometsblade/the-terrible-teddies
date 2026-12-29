-- The account's marks ask what the game asks.
--
-- The Back Room moved its level rewards and plaques down (src/lib/levelTrack.js
-- and src/lib/plaques.js): the curve takes half as much XP again for every
-- level, so level 14 is about 775 wins and nothing above it is reachable. A
-- reward kept the mark it was first sold under (level_50, plaque_50) and only
-- its level moved. retention_earned still read the level out of the mark's
-- name, so it refused a reward the game had just paid: plaque_10 from level 7
-- to 9, level_15 at 9, level_20 and plaque_25 at 11, level_25 at 12, level_35
-- at 13, level_50 and plaque_50 at 14, the last four for good.
--
-- The player loses no coins (the save pays them and the refusal is silent), but
-- the account never records the mark, and the client asks once.
--
-- Three changes to retention_earned, and nothing else in it:
--   1. The level behind each mark is written out, in the client's numbers.
--      src/lib/retentionMarksSql.test.js holds them to LEVEL_TRACK, PLAQUES
--      and the marked story chapters.
--   2. Counted wins are also read from pack_wallet.wins. Closed tickets are
--      pruned after 30 days (private.prune_reward_tickets), so a player who
--      wins twelve fights over two months had fewer than twelve left to show.
--      Both books are the server's own.
--   3. The eleven cards every account starts with count toward "Take fifteen
--      home". They are in no pack ledger, so the first chapter's mark, and with
--      it the two that need that one, was refused until fifteen different cards
--      had come out of server-rolled packs, long after the game closed it.
--
-- A star still needs the whole set in the pack ledger, as 20261205210000 says.
-- Same signature, same owner, same grants. Pays nothing and moves no row, so it
-- is safe to run twice. It does not go back for marks refused before it: the
-- save that holds the claim is the player's own list, and nothing reads this one
-- but the account export and the story's own chain.

CREATE OR REPLACE FUNCTION public.retention_earned(p_uid UUID, p_mark TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_reward_wins   INTEGER;
  v_reward_fights INTEGER;
  v_wallet_wins   INTEGER;
  v_ladder_wins   INTEGER;
  v_ladder_fights INTEGER;
  v_pvp_wins      INTEGER;
  v_pvp_fights    INTEGER;
  v_wins          INTEGER;
  v_fights        INTEGER;
  v_cards         INTEGER;
  v_crew          INTEGER;
  v_level         INTEGER;
  v_damage        INTEGER;
  v_need_level    INTEGER;
  v_floor         INTEGER;
  v_rarity        TEXT;
  v_need          INTEGER;
  v_have          INTEGER;
  -- FRESH_START.cardIds: what every account owns before its first pack.
  v_starters      TEXT[] := ARRAY['1', '2', '3', '4', '5', '6', '30', '31', '40', '41', '42'];
BEGIN
  SELECT count(*) INTO v_reward_wins
  FROM public.reward_tickets
  WHERE user_id = p_uid AND won IS TRUE AND counted IS TRUE;
  SELECT count(*) INTO v_reward_fights
  FROM public.reward_tickets
  WHERE user_id = p_uid AND won IS NOT NULL;

  -- The tickets are pruned after 30 days. The wallet's count of them is not.
  SELECT COALESCE((SELECT w.wins FROM public.pack_wallet w WHERE w.user_id = p_uid), 0)
    INTO v_wallet_wins;
  v_reward_wins := GREATEST(v_reward_wins, v_wallet_wins);
  v_reward_fights := GREATEST(v_reward_fights, v_wallet_wins);

  SELECT count(*) INTO v_ladder_wins
  FROM public.ladder_matches
  WHERE challenger_id = p_uid AND status = 'reported' AND won IS TRUE;
  SELECT count(*) INTO v_ladder_fights
  FROM public.ladder_matches
  WHERE challenger_id = p_uid AND status = 'reported';

  SELECT count(*) INTO v_pvp_wins
  FROM public.pvp_matches m
  JOIN public.pvp_players pl ON pl.match_id = m.id AND pl.user_id = p_uid
  WHERE m.status = 'finished'
    AND m.winner_seat IS NOT NULL
    AND m.winner_seat = pl.seat
    AND COALESCE(m.result->>'ok', '') = 'true'
    AND COALESCE(m.result->>'skipped', '') <> 'true';
  SELECT count(*) INTO v_pvp_fights
  FROM public.pvp_matches m
  JOIN public.pvp_players pl ON pl.match_id = m.id AND pl.user_id = p_uid
  WHERE m.status = 'finished';

  v_wins := v_reward_wins + v_ladder_wins + v_pvp_wins;
  v_fights := v_reward_fights + v_ladder_fights + v_pvp_fights;

  SELECT count(*) INTO v_cards FROM public.pack_owned
  WHERE user_id = p_uid AND card_id <> ALL (v_starters);
  v_cards := v_cards + pg_catalog.cardinality(v_starters);
  SELECT count(*) INTO v_crew FROM public.pack_owned
  WHERE user_id = p_uid AND card_id LIKE 'ck-%';

  SELECT COALESCE(level, 1), COALESCE(total_damage_dealt, 0)
    INTO v_level, v_damage
  FROM public.players WHERE user_id = p_uid;
  IF NOT FOUND THEN
    v_level := 1;
    v_damage := 0;
  END IF;

  IF p_mark LIKE 'star\_%' ESCAPE '\' THEN
    v_rarity := pg_catalog.substring(p_mark, 6);
    SELECT count(*) INTO v_need FROM public.pack_catalog c
    WHERE c.rarity = v_rarity AND public.pack_card_in_pool(c.id);
    SELECT count(*) INTO v_have FROM public.pack_owned o
    JOIN public.pack_catalog c ON c.id = o.card_id
    WHERE o.user_id = p_uid AND c.rarity = v_rarity AND public.pack_card_in_pool(c.id);
    RETURN v_need > 0 AND v_have >= v_need;
  END IF;

  -- The mark is a name. The level is where the reward hangs now.
  v_need_level := CASE p_mark
    WHEN 'plaque_10' THEN 7
    WHEN 'plaque_25' THEN 11
    WHEN 'plaque_50' THEN 14
    WHEN 'level_2' THEN 2
    WHEN 'level_3' THEN 3
    WHEN 'level_5' THEN 5
    WHEN 'level_8' THEN 8
    WHEN 'level_10' THEN 10
    WHEN 'level_15' THEN 9
    WHEN 'level_20' THEN 11
    WHEN 'level_25' THEN 12
    WHEN 'level_35' THEN 13
    WHEN 'level_50' THEN 14
  END;
  IF v_need_level IS NOT NULL THEN
    v_floor := GREATEST(1, v_need_level / 5);
    RETURN v_level >= v_need_level AND v_fights >= v_floor;
  END IF;

  IF p_mark = 'story_first_round' THEN
    RETURN v_wins >= 1 AND v_fights >= 3 AND v_cards >= 15;
  END IF;
  IF p_mark = 'story_lock_in' THEN
    RETURN EXISTS (
      SELECT 1 FROM public.retention_marks
      WHERE user_id = p_uid AND mark = 'story_first_round'
    ) AND v_wins >= 8 AND v_level >= 5 AND v_fights >= 1 AND v_damage >= 200;
  END IF;
  IF p_mark = 'story_chucks_crew' THEN
    RETURN EXISTS (
      SELECT 1 FROM public.retention_marks
      WHERE user_id = p_uid AND mark = 'story_lock_in'
    ) AND v_crew >= 1 AND v_wins >= 12 AND v_level >= 8 AND v_fights >= 1;
  END IF;

  RETURN FALSE;
END;
$$;

-- claim_retention_mark is unchanged and still the only caller. CREATE OR
-- REPLACE keeps the owner and the grants; they are stated again so that a
-- database where somebody had widened them ends up right too.
ALTER FUNCTION public.retention_earned(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.retention_earned(UUID, TEXT) FROM PUBLIC, anon, authenticated;
