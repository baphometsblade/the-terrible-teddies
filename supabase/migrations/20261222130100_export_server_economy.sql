-- The account export, with the server's own economy in it.
--
-- 20261215190000 and 20261215200000 gave the database a book of its own for
-- each account: the coins it pays (a daily, a morning and a night grant, the
-- fight formula, the Coin Doubler windows it has run), and the copy of the
-- save's amounts it keeps and corrects every upload against. Each table is
-- keyed to the account by a foreign key, so delete_my_account removes the rows
-- and the account file has to hold them, or the download promises less than
-- the deletion takes (scripts/check-migrations.sh fails on exactly that, and
-- did when these tables arrived).
--
-- The rules are the ones export_my_data was written under (20261212150300):
-- the caller's own record in full, never a secret or a capability, nobody
-- else's identity.
--
--   * coin_grant_state, timed_coin_grants: only the caller's own columns, so
--     each is the row less its owner and a column added later is exported
--     without anyone remembering to.
--   * coin_doubler_spans: its two times. The nonce is the client's idempotency
--     key for the call that made the window, so it is spelled out of the list
--     rather than left in.
--   * economy_wallet: the accepted amounts and when they were anchored. Its
--     integrity mark (a keyed digest the server checks on every upload) and
--     the offsets its clamp reads are bookkeeping that would only show a
--     forger where the line is.
--   * save_tamper_log is NOT exported, for the same reason: it is the house's
--     own record of the uploads it corrected and why. The player's save and
--     the amounts above are what the account holds; a log of what was noticed
--     is a guide to the next attempt. It is named as deliberately left out in
--     scripts/check-migrations.sh with this reason, so it is decided on.
--
-- The rewards section carries them (coin_grants, server_economy), so the
-- sections of the file, and the sentence above the Download button that names
-- them, do not change.
--
-- The function is 20261212150300's, whole, with those two entries added to
-- rewards and the left_out note extended; nothing else in it moves.

