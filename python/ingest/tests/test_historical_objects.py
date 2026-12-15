"""Verify the private object wire format from a synthetic SQLite snapshot."""

import base64
import gzip
import hashlib
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

BUILDER = Path(__file__).resolve().parents[3] / "scripts" / "build-historical-objects.py"


class HistoricalObjectsTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "input.sqlite"
        self.db = sqlite3.connect(self.source)
        self.addCleanup(self.db.close)
        self.db.executescript("""
          CREATE TABLE events(id TEXT PRIMARY KEY, published_at INTEGER, source TEXT,
            source_url TEXT, title TEXT, content TEXT, primary_entity_id TEXT,
            ingested_at INTEGER, source_document_id TEXT);
          CREATE TABLE source_documents(id TEXT PRIMARY KEY, canonical_url TEXT,
            fetched_at INTEGER, raw_hash TEXT, raw_text TEXT, parsed_fields TEXT);
          CREATE TABLE entities(id TEXT PRIMARY KEY, name TEXT);
          INSERT INTO entities VALUES ('entity','Parité');
          INSERT INTO source_documents VALUES ('doc','canonical',12,'digest','full evidence',
            '{"discussionUrl":"discussion"}'), ('bad',NULL,NULL,NULL,NULL,'invalid');
        """)
        sources = [
            "news:wire",
            "not-news",
            "NEWS:wire",
            "news_wire",
            "news-wire",
            "scmp",
            "news:china-news-wire",
            "SCMP:wire",
            "NEWS_wire",
            "news",
        ]
        self.db.executemany(
            "INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?)",
            [
                (
                    f"item-{i:04}",
                    i // 3,
                    sources[i % len(sources)],
                    f"source-{i}",
                    f"Title {i}",
                    "prefix BODYneedle_100% " if i % 97 == 0 else None,
                    "entity",
                    9080,
                    ["doc", "bad", None][i % 3],
                )
                for i in range(2309)
            ],
        )
        self.db.commit()

    def run_cli(self, name, ok=True):
        dest = self.root / name
        result = subprocess.run(
            [sys.executable, str(BUILDER), str(self.source), str(dest)],
            capture_output=True,
            text=True,
        )
        if ok:
            self.assertEqual(result.returncode, 0, result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0)
        return dest

    def load(self, dest, key):
        return json.loads(gzip.decompress((dest / key).read_bytes()))

    def test_logical_windows_literal_masks_and_exact_scope(self):
        dest = self.run_cli("out")
        bounds = self.load(dest, "all/index.gz")
        flat = []
        for first, last, i in bounds:
            rows = self.load(dest, f"all/{i}.gz")
            self.assertLessEqual(len(rows), 1000)
            self.assertEqual([rows[0][:2], rows[-1][:2]], [first, last])
            mask, keys = self.load(dest, f"all/sparse/{i}.gz")
            self.assertEqual(keys, [r[:2] for r in rows])
            mask = base64.b64decode(mask)
            self.assertEqual(len(mask), 5832)
            for term in ("bod", "yne", "100", "par"):
                key = 0
                for char in term:
                    key = key * 36 + "abcdefghijklmnopqrstuvwxyz0123456789".index(char)
                self.assertTrue(mask[key >> 3] & (1 << (key & 7)), term)
            listing = self.load(dest, f"all/list/{i}.gz")
            self.assertEqual(
                listing, [r if len(r) == 2 else r[:5] + [None, r[6], None] + r[8:] for r in rows]
            )
            flat.extend(rows)
        expected = self.db.execute(
            "SELECT published_at,id FROM events ORDER BY published_at DESC,id DESC"
        )
        self.assertEqual([r[:2] for r in flat], list(map(list, expected)))
        # The global checkpoint counts every source, including non-news.
        self.assertEqual(
            flat[1999][:2],
            list(
                self.db.execute(
                    "SELECT published_at,id FROM events ORDER BY published_at DESC,id DESC LIMIT 1 OFFSET 1999"
                ).fetchone()
            ),
        )
        # SQLite LIKE, GLOB and exact equality implement the public route's family distinction.
        supported = self.db.execute("""SELECT id FROM events WHERE source='news' OR
            source LIKE 'news:%' OR source GLOB 'news_*' OR source LIKE 'scmp:%'""")
        self.assertEqual({r[1] for r in flat if len(r) > 2}, {s[0] for s in supported})
        needle = "Yneedle_100%"
        direct = self.db.execute(
            """SELECT id FROM events WHERE instr(lower(content),lower(?))>0
            AND (source='news' OR source LIKE 'news:%' OR source GLOB 'news_*' OR source LIKE 'scmp:%')
            ORDER BY published_at DESC,id DESC""",
            (needle,),
        )
        self.assertEqual(
            [r[1] for r in flat if len(r) > 2 and needle.lower() in (r[5] or "").lower()],
            [r[0] for r in direct],
        )
        digest = hashlib.sha256(b"news:wire").hexdigest()
        self.assertIn(digest, self.load(dest, "exact/catalog.gz"))
        exact = [
            r[1]
            for _, _, i in self.load(dest, f"exact/{digest}/index.gz")
            for r in self.load(dest, f"exact/{digest}/{i}.gz")
        ]
        self.assertEqual(
            exact,
            [
                r[0]
                for r in self.db.execute(
                    "SELECT id FROM events WHERE source=? ORDER BY published_at DESC,id DESC",
                    ("news:wire",),
                )
            ],
        )

    def test_detail_integrity_determinism_and_exclusive_output(self):
        a = self.run_cli("first")
        b = self.run_cli("second")
        self.run_cli("first", ok=False)
        self.assertEqual((a / "manifest.json").read_bytes(), (b / "manifest.json").read_bytes())
        manifest = json.loads((a / "manifest.json").read_bytes())
        self.assertEqual(manifest["version"], 2)
        self.assertEqual(
            set(manifest["objects"]), {f.relative_to(a).as_posix() for f in a.rglob("*.gz")}
        )
        for key, (packed_bytes, raw_bytes, digest) in manifest["objects"].items():
            packed = (a / key).read_bytes()
            self.assertEqual(
                (len(packed), len(gzip.decompress(packed)), hashlib.sha256(packed).hexdigest()),
                (packed_bytes, raw_bytes, digest),
            )
        for record_id in ("item-0000", "item-0001", "item-2308"):
            ranges = self.load(a, f"detail/dir/{record_id.encode()[0]}.gz")
            blocks = [i for first, last, i in ranges if first <= record_id <= last]
            self.assertEqual(len(blocks), 1)
            rows = self.load(a, f"detail/{blocks[0]}.gz")
            self.assertLessEqual(len(rows), 96)
            (row,) = [r for r in rows if r[0] == record_id]
            self.assertEqual(len(row), 15)
            self.assertEqual(row[6], "Parité")
            if record_id == "item-0000":
                self.assertEqual(
                    row[9:], ["full evidence", 12, "digest", "discussion", "canonical", "doc"]
                )
            else:
                self.assertIsNone(row[12])
        self.assertEqual(self.load(a, "detail/dir/0.gz"), [])

    def test_compacted_document_reads_its_linked_event_text(self):
        self.db.executescript("""
            ALTER TABLE source_documents ADD COLUMN raw_text_event_id TEXT;
            UPDATE events SET content='shared evidence' WHERE id='item-0003';
            UPDATE source_documents SET raw_text=NULL, raw_text_event_id='item-0003' WHERE id='doc';
            CREATE VIEW source_documents_export AS
            SELECT s.id, s.canonical_url, s.fetched_at, s.raw_hash, s.parsed_fields,
                COALESCE(s.raw_text,e.content) AS raw_text
            FROM source_documents s LEFT JOIN events e ON e.id=s.raw_text_event_id;
        """)
        dest = self.run_cli("compacted")
        row = self.load(dest, "detail/0.gz")[0]
        self.assertEqual((row[0], row[9], row[14]), ("item-0000", "shared evidence", "doc"))

    def test_uncheckpointed_input_and_oversize_remain_unpublished(self):
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("UPDATE events SET title='pending' WHERE id='item-0000'")
        self.db.commit()
        self.assertFalse((self.run_cli("pending", ok=False) / "manifest.json").exists())
        self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        self.db.execute("PRAGMA journal_mode=DELETE")
        self.db.execute("UPDATE events SET source_document_id=NULL WHERE id<>'item-0000'")
        self.db.execute("UPDATE source_documents SET raw_text=? WHERE id='doc'", ("x" * 11000000,))
        self.db.commit()
        self.assertFalse((self.run_cli("large", ok=False) / "manifest.json").exists())
        # Fits the decoded limit but cannot fit the private reader's packed budget.
        self.db.execute("UPDATE source_documents SET raw_text=hex(randomblob(2200000)) WHERE id='doc'")
        self.db.commit()
        self.assertFalse((self.run_cli("packed", ok=False) / "manifest.json").exists())


if __name__ == "__main__":
    unittest.main()
