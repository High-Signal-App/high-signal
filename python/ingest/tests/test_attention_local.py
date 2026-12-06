import gzip
import json
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest

from high_signal_ingest import attention_local as local
from high_signal_ingest import digg, mts

NOW = datetime(2026, 12, 4, 5, 30, tzinfo=timezone.utc)
STORY = {
    "id": "s1",
    "name": "A situation",
    "description": "excluded post text",
    "sources": [{"url": "https://example.com/story", "text": "excluded post text"}],
}
CLUSTER = {"short_id": "a", "id": "123", "title": "A cluster", "position": 4}


def source(url):
    if url == mts.FEED_URL:
        return {"stories": [STORY]}
    return {"clusters": [CLUSTER]}


def test_resume_after_failure_deduplicate_history_and_replay_with_citations():
    db = sqlite3.connect(":memory:")
    local.initialize(db)

    def partial(url):
        if url == digg.FEEDS["ranked"]:
            raise ValueError("invalid feed")
        return source(url)

    assert local.collect(db, NOW, partial)["errors"] == {"ranked": "ValueError"}
    fetched = []

    def retry(url):
        fetched.append(url)
        return source(url)

    assert local.collect(db, NOW, retry)["errors"] == {}
    assert fetched == [digg.FEEDS["ranked"]]
    local.collect(db, NOW + timedelta(minutes=30), source)
    assert db.execute("SELECT COUNT(*) FROM observations").fetchone() == (12,)
    compressed = [gzip.decompress(row[0]) for row in db.execute("SELECT compressed FROM payloads")]
    assert len(compressed) == 2
    assert all(b"excluded post text" not in value for value in compressed)
    observed = list(local.replay(db, NOW, NOW + timedelta(minutes=30)))
    assert [r["feed"].get("feedKind", r["provider"]) for r in observed] == [*digg.FEEDS, "mts"]
    assert observed[0]["feed"] == digg.normalize_feed(
        "ranked", digg.FEEDS["ranked"], source("digg"), NOW.isoformat()
    )
    assert observed[-1]["feed"] == mts.normalize_feed({"stories": [STORY]}, NOW.isoformat())
    db.execute("UPDATE payloads SET compressed=?", (gzip.compress(json.dumps({}).encode()),))
    with pytest.raises(ValueError, match="Corrupt local capture"):
        list(local.replay(db, NOW, NOW + timedelta(minutes=30)))
