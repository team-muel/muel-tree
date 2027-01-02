# Admin dashboard: Discord web login

Dyno/Kamibot-style web dashboard at `/admin`, separate from the Discord
Activity surface (`/weave`, `/game`). The flow follows the web-only
contract in `src/lib/muel-web-admin-contract.ts`
(`startWebOAuth` / `finishWebOAuth` / `authorizeWebGuild`):

```text
/admin
  → GET /api/muel/admin/auth/login     (state + PKCE S256 stored server-side,
                                        browser cookie = opaque handle, 5 min)
  → discord.com/oauth2/authorize       (scope: exactly identify guilds)
  → GET /api/muel/admin/auth/callback  (iss must be https://discord.com,
                                        atomic single-use transaction consume,
                                        code + code_verifier, no client_secret)
  → server-side session row            (browser cookie = opaque session id,
                                        absolute expiry min(30 min, expires_in),
                                        no refresh token stored or used)
  → GET /api/admin/guilds              (only guilds the user administers,
                                        annotated with bot presence)
  → GET /api/admin/guilds/[guildId]/bot-settings   (verified bot + live admin)
  → PUT /api/admin/guilds/[guildId]/bot-settings   (one change, re-verified)
```

## What the panel edits

The screen shows and edits the settings muel-bot actually reads, the same
rows its Discord commands write:

| Card | Table | Discord command |
| --- | --- | --- |
| 환영 인사 | `muel_welcome_configs` | `/환영` |
| 오늘의 질문 | `muel_qotd_configs` | `/오늘의질문` |
| 반복 공지 (웹 편집 준비 중) | `muel_announcements` | `/반복공지` |

Recurring notice web editing is **OFF by default** (`MUEL_ADMIN_RECURRING_NOTICES_ENABLED` must be exactly `true` to activate). Keep it unset until the atomic edit/claim migration, fenced Bot deployment and paired Tree fix are independently verified and approved. The panel shows 준비 중; the server refuses every announcement mutation before reading/writing announcements, and omits announcement data from the view. This does not switch off Discord commands or the real scheduler. Welcome and QOTD remain editable once normal panel authentication is ready.

- The change shape is `botSettingsChangeSchema` in
  `src/config/bot-settings.ts`; the guild id comes only from the path and
  passes `requireAdminGuild` on every read and write. RLS does not protect
  these writes (the server uses the service role), so that check is the gate.
- Each save carries the `updated_at` it was based on. If the row changed in
  the meantime (another admin, or a Discord command) the save returns 409
  and the newer row is shown; nothing is overwritten.
- Saving into a channel where the bot lacks the needed permissions is refused.
- `src/lib/muel-schedule.ts` is a port of muel-bot's schedule code. Change
  both together.
- Adding or reviewing questions stays in Discord.

The three-layer module registry, its API (`…/settings`) and resolver below
are kept, but the screen does not show them: muel-bot reads none of those
values yet, so a saved switch would do nothing.

## Who gets a session

The callback issues a session only if the account is a live admin of at
least one server that has Muel. Anyone else is sent to an invite page, no
session is stored, and the access token is revoked. Limits, enforced in the
database by the admission functions: 64 pending logins (4 KiB, 5 minutes),
64 sessions (8 KiB, 30 minutes), 2 sessions per account, no eviction. One
address can start 8 logins per 5 minutes per server instance.

Invite links request only what the three features use; after inviting, the
admin presses a recheck button and installation is verified again.

## Decisions

### Server-owned sessions, opaque cookies, no refresh

- The browser never holds a Discord token or PKCE verifier. Cookies
  carry only opaque 43-char ids: a pending-transaction handle during
  login (5-minute lifetime) and a session id afterwards.
- Pending transactions and sessions live in the shared Supabase store
  (`src/lib/admin/auth-store.ts`, tables in muel-bot's
  `supabase/migrations/20270102030000_muel_admin_auth.sql`), keyed by SHA-256
  hashes of the opaque ids with AES-256-GCM sealed payloads
  (`MUEL_ADMIN_SESSION_SECRET`). A database read alone exposes neither
  verifier nor access token.
