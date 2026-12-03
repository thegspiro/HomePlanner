#!/usr/bin/env python3
"""Prove the wall's cancel_run against the voice software's own classes, with no sound, no Home Assistant
and no port.

Run it on the wall's Pi with Linux Voice Assistant's own python, from a folder that also holds the
lva_launch.py being proved:

    ~/linux-voice-assistant/.venv/bin/python probe_cancel.py

Real: VoiceSatelliteProtocol, MpvMediaPlayer, PeripheralAPIServer._dispatch_command (fed the literal JSON
the page sends) and its event emission, at the commit the wall pins. Faked: LibMpvPlayer (records and plays
nothing; a track ends when the probe says so), the link to Home Assistant (every message is recorded at
APIServer.send_messages, the class it leaves through), the feed's sockets, and Home Assistant itself
(HomeAssistant below, as read in its public source, not run). soundcard is never imported, so no audio server
is touched; nothing binds a port or contacts a host.

Each scenario runs twice: on the launcher as the wall runs it today (one-ask, no cancel_run), then with
install_cancel(). It passes only when the patched run passes every check and the run without the patch fails
one (idle passes either way: nothing is active). One line per scenario, "PASS|FAIL <name> <json>", after one
line each for the commit and the patched attributes. Then the races, with install_cancel() only: a thread of the
voice software paused where an audit named it while Stop runs, one line each, "RACE PASS|FAIL <name> <json>".
Exit 1 on any FAIL. WALL_STOP_REQUEST is read as the service reads it and kept for every scenario: pass the
service's own value to prove the setting the wall runs with. Written for Python 3.11.
"""
import asyncio
import json
import logging
import os
import subprocess
import sys
import threading
import time
import types
from pathlib import Path
from types import SimpleNamespace

