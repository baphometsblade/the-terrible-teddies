// Pub Brawl HTTP. Clients send intents. This process applies the shared engine
// and commits through the service-role RPCs. verify_jwt is on for the three
// player functions and off for pvp-timeout, which checks PVP_CRON_SECRET.

import { AsyncLocalStorage } from "node:async_hooks";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.104.1";
import { sameSecret, userIdFromAuth } from "./jwt.ts";
import { createMatch, matchRules, pvpRules, stateHash } from "../../../src/lib/combat/engine.js";
import { packLog } from "../../../src/lib/replay/codec.js";
import { cardsFor, knownDeck } from "../../../src/lib/pvp/decks.js";
import { judgeDeck } from "./pvpOwnership.js";
import { acceptAction } from "../../../src/lib/pvp/authority.js";
import {
  GHOST_OFFER_MS, MULLIGAN_MS, TURN_MS,
} from "../../../src/lib/pvp/timing.js";
import { intentForStore } from "../../../src/lib/pvp/authority.js";
import { seatNames, SERVER_LINE } from "../../../src/lib/pvp/lines.js";
import { decorate, viewRows } from "../../../src/lib/pvp/views.js";
import { eventAt } from "../../../src/lib/houseEvents.js";
import { HOUSE_RULES } from "../../../src/lib/houseRules.js";
import { safeName } from "../../../src/lib/social/ladder.js";
import { captureEdgeError } from "./sentry.ts";
import { BODY_LIMIT, readJsonBody } from "./readBody.js";

const url = Deno.env.get("SUPABASE_URL") ?? "";
const anon = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const turnMs = Number(Deno.env.get("PVP_TURN_MS") || TURN_MS);
const mulliganMs = Number(Deno.env.get("PVP_MULLIGAN_MS") || MULLIGAN_MS);

const service = createClient(url, serviceKey, { auth: { persistSession: false } });

// Where a request's time goes, sent back as Server-Timing so a client or the
// load harness can see it without the function logs: the isolate's cold
// start on its first request, the caller check, and every database trip.
// A trip is one PostgREST round trip through the API gateway; in production
// that is 70-120 ms whatever the SQL costs, so the count matters as much as
// the time.
// `db` is wall time with at least one trip in flight, so trips sent together
// count once.
type Trace = { db: number; trips: number; inflight: number; since: number };
const traces = new AsyncLocalStorage<Trace>();
const loadedAt = performance.now();
let warm = false;

async function trip<T>(run: () => PromiseLike<T>): Promise<T> {
  const trace = traces.getStore();
  if (trace) {
    if (trace.inflight === 0) trace.since = performance.now();
    trace.inflight += 1;
    trace.trips += 1;
  }
  try {
    return await run();
  } finally {
    if (trace) {
      trace.inflight -= 1;
      if (trace.inflight === 0) trace.db += performance.now() - trace.since;
    }
  }
}

// Work that need not hold up the answer (a finished match's replay). The edge
// runtime keeps the isolate alive for it; elsewhere it simply runs.
function later(work: Promise<unknown>) {
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(work);
}

const allow = () => {
  const list = [
    Deno.env.get("ALLOWED_ORIGIN"),
    ...(Deno.env.get("DENO_ENV") !== "production"
      ? ["http://localhost:8080", "http://localhost:5173", "http://127.0.0.1:8090"]
      : []),
  ].filter(Boolean) as string[];
  return list;
};

function cors(origin: string | null) {
  const list = allow();
  const ok = origin && list.includes(origin) ? origin : (list[0] || "");
  return {
    "Access-Control-Allow-Origin": ok,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-pvp-cron-secret",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    // Ten minutes: longer than a queued tab goes between looks. A browser that
    // is quitting gives the stool up only when it need not ask permission first.
    "Access-Control-Max-Age": "600",
    "Access-Control-Expose-Headers": "Server-Timing",
  };
}

function json(body: unknown, status: number, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json" },
  });
}

async function userId(authHeader: string | null) {
  return userIdFromAuth(authHeader, anon, url);
}

