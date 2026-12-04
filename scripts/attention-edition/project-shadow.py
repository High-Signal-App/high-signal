"""Replay newly collected complete slots locally. This command has no network dependency."""

import argparse
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile


def utc(epoch):
    return dt.datetime.fromtimestamp(epoch, dt.timezone.utc).isoformat()


def readonly(path):
    return sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)


def project(args):
    destination = args.state / "projection.sqlite"
    if not destination.exists():
        with readonly(args.seed) as seed:
            if seed.execute("SELECT COUNT(*) FROM local_attention_seed").fetchone() != (
                1,
            ):
                raise RuntimeError("A completed immutable seed is required")
            with tempfile.NamedTemporaryFile(
                dir=args.state, suffix=".sqlite"
            ) as scratch:
                with sqlite3.connect(scratch.name) as tmp:
                    seed.backup(tmp)
                os.link(scratch.name, destination)
    with sqlite3.connect(destination) as projected:
        projected.executescript("""
            CREATE TABLE IF NOT EXISTS local_attention_journal(seq INTEGER PRIMARY KEY,slot INTEGER NOT NULL,path TEXT NOT NULL,body TEXT NOT NULL,recorded_at INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS local_attention_gaps(slot INTEGER PRIMARY KEY,feeds INTEGER NOT NULL,recorded_at INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS local_attention_slots(slot INTEGER PRIMARY KEY,digest TEXT NOT NULL);
        """)
        if projected.execute(
            "SELECT 1 FROM sqlite_master WHERE name='local_attention_comparison_only'"
        ).fetchone():
            raise RuntimeError(
                "A comparison projection cannot be used by the publisher"
            )
        last = projected.execute(
            "SELECT MAX(slot) FROM local_attention_slots"
        ).fetchone()[0]
        completed = projected.execute(
            "SELECT completed FROM local_attention_seed"
        ).fetchone()[0]
    slot = ((last if last is not None else completed) // 1800 + 1) * 1800
    with readonly(args.state / "attention.sqlite3") as captured:
        latest = captured.execute("SELECT MAX(slot) FROM observations").fetchone()[0]
        while latest is not None and slot <= latest:
            count = captured.execute(
                "SELECT COUNT(*) FROM observations WHERE slot=?", (slot,)
            ).fetchone()[0]
            if count != 6:
                if slot >= latest:
                    raise RuntimeError(
                        f"Waiting for slot {slot}: {count}/6 feeds available"
                    )
                # Capture can retry the current slot, but a later fetch cannot recreate an old one.
                # Expose the exact hole, and replay whatever actually arrived.
                with sqlite3.connect(destination) as db:
                    db.execute(
                        "INSERT OR IGNORE INTO local_attention_gaps VALUES(?,?,unixepoch())",
                        (slot, count),
                    )
                if count == 0:
                    slot += 1800
                    continue
            with tempfile.NamedTemporaryFile(
                dir=args.state, suffix=".jsonl"
            ) as normalized:
                subprocess.run(
                    [
                        str(args.python),
                        "-m",
                        "high_signal_ingest.attention_local",
                        "export",
                        "--db",
                        str(args.state / "attention.sqlite3"),
                        "--start",
                        utc(slot),
                        "--end",
                        utc(slot + 1800),
                    ],
                    stdout=normalized,
                    check=True,
                    env={
                        **os.environ,
                        "PYTHONPATH": str(args.code / "python/ingest/src"),
                    },
                )
                subprocess.run(
                    [
                        args.node,
                        str(args.bundle / "replay-local-attention.mjs"),
                        "--database",
                        str(destination),
                        "--input",
                        normalized.name,
                        "--until",
                        utc(slot + 1800),
                    ],
                    check=True,
                )
            slot += 1800
    print(json.dumps({"projection": str(destination), "next_slot": utc(slot)}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("state", "seed", "bundle", "code", "python"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--node", default="node")
    args = parser.parse_args()
    os.umask(0o077)
    with (args.state / "project.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        project(args)


if __name__ == "__main__":
    main()
