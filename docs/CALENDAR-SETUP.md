# Connecting Google Calendar

Until it is connected, the Calendar shows a built-in demo week (Maya's piano
lesson, Leo's soccer). The demo lives in memory only and is never saved. As soon
as a feed below is set, that feed shows your real events.

| Feed | What it shows | Settings prefix |
|---|---|---|
| **Family** | The calendar you both share | `BURROW_CAL_FAMILY_*` |
| **Work** | One person's work calendar, labeled with their name | `BURROW_CAL_WORK_*` |
| **Wall** (optional) | Lets the kitchen wall *add* events to the family calendar | `BURROW_CAL_WALL_*` |

The server only **reads** the family and work calendars. Only the wall feed can
write, and only to the family calendar.

Every value goes in **`.env`** on the server (`/mnt/user/appdata/homeplanner/.env`
on Unraid). Git ignores that file, so nothing in it reaches GitHub. Never paste a
client secret or refresh token into an issue, a chat or a commit.

---

## 1. Create the Google OAuth client (once)

Sign in to <https://console.cloud.google.com> with your personal Google account.

1. **New project**: name it `HomePlanner`.
2. **APIs & Services → Library**: search **Google Calendar API** and select **Enable**.
3. **APIs & Services → OAuth consent screen**:
   - User type **External**, app name `HomePlanner`, your email as support contact.
   - Add every Google account that will sign in as a **test user**: you, your
     partner and the wall account.
   - Then set **Publishing status → In production**.

   > **Do not skip "In production".** While an app is in *Testing*, Google
   > expires its refresh tokens after **7 days**, and the calendar silently stops
   > syncing a week later. The app stays unverified, which is fine for a household.
   > Each sign-in just shows a one-time "Google hasn't verified this app" screen
   > (**Advanced → Go to HomePlanner**).
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type **Desktop app**, name `HomePlanner`.
   - Keep the **client ID** and **client secret**. On the server:

```sh
cd /mnt/user/appdata/homeplanner
nano .env
```

```sh
BURROW_CAL_CLIENT_ID=<client id>
BURROW_CAL_CLIENT_SECRET=<client secret>
```

Then make `.env` readable by its owner only: `chmod 600 .env`.

## 2. Find the shared calendar's ID

In Google Calendar on the web: hover the shared calendar → **⋮ → Settings and
sharing → Integrate calendar → Calendar ID**. It looks like
`…@group.calendar.google.com`. Add it to `.env`:

```sh
BURROW_CAL_FAMILY_CALENDAR_ID=<calendar id>
```

## 3. Mint the refresh tokens (on your own computer)

The sign-in needs a browser on the **same computer** as the tool, because Google
sends you back to `http://127.0.0.1:8788`. Run it on your PC, not on the server.

**Windows (PowerShell):**

```powershell
powershell -c "irm bun.sh/install.ps1 | iex"     # installs Bun; then open a NEW PowerShell window
git clone https://github.com/thegspiro/HomePlanner.git
cd HomePlanner
bun install
$env:BURROW_CAL_CLIENT_ID = "<client id>"
$env:BURROW_CAL_CLIENT_SECRET = "<client secret>"
bun tools/calendar-auth.ts
```

**Mac or Linux:** install Bun with `curl -fsSL https://bun.sh/install | bash`,
then run the same `git clone`, `cd`, `bun install` and set the variables with
`export BURROW_CAL_CLIENT_ID=…`.

The tool prints a link. Open it in a browser signed into the account you want to
read, and approve. The terminal then shows:

- the **refresh token**: copy it into `.env` (below);
- every calendar that account can read, with its ID.

The tool writes nothing to disk. Its last line mentions a `systemd` file; that is
how the original project runs. With Docker, everything goes in `.env` instead.
Close the window when you're done: the refresh token is a lasting key to that
Google account's calendars (read-only).

### The family feed

Run the tool once, signed into an account that can see the shared calendar
(yours is fine). In `.env`:

```sh
BURROW_CAL_FAMILY_REFRESH_TOKEN=<refresh token>
```

### A work feed

Run the tool again, signed into the **work** account. In `.env`:

```sh
BURROW_CAL_WORK_REFRESH_TOKEN=<refresh token>
BURROW_CAL_WORK_PERSON=<username from family.local.json>   # whose work calendar it is
BURROW_CAL_WORK_LABEL=<optional label, e.g. a first name>
# BURROW_CAL_WORK_CALENDAR_ID=primary                      # the default: that account's main calendar
```

**Set `BURROW_CAL_WORK_PERSON`.** It defaults to the demo family's `alex`. Leave
it out and the work feed belongs to nobody in your house.

**Work accounts on Google Workspace** (a school or company domain): the domain's
admin may block apps it doesn't know, and the sign-in page then says *"This app
is blocked"*. You have two ways round it:

1. **Share instead of sign in (usually easiest):** in the *work* Google Calendar,
   open your work calendar's **Settings and sharing → Share with specific people**.
   Add your personal Google address with **See all event details**. Then point
   the work feed at your *personal* sign-in:

   ```sh
   BURROW_CAL_WORK_REFRESH_TOKEN=<the same token as your personal/family sign-in>
   BURROW_CAL_WORK_CALENDAR_ID=<your work email address>
   ```

   This only works if your workplace allows sharing calendars outside the
   organization.
2. **A client the domain allows:** if your IT department approves an OAuth client
   for you, the work feed can use its own client instead of the shared one:
   `BURROW_CAL_WORK_CLIENT_ID` and `BURROW_CAL_WORK_CLIENT_SECRET`.

### The wall feed (optional: adding events at the wall)

The wall needs a **Google account of its own**, for example a new Gmail address
for the house. It can't use yours: the server only accepts an account that can
change events but can't manage the calendar's sharing.

1. In Google Calendar, share the **family** calendar with the wall account and
   choose **Make changes to events**. Do *not* choose "Make changes and manage
   sharing".
2. Add the wall account as a test user on the consent screen (step 1.3).
3. On your PC, signed into the **wall** account in the browser:

   ```powershell
   bun tools/calendar-auth.ts --wall --calendar <family calendar id>
   ```

   The tool checks the account's access before it prints anything. Ignore its
   last line about `wall-key.sh`; with Docker, use `.env`:

   ```sh
   BURROW_CAL_WALL_REFRESH_TOKEN=<refresh token>
   BURROW_CAL_WALL_ACCOUNT=<the wall account's email address>
   ```

## 4. Restart and check

```sh
cd /mnt/user/appdata/homeplanner
docker compose up -d
docker compose logs --tail 50 burrow
```

`up -d` notices the changed `.env` and recreates the container. Your data volume
is untouched.

Then, signed in as an admin, open **The Calendar → Keeper**
(`http://<server-ip>:7780/calendar/keeper`). Each feed shows its account, its
last sync and any error. The first sync can take a few seconds; after that it
polls every 5 minutes.

## Troubleshooting

| What you see | Why, and the fix |
|---|---|
| Still the demo events | No feed has *both* a refresh token and a calendar ID. Check the spelling in `.env`, then run `docker compose up -d`. |
| Worked for a week, then stopped | The consent screen is still in *Testing*. Set it to *In production* (step 1.3) and mint new tokens. |
| `invalid_grant` in the Keeper | The token was revoked or expired. Mint a new one with `calendar-auth.ts`. |
| "This app is blocked" | A Workspace domain. See *Work accounts on Google Workspace* above. |
| Work events under the wrong person | `BURROW_CAL_WORK_PERSON` must be that person's `username`. |
| Wall can't add events | The wall account's share must be **Make changes to events**, and `BURROW_CAL_WALL_ACCOUNT` must be set. |

To disconnect a feed, delete its lines from `.env` and run `docker compose up -d`.
To revoke Google's side as well, go to <https://myaccount.google.com/connections>
and remove HomePlanner.
