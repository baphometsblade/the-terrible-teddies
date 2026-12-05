# Terrible Teddies 🧸⚔️

A single-player card battler where mischievous teddy bears fight for supremacy.
Build a deck, battle an AI opponent with real teeth, climb the leaderboard,
and progress a seasonal Battle Pass.

## The game

- **Battles**: turn-based card combat against a difficulty-scaled AI. Each
  turn you draw, then play cards and attack in any order until you end it.
  Cards have energy costs and abilities — taunt, piercing, shield, stealth,
  protect, fury, swarm, royal — plus trap and special cards.
- **Collection & decks**: 60+ cards across five rarities; duplicates convert
  to coins. A deck builder with copy limits and saved decks.
- **Progression**: XP/levels, achievements, daily login rewards, daily and
  weekly challenges, and a quarterly rolling **Battle Pass** season with free
  and premium reward tracks.
- **Economy**: coins (earned) and gems (earned + purchased). Gem purchases go
  through real **Stripe Checkout**, credited server-side by a signature-verified
  webhook — prices and grants are defined server-side and cannot be tampered
  with from the client. Every pack tier posts its odds before purchase.
- **Accounts**: progress plays from the device and is kept on the player's
  account too, so a second device picks it up; when two devices have both
  moved on, the save with more progress is kept and the other stays on the
  device as a backup Settings can switch to.

## Tech stack

- **React 18 + Vite** SPA, Tailwind CSS, Framer Motion, Howler
- **Zustand** (persisted) as the single source of truth for game state
- **Supabase**: auth (with password reset), Postgres (RLS) for cloud saves,
  the leaderboard and purchases, edge functions (Deno)
- **Stripe Checkout** for real payments

## Development

```sh
npm ci
npm run dev        # dev server on :8080
npm run lint       # ESLint, zero-warning policy
npm test           # Vitest unit suite
npm run test:e2e   # Playwright end-to-end suite (hermetic — no backend needed)
npm run build      # production build to dist/
```

Copy `.env.example` to `.env` and fill in your Supabase project values.
See `CLAUDE.md` for architecture notes and `DEPLOYMENT.md` for the full
production deployment runbook (Supabase migrations, edge functions, Stripe
webhook, Vercel).

## Error reporting

Sentry (`@sentry/react`) loads only after the age door, and only in a
production build whose `VITE_SENTRY_DSN` is set. With no DSN the SDK is never
downloaded and `Sentry.init` never runs. The crash screen stays the on-brand
"We dropped a tray." boundary; it reports through the SDK without putting it
in the age-gate entry chunk. No session replay, `sendDefaultPii` is off, and
emails, auth tokens and Supabase keys are scrubbed before an event is sent.

Set these in the Vercel project (not in git):

| Variable | Where | What |
| --- | --- | --- |
| `VITE_SENTRY_DSN` | Client, build time | Turns reporting on. Unset means zero Sentry traffic. |
| `VITE_SENTRY_ENVIRONMENT` | Client, optional | Overrides `VERCEL_ENV` (`production` / `preview`). |
| `VITE_SENTRY_RELEASE` | Client, optional | Overrides `terrible-teddies@<VERCEL_GIT_COMMIT_SHA>`. |
| `SENTRY_AUTH_TOKEN` | Build only | Uploads source maps via `@sentry/vite-plugin`. Omit it and the build uploads nothing. Never prefix with `VITE_` and never commit it. |
| `SENTRY_ORG` | Build, optional | Defaults to `matrix-monster`. |
| `SENTRY_PROJECT` | Build, optional | Defaults to `terrible-teddies`. Must match the Sentry project slug. |
| `SENTRY_URL` | Build, optional | Defaults to `https://us.sentry.io`. |

Source maps are `hidden` and are not served from `dist/`. The org is
`matrix-monster` on `us.sentry.io`; the project itself is created separately.
Details in `DEPLOYMENT.md`.

## Testing

All run in CI on every PR:

1. **Unit** (Vitest, jsdom): the economy/money paths in the game store,
   battle damage math, deck/season helpers, the opponent AI, the cloud save's
   decision rules, the Stripe webhook's event routing, and tests that hold
   the copy (tutorial, shop, odds) to the live game tables.
2. **End-to-end** (Playwright, `npm run test:e2e`): boots the real app
   against a stubbed backend and covers every screen and dialog — battles,
   packs, the stores, the Battle Pass, cloud saves, purchases, password
   reset — plus an axe-core accessibility audit, phone-width layout checks
   and 44px touch targets. The smoke spec runs a second time against the
   production build. `e2e/house-preview.spec.js` is the production-bundle
   pass: `playwright.config.js` builds with `vite build` and serves `dist/`
   on `vite preview` (port 8091). It runs twice, as the `desktop` project
   (1280×800) and the `mobile` project (390×844). Supabase is route-stubbed.
   The spec walks the age gate (landing, "I'm old enough", `#door-dob`
   `1990-01-01`, "Check my age"), a practice hand (keep, play, end turn,
   Chuck's round chip, an outcome badge on every legal target), the
   service worker's offline page, and the on-screen offline status. It fails
   on a console error or a CSP
   violation against the policy in `vercel.json`. Vitest does not collect
   `e2e/` (`vitest.config.js` excludes it).
3. **Migrations**: every SQL file is applied to a real PostgreSQL 16 and the
   resulting grants and security properties are asserted.
4. **Lint + build** gates alongside them.

## Security model (money path)

Paid currency is minted only by the Stripe webhook after signature
verification, with amounts re-derived server-side and idempotency per
checkout session. Client-callable sync RPCs clamp their inputs; leaderboard
reads go through a view that exposes only ranking columns. Details in
`DEPLOYMENT.md`.
