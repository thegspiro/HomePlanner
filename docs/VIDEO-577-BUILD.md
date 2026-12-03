# Video 577 Reference Build Guide (100% Optional Hardware & Voice Setup)

> [!IMPORTANT]
> **This hardware is 100% optional.**
> The Burrow runs on **any computer, laptop, mini PC, NAS, VM, or Docker host** (`bun start` or `docker compose up -d`) and displays on **any iPad, Android tablet, browser, laptop, or monitor** you already own. You do **not** need a Raspberry Pi 5, a 27" touchscreen, or Home Assistant to run The Burrow.

This guide documents the **optional physical build** that NetworkChuck assembled in Video 577 ("We Beat Skylight Calendar") for viewers who want to replicate the exact 27-inch kitchen wall display and local voice satellite ("Hey Pat").

---

## 1. Parts List (What NetworkChuck Used in Video 577)

| Component | Exact Model Used in Video 577 | Why We Picked It |
|---|---|---|
| **Touch Display** | **Waveshare 27" Capacitive Touch Monitor** (1920×1080 IPS, 10-point USB touch, HDMI) | Full 1080p matches the wall's fixed `1920×1080` stage (`client/src/wall/contract.ts`) with crisp glass touch and standard VESA mounting. |
| **Compute** | **Raspberry Pi 5 (8GB)** with active cooler and official 27W USB-C PSU | Drives 1080p60 Wayland Chromium animations, H.264 looping Live Photos, and local wake-word detection simultaneously without frame drops. |
| **Microphone HAT** | **Keyestudio ReSpeaker 2-Mic Pi HAT v1.0** (`wm8960` codec) | Gives the wall dedicated dual-microphone far-field voice pickup on the GPIO header while audio plays out through the monitor's HDMI speakers. |
| **Cables** | Micro-HDMI to HDMI cable + USB-A to USB-C/Micro-USB touch data cable | Carries video + HDMI audio to the Waveshare panel and returns capacitive touch events to the Pi 5. |

---

## 2. Where the Server Runs vs. Where the Screen Lives

In Video 577, the setup is split cleanly into two roles:

1. **The Burrow Server (`:7780`)** — runs anywhere on your home LAN (a Docker host, Proxmox VM, Mac Mini, NAS, or even on the Raspberry Pi 5 itself).
2. **The Kitchen Wall Kiosk (`/panel?voice=1`)** — the Raspberry Pi 5 mounted behind the 27" Waveshare monitor, running full-screen Wayland Chromium and an optional Linux Voice Assistant satellite.

All reference scripts for the Pi 5 and Home Assistant live in [`examples/video-577-pi-and-ha/`](../examples/video-577-pi-and-ha/).

---

## 3. Enabling the ReSpeaker 2-Mic Pi HAT (`wm8960-soundcard`)

The Keyestudio ReSpeaker 2-Mic Pi HAT v1.0 uses the `wm8960` I2S audio codec. On Raspberry Pi OS (Bookworm, 64-bit):

1. Open `/boot/firmware/config.txt` and enable I2S plus the `wm8960-soundcard` overlay:

```ini
# ReSpeaker 2-Mic Pi HAT v1.0
dtparam=i2s=on
dtoverlay=wm8960-soundcard
```

2. Reboot the Pi (`sudo reboot`) and verify both the HDMI audio device and `wm8960-soundcard` appear in `arecord -l` and `wpctl status`.

---

## 4. PipeWire Split Audio Routing (HDMI Speaker Out + HAT Mic In)

When you attach the ReSpeaker HAT, Linux often tries to route **both** microphone input and speaker output to the HAT's tiny 3.5mm jack. On the wall, we want:

- **Audio Output (Sink):** the Waveshare monitor's **HDMI** speakers (so Pat's voice and timers fill the kitchen).
- **Audio Input (Source):** the ReSpeaker **`wm8960-soundcard`** dual microphones.

We ship [`examples/video-577-pi-and-ha/wall/pipewire-wall.sh`](../examples/video-577-pi-and-ha/wall/pipewire-wall.sh) to lock this routing automatically using PipeWire's `wpctl`:

```bash
# Inspect your PipeWire sinks and sources:
wpctl status

# Run the helper (also called automatically by kiosk.service before Chromium starts):
bash examples/video-577-pi-and-ha/wall/pipewire-wall.sh
```

If your monitor or microphone reports a different description in `wpctl status`, set `WALL_AUDIO_SINK_MATCH` or `WALL_AUDIO_SOURCE_MATCH` in your environment.

---

## 5. Wayland Chromium Kiosk Flags (`kiosk.service`)

