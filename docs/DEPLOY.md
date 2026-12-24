# Deploying HomePlanner: Unraid server + Raspberry Pi wall

Two machines, two jobs:

| Machine | Job | Port |
|---|---|---|
| **Unraid** (Docker) | Runs the server and keeps the data | 7780 |
| **Raspberry Pi 5** + touchscreen | Shows `/panel` full screen; stores nothing | none |

Phones and laptops open `http://<unraid-ip>:7780/`. The wall opens
`http://<unraid-ip>:7780/panel`.

---

## 1. The server on Unraid

These steps use the Unraid terminal (or SSH) and the **Docker Compose Manager**
plugin (Apps → search "Compose Manager"). Paths assume `/mnt/user/appdata`.

### Get the code

```sh
cd /mnt/user/appdata
git clone https://github.com/thegspiro/HomePlanner.git homeplanner
cd homeplanner
```

If `git` is not available on your Unraid:

```sh
docker run --rm -v /mnt/user/appdata:/git alpine/git clone https://github.com/thegspiro/HomePlanner.git /git/homeplanner
```

### Settings: `.env` (never committed)

```sh
cp .env.example .env
```

At minimum set:

```sh
BURROW_TZ=America/New_York
# Backups (`bun run export`) go into the data volume, not the container:
BURROW_EXPORT=/app/var/export
```

`BURROW_WALL_NETS` controls which addresses may use the wall's login-free
actions (notes, timers, calendar adds, lights) and see the house map and cameras. `docker-compose.yml` defaults it
to `127.0.0.1,::1,private`, meaning any device on a private network. To allow only
the Pi, give it a fixed IP in your router and set:

```sh
BURROW_WALL_NETS=127.0.0.1,::1,192.168.1.60
```

After a restart, check from the Pi that the wall can still add a note. Some
Docker network setups rewrite the source address; if that happens, go back to
`private`.

Integration keys (Google Calendar, Home Assistant, Immich, Music Assistant) go
in the same file. Each one is optional and switches only its own module from
demo data to live data. Google Calendar needs three settings here and
the rest happens on the Connections page; see
[`CALENDAR-SETUP.md`](CALENDAR-SETUP.md). After editing `.env`, run
`docker compose up -d`: it recreates the container with the new values and
leaves the data volume alone.

### Your household and your house (both private)

- **People:** see [`HOUSEHOLD-SETUP.md`](HOUSEHOLD-SETUP.md). The roster goes into the
  data volume **before the first start**.
- **Map:** see [`HOUSE-PACK.md`](HOUSE-PACK.md). Your floorplan goes in `local/overlay/`
  before you build.

### Build and start

```sh
docker compose build
docker compose create                                   # container + volume, not started yet
docker compose cp family.local.json burrow:/app/var/family.local.json
docker compose up -d                                    # the first start seeds from your roster
docker compose logs -f burrow        # "The Burrow is open at http://0.0.0.0:7780"  (Ctrl+C to stop following)
docker compose exec burrow cat /app/var/initial-credentials.txt
```

The `cp` line must come before the first `up -d`; see the pitfalls below.

Sign in at `http://<unraid-ip>:7780/` with a username and password from that
file, then delete it: `docker compose exec burrow rm /app/var/initial-credentials.txt`.
Forgotten a password? Set a new one at any time:
`docker compose exec burrow bun server/seed.ts --set-secret <username> '<new password>'`.

### First-run pitfalls

