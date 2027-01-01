// Replays a house, practice, nightly, or ladder ghost fight and pays the receipt.
// Deploy with `supabase functions deploy verify-house-reward`.
// verify_jwt is on. The function checks the caller again.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.104.1";
import { userIdFromAuth } from "../_shared/jwt.ts";
import { captureEdgeError } from "../_shared/sentry.ts";
import { HOUSE_STARTER_IDS, isWhatWasAsked, lookupCards, prepareHouseDeal } from "../../../src/lib/houseDeal.js";
import { rewardCatalog } from "../../../src/lib/houseCards.js";
import { actionProofHash, replayHouseFight } from "../../../src/lib/houseBattle.js";
import { engineFromDeal, sharedHouseEngine } from "../../../src/lib/houseEngine.js";
import { MODIFIERS } from "../../../src/lib/dailyFight.js";
import { prepareLadderDeal } from "../../../src/lib/ladderDeal.js";
import { BODY_LIMIT, readJsonBody } from "../_shared/readBody.js";

const url = Deno.env.get("SUPABASE_URL") ?? "";
const anon = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const service = createClient(url, serviceKey, { auth: { persistSession: false } });

function allow() {
  const list = [
    Deno.env.get("ALLOWED_ORIGIN"),
    ...(Deno.env.get("DENO_ENV") !== "production"
      ? ["http://localhost:8080", "http://localhost:5173", "http://127.0.0.1:8090"]
      : []),
  ].filter(Boolean) as string[];
  return list;
}

function cors(origin: string | null) {
  const list = allow();
  const ok = origin && list.includes(origin) ? origin : (list[0] || "");
  return {
    "Access-Control-Allow-Origin": ok,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
}

function json(body: unknown, status: number, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json" },
  });
}

function asUser(authHeader: string) {
  return createClient(url, anon, {
    auth: { persistSession: false },
    global: { headers: { Authorization: authHeader } },
  });
}

type Ask = {
  kind: string;
  player_ids: unknown[];
  match_id?: string;
  difficulty?: string;
  rule?: string;
  nightly?: string | null;
};

// The database hands back a ticket it opened in the last 15 seconds, so that a
// board drawn twice gets one fight, and it looks at nothing but the kind. One
// locked for another fight than this is closed, and a new one opened.
async function openTicket(authHeader: string, ask: Ask) {
  const userClient = asUser(authHeader);
  const issue = () => userClient.rpc("issue_reward_ticket", { p_kind: ask.kind });
  const issued = await issue();
  const deal = issued.data?.deal;
  if (!deal?.opponent_ids || isWhatWasAsked(deal, ask)) return issued;
  const closed = await userClient.rpc("close_reward_ticket", { p_ticket: issued.data.ticket_id });
  return closed.error ? closed : issue();
}

type SeasonSnap = { status: string; card_ids: string[] };

async function seasons(): Promise<SeasonSnap[]> {
  const { data, error } = await service.from("card_seasons").select("starts_at, ends_at, card_ids");
  if (error || !Array.isArray(data)) return [];
  const now = Date.now();
  const rows: SeasonSnap[] = [];
  for (const row of data as { starts_at: string; ends_at: string; card_ids?: string[] }[]) {
    rows.push({
      status: Date.parse(row.starts_at) <= now && now < Date.parse(row.ends_at) ? "active" : "ended",
      card_ids: Array.isArray(row.card_ids) ? row.card_ids.map((id) => String(id)) : [],
    });
  }
  return rows;
}

// A read that failed throws. It says nothing about the cards, and answered as
// "no save" it refused a deck its player owns.
async function ownedIds(user: string): Promise<{ hasSave: boolean; owned: Set<string> }> {
  const { data, error } = await service.from("player_saves").select("save").eq("user_id", user).maybeSingle();
  if (error) throw new Error(`player_saves: ${error.message}`);
  const save = data?.save as { ownedCards?: unknown } | null | undefined;
  if (!save) return { hasSave: false, owned: new Set<string>() };
  const list = Array.isArray(save.ownedCards) ? save.ownedCards : [];
  const owned = new Set<string>();
  for (const id of list) owned.add(String(id));
  return { hasSave: true, owned };
}

function deckAllowed(ids: unknown[], owned: { hasSave: boolean; owned: Set<string> }) {
  const starters = new Set(HOUSE_STARTER_IDS.map((id) => String(id)));
  return (ids || []).every((id) => {
    const key = String(id);
    if (starters.has(key)) return true;
    return owned.hasSave && owned.owned.has(key);
  });
}

function nightlyOf(deal: { modifier?: string | null }) {
  if (!deal?.modifier) return null;
  return MODIFIERS.find((row: { id: string }) => row.id === deal.modifier) || null;
}

