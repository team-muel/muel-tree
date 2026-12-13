# Personal records during the privacy hold

Discord supplies an identify token. The server validates it against Discord on each personal request. The browser cannot choose the owner. Personal responses use private, no-store. Database errors return a generic retry message. Game authentication, match authority and payment confirmation retain separate paths.

| Route | Permitted data |
| --- | --- |
| GET /api/weave/memo | Direct notes filtered on discord_user_id |
| POST /api/weave/memo | Account save confirmation, 2–1000 trimmed characters and a random v4 UUID reused on retry |
| DELETE /api/weave/memo | Direct note selected by authenticated owner and UUID |
| GET /api/rolling/me | Received notes filtered on target_id, without author IDs |
| GET /api/dreams/me and /api/weave/me | Up to 100 previous dreams through the linked Discord identity |
| GET /api/weave/export | Direct notes and received papers. The browser creates the PDF locally |
| /api/weave/server, /api/weave/feedback, /api/service-events | Paused before authentication, profile creation or database calls |

Legacy automatic memory arrays stay empty. Old clients that omit explicit save confirmation receive HTTP 400. For writes, a matching duplicate returns the original note only when owner and content match. A repeated delete is harmless. Browser activity opens no longer create profile identities or service events. Only the game subscribes to participants.

## Release and recovery

Deploy the Bot privacy hold before enabling new memo writes so the separate ingestion worker stays paused. Check that the direct memo cleanup trigger is installed for prior derived records. A direct note deletion alone cannot establish historical erasure. Verify both paths with synthetic data. Keep global statistics and inferred records paused until there is a verified guild membership check, a recorded processing choice, an approved retention period and a tested deletion path.

Run npm ci, npm run lint, npm run typecheck and npm run build with placeholder public Supabase settings. Lint includes the canon guard and mocked owner route tests. On rollback keep the denied endpoints blocked and the Bot hold in place.
