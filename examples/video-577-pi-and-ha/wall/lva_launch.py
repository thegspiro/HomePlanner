"""Start Linux Voice Assistant for the wall, with the wall's three behaviour changes.

1. WALL_ONE_ASK=1, "one ask, one answer": after Pat answers, the
   wall stops listening. It listens again only on a new "Hey Pat" or a tap on her button. Home
   Assistant still asks for a follow-up listen when her answer ends in a question
   (continue_conversation, or an announcement with start_conversation). The wall ignores that request.
   This is the only place that request is acted on: VoiceSatelliteProtocol._tts_finished opens the
   follow-up listen when _continue_conversation is set, so the flag is cleared just before it runs.
   Nothing in Home Assistant changes; the kitchen speaker keeps its own behaviour.

2. WALL_URL_REWRITE="<from prefix>=<to prefix>": if Home Assistant has no internal URL set, it may hand its
   satellites TTS links on its own internal Docker bridge address, which the wall's Pi
   cannot reach across subnets. The rewrite fixes the start of every URL the voice software
   hands to mpv. The clean fix is an internal URL in Home Assistant; once that is set, unset
   WALL_URL_REWRITE.

3. cancel_run, a command on the peripheral feed ({"command": "cancel_run"}, the wall's Stop): the voice
   service itself ends whatever of Pat's is going on, in any phase (the start chime, listening, thinking,
   speaking, the pipeline-ended sound, an announcement, a ringing timer), with no further command from the
   page. It is the voice software's own stop(), run inside a Stop that also asks Home Assistant to stop the
   run when a start request was out (VoiceAssistantRequest start=False; WALL_STOP_REQUEST=0 turns that ask
   off), reports a stopped answer's or announcement's end to Home Assistant as stop() itself would, and
   gives the feed exactly one idle. With nothing of Pat's going on it does nothing and sends nothing. It
   never reads or changes the microphone's mute.

   What makes a Stop hold is one rule: everything is done for a turn, and a turn that is over does nothing.
   A turn is a Turn object (below), the satellite's _wall_turn. A new one is made when a wake or a tap is
   accepted (wakeup, start_listening), before the chime plays, and cancel_run replaces it with a fresh one
   that no turn holds. Whatever the voice software does later on a turn's behalf carries that turn:
   - each call-back handed to the player for a satellite (the start chime ending, an answer or an
     announcement ending, the pipeline-ended sound ending, the timer's ring ending) is bound to the turn
     at the moment it is handed over (play); a call-back of a turn that is over is dropped before it runs
     (run_for), and the satellite method it calls checks the turn again, under the lock, at the moment it
     acts (for_its_turn), so one that stalled in between does nothing either;
   - a start request is recorded with its turn (_wall_asked); each Home Assistant run belongs to the oldest
     request still waiting for its run, and every event of a run whose turn is over is dropped
     (handle_voice_event). The events name no run: a stopped request Home Assistant never answers is told
     apart by time, and given up once a later request is behind it (RUN_BEGINS_WITHIN says the bound);
   - a block of the room leaves only while a turn is listening, checked and sent in one step (handle_audio).
   One lock orders all of it: accepting a turn (with its chime starting), a Stop (with the voice software's
   own stop() and the player stopping inside it), each call-back's act, each run event and each block of
   audio run under it, so none of them can fall between the steps of another.

With its switches unset this would be plain `python -m linux_voice_assistant`, except that cancel_run
needs one-ask: it does not cover the follow-up listen's own start request, so without WALL_ONE_ASK=1 the
launcher exits, naming it. Run with the LVA venv's python; arguments pass straight through to LVA.
"""
import functools
import json
import logging
import os
import sys
import threading
import time

from aioesphomeapi.api_pb2 import VoiceAssistantAnnounceFinished, VoiceAssistantRequest
from aioesphomeapi.model import VoiceAssistantEventType
from linux_voice_assistant import __main__ as lva_main
from linux_voice_assistant.mpv_player import MpvMediaPlayer
from linux_voice_assistant.peripheral_api import LVAEvent, PeripheralAPIServer
from linux_voice_assistant.satellite import VoiceSatelliteProtocol

_LOG = logging.getLogger("wall.launch")

# What was heard and what Pat said never reach the journal (the family's kitchen talk does not belong
# in a log). At this commit the one log line that carries words is satellite.py's
# "Voice event: type=%s, data=%s", whose data holds "text" (heard, or about to be spoken) and "speech"
# (spoken). The filter keeps the event name and every other field and replaces those values.
WORD_KEYS = ("text", "speech")
REDACTED = "<not logged>"


