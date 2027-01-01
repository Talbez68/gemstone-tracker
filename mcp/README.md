# 🤖 Gemstone Tracker for AI assistants (MCP server)

This lets an AI assistant such as **Claude** read and update the Gemstone Tracker
data by chat: *"How many carats did I buy from שפירא in October?"*, *"Add a
1.25 ct oval from Mizrahi at $4,000 a carat"*, *"Change MS-03's notes to GIA"*.

It is a small [MCP](https://modelcontextprotocol.io) server that runs on
Cloudflare Workers (the free plan is enough). It signs in with **Google** and
works on the same `gemstones.json` in Google Drive that the app syncs through.
To the app it is just one more device: its edits merge stone by stone with the
phone's and the PC's, exactly like theirs do (see the sync notes in the main
README), and it never sees anything else in Drive (`drive.file` scope).

## What the assistant can do

| Tool | What it does |
|---|---|
| `list_trips` | every trip, with vendor and stone counts, total carats and total cost |
| `get_trip` | one trip (the latest if none is named): vendors, codes, totals, every stone |
| `search_stones` | find stones by serial, shape, vendor, notes, weight or cost range |
| `get_stone` | one stone by serial, e.g. `MS-03` |
| `add_stone` | add a stone to a vendor; the serial (`MS-04`) is given automatically |
| `update_stone` | change weight, count, shape, cost per carat, notes or serial |
| `delete_stone` | remove a stone (the assistant is told to confirm first) |
| `add_vendor` | add a vendor with its code to a trip |

Total cost is always weight × cost per carat, as in the app. Certificate photos
stay in the app; the assistant only sees whether a stone has one.

---

## For Dad: connect it to Claude (once)

1. In Claude (claude.ai or the Claude app), open **Settings → Connectors**.
2. Press **Add custom connector**. Name: `Gemstone Tracker`. URL: the link you were
   given (it ends in `/mcp`). Press **Add**, then **Connect**.
3. Press **Approve**, then sign in with **the same Google account the app syncs with**,
   and allow access.
4. Done. In a new chat just ask, for example: *"מה יש לי בנסיעה האחרונה?"*

Claude asks before it changes anything. What it changes shows up in the app
on the phone and the PC within a minute.

**בעברית:** בקלוד, הגדרות ← Connectors ← Add custom connector. שם: Gemstone Tracker,
כתובת: הקישור שקיבלת (מסתיים ב־`/mcp`). לוחצים Connect, מאשרים, ונכנסים עם אותו חשבון
Google שהאפליקציה מסתנכרנת איתו. מעכשיו אפשר פשוט לשאול את קלוד על האבנים.

> **Muse (Meta):** Muse has no "add MCP server" form; you ask it in chat to set up
> a custom connector to the `/mcp` link. Whether it completes the Google sign-in
> for a custom connector is not confirmed yet; Claude is the tested path.

---

## It's online

**Connector URL:** `https://gemstone-tracker-mcp.talbez68.workers.dev/mcp`

The Worker `gemstone-tracker-mcp` and its KV namespace are deployed in the
Cloudflare account, with `COOKIE_ENCRYPTION_KEY` set. Sign-in works once
`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are added (step 1 below, then in
Cloudflare: Workers & Pages → gemstone-tracker-mcp → Settings → Variables and
Secrets → Add, type *Secret*). The redirect URI for the Google client is
`https://gemstone-tracker-mcp.talbez68.workers.dev/callback`.

## For the family admin: put it online (once, about 15 minutes)

You need a free Cloudflare account and access to the Google Cloud project that
holds the app's sign-in (client `733539090151-…`).

**1. A Google sign-in for the server, in the app's own Google Cloud project.**
It has to be the *same project* as the app: with the `drive.file` scope Google
only shows a project the files that project created, and `gemstones.json` was
created by the app.

- Google Cloud Console → that project → **APIs & Services → Credentials →
  Create credentials → OAuth client ID → Web application**.
- Authorised redirect URI: `https://gemstone-tracker-mcp.<your-subdomain>.workers.dev/callback`
  (and `http://localhost:8788/callback` for testing on your machine).
- Keep the client ID and secret for step 3.
- **OAuth consent screen**: set the publishing status to **In production**. While
  it is in *Testing*, Google expires sign-ins after 7 days and Dad would have to
  reconnect every week. `drive.file` and basic profile are non-sensitive scopes,
  so no Google review is needed.

**2. Deploy.** From this `mcp/` folder:

```sh
npm install
npx wrangler login
npx wrangler kv namespace create OAUTH_KV     # put the id it prints into wrangler.jsonc
npx wrangler deploy                           # prints the worker's URL
```

Set `MCP_RESOURCE` in `wrangler.jsonc` to `https://<that URL>/mcp`, and
`ALLOWED_EMAILS` to Dad's Google address (and yours), so no one else can sign
in. Deploy again after editing.

**3. Secrets:**

```sh
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put COOKIE_ENCRYPTION_KEY   # any long random string: openssl rand -hex 32
```

**4. Try it** with the MCP Inspector (`npx @modelcontextprotocol/inspector`,
connect to `https://<URL>/mcp`) or straight from Claude as in Dad's steps. If
`list_trips` says *no gemstones.json found* although the app syncs fine, the
OAuth client is in a different Google Cloud project from the app's.

### Local development

Copy `.dev.vars.example` to `.dev.vars`, fill it in, and run `npm run dev`
(serves `http://localhost:8788/mcp`).

### How it is built

- `src/gemstones.ts` — the data: reads and writes the app's Drive file format
  (stamped fields, delete markers, the same file body the app writes), and the
  read-modify-write with recovery from Drive's revision history when another
  device writes at the same moment. No Cloudflare code, so the tests run it in Node.
- `src/tools.ts` — the tools and their descriptions.
- `src/index.ts`, `src/google-handler.ts`, `src/utils.ts`,
  `src/workers-oauth-utils.ts` — sign-in, from Cloudflare's
  [remote-mcp-google-oauth](https://github.com/cloudflare/ai/tree/main/demos/remote-mcp-google-oauth)
  template, changed to ask for Drive access, keep a refresh token, and allow only
  `ALLOWED_EMAILS`.
- Tests: `tests/sync.spec.js` → *"the assistant (MCP server) as a third device"*
  runs the real app on two devices plus these tools against one fake Drive.
