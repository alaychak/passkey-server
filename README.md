> [!NOTE]
> This is a showcase project, built to demonstrate [Devorae](https://devorae.com)'s repository analysis. It isn't maintained for outside use, and no license is granted to reuse it.

# passkey-server

A small Fastify server for signing in with passkeys (WebAuthn), with a plain
TypeScript front end. It is a rewrite of an older experiment of mine, mainly to
fix usernameless sign-in from another device (see [Design notes](#design-notes)).

## Features

- **Create an account** with a username, a display name and a passkey. No password.
- **Sign in with a username**: the browser is told which passkeys belong to that account.
- **Sign in without a username**: pick any passkey for the site, from the autofill menu
  (conditional UI), the browser's passkey dialog, or a phone via QR code.
- **Manage passkeys**: see each passkey's name, when it was added and last used, whether it
  is synced or tied to one device, and how it connects (this device, USB, NFC, phone).
  Add more, rename them, and remove any except the last one.
- **Sign out**, which deletes the server-side session.

## Stack

| Concern   | Choice                                                                               |
| --------- | ------------------------------------------------------------------------------------ |
| Server    | Node.js 24+, [Fastify 5](https://fastify.dev)                                        |
| WebAuthn  | [`@simplewebauthn/server`](https://simplewebauthn.dev) and `@simplewebauthn/browser` |
| Database  | SQLite through [Drizzle ORM](https://orm.drizzle.team) and `@libsql/client`          |
| Front end | Plain TypeScript pages, bundled by [Vite](https://vite.dev)                          |
| Tooling   | TypeScript (strict), Biome, Vitest, pnpm                                             |

## Getting started

Requires Node.js 24 or later and pnpm.

```sh
pnpm install
cp .env.example .env   # optional: every setting has a local default
pnpm dev               # builds the pages, then runs the server with --watch
```

Open <http://localhost:3000>. Browsers allow WebAuthn on `http://localhost`. Anywhere else the
site must be served over HTTPS, with `RP_ID` and `EXPECTED_ORIGINS` set to match it.

The server applies pending migrations on startup and creates `data/passkeys.db` if needed.

### Configuration

All settings come from environment variables (see [`.env.example`](.env.example)) and are
validated with Zod when the server starts. An invalid value stops startup with a list of every
problem, rather than failing later during a sign-in.

| Variable                     | Default                     | Purpose                                            |
| ---------------------------- | --------------------------- | -------------------------------------------------- |
| `RP_ID`                      | `localhost`                 | Domain passkeys are bound to                       |
| `RP_NAME`                    | `Passkey Server`            | Name shown in passkey prompts                      |
| `EXPECTED_ORIGINS`           | `http://localhost:3000`     | Comma-separated origins allowed to run ceremonies  |
| `DATABASE_URL`               | `file:data/passkeys.db`     | libSQL URL of the SQLite database                  |
| `SESSION_TTL_HOURS`          | `168`                       | Lifetime of a signed-in session                    |
| `CHALLENGE_TTL_SECONDS`      | `300`                       | How long a ceremony may take                       |
| `AUTH_RATE_LIMIT_PER_MINUTE` | `20`                        | Requests per IP per minute on each ceremony route  |
| `TRUST_PROXY`                | `false`                     | Proxies in front of the server: a count or IP list |
| `HOST`, `PORT`, `LOG_LEVEL`  | `127.0.0.1`, `3000`, `info` | Where to listen and how much to log                |

## Scripts

| Script             | What it does                                                         |
| ------------------ | -------------------------------------------------------------------- |
| `pnpm dev`         | Build the pages, then run the server from source with `--watch`      |
| `pnpm dev:web`     | Rebuild the pages on change (run next to `pnpm dev`)                 |
| `pnpm build`       | Bundle the pages into `dist/public` and compile the server to `dist` |
| `pnpm start`       | Run the compiled server                                              |
| `pnpm test`        | Run the Vitest suite                                                 |
| `pnpm typecheck`   | Type-check the server, tests and pages                               |
| `pnpm lint`        | Check formatting and lint rules with Biome                           |
| `pnpm format`      | Apply Biome fixes                                                    |
| `pnpm db:generate` | Generate a migration after changing `src/db/schema.ts`               |

Node runs the TypeScript sources directly in development (type stripping), so there is no
`ts-node`, `tsx` or path-alias patching. Imports use relative `.ts` paths, which `tsc` rewrites
to `.js` when it builds `dist`.

## Project structure

```text
src/
  server.ts              Startup: config, database, periodic session cleanup, listen
  app.ts                 Builds the Fastify app from its parts (used by tests too)
  config.ts              Environment parsing and validation
  errors.ts              AppError, request parsing and JSON error responses
  db/                    Drizzle schema and database setup (migrations in drizzle/)
  sessions/              Session store, cookie handling, /api/session routes
  webauthn/              Challenge store and request shape checks
  registration/          New accounts and new passkeys (attestation)
  authentication/        Sign-in (assertion)
  passkeys/              Listing, renaming and deleting passkeys
  security/              Same-origin check, rate limiting, security headers
web/                     Pages (index, register/, passkeys/) and their scripts
test/                    Vitest suites, one per area, plus shared helpers
```

### API

All endpoints take and return JSON. Errors always have the same shape:

```json
{ "error": { "code": "USERNAME_TAKEN", "message": "That username is taken. Choose another one." } }
```

| Method and path                    | Purpose                                               |
| ---------------------------------- | ----------------------------------------------------- |
| `POST /api/registration/options`   | Start creating an account (`username`, `displayName`) |
| `POST /api/registration/verify`    | Finish it with the browser's credential and sign in   |
| `POST /api/authentication/options` | Start signing in (`username` optional)                |
| `POST /api/authentication/verify`  | Finish signing in with the browser's assertion        |
| `GET /api/session`                 | The signed-in user                                    |
| `POST /api/session/sign-out`       | End the session                                       |
| `GET /api/passkeys`                | List your passkeys                                    |
| `POST /api/passkeys/options`       | Start adding another passkey (recent sign-in)         |
| `POST /api/passkeys`               | Finish adding it                                      |
| `PATCH /api/passkeys/:id`          | Rename a passkey (`name`)                             |
| `DELETE /api/passkeys/:id`         | Remove a passkey (recent sign-in, not the last one)   |

## Design notes

### The cross-device sign-in fix

The original version looked up the account from state saved when the ceremony started. That
works when the passkey lives on the same device, but not when a phone answers a QR code shown on
a laptop: the laptop's session knows nothing about which account will answer.

Now the server never decides the account up front for usernameless sign-in. It finds the passkey
by the **credential ID** in the assertion, takes the account from that passkey, and requires the
assertion's **user handle** to match the account's. Only then does it verify the signature. A
username sign-in instead requires that the passkey belongs to the named account, and there the user
handle is optional, as the WebAuthn spec allows.

### Challenges

Each ceremony gets a random challenge that is stored server-side in a `challenges` table, keyed by
the session and the ceremony type. It is deleted in the same statement that reads it
(`DELETE … RETURNING`), so it can be used once even if two requests race, and it expires after
`CHALLENGE_TTL_SECONDS`. Starting a new ceremony replaces the previous challenge. That is what
lets the autofill ceremony on the sign-in page give way to an explicit button click. When an
autofill attempt fails (an expired challenge on a page left open, or an unknown passkey), the page
starts a new one after a short pause, at most three times a minute, and it also starts a new one
when you return to a tab whose request may have expired.

A visitor who is not signed in gets a short-lived anonymous session just to hold the challenge.

### Sessions and cookies

- The cookie holds a random 256-bit token. The database stores only its SHA-256 hash, so a copy of
  the database cannot be replayed as cookies.
- Sessions expire after `SESSION_TTL_HOURS`. Expired sessions are rejected on read and pruned
  hourly.
- Signing in always issues a new token and deletes the old session (and its challenges), which
  prevents session fixation.
- Adding or removing a passkey needs a sign-in from the last 10 minutes. Otherwise the server
  answers `REAUTH_REQUIRED` and the page asks you to confirm with a passkey, then retries.
- Removing a passkey signs the account out everywhere except the current session. A session that
  was stolen and used to add a passkey does not survive the owner removing it.
- Cookies are `HttpOnly`, `SameSite=Lax` and `Secure`. On `localhost` the `Secure` flag is dropped
  so plain-HTTP development works. Everywhere else the cookie uses the `__Host-` prefix, which the
  browser only accepts when it is `Secure`, host-only and scoped to `/`.

### Other protections

- **Same-origin check**: every `POST`, `PATCH` and `DELETE` must carry an `Origin` header that is
  one of `EXPECTED_ORIGINS`. `SameSite=Lax` already blocks most cross-site requests, and this
  covers the rest, such as sibling subdomains.
- **Verification settings**: the RP ID and accepted origins come from config, never from the
  request. User verification (PIN or biometrics) is required, and new passkeys are requested as
  discoverable (`residentKey: required`) so they work without a username.
- **Counters and backup flags**: the signature counter, backup state and device type are updated
  after every successful sign-in. `@simplewebauthn/server` rejects a counter that goes backwards.
- **Last passkey**: deleting a passkey counts the account's passkeys inside the `DELETE` itself, so
  two simultaneous deletions cannot remove the final two.
- **Races**: an account and its first passkey are inserted in one batch. If two registrations race
  past the checks, the unique constraints decide and the loser gets the usual 409.
- **Stored input**: passkey transports reported by the browser are kept only if they are known
  values, once each.
- **Rate limiting** on every ceremony route, per client IP. The IP comes from `X-Forwarded-For` only
  for the proxies `TRUST_PROXY` names (a hop count or addresses), so a client cannot spoof it.
- **Errors** carry a stable `code` and a plain message. Stack traces and library messages stay in
  the server log.
- **Headers** from `@fastify/helmet`, including a same-origin Content Security Policy. The pages
  render user data with `textContent` only.
- When a sign-in uses a passkey the server no longer knows, the page tells the browser through the
  WebAuthn Signal API so the password manager can stop offering it.

### Trade-offs

- **Usernames are not secret.** Registration says when a username is taken, so sign-in also says
  when one does not exist. Hiding it in one place but not the other would add complexity without
  protecting anything.
- **One active challenge per session and ceremony type.** Two tabs signing in at once will
  invalidate each other's first attempt. A retry fixes it, and it keeps the model simple.
- **SQLite via libSQL.** `@libsql/client` ships prebuilt binaries for Windows, macOS and Linux and
  needs no compiler, so `pnpm install` works on a fresh machine. The trade-off is a single-node
  database. That fits a demo, and Drizzle keeps a move to Postgres contained.
- **No attestation checks.** Attestation is set to `none`, which is the usual choice for consumer
  sign-in. Verifying authenticator models would need the FIDO metadata service.
- **No account recovery.** A user who loses every passkey loses the account. That is why the last
  passkey cannot be deleted.

## Testing

```sh
pnpm test
```

The suites call the real routes with Fastify's `app.inject`, against a fresh SQLite file for each
test. A small client helper keeps cookies and sends the `Origin` header the way a browser would.

The cryptographic checks belong to `@simplewebauthn/server`, so the tests mock its two `verify`
functions at the module boundary and exercise everything around them:

- challenges that expire, are replayed in the same session, answered twice at once, or come from
  another session
- usernameless sign-in that finds the account by credential ID from a brand-new session
- missing or mismatched user handles, and username mismatches
- counter, backup state and last-used updates
- refusing to delete the last passkey, including two deletions racing
- requiring a recent sign-in, and ending other sessions when a passkey is removed
- two registrations racing for one username, and unknown transports
- session expiry, rotation on sign-in, sign-out, cookie attributes and the same-origin check
- rate limiting (including spoofed `X-Forwarded-For`), config validation, validation errors and the
  JSON error format

The whole flow, including real WebAuthn verification, was also checked in Chromium with virtual
authenticators: registering, signing out and back in without a username, adding a security key,
renaming and removing passkeys, signing in from a separate browser profile holding only a copy
of the credential, confirming with a passkey before adding or removing one on an older session, and
autofill restarting (within its limit) after an unknown passkey was chosen.
