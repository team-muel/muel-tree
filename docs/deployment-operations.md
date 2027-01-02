# Muel Tree Deployment Operations

Last updated: 2026-12-28

## Runtime Boundary

`muel-tree` is the web and Discord Activity surface. It should stay on Vercel.
`muel-bot` is the always-on Discord Gateway process and should stay on Render or
another always-on host.

Product identity is separate from repository identity:

- Muel uses the shared platform, hub, Weave, memory, and service registry.
- Gomdori uses Muel infrastructure but is a separate product with its own route,
  Discord application, OAuth credentials, and game state.

## Current Production

- Production URL: `https://muel-tree.vercel.app`
- Gomdori Activity URL: `https://muel-tree.vercel.app/game`
- Vercel project: `muel-tree`
- Vercel framework: Next.js
- Supabase project ref: `pqzmehtuwnxyspfhyucd`
- Supabase region: `ap-northeast-2`

## Required Vercel Environment Variables

Public browser variables:

- `NEXT_PUBLIC_SITE_URL`
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `NEXT_PUBLIC_WEAVE_DISCORD_CLIENT_ID`
- `NEXT_PUBLIC_GOMDORI_DISCORD_CLIENT_ID`
- `NEXT_PUBLIC_MAFIA_GAME_API_BASE_URL`
- `NEXT_PUBLIC_TOSS_CLIENT_KEY`

Server-only variables:

- `SUPABASE_SERVICE_ROLE_KEY`
- `TOSS_SECRET_KEY`

Admin dashboard (`/admin`, Discord web login) variables — see
`docs/admin-discord-login.md` for the full rollout checklist:

- `NEXT_PUBLIC_MUEL_DISCORD_CLIENT_ID` (public; falls back to
  `NEXT_PUBLIC_WEAVE_DISCORD_CLIENT_ID` while both point at the Muel app)
- `MUEL_ADMIN_SESSION_SECRET` (server-only, 32+ random characters)
- `MUEL_ADMIN_ORIGIN` (server-only, optional https origin;
  `NEXT_PUBLIC_SITE_URL` is the pinned origin when this is unset)
- `MUEL_DISCORD_BOT_TOKEN` (server-only; required to open a guild —
  bot installation, channel list, and member/role verification fail
  closed without it)

Do not put server-only values behind a `NEXT_PUBLIC_` prefix.

### Discord OAuth PKCE rollout

- Both existing Activity applications (Weave and Gomdori) use the Embedded App SDK AUTHORIZE RPC with an in-memory, randomly generated S256 verifier. The exchange endpoint requires that verifier and only uses the registered application client ID; it does not accept client secrets or fall back to the previous exchange.
- Discord supports token endpoint authentication method `none` for S256 authorization-code exchange on confidential **and** public clients. The current release does not require changing Developer Portal Public Client settings. Do not toggle the shared Muel Bot application's settings as part of this rollout.
- Discord requires Public Client for **secretless refresh-token grants**. The current Tree Activity runtime does not expose, persist or use refresh tokens; it retains only access tokens in memory. A future refresh feature requires separate review of that setting, token rotation, storage and revocation; reauthorization remains the supported path.
- The SDK callback returns `code` only and matches its RPC nonce; this is not a redirect callback with an echoed OAuth state. The code verifier is never persisted to storage or sent to Discord AUTHORIZE; the code challenge is sent over the SDK. Discord binds the code to that challenge, and the server submits the verifier only to Discord's token endpoint.
- Already-authorized access tokens are not revoked by this code change. A loaded older Activity bundle that has not yet exchanged its code will receive HTTP 400 for a missing verifier and needs to reload. Test both embedded applications in actual Discord clients (web, desktop and mobile) before removing the now-unused Tree Vercel secret variables. Do not revoke shared Discord credentials or remove secrets from other applications.
- Verify no extra OAuth scopes or new owner authority, no token/authorization-code/verifier logging, explicit first-party Origin or the selected Activity's exact Discord proxy Origin (missing and cross-Activity origins rejected), no-cache token responses, and failure without downgrade when Discord rejects the exchange. Roll back the coherent client/server deployment together if platform compatibility fails; do not add per-request secret fallback.

Official references: [Discord OAuth2 (PKCE and token authentication)](https://docs.discord.com/developers/topics/oauth2), [Embedded App SDK AuthorizeRequest](https://docs.discord.com/developers/developer-tools/embedded-app-sdk#authorizerequest).

## Required Supabase State

The current remote project must expose:

- `mafia` schema through the Data API.
- `service_role` privileges for `mafia` schema, tables, and functions.
- Edge Functions:
  - `auth-exchange`
  - `match-create`
  - `match-join`
  - `match-ready`
  - `match-resolve`
  - `match-start`
  - `match-action`
  - `phase-advance`
  - `health`

For scheduled game progression, prefer Supabase Cron invoking
`phase-advance`. Do not put the game loop inside the Discord bot process.

## Deployment Flow

1. Run local checks:

```powershell
npm run lint
npm run build
```

2. Verify Vercel linkage:

```powershell
Get-Content .vercel\project.json
```

3. Confirm production deploy:

```powershell
vercel deploy --prod
```

4. Verify production routes:

```powershell
Invoke-WebRequest https://muel-tree.vercel.app/
Invoke-WebRequest https://muel-tree.vercel.app/game
```

5. Verify Supabase Edge Functions:

```powershell
supabase functions list --project-ref pqzmehtuwnxyspfhyucd
```

## Discord Activity Checklist

For each product Activity:

- Discord Developer Portal application is product-specific.
- Activity URL points to the product route, for Gomdori:
  `https://muel-tree.vercel.app/game`.
- OAuth redirect URLs match the Activity route and auth exchange flow.
- Vercel has both public client ID and server-only client secret.
- Supabase Edge Function secrets have the matching product client ID and secret.
- The Discord Activity can be opened in a real guild/channel by at least one
  tester account.

## Toss Checklist

For each paid product:

- Use a product-specific Toss app or product-specific key group.
- Keep `NEXT_PUBLIC_TOSS_CLIENT_KEY` public and `TOSS_SECRET_KEY` server-only.
- Verify test payments before switching to real payments.
- Record which route owns payment confirmation.
- Never expose Toss secret keys in browser bundles, logs, or docs.

