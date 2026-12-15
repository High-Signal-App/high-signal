import datetime as dt
import hashlib
import json
import runpy
import sqlite3
from pathlib import Path
from types import SimpleNamespace

import pytest

SCRIPTS = Path(__file__).resolve().parents[3] / "scripts/attention-edition"
handoff = runpy.run_path(str(SCRIPTS / "daily-handoff.py"))
checker = runpy.run_path(str(SCRIPTS / "attention-edition-check.py"))


def test_retry_outbox_uses_checkpoint_sequence_even_for_an_earlier_observation(monkeypatch):
    prepare = handoff["prepare"]
    monkeypatch.setitem(prepare.__globals__, "TABLES", {})
    start, end = 86400, 172800
    before, after = sqlite3.connect(":memory:"), sqlite3.connect(":memory:")
    for db in (before, after):
        db.row_factory = sqlite3.Row
        db.executescript("""
            CREATE TABLE local_attention_seed (completed INTEGER);
            INSERT INTO local_attention_seed VALUES (0);
            CREATE TABLE local_attention_slots (slot INTEGER);
            CREATE TABLE local_attention_requests (slot INTEGER);
            CREATE TABLE local_attention_outbox (seq INTEGER,slot INTEGER,path TEXT,body TEXT,digest TEXT);
            INSERT INTO local_attention_outbox VALUES (1,0,'/sync','{}','already delivered');
        """)
    before.execute("INSERT INTO local_attention_slots VALUES (?)", (start - 1800,))
    after.executemany(
        "INSERT INTO local_attention_slots VALUES (?)", [(s,) for s in range(start, end, 1800)]
    )
    digest = hashlib.sha256(b"/events{}").hexdigest()
    after.execute(
        "INSERT INTO local_attention_outbox VALUES (2,?,?,?,?)",
        (start - 1800, "/events", "{}", digest),
    )
    assert prepare(before, after, start, end)["outbox"] == [{"path": "/events", "body": {}}]
    after.execute("UPDATE local_attention_outbox SET slot=? WHERE seq=2", (end,))
    with pytest.raises(ValueError, match="checkpoint window"):
        prepare(before, after, start, end)


def test_pending_verification_cannot_pass_on_one_success(tmp_path):
    file = tmp_path / "pending.sqlite"
    cutoff = dt.datetime.fromtimestamp(172800, dt.UTC)
    with sqlite3.connect(file) as db:
        db.executescript("""
            CREATE TABLE local_attention_requests (slot,provider,source_id);
            INSERT INTO local_attention_requests VALUES (90000,'mts','a'),(90000,'mts','b');
            CREATE TABLE local_attention_compare_journal (seq);
            INSERT INTO local_attention_compare_journal VALUES(1);
            CREATE TABLE local_attention_journal(seq,slot,path,body,recorded_at);
        """)
        body = json.dumps({"results": [{"shortId": "a", "status": "verified_candidate"}]})
        db.execute(
            "INSERT INTO local_attention_journal VALUES(1,90000,?,?,90000000)",
            ("/mts/verification-results", body),
        )
    report = checker["verification_report"](file, file, cutoff, [])
    assert report["completed_due_sources"] == 1
    assert not report["covered"]


def test_new_seed_starts_at_completion_and_same_cutoff_replaces_both_files(tmp_path):
    args = SimpleNamespace(state=tmp_path)
    seed = (3600, tmp_path / "seed.sqlite", 1800)
    cutoff = dt.datetime.fromtimestamp(14400, dt.UTC)
    assert checker["checkpoint"](args, seed, cutoff) == (seed[1], 3600)
    db_file = tmp_path / "projection.sqlite"
    for slot in (5400, 7200):
        with sqlite3.connect(db_file) as db:
            db.execute("CREATE TABLE IF NOT EXISTS local_attention_slots(slot)")
            db.execute("INSERT INTO local_attention_slots VALUES(?)", (slot,))
        checker["save_checkpoint"](args, seed, cutoff, db_file)
        path, last = checker["checkpoint"](args, seed, cutoff)
        with sqlite3.connect(path) as db:
            assert (
                db.execute("SELECT MAX(slot) FROM local_attention_slots").fetchone()[0]
                == last
                == slot
            )


def test_incomplete_receipts_and_wrong_day_captures_do_not_poison_retries(tmp_path, monkeypatch):
    read = checker["read_public_edition"]
    day = "2026-12-15"
    (tmp_path / "publisher.json").write_text('{"run":1,"entries":[]}')
    monkeypatch.setitem(read.__globals__, "release_receipt", lambda day: (2, []))

    def capture(cmd, **kwargs):
        Path(cmd[-1]).write_text('{"editionDay":"2026-12-14"}')

    monkeypatch.setattr(read.__globals__["subprocess"], "run", capture)
    result = {}
    with pytest.raises(ValueError, match="different date"):
        read(SimpleNamespace(node="node"), tmp_path, day, result)
    assert result["publication_run"] == 2
    assert not (tmp_path / "reader-input.json").exists()
    assert json.loads((tmp_path / "publisher.json").read_text())["run"] == 1
