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
actions (notes, timers, calendar adds, lights). `docker-compose.yml` defaults it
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
demo data to live data.

### Your household and your house (both private)

- **People:** see [`HOUSEHOLD-SETUP.md`](HOUSEHOLD-SETUP.md). The roster goes into the
  data volume **before the first start**.
- **Map:** see [`HOUSE-PACK.md`](HOUSE-PACK.md). Your floorplan goes in `local/overlay/`
  before you build.

### Build and start

```sh
docker compose build
docker compose up -d
docker compose logs -f burrow        # "The Burrow is open at http://0.0.0.0:7780"
docker compose exec burrow cat /app/var/initial-credentials.txt
```

Sign in at `http://<unraid-ip>:7780/`, then delete that file:
`docker compose exec burrow rm /app/var/initial-credentials.txt`.

To manage the stack from the Unraid UI, add it in Compose Manager with
`/mnt/user/appdata/homeplanner` as its path.

### Updating

```sh
cd /mnt/user/appdata/homeplanner
git pull
docker compose build && docker compose up -d
```

Data lives in the `burrow-data` volume and survives rebuilds.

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
