"""Build one private immutable read generation from an offline High Signal SQLite snapshot.

Usage: python3 build-historical-objects.py SOURCE_SQLITE NEW_GENERATION_DIRECTORY
The directory must be new. The manifest is written last as a completion marker.
"""

import argparse
import base64
import gzip
import hashlib
import io
import itertools
import json
import os
import re
import sqlite3
from pathlib import Path

NEWS = ("news", "guardian", "china-news", "scmp", "substack", "ir", "hkex", "gdelt")
FOLD = str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")
DIGITS = {c: i for i, c in enumerate("abcdefghijklmnopqrstuvwxyz0123456789")}
JOIN = """FROM events e LEFT JOIN source_documents d ON d.id=e.source_document_id
         LEFT JOIN entities n ON n.id=e.primary_entity_id"""
NEWS_FIELDS = """e.published_at,e.id,e.source,e.source_url,e.title,e.content,
    e.primary_entity_id,n.name,e.ingested_at,d.canonical_url,d.fetched_at,d.raw_hash"""
DETAIL_FIELDS = """e.id,e.source,e.source_url,e.title,e.content,e.primary_entity_id,
    n.name,e.published_at,e.ingested_at,d.raw_text,d.fetched_at,d.raw_hash,
    CASE WHEN json_valid(d.parsed_fields) THEN json_extract(d.parsed_fields,'$.discussionUrl') END,
    d.canonical_url,e.source_document_id"""


def family_match(source, family):
    normalized = source.translate(FOLD)
    if family in ("china-news", "scmp"):
        return normalized.startswith((family + ":", "news:" + family + "-"))
    return (
        source == family
        or normalized.startswith(family + ":")
        or source.startswith(family + "_")
    )


def trigrams(rows):
    mask = bytearray(5832)
    for row in rows:
        if len(row) == 2:
            continue
        for field in row[4:8]:
            for run in re.finditer("[A-Za-z0-9]{3,}", field or ""):
                digits = (DIGITS[c] for c in run.group().lower())
                a, b = next(digits), next(digits)
                for c in digits:
                    key = (a * 36 + b) * 36 + c
                    mask[key >> 3] |= 1 << (key & 7)
                    a, b = b, c
    return base64.b64encode(mask).decode("ascii")


def batches(rows, size):
    while batch := list(itertools.islice(rows, size)):
        yield batch


class Generation:
    def __init__(self, directory):
        self.directory = directory
        self.objects = {}

    def write(self, key, value):
        raw = json.dumps(
            value, ensure_ascii=False, allow_nan=False, separators=(",", ":")
        ).encode("utf-8")
        if len(raw) > 10 * 1024**2:
            raise ValueError(f"Decoded object exceeds reader budget: {key}")
        # GzipFile fixes the header OS byte across Python platforms.
        buffer = io.BytesIO()
        with gzip.GzipFile(
            fileobj=buffer, mode="wb", compresslevel=4, mtime=0
        ) as encoder:
            encoder.write(raw)
        packed = buffer.getvalue()
        max_mib = 2 if key.startswith("detail/") else 8
        if len(packed) > max_mib * 1024**2:
            raise ValueError(f"Object exceeds reader budget: {key}")
        path = self.directory / key
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as target:
            target.write(packed)
        self.objects[key] = [len(packed), len(raw), hashlib.sha256(packed).hexdigest()]

    def check_page(self, keys):
        # The reader enforces these independent wire and decoded request budgets.
        sizes = [self.objects[key] for key in keys]
        if (
            sum(s[0] for s in sizes) > 8 * 1024**2
            or sum(s[1] for s in sizes) > 20 * 1024**2
        ):
            raise ValueError("Generation exceeds the reader page budget")

    def news(self, folder, rows):
        bounds = []
        for i, batch in enumerate(batches(rows, 1000)):
            batch.reverse()
            self.write(f"{folder}/{i}.gz", batch)
            keys = [r[:2] for r in batch]
            self.write(f"{folder}/sparse/{i}.gz", [trigrams(batch), keys])
            listing = [
                (r[:5] + (None, r[6], None) + r[8:]) if len(r) > 2 else r for r in batch
            ]
            self.write(f"{folder}/list/{i}.gz", listing)
            bounds.append([keys[0], keys[-1], i])
        index = f"{folder}/index.gz"
        bounds.reverse()
        self.write(index, bounds)
        # At most three adjacent blocks cover the 2,000-row scan plus one continuation row.
        for start in range(len(bounds)):
            names = [str(b[2]) + ".gz" for b in bounds[start : start + 3]]
            self.check_page([index, *(f"{folder}/list/{n}" for n in names)])
            self.check_page(
                [
                    index,
                    *(f"{folder}/sparse/{n}" for n in names),
                    *(f"{folder}/{n}" for n in names),
                ]
            )

    def detail(self, rows):
        buckets = [[] for _ in range(256)]
        for i, batch in enumerate(batches(rows, 96)):
            self.write(f"detail/{i}.gz", batch)
            first, last = batch[0][0], batch[-1][0]
            for byte in range(first.encode()[0], last.encode()[0] + 1):
                buckets[byte].append([first, last, i])
        for byte, ranges in enumerate(buckets):
            directory = f"detail/dir/{byte}.gz"
            self.write(directory, ranges)
            for _, _, i in ranges:
                self.check_page([directory, f"detail/{i}.gz"])


def build(source, directory):
    os.umask(0o077)
    if not source.is_file():
        raise ValueError("A completed SQLite snapshot is required")
    for suffix in ("-wal", "-journal"):
        sidecar = Path(str(source.resolve()) + suffix)
        if sidecar.exists() and sidecar.stat().st_size:
            raise ValueError("Checkpoint and close the input SQLite snapshot first")
    directory.mkdir(mode=0o700, exist_ok=False)
    generation = Generation(directory)
    # Input is a complete, checkpointed, operator-supplied static snapshot.
    with sqlite3.connect(
        source.resolve().as_uri() + "?mode=ro&immutable=1", uri=True
    ) as db:
        query = f"SELECT {NEWS_FIELDS} {JOIN} "
        order = "ORDER BY e.published_at,e.id"
        sources = [
            s
            for (s,) in db.execute("SELECT DISTINCT source FROM events ORDER BY source")
        ]
        allowed = {s for s in sources if any(family_match(s, f) for f in NEWS)}
        rows = db.execute(query + order)
        generation.news("all", (r if r[2] in allowed else r[:2] for r in rows))
        sources = [
            s for s in sources if any(s.startswith((f + ":", f + "_")) for f in NEWS)
        ]
        catalog = []
        for source_name in sources:
            digest = hashlib.sha256(source_name.encode()).hexdigest()
            catalog.append(digest)
            rows = db.execute(query + "WHERE e.source=? " + order, (source_name,))
            generation.news("exact/" + digest, rows)
        generation.write("exact/catalog.gz", sorted(catalog))
        # Older checkpoints predate source text sharing. Newer ones require the
        # logical document view, even when another event supplies the text.
        columns = {row[1] for row in db.execute("PRAGMA table_info(source_documents)")}
        detail_join = JOIN
        if "raw_text_event_id" in columns:
            detail_join = JOIN.replace("source_documents d", "source_documents_export d")
        generation.detail(db.execute(f"SELECT {DETAIL_FIELDS} {detail_join} ORDER BY e.id"))
    manifest = {"version": 2, "objects": generation.objects}
    pending = directory / "manifest.partial"
    with pending.open("x", encoding="utf-8") as output:
        json.dump(manifest, output, sort_keys=True, separators=(",", ":"))
    pending.rename(directory / "manifest.json")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    build(args.source, args.directory)