class NoTranscripts(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and any(isinstance(a, dict) for a in args):
            record.args = tuple(_scrub(a) for a in args)
        elif isinstance(args, dict):
            record.args = _scrub(args)
        return True


def _scrub(value):
    if isinstance(value, dict):
        return {k: (REDACTED if k in WORD_KEYS and v not in (None, "") else _scrub(v)) for k, v in value.items()}
    return value


def install_transcript_filter() -> None:
    for name in ("linux_voice_assistant.satellite", "linux_voice_assistant.peripheral_api"):
        logging.getLogger(name).addFilter(NoTranscripts())
    _LOG.warning("Transcripts are not logged: the values of %s are replaced in voice events", ", ".join(WORD_KEYS))


def _parse(rule: str) -> tuple[str, str]:
    if rule.count("=") != 1:
        raise SystemExit(f"WALL_URL_REWRITE must be '<from>=<to>', got {rule!r}")
    src, dst = rule.split("=")
    if not (src.startswith("http://") or src.startswith("https://")) or not dst.startswith(("http://", "https://")):
        raise SystemExit("WALL_URL_REWRITE prefixes must both start with http:// or https://")
    return src, dst


def install_rewrite(src: str, dst: str) -> None:
    original = MpvMediaPlayer.play

    def play(self, url, done_callback=None, stop_first=False):
        def fix(u):
            return dst + u[len(src):] if isinstance(u, str) and u.startswith(src) else u

        url = fix(url) if isinstance(url, str) else [fix(u) for u in url]
        return original(self, url, done_callback=done_callback, stop_first=stop_first)

    MpvMediaPlayer.play = play
    _LOG.warning("Rewriting media URLs that start with %s to %s", src, dst)


def install_one_ask() -> None:
    if not hasattr(VoiceSatelliteProtocol, "_tts_finished"):
        raise SystemExit("this Linux Voice Assistant has no _tts_finished: the one-ask patch cannot apply")
    original = VoiceSatelliteProtocol._tts_finished

    def _tts_finished(self, pipeline_ended: bool = False) -> None:
        if getattr(self, "_continue_conversation", False):
            self._continue_conversation = False
            logging.getLogger("wall.launch").info("One ask, one answer: follow-up listen skipped")
        return original(self, pipeline_ended=pipeline_ended)

    VoiceSatelliteProtocol._tts_finished = _tts_finished
    _LOG.warning("One ask, one answer: the wall never opens a follow-up listen by itself")


def _require(cls, methods, fields) -> None:
    """Exit naming the first method, or attribute set in __init__, that this commit's class lacks."""
    for name in methods:
        if not callable(getattr(cls, name, None)):
            raise SystemExit(f"this Linux Voice Assistant has no {cls.__name__}.{name}: cancel_run cannot apply")
    for name in fields:
        if name not in cls.__init__.__code__.co_names:
            raise SystemExit(f"this Linux Voice Assistant has no {cls.__name__}.{name}: cancel_run cannot apply")


# How long Home Assistant may take to begin a run after a start request, in seconds. It begins one within
# milliseconds (the run's pipeline task starts at once and RUN_START is its first event); a stopped request
# that has had no event for longer than this, with a later request behind it, was dropped by Home Assistant
# and is given up. See handle_voice_event.
RUN_BEGINS_WITHIN = 0.5


class Turn:
    """One of Pat's turns on one satellite: made when a wake or a tap is accepted, or by cancel_run as the
    identity that no turn holds once the stopped one is over. asked_at is when its start request left."""

    __slots__ = ("sat", "asked_at")

    def __init__(self, sat) -> None:
        self.sat, self.asked_at = sat, None


def _asked(sat) -> list:
    """The turns whose start request is out and whose run has not begun, oldest first."""
    return sat.__dict__.setdefault("_wall_asked", [])


def install_cancel() -> None:
    sat_cls = VoiceSatelliteProtocol
    _require(sat_cls, ("_on_start_listening_sound_finished", "_on_wakeup_sound_finished", "_tts_finished",
                       "_pipeline_ended_sound_finished", "_play_timer_finished", "start_listening", "wakeup",
                       "handle_audio", "handle_voice_event", "stop", "unduck", "_emit", "send_messages"),
             ("_pipeline_active", "_is_streaming_audio", "_continue_conversation", "_timer_finished"))
    _require(PeripheralAPIServer, ("_dispatch_command",), ("_state",))
    _require(MpvMediaPlayer, ("play",), ())
    run_start, run_end = VoiceAssistantEventType.VOICE_ASSISTANT_RUN_START, VoiceAssistantEventType.VOICE_ASSISTANT_RUN_END
    lock = threading.RLock()
    local = threading.local()

    def current(sat) -> Turn:
        return sat.__dict__.setdefault("_wall_turn", Turn(sat))

    def acting_as(turn, fn, *args, **kwargs):
        before = getattr(local, "acting", None)
        local.acting = turn
        try:
            return fn(*args, **kwargs)
        finally:
            local.acting = before

    def run_for(turn, callback):
        with lock:
            if turn is not current(turn.sat):
                return
        acting_as(turn, callback)

    original_play = MpvMediaPlayer.play

    def play(self, url, done_callback=None, stop_first=False):
        turn = getattr(local, "acting", None)
        owner = getattr(done_callback, "__self__", None)
        if done_callback is None or (turn is None and not isinstance(owner, sat_cls)):
            return original_play(self, url, done_callback=done_callback, stop_first=stop_first)
        with lock:
            bound = functools.partial(run_for, turn if turn is not None else current(owner), done_callback)
            return original_play(self, url, done_callback=bound, stop_first=stop_first)

    def for_its_turn(original):
        def guarded(self, *args, **kwargs):
            turn = getattr(local, "acting", None)
            with lock:
                if turn is None:
                    turn = current(self)
                elif turn is not current(self):
                    return None
                return acting_as(turn, original, self, *args, **kwargs)

        return guarded

    def asks_once(original):
        def chime_finished(self, *args):
            turn = local.acting
            if turn.asked_at is not None or not self._pipeline_active:
                return
            original(self, *args)
            turn.asked_at = time.monotonic()
            _asked(self).append(turn)

        return for_its_turn(chime_finished)

    def accepts_turn(original, asks_at_once):
        def accept(self, *args, **kwargs):
            turn = Turn(self)
            with lock:
                was_on = self._pipeline_active
                acting_as(turn, original, self, *args, **kwargs)
                if self._pipeline_active and not was_on:
                    self._wall_turn = turn
                    if asks_at_once(self):
                        turn.asked_at = time.monotonic()
                        _asked(self).append(turn)

        return accept

    original_audio = sat_cls.handle_audio

    def handle_audio(self, audio_chunk, audio_chunk_2=None):
        with lock:
            if self._pipeline_active:
                original_audio(self, audio_chunk, audio_chunk_2)

    original_event = sat_cls.handle_voice_event

    def handle_voice_event(self, event_type, data):
        with lock:
            turn = current(self)
            asked = _asked(self)
            now = time.monotonic()
            while len(asked) > 1 and now - asked[0].asked_at > RUN_BEGINS_WITHIN:
                asked.pop(0)
            if event_type == run_start:
                self._wall_run = asked.pop(0) if asked else turn
            elif getattr(self, "_wall_run", None) is None and asked and asked[0] is not turn:
                self._wall_run = asked.pop(0)
            run = getattr(self, "_wall_run", None)
            if event_type == run_end:
                self._wall_run = None
            if run is not None and run is not turn:
                if event_type == run_end:
                    self.send_messages([VoiceAssistantAnnounceFinished()])
                    _LOG.info("Stop: the stopped run's end was not passed on")
                return
            acting_as(run or turn, original_event, self, event_type, data)

    def cancel_run(sat) -> None:
        with lock:
            state = sat.state
            armed = state.stop_word.id in state.active_wake_words
            if not (sat._pipeline_active or armed):
                return
            turn = current(sat)
            start_out = any(asked is turn for asked in _asked(sat)) or getattr(sat, "_wall_run", None) is turn
            sat._wall_turn = Turn(sat)
            sat._is_streaming_audio = False
            sat._continue_conversation = False
            if start_out and os.environ.get("WALL_STOP_REQUEST", "1").strip() != "0":
                sat.send_messages([VoiceAssistantRequest(start=False)])
            if armed and not sat._timer_finished:
                sat.send_messages([VoiceAssistantAnnounceFinished()])
            emitted = []
            emit = sat._emit

            def recording_emit(event, data=None):
                emitted.append(event)
                emit(event, data)

            sat._emit = recording_emit
            try:
                sat.stop()
            finally:
                del sat._emit
            if LVAEvent.IDLE not in emitted:
                sat.unduck()
                sat._emit(LVAEvent.IDLE)

    original_dispatch = PeripheralAPIServer._dispatch_command

    async def _dispatch_command(self, raw):
        try:
            msg = json.loads(raw)
        except ValueError:
            msg = None
        if isinstance(msg, dict) and msg.get("command") == "cancel_run":
            if self._state.satellite is not None:
                cancel_run(self._state.satellite)
            return
        await original_dispatch(self, raw)

    for name in ("_on_start_listening_sound_finished", "_on_wakeup_sound_finished"):
        setattr(sat_cls, name, asks_once(getattr(sat_cls, name)))
    for name in ("_tts_finished", "_pipeline_ended_sound_finished", "_play_timer_finished"):
        setattr(sat_cls, name, for_its_turn(getattr(sat_cls, name)))
    sat_cls.start_listening = accepts_turn(sat_cls.start_listening, lambda sat: False)
    sat_cls.wakeup = accepts_turn(sat_cls.wakeup, lambda sat: sat.state.listen_during_wake_sound)
    MpvMediaPlayer.play = play
    sat_cls.handle_audio = handle_audio
    sat_cls.handle_voice_event = handle_voice_event
    PeripheralAPIServer._dispatch_command = _dispatch_command
    _LOG.warning("Stop: cancel_run ends Pat's run inside the voice service")


def install_from_env() -> None:
    if os.environ.get("WALL_ONE_ASK", "").strip() != "1":
        raise SystemExit("cancel_run needs WALL_ONE_ASK=1: it does not cover the follow-up listen's own start request")
    install_one_ask()
    install_cancel()
    install_transcript_filter()
    rule = os.environ.get("WALL_URL_REWRITE", "").strip()
    if rule:
        install_rewrite(*_parse(rule))


if __name__ == "__main__":
    install_from_env()
    sys.argv[0] = "linux_voice_assistant"
    lva_main.run()
