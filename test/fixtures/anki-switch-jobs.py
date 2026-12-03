"""Finite native sidecar job adapter for the Burrow publication integration test."""
import json
import sys
from pathlib import Path
from contextlib import ExitStack
from dataclasses import replace
from test_sidecar import configuration
from clock_support import pin_time
from burrow_anki.collections import CollectionSlot
from burrow_anki.publication import PublicationJobs

data = json.load(sys.stdin)
root = Path(data["root"])
config, _ = configuration(root,backup_root=str(root/'backups'),manifest_path=str(root/'manifest.txt'))
config = replace(config, roster={name: "member" for name in data["roster"]})
with pin_time(), ExitStack() as stack:
    slots = {name: CollectionSlot(config, name) for name in (config.family, *config.roster)}
    for slot in slots.values():
        stack.callback(slot.close)
    jobs = PublicationJobs(config, slots)
    if data["action"] == "job":
        result = jobs.run(data["kind"], data["payload"])
    else:
        result = {}
        for person in ((config.family, *config.roster) if data["action"] == "inspect-all" else config.roster):
            col = slots[person].col
            if data["action"] == "answer":
                for cid in col.db.list("select id from cards"):
                    card = col.get_card(cid)
                    card.start_timer()
                    states = col._backend.get_scheduling_states(cid)
                    col.sched.answer_card(col.sched.build_answer(card=card, states=states, rating=2))
                    card = col.get_card(cid)
                    card.custom_data = '{"level":2,"climbs":1}'
                    col.update_card(card)
            columns = [row[1] for row in col.db.all("pragma table_info(cards)") if row[1] not in ("mod", "usn")]
            result[person] = dict(
                cards=col.db.all("select " + ",".join(columns) + " from cards order by id"),
                revlog=col.db.all("select * from revlog order by id"),
                notes=col.db.all("select guid,flds from notes order by guid"),
                note_cards={guid:col.db.list('select id from cards where nid=?',nid) for guid,nid in col.db.all('select guid,id from notes')})
    print(json.dumps(result, separators=(",", ":")))
