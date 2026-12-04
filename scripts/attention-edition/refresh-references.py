"""Record bounded changes to independent public reference material on the collector Mac."""

import argparse
import gzip
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import time

seed_path = Path(__file__).resolve().parents[1] / "seed-local-attention.py"
spec = importlib.util.spec_from_file_location("seed_attention", seed_path)
seed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(seed)


usage = {"queries": 0, "rows_read": 0, "rows_written": 0}


def remote(sql):
    if usage["queries"] >= 128 or usage["rows_read"] >= 100_000:
        raise RuntimeError(f"Daily D1 reference budget exhausted: {usage}")
    return seed.remote(sql, usage)


def pages(values, limit=80):
    for offset in range(0, len(values), limit):
        yield values[offset : offset + limit]


def apply_rows(db, kind, rows):
    if kind == "review_status":
        db.executemany(
            "UPDATE signals SET review_status=? WHERE id=? AND review_status='published'",
            ((r["review_status"], r["id"]) for r in rows),
        )
        return
    allowed = {"entities", "signals", "evidence", "source_documents", "events"}
    if kind not in allowed or not rows:
        raise ValueError("Invalid reference table")
    columns = [r[1] for r in db.execute(f"PRAGMA table_info({kind})")]
    if kind == "source_documents" and "raw_text_event_id" in columns:
        columns.remove("raw_text_event_id")  # Exported text is self-contained.
    if any(set(r) != set(columns) for r in rows):
        raise ValueError(f"Incompatible reference schema for {kind}")
    update = (
        ("DO UPDATE SET " + ",".join(f"{k}=excluded.{k}" for k in columns if k != "id"))
        if kind in {"entities", "signals"}
        else "DO NOTHING"
    )
    db.executemany(
        f"INSERT INTO {kind} ({','.join(columns)}) VALUES ({','.join('?' for _ in columns)}) ON CONFLICT(id) "
        + update,
        ([r[k] for k in columns] for r in rows),
    )


def published_signal_pages(new):
    for batch in pages(new):
        where = "(" + ",".join(map(seed.literal, batch)) + ")"
        signals = remote(
            f"SELECT * FROM signals WHERE review_status='published' AND id IN {where}"
        )
        if len(signals) != len(batch):
            raise ValueError("Public reference set changed during capture; retry")
        yield "signals", signals
        for signal in signals:
            found = remote(
                "SELECT * FROM evidence WHERE signal_id="
                + seed.literal(signal["id"])
                + " LIMIT 1001"
            )
            if len(found) > 1000:
                raise ValueError("Signal exceeds reference evidence budget")
            if found:
                yield "evidence", found


def retired_signals(previous):
    for batch in pages(sorted(previous)):
        where = "(" + ",".join(map(seed.literal, batch)) + ")"
        statuses = remote("SELECT id,review_status FROM signals WHERE id IN " + where)
        if len(statuses) != len(batch) or any(
            r["review_status"] == "published" for r in statuses
        ):
            raise ValueError(
                "Public source removed or changed during capture; reconciliation needed"
            )
        yield "review_status", statuses


def collect(db, start, end):
    for table in ("entities", "signals"):
        previous = (
            {
                r[0]
                for r in db.execute(
                    "SELECT id FROM signals WHERE review_status='published'"
                )
            }
            if table == "signals"
            else set()
        )
        cursor = 0
        while True:
            # Read at most 500 adjacent rows even when few Signals are public.
            columns = (
                "CASE WHEN review_status='published' THEN id END AS id"
                if table == "signals"
                else "*"
            )
            rows = remote(
                f"SELECT rowid AS ref_cursor,{columns} FROM {table} WHERE rowid>{int(cursor)} ORDER BY rowid LIMIT 500"
            )
            if not rows:
                break
            cursor = rows[-1]["ref_cursor"]
            for row in rows:
                row.pop("ref_cursor")
            if table == "entities":
                changed = [
                    r
                    for r in rows
                    if (
                        old := db.execute(
                            "SELECT * FROM entities WHERE id=?", (r["id"],)
                        ).fetchone()
                    )
                    is None
                    or dict(old) != r
                ]
                if changed:
                    yield table, changed
                continue
            ids = [r["id"] for r in rows if r["id"]]
            new = [key for key in ids if key not in previous]
            previous.difference_update(ids)
            yield from published_signal_pages(new)
        yield from retired_signals(previous)
    yield from original_pages(start, end)


