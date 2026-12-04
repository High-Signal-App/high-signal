"""Prepare the daily current-state and verified-article handoff. All preparation is read-only."""

import argparse
from collections import Counter
import datetime as dt
import gzip
import hashlib
import json
import os
from pathlib import Path
import sqlite3
from zoneinfo import ZoneInfo


# Retain observation history on the publisher's machine. Daily feed checkpoints
# advance the retrieval watermark used by the hosted verification readers.
TABLES = {
    "digg_clusters": ("short_id",),
    "mts_situations": ("situation_id",),
    "digg_signal_links": ("short_id", "signal_id"),
    "mts_signal_links": ("situation_id", "signal_id"),
    "digg_feed_state": ("feed_kind",),
    "mts_feed_state": ("feed_key",),
    "digg_feed_snapshots": ("id",),
    "mts_feed_snapshots": ("id",),
}


def readonly(path):
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    return db


def exists(db, name):
    return (
        db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
        ).fetchone()
        is not None
    )


def baseline_sequence(db, table):
    if not exists(db, table):
        return 0
    return db.execute(f"SELECT COALESCE(MAX(seq),0) FROM {table}").fetchone()[0]


def changes(before, after, start, end):
    for table, keys in TABLES.items():
        where = ""
        args = ()
        if table.endswith("_snapshots"):
            if table.startswith("digg"):
                where = " WHERE (feed_kind,retrieved_at) IN (SELECT feed_kind,MAX(retrieved_at) FROM digg_feed_snapshots WHERE retrieved_at>=? AND retrieved_at<? GROUP BY feed_kind)"
            else:
                where = " WHERE retrieved_at=(SELECT MAX(retrieved_at) FROM mts_feed_snapshots WHERE retrieved_at>=? AND retrieved_at<?)"
            args = (start, end)
        query = f"SELECT * FROM {table}" + where + " ORDER BY " + ",".join(keys)
        for current in after.execute(query, args):
            match = " AND ".join(f"{key}=?" for key in keys)
            former = before.execute(
                f"SELECT * FROM {table} WHERE {match}", [current[k] for k in keys]
            ).fetchone()
            old = dict(former) if former else None
            new = dict(current)
            if old != new:
                yield {"table": table, "before": old, "after": new}


def qualified_days(state, through):
    for age in range(7):
        day = (through - dt.timedelta(days=age)).isoformat()
        record = json.loads((state / day / "comparison.json").read_bytes())
        if (
            record.get("day") != day
            or record.get("published_checksums") != 20
            or not record.get("publication_run")
            or record.get("editorial_differences") != []
            or not record.get("windows")
            or not all(
                record.get(key) is True
                for key in (
                    "matches_all_source_and_edition_checks",
                    "candidate_generated",
                    "edition_match",
                    "original_unaffected_editorial_input_matches",
                )
            )
            or not all(
                window.get("covered") is True for window in record["windows"].values()
            )
        ):
            raise ValueError(f"Edition {day} is unqualified")
    return True


def prepare(before, after, start, end):
    if exists(after, "local_attention_comparison_only"):
        raise ValueError("Comparison-only projections cannot be transferred")
    if not exists(after, "local_attention_slots"):
        raise ValueError("No local observations")
    slots = [
        row[0]
        for row in after.execute(
            "SELECT slot FROM local_attention_slots WHERE slot>=? AND slot<? ORDER BY slot",
            (start, end),
        )
    ]
    if slots != list(range(start, end, 1800)):
        raise ValueError("Local handoff window has incomplete observation slots")
    pending = after.execute(
        "SELECT count(*) FROM local_attention_requests WHERE slot>=? AND slot<?",
        (start, end),
    ).fetchone()[0]
    if exists(after, "local_attention_verifications"):
        pending = after.execute(
            """SELECT count(*) FROM local_attention_requests r LEFT JOIN local_attention_verifications v USING(slot,provider,source_id)
          WHERE r.slot>=? AND r.slot<? AND (v.result IS NULL OR json_extract(v.result,'$.status')='failed')""",
            (start, end),
        ).fetchone()[0]
    ops = list(changes(before, after, start, end))
    outbox = []
    if exists(after, "local_attention_outbox"):
        for row in after.execute(
            "SELECT path,body,digest FROM local_attention_outbox WHERE seq>? AND slot>=? AND slot<? ORDER BY seq",
            (baseline_sequence(before, "local_attention_outbox"), start, end),
        ):
            if (
                row["path"] not in ("/events", "/sync")
                or hashlib.sha256((row["path"] + row["body"]).encode()).hexdigest()
                != row["digest"]
            ):
                raise ValueError("Invalid original-source verification outbox entry")
            outbox.append({"path": row["path"], "body": json.loads(row["body"])})
    return {
        "version": 1,
        "start": start,
        "end": end,
        "slots": len(slots),
        "unacknowledged_requests": pending,
        "changes": ops,
        "outbox": outbox,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("before", "after", "output", "edition-checks"):
        parser.add_argument("--" + name, type=Path)
    parser.add_argument(
        "--end",
        type=int,
        required=True,
        help="Exclusive UTC half-hour end of 24h window",
    )
    parser.add_argument(
        "--preview",
        action="store_true",
        help="Calculate local changes without releasing a transferable payload",
    )
    args = parser.parse_args()
    if not args.before or not args.after:
        parser.error("--before and --after are required")
    if args.end % 1800:
        parser.error("--end must be a UTC half-hour boundary")
    start = args.end - 86400
    with readonly(args.before) as before, readonly(args.after) as after:
        handoff = prepare(before, after, start, args.end)
    report = {
        "rows": dict(Counter(r["table"] for r in handoff["changes"])),
        "outbox": len(handoff["outbox"]),
        "slots": handoff["slots"],
        "unacknowledged_requests": handoff["unacknowledged_requests"],
    }
    if not args.preview:
        if not args.output or not args.edition_checks:
            parser.error("Supply --output and --edition-checks")
        through = dt.datetime.fromtimestamp(
            args.end, ZoneInfo("Asia/Kolkata")
        ).date() - dt.timedelta(days=1)
        qualified_days(args.edition_checks, through)
        if handoff["unacknowledged_requests"]:
            raise ValueError("Original article verification is incomplete")
        os.umask(0o077)
        encoded = json.dumps(handoff, separators=(",", ":"), sort_keys=True).encode()
        with args.output.open("xb") as out:
            out.write(gzip.compress(encoded, mtime=0))
        report["sha256"] = hashlib.sha256(encoded).hexdigest()
    print(json.dumps(report))


if __name__ == "__main__":
    main()