# Only __main__'s functions use soundcard, and importing the real one connects to the audio server.
sys.modules.setdefault("soundcard", types.ModuleType("soundcard"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import linux_voice_assistant  # noqa: E402
from aioesphomeapi.api_pb2 import (  # noqa: E402
    VoiceAssistantAnnounceFinished,
    VoiceAssistantAnnounceRequest,
    VoiceAssistantAudio,
    VoiceAssistantRequest,
    VoiceAssistantTimerEventResponse,
)
from aioesphomeapi.model import VoiceAssistantEventType, VoiceAssistantTimerEventType  # noqa: E402
from linux_voice_assistant import api_server, mpv_player  # noqa: E402
from linux_voice_assistant.models import Preferences, ServerState  # noqa: E402
from linux_voice_assistant.peripheral_api import PeripheralAPIServer  # noqa: E402
from linux_voice_assistant.player.state import PlayerState  # noqa: E402
from linux_voice_assistant.satellite import VoiceSatelliteProtocol  # noqa: E402

import lva_launch  # noqa: E402

LVA_COMMIT = "d500ce15d9526c4562e379428d79d3b69edf0ac0"
CANCEL = '{"command":"cancel_run"}'
ANSWER = "http://ha.invalid/api/tts_proxy/answer-"
ANNOUNCEMENT = "http://ha.invalid/api/tts_proxy/announcement.mp3"
TAP, WAKE, RING, ENDED = "start_listening.flac", "wake_word_triggered.flac", "timer_finished.flac", "pipeline_ended.flac"
FEED_WORDS = {"wake_word_detected", "stt_text", "thinking", "tts_text", "tts_speaking", "pipeline_error", "listening", "muted"}


def turn(n):
    """One answered turn in the order the recorded real turn's events arrived (made-up words)."""
    url = f"{ANSWER}{n}.mp3"
    return [("RUN_START", {"url": url}), ("STT_START", {}), ("STT_VAD_START", {}), ("STT_VAD_END", {}),
            ("STT_END", {"text": "what is for dinner"}), ("INTENT_START", {}),
            ("INTENT_PROGRESS", {"tts_start_streaming": "1"}), ("INTENT_END", {"continue_conversation": "1"}),
            ("TTS_START", {"text": "soup"}), ("TTS_END", {"url": url}), ("RUN_END", {})]


def unheard(n):
    """A turn that heard nothing: it ends with no answer, so the satellite plays its pipeline-ended sound."""
    return [("RUN_START", {"url": f"{ANSWER}{n}.mp3"}), ("STT_START", {}),
            ("ERROR", {"code": "stt-no-text-recognized"}), ("RUN_END", {})]


class FakeMpv:
    """LibMpvPlayer as MpvMediaPlayer uses it (player/libmpv.py is not in the copy): records, plays nothing.
    Assumed, not read: its stop() does not call the done callback itself; MpvMediaPlayer.stop() does."""

    def __init__(self, device=None):
        self.urls, self._done, self._state = [], None, PlayerState.IDLE

    def play(self, url, done_callback=None, stop_first=False):
        self.urls.append(url)
        self._done, self._state = done_callback, PlayerState.PLAYING

    def stop(self, for_replacement=False):
        self._done, self._state = None, PlayerState.IDLE

    def state(self):
        return self._state

    def finish(self):
        """The track reaches its end and mpv calls back."""
        if self._state != PlayerState.PLAYING:
            return
        done, self._done, self._state = self._done, None, PlayerState.IDLE
        if done:
            done()

    def pause(self):
        self._state = PlayerState.PAUSED

    def resume(self):
        self._state = PlayerState.PLAYING

    def set_volume(self, volume):
        pass

    def duck(self, factor=0.5):
        pass

    def unduck(self):
        pass


def record_send(self, msgs):
    msgs = list(msgs)
    self.__dict__.setdefault("probe_sent", []).extend(msgs)
    hook = self.__dict__.get("probe_on_send")
    if hook:
        hook(msgs)


mpv_player.LibMpvPlayer = FakeMpv
api_server.APIServer.send_messages = record_send


class Feed:
    """A peripheral socket: records the event names the service sends it."""

    def __init__(self):
        self.events = []

    async def send(self, raw):
        self.events.append(json.loads(raw)["event"])


class HomeAssistant:
    """Home Assistant's side of a run, as read in its public source (not run here): a start request opens a
    run and first ends any run still open (assist_satellite/entity.py 448, 541-548); a stop request ends the
    open run with RUN_END (esphome/assist_satellite.py 630-635, 799-804); a run whose audio stopped never ends
    by itself (esphome/assist_satellite.py 781-792). With silent_stop it ends a stopped run without a RUN_END,
    the case where the satellite would wait for an end that never comes."""

    def __init__(self, turns, silent_stop=False):
        self.turns, self.left, self.opened, self.ended_by_start = list(turns), [], [], 0
        self.silent_stop = silent_stop

    def request(self, req):
        out = [("RUN_END", {})] if self.left and (req.start or not self.silent_stop) else []
        self.ended_by_start += bool(out) and req.start
        self.left = list(self.turns.pop(0)) if req.start else []
        if req.start:
            self.opened.append(self.left[0][1]["url"])
        return out

    def advance(self, count=None):
        count = len(self.left) if count is None else count
        out, self.left = self.left[:count], self.left[count:]
        return out


async def flush():
    for _ in range(6):
        await asyncio.sleep(0)


class Rig:
    def __init__(self, turns, silent_stop=False):
        self.tts, self.music = mpv_player.MpvMediaPlayer(), mpv_player.MpvMediaPlayer()
        self.state = ServerState(
            name="probe", friendly_name="probe", mac_address="00:00:00:00:00:00", ip_address="127.0.0.1",
            network_interface="lo", version="probe", esphome_version="probe", entities=[], available_wake_words={},
            wake_words={}, active_wake_words=set(), stop_word=SimpleNamespace(id="stop", is_active=False),
            music_player=self.music, tts_player=self.tts, wakeup_sound=WAKE, start_listening_sound=TAP,
            processing_sound="processing.wav", timer_finished_sound=RING, mute_sound="mute_on.flac",
            unmute_sound="mute_off.flac", pipeline_ended_sound=ENDED, button_double_press_sound="b2.flac",
            button_triple_press_sound="b3.flac", button_long_press_sound="bl.flac", preferences=Preferences(),
            preferences_path=Path("/nonexistent/probe/preferences.json"), download_dir=Path("/nonexistent/probe"))
        self.api = PeripheralAPIServer(host="127.0.0.1", port=0)
        self.api.set_state(self.state)
        self.state.peripheral_api = self.api
        self.api._loop = asyncio.get_running_loop()
        self.page, self.watch = Feed(), Feed()
        self.api._clients.update({self.page, self.watch})
        self.sat = VoiceSatelliteProtocol(self.state)
        self.sat.probe_sent = []
        self.ha, self.read = HomeAssistant(turns, silent_stop), 0

    async def settle(self):
        """Hand every new request to Home Assistant and its answers to the satellite, until quiet."""
        while True:
            await flush()
            new = self.sat.probe_sent[self.read:]
            self.read += len(new)
            frames = [f for m in new if isinstance(m, VoiceAssistantRequest) for f in self.ha.request(m)]
            if not new:
                return
            self.deliver(frames)

    def deliver(self, frames):
        for name, data in frames:
            self.sat.handle_voice_event(VoiceAssistantEventType[f"VOICE_ASSISTANT_{name}"], data)

    async def command(self, name):
        await self.api._dispatch_command(json.dumps({"command": name}))
        await self.settle()

    async def tap(self):
        await self.command("start_listening")

    async def hey_pat(self):
        self.sat.wakeup(SimpleNamespace(wake_word="hey pat", id="hey_pat"), None)
        await self.settle()

    async def track_ends(self):
        self.tts._player.finish()
        await self.settle()

    async def home_assistant(self, count=None):
        self.deliver(self.ha.advance(count))
        await self.settle()

    async def room_talks(self):
        """The audio thread hands the satellite three blocks of the room."""
        for _ in range(3):
            self.sat.handle_audio(b"\0" * 640, b"\0" * 640)
        await self.settle()

    async def message(self, msg):
        list(self.sat.handle_message(msg))
        await self.settle()

    def mark(self):
        return len(self.sat.probe_sent), len(self.watch.events), len(self.tts._player.urls)

    def since(self, mark):
        sent = self.sat.probe_sent[mark[0]:]
        urls = self.tts._player.urls[mark[2]:]
        return {
            "audio": sum(isinstance(m, VoiceAssistantAudio) for m in sent),
            "starts": sum(isinstance(m, VoiceAssistantRequest) and m.start for m in sent),
            "stop_requests": sum(isinstance(m, VoiceAssistantRequest) and not m.start for m in sent),
            "other_sends": sorted({type(m).__name__ for m in sent} - {"VoiceAssistantAudio", "VoiceAssistantRequest", "VoiceAssistantAnnounceFinished"}),
            "answers": [u for u in urls if isinstance(u, str) and u.startswith(ANSWER)],
            "rings": urls.count(RING),
            "plays": len(urls),
            "sends": len(sent),
            "events": self.watch.events[mark[1]:],
        }


async def listening(rig):
    await rig.tap()
    await rig.track_ends()
    await rig.home_assistant(3)
    await rig.room_talks()


async def thinking(rig):
    await listening(rig)
    await rig.home_assistant(3)


async def speaking(rig):
    await thinking(rig)
    await rig.home_assistant(1)


async def speaking_after_end(rig):
    await speaking(rig)
    await rig.home_assistant()


async def ended_sound(rig):
    await rig.tap()
    await rig.track_ends()
    await rig.home_assistant()


async def ring(rig):
    await listening(rig)
    await rig.message(VoiceAssistantTimerEventResponse(
        event_type=int(VoiceAssistantTimerEventType.VOICE_ASSISTANT_TIMER_FINISHED), timer_id="probe", name="",
        total_seconds=60, seconds_left=0, is_active=False))


async def announcement(rig):
    await rig.message(VoiceAssistantAnnounceRequest(media_id=ANNOUNCEMENT, text="", start_conversation=False))


async def muted(rig):
    await listening(rig)
    await rig.command("mute_mic")


async def second_thread(rig):
    """The chime ends on the player's own thread at the moment the cancel arrives: the start request is in
    flight when the cancel runs."""
    await rig.tap()
    in_flight = threading.Event()

    def hold(msgs):
        if any(isinstance(m, VoiceAssistantRequest) and m.start for m in msgs):
            in_flight.set()
            time.sleep(0.3)

    rig.sat.probe_on_send = hold
    rig.racer = threading.Thread(target=rig.tts._player.finish)
    rig.racer.start()
    await asyncio.get_running_loop().run_in_executor(None, in_flight.wait, 5)


async def nothing(rig):
    pass


# name, setup, Home Assistant has the speech at the cut, stop request expected, extra events allowed, switch off
SCENARIOS = [
    ("chime", lambda r: r.tap(), False, 0, set(), False),
    ("chime-hey-pat", lambda r: r.hey_pat(), False, 0, set(), False),
    ("listening", listening, False, 1, set(), False),
    ("listening-no-stop-request", listening, False, 0, set(), True),
    ("listening-silent-stop", listening, False, 1, set(), False),
    ("thinking", thinking, True, 1, set(), False),
    ("thinking-no-stop-request", thinking, True, 0, set(), True),
    ("speaking", speaking, True, 1, set(), False),
    ("speaking-no-stop-request", speaking, True, 0, set(), True),
    ("speaking-after-run-end", speaking_after_end, True, 0, set(), False),
    ("ended-sound", ended_sound, False, 0, set(), False),
    ("ring-during-run", ring, False, 1, set(), False),
    ("announcement", announcement, False, 0, set(), False),
    ("muted", muted, False, 1, set(), False),
    ("second-thread", second_thread, False, 1, {"listening"}, False),
    ("idle", nothing, False, 0, set(), False),
]


# The stop-request switch as the probe was started with it (the service's own setting, when the operator passes
# it). A switch-off scenario turns it off for itself only, and every scenario ends with it put back as it was.
STARTED_STOP_REQUEST = os.environ.get("WALL_STOP_REQUEST")


def restore_stop_request():
    if STARTED_STOP_REQUEST is None:
        os.environ.pop("WALL_STOP_REQUEST", None)
    else:
        os.environ["WALL_STOP_REQUEST"] = STARTED_STOP_REQUEST


def stop_requests_on():
    """The launcher's own reading of the switch (lva_launch.py, cancel_run)."""
    return os.environ.get("WALL_STOP_REQUEST", "1").strip() != "0"


async def run(name, setup, speech_in, expect_stop, allow, switch_off):
    turns = [unheard(1) if name == "ended-sound" else turn(1), turn(2), turn(3)]
    if switch_off:
        os.environ["WALL_STOP_REQUEST"] = "0"
    if not stop_requests_on():
        expect_stop = 0
    try:
        rig = Rig(turns, silent_stop=name.endswith("silent-stop"))
        await setup(rig)
        was_muted, mark = rig.state.muted, rig.mark()
        await rig.api._dispatch_command(CANCEL)
        rig.api._clients.discard(rig.page)  # the page's socket closes at once
        if getattr(rig, "racer", None):
            rig.racer.join(5)
            rig.sat.probe_on_send = None
        await rig.settle()
        playing = rig.tts.is_playing
        if name == "idle":
            after = rig.since(mark)
            ok = after["sends"] == 0 and after["plays"] == 0 and after["events"] == [] and not playing and rig.state.muted == was_muted
            return ok, {"after": after, "muted": [was_muted, rig.state.muted]}
        # Time passes: the room keeps talking, Home Assistant carries on with what it has, playback runs out.
        await rig.room_talks()
        if rig.ha.left and (speech_in or rig.since(mark)["audio"]):
            await rig.home_assistant()
        for _ in range(2):
            await rig.track_ends()
        after = rig.since(mark)
        now_muted = rig.state.muted
        # Then a fresh turn, by tap ("Hey Pat" where the cut was a wake word).
        if rig.state.muted:
            await rig.command("unmute_mic")
        rig.api._clients.add(rig.page)
        wake_mark, runs_before, late_before = rig.mark(), len(rig.ha.opened), rig.ha.ended_by_start
        await (rig.hey_pat() if name == "chime-hey-pat" else rig.tap())
        await rig.track_ends()
        await rig.home_assistant(3)
        await rig.room_talks()
        await rig.home_assistant()
        await rig.track_ends()
        woke = rig.since(wake_mark)
        wake = {"starts": woke["starts"], "audio": woke["audio"], "answers": woke["answers"],
                "opened": rig.ha.opened[runs_before:], "old_end_after_start": rig.ha.ended_by_start - late_before,
                "events": woke["events"], "free": not rig.sat._pipeline_active}
        events = after["events"]
        ok = (not playing and after["audio"] == 0 and after["starts"] == 0 and not after["answers"]
              and after["rings"] == 0 and after["stop_requests"] == expect_stop and not after["other_sends"]
              and events.count("idle") == 1 and events[-1] == "idle" and not (set(events) & (FEED_WORDS - allow))
              and was_muted == now_muted
              and wake["starts"] == 1 and wake["audio"] > 0 and len(wake["opened"]) == 1 and wake["answers"] == wake["opened"]
              and wake["free"] and "listening" in wake["events"] and wake["events"][-1] == "idle")
        return ok, {"after": after, "playing_after_cancel": playing, "muted": [was_muted, now_muted], "wake": wake}
    finally:
        restore_stop_request()


# The races: a thread of the voice software paused at the point an audit named, and Stop run meanwhile. Each
# drives the satellite by hand (no HomeAssistant model: the race decides when its answers arrive) and runs
# with install_cancel() only; the launcher without it has no cancel_run to race.
START = '{"command":"start_listening"}'


class Pause:
    """A point where one thread waits until the probe lets it go."""

    def __init__(self):
        self.reached, self.go = threading.Event(), threading.Event()

    def hold(self):
        self.reached.set()
        self.go.wait(5)


async def reached(pause):
    return await asyncio.get_running_loop().run_in_executor(None, pause.reached.wait, 5)


async def activate(rig, hey_pat=False):
    """A tap, or "Hey Pat": the turn starts and its chime plays."""
    if hey_pat:
        rig.sat.wakeup(SimpleNamespace(wake_word="hey pat", id="hey_pat"), None)
    else:
        await rig.api._dispatch_command(START)
    await flush()


async def chime_ends(rig):
    rig.tts._player.finish()
    await flush()


def starts(rig, mark):
    return [m.wake_word_phrase for m in rig.sat.probe_sent[mark[0]:] if isinstance(m, VoiceAssistantRequest) and m.start]


async def race_audio_block(rig):
    """While Pat listens, the audio thread passes handle_audio's streaming check for a block of the room and
    pauses before sending it (in the read of state.muted, the statement between the check and the send); Stop
    runs meanwhile. Nothing of the room may leave once cancel_run has returned."""
    await activate(rig)
    await chime_ends(rig)
    pause = Pause()

    class Muted:
        def __bool__(self):
            pause.hold()
            return False

    rig.state.muted = Muted()
    audio = threading.Thread(target=rig.sat.handle_audio, args=(b"\0" * 640, b"\0" * 640))
    audio.start()
    paused = await reached(pause)
    # If the cancel waits for the paused block, the event loop waits with it: the release comes from a timer.
    threading.Timer(0.2, pause.go.set).start()
    await rig.api._dispatch_command(CANCEL)
    returned = rig.mark()
    audio.join(5)
    rig.state.muted = False
    late = rig.since(returned)["audio"]
    return paused and late == 0 and not audio.is_alive(), {"paused": paused, "audio_after_cancel": late}


async def race_late_run_start(rig):
    """Stop lands after the first start request is out and before its RUN_START arrives; a second tap sends a
    fresh request; then the first run's RUN_START arrives, late, and Home Assistant ends that run (it heard
    nothing), and the second run follows. Nothing of the first run may reach the feed or the speaker."""
    await activate(rig)
    await chime_ends(rig)
    await rig.api._dispatch_command(CANCEL)
    await flush()
    await activate(rig)
    await chime_ends(rig)
    mark = rig.mark()
    rig.deliver(unheard(1))
    rig.deliver(turn(2))
    await flush()
    await chime_ends(rig)  # the second run's answer plays out
    after = rig.since(mark)
    ok = (after["answers"] == [f"{ANSWER}2.mp3"] and after["plays"] == 1 and "pipeline_error" not in after["events"]
          and after["events"][-1] == "idle" and not rig.sat._pipeline_active)
    return ok, {"after": after, "free": not rig.sat._pipeline_active}


async def race_stale_chime(rig, hey_pat):
    """The player's thread takes a turn's chime-finished callback and stalls before it runs; Stop runs, a new
    turn starts and its chime plays; then the stalled callback runs. The old turn's callback may send nothing:
    the one start request comes when the new chime ends."""
    pause, racer = Pause(), []
    log = logging.getLogger("MpvMediaPlayer")

    class StallPlayerThread(logging.Filter):
        def filter(self, record):
            if threading.current_thread() in racer and record.msg == "Playlist finished, invoking done_callback":
                pause.hold()
            return record.levelno >= logging.WARNING

    stall, level = StallPlayerThread(), log.level
    log.addFilter(stall)
    log.setLevel(logging.DEBUG)
    try:
        await activate(rig, hey_pat)
        racer.append(threading.Thread(target=rig.tts._player.finish))
        racer[0].start()
        paused = await reached(pause)
        mark = rig.mark()
        await rig.api._dispatch_command(CANCEL)
        await flush()
        await activate(rig, hey_pat)
        pause.go.set()
        racer[0].join(5)
        await flush()
        early = starts(rig, mark)
        await chime_ends(rig)
        sent = starts(rig, mark)
    finally:
        log.removeFilter(stall)
        log.setLevel(level)
    phrase = "hey pat" if hey_pat else ""
    ok = paused and early == [] and sent == [phrase] and rig.sat._is_streaming_audio
    return ok, {"paused": paused, "starts_before_new_chime_ends": early, "starts": sent}


class StallPlayer:
    """The player's thread takes a track's call-back and stalls before running it (MpvMediaPlayer logs
    "Playlist finished, invoking done_callback" between the two), until the probe lets it go."""

    def __init__(self, rig):
        self.rig, self.pause, self.thread = rig, Pause(), None
        self.log = logging.getLogger("MpvMediaPlayer")
        stall = self

        class Filter(logging.Filter):
            def filter(self, record):
                if threading.current_thread() is stall.thread and record.msg == "Playlist finished, invoking done_callback":
                    stall.pause.hold()
                return record.levelno >= logging.WARNING

        self.filter, self.level = Filter(), self.log.level

    async def take(self):
        self.log.addFilter(self.filter)
        self.log.setLevel(logging.DEBUG)
        self.thread = threading.Thread(target=self.rig.tts._player.finish)
        self.thread.start()
        return await reached(self.pause)

    def release(self):
        self.pause.go.set()
        self.thread.join(5)
        self.log.removeFilter(self.filter)
        self.log.setLevel(self.level)


async def race_stale_ending(rig, kind):
    """The player's thread takes the call-back of an answer, an announcement or the pipeline-ended sound and
    stalls before running it; Stop runs, a tap starts a new turn and its chime plays; then the stalled call-back
    runs. It may change nothing of the new turn: the new turn stays on and its chime sends its start request."""
    if kind == "announcement":
        await rig.message(VoiceAssistantAnnounceRequest(media_id=ANNOUNCEMENT, text="", start_conversation=False))
    else:
        await activate(rig)
        await chime_ends(rig)
        rig.deliver(turn(1)[:7] if kind == "answer" else unheard(1))  # the answer plays / the ended sound plays
        await flush()
    stall = StallPlayer(rig)
    try:
        paused = await stall.take()
        mark = rig.mark()
        await rig.api._dispatch_command(CANCEL)
        await flush()
        await activate(rig)
    finally:
        stall.release()
    await flush()
    events = rig.since(mark)["events"]
    on = rig.sat._pipeline_active
    await chime_ends(rig)
    sent = starts(rig, mark)
    ok = paused and on and sent == [""] and rig.sat._is_streaming_audio and events == ["idle"]
    return ok, {"paused": paused, "new_turn_on": on, "events": events, "starts": sent}


async def race_wake_during_stop(rig):
    """'Hey Pat' as Stop finishes: the audio thread hears the wake while cancel_run is between clearing the
    turn and stopping the player (in stop()'s first statement). The wake is either refused or a whole turn of
    its own after the Stop: never accepted and then lost."""
    await activate(rig)
    await chime_ends(rig)
    loop_thread, heard, audio = threading.current_thread(), threading.Event(), []

    class Words(set):
        def discard(self, item):
            if threading.current_thread() is loop_thread and not audio:
                audio.append(threading.Thread(target=lambda: (rig.sat.wakeup(SimpleNamespace(wake_word="hey pat", id="hey_pat"), None), heard.set())))
                audio[0].start()
                # If the wake waits for the Stop, the Stop goes on once this wait gives up.
                heard.wait(0.3)
            super().discard(item)

    rig.state.active_wake_words = Words(rig.state.active_wake_words)
    mark = rig.mark()
    await rig.api._dispatch_command(CANCEL)
    if audio:
        audio[0].join(5)
    rig.state.active_wake_words = set(rig.state.active_wake_words)
    await flush()
    await chime_ends(rig)
    sent, events = starts(rig, mark), rig.since(mark)["events"]
    ok = bool(audio) and sent == ["hey pat"] and rig.sat._is_streaming_audio and events.count("idle") == 1
    return ok, {"woke_inside_stop": bool(audio), "starts": sent, "events": events}


async def race_wake_chime_after_stop(rig):
    """'Hey Pat': the wake event reaches the wall and the audio thread pauses before the chime starts (in
    duck(), the statement between them); Stop runs meanwhile. Once cancel_run has returned, no chime plays and
    Pat is not on."""
    pause, audio = Pause(), []
    duck = rig.music.duck

    def held_duck(factor=0.5):
        if threading.current_thread() in audio:
            pause.hold()
        duck(factor)

    rig.music.duck = held_duck
    audio.append(threading.Thread(target=rig.sat.wakeup, args=(SimpleNamespace(wake_word="hey pat", id="hey_pat"), None)))
    audio[0].start()
    paused = await reached(pause)
    # If the cancel waits for the paused wake, the event loop waits with it: the release comes from a timer.
    threading.Timer(0.2, pause.go.set).start()
    await rig.api._dispatch_command(CANCEL)
    returned = rig.mark()
    audio[0].join(5)
    del rig.music.duck
    await flush()
    after = rig.since(returned)
    ok = paused and after["plays"] == 0 and not rig.tts.is_playing and not rig.sat._pipeline_active
    return ok, {"paused": paused, "plays_after_cancel": after["plays"], "playing": rig.tts.is_playing,
                "on": rig.sat._pipeline_active}


async def race_silent_unbegun(rig):
    """Stop lands after the first start request is out and before its run begins, and Home Assistant drops that
    request without a word (no RUN_START, no RUN_END, ever). A later tap's run is the later turn's: its answer
    plays."""
    await activate(rig)
    await chime_ends(rig)
    await rig.api._dispatch_command(CANCEL)
    await flush()
    await asyncio.sleep(lva_launch.RUN_BEGINS_WITHIN + 0.1)  # the next tap comes after Home Assistant would have begun it
    await activate(rig)
    await chime_ends(rig)
    mark = rig.mark()
    rig.deliver(turn(2))
    await flush()
    await chime_ends(rig)
    after = rig.since(mark)
    ok = after["answers"] == [f"{ANSWER}2.mp3"] and "stt_text" in after["events"] and after["events"][-1] == "idle"
    return ok, {"answers": after["answers"], "events": after["events"]}


async def race_old_end_new_stop(rig):
    """A stopped run is still open when a new turn asks and is stopped too, before its run begins; then the old
    run's RUN_END arrives, and the new run after it. The old RUN_END may not let the new stopped run through."""
    await activate(rig)
    await chime_ends(rig)
    rig.deliver(turn(1)[:3])
    await rig.api._dispatch_command(CANCEL)
    await activate(rig)
    await chime_ends(rig)
    await rig.api._dispatch_command(CANCEL)
    await flush()
    mark = rig.mark()
    rig.deliver([("RUN_END", {})] + turn(2))
    await flush()
    await chime_ends(rig)
    after = rig.since(mark)
    ok = after["answers"] == [] and after["plays"] == 0 and after["events"] == [] and not rig.sat._pipeline_active
    return ok, {"answers": after["answers"], "plays": after["plays"], "events": after["events"]}


async def race_listen_during_wake_sound(rig):
    """With --listen-during-wake-sound, "Hey Pat" sends its start request at once, with the chime. Stop before
    the run begins: that run reaches neither the feed nor the speaker, and Home Assistant is asked to stop it."""
    rig.state.listen_during_wake_sound = True
    await activate(rig, hey_pat=True)
    mark = rig.mark()
    await rig.api._dispatch_command(CANCEL)
    rig.deliver(turn(1))
    await flush()
    await chime_ends(rig)
    after = rig.since(mark)
    ok = (after["answers"] == [] and not (set(after["events"]) & FEED_WORDS) and not rig.sat._pipeline_active
          and after["stop_requests"] == (1 if stop_requests_on() else 0))
    return ok, {"answers": after["answers"], "events": after["events"], "stop_requests": after["stop_requests"]}


RACES = [
    ("audio-block", race_audio_block),
    ("late-run-start", race_late_run_start),
    ("stale-chime", lambda r: race_stale_chime(r, False)),
    ("stale-chime-hey-pat", lambda r: race_stale_chime(r, True)),
    ("stale-answer", lambda r: race_stale_ending(r, "answer")),
    ("stale-announcement", lambda r: race_stale_ending(r, "announcement")),
    ("stale-ended-sound", lambda r: race_stale_ending(r, "ended-sound")),
    ("wake-during-stop", race_wake_during_stop),
    ("wake-chime-after-stop", race_wake_chime_after_stop),
    ("silent-unbegun", race_silent_unbegun),
    ("old-end-new-stop", race_old_end_new_stop),
    ("listen-during-wake-sound", race_listen_during_wake_sound),
]


PATCHED = [(VoiceSatelliteProtocol, n) for n in ("_on_start_listening_sound_finished", "_on_wakeup_sound_finished",
                                                 "_tts_finished", "_pipeline_ended_sound_finished", "_play_timer_finished",
                                                 "handle_audio", "handle_voice_event")]
PATCHED.append((PeripheralAPIServer, "_dispatch_command"))
# What makes a turn when it is accepted and binds each call-back to its turn (lva_launch.py, install_cancel).
TURN_TAGS = [(VoiceSatelliteProtocol, "start_listening"), (VoiceSatelliteProtocol, "wakeup"), (mpv_player.MpvMediaPlayer, "play")]
INSTANCE_FIELDS = ("_pipeline_active", "_is_streaming_audio", "_continue_conversation")


def lva_commit():
    repo = Path(linux_voice_assistant.__file__).resolve().parent.parent
    out = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True, timeout=10)
    return out.stdout.strip() if out.returncode == 0 else "unreadable: " + out.stderr.strip()


async def main():
    commit = lva_commit()
    print(f"{'PASS' if commit == LVA_COMMIT else 'FAIL'} commit {json.dumps({'found': commit, 'expected': LVA_COMMIT})}")
    if commit != LVA_COMMIT:
        sys.exit(1)
    lva_launch.install_one_ask()
    control = {s[0]: await run(*s) for s in SCENARIOS}
    before = {f"{c.__name__}.{n}": c.__dict__[n] for c, n in PATCHED + TURN_TAGS}
    lva_launch.install_cancel()
    sat = Rig([]).sat
    swapped = sorted(k for k, (c, n) in zip(before, PATCHED + TURN_TAGS) if c.__dict__[n] is not before[k])
    shape = {"replaced": [k for k in swapped if k in {f"{c.__name__}.{n}" for c, n in PATCHED}],
             "turn_tags": [k for k in swapped if k in {f"{c.__name__}.{n}" for c, n in TURN_TAGS}],
             "missing_fields": [f for f in INSTANCE_FIELDS if not hasattr(sat, f)],
             "sends_through_class": VoiceSatelliteProtocol.send_messages is record_send}
    failed = (len(shape["replaced"]) != len(PATCHED) or len(shape["turn_tags"]) != len(TURN_TAGS)
              or shape["missing_fields"] or not shape["sends_through_class"])
    print(f"{'FAIL' if failed else 'PASS'} shape {json.dumps(shape)}")
    for s in SCENARIOS:
        ok, detail = await run(*s)
        control_ok, control_detail = control[s[0]]
        good = ok and (s[0] == "idle" or not control_ok)
        failed = failed or not good
        print(f"{'PASS' if good else 'FAIL'} {s[0]} {json.dumps({'with': detail, 'without_failed': not control_ok, 'without': control_detail})}")
    for name, race in RACES:
        ok, detail = await race(Rig([]))
        failed = failed or not ok
        print(f"RACE {'PASS' if ok else 'FAIL'} {name} {json.dumps(detail)}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    logging.basicConfig(level=logging.ERROR)
    asyncio.run(main())
