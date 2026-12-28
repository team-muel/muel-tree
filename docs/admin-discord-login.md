# Admin dashboard: Discord web login

Dyno/Kamibot-style web dashboard at `/admin`, separate from the Discord
Activity surface (`/weave`, `/game`). Flow:

```text
/admin
  → GET /api/admin/auth/login        (state + PKCE S256, sealed cookie)
  → discord.com/oauth2/authorize     (scope: identify guilds)
  → GET /api/admin/auth/callback     (code + code_verifier, no client_secret)
  → identify + guilds read once, user token dropped
  → sealed httpOnly session cookie   (user id + guild ids, 30 min, no token)
  → GET /api/admin/guilds            (re-checked live with the bot token)
  → GET /api/admin/guilds/[guildId]  (live role check, channels, settings)
  → PUT /api/admin/guilds/[guildId]/settings   (one setting, one layer)
```

## Decisions

### PKCE S256, no stored token

- Every login generates a fresh `code_verifier`; only the S256
  `code_challenge` is sent to Discord. The exchange sends `client_id`,
  `code`, `redirect_uri`, and `code_verifier`, never a `client_secret`.
- Per the 2026-12-28 decision (MUE-135/136) there is no refresh grant and
  no refresh-token storage: when the session expires the admin signs in
  again. **Public Client is therefore not needed for this flow.**
- The access token is used inside the callback for `/users/@me` and
  `/users/@me/guilds`, then dropped. It is not written to a cookie, the
  database, or a log. It is also not revoked: Discord revokes the whole
  authorization with it, which would end the user's Activity login too.
- `state` is compared in constant time, the pending verifier/state live in
  a sealed 10-minute httpOnly cookie, and a present `iss` parameter must
  equal `https://discord.com`. Replaying a callback fails because Discord
  accepts an authorization code once.
- Session: AES-256-GCM sealed httpOnly `SameSite=Lax` cookie holding the
  user id/profile and the ids of guilds administered at login (max 100).
  Expiry (30 minutes) is checked on the server. Mutations additionally
  require a same-origin `Origin` header.
- Limit: the session is stateless, so logout clears the browser's cookie
  but cannot invalidate a copy of it before its 30 minutes are up. Admin
  rights are still re-checked live on every request with that copy.
- The existing Activity exchange (`/api/discord/token`, `identify` only)
  is untouched by this change.

### Scopes: `identify guilds`, not `guilds.members.read`

| Scope | Decision | Why |
| --- | --- | --- |
| `identify` | request | Who is signed in (id, username, avatar). No email. |
| `guilds` | request | `/users/@me/guilds` returns each guild's `owner` flag and the user's computed `permissions` bitfield — used once at login to pick candidate servers (owner / ADMINISTRATOR `0x8` / MANAGE_GUILD `0x20`). |
| `guilds.members.read` | **not** request | A member object carries role ids, not permissions, so it cannot decide admin status alone; deciding would still need the guild's role list. It widens consent for no decision value. |
| `guilds.join`, `email`, `role_connections.write` | not request | Not needed; the last is also incompatible with PKCE. |

### Admin identification: live roles through the bot token

`MUEL_DISCORD_BOT_TOKEN` is required. On every admin request the server
asks Discord, as the bot:

- `GET /guilds/{id}`: is the bot installed, who owns the guild, and what
  permissions does each role carry;
- `GET /guilds/{id}/members/{userId}`: is the signed-in user a member right
  now, and which roles do they hold.

Owner, ADMINISTRATOR, or MANAGE_GUILD passes. A removed role, a changed
role permission, leaving the guild, or removing the bot stops the very next
request. If Discord does not answer, the request is refused as
`discord_unavailable`; it is neither allowed nor reported as "not an
admin". The guild ids stored at login only narrow which guilds are checked.
Someone promoted after login signs in again to see the new server.

Channel rows are saved only after the channel is found in that guild's live
channel list. muel-bot must still re-validate `channel.guild_id` before
acting on a stored row.

Trade-off: putting the bot token in the web app's env widens its blast
radius (Vercel env + server code) compared with keeping it only on the bot
host. In exchange no user token is stored anywhere and no session table is
needed.

### Three setting layers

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
resolve user → guild (personal choice wins). `value: null` deletes the
row, resetting to the registry default. Reads return guild rows, all
channel rows for the guild, and only the caller's own user rows.