- **Signed in as "Alex", with kids you don't have?** The server started before
  `family.local.json` was in the volume, so it seeded the demo family. Swap in
  your roster with the steps in
  [`HOUSEHOLD-SETUP.md` → *Already started with the demo family?*](HOUSEHOLD-SETUP.md#already-started-with-the-demo-family).
- **Keep everything under `/mnt/user/appdata`.** On Unraid, `/root` (your home
  folder, `~`) lives in RAM and is wiped on every reboot. A clone or a
  `family.local.json` left there disappears.
- **Clone the HomePlanner fork, not the original.** `git remote -v` in the folder
  should show `thegspiro/HomePlanner`. A clone of `theNetworkChuck/the-burrow`
  runs, but has none of this fork's changes: no blank household template, no
  house settings, no seasonal palettes, no printer.
- **Run `docker compose` commands from the folder that holds `docker-compose.yml`.**
  The container is named `the-burrow`, so from anywhere else use
  `docker exec the-burrow …` instead of `docker compose exec burrow …`.
- **`/wall-settings` ("The kitchen wall" in the menu) is the wall's *settings* page.** The wall itself is
  `http://<unraid-ip>:7780/panel`.

To manage the stack from the Unraid UI, add it in Compose Manager with
`/mnt/user/appdata/homeplanner` as its path.

### Updating

```sh
cd /mnt/user/appdata/homeplanner
git pull
docker compose build && docker compose up -d
```

Data lives in the `burrow-data` volume and survives rebuilds.

### Updating automatically every night

`tools/auto-update.sh` does the update above on its own, only when `main` has
new commits, and backs up first. It also rebuilds once when the folder already
has a version the script never deployed, such as after a `git pull` with no
rebuild, and on its first run. In order it:

1. takes a verified snapshot of the database inside the running container, into
   the data volume at `/app/var/backups` (the newest 14 are kept);
2. fast-forwards the checkout;
3. runs `docker compose build` and `docker compose up -d`;
4. waits for the server to answer.

It changes nothing if the container is stopped, if the snapshot fails, or if
the checkout has edits to tracked files or commits that `main` does not have.
Untracked files such as `.env`, `family.local.json` and `local/overlay/` are
left alone. If `main` starts tracking a path one of them occupies, the update
is refused rather than overwrite it. If the build fails, the checkout goes back
to where it was and the old container keeps running, so the next night tries
again. A run stopped part-way (a reboot, Ctrl+C) after the code moved is
finished by the next run. If the new server
does not answer, the script exits with an error and leaves it for you. It does
not put the old code back, because the new code may already have updated the
database.

Try it by hand first:

```sh
cd /mnt/user/appdata/homeplanner
sh tools/auto-update.sh --dry-run     # says whether an update is waiting; changes nothing
sh tools/auto-update.sh               # the real thing
```

**On Unraid,** use the **User Scripts** plugin (Apps → search "User Scripts"):

1. Settings → User Scripts → **Add New Script**, and name it `homeplanner-update`.
2. Edit the script so it reads:
   ```sh
   #!/bin/sh
   sh /mnt/user/appdata/homeplanner/tools/auto-update.sh
   ```
3. Set the schedule to **Custom** with `17 3 * * *` (3:17 every night).

The plugin keeps each run's output; open it with the log icon next to the
script.

**On any other Linux host,** add a line with `crontab -e` as a user that can run
`docker`:

```sh
17 3 * * * sh /path/to/homeplanner/tools/auto-update.sh >> /path/to/homeplanner-update.log 2>&1
```

If a run fails with `detected dubious ownership`, the folder belongs to a
different user from the one running the script. Run the script as the folder's
owner, or run
`git config --global --add safe.directory /mnt/user/appdata/homeplanner` once.

Each snapshot is a complete, integrity-checked copy of the database
(`burrow-<date>-<time>.sqlite`), and photos and other media are copied beside
the snapshots into `/app/var/backups/media`. List them with
`docker compose exec burrow ls /app/var/backups`.

### Backups

```sh
docker compose exec burrow bun run export      # writes Markdown/JSON to /app/var/export
```

The export folder is in the volume. Include the volume in your Unraid backup
(for example the Appdata Backup plugin).

---

## 2. The wall on the Raspberry Pi 5

Hardware: Pi 5, the 27" 2560×1440 touchscreen over HDMI, and the screen's USB
cable to the Pi (touch input travels over USB).

1. Flash **Raspberry Pi OS (64-bit, with desktop)**. In the imager, set the
   user, Wi-Fi (or use Ethernet), and enable SSH.
2. Boot it, then on the Pi:
   ```sh
   sudo apt update && sudo apt install -y chromium git
   git clone https://github.com/thegspiro/HomePlanner.git
   cd HomePlanner/examples/pi-kiosk
   sh setup-kiosk.sh --url http://<unraid-ip>:7780/panel --dry-run       # see what it will do
   sh setup-kiosk.sh --url http://<unraid-ip>:7780/panel --no-blanking --autologin
   sudo reboot
   ```
3. After the reboot the wall opens full screen. It reopens by itself if it
   closes or the server restarts.

What the script does: it writes `~/.config/systemd/user/homeplanner-kiosk.service`
and enables it. `--no-blanking` and `--autologin` are the only steps that touch
system settings (`raspi-config`). Leave them out to set those yourself.

**Receipt printer (optional):** plug the 58mm printer into the Pi's USB and
add `--printer` when you run the installer:

```sh
sh setup-kiosk.sh --url http://<unraid-ip>:7780/panel --printer --no-blanking --autologin
```

This installs `homeplanner-print.service`. While the printer is plugged in, it
checks the server every 15 seconds for a queued sheet, prints it, and reports
it printed. `--printer` also adds you to the `lp` group (`sudo usermod`), which
takes effect after a reboot. Check that the printer appeared with
`ls -l /dev/usb/lp0`. Watch it with
`journalctl --user -u homeplanner-print.service -f`. The Pi's address must be
in `BURROW_WALL_NETS` on the server (the default `private` covers it).

**Screen size:** the wall's layout is 1920×1080 and scales to fit. The
2560×1440 screen has the same 16:9 shape, so it fills the screen exactly. If
animations stutter, set the Pi's display to 1920×1080 (Screen Configuration)
and let the monitor upscale.

**Useful commands on the Pi:**

```sh
systemctl --user restart homeplanner-kiosk.service   # reload the wall
systemctl --user stop homeplanner-kiosk.service      # get to the desktop
journalctl --user -u homeplanner-kiosk.service -f    # logs
```