async function fieldable(user: string, deckIds: number[]) {
  const problem = knownDeck(deckIds);
  if (problem) return problem;
  const cards = cardsFor(deckIds);
  if (!cards) return "That deck has a card the bar does not serve.";
  // Three independent reads: the save, the pack ledger, and the season
  // snapshot. Asked together, they cost one round trip of wall time. The save
  // and the ledger decide what is owned, so one that fails fails the request,
  // a server error the client can retry: read as an empty collection it would
  // tell an honest player they own nothing. The save is the client's own
  // writing and proves little by itself; pvpOwnership.js says how far it is
  // believed.
  const [save, packed, snap] = await Promise.all([
    trip(() => service.rpc("pvp_save_of", { p_uid: user })),
    trip(() => service.from("pack_owned").select("card_id").eq("user_id", user)),
    trip(() => service.rpc("open_card_pack")),
  ]);
  if (save.error) throw new Error(`pvp_save_of: ${save.error.message}`);
  if (packed.error) throw new Error(`pack_owned: ${packed.error.message}`);
  // Only a deck holding a seasonal card needs the snapshot, so a read that
  // failed does not fail every join: judgeDeck is handed null, fails the
  // request for such a deck and decides any other without it. It must not
  // arrive as "no season is on", which would call an honest player's seasonal
  // card out of season. open_card_pack answers `seasons` as an array whenever
  // it answers at all (empty with no season on the books), so anything else is
  // a read that failed.
  const seasons = !snap.error && Array.isArray(snap.data?.seasons) ? snap.data.seasons : null;
  const verdict = await judgeDeck({
    cards,
    claimed: save.data?.ownedCards,
    ledger: (packed.data || []).map((row) => row.card_id),
    seasons,
    accountAgeMs: () => accountAgeMs(user),
  });
  return verdict.message;
}

// How long ago the account was made, from auth: the one record of it that a
// player's own requests cannot write (the save and the profile row both are).
// judgeDeck asks only when a deck rests on the save for more cards than a new
// account may hold, so a deck of starters and pack cards pays no trip.
async function accountAgeMs(user: string) {
  const { data, error } = await trip(() => service.auth.admin.getUserById(user));
  const made = Date.parse(String(data?.user?.created_at ?? ""));
  if (error || !Number.isFinite(made)) {
    throw new Error(`account age: ${error?.message ?? "the account has no created_at"}`);
  }
  return Date.now() - made;
}

// A failed call tells the player SERVER_LINE and the reporter the database's
// own words (a constraint, a function, a cast), which are not for a player. The
// messages the server writes itself, a deck's problem, still reach them.
async function rpc(name: string, args: Record<string, unknown>) {
  const { data, error } = await trip(() => service.rpc(name, args));
  if (error) {
    captureEdgeError(new Error(error.message), `pvp-rpc:${name}`);
    return { ok: false, error: "server", message: SERVER_LINE };
  }
  return data;
}

