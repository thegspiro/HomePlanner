# Connecting Google Calendar

The house gets a Google account of its own. Everyone shares their calendars with
it, and The Burrow signs in as that one account.

```text
House's own calendar ──────────┐
Alex & Sam's shared calendar ──┼──> house Google account ──> The Burrow
Anyone else's calendar ────────┘
```

You do this once, in about 20 minutes. Three settings go in `.env` on the server.
Everything else happens in the browser, on **The Keeper's Desk → Connections**.

Until it is connected, the Calendar shows a built-in demo week. The demo lives in
memory only and is never saved.

**Already set up through `.env`?** It keeps working and you don't need to change
anything. See [Without the page](#without-the-page-everything-in-env).

---

## 1. Make the house account and share calendars with it

1. **Make the account.** Create a Gmail address for the house, or use one you
   already have for it. Its main calendar becomes the **house calendar**. Rename
   it to something like *House* in Google Calendar if you like.
2. **Share your other calendars with it.** On a computer, signed in to the account
   that owns the calendar (yours, for example), open Google Calendar, point at the
   calendar under **My calendars**, then **⋮ → Settings and sharing → Shared with
   → Add people and groups**. Enter the house address and choose **See event
   details** ([Google: share your calendar](https://support.google.com/calendar/answer/37082)).
   "See only free/busy" is not enough, because it hides the event names.

   For a calendar two people keep together, one of you creates it, shares it with
   the other as **Make changes and see event details**, and shares it with the
   house as **See event details**.
3. **Accept each share.** Google emails the house account. Open that email signed
   in as the house account and select the link that adds the calendar. Until you
   do, the calendar does not appear in The Burrow.

A work or school calendar can be shared the same way if the organization allows
sharing outside it.

## 2. Create the Google app (once)

Google rearranges its console every so often. Each step below links to Google's
own current instructions in case a menu has moved. Sign in to
<https://console.cloud.google.com>. Any Google account will do; the house account
keeps everything in one place.

1. **Create a project** named `HomePlanner`
   ([Google: create a project](https://developers.google.com/workspace/guides/create-project)).
2. **Enable the Google Calendar API**: **APIs & Services → Library**, search
   *Google Calendar API*, **Enable**
   ([Google: enable APIs](https://developers.google.com/workspace/guides/enable-apis)).
3. **Set up the consent screen** under **Google Auth platform**
   ([Google: configure the consent screen](https://developers.google.com/workspace/guides/configure-oauth-consent)):
   - **Branding:** app name `HomePlanner`, your email as the user support
     email and the developer contact.
   - **Audience:** user type **External**.
   - **Data Access:** optional. The Burrow asks for exactly the permission it
     needs (`calendar.readonly` to read, `calendar.events` for wall adds),
     whether or not they're listed here.
   - Back on **Audience**, select **Publish app** so the publishing status
     reads **In production**
     ([Google: manage app audience](https://support.google.com/cloud/answer/15549945)).

   > **Do not skip "Publish app".** While an app's status is *Testing*, Google
   > issues refresh tokens that
   > [expire after 7 days](https://developers.google.com/identity/protocols/oauth2),
   > so the calendar stops syncing a week later. The app stays
   > unverified, which is fine for a household. Each sign-in shows a
   > "Google hasn't verified this app" screen (**Advanced → Go to HomePlanner**).
   >
   > If **Publish app** is greyed out, check that Branding has the app name and
   > both email addresses filled in and saved. If it still won't publish, the
   > calendar works anyway, but add the house account as a **test user** on
   > the Audience page, and expect to sign in again once a week.
4. **Create the client**: **Google Auth platform → Clients → Create client**,
   application type **Desktop app**, name `HomePlanner`
   ([Google: create credentials](https://developers.google.com/workspace/guides/create-credentials)).
   Copy the **client ID** and **client secret** now. Google shows the secret
   only once.

## 3. Add three settings to `.env`

Make a key that locks the Google sign-in before it is stored:

```sh
openssl rand -base64 32
```

If `.env` already has a `BURROW_SECRET_KEY`, keep it. Changing it means every
connection made on the Connections page has to be signed in again.

On the server:

```sh
cd /mnt/user/appdata/homeplanner
nano .env
```

```sh
HOUSE_CALENDAR_CLIENT_ID=<client id>
HOUSE_CALENDAR_CLIENT_SECRET=<client secret>
BURROW_SECRET_KEY=<the key you just made>
```

Then make `.env` readable by its owner only, and restart:

```sh
chmod 600 .env
docker compose up -d
```

`up -d` notices the changed `.env` and recreates the container. Your data volume
is untouched.

## 4. Connect the house account

1. Sign in to The Burrow as a parent, open **The Keeper's Desk → Connections**
   and find **Google Calendar**. It lists any of the three settings that are
   still missing.
2. Select **Connect the house account**, then **Open Google sign-in**. Choose the
   **house** account. If Google says it hasn't verified the app, choose
   **Advanced**, then continue.
3. After you approve, the browser shows **a page that won't load**. That is
   expected. Copy its whole address, which starts with `http://127.0.0.1`.
4. Paste it into the card and select **Continue**. The address works once, within
   10 minutes.

This works from any computer or phone. If copying the address is awkward on a
phone, use a computer.

## 5. Choose the calendars

The card lists every calendar the house account can see. For each one you want:

- tick it, and give it a **name** and a **color**;
- say **whose it is**: the whole house, or the people it belongs to. Their faces
  appear beside its events;
- mark one as **the house calendar**.

Select **Save**. Events appear within a few seconds, and The Burrow checks Google
again every 5 minutes. Come back to **Choose calendars** whenever you want to
change something.

If a calendar is missing, check that its share was accepted (step 1.3), then
select **Refresh list**.

## 6. Let the wall add events (optional)

The first sign-in can only read. To add events from the kitchen wall, select
**Allow wall adds** on the same card and sign in once more as the **same house
account**. This time Google asks for permission to see and change events.

The wall then adds to the house calendar and to nothing else. Turn it off at any
time in **Wall settings**.

If the house calendar belongs to another account, share it with the house account
as **Make changes and see event details**.

To disconnect, select **Disconnect** on the card. To end Google's permission too,
remove the app at <https://myaccount.google.com/connections> while signed in as
the house account.

## Troubleshooting

| What you see | Why, and the fix |
|---|---|
| **Connect the house account** is greyed out | One of the three settings is missing or not valid. The card says which. Fix `.env`, then run `docker compose up -d`. |
| "The house calendar is set in .env" | The older way is in use. To switch to the page, delete the lines the card names, then run `docker compose up -d`. |
| A calendar isn't in the list | Open the share email signed in as the house account and accept it, then select **Refresh list**. |
| "Google hides the event names" | Change the share to **See event details**. |
| Worked for a week, then stopped | The Google app is still in *Testing*. Publish it (step 2.3), then select **Sign in again**. Your choices are kept. |
| "The wall can't add events" | Sign in again with **Sign in again for the wall**. If the house calendar belongs to another account, its share must be **Make changes and see event details**. |
| "This app is blocked" | A work or school account. Share its calendar with the house account instead. |
| The sign-in must be done again after a move | `BURROW_SECRET_KEY` changed. Put the old key back, or sign in again. |

---

## Without the page: everything in `.env`

Use this for a setup that already works this way, or for a work calendar that
can't be shared with the house account. While the house calendar is set in `.env`,
the Connections page offers no sign-in for it. A work calendar set in `.env` works
alongside calendars chosen on the page.

| Feed | What it shows | Settings |
|---|---|---|
| **Family** | The house calendar | `HOUSE_CALENDAR_ID`, `HOUSE_CALENDAR_READ_TOKEN` |
| **Work** | One person's work calendar, labeled with their name | `WORK_CALENDAR_*` |
| **Wall** (optional) | Lets the kitchen wall *add* events to the house calendar | `HOUSE_CALENDAR_WRITE_*` |

All of them need the Google app from step 2, with `HOUSE_CALENDAR_CLIENT_ID` and
`HOUSE_CALENDAR_CLIENT_SECRET` in `.env`. Settings with the older `BURROW_CAL_`
names still work. If both are set, the new name wins.

Never paste a client secret or refresh token into an issue, a chat or a commit.

### Find the calendar's ID

In Google Calendar on the web: under **My calendars**, hover the shared calendar →
**⋮ → Settings and sharing**, then scroll to **Integrate calendar → Calendar ID**
([Google: calendar settings](https://support.google.com/calendar/answer/37082)). It looks like
`…@group.calendar.google.com`. Add it to `.env`:

```sh
HOUSE_CALENDAR_ID=<calendar id>
```

### Mint the refresh tokens (on your own computer)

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

#### The family feed

Run the tool once, signed into an account that can see the shared calendar
(yours is fine). In `.env`:

```sh
HOUSE_CALENDAR_READ_TOKEN=<refresh token>
```

#### A work feed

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
   WORK_CALENDAR_READ_TOKEN=<the same token as your personal sign-in>
   WORK_CALENDAR_ID=<your work email address>
   ```

   This only works if your workplace allows sharing calendars outside the
   organization.
2. **A client the domain allows:** if your IT department approves an OAuth client
   for you, the work feed can use its own client instead of the shared one:
   `BURROW_CAL_WORK_CLIENT_ID` and `BURROW_CAL_WORK_CLIENT_SECRET`.

#### The wall feed (optional: adding events at the wall)

In `.env`, the wall needs a **Google account of its own** that does not own the
house calendar. The server only accepts an account that can change events but
can't manage the calendar's sharing.

1. In Google Calendar, share the **house** calendar with the wall account
   (**Settings and sharing → Shared with → Add people and groups**) and choose
   **Make changes (see private events as free/busy)**. That is the narrowest
   level that can add events. "Make changes and see event details" also works.
   **Make changes and manage sharing** is refused.
2. On your PC, signed into the **wall** account in the browser:

   ```powershell
   bun tools/calendar-auth.ts --wall --calendar <house calendar id>
   ```

   The tool checks the account's access before it prints anything. Ignore its
   last line about `wall-key.sh`; with Docker, use `.env`:

   ```sh
   HOUSE_CALENDAR_WRITE_TOKEN=<refresh token>
   HOUSE_CALENDAR_WRITE_ACCOUNT=<the wall account's email address>
   ```

### Restart and check

```sh
cd /mnt/user/appdata/homeplanner
docker compose up -d
docker compose logs --tail 50 burrow
```

Then, signed in as a parent, open **The Calendar** and select **Open the Keeper's
calendar desk** at the bottom (`http://<server-ip>:7780/calendar/keeper`). Each
feed shows its account, its last sync and any error.

**Before:** nothing is configured yet. The note at the top mentions a `systemd`
drop-in, which is how the original project runs; with Docker, use the
Connections page or `.env`.

![The Keeper's calendar desk with no feeds connected](screenshots/calendar-keeper-not-connected.png)

**Working:** each feed says *connected*, names its Google account and shows a
recent sync.

![The Keeper's calendar desk with both feeds connected](screenshots/calendar-keeper.png)

**A feed with a problem:** the card says *disconnected* and shows Google's error.
`invalid_grant` means the token was revoked or expired, so mint a new one.

![A work feed disconnected with an invalid_grant error](screenshots/calendar-keeper-error.png)

The Calendar itself colors each feed and lists them at the top:

![The month view with Family and work events](screenshots/calendar-month.png)

These screenshots use the built-in demo household (Alex, `example.com`
accounts) and the Christmas palette.

If work events appear under the wrong person, `WORK_CALENDAR_PERSON` must be that
person's `username`. If the demo events are still there, no feed has *both* a
refresh token and a calendar ID.

To disconnect a feed, delete its lines from `.env` and run `docker compose up -d`.
To revoke Google's side as well, remove the app at
<https://myaccount.google.com/connections>.
