# Connecting Google Calendar

Until it is connected, the Calendar shows a built-in demo week (Maya's piano
lesson, Leo's soccer). The demo lives in memory only and is never saved. As soon
as a feed below is set, that feed shows your real events.

| Feed | What it shows | Settings prefix |
|---|---|---|
| **Family** | The calendar you both share | `HOUSE_CALENDAR_*` |
| **Work** | One person's work calendar, labeled with their name | `WORK_CALENDAR_*` |
| **Wall** (optional) | Lets the kitchen wall *add* events to the family calendar | `HOUSE_CALENDAR_WRITE_*` |

The server only **reads** the family and work calendars. Only the wall feed can
write, and only to the family calendar.

Settings with the older `BURROW_CAL_` names still work; you don't need to rename
them. If both are set, the new name wins.

Every value goes in **`.env`** on the server (`/mnt/user/appdata/homeplanner/.env`
on Unraid). Git ignores that file, so nothing in it reaches GitHub. Never paste a
client secret or refresh token into an issue, a chat or a commit.

---

## 1. Create the Google OAuth client (once)

Google rearranges its console every so often. Each step below links to Google's
own current instructions in case a menu has moved. Sign in to
<https://console.cloud.google.com> with your personal Google account.

1. **Create a project** named `HomePlanner`
   ([Google: create a project](https://developers.google.com/workspace/guides/create-project)).
2. **Enable the Google Calendar API**: **APIs & Services → Library**, search
   *Google Calendar API*, **Enable**
   ([Google: enable APIs](https://developers.google.com/workspace/guides/enable-apis)).
3. **Set up the consent screen** under **Google Auth platform**
   ([Google: configure the consent screen](https://developers.google.com/workspace/guides/configure-oauth-consent)):
   - **Branding:** app name `HomePlanner`, your email as the user support
     email and the developer contact.
   - **Audience:** user type **External**. Add every Google account that will
     sign in as a **test user**: you, your partner and the wall account.
   - **Data Access:** optional. The sign-in tool asks for exactly the scope it
     needs (`calendar.readonly` to read, `calendar.events` for the wall), whether
     or not they're listed here.
   - Back on **Audience**, select **Publish app** so the publishing status
     reads **In production**
     ([Google: manage app audience](https://support.google.com/cloud/answer/15549945)).

   > **Do not skip "Publish app".** While an app's status is *Testing*, Google
   > issues refresh tokens that
   > [expire after 7 days](https://developers.google.com/identity/protocols/oauth2),
   > so the calendar silently stops syncing a week later. The app stays
   > unverified, which is fine for a household. Each sign-in shows a one-time
   > "Google hasn't verified this app" screen (**Advanced → Go to HomePlanner**).
   >
   > If **Publish app** is greyed out, check that Branding has the app name and
   > both email addresses filled in and saved. If it still won't publish, the
   > calendar works anyway, but you'll need to mint new tokens (step 3) once a
   > week.
4. **Create the client**: **Google Auth platform → Clients → Create client**,
   application type **Desktop app**, name `HomePlanner`
   ([Google: create credentials](https://developers.google.com/workspace/guides/create-credentials)).
   Keep the **client ID** and **client secret**. On the server:

```sh
cd /mnt/user/appdata/homeplanner
nano .env
```

```sh
HOUSE_CALENDAR_CLIENT_ID=<client id>
HOUSE_CALENDAR_CLIENT_SECRET=<client secret>
```

Then make `.env` readable by its owner only: `chmod 600 .env`.

## 2. Find the shared calendar's ID

In Google Calendar on the web: under **My calendars**, hover the shared calendar →
**⋮ → Settings and sharing**, then scroll to **Integrate calendar → Calendar ID**
([Google: calendar settings](https://support.google.com/calendar/answer/37082)). It looks like
`…@group.calendar.google.com`. Add it to `.env`:

```sh
HOUSE_CALENDAR_ID=<calendar id>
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
$env:HOUSE_CALENDAR_CLIENT_ID = "<client id>"
$env:HOUSE_CALENDAR_CLIENT_SECRET = "<client secret>"
bun tools/calendar-auth.ts
```

**Mac or Linux:** install Bun with `curl -fsSL https://bun.sh/install | bash`,
then run the same `git clone`, `cd`, `bun install` and set the variables with
`export HOUSE_CALENDAR_CLIENT_ID=…`.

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
HOUSE_CALENDAR_READ_TOKEN=<refresh token>
```

### A work feed

Run the tool again, signed into the **work** account. In `.env`:

```sh
WORK_CALENDAR_READ_TOKEN=<refresh token>
WORK_CALENDAR_PERSON=<username from family.local.json>   # whose work calendar it is
WORK_CALENDAR_LABEL=<optional label, e.g. a first name>
# WORK_CALENDAR_ID=primary                      # the default: that account's main calendar
```

**Set `WORK_CALENDAR_PERSON`.** It defaults to the demo family's `alex`. Leave
it out and the work feed belongs to nobody in your house.

**Work accounts on Google Workspace** (a school or company domain): the domain's
admin may block apps it doesn't know, and the sign-in page then says *"This app
is blocked"*. You have two ways round it:

1. **Share instead of sign in (usually easiest):** in the *work* Google Calendar,
   open your work calendar's **Settings and sharing → Shared with → Add people and
   groups**. Add your personal Google address with **See event details**
   ([Google: share your calendar](https://support.google.com/calendar/answer/37082)). Then point
   the work feed at your *personal* sign-in:

   ```sh
   WORK_CALENDAR_READ_TOKEN=<the same token as your personal/family sign-in>
   WORK_CALENDAR_ID=<your work email address>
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

1. In Google Calendar, share the **family** calendar with the wall account
   (**Settings and sharing → Shared with → Add people and groups**) and choose
   **Make changes (see private events as free/busy)**. That is the narrowest
   level that can add events. "Make changes and see event details" also works.
   **Make changes and manage sharing** is refused.
2. Add the wall account as a test user on the consent screen (step 1.3).
3. On your PC, signed into the **wall** account in the browser:

   ```powershell
   bun tools/calendar-auth.ts --wall --calendar <family calendar id>
   ```

   The tool checks the account's access before it prints anything. Ignore its
   last line about `wall-key.sh`; with Docker, use `.env`:

   ```sh
   HOUSE_CALENDAR_WRITE_TOKEN=<refresh token>
   HOUSE_CALENDAR_WRITE_ACCOUNT=<the wall account's email address>
   ```

## 4. Restart and check

```sh
cd /mnt/user/appdata/homeplanner
docker compose up -d
docker compose logs --tail 50 burrow
```

`up -d` notices the changed `.env` and recreates the container. Your data volume
is untouched.

Then, signed in as an admin, open **The Calendar** and select **Open the
Keeper's calendar desk** at the bottom
(`http://<server-ip>:7780/calendar/keeper`). Each feed shows its account, its
last sync and any error. The first sync can take a few seconds; after that it
polls every 5 minutes.

**Before:** nothing is configured yet. The note at the top mentions a `systemd`
drop-in, which is how the original project runs; with Docker, the settings
belong in `.env`.

![The Keeper's calendar desk with no feeds connected](screenshots/calendar-keeper-not-connected.png)

**Working:** each feed says *connected*, names its Google account and shows a
recent sync.

![The Keeper's calendar desk with both feeds connected](screenshots/calendar-keeper.png)

**A feed with a problem:** the card says *disconnected* and shows Google's error.
Look it up in the troubleshooting table below.

![A work feed disconnected with an invalid_grant error](screenshots/calendar-keeper-error.png)

The Calendar itself colors each feed and lists them at the top:

![The month view with Family and work events](screenshots/calendar-month.png)

These screenshots use the built-in demo household (Alex, `example.com`
accounts) and the Christmas palette.

## Troubleshooting

| What you see | Why, and the fix |
|---|---|
| Still the demo events | No feed has *both* a refresh token and a calendar ID. Check the spelling in `.env`, then run `docker compose up -d`. |
| Worked for a week, then stopped | The consent screen is still in *Testing*. Set it to *In production* (step 1.3) and mint new tokens. |
| `invalid_grant` in the Keeper | The token was revoked or expired. Mint a new one with `calendar-auth.ts`. |
| "This app is blocked" | A Workspace domain. See *Work accounts on Google Workspace* above. |
| Work events under the wrong person | `WORK_CALENDAR_PERSON` must be that person's `username`. |
| Wall can't add events | The wall account's share must be **Make changes (see private events as free/busy)** or **Make changes and see event details**, never "manage sharing". `HOUSE_CALENDAR_WRITE_ACCOUNT` must be set. |

To disconnect a feed, delete its lines from `.env` and run `docker compose up -d`.
To revoke Google's side as well, go to <https://myaccount.google.com/connections>
and remove HomePlanner.
