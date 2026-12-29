// Clocks shared with supabase/migrations/20261205210000_server_reward_proof.sql.
// The server pays no ticket sooner than this after it was opened: a win that
// quick was not played. The client redeems just past it.
export const REWARD_FLOOR_MS = 15_000;
export const REWARD_RETRY_MS = 16_000;
export const LADDER_RETRY_MS = 16_000;

/** Whether `job` is over within `ms`, however it ends. */
export const endsWithin = (job, ms) => Promise.race([
  job.then(() => true, () => true),
  new Promise((resolve) => { setTimeout(resolve, ms, false); }),
]);
