# Household Setup (Private Roster)

HomePlanner keeps real names, birthdays and PINs **out of git**. The tracked
template [`data/family.local.example.json`](../data/family.local.example.json)
holds placeholders only. You copy it to `family.local.json`, fill it in on the
server, and it never leaves that machine.

These paths are gitignored (see `.gitignore`):

| Path | Holds |
|---|---|
| `data/family.local.json` | Your household roster |
| `var/` | The database, `initial-credentials.txt`, photo caches |
| `.env` | Integration keys (Google Calendar, Home Assistant, Immich, Music Assistant) |
| `export/` | Markdown/JSON backups from `bun run export` |

## 1. Fill in the roster

Copy the template and edit the copy, never the template:

```sh
cp data/family.local.example.json family.local.json
```

Per member:

| Field | Required | Notes |
|---|---|---|
| `name` | yes | Display name. |
| `username` | yes | Sign-in name: letters, digits, `.`, `_`, `-`. Must be unique. |
| `role` | yes | `admin` (full control) or `member`. `guest` is also accepted. |
| `glyph` | no | Emoji avatar. Defaults to 🙂. |
| `birthday` | no | `"YYYY-MM-DD"` or `null`. Drives the automatic birthday countdown. |
| `blurb` | no | Short tagline under the name. |
| `sort` | no | Order on the wall, lowest first. |
| `pronoun` | no | `"her"` or `"him"`. Unset means `her`. Can be changed later in `/admin`. |
| `called` | no | What the house calls this person (e.g. "Dad"). Can be set later in `/admin`. |
| `pin` | no | 4-digit wall PIN as a string. Can be set later in the Tasks admin screen. |
| `earnsKoin` | no | Whether this person earns reward coins. The template sets `false` for both adults. |

`zones`, `habits` and `shop` seed the kids' chore and reward system. The
template leaves them empty.

## 2. Load it on Unraid (Docker Compose)

The container seeds its database **only on first start**, and it prefers
`/app/var/family.local.json` when that file exists. Put the file in the data
volume before the first start:

```sh
docker compose create                      # creates the container and volume without starting
docker compose cp family.local.json burrow:/app/var/family.local.json
docker compose up -d                       # first start seeds from your roster
docker compose exec burrow cat /app/var/initial-credentials.txt
```

Sign in at `http://<server-ip>:7780/` with those credentials. Then delete
the credentials file:

```sh
docker compose exec burrow rm /app/var/initial-credentials.txt
```

If you use a host bind mount (`./var:/app/var`) instead of the named volume,
place `family.local.json` in that host folder before the first
`docker compose up -d`.

### Already started with the demo family?

`reset-family` archives the current database and reseeds from your roster.
It refuses to run while the server is up, so run it in a one-off container
with the server stopped:

```sh
docker compose stop burrow
docker compose cp family.local.json burrow:/app/var/family.local.json
docker compose run --rm --no-deps burrow bun run reset-family --yes
docker compose start burrow
```

## 3. After the first seed

From then on, manage people in the app at `/admin` → **People & passwords**:
add people, edit their details, reset passwords, or disable someone. Disabling
keeps their history. The roster file is only read when the database is seeded.

## No children in the house?

Open `/admin` → **House** and choose **Kids off**. Everyone in the household who is
not a guest then gets a list on the kitchen wall, and the screens drop the wording
meant for children. Each adult needs a wall PIN (Tasks admin screen) to tick their
own list. Nothing is deleted: **Kids on** brings the children's features back as
they were.

With kids off, adults can earn Koin too. Open `/wall-settings`, switch each person
on under **Who earns Koin**, set what tasks pay under **What jobs pay**, and add
rewards under **The shop**. Spend them on a phone: **Tasks**, then **My Koin**. The
wall can only set a reward aside; the person finishes it on their phone.

Zone Mode, the timed clean-up on the wall, includes everyone who has an unfinished
task whose name ends in "zone", such as "Kitchen zone". A Keeper starts it from the
home page or from the wall with their own PIN. Its built-in spoken lines stop saying
"Kids"; a line you have rewritten stays as you wrote it.

The sample house on the Map shows Guest Room, Office and Hobby Room instead of Kids
Room 1, Kids Room 2 and Playroom. A house pack of your own (`HOUSE-PACK.md`) keeps
the names you gave it. The sample speakers on the Music page keep their names until
you connect your own.

An adult who has studied memory cards before also gets a daily **Remembrall** task on
days with cards to review. It opens the cards, ticks itself when none are left, and
counts the days in a row with a review.