def original_pages(start, end):
    events_cursor = (start, "")
    documents_relation = None
    while True:
        stamp, source_id = events_cursor
        # The locally observed source links, verifier receipts and drafts come from
        # the local feed and verifier. The reference refresh may never import them.
        page = remote(
            f"SELECT id,source,ingested_at FROM events INDEXED BY events_ingested_at_idx WHERE (ingested_at,id)>({stamp},{seed.literal(source_id)}) AND ingested_at<={end} ORDER BY ingested_at,id LIMIT 160"
        )
        if not page:
            break
        events_cursor = (page[-1]["ingested_at"], page[-1]["id"])
        eligible = [
            r["id"]
            for r in page
            if not r["source"].startswith(
                ("news:digg-verification:", "news:mts-verification:")
            )
        ]
        if not eligible:
            continue
        rows = remote(
            "SELECT * FROM events WHERE id IN ("
            + ",".join(map(seed.literal, eligible))
            + ")"
        )
        ids = sorted({r["source_document_id"] for r in rows if r["source_document_id"]})
        for batch in pages(ids):
            if documents_relation is None:
                documents_relation = seed.document_relation(remote)
            docs = remote(
                f"SELECT * FROM {documents_relation} WHERE id IN ("
                + ",".join(map(seed.literal, batch))
                + ")"
            )
            if len(docs) != len(batch):
                raise ValueError("Missing original reference document")
            yield "source_documents", docs
        yield "events", rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--preview", action="store_true")
    parser.add_argument(
        "--wrangler-repo",
        type=Path,
        help="Dependency-installed existing High Signal checkout for the authenticated read-only Wrangler command",
    )
    args = parser.parse_args()
    if args.wrangler_repo:
        seed.REPO = args.wrangler_repo.resolve()
    os.umask(0o077)
    with sqlite3.connect(
        args.database.resolve().as_uri() + "?mode=" + ("ro" if args.preview else "rw"),
        uri=True,
    ) as db:
        db.row_factory = sqlite3.Row
        initial = db.execute("SELECT started FROM local_attention_seed").fetchone()[0]
        present = db.execute(
            "SELECT 1 FROM sqlite_master WHERE name='local_attention_reference_cursor'"
        ).fetchone()
        cursor = (
            db.execute(
                "SELECT MAX(through) FROM local_attention_reference_cursor"
            ).fetchone()[0]
            if present
            else None
        )
        start = cursor if cursor is not None else initial
        if cursor is not None and int(time.time()) - cursor < 23 * 3600:
            print(
                json.dumps({"through": cursor, "state": "already_current", "d1": usage})
            )
            return
        # Wait one minute for writes with the same second-resolution ingest timestamp.
        end = min(int(time.time()) - 60, start + 86400)
        if end <= start:
            return
        entries = []
        size = 0
        counts = {}
        for table, records in collect(db, start, end):
            raw = json.dumps(records, sort_keys=True, separators=(",", ":")).encode()
            size += len(raw)
            if size > 48 * 1024 * 1024:
                raise ValueError(
                    "Reference increment exceeds 48 MiB; use a shorter time interval"
                )
            counts[table] = counts.get(table, 0) + len(records)
            entries.append(
                (table, gzip.compress(raw, mtime=0), hashlib.sha256(raw).hexdigest())
            )
        if not args.preview:
            db.execute("BEGIN IMMEDIATE")
            db.execute(
                "CREATE TABLE IF NOT EXISTS local_attention_reference_cursor(through INTEGER PRIMARY KEY)"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS local_attention_references(seq INTEGER PRIMARY KEY,recorded_at INTEGER NOT NULL,kind TEXT NOT NULL,body BLOB NOT NULL,digest TEXT NOT NULL)"
            )
            last = db.execute(
                "SELECT MAX(through) FROM local_attention_reference_cursor"
            ).fetchone()[0]
            if last != cursor:
                raise ValueError("A concurrent reference refresh advanced; retry")
            recorded = int(time.time() * 1000)
            for kind, body, digest in entries:
                apply_rows(db, kind, json.loads(gzip.decompress(body)))
                db.execute(
                    "INSERT INTO local_attention_references(recorded_at,kind,body,digest) VALUES(?,?,?,?)",
                    (recorded, kind, body, digest),
                )
            db.execute("INSERT INTO local_attention_reference_cursor VALUES(?)", (end,))
        print(
            json.dumps(
                {
                    "through": end,
                    "preview": args.preview,
                    "reference_rows": counts,
                    "d1": usage,
                }
            )
        )


if __name__ == "__main__":
    main()