CREATE OR REPLACE FUNCTION public.export_my_data()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid       UUID := auth.uid();
  v_email     TEXT;
  v_player    JSONB;
  v_save      JSONB;
  v_gems      JSONB;
  v_purchases JSONB;
  v_account   JSONB;
  v_social    JSONB;
  v_ladder    JSONB;
  v_pvp       JSONB;
  v_replays   JSONB;
  v_alerts    JSONB;
  v_packs     JSONB;
  v_rewards   JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.check_rate_limit('data_export') THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = v_uid;

  SELECT pg_catalog.to_jsonb(p) - 'user_id' INTO v_player
  FROM public.players p
  WHERE p.user_id = v_uid;

  SELECT save INTO v_save FROM public.player_saves WHERE user_id = v_uid;

  SELECT pg_catalog.to_jsonb(g) - 'user_id' INTO v_gems
  FROM public.user_gems g
  WHERE g.user_id = v_uid;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'bundle_id', bundle_id,
    'gems_granted', gems_granted,
    'amount_paid', amount_paid,
    'status', status,
    'created_at', created_at
  ) ORDER BY created_at), '[]'::JSONB)
  INTO v_purchases
  FROM public.purchases
  WHERE user_id = v_uid;

  -- The account itself: when it was last seen, whether it is marked as staff,
  -- the cloud save's revision (the save is under "save") and any checkout
  -- still open, by bundle and time, without the session or the link.
  SELECT pg_catalog.jsonb_build_object(
    'last_seen', (SELECT a.seen_at FROM public.player_activity a WHERE a.user_id = v_uid),
    'staff_since', (SELECT s.created_at FROM public.admins s WHERE s.user_id = v_uid),
    'cloud_save', (
      SELECT pg_catalog.jsonb_build_object('rev', c.rev, 'updated_at', c.updated_at)
      FROM public.player_saves c WHERE c.user_id = v_uid
    ),
    'open_checkouts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'bundle_id', h.bundle_id,
        'started_at', h.created_at,
        'expires_at', h.expires_at
      ) ORDER BY h.created_at), '[]'::JSONB)
      FROM public.checkout_holds h WHERE h.user_id = v_uid
    )
  ) INTO v_account;

  -- Pals, requests, follows, blocks, reports, linked logins, invites,
  -- challenges, the gang, referrals. Other people by display name only.
  SELECT pg_catalog.jsonb_build_object(
    'friends', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'name', public.ladder_display_name(CASE WHEN f.user_low = v_uid THEN f.user_high ELSE f.user_low END),
        'since', f.created_at
      ) ORDER BY f.created_at), '[]'::JSONB)
      FROM public.friendships f
      WHERE f.user_low = v_uid OR f.user_high = v_uid
    ),
    'friend_requests', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'direction', CASE WHEN r.to_user = v_uid THEN 'received' ELSE 'sent' END,
        'name', public.ladder_display_name(CASE WHEN r.to_user = v_uid THEN r.from_user ELSE r.to_user END),
        'status', r.status,
        'at', r.created_at
      ) ORDER BY r.created_at), '[]'::JSONB)
      FROM public.friend_requests r
      WHERE r.to_user = v_uid
         OR (r.from_user = v_uid AND r.status IN ('pending', 'accepted'))
    ),
    'following', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'name', public.ladder_display_name(w.followee),
        'since', w.created_at
      ) ORDER BY w.created_at), '[]'::JSONB)
      FROM public.follows w WHERE w.follower = v_uid
    ),
    'followers', (SELECT pg_catalog.count(*) FROM public.follows w WHERE w.followee = v_uid),
    'blocked', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'name', public.ladder_display_name(b.blocked),
        'since', b.created_at
      ) ORDER BY b.created_at), '[]'::JSONB)
      FROM public.player_blocks b WHERE b.blocker = v_uid
    ),
    'reports_filed', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'name', public.ladder_display_name(x.target),
        'reason', x.reason,
        'day', x.day_key,
        'at', x.created_at
      ) ORDER BY x.created_at), '[]'::JSONB)
      FROM public.player_reports x WHERE x.reporter = v_uid
    ),
    'linked_logins', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'provider', l.provider,
        'display_name', l.display_name,
        'linked_at', l.linked_at
      ) ORDER BY l.linked_at), '[]'::JSONB)
      FROM public.linked_identities l WHERE l.user_id = v_uid
    ),
    'discord_servers', (SELECT pg_catalog.count(*) FROM public.discord_guilds g WHERE g.user_id = v_uid),
    'invites_made', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'created_at', i.created_at,
        'times_used', i.uses
      ) ORDER BY i.created_at), '[]'::JSONB)
      FROM public.friend_invites i WHERE i.inviter = v_uid
    ),
    'invites_taken', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'from', public.ladder_display_name(i.inviter),
        'at', t.created_at
      ) ORDER BY t.created_at), '[]'::JSONB)
      FROM public.friend_invite_redemptions t
      JOIN public.friend_invites i ON i.code = t.code
      WHERE t.redeemer = v_uid
    ),
    'challenges', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'direction', CASE WHEN c.challenger_id = v_uid THEN 'sent' ELSE 'received' END,
        'name', public.ladder_display_name(CASE WHEN c.challenger_id = v_uid THEN c.friend_id ELSE c.challenger_id END),
        'mode', c.mode,
        'status', c.status,
        'at', c.created_at
      ) ORDER BY c.created_at), '[]'::JSONB)
      FROM public.friend_challenges c
      WHERE c.challenger_id = v_uid OR c.friend_id = v_uid
    ),
    'gangs', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'name', n.name,
        'tag', n.tag,
        'founded_by_you', n.founder = v_uid,
        'joined_at', m.joined_at
      ) ORDER BY n.created_at), '[]'::JSONB)
      FROM public.gangs n
      LEFT JOIN public.gang_members m ON m.gang_id = n.id AND m.user_id = v_uid
      WHERE n.founder = v_uid OR m.user_id IS NOT NULL
    ),
    'referred_by', (
      SELECT pg_catalog.jsonb_build_object(
        'name', public.ladder_display_name(e.referrer),
        'season', e.season_id,
        'at', e.created_at
      )
      FROM public.referrals e WHERE e.referee = v_uid
    ),
    'referrals_made', (SELECT pg_catalog.count(*) FROM public.referrals e WHERE e.referrer = v_uid)
  ) INTO v_social;

  -- The ladder: the rating row, the deck on the bar (without its dare code),
  -- the fights the player started (without the deck they were dealt, which is
  -- the rival's) and the fights against the player's deck (without who). The
  -- rival is a name, the weekly cup entries a season and a time.
  SELECT pg_catalog.jsonb_build_object(
    'rating', (
      SELECT (pg_catalog.to_jsonb(l) - 'user_id' - 'rival_id' - 'referral_code')
        || pg_catalog.jsonb_build_object(
             'rival', CASE WHEN l.rival_id IS NULL THEN NULL ELSE public.ladder_display_name(l.rival_id) END
           )
      FROM public.ladder_players l WHERE l.user_id = v_uid
    ),
    'deck_on_the_bar', (
      SELECT pg_catalog.jsonb_build_object(
        'deck', g.deck,
        'label', g.label,
        'greeting', g.greeting,
        'published_at', g.updated_at
      )
      FROM public.ghost_decks g WHERE g.user_id = v_uid
    ),
    'fights', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'kind', m.kind,
        'against', m.rival_name,
        'deck_label', m.label,
        'your_rating', m.challenger_rating,
        'their_rating', m.ghost_rating,
        'season', m.season_id,
        'status', m.status,
        'won', m.won,
        'delta', m.delta,
        'opened_at', m.created_at,
        'reported_at', m.reported_at
      ) ORDER BY m.created_at), '[]'::JSONB)
      FROM public.ladder_matches m WHERE m.challenger_id = v_uid
    ),
    'fights_against_your_deck', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'kind', m.kind,
        'season', m.season_id,
        'status', m.status,
        'you_won', CASE WHEN m.won IS NULL THEN NULL ELSE NOT m.won END,
        'opened_at', m.created_at,
        'reported_at', m.reported_at
      ) ORDER BY m.created_at), '[]'::JSONB)
      FROM public.ladder_matches m WHERE m.ghost_id = v_uid
    ),
    'cup_entries', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'season', c.season_id,
        'entered_at', c.entered_at
      ) ORDER BY c.entered_at), '[]'::JSONB)
      FROM public.cup_entries c WHERE c.user_id = v_uid
    )
  ) INTO v_ladder;

  -- Live matches: the seats the player took with the result and the opponent's
  -- display name, the queue entry (without its claim token) and the invites
  -- they hosted (without the code that opens them).
  SELECT pg_catalog.jsonb_build_object(
    'matches', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'match_id', m.id,
        'kind', m.kind,
        'status', m.status,
        'seat', me.seat,
        'your_rating', me.rating,
        'against', (
          SELECT o.display_name FROM public.pvp_players o
          WHERE o.match_id = m.id AND o.user_id <> v_uid
          LIMIT 1
        ),
        'result', CASE
          WHEN m.winner_seat IS NULL THEN NULL
          WHEN m.winner_seat = me.seat THEN 'won'
          ELSE 'lost'
        END,
        'finish_reason', m.finish_reason,
        'started_at', m.created_at,
        'finished_at', m.finished_at
      ) ORDER BY m.created_at), '[]'::JSONB)
      FROM public.pvp_players me
      JOIN public.pvp_matches m ON m.id = me.match_id
      WHERE me.user_id = v_uid
    ),
    'queue', (
      SELECT pg_catalog.to_jsonb(q) - 'user_id' - 'claim_token'
      FROM public.pvp_queue q WHERE q.user_id = v_uid
    ),
    'invites_hosted', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
        (pg_catalog.to_jsonb(i) - 'code' - 'host_id' - 'match_id' - 'gang_id') ORDER BY i.created_at
      ), '[]'::JSONB)
      FROM public.pvp_invites i WHERE i.host_id = v_uid
    )
  ) INTO v_pvp;

  -- Replays the player owns, as a record that they exist: no move log (it
  -- holds the other side's play too) and no share code.
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'match_id', y.match_id,
    'kind', y.kind,
    'privacy', y.privacy,
    'starred', y.starred,
    'shared', y.share_code IS NOT NULL,
    'against', CASE WHEN y.opponent_id IS NULL THEN NULL ELSE public.ladder_display_name(y.opponent_id) END,
    'saved_at', y.created_at
  ) ORDER BY y.created_at), '[]'::JSONB)
  INTO v_replays
  FROM public.match_replays y
  WHERE y.owner_id = v_uid;

  -- Alerts and presence. A device is the service that holds it (the host of
  -- its endpoint), never the endpoint or its keys.
  SELECT pg_catalog.jsonb_build_object(
    'preferences', (
      SELECT pg_catalog.to_jsonb(n) - 'user_id'
      FROM public.notification_prefs n WHERE n.user_id = v_uid
    ),
    'devices', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'service', COALESCE(pg_catalog.substring(d.endpoint, '^https?://([^/:?#]+)'), 'unknown'),
        'added_at', d.created_at
      ) ORDER BY d.created_at), '[]'::JSONB)
      FROM public.push_subscriptions d WHERE d.user_id = v_uid
    ),
    'inbox', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'kind', b.kind,
        'title', b.title,
        'body', b.body,
        'at', b.created_at
      ) ORDER BY b.created_at), '[]'::JSONB)
      FROM public.push_inbox b WHERE b.user_id = v_uid
    ),
    'sent', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'kind', o.kind,
        'title', o.title,
        'body', o.body,
        'queued_at', o.created_at,
        'sent_at', o.sent_at
      ) ORDER BY o.created_at), '[]'::JSONB)
      FROM public.push_outbox o WHERE o.user_id = v_uid
    ),
    'presence', pg_catalog.jsonb_build_object(
      'appear_offline', (SELECT pp.appear_offline FROM public.presence_prefs pp WHERE pp.user_id = v_uid),
      'status', (SELECT pr.status FROM public.player_presence pr WHERE pr.user_id = v_uid),
      'status_at', (SELECT pr.updated_at FROM public.player_presence pr WHERE pr.user_id = v_uid),
      'tab_in_view', (SELECT pf.focused FROM public.player_focus pf WHERE pf.user_id = v_uid)
    )
  ) INTO v_alerts;

  -- Packs: the cards the server has booked, the pity and sell-back counters,
  -- the pack and shortcut receipts (without the client's nonce) and the
  -- conveniences bought and used.
  SELECT pg_catalog.jsonb_build_object(
    'owned', (
      SELECT COALESCE(pg_catalog.jsonb_agg(o.card_id ORDER BY o.card_id), '[]'::JSONB)
      FROM public.pack_owned o WHERE o.user_id = v_uid
    ),
    'wallet', (
      SELECT pg_catalog.to_jsonb(w) - 'user_id'
      FROM public.pack_wallet w WHERE w.user_id = v_uid
    ),
    'receipts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r) - 'user_id' - 'nonce'), '[]'::JSONB)
      FROM public.pack_receipts r WHERE r.user_id = v_uid
    ),
    'conveniences', pg_catalog.jsonb_build_object(
      'unlocked', (
        SELECT pg_catalog.to_jsonb(k) - 'user_id'
        FROM public.convenience_unlocks k WHERE k.user_id = v_uid
      ),
      'used', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'day', u.day,
          'sku', u.sku,
          'used', u.used
        ) ORDER BY u.day, u.sku), '[]'::JSONB)
        FROM public.convenience_uses u WHERE u.user_id = v_uid
      )
    )
  ) INTO v_packs;

  -- Reward tickets (by kind and outcome, never by id: the id redeems), the
  -- one-off marks the account has claimed and the party doors opened.
  SELECT pg_catalog.jsonb_build_object(
    'tickets', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'kind', t.kind,
        'issued_at', t.created_at,
        'redeemed_at', t.redeemed_at,
        'won', t.won,
        'counted', t.counted
      ) ORDER BY t.created_at), '[]'::JSONB)
      FROM public.reward_tickets t WHERE t.user_id = v_uid
    ),
    'retention_marks', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'mark', k.mark,
        'claimed_at', k.claimed_at
      ) ORDER BY k.claimed_at, k.mark), '[]'::JSONB)
      FROM public.retention_marks k WHERE k.user_id = v_uid
    ),
    'party_doors', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'season', d.season_id,
        'date', d.door_date,
        'coins', d.coins,
        'claimed_at', d.claimed_at
      ) ORDER BY d.door_date), '[]'::JSONB)
      FROM public.party_doors d WHERE d.user_id = v_uid
    ),
    -- The coins the database has paid (daily, morning, night, fight) and the
    -- streak that decides the daily, and the Coin Doubler windows it has run.
    -- A window is its two times: the nonce that made it is the client's
    -- idempotency key and stays out.
    'coin_grants', pg_catalog.jsonb_build_object(
      'state', (
        SELECT pg_catalog.to_jsonb(s) - 'user_id'
        FROM public.coin_grant_state s WHERE s.user_id = v_uid
      ),
      'grants', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
          (pg_catalog.to_jsonb(g) - 'user_id') ORDER BY g.claimed_at, g.kind, g.period
        ), '[]'::JSONB)
        FROM public.timed_coin_grants g WHERE g.user_id = v_uid
      ),
      'doubler', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'starts_at', d.starts_at,
          'ends_at', d.ends_at
        ) ORDER BY d.starts_at), '[]'::JSONB)
        FROM public.coin_doubler_spans d WHERE d.user_id = v_uid
      )
    ),
    -- The amounts the account's own books can explain, which is the copy of
    -- the save's amounts the server keeps. Its integrity mark and the offsets
    -- the clamp reads are the house's bookkeeping and stay out.
    'server_economy', (
      SELECT pg_catalog.jsonb_build_object(
        'accepted', w.accepted,
        'anchored_at', w.anchored_at
      )
      FROM public.economy_wallet w WHERE w.user_id = v_uid
    )
  ) INTO v_rewards;

  RETURN pg_catalog.jsonb_build_object(
    'exported_at', pg_catalog.now(),
    'email', v_email,
    'player', v_player,
    'save', v_save,
    'gems', v_gems,
    'purchases', COALESCE(v_purchases, '[]'::JSONB),
    'account', v_account,
    'social', v_social,
    'ladder', v_ladder,
    'pvp', v_pvp,
    'replays', COALESCE(v_replays, '[]'::JSONB),
    'notifications', v_alerts,
    'packs', v_packs,
    'rewards', v_rewards,
    'left_out', 'Other players appear by display name only. Left out on purpose: keys, codes and links that open something (invites, dares, replay shares, referral and reward tickets), payment-processor references, device endpoints beyond their host, move-by-move replay logs, the identity of anyone who blocked, reported or followed you, and the house''s own bookkeeping about the amounts it corrected (integrity marks and its correction log).'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.export_my_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.export_my_data() TO authenticated;
