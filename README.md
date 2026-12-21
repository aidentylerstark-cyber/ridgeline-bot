# Pulsify Discord

Pulsify's Discord bot serves one configured guild. It runs separately from the web app. The bot uses public Pulsify endpoints for music data. It does not need the website's database credentials.

Staff manage the merch forum manually. The bot keeps the storefront link and merch mail desk. Artist approval records the artist identity without updating shop posts, stock or tags.

## Before rollout

1. Use Node 24 and a separate Discord application and guild for staging. Set `GUILD_ID` explicitly. The fallback points at the real Pulsify server. Set `DISCORD_TOKEN` in the service's secret settings only. Never post a token in chat, a commit or a ticket.
2. Enable Server Members and Message Content privileged intents. Invite with bot and application command scopes. Give the bot visibility, history, posting, file, embed and pin access in the rooms it uses. Ticket permissions and role assignments require Manage Channels and Manage Roles. Forum cards use Manage Threads. Audit attribution and invite tracking require View Audit Log and Manage Server respectively. Keep staff administrator roles above the bot and grant only necessary permissions. The bot must outrank the ordinary roles it grants.
3. Run `npm ci`, `npm run typecheck`, `npm test` and `npm audit`. Tests use fake users, stubbed Discord login, mock feeds and a temporary SQLite directory. Never use production credentials for tests.
4. On Railway use the repository Dockerfile, a single always-on replica and a persistent volume at `/data`. Set `BOT_DATA_DIR` only to override the detected mount path. Without a volume, state in `.data` will be lost on redeploy. Keep the volume private and backed up. SQLite stores IDs, counters, mappings and delivery state. The lock prevents overlapping workers on the same filesystem only. Stop any other host or Replit instance using this bot identity before cutover.
5. The configured HTTP readiness check is `/ready`. The bot responds 503 until Discord is ready, the guild is available, the roster has loaded and commands are registered. `/live` checks the process alone. Check `/status` for individual feature issues.

## Persistent state and recovery

Use a dedicated volume mounted at `/data` on the bot service. Keep the database service's own volume separate. Preserve any existing SQLite files before replacing a running container. Move a consistent backup while the writer is stopped. Once the mount is in place, set `BOT_REQUIRE_VOLUME=true` so the bot refuses to start on temporary storage if the volume goes missing. Look for `Storage volume initialized` on first startup and `Storage volume restored` after a restart.

Keep reviewed role and destination IDs in the service variables. The bot checks private destinations on startup and every 15 minutes. Counts of failures go to the process log. Use the administrator audit for details. A passing HTTP readiness probe alone only confirms the connection and startup.

On a fresh database, the radio worker looks for one matching bot card in the latest 100 messages, and the chart worker checks for an existing edition. Missing history permissions, ambiguous radio cards or an unrecognized history stop publication for review. The releases feed seeds the current catalogue silently. New music posts suppress push notifications and mentions. See `/status` for stale feeds.

## Existing Pulsify server

The server owner and Discord administrators can run **/audit** for an ephemeral text attachment. The bot checks access again before returning the report. Keep it private. It contains administrator and staff IDs, role permissions and channel overrides. It checks the public guide pins, private reporting destinations, recognized mail and partner rooms, duplicate names and feed sync times. Public text channels with no last message ID or one older than 90 days are listed for manual review. A quiet channel can still serve a purpose.

The audit reads channel metadata and the public guide pins. It skips threads, private message histories, form submissions and delivery tests. A successful sync can mean there was nothing new to post. Missing member data or saved state is marked in the report. Neither `/audit` nor `/status` saves bindings or changes Discord configuration. Both reply privately to the requester.

Run `npm run setup:permissions` in a trusted environment with the guild selected to inventory roles, private destinations, legacy partner bindings and configuration problems. With a production image, use `node dist/setup/audit-permissions.js`. The CLI connects to Discord and prints the same report. Use the worker volume for saved bindings and sync times. It opens existing SQLite state read-only and never initializes missing storage. The former reset and owner scripts only produce this report. Assign administrator roles manually. Review who has Administrator, especially GTA:W Staff. Discord administrators bypass all room restrictions.

After deploying, the Discord server owner can run **/setup**. Review every role ID and room in the private preview before applying it. The preview expires after five minutes. It binds the listed role IDs, restricts the existing mail archive, creates or reuses the four community rooms, pins the guide and activates the feeds. It does not grant administrator roles, delete history or provision an entire empty server. Review partial failures with **/status** and preview again. Explicit environment IDs take precedence. Verify employee records and previous mail logs separately. Older transcripts lost before this release cannot be recreated from missing channels.

| Room | Behavior |
| --- | --- |
| #start-here | One pinned guide for genres, artist verification, business partnerships, employee access, bookings, promotion and FAQs |
| #out-now | Checks every five minutes. Seeds the existing catalog silently and groups up to six new releases per post from the last 72 hours. |
| #the-pulsify-10 | Checks for completed editions every 30 minutes. Posts the latest final chart once per edition. |
| #on-air | Updates one Station 327 card every minute when the track or status changes. |
| #reports | Private moderator review of suspected spam, repeated messages, mass mentions and suspicious links in public text rooms. No automatic punishment or deletion. |

The alert rules are heuristics and require human review. Alerts contain a link to the original message and the reason. They do not quote the message. Edited and deleted message content logging is disabled unless specific public text room IDs are listed in `PUBLIC_LOG_CHANNEL_IDS`. Private channels and threads are excluded.