- Transaction consumption is one atomic `DELETE ... RETURNING` filtered
  by handle hash + state hash + expiry, so exactly one callback across
  all instances can obtain the verifier. Sessions can be invalidated
  server-side at any time by deleting the row (logout does this, plus
  best-effort access-token revocation), independent of the browser.
- **No refresh token is stored or used.** Session expiry is absolute:
  `min(30 minutes, Discord expires_in)`, enforced by the contract, the
  store row, and the cookie `Max-Age`. Expiry means signing in again.
- If the auth store is unavailable (migration not applied, database
  down), login and guild access fail closed with a setup/unavailable
  state. There is no fallback to cookie-held tokens.

### PKCE S256 + public-client exchange

- Every login generates a fresh `code_verifier`; only the S256
  `code_challenge` is sent to Discord. `plain` is never used.
- The token exchange sends `client_id`, `code`, `redirect_uri`, and
  `code_verifier` — no `client_secret` anywhere in this flow. Discord
  accepts auth method `none` for an authorization-code exchange with an
  S256 verifier; because there is no refresh grant, the Developer
  Portal **Public Client** toggle is not required for this flow
  (leaving it as-is either way is fine).
- The callback path is fixed by the contract:
  `/api/muel/admin/auth/callback`, on an **https** origin. Plain-http
  local dev cannot complete login; use an https preview/tunnel origin
  registered in the portal, or pin `MUEL_ADMIN_ORIGIN` to production
  (login then lands on production — the session cookie is host-only).
- The callback requires `iss` to be present and exactly
  `https://discord.com`; a missing or different issuer is rejected
  before the transaction is consumed or the code exchanged. The granted
  scope must be exactly `identify guilds` — extra scopes are rejected.
- The existing Activity exchange (`/api/discord/token`, `identify` only)
  is untouched by this change.
- Mutations additionally require a same-origin `Origin` header.

### Scopes: `identify guilds`, not `guilds.members.read`

| Scope | Decision | Why |
| --- | --- | --- |
| `identify` | request | Who is signed in (id, username, avatar). No email. |
| `guilds` | request | `/users/@me/guilds` returns each guild's `owner` flag and the user's computed `permissions` bitfield — exactly the admin gate (owner / ADMINISTRATOR `0x8` / MANAGE_GUILD `0x20`) and the server-selection list. |
| `guilds.members.read` | **not** request | A member object carries role ids, not permissions, so it cannot decide admin status alone; deciding would still need the guild's role list. It widens consent for no decision value. |
| `guilds.join`, `email`, `role_connections.write` | not request | Not needed; the last is also incompatible with PKCE. |

The guild list is fetched **live on every admin request** and checked
through `authorizeWebGuild`, so a revoked role or a guild the user left
stops passing the gate immediately. The session alone never grants
admin rights, and guilds the user merely belongs to are never returned
to the browser.

### Bot installation is required to open a guild (fail-closed)

Opening a guild (detail read or settings write) requires all of:

1. live OAuth admin permission for that guild,
2. **verified bot installation** via the bot token
   (`GET /guilds/{id}`), and
3. live role recomputation (`GET /guilds/{id}/members/{userId}` +
   `GET /guilds/{id}/roles`; @everyone role id = guild id) still
   showing admin. A bot-confirmed non-member fails closed.

If bot installation cannot be verified — `MUEL_DISCORD_BOT_TOKEN` not
configured (503 `bot_not_configured`), bot absent from the guild (403
`bot_absent`), or Discord unreachable (502 `bot_unavailable`) — guild
reads and writes are refused. There is no pre-configuration saving and
no unverified channel row: channel-scoped writes additionally require
the guild's live channel list (`GET /guilds/{id}/channels`); if that
list cannot be fetched, membership is unknown and the write (including
resets) fails closed with 502 `channel_list_unavailable`, and a channel
that belongs to another guild is rejected with 400
`channel_not_in_guild`. The server-selection list still annotates
`botPresent` per guild (`null` when uncheckable, never guessed) so the
UI can show which guilds need the bot invited first.

Trade-off, stated plainly: putting the bot token in the web app's env
widens its blast radius (Vercel env + server code) compared with keeping
it only on the bot host. It is nevertheless required for guild access,
because without it neither installation, live roles, nor channel
membership can be verified. The bot must still re-validate
`channel.guild_id` before acting on a stored channel row; configuration
is not proof.