function nightNow() {
  const live = eventAt(new Date());
  if (!live) return null;
  return {
    id: live.id, name: live.name, xp: live.xp, xpDen: live.xpDen, coins: live.coins, coinsDen: live.coinsDen,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function newId() {
  return crypto.randomUUID();
}

function seedOf() {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  // Postgres integer is signed. The engine masks with >>> 0 either way.
  return (buf[0] & 0x7fffffff) || 1;
}

function ruleFrom(id: string) {
  const found = HOUSE_RULES.find((rule) => rule.id === id);
  return pvpRules(found || HOUSE_RULES[0]);
}

function playersFrom(rows) {
  return (rows || []).map((row) => ({
    user_id: row.user_id,
    seat: row.seat,
    rating: row.rating,
    name: row.name || row.display_name,
    last_seen: row.last_seen || new Date().toISOString(),
  }));
}

async function openBuilt(fn: string, body: Record<string, unknown>) {
  return rpc(fn, { p_body: body });
}

function buildBody({ id, kind, token, seed, setup, state, night, gangId, invite, players, now }) {
  const deadline = new Date(now + (state.phase === "mulligan" ? mulliganMs : turnMs)).toISOString();
  const ctx = {
    matchId: id, kind, night, deadline, now, players, deltas: null,
  };
  return {
    id,
    token: token || null,
    kind,
    seed,
    state,
    setup,
    rules: setup.rules,
    night,
    hash: stateHash(state),
    deadline,
    gang_id: gangId || null,
    invite_code: invite || null,
    players: players.map((p) => ({
      user_id: p.user_id, seat: p.seat, rating: p.rating, name: p.name,
    })),
    views: viewRows(state, ctx),
  };
}

const DEAL_BATCH = 6;

async function pairWaiting(night, now) {
  const pairs = await rpc("pvp_claim_pairs", { p_limit: 40 });
  if (!Array.isArray(pairs)) return 0;
  // Each claimed pair carries its own token, so pairs open independently. A
  // burst of joins can hand one caller dozens of pairs; dealing them a few at
  // a time keeps that caller (and everyone it seated) from waiting on a queue
  // of serial trips, without flooding the pooler.
  for (let i = 0; i < pairs.length; i += DEAL_BATCH) {
    const dealt = await Promise.allSettled(pairs.slice(i, i + DEAL_BATCH).map((pair) => dealPair(pair, night, now)));
    // A failed deal leaves its claim to expire back into the queue, as before;
    // it must not strand the other pairs in the batch.
    for (const result of dealt) if (result.status === "rejected") console.error("pvp deal failed", result.reason);
  }
  return pairs.length;
}

async function dealPair(pair, night, now) {
  const deckA = cardsFor(pair.a.deck);
  const deckB = cardsFor(pair.b.deck);
  if (!deckA || !deckB) {
    await rpc("pvp_release_claim", { p_token: pair.token });
    return { ok: false, error: "deck" };
  }
  const seed = seedOf();
  const first = String(pair.a.enqueued_at) <= String(pair.b.enqueued_at) ? "a" : "b";
  const rules = matchRules(null);
  const [nameA, nameB] = seatNames(pair.a.name, pair.b.name);
  const setup = {
    seed, deckA, deckB, nameA, nameB, rules, first,
  };
  const state = createMatch(setup);
  const id = newId();
  const players = [
    { user_id: pair.a.user_id, seat: "a", rating: pair.a.rating, name: nameA, last_seen: new Date(now).toISOString() },
    { user_id: pair.b.user_id, seat: "b", rating: pair.b.rating, name: nameB, last_seen: new Date(now).toISOString() },
  ];
  const opened = await openBuilt("pvp_open_match", buildBody({
    id, kind: "ladder", token: pair.token, seed, setup, state, night, gangId: null, invite: null, players, now,
  }));
  if (!opened?.ok) {
    console.error("pvp open failed", opened);
    await rpc("pvp_release_claim", { p_token: pair.token });
  }
  return opened;
}

async function callerView(user: string, matchId: string) {
  return viewOf(await rpc("pvp_load", { p_match: matchId }), user);
}

/**
 * The caller's view of a match already loaded in this request, so a sync, a
 * heartbeat or a retried move does not load it a second time. `patch` carries
 * what the request itself just changed (a heartbeat's deadline and presence).
 */
function viewOf(loaded, user: string, patch: { deadline?: string; seenAt?: string } = {}) {
  if (!loaded?.ok) return loaded;
  const players = playersFrom(loaded.players).map((p) => (
    patch.seenAt && p.user_id === user ? { ...p, last_seen: patch.seenAt } : p
  ));
  const me = players.find((p) => p.user_id === user);
  if (!me) return { ok: false, error: "player" };
  const ctx = {
    matchId: loaded.id,
    kind: loaded.kind,
    night: loaded.night,
    deadline: patch.deadline ?? loaded.deadline,
    now: Date.now(),
    players,
    deltas: loaded.result || null,
  };
  return { ok: true, matchId: loaded.id, view: decorate(loaded.state, me.seat, ctx), status: loaded.status };
}

/** A queue row from pvp_queue_peek, with the caller's view once matched. */
function queueAnswer(user: string, peek) {
  if (!peek || peek.ok === false) return peek;
  const { match, ...row } = peek;
  if (row.match_id) {
    const view = match ? viewOf(match, user) : null;
    if (view?.ok) return { ...row, ...view, offerGhost: false };
  }
  const waited = row.enqueued_at ? Date.now() - new Date(row.enqueued_at).getTime() : 0;
  return { ...row, offerGhost: row.status === "waiting" && waited >= GHOST_OFFER_MS, waitMs: waited };
}

async function giveUpStool(user: string, since: unknown) {
  const args: Record<string, unknown> = { p_uid: user };
  if (typeof since === "string" && since) args.p_since = since;
  const { data, error, status } = await trip(() => service.rpc("pvp_give_up_stool", args));
  // A database that has not had the migration yet has no such function. The
  // older leave still lets go of a waiting stool. Any other failure is a
  // real one: falling back would hide it and leave a claimed stool held.
  if (error) {
    if (status === 404 || MISSING_FUNCTION.has(error.code)) {
      return rpc("pvp_leave_queue", { p_uid: user });
    }
    captureEdgeError(new Error(error.message), "pvp-rpc:pvp_give_up_stool");
    return { ok: false, error: "server", message: SERVER_LINE };
  }
  if (data?.match_id) return { ...data, ...(await callerView(user, data.match_id)) };
  return data;
}

export async function handleQueue(user: string, body: Record<string, unknown>) {
  const op = String(body.op || "status");
  // A closing page sends leave with nothing else: that still only lets go of
  // a waiting stool. An explicit cancel sends giveUp, which also stands up
  // from a claim a rival has just been paired into.
  if (op === "leave") {
    if (body.giveUp === true) return giveUpStool(user, body.enqueuedAt);
    return rpc("pvp_leave_queue", { p_uid: user });
  }
  if (op === "status") {
    // Look first: a stool already matched (by a rival's join, or the clock's
    // sweep) costs one trip. Only a waiting one runs the matchmaker, and only
    // reads its row again if the matchmaker dealt someone.
    let peek = await rpc("pvp_queue_peek", { p_uid: user });
    if (peek?.status === "waiting" && await pairWaiting(nightNow(), Date.now()) > 0) {
      peek = await rpc("pvp_queue_peek", { p_uid: user });
    }
    return queueAnswer(user, peek);
  }

  const deck = Array.isArray(body.deck) ? body.deck.map((id) => Number(id)) : [];
  const [problem, rating] = await Promise.all([
    fieldable(user, deck),
    rpc("pvp_rating_of", { p_uid: user }),
  ]);
  if (problem) return { ok: false, error: "deck", message: problem };
  const name = safeName(body.name, "A rival");
  const queued = await rpc("pvp_enqueue", {
    p_uid: user, p_deck: deck, p_rating: rating || 1000, p_name: name,
  });
  if (!queued?.ok) return queued;
  if (queued.match_id) return { ...queued, ...(await callerView(user, queued.match_id)) };

  await pairWaiting(nightNow(), Date.now());
  // The pairing lock is try-only, so a join that lost the race looks again
  // once the other stool is in the queue.
  let peek = await rpc("pvp_queue_peek", { p_uid: user });
  if (peek?.status === "waiting") {
    await new Promise((resolve) => setTimeout(resolve, 40));
    if (await pairWaiting(nightNow(), Date.now()) > 0) peek = await rpc("pvp_queue_peek", { p_uid: user });
  }
  return queueAnswer(user, peek);
}

function seatOf(loaded, user: string) {
  const players = playersFrom(loaded.players);
  return { players, me: players.find((p) => p.user_id === user) };
}

async function commitAction(loaded, user: string, action, now: number) {
  const { players, me } = seatOf(loaded, user);
  if (!me) return { ok: false, error: "player" };
  const seen = { a: now, b: now };
  for (const player of players) {
    seen[player.seat] = player.last_seen ? new Date(player.last_seen).getTime() : now;
  }
  const match = {
    status: loaded.status,
    state: loaded.state,
    deadline: loaded.deadline ? new Date(loaded.deadline).getTime() : now + turnMs,
    graceUsed: !!loaded.grace_used,
    seen,
    applied: {},
  };
  // pvp_turn_open answered whether this action id is already on the match
  // (a retried request), in the same trip that loaded it.
  if (action.intent?.type !== "heartbeat" && loaded.applied) match.applied[action.id] = true;
  const admitted = acceptAction(match, {
    id: action.id,
    seat: me.seat,
    turn: action.turn,
    version: action.version,
    intent: action.intent,
    server: !!action.server,
  }, now, { turnMs, mulliganMs });
  if (!admitted.ok) return admitted;
  // A retried move: the match as loaded already carries it.
  if (admitted.idempotent) return viewOf(loaded, user);
  if (admitted.heartbeat) {
    const deadline = new Date(admitted.match.deadline).toISOString();
    const presence = await rpc("pvp_presence", {
      p_match: loaded.id,
      p_user: user,
      p_expected: loaded.version,
      p_grace: admitted.match.graceUsed,
      p_deadline: deadline,
    });
    // The state did not move, only the clock and this seat's presence, so the
    // view is built from what was loaded. If the match moved underneath
    // (the deadline was not extended) the stored deadline still stands.
    return viewOf(loaded, user, {
      deadline: presence?.extended ? deadline : loaded.deadline,
      seenAt: new Date(now).toISOString(),
    });
  }
  const ctx = {
    matchId: loaded.id,
    kind: loaded.kind,
    night: loaded.night,
    deadline: new Date(admitted.match.deadline).toISOString(),
    now,
    players,
    deltas: null,
  };
  // A timeout is applied for the seat whose clock ran out. The request that
  // noticed it may be the other player. Replay has to wear the right seat.
  const timedSeat = loaded.state.phase === "mulligan" ? "a" : loaded.state.turn;
  const actorId = admitted.timedOut
    ? (players.find((p) => p.seat === timedSeat)?.user_id || user)
    : user;
  const committed = await rpc("pvp_commit", {
    p_body: {
      match_id: loaded.id,
      user_id: actorId,
      action_id: action.id,
      expected: loaded.version,
      intent: admitted.timedOut ? { type: "timeout" } : action.intent,
      turn: loaded.state.turnNumber,
      state: admitted.match.state,
      status: admitted.match.status,
      winner_seat: admitted.match.state.winner || "",
      reason: admitted.match.state.reason || "",
      hash: stateHash(admitted.match.state),
      deadline: ctx.deadline,
      grace_used: admitted.match.graceUsed,
      views: viewRows(admitted.match.state, ctx),
    },
  });
  if (committed?.error === "stale") return { ok: false, error: "stale", version: committed.version };
  if (!committed?.ok) return committed;
  if (committed.settled) {
    await Promise.all(["a", "b"].map((seat) => {
      const player = players.find((p) => p.seat === seat);
      if (!player) return null;
      return trip(() => service.from("pvp_views").update({
        payload: decorate(admitted.match.state, seat, { ...ctx, deltas: committed.settled }),
      }).eq("match_id", loaded.id).eq("user_id", player.user_id));
    }));
  }
  if (admitted.match.status === "finished") {
    // The replay reads the whole action list back and stores the packed log.
    // Nobody waits on it, so it runs after the answer.
    const saving = savePvpReplay(loaded, players).catch((err) => console.error("replay", err));
    later(saving);
  }
  return {
    ok: true,
    matchId: loaded.id,
    timedOut: !!admitted.timedOut,
    view: decorate(admitted.match.state, me.seat, { ...ctx, deltas: committed.settled || null }),
    settled: committed.settled || null,
  };
}

async function savePvpReplay(loaded, players) {
  const { data, error } = await trip(() => service.from("pvp_actions")
    .select("intent, user_id, version")
    .eq("match_id", loaded.id)
    .order("version", { ascending: true }));
  if (error || !loaded.setup) return;
  const seatOf = new Map(players.map((p) => [p.user_id, p.seat]));
  const actions = (data || []).map((row) => ({
    seat: seatOf.get(row.user_id) || "a",
    intent: row.intent,
    server: row.intent?.type === "timeout",
  }));
  const setup = loaded.setup;
  const log = packLog({
    seed: setup.seed,
    deckA: setup.deckA,
    deckB: setup.deckB,
    rules: setup.rules,
    first: setup.first,
    names: [setup.nameA, setup.nameB],
    kind: "pvp",
    actions,
  });
  if (!log) return;
  const owner = players.find((p) => p.seat === "a");
  const other = players.find((p) => p.seat === "b");
  await rpc("replay_put", {
    p_owner: owner?.user_id,
    p_opponent: other?.user_id,
    p_match: loaded.id,
    p_log: log,
  });
}

export async function handleAction(user: string, body: Record<string, unknown>) {
  const matchId = String(body.matchId || "");
  if (!matchId) return { ok: false, error: "missing" };
  const actionId = body.op === "sync" ? "" : String(body.actionId || "");
  if (body.op !== "sync" && !actionId) return { ok: false, error: "illegal" };
  if (!UUID.test(matchId) || (actionId && !UUID.test(actionId))) return { ok: false, error: "missing" };
  // The engine applies, and the database stores, this copy of the move and
  // never the client's own object (see intentForStore).
  const intent = body.op === "sync" ? null : intentForStore(body.intent);
  if (body.op !== "sync" && !intent) return { ok: false, error: "illegal" };
  // One trip: the rate budget, the match, and whether this action id is
  // already on it.
  const loaded = await rpc("pvp_turn_open", { p_uid: user, p_match: matchId, p_action: actionId || null });
  if (!loaded?.ok) return loaded;
  if (body.op === "sync") {
    const now = Date.now();
    if (loaded.status === "active" && loaded.deadline && new Date(loaded.deadline).getTime() <= now) {
      const { me } = seatOf(loaded, user);
      if (me) {
        const swept = await commitAction(loaded, user, {
          id: newId(), seat: me.seat, turn: loaded.state.turnNumber, version: loaded.version,
          intent: { type: "heartbeat" }, server: false,
        }, now);
        if (swept?.view) return swept;
      }
    }
    return viewOf(loaded, user);
  }
  // An emote is legal at any time and moves the match version under whoever
  // is mid-move, so it is rationed on its own. A request that is already on
  // the match (a retry) does not spend it twice.
  if (intent?.type === "emote" && !loaded.applied) {
    const allowed = await rpc("pvp_rate", { p_uid: user, p_action: "pvp_emote" });
    if (allowed === false) return { ok: false, error: "slow" };
    if (allowed !== true) return allowed;
  }
  const action = {
    id: actionId,
    turn: Number(body.turn),
    version: Number(body.version),
    intent,
    server: false,
  };
  return commitAction(loaded, user, action, Date.now());
}

async function inviteReadAllowed(user: string) {
  const allowed = await rpc("pvp_rate", { p_uid: user, p_action: "pvp_invite_read" });
  if (allowed === false) return { ok: false, error: "slow" };
  if (allowed !== true) return allowed;
  return null;
}

export async function handleInvite(user: string, body: Record<string, unknown>) {
  const op = String(body.op || "preview");
  if (op === "preview") {
    const paced = await inviteReadAllowed(user);
    if (paced) return paced;
    const invite = await rpc("pvp_invite_get", { p_code: String(body.code || "") });
    if (!invite?.ok) return invite;
    // Named field by field: the row also holds the host's deck and account.
    return {
      ok: true, code: invite.code, name: invite.name, kind: invite.kind, rules: { id: invite.rules?.id ?? null },
    };
  }
  if (op === "accept") {
    const paced = await inviteReadAllowed(user);
    if (paced) return paced;
  }
  const deck = Array.isArray(body.deck) ? body.deck.map((id) => Number(id)) : [];
  const [problem, rating] = await Promise.all([
    fieldable(user, deck),
    rpc("pvp_rating_of", { p_uid: user }),
  ]);
  if (problem) return { ok: false, error: "deck", message: problem };
  const name = safeName(body.name, "A rival");
  if (op === "create") {
    const kind = body.kind === "gang" ? "gang" : "friend";
    return rpc("pvp_invite_create", {
      p_body: { user_id: user, deck, rating: rating || 1000, name, kind, rules: ruleFrom(String(body.rule || "standard")) },
    });
  }
  if (op !== "accept") return { ok: false, error: "illegal" };
  const invite = await rpc("pvp_invite_get", { p_code: String(body.code || "") });
  if (!invite?.ok) return invite;
  if (invite.host_id === user) return { ok: false, error: "self" };
  if (invite.kind === "gang") {
    const gang = await rpc("pvp_gang_of", { p_uid: user });
    if (!gang || gang !== invite.gang_id) return { ok: false, error: "gang" };
  }
  // Invites are rated, and an open one used to keep the host's deck as it
  // was when they sat down. A seasonal card that has gone out, or a card the
  // host can no longer field, is refused here the same way a join is.
  const hostDeck = Array.isArray(invite.deck) ? invite.deck.map((id) => Number(id)) : [];
  const hostProblem = await fieldable(invite.host_id, hostDeck);
  if (hostProblem) {
    return { ok: false, error: "deck", message: "That stool's deck is no longer legal. Ask them for a new invite." };
  }
  const deckA = cardsFor(invite.deck);
  const deckB = cardsFor(deck);
  if (!deckA || !deckB) return { ok: false, error: "deck" };
  const seed = seedOf();
  const rules = matchRules(invite.rules);
  const [nameA, nameB] = seatNames(invite.name, name);
  const setup = {
    seed, deckA, deckB, nameA, nameB, rules, first: "a",
  };
  const state = createMatch(setup);
  const id = newId();
  const now = Date.now();
  const players = [
    { user_id: invite.host_id, seat: "a", rating: invite.rating, name: nameA, last_seen: new Date(now).toISOString() },
    { user_id: user, seat: "b", rating: rating || 1000, name: nameB, last_seen: new Date(now).toISOString() },
  ];
  const opened = await openBuilt("pvp_open_direct", buildBody({
    id, kind: invite.kind, token: null, seed, setup, state, night: nightNow(),
    gangId: invite.gang_id, invite: invite.code, players, now,
  }));
  // pvp_open_direct spends the invite in the same transaction that seats the
  // players, under a lock per player, so an answer other than ok is final and
  // wrote nothing: 'busy' (a seat is already in a match) or 'taken' (someone
  // else got the invite first). It used to open the match and then fill the
  // invite as a second call whose answer nobody read.
  if (!opened?.ok) return opened;
  // A database that has not had that migration yet opens the match without
  // spending the invite and says nothing of it, so the invite is filled here
  // as it always was, and an answer that says the fill lost is reported
  // instead of dropped. That match is already open for both seats and cannot
  // be taken back from the host, so the caller is still shown it.
  if (opened.spent !== true) {
    const filled = await rpc("pvp_invite_fill", { p_code: invite.code, p_match: id });
    if (!filled?.ok) captureEdgeError(new Error(`pvp invite fill answered ${filled?.error}`), "pvp-invite-fill");
  }
  return callerView(user, id);
}

/**
 * One due match: let its clock run out through the same path a move takes.
 * 'finished' when it ended, 'error' when it did not, 'skip' when it is no
 * longer there to end (another request got to it first).
 */
async function sweepDue(id: string, now: number): Promise<"finished" | "error" | "skip"> {
  const loaded = await rpc("pvp_load", { p_match: id });
  if (!loaded?.ok || loaded.status !== "active") return "skip";
  const actorOf = (row) => {
    const seat = row.state.phase === "mulligan" ? "a" : row.state.turn;
    return playersFrom(row.players).find((p) => p.seat === seat) || playersFrom(row.players)[0];
  };
  const beat = (row, at: number) => {
    const player = actorOf(row);
    if (!player) return Promise.resolve(null);
    return commitAction(row, player.user_id, {
      id: newId(),
      turn: row.state.turnNumber,
      version: row.version,
      intent: { type: "heartbeat" },
      server: false,
    }, at);
  };
  if (!actorOf(loaded)) return "error";
  const result = await beat(loaded, now);
  // A heartbeat runs the same sweep a move does, so a clock that has run out
  // ends here. The old fallback sent a real "end" on the stale snapshot: if
  // this isolate's clock was behind the database that listed the match as
  // due, that "end" spent the rest of a live turn.
  if (result?.view?.phase === "over" || result?.timedOut) return "finished";
  const again = await rpc("pvp_load", { p_match: id });
  if (!again?.ok || again.status !== "active") return again?.status === "finished" ? "finished" : "skip";
  const retry = await beat(again, now);
  if (retry?.view?.phase === "over" || retry?.timedOut) return "finished";
  const deadline = again.deadline ? new Date(again.deadline).getTime() : 0;
  // Still inside the deadline: the due list was ahead of this clock, or grace
  // just moved it. The next minute tries again. Never spend the turn.
  if (deadline && now < deadline) return "skip";
  return "error";
}

// What PostgREST (and Postgres behind it) answer for a function that is not
// there: a database that has not had the migration yet.
const MISSING_FUNCTION = new Set(["PGRST202", "PGRST205", "42883", "42P01"]);

/**
 * An account removed mid-match leaves a match with a seat missing, which no
 * move can finish and which keeps the player who is left out of the queue.
 * delete_my_account closes its own on the spot; this covers an account removed
 * any other way. Where the function has not been migrated in yet there is
 * nothing to close, which is not a fault: the clock below must still run, and
 * the reporter is not told once a minute. Any other failure is reported.
 */
async function closeOrphans(): Promise<number> {
  const { data, error, status } = await trip(() => service.rpc("pvp_close_orphans", {}));
  if (error) {
    if (status !== 404 && !MISSING_FUNCTION.has(error.code)) {
      captureEdgeError(new Error(error.message), "pvp-rpc:pvp_close_orphans");
    }
    return 0;
  }
  return typeof data === "number" ? data : 0;
}

export async function handleTimeout(now = Date.now()) {
  // Close those first, so nothing below meets one.
  const orphans = await closeOrphans();
  // The clock's minute is also the matchmaker's safety net: clients poll the
  // queue slowly now that Realtime brings the match, so stools whose windows
  // widened into each other are paired here even if neither is polling.
  const paired = await pairWaiting(nightNow(), now).catch((err) => {
    console.error("pvp pair sweep", err);
    return 0;
  });
  const ids = await rpc("pvp_due", { p_limit: 100 });
  const list = Array.isArray(ids) ? ids : [];
  let finished = 0;
  let errors = 0;
  for (const id of list) {
    // One match that cannot be ended must not stop the sweep: due matches
    // come oldest first, so the first bad one would otherwise hide every
    // match behind it from the clock for as long as it lasted.
    try {
      const outcome = await sweepDue(id, now);
      if (outcome === "finished") finished += 1;
      else if (outcome === "error") errors += 1;
    } catch (err) {
      errors += 1;
      console.error("pvp timeout", id, err);
      captureEdgeError(err, "pvp-timeout");
    }
  }
  return { ok: true, due: list.length, finished, errors, paired, orphans };
}

export function servePvp(req: Request, kind: "queue" | "action" | "invite" | "timeout") {
  const trace: Trace = { db: 0, trips: 0, inflight: 0, since: 0 };
  return traces.run(trace, async () => {
    const started = performance.now();
    // The isolate's first request carries its cold start: module load to now.
    const cold = warm ? null : started - loadedAt;
    warm = true;
    const auth = { ms: 0 };
    const response = await answer(req, kind, auth);
    const total = performance.now() - started;
    const parts = [
      cold == null ? null : `cold;dur=${cold.toFixed(1)}`,
      `auth;dur=${auth.ms.toFixed(1)}`,
      `db;dur=${trace.db.toFixed(1)};desc="${trace.trips} trips"`,
      `trips;dur=${trace.trips}`,
      `app;dur=${Math.max(0, total - auth.ms - trace.db).toFixed(1)}`,
      `total;dur=${total.toFixed(1)}`,
    ].filter(Boolean);
    response.headers.set("Server-Timing", parts.join(", "));
    return response;
  });
}

async function answer(req: Request, kind: "queue" | "action" | "invite" | "timeout", auth: { ms: number }) {
  const headers = cors(req.headers.get("Origin"));
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return json({ ok: false, error: "method" }, 405, headers);
  try {
    if (kind === "timeout") {
      const secret = Deno.env.get("PVP_CRON_SECRET") || "";
      if (!sameSecret(req.headers.get("x-pvp-cron-secret"), secret)) {
        return json({ ok: false, error: "auth" }, 401, headers);
      }
      return json(await handleTimeout(Date.now()), 200, headers);
    }
    const checking = performance.now();
    const user = await userId(req.headers.get("Authorization"));
    auth.ms = performance.now() - checking;
    if (!user) return json({ ok: false, error: "auth" }, 401, headers);
    // Only a JSON object is a request. null, a number, a list and text that
    // is not JSON used to reach the handlers as if they were one, and null
    // threw there, a 500 and an error report for every send.
    const parsed = await readJsonBody(req, BODY_LIMIT.pvp);
    const body = parsed.ok ? parsed.value : null;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({ ok: false, error: "bad" }, 400, headers);
    }
    const result = kind === "queue"
      ? await handleQueue(user, body)
      : kind === "action"
        ? await handleAction(user, body)
        : await handleInvite(user, body);
    const status = result?.ok === false && result?.error === "slow" ? 429 : 200;
    return json(result, status, headers);
  } catch (err) {
    console.error("pvp", kind, err);
    captureEdgeError(err, `pvp-${kind}`);
    return json({ ok: false, error: "server" }, 500, headers);
  }
}