// issue_reward_ticket hands back an open ticket from the last 15 seconds, deal
// and all, which another tab may have asked for. One this page cannot play is
// refused, and the board deals its own fight.
function dealtAlready(issued: { deal: { engine?: unknown } }, engine: number) {
  return engineFromDeal(issued.deal.engine) > engine ? { ok: false, reason: "engine" } : issued;
}

async function answer(req: Request, headers: Record<string, string>) {
  const user = await userIdFromAuth(req.headers.get("authorization"), anon, url);
  if (!user) return json({ ok: false, reason: "auth" }, 401, headers);

  const parsed = await readJsonBody(req, BODY_LIMIT.house);
  if (!parsed.ok) {
    return json({ ok: false, reason: "body" }, 400, headers);
  }
  const body = parsed.value as Record<string, unknown>;
  // `null`, a list or a number is valid JSON and not a request.
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ ok: false, reason: "bad" }, 400, headers);
  }

  const catalog = rewardCatalog();
  const authHeader = req.headers.get("authorization") || "";

  if (body.op === "issue") {
    const playerIds = Array.isArray(body.player_ids) ? body.player_ids : [];
    const difficulty = typeof body.difficulty === "string" ? body.difficulty : "normal";
    const rule = typeof body.rule === "string" ? body.rule : "standard";
    const nightlyKey: string | null = typeof body.nightly === "string" ? body.nightly : null;
    const kind = body.kind === "practice" ? "practice" : body.kind === "ladder" ? "ladder" : "house";
    // The page names the engines it can play. One opened before pages named
    // any is dealt version 2, the live one when it was built.
    const engine = sharedHouseEngine(body.engines);
    if (kind === "ladder") {
      const matchId = typeof body.match_id === "string" ? body.match_id : "";
      const loaded = await service.from("ladder_matches").select("id, deck, status").eq("id", matchId).eq("challenger_id", user).maybeSingle();
      const match = loaded.data as { id?: string; deck?: unknown; status?: string } | null;
      // "match" says the brawl is over, and the board then deals nothing. A
      // read that failed says nothing about the brawl.
      if (loaded.error) return json({ ok: false, reason: "slow" }, 200, headers);
      if (!match || match.status !== "open") return json({ ok: false, reason: "match" }, 200, headers);
      if (!Array.isArray(match.deck)) return json({ ok: false, reason: "deck" }, 200, headers);
      const probe = prepareLadderDeal({
        matchId,
        playerIds,
        ghostDeck: match.deck as unknown[],
        catalog,
        engine,
      });
      if (!probe.ok) return json(probe, 200, headers);
      const owned = await ownedIds(user);
      if (!deckAllowed(playerIds, owned)) return json({ ok: false, reason: "deck" }, 200, headers);
      const issued = await openTicket(authHeader, { kind, player_ids: playerIds, match_id: matchId });
      if (issued.error || !issued.data?.ticket_id) {
        return json({ ok: false, reason: "issue" }, 200, headers);
      }
      if (issued.data.kind && issued.data.kind !== "ladder") {
        return json({ ok: false, reason: "kind" }, 200, headers);
      }
      if (issued.data.deal?.opponent_ids) return json(dealtAlready(issued.data, engine), 200, headers);
      const prepared = prepareLadderDeal({
        matchId,
        playerIds,
        ghostDeck: match.deck as unknown[],
        catalog,
        engine,
      });
      if (!prepared.ok) return json(prepared, 200, headers);
      const locked = await service.rpc("lock_reward_deal", {
        p_user: user,
        p_ticket: issued.data.ticket_id,
        p_deal: prepared.deal,
      });
      if (locked.error || !locked.data?.ok) return json({ ok: false, reason: "lock" }, 200, headers);
      return json(locked.data, 200, headers);
    }
    const rows = await seasons();
    // A tab opened before a card wave shipped sends no list, and is dealt none.
    const waves = Array.isArray(body.waves) ? body.waves : [];
    const probe = prepareHouseDeal({
      seed: 1,
      playerIds,
      difficulty,
      rule,
      nightlyKey,
      catalog,
      seasons: rows,
      waves,
      engine,
    });
    if (!probe.ok) return json(probe, 200, headers);
    const owned = await ownedIds(user);
    if (!deckAllowed(playerIds, owned)) return json({ ok: false, reason: "deck" }, 200, headers);

    const issued = await openTicket(authHeader, { kind, player_ids: playerIds, difficulty, rule, nightly: nightlyKey });
    if (issued.error || !issued.data?.ticket_id) {
      return json({ ok: false, reason: "issue" }, 200, headers);
    }
    if (issued.data.deal?.opponent_ids) return json(dealtAlready(issued.data, engine), 200, headers);

    const prepared = prepareHouseDeal({
      seed: issued.data.seed,
      playerIds,
      difficulty,
      rule,
      nightlyKey,
      catalog,
      seasons: rows,
      waves,
      engine,
    });
    if (!prepared.ok) return json(prepared, 200, headers);
    const locked = await service.rpc("lock_reward_deal", {
      p_user: user,
      p_ticket: issued.data.ticket_id,
      p_deal: prepared.deal,
    });
    if (locked.error || !locked.data?.ok) return json({ ok: false, reason: "lock" }, 200, headers);
    return json(locked.data, 200, headers);
  }

  if (body.op === "verify") {
    const ticketId = typeof body.ticket_id === "string" ? body.ticket_id : "";
    const actions = Array.isArray(body.actions) ? body.actions : null;
    if (!ticketId || !actions || actions.length > 400) {
      return json({ ok: false, reason: "body" }, 200, headers);
    }
    const loaded = await service.from("reward_tickets").select("*").eq("id", ticketId).eq("user_id", user).maybeSingle();
    // "slow" is asked again. "missing" is not, and the result goes unpaid.
    if (loaded.error) return json({ ok: false, reason: "slow" }, 200, headers);
    if (!loaded.data) return json({ ok: false, reason: "missing" }, 200, headers);
    const ticket = loaded.data;
    const deal = ticket.deal;
    if (!deal?.opponent_ids || !deal?.player_ids) return json({ ok: false, reason: "unlocked" }, 200, headers);
    let opponentIds = deal.opponent_ids;
    if (ticket.kind === "ladder") {
      const again = prepareLadderDeal({
        matchId: deal.match_id,
        playerIds: deal.player_ids,
        ghostDeck: deal.ghost_deck,
        catalog,
        engine: engineFromDeal(deal.engine),
      });
      if (!again.ok || !again.deal) return json(again.ok ? { ok: false, reason: "deck" } : again, 200, headers);
      opponentIds = again.deal.opponent_ids;
    }
    const playerCards = lookupCards(catalog, deal.player_ids);
    const opponentCards = lookupCards(catalog, opponentIds);
    if (!playerCards || !opponentCards) return json({ ok: false, reason: "deck" }, 200, headers);
    let played;
    try {
      played = replayHouseFight({
        seed: ticket.seed,
        playerCards,
        opponentCards,
        difficulty: deal.difficulty,
        ruleId: deal.rule,
        nightly: nightlyOf(deal),
        // A ticket locked before engine versions, or stamped with a version
        // this deploy does not know, replays on the legacy table. House and
        // ladder tickets share that rule: a missing engine is 1. A throw is
        // a refused receipt, not a 500, and nothing is paid.
        engine: engineFromDeal(deal.engine),
      }, actions);
    } catch (err) {
      // An illegal log answers 'illegal' below. A replay that throws is an
      // engine fault (a rule this deploy cannot play), and the player only ever
      // sees 'legacy' with nothing paid, so this is the one place anyone learns
      // it happened. Fire-and-forget: the reporter never throws.
      console.error("verify-house-reward replay", err);
      captureEdgeError(err, "verify-house-reward-replay");
      return json({ ok: false, reason: "legacy" }, 200, headers);
    }
    if (!played.ok) return json({ ok: false, reason: played.reason || "illegal" }, 200, headers);
    if (played.state.phase !== "over") return json({ ok: false, reason: "unfinished" }, 200, headers);
    const applied = await service.rpc("apply_verified_house_reward", {
      p_user: user,
      p_ticket: ticketId,
      p_hash: actionProofHash(played.state.actions),
      p_won: played.won === true,
      p_damage: played.state.stats.damageDealt,
      p_healing: played.state.stats.healingDone,
      p_cards: played.state.stats.cardsPlayed,
      p_hp: played.state.player.hp,
      p_taken: played.state.stats.damageTaken,
    });
    if (applied.error) return json({ ok: false, reason: "slow" }, 200, headers);
    return json(applied.data, 200, headers);
  }

  return json({ ok: false, reason: "op" }, 200, headers);
}

serve(async (req) => {
  const headers = cors(req.headers.get("origin"));
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return json({ ok: false, reason: "method" }, 405, headers);
  try {
    return await answer(req, headers);
  } catch (err) {
    // The board deals its own fight and a result is sent again, as with no
    // answer at all, so this report is the only trace of the fault.
    console.error("verify-house-reward", err);
    captureEdgeError(err, "verify-house-reward");
    return json({ ok: false, reason: "server" }, 503, headers);
  }
});