### Three setting layers and the guild ceiling

Registry: `src/config/admin-modules.ts` (client-safe, no I/O). The API
validates module, setting, scope, and value shape against it; clients
cannot invent keys. Storage: `muel_admin_settings`
(`supabase/migrations/005_admin_settings.sql`), one row per
`(guild, scope_type, scope_id, module, setting)`:

- **guild** — server default, `scope_id = guild_id`
- **channel** — per-channel override and channel-type designation
- **user** — personal layer; `scope_id` is derived from the session and a
  mismatched client value is rejected, so admins can only write their own

Each setting declares its own precedence: gating settings resolve
channel → user → guild (a channel opt-out wins), preference settings
resolve user → guild (personal choice wins). Gating settings
(`gating: true`, the boolean `enabled` module gates) additionally obey
a **guild ceiling**: if the guild layer resolves to off (stored guild
row, else the registry default), a channel or personal "on" cannot
re-enable the module — narrower layers may only narrow a guild-enabled
module. The stored narrower row is kept, so enabling the guild later
applies it without re-entry. Non-gating settings keep plain precedence.

`value: null` deletes the row, resetting to the registry default. Reads
return guild rows, all channel rows for the guild, and only the
caller's own user rows.

Channel types (`commands`, `logs`, `announcements`, `notifications`,
`tts`, `support`, `diary`) are stored as module `channels`, setting
`type`, channel scope. No row = unassigned; type is never inferred from
a channel name.

Skeleton modules: `member-logs`, `notifications`, `commands`. Storing a
value does not by itself enable bot behavior; muel-bot consuming these
keys is separate work. Sub-bots and studio surfaces are out of scope.

### Privacy hold

Untouched. This dashboard stores operator configuration, pending OAuth
transactions (5 minutes), and short-lived admin sessions (30 minutes)
only — no community content, no memory, no statistics — and does not
read or write any table behind the privacy hold. It must not be used to
route around the hold.

## Rollout checklist

Status key: **[code]** done in this branch · **[external]** needs a human
with portal/Vercel/Supabase access · **[verify]** manual check with a real
Discord account. Nothing below records secret values — env vars are named
only, and values must never be pasted into this doc, PRs, or chat.

Merging to master deploys production, and the panel is on as soon as the
three parts below are in place. So they come first: portal redirect, Vercel
env, auth migration, then merge. Each part fails closed on its own.

### 1. Discord Developer Portal — Muel application **[external]**

Use the same application the bot runs as (the one whose client id the
`NEXT_PUBLIC_MUEL_DISCORD_CLIENT_ID` / `NEXT_PUBLIC_WEAVE_DISCORD_CLIENT_ID`
fallback already points at). Do not create a second app for the dashboard.

- [ ] OAuth2 → Redirects: add the callback for **every https origin that
      will serve `/admin`**, byte-exact, no trailing slash:
  - production: `https://muel-tree.vercel.app/api/muel/admin/auth/callback`
    (confirm this is still the production domain first — if a custom
    domain replaced it, register that origin instead, and keep
    `NEXT_PUBLIC_SITE_URL` / `MUEL_ADMIN_ORIGIN` in sync, see §2);
  - preview: only a *stable* preview domain can be registered. Ephemeral
    per-deployment preview URLs cannot each be added — either skip admin
    login on previews or pin `MUEL_ADMIN_ORIGIN` to production, knowing
    login then lands on production (the session cookie is host-only).
  - Plain-http localhost cannot be used: the contract requires https.
- [ ] Public Client: not required for this flow (no refresh grant).
      Do not toggle it as part of this rollout either way without a
      separate decision for the shared application.
- [ ] Do **not** remove or edit the existing Activity redirect URIs, do
      not reset the client secret or bot token for this rollout, and do
      not change bot permissions/intents — the dashboard needs none of
      that. Scopes (`identify guilds`) are requested in the authorize
      URL, not configured in the portal.

### 2. Vercel environment variables (names only) **[external]**

Set in the `muel-tree` Vercel project. Blank values count as unset.
Redeploy after changing any `NEXT_PUBLIC_*` var (inlined at build time);
server-only vars also need a redeploy to reach running functions.