Channel types (`commands`, `logs`, `announcements`, `notifications`,
`tts`, `support`, `diary`) are stored as module `channels`, setting
`type`, channel scope. No row = unassigned; type is never inferred from
a channel name.

Skeleton modules: `member-logs`, `notifications`, `commands`. Storing a
value does not by itself enable bot behavior; muel-bot consuming these
keys is separate work. Sub-bots and studio surfaces are out of scope.

### Privacy hold

Untouched. This dashboard stores operator configuration only — no
community content, no memory, no statistics — and does not read or write
any table behind the privacy hold. It must not be used to route around
the hold.

## Rollout checklist

Status key: **[code]** done in this branch · **[external]** needs a human
with portal/Vercel/Supabase access · **[verify]** manual check with a real
Discord account. Nothing below records secret values — env vars are named
only, and values must never be pasted into this doc, PRs, or chat.

Current state of this branch: **[code]** routes, registry, migration SQL
copy, and automated tests (`npm run typecheck`, `npm run lint`, which runs
the privacy + admin suites). **[external]** Developer Portal, Vercel env,
and the canonical migration are *not* done by merging this branch.
**[verify]** No real-account login has been exercised yet.

Order matters: portal + env first (login), migration second (saving),
manual verification last. Each stage fails closed on its own, so a partial
rollout shows a setup state instead of a broken dashboard.

### 1. Discord Developer Portal — Muel application **[external]**

Use the same application the bot runs as (the one whose client id the
`NEXT_PUBLIC_MUEL_DISCORD_CLIENT_ID` / `NEXT_PUBLIC_WEAVE_DISCORD_CLIENT_ID`
fallback already points at). Do not create a second app for the dashboard.

- [ ] OAuth2 → Redirects: add the callback for **every origin that will
      serve `/admin`**, byte-exact, no trailing slash:
  - production: `https://muel-tree.vercel.app/api/admin/auth/callback`
    (confirm this is still the production domain first — if a custom
    domain replaced it, register that origin instead, and keep
    `NEXT_PUBLIC_SITE_URL` / `MUEL_ADMIN_ORIGIN` in sync, see §2);
  - local dev: `http://localhost:3000/api/admin/auth/callback`
    (adjust the port if `next dev` runs elsewhere);
  - preview: only a *stable* preview domain can be registered. Ephemeral
    per-deployment preview URLs cannot each be added — either skip admin
    login on previews or pin `MUEL_ADMIN_ORIGIN` to production, knowing
    login then lands on production (the session cookie is host-only).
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
| `MUEL_ADMIN_SESSION_SECRET` | yes | **server-only** | 32+ random characters; seals the session cookie. Rotating it invalidates every admin session (fail-closed re-login). Never `NEXT_PUBLIC_`. |
| `MUEL_ADMIN_ORIGIN` | optional | server-only | Pins the canonical origin the redirect URI is derived from. Bare `https://host` origin; a path is ignored, a scheme-less value fails closed as misconfiguration. |
| `NEXT_PUBLIC_SITE_URL` | existing | public | Used as the pinned origin when `MUEL_ADMIN_ORIGIN` is unset — so in production the redirect URI is derived from this even if nobody sets the admin var. Keep it equal to the registered production origin. |
| `MUEL_DISCORD_BOT_TOKEN` | yes | **server-only** | Live member/role check, bot presence, channel list (trade-off above). Same token as the bot host; rotating it means updating both places. |
| `NEXT_PUBLIC_SUPABASE_URL` | existing | public | Settings store. |
| `SUPABASE_SERVICE_ROLE_KEY` | existing | **server-only** | Settings store access behind the route guard. |

- [ ] Production scope: required rows set; `MUEL_ADMIN_ORIGIN` either
      unset (relying on `NEXT_PUBLIC_SITE_URL`) or equal to the
      registered production origin — not both pointing at different hosts.
- [ ] Preview scope: decide deliberately. Copying production values makes
      preview logins land on the pinned/production origin; leaving the
      admin vars unset makes `/admin` show its setup state on previews.
      Either is fine; an accidental mix is not.
- [ ] Development scope / `.env.local`: same names, localhost origin
      registered in §1. `.env.local.example` lists the names with empty
      values.
- [ ] **[verify]** Open `/admin` before logging in: with env complete it
      shows the Discord login button; with anything missing it lists the
      missing **names** and login returns 503. No value is ever rendered.

### 3. `muel_admin_settings` migration **[external]**