### Front desk upgrade

The separate `/ready/guide` monitor reports a fixed health state for the public guide, refreshed at startup and every five minutes. HTTP requests use the cached result and cannot trigger Discord calls. Staff can use `/status` for a private live check. Run `npm run check:front-desk` (production image `node dist/setup/verify-front-desk.js`) for a live, read-only check of the Pulsify guild. It checks the public room, its pinned controls and the default visibility of role rooms without a gateway login, reading staff messages or posting anything.

On the Pulsify server, the bot edits its existing front desk pins in place on upgrade. If only the original public role panel exists, the bot reuses its channel ID for #start-here. When both panels exist, it verifies the combined controls, updates the old pin and onboarding links, then hides the duplicate read-only room from members. It does not delete history, re-pin messages, send announcements or change the private #role-requests queue. Staff can check for incomplete changes with /status. If Discord rejects an edit, check the bot's permissions and pinned panels before restarting. The upgrade skips completed steps. Existing application reviews and their usual private decisions continue.

## Discord artwork

- The [1600 × 900 skyline](assets/pulsify-banner.jpg) appears when the welcome panel is built and when the owner installs the pinned Start Here guide with file access. To replace the actual server banner separately, run `npm run setup:banner -- --apply=GUILD_ID` (or `node dist/setup/build-banner.js --apply=GUILD_ID` in production) with the numeric server ID. This requires Manage Server and Discord's Banner feature. Startup never changes the guild banner.
- New welcome cards use the member's Discord avatar. Employee passes use the submitted character photo and omit phone and routing details. Those fields stay in the restricted directory. Existing badges are refreshed on the next filing.
- Station 327 uses the current record's cover or artist photo. The weekly poster uses the number-one artist's photo. Both private lookups and public feeds keep the track details and links in Discord text. The waveforms are decorative.
- Music images come from Pulsify's public media store. Explicit records, flagged or unclassified artwork, unsupported sources and failed downloads fall back to the Pulse logo. The bot can still post the music text without file permissions. Published charts are never automatically reposted for a design change.

## Shared links and rooms

A single public Pulsify link in writable public chat can get a silent full-size card. Discord gets the first chance to display a large image. The bot uses the site's own share image and links directly to the player when the page advertises one. Playback runs on Pulsify. It skips private rooms, hidden links, multiple URLs and attached media. The bot hides a duplicate thumbnail only after its reply succeeds. Editing a shared link refreshes the existing bot reply. Removing the link or deleting the source message removes the bot's copy.

The Gallery and Events are public forums. The Artist Lounge is a private text room for the Artist role and administrators. The lounge is excluded from onboarding. Public forum starters and replies go through the same private staff review checks as public chat. The bot never removes flagged messages or penalizes members.

## Commands

| Command | Purpose |
| --- | --- |
| /help, /links, /faq | Member guide, links and answers |
| /radio, /charts, /releases | Private music lookups |
| /book | Open a booking form or use an artist slug for a direct booking link |
| /promote | Send a campaign enquiry to the business desk |
| /verify | Open the existing role request panel. Staff decide applications. |
| /my-requests | Check your latest role decisions privately, including when DMs are closed |
| /queue | Leadership can see pending reviews and open mail without displaying application details or subjects |
| /preview-join | Preview the welcome card |
| /update | Verified leadership post site news |
| /audit | Server administrators get a private access and sync report |
| /status | Staff check permissions and sync health |
| /setup | Server owner previews and applies community setup |

## Operational checks

- Pending applications are checked against the restricted review room at startup and every 15 minutes. Discord deletion events also clear the matching pending card immediately. Members can reapply using `/verify`. Permission failures and timeouts leave the application intact.
- The server owner can use `/status` to see which bot permissions are missing before and after removing Administrator. Check message and attachment access in public and staff rooms, and keep the bot above ordinary assignable roles.

- Verify room audience using test members in staging. Mail and record rooms must deny View Channel to everyone by default. Set explicit private room IDs where available. The bot rejects ambiguous private destinations, unexpected viewers, wrong categories and mismatched bindings. Existing staff roles need the verified IDs shown in `.env.example` or owner approval. Bind each legacy partner room to a reviewed, zero-permission business role via `PARTNER_ROLE_<room-id>`. Never reuse staff or member roles for businesses.
- Close a test conversation with attachments. Confirm that the archive has its transcript, the original room is retained, and neither the sender nor the desk can read it after closure unless independently authorized as leadership or an administrator. No transcript is sent by DM. If the archive fails, preserve the original. Original attachments remain in Discord. Links in transcripts may expire. Plan a restricted manual retention review as server channel limits approach.
- Test staff and nonstaff role decisions, employee updates, private moderator reports and a restart. The bot uses one active worker. Back up the volume before switching releases. For rollback, stop this worker before starting a previous version and keep sensitive workflows paused if reverting to older behavior.
- The optional CLI builders change server settings only with an explicit guild flag, for example `npm run setup:community -- --apply=GUILD_ID` using the actual numeric ID. Run setup from the same volume if relying on saved bindings. Existing room permissions can be replaced by the relevant builder. Review them before applying. Do not rerun all setup scripts as part of deployment.
- For a new staging server prepare FRONT DESK, THE FLOOR and BACK OFFICE first. Use the welcome, back-office, business, mail, partners and community builders as needed. Discord may reject onboarding when its required default channels are unavailable. The builder preserves the current onboarding configuration on rejection. Setup can always be completed manually.