| Name | Required | Exposure | Notes |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_MUEL_DISCORD_CLIENT_ID` | yes* | public | Muel application client id (snowflake). *May be omitted only while the fallback below points at the same app. |
| `NEXT_PUBLIC_WEAVE_DISCORD_CLIENT_ID` | existing | public | Fallback client id when the row above is unset/blank. |
| `MUEL_ADMIN_SESSION_SECRET` | yes | **server-only** | 32+ random characters; seals auth-store payloads. Rotating it invalidates every pending transaction and admin session (fail-closed re-login). Never `NEXT_PUBLIC_`. |
| `MUEL_ADMIN_ORIGIN` | optional | server-only | Pins the canonical https origin the redirect URI is derived from. Bare `https://host` origin; a path is ignored, an http or scheme-less value fails closed as misconfiguration. |
| `NEXT_PUBLIC_SITE_URL` | existing | public | Used as the pinned origin when `MUEL_ADMIN_ORIGIN` is unset — so in production the redirect URI is derived from this even if nobody sets the admin var. Keep it equal to the registered production https origin. |
| `MUEL_DISCORD_BOT_TOKEN` | **yes for guild access** | **server-only** | Bot installation, channel list, member/role verification. Login is unavailable without it, because eligibility cannot be checked. Same token as the bot host; rotating it means updating both places. |
| `NEXT_PUBLIC_SUPABASE_URL` | existing | public | Auth + settings stores. |
| `SUPABASE_SERVICE_ROLE_KEY` | existing | **server-only** | Auth + settings store access behind the route guard. |

- [ ] Production scope: required rows set; `MUEL_ADMIN_ORIGIN` either
      unset (relying on `NEXT_PUBLIC_SITE_URL`) or equal to the
      registered production origin — not both pointing at different hosts.
- [ ] Preview scope: decide deliberately. Copying production values makes
      preview logins land on the pinned/production origin; leaving the
      admin vars unset makes `/admin` show its setup state on previews.
      Either is fine; an accidental mix is not.
- [ ] **[verify]** Open `/admin` before logging in: with env complete it
      shows the Discord login button; with anything missing it lists the
      missing **names** and login returns 503. No value is ever rendered.

### 3. Migration **[external]**

- [ ] Apply muel-bot's `20270102030000_muel_admin_auth.sql`. It creates the
      two auth tables, the admission functions and a 5-minute purge job, and
      is safe to re-run. Do not run anything from this repo's folder (see
      `supabase/migrations/README.md`).
- [ ] `005_admin_settings.sql` (module layers) is not needed for this release.
- [ ] Before the migration, login returns 503 `auth_store_unavailable`.
- [ ] Rollback: unschedule `muel_admin_auth_purge`, drop the functions and
      the two tables. That only forces re-login.

### 4. Manual verification with a real Discord account **[verify]**

Not covered by automated tests (they mock Discord/Supabase):

- [ ] Login from `/admin`; consent screen requests only `identify` and
      `guilds` (no email, no member read). Denying consent lands back on
      `/admin?error=denied`.
- [ ] Server list shows only guilds where the account is owner /
      ADMINISTRATOR / MANAGE_GUILD; a guild where it is a plain member
      never appears, and opening its id directly returns 403.
- [ ] A guild without the bot shows as not manageable and cannot be
      opened or saved; after inviting the bot it opens with the channel
      list and role-verified state.
- [ ] Save each card on the Home server and confirm the matching Discord
      command shows the same values, then change one in Discord and confirm
      a stale save in the panel is refused.
- [ ] Demote/remove the account's admin role (or leave a test guild) and
      confirm the next request loses access without re-login.
- [ ] Wait past 30 minutes (or shorten in a test deployment) and confirm
      the session ends and re-login is required — no silent refresh.
- [ ] Logout, then confirm `/api/admin/guilds` returns 401, the session
      cookie is gone, and replaying the old cookie value still returns
      401 (server row deleted).

### 5. Known limits to accept or revisit with real usage

- The existing `/api/*` middleware rate limit (30 req/min/IP) also covers
  the admin routes; each guild view/save re-checks Discord live, so
  heavy clicking can hit it.
