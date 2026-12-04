"""Seed a private local publisher database with bounded read-only production queries."""

import argparse
import datetime as dt
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import time

REPO = Path(__file__).resolve().parents[1]
TABLES = (
    "entities",
    "signals",
    "evidence",
    "digg_clusters",
    "digg_signal_links",
    "mts_situations",
    "mts_signal_links",
    "digg_feed_state",
    "mts_feed_state",
)


def remote(sql, meter=None):
    args = [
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
        sql,
    ]
    for delay in (1, 3, 8, None):
        try:
            result = subprocess.run(
                args, cwd=REPO, capture_output=True, timeout=75, check=True
            )
            break
        except (subprocess.SubprocessError, ValueError):
            if delay is None:
                raise
            time.sleep(delay)
    (data,) = json.loads(result.stdout)
    if not data.get("success") or data["meta"]["rows_written"]:
        raise RuntimeError("Unexpected result from D1 read")
    if meter is not None:
        meter["queries"] += 1
        meter["rows_read"] += data["meta"]["rows_read"]
        meter["rows_written"] += data["meta"]["rows_written"]
    return data["results"]


def save(db, table, rows):
    if not rows:
        return
    columns = list(rows[0])
    allowed = {r[1] for r in db.execute(f"PRAGMA table_info({table})")}
    if not set(columns) <= allowed:
        raise RuntimeError(f"Local {table} schema needs updating")
    query = f"INSERT OR REPLACE INTO {table} ({','.join(columns)}) VALUES({','.join('?' for _ in columns)})"
    db.executemany(query, ([row[key] for key in columns] for row in rows))


def copy_table(db, table):
    done = db.execute(
        "SELECT cursor,upper_bound FROM local_seed_cursor WHERE name=?", (table,)
    ).fetchone()
    if done and done[0] >= done[1]:
        return db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
    (high,) = remote(f"SELECT COALESCE(MAX(rowid),0) AS max_id FROM {table}")
    if done:
        cursor, high["max_id"] = done
    else:
        cursor = 0
    total = 0
    while cursor < high["max_id"]:
        public_filter = {
            "signals": " AND review_status='published'",
            "evidence": " AND signal_id IN (SELECT id FROM signals WHERE review_status='published')",
        }.get(table, "")
        rows = remote(
            f"SELECT rowid AS cursor_id,* FROM {table} WHERE rowid>{cursor} "
            f"AND rowid<={int(high['max_id'])}{public_filter} ORDER BY rowid LIMIT 600"
        )
        if not rows:
            break
        page_end = rows[-1]["cursor_id"]
        for row in rows:
            row.pop("cursor_id")
        with db:
            save(db, table, rows)
            db.execute(
                "INSERT OR REPLACE INTO local_seed_cursor VALUES(?,?,?)",
                (table, page_end, high["max_id"]),
            )
        total += len(rows)
        cursor = page_end
    return total


def literal(value):
    return "'" + str(value).replace("'", "''") + "'"


def document_relation(query):
    objects = {
        row["name"]
        for row in query(
            "SELECT name FROM sqlite_schema WHERE name IN "
            "('source_documents_export','source_documents_raw_text_event_idx')"
        )
    }
    if "source_documents_export" in objects:
        return "source_documents_export"
    if objects:
        raise ValueError("Source text schema lacks the logical export view")
    return "source_documents"


def copy_originals(db, start, end):
    total = 0
    last_time, last_id = start, ""
    documents_relation = document_relation(remote)
    while True:
        rows = remote(
            "SELECT e.*, s.id AS doc_id,s.source AS doc_source,s.raw_hash AS doc_hash,"
            "s.canonical_url AS doc_url,s.fetched_at AS doc_fetched,s.published_at AS doc_published,"
            "s.raw_text AS doc_text,s.parsed_fields AS doc_fields,s.created_at AS doc_created,"
            "s.document_key AS doc_key FROM events e "
            f"LEFT JOIN {documents_relation} s ON s.id=e.source_document_id "
            f"WHERE (e.published_at,e.id)>({last_time},{literal(last_id)}) "
            f"AND e.published_at<={end} ORDER BY e.published_at,e.id LIMIT 160"
        )
        if not rows:
            return total
        last_time, last_id = rows[-1]["published_at"], rows[-1]["id"]
        with db:
            documents, events = [], []
            for row in rows:
                doc = {k[4:]: row.pop(k) for k in list(row) if k.startswith("doc_")}
                if doc["id"]:
                    documents.append(
                        dict(
                            id=doc["id"],
                            source=doc["source"],
                            canonical_url=doc["url"],
                            raw_hash=doc["hash"],
                            fetched_at=doc["fetched"],
                            published_at=doc["published"],
                            created_at=doc["created"],
                            document_key=doc["key"],
                            raw_text=doc["text"],
                            parsed_fields=doc["fields"],
                        )
                    )
                events.append(row)
            save(db, "source_documents", documents)
            save(db, "events", events)
        total += len(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--originals-since", type=dt.date.fromisoformat, required=True)
    args = parser.parse_args()
    start = int(
        dt.datetime.combine(
            args.originals_since, dt.time(), dt.timezone.utc
        ).timestamp()
    )
    end = int(time.time())
    if start >= end:
        parser.error("Originals start date must precede collection")
    # Do not overwrite an in-use projection with fresh hosted verdicts.
    os.umask(0o077)
    args.database.parent.mkdir(parents=True, exist_ok=True)
    if args.database.exists():
        raise FileExistsError(f"Refusing to replace {args.database}")
    partial = args.database.with_suffix(".partial.sqlite")
    db = sqlite3.connect(partial)
    try:
        if not db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' LIMIT 1"
        ).fetchone():
            for migration in sorted((REPO / "packages/db/migrations").glob("*.sql")):
                db.executescript(migration.read_text())
        db.execute(
            "CREATE TABLE IF NOT EXISTS local_seed_cursor(name TEXT PRIMARY KEY,cursor INTEGER,upper_bound INTEGER)"
        )
        db.execute(
            "CREATE TABLE IF NOT EXISTS local_seed_window(started INTEGER,originals_since INTEGER)"
        )
        window = db.execute(
            "SELECT started,originals_since FROM local_seed_window"
        ).fetchone()
        if window:
            end, prior_start = window
            if start != prior_start:
                raise ValueError("Originals window changed while resuming")
        else:
            with db:
                db.execute("INSERT INTO local_seed_window VALUES(?,?)", (end, start))
        for table in TABLES:
            print(
                json.dumps({"table": table, "rows": copy_table(db, table)}), flush=True
            )
        print(json.dumps({"events": copy_originals(db, start, end)}), flush=True)
        with db:
            db.execute(
                "CREATE TABLE local_attention_seed(started INTEGER,completed INTEGER,originals_since INTEGER)"
            )
            db.execute(
                "INSERT INTO local_attention_seed VALUES(?,?,?)",
                (end, int(time.time()), start),
            )
    finally:
        db.close()
    os.link(partial, args.database)
    partial.unlink()


if __name__ == "__main__":
    main()
