# Muel

`muel-tree` is the Vercel-hosted landing page and Activity surface for Muel.

## Application routes

- `/` introduces Muel, subscriptions, Gomdori and Weave. Discord launch parameters route the matching Activity to its own page.
- `/weave` is the authenticated personal inbox. `/weave/export` renders a local PDF of notes and received rolling papers.
- `/game` runs Gomdori. The game server owns match state and player roles. `/game/preview` is a design workspace.
- `/privacy` and `/terms` provide service information.
- `/payment/success` and `/payment/fail` handle Toss return navigation.

## Activity pattern

Register metadata and the public application ID in `src/config/activities.ts`. The Activity login uses S256 PKCE without a client secret. The shared layout handles Discord connection, retry and authentication. Only Gomdori subscribes to the participant list. Activity opens do not write user profiles. Personal APIs verify the bearer token on each request. See [the data flow](docs/supabase-data-flow.md) for the current hold and rollout dependencies.

## Service Registry

Public service names, labels, routes, statuses, CTA links, and operating models live in `src/config/services.ts`. The landing page and navigation read from that registry so Muel / Gomdori / Weave / Server stay aligned before adding routes or bot commands.

## Operations Docs

- `docs/weave-operations.md` — Weave entry and release checks
- `docs/supabase-data-flow.md` — current Supabase tables and planned data flow

## Deployments

- Web app: Vercel
- Bot entrypoint: Render, via the separate `muel-bot` repository

## Local Development

```bash
npm ci
npm run lint
npm run typecheck
npm run dev
```

## Admin dashboard

- `/admin` is the Discord web-login management panel (PKCE S256,
  `identify guilds` scopes, no stored user token): server selection for guilds the user
  administers, then module settings across guild/channel/user layers.
  Setup and design decisions: [docs/admin-discord-login.md](docs/admin-discord-login.md).