- Sessions are capped at 30 minutes with re-login; that is a deliberate
  security decision, not a bug.
- Module-layer values (`…/settings`) do not change bot behavior; muel-bot
  consuming those keys is separate work.

### Rollback (whole feature)

Remove `MUEL_ADMIN_SESSION_SECRET` (or the client id) from Vercel and
redeploy: `/admin` returns to its setup state and auth routes 503, with
no code change. Full removal = revert the branch's routes; stored
settings rows are inert configuration and auth rows expire within
30 minutes.

## Failure behavior

| Case | Result |
| --- | --- |
| Env missing | `/admin` setup state; auth routes 503 `admin_not_configured` |
| User denies consent | Redirect `/admin?error=denied` |
| `iss` missing or not `https://discord.com` | Redirect `error=invalid_issuer`; transaction not consumed, code never exchanged |
| State mismatch / expired or replayed transaction | Redirect `error=exchange_failed`; code never exchanged twice |
| Granted scopes not exactly `identify guilds` | Redirect `error=exchange_failed`; no session |
| Auth store unavailable (migration missing / DB down) | Login 503 / redirect `error=auth_store_unavailable`; guild routes 503; no cookie-token fallback |
| Session expired (30-min cap) or invalidated server-side | 401 `login_required`, cookie cleared; sign in again (no refresh) |
| Not a guild admin (live check, incl. bot-confirmed non-member) | 403 `not_guild_admin`; guild not listed |
| Bot token not configured | Setup state; login 503 |
| No administered server has Muel | Redirect `error=no_muel_server`; no session, token revoked |
| Login store or account limit reached | Redirect `error=login_busy` / `error=too_many_sessions`; nothing evicted |
| Row changed since it was read | 409 `conflict` with the newer settings; nothing written |
| Bot absent from guild | Guild read/write 403 `bot_absent`; list annotates `botPresent: false` |
| Bot check unavailable (Discord error) | Guild read/write 502 `bot_unavailable` |
| Channel list fetch fails (bot otherwise verified) | Read shows channels unknown; channel writes 502 `channel_list_unavailable`, nothing stored |
| Channel id not in guild (incl. another guild's channel) | 400 `channel_not_in_guild`, nothing stored |
| Pinned origin malformed or http | Setup state naming the env vars; login 503 |
| Cross-origin mutation | 403 `forbidden_origin` |
| Settings table not migrated | Reads show setup state; writes 503 `settings_store_unavailable` |
| Discord API down | 502 `discord_unavailable`; no partial admin grant |

## Regression analysis

New routes only (`/admin`, `/api/admin/*`, `/api/muel/admin/auth/*`), one
config registry, two new tables. No existing route, Activity
auth, or privacy-hold path is modified. The only shared-code touchpoints
are read-only imports (`getServerSupabase`, `zod`, the web contract).
Rollback = remove the routes; stored settings rows are inert
configuration and auth rows expire on their own.


### Auth admission bounds (pre-seal)

Field caps are UTF-8 JSON-encoded byte counts including quotes/escapes, not raw characters. Pending: state/verifier 45 each, clientId 24, redirectUri 1026, returnTo 1538, expiresAt 16 numeric digits. The redirect and return path retain their existing validation. Session: actorId/user.id 24 each, accessToken 4098, username/globalName 386 each (nullable globalName), avatar 130 (nullable), expiresAt 16 numeric digits. Fixed-schema projection excludes extra fields. No truncation of tokens or state. Worst-case JSON payloads are 2,768/5,155 bytes; GCM 12-byte IV + 16-byte tag + two delimiters and unpadded base64url expansion yield 3,731/6,914 bytes, below approved 4/8 KiB caps. Both predicted and actual sealed length are checked before RPC.

Admission refusals emit count-only structured events by kind/reason, distinguishing byte, global row, account row, local source throttling, duplicate, invalid and unavailable. No identifiers, tokens, source values or payload enter these events. The existing raw-forwarded-header limiter is process-local (8 starts per 5 minutes), **not** a durable or verified source admission guarantee. Durable source limit 4/pseudonym treatment remains an activation gate requiring separate decision; no new source values are stored or processed by this change. Production retention/aggregation of count events and the first 7-day review remain operational verification tasks.
