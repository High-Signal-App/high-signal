"""Prepare the daily current-state and verified-article handoff. All preparation is read-only."""

import argparse
import base64
from collections import Counter
import datetime as dt
import gzip
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import time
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
                window.get("covered") is True and window.get("observations", 0) > 0
                for window in record["windows"].values()
            )
        ):
            raise ValueError(f"Edition {day} is unqualified")
    return True


def prepare(before, after, start, end):
    if exists(after, "local_attention_comparison_only"):
        raise ValueError("Comparison-only projections cannot be transferred")
    if (
        before.execute("SELECT * FROM local_attention_seed").fetchone()
        != after.execute("SELECT * FROM local_attention_seed").fetchone()
    ):
        raise ValueError("Both checkpoints must descend from the same immutable seed")
    if not exists(after, "local_attention_slots"):
        raise ValueError("No local observations")
    if (
        not exists(before, "local_attention_slots")
        or before.execute("SELECT MAX(slot) FROM local_attention_slots").fetchone()[0]
        != start - 1800
        or after.execute("SELECT MAX(slot) FROM local_attention_slots").fetchone()[0]
        != end - 1800
    ):
        raise ValueError(
            "Supply frozen checkpoints immediately before and after this exact UTC day"
        )
    if (
        exists(after, "local_attention_gaps")
        and after.execute(
            "SELECT 1 FROM local_attention_gaps WHERE slot>=? AND slot<? LIMIT 1",
            (start - 43200, end),
        ).fetchone()
    ):
        raise ValueError("Recent observations have a recorded gap")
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
          WHERE r.slot>=? AND r.slot<? AND (v.result IS NULL OR COALESCE(json_extract(v.result,'$.status'),'') NOT IN ('verified_candidate','insufficient_evidence'))""",
            (start, end),
        ).fetchone()[0]
    ops = list(changes(before, after, start, end))
    outbox = []
    if exists(after, "local_attention_outbox"):
        for row in after.execute(
            "SELECT slot,path,body,digest FROM local_attention_outbox WHERE seq>? ORDER BY seq",
            (baseline_sequence(before, "local_attention_outbox"),),
        ):
            # A late verification can acknowledge yesterday's observation.
            # Checkpoint sequence, not observation day, determines delivery.
            if row["slot"] >= end:
                raise ValueError("Verification outbox exceeds the checkpoint window")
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


def stage(encoded, digest, expiry):
    # The normal Wrangler OAuth session can insert private handoff parts. Neither the
    # GitHub dispatch nor workflow logs contain sources or Cloudflare credentials.
    base = [
        "pnpm",
        "--filter",
        "@high-signal/web",
        "exec",
        "wrangler",
        "--config",
        "../../workers/api/wrangler.toml",
        "d1",
        "execute",
        "high-signal-db",
        "--remote",
        "--json",
        "--command",
    ]

    def run(sql):
        proc = subprocess.run([*base, sql], capture_output=True)
        if proc.returncode or not json.loads(proc.stdout)[0]["success"]:
            raise RuntimeError(
                "Private D1 staging failed; retry the same dated handoff"
            )

    run("DELETE FROM attention_handoff_parts WHERE expires_at<=unixepoch()")
    for part, offset in enumerate(range(0, len(encoded), 45000)):
        chunk = base64.b64encode(encoded[offset : offset + 45000]).decode("ascii")
        run(
            f"INSERT OR IGNORE INTO attention_handoff_parts(digest,part,encoded,expires_at) VALUES('{digest}',{part},'{chunk}',{expiry})"
        )
    subprocess.run(
        [
            "gh",
            "workflow",
            "run",
            "daily-attention-handoff.yml",
            "--repo",
            "High-Signal-App/high-signal",
            "--ref",
            "main",
            "--field",
            f"digest={digest}",
        ],
        check=True,
    )


def require_local_candidate(path, end):
    with readonly(path) as db:
        if (
            not exists(db, "local_attention_reference_cursor")
            or (
                db.execute(
                    "SELECT MAX(through) FROM local_attention_reference_cursor"
                ).fetchone()[0]
                or 0
            )
            < end - 86400
        ):
            raise ValueError(
                "Independent public editorial references have not been reconciled during the handoff day"
            )
        if exists(db, "local_attention_verifications") and exists(
            db, "local_attention_outbox"
        ):
            row = db.execute(
                """SELECT 1 FROM local_attention_verifications v JOIN local_attention_outbox o ON o.slot=v.slot AND o.path='/sync'
              JOIN json_each(o.body,'$.signals') s ON json_extract(s.value,'$.slug')=json_extract(v.result,'$.candidateSlug')
              WHERE v.slot<? AND json_extract(v.result,'$.status')='verified_candidate' AND json_array_length(v.result,'$.retrievedHosts')>=2 LIMIT 1""",
                (end,),
            ).fetchone()
            if row:
                return
    raise ValueError(
        "A locally verified multi-publisher candidate and matching original draft acknowledgement are required before switching producers"
    )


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
    parser.add_argument(
        "--dispatch",
        action="store_true",
        help="Stage a qualified handoff privately and invoke the protected consumer",
    )
    args = parser.parse_args()
    if args.preview and args.dispatch:
        parser.error("Cannot dispatch a preview")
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
        require_local_candidate(args.after, args.end)
        if handoff["unacknowledged_requests"]:
            raise ValueError("Original article verification is incomplete")
        os.umask(0o077)
        encoded = json.dumps(handoff, separators=(",", ":"), sort_keys=True).encode()
        if len(encoded) > 16 * 1024 * 1024:
            raise ValueError("Daily handoff exceeds the private transfer budget")
        packed = gzip.compress(encoded, mtime=0)
        if args.output.exists():
            if args.output.read_bytes() != packed:
                raise ValueError("A different bundle exists at the output path")
        else:
            with args.output.open("xb") as out:
                out.write(packed)
        report["sha256"] = hashlib.sha256(encoded).hexdigest()
        if args.dispatch:
            if not args.end <= time.time() < args.end + 86400:
                raise ValueError("Refusing a future or stale handoff")
            stage(packed, report["sha256"], args.end + 86400)
    print(json.dumps(report))


if __name__ == "__main__":
    main()
