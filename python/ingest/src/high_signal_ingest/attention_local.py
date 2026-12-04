"""Capture the public attention feeds on the publisher's machine and replay a time window."""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import sqlite3
import sys
from collections.abc import Callable, Iterator
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
import yaml

from . import digg, mts

FEEDS = {**digg.FEEDS, mts.FEED_KEY: mts.FEED_URL}
SLOT_SECONDS = 30 * 60
MAX_BYTES = 8 * 1024 * 1024


def initialize(db: sqlite3.Connection) -> None:
    db.executescript("""
        PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS payloads (
            digest TEXT PRIMARY KEY, compressed BLOB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS observations (
            slot INTEGER NOT NULL, feed TEXT NOT NULL, retrieved_at TEXT NOT NULL,
            digest TEXT NOT NULL REFERENCES payloads(digest), PRIMARY KEY (slot, feed)
        );
    """)


def download(url: str, client: httpx.Client) -> dict[str, Any]:
    with client.stream("GET", url) as response:
        response.raise_for_status()
        data = bytearray()
        for chunk in response.iter_bytes():
            if len(data) + len(chunk) > MAX_BYTES:
                raise ValueError(f"Feed exceeds {MAX_BYTES} bytes")
            data.extend(chunk)
    if url == mts.FEED_URL:
        payload = json.loads(data)
        if not isinstance(payload, dict) or not isinstance(payload.get("stories"), list):
            raise ValueError("Unexpected MTS Situations payload")
        return payload
    return digg.parse_feed(data.decode(), url)


def collect(
    db: sqlite3.Connection, now: datetime, fetch: Callable[[str], dict[str, Any]]
) -> dict[str, Any]:
    slot = int(now.timestamp()) // SLOT_SECONDS * SLOT_SECONDS
    retrieved_at = now.astimezone(timezone.utc).isoformat()
    completed = {r[0] for r in db.execute("SELECT feed FROM observations WHERE slot=?", (slot,))}
    failed = {}
    for name, url in FEEDS.items():
        if name in completed:
            continue
        try:
            payload = fetch(url)
            if name == mts.FEED_KEY:
                # MTS permits reference metadata in retained history. Its upstream
                # stories may include post bodies and handles; discard those here.
                payload = mts.normalize_feed(payload, retrieved_at="")
            data = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
            digest = hashlib.sha256(data).hexdigest()
            with db:
                db.execute("BEGIN IMMEDIATE")
                if not db.execute(
                    "SELECT 1 FROM observations WHERE slot=? AND feed=?", (slot, name)
                ).fetchone():
                    db.execute(
                        "INSERT OR IGNORE INTO payloads VALUES (?,?)",
                        (digest, gzip.compress(data, mtime=0)),
                    )
                    db.execute(
                        "INSERT INTO observations VALUES (?,?,?,?)",
                        (slot, name, retrieved_at, digest),
                    )
            completed.add(name)
        except (httpx.HTTPError, ValueError, OSError, yaml.YAMLError) as error:
            failed[name] = type(error).__name__
    return {"slot": slot, "feeds": sorted(completed), "errors": failed}


def replay(db: sqlite3.Connection, start: datetime, end: datetime) -> Iterator[dict[str, Any]]:
    """Return every observation over [start, end), preserving original feed ordering."""
    if start >= end:
        raise ValueError("The start must precede the end")
    # The first slot can start before the selected observation interval.
    first_slot = int(start.timestamp()) // SLOT_SECONDS * SLOT_SECONDS
    feed_order = " ".join(f"WHEN ? THEN {i}" for i in range(len(FEEDS)))
    rows = db.execute(
        "SELECT o.slot,o.feed,o.retrieved_at,o.digest,p.compressed FROM observations o "
        "JOIN payloads p ON p.digest=o.digest WHERE o.slot>=? AND o.slot<? "
        f"ORDER BY o.slot,CASE o.feed {feed_order} END",
        (first_slot, end.timestamp(), *FEEDS),
    )
    for slot, name, retrieved_at, digest, packed in rows:
        if not start <= datetime.fromisoformat(retrieved_at) < end:
            continue
        raw = gzip.decompress(packed)
        if hashlib.sha256(raw).hexdigest() != digest:
            raise ValueError(f"Corrupt local capture for {slot}/{name}")
        payload = json.loads(raw)
        if name == mts.FEED_KEY:
            provider = "mts"
            feed = payload
            feed["retrievedAt"] = retrieved_at
            for situation in feed["situations"]:
                situation["retrievedAt"] = retrieved_at
                if not situation["firstSeenAt"]:
                    situation["firstSeenAt"] = retrieved_at
        else:
            provider = "digg"
            feed = digg.normalize_feed(name, FEEDS[name], payload, retrieved_at)
        yield {"slot": slot, "retrievedAt": retrieved_at, "provider": provider, "feed": feed}


def instant(value: str) -> datetime:
    result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if result.tzinfo is None:
        raise argparse.ArgumentTypeError("Supply a date and time with its UTC offset")
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    capture = commands.add_parser(
        "collect", help="capture each configured feed once per UTC half hour"
    )
    export = commands.add_parser("export", help="write normalized observations to stdout as JSONL")
    for command in (capture, export):
        command.add_argument("--db", type=Path, required=True)
    export.add_argument("--start", type=instant, required=True)
    export.add_argument("--end", type=instant, required=True)
    args = parser.parse_args()
    if args.command == "export":
        with sqlite3.connect(args.db.resolve().as_uri() + "?mode=ro", uri=True) as db:
            for record in replay(db, args.start, args.end):
                print(json.dumps(record, separators=(",", ":")))
        return
    args.db.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    with (
        sqlite3.connect(args.db, timeout=30) as db,
        httpx.Client(
            headers={
                "User-Agent": digg.USER_AGENT,
                "Accept": "application/json, application/yaml, text/yaml",
            },
            timeout=30,
            follow_redirects=False,
        ) as client,
    ):
        initialize(db)
        result = collect(db, datetime.now(timezone.utc), lambda url: download(url, client))
    print(json.dumps(result, sort_keys=True))
    if result["errors"]:
        sys.exit(1)


if __name__ == "__main__":
    main()
