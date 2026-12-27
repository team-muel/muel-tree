# Muel management panel / initial locked shell

## Scope (2026-12-27)
MUE-49 (service registry/CTA), MUE-55 (web API/auth boundary), MUE-51 (identity). Product surface lives in Tree; actual Discord commands/gateway/operational delivery remain owned by Bot. No changes to Gomdori, Discord scopes, Bot permissions, data, command registration, providers, billing or live delivery.

Tree landing Muel card links to /muel/admin. The page is a dynamic no-index generic locked landing: no private panel contents, server selector, fake server/stats, functional toggles or token form. It shows planned information architecture and existing command guidance. The real /api/muel/admin/overview GET always returns a private no-store 403 and performs no network/auth/DB query. No production adapter or flag with which to accidentally enable it.

## Verified authority gap
- Tree src/lib/discord.ts authorizes Activity with scope identify. /api/discord/token exchanges the code and S256 verifier using the registered Activity client ID; src/lib/request-security.ts calls /users/@me. This establishes actor identity, not guild admin permission.
- Browser guild_id/channel_id/frame parameters and historical guild_memberships activity statistics cannot authorize management. Current Weave server aggregate route is held for privacy.
- Bot src/scheduledPosts/commandSupport.ts uses real Discord interaction.memberPermissions.has(ManageGuild); announcement/welcome/QOTD commands check guild context and permissions and bind DB reads/updates to actual guild. That proof does not carry over to a browser today. Bot MCP list_guilds is operator stdio, not a browser authorization endpoint. Do not repurpose private archive or Gemini credentials.
- No trustworthy current web guild-admin grant/installation verification found. No real guild list, bot membership, permission, or production data read attempted.

## Phased information architecture
1. **Locked landing (this PR):** Muel style, accessible mobile/desktop sections, exact state disclosure; existing Discord command instructions.
2. **Read-only dashboard:** verified single selected guild, status-only overview and aggregates. YouTube active subscriptions / 24h delivered, failed, uncertain (not raw posts, destination IDs, receipts or errors); recurring announcement enabled/paused counts; daily question/welcome enabled/configured booleans; command availability and alerts with coarse failure categories. No timing or actual values until reliable scoped read adapter and snapshot freshness can be verified. Never infer zero from missing data or present global status as guild-local.
3. **Operational actions (separate user approval):** if needed later, use existing Bot command contracts (repeat reauthorization, guild/channel/role scope, permission checks, confirmation, idempotency, audit metadata). No direct service-role write from browser. Keep mailbox/operator DM and archive completely outside server admin. Gomdori management is a separate product requiring its own game authorization and scope.
4. **Privacy:** retain current hold; no private Discord message/DM/user history, prompts, user identifiers or source bodies, credentials, channel names or raw logs exposed. RLS/service role is not user authorization or zero-access encryption. No broad manager-role bypass.

## Authorization candidates before connecting
Prefer a Bot-signed one-use handoff because existing Discord interaction proves effective ManageGuild permission without new Discord OAuth scopes. Use an explicit guild-only command/context already approved in a later phase, bind short-lived nonce to exact intended guild + verified actor + Muel application + specific view purpose, server-side exchange, secure HttpOnly SameSite cookie, server-owned signing/verification keys, reject replay/expiry and follow through with fresh Discord-side membership/permission checks after issuance and on each protected request. Do not place reusable bearer/secrets in resource URLs, logs or browser storage. No handoff or command registration implemented here.
Alternative: ordinary browser Discord OAuth with state/PKCE, exact registered HTTPS callback/session; explicit user consent for minimal guilds scope and new callback configuration required, still independently verify Muel installation and effective ManageGuild/Admin for selected guild on server. Do not add scopes or configure redirect now.
The prepared server-only factory enforces exact actor/guild, real effective permission bits (ManageGuild or Administrator), membership and installed Muel, 30s maximum proof age, failure-closed strict aggregate shape and second permission check before response. Synthetic tests only; no production adapter bound. Installation permission is not runtime user authority.

## Benchmarks
- https://docs.probot.io/en/dashboard/settings and https://docs.dyno.gg/en/dashboard/settings: server-specific overview, management modules, settings and activity concepts. Both document manager roles with broad bypass, which we deliberately do not copy.
- https://docs.discord.com/developers/topics/oauth2 and https://docs.discord.com/developers/quick-start/getting-started: identity/scopes, installation permissions separate from user permission proof.
- Existing Muel Tree brand/registry-first CTA; no new dependency, paid service or live integration.

No real server data, OAuth call, write, Discord message, live provider call or setting change. Existing Discord command management is the current functional path; actual web authentication and guild data remain blocked.

## Member-left module follow-up (MUE-133)
The separate [member-left panel contract](./muel-member-left-panel.md) builds a deterministic local preview and opt-in, default-disabled first-party Activity-to-Bot service-only queue. The general overview route remains locked. No authenticated standalone browser session, live Home delivery or third-party settings were assumed.