- [ ] Do **not** run `supabase db push` from this repo — per
      `supabase/migrations/README.md` this folder is not the CLI migration
      history. Copy `supabase/migrations/005_admin_settings.sql` into
      muel-bot's `supabase/migrations/` under that repo's next migration
      name/numbering and apply it through the canonical history.
- [ ] The SQL is idempotent (`if not exists`) and safe to re-run, but
      `create table if not exists` will not retrofit constraints onto a
      pre-existing table — after applying, confirm in Supabase that the
      table has: primary key `(guild_id, scope_type, scope_id,
      module_key, setting_key)`, the scope/snowflake/key/value checks,
      RLS enabled with **no** anon/authenticated policies, and the
      `updated_at` trigger.
- [ ] Before the migration: login and server selection work, guild detail
      reports `settingsStore: "unavailable"`, saves return 503
      `settings_store_unavailable`. After: detail reports `"ready"` and a
      save/reset round-trip succeeds (see §4).
- [ ] Rollback for this stage is dropping the table through the same
      canonical history; that discards stored settings, so export rows
      first if any were saved. The dashboard degrades to the
      pre-migration setup state on its own.

### 4. Manual verification with a real Discord account **[verify]**

Not covered by automated tests (they mock Discord/Supabase):

- [ ] Login from `/admin`; consent screen requests only `identify` and
      `guilds` (no email, no member read). Denying consent lands back on
      `/admin?error=denied`.
- [ ] Server list shows only guilds where the account is owner /
      ADMINISTRATOR / MANAGE_GUILD; a guild where it is a plain member
      never appears, and opening its id directly returns 403.
- [ ] A server without the bot does not appear, and opening its id directly
      returns 403.
- [ ] Save and reset ("기본값으로") at each layer — guild, channel
      (including a channel-type designation), user — and confirm the
      resolved value/source line follows the per-setting precedence.
- [ ] Demote/remove the account's admin role (or leave a test guild) and
      confirm the next request loses access without re-login.
- [ ] Logout, then confirm `/api/admin/guilds` returns 401 and the
      session cookie is gone.
- [ ] After 30 minutes the next action asks for a new sign-in.
- [ ] The same account's Weave Activity login still works after signing in
      and out of the dashboard.
- [ ] Privacy notice updated for the `guilds` scope and admin-settings
      storage before public launch. Existing copy was deliberately not
      rewritten by the skeleton change.

### 5. Known limits to accept or revisit with real usage

- The existing `/api/*` middleware rate limit (30 req/min/IP) also covers
  `/api/admin/*`; each guild view/save re-checks Discord live, so heavy
  clicking can hit it.
- Storing a setting does not enable bot behavior; muel-bot consuming
  these keys (and re-validating `channel.guild_id` at use time) is
  separate work.

### Rollback (whole feature)

Remove `MUEL_ADMIN_SESSION_SECRET` (or the client id) from Vercel and
redeploy: `/admin` returns to its setup state and auth routes 503, with
no code change.
Full removal = revert the branch's routes; stored settings rows are inert
configuration.

## Failure behavior

| Case | Result |
| --- | --- |
| Env missing | `/admin` setup state; auth routes 503 `admin_not_configured` |
| User denies consent | Redirect `/admin?error=denied` |
| State mismatch / expired pending cookie | Redirect `error=invalid_state`; code never exchanged |
| Granted scopes missing `guilds` | Redirect `error=missing_scope`; no session |
| Session expired or malformed | 401 `login_required` |
| Guild list unreadable at login | Redirect `error=exchange_failed`; no session |
| Not an admin by live roles, or no longer a member | 403 `not_guild_admin`; guild not listed |
| Bot not in the guild | 403 `bot_absent`; guild not listed |
| Discord does not answer a live check | 502 `discord_unavailable`; list reports `unchecked` |
| Channel list fetch fails | Channels shown as unknown; channel writes 502 |
| Channel id not in guild | 400 `channel_not_in_guild` |
| Pinned origin malformed (scheme-less etc.) | Setup state naming the env vars; login 503 |
| Cross-origin mutation | 403 `forbidden_origin` |
| Settings table not migrated | Reads show setup state; writes 503 `settings_store_unavailable` |


## Regression analysis

New routes only (`/admin`, `/api/admin/*`), one new config registry, one
new table. No existing route, copy, Activity auth, or privacy-hold path
is modified. The only shared-code touchpoints are read-only imports
(`getServerSupabase`, `zod`). Rollback = remove the routes; stored
settings rows are inert configuration.