The kitchen wall runs Chromium natively on Wayland (`--ozone-platform=wayland`) at `1920×1080`. Two flags in [`examples/video-577-pi-and-ha/wall/kiosk.service`](../examples/video-577-pi-and-ha/wall/kiosk.service) are critical on local home networks:

```bash
/usr/bin/chromium \
  --kiosk \
  --ozone-platform=wayland \
  --enable-features=UseOzonePlatform \
  --disable-features=EncryptedClientHello,UseDnsHttpsSvcb \
  --autoplay-policy=no-user-gesture-required \
  --noerrdialogs \
  --disable-infobars \
  "http://192.168.1.1:7780/panel?voice=1"
```

- Why `--disable-features=EncryptedClientHello,UseDnsHttpsSvcb`? Chromium's DNS HTTPS/SVCB and ECH probes can stall or misroute split-horizon local LAN hostnames. Disabling them ensures instant local connections to your Burrow host.
- Why `--autoplay-policy=no-user-gesture-required`? Lets the wall play timer chimes and looping H.264 Live Photo clips on The Daily Burrow front page immediately after boot without waiting for a finger tap.
- Why `?voice=1`? Tells the wall UI (`client/src/wall/contract.ts` → `patFeedWanted`) to connect to the local voice satellite WebSocket feed at `ws://127.0.0.1:6055` so the `PAT` dock button reflects live listening/thinking/speaking states.

You can dry-run or run the automated Pi setup script anytime:

```bash
# Test the installer without modifying files:
bash examples/video-577-pi-and-ha/wall/setup-pi.sh --dry-run

# Run on your Raspberry Pi 5 pointing at your Burrow server:
BURROW_WALL_URL="http://192.168.1.1:7780/panel?voice=1" bash examples/video-577-pi-and-ha/wall/setup-pi.sh
```

---

## 6. Linux Voice Assistant Satellite & `lva_launch.py`

To wake the wall with **"Hey Pat"** (or by tapping the `PAT` dock door on screen), the Pi runs [Linux Voice Assistant](https://github.com/OHF-Voice/linux-voice-assistant) wrapped by [`examples/video-577-pi-and-ha/wall/lva_launch.py`](../examples/video-577-pi-and-ha/wall/lva_launch.py).

`lva_launch.py` adds three kitchen-wall behaviors on top of stock Linux Voice Assistant:

1. **One Ask, One Answer (`WALL_ONE_ASK=1`):** When Pat finishes speaking, the wall never re-opens the microphone automatically for a follow-up question in a noisy kitchen. It waits for a fresh wake word or a tap on the `PAT` button.
2. **Instant Stop (`cancel_run` over WebSocket `:6055`):** Tapping `PAT` while she is listening, thinking, speaking, or ringing a timer sends `{"command": "cancel_run"}` over the peripheral WebSocket (`ws://127.0.0.1:6055`), stopping playback and notifying Home Assistant immediately.
3. **Transcript Privacy Filter (`NoTranscripts`):** Redacts `text` and `speech` fields from systemd journal logs so kitchen conversations are never written to disk logs.

Launch it inside your Linux Voice Assistant virtual environment:

```bash
WALL_ONE_ASK=1 ~/linux-voice-assistant/.venv/bin/python \
  examples/video-577-pi-and-ha/wall/lva_launch.py \
  --name "Kitchen Wall" \
  --wake-model "hey_pat" \
  --peripheral-server-host 127.0.0.1 \
  --peripheral-server-port 6055
```

Then add the discovered ESPHome voice satellite in **Home Assistant → Settings → Devices & Services → ESPHome**.

---

## 7. Home Assistant Webhooks for Pat & Zone Mode

Import [`examples/video-577-pi-and-ha/home-assistant/pat-and-zone-mode.yaml`](../examples/video-577-pi-and-ha/home-assistant/pat-and-zone-mode.yaml) into Home Assistant to connect voice sentences and whole-house chore timers back to The Burrow:

- `POST /api/m/grocery/dinner/voice` — *"Hey Pat, tonight's dinner is homemade tacos."*
- `POST /api/m/calendar/countdowns/voice` — *"Hey Pat, add a countdown for Summer Camp on 2026-07-15."*
- `POST /api/m/calendar/events/voice` — *"Hey Pat, add Piano Lesson to the family calendar on Friday."* (Displays an instant **Undo** button on the wall screen so anyone can cancel a misheard event without a PIN.)
- `POST /api/m/tasks/zone-mode/start` — *"Hey Pat, start Zone Mode."* (Uses a parent-bound `tasks:keeper` token with `{"via": "voice"}`, alongside Pat's 3 voice webhook doors above.)
- `script.zone_mode` — receives `{cue, message, music}` from The Burrow when a chore timer starts, hits halfway, hits two minutes, sounds the buzzer, completes a full sweep, or locks/unlocks house media devices.
