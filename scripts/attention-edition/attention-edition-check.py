#!/usr/bin/env python3
"""Record daily independent production/local evidence on the collector host."""

import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import tempfile
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

UTC = dt.timezone.utc
REGIONS = (
    "global",
    "north-america",
    "europe",
    "south-asia",
    "east-asia",
    "southeast-asia",
    "latam",
    "mena",
    "africa",
    "oceania",
)
DIGG = ("ranked", "rolling", "today", "rising", "rising_today")
FEEDS = {*("digg:" + name for name in DIGG), "mts"}
FORMS = {(day, region) for day in ("today", "yesterday") for region in REGIONS}
GH_REPO = "High-Signal-App/high-signal"
PUBLIC = "https://highsignal.app"
API = "https://api.highsignal.app"


def read(url):
    req = Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "HighSignal-reader-publisher/1 (undici)",
        },
    )
    with urlopen(req, timeout=35) as response:
        return json.load(response)


def persist(path, obj):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as handle:
        json.dump(obj, handle, indent=2)
        handle.write("\n")
        tmp = Path(handle.name)
    tmp.replace(path)


def parse_stamp(value):
    if isinstance(value, (int, float)):
        return dt.datetime.fromtimestamp(value, UTC)
    time = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    if time.tzinfo is None:
        raise ValueError("Observation time lacks timezone")
    return time.astimezone(UTC)


def digests_from_output(output, day):
    digests = {}
    for line in output.splitlines():
        tag = "edition-checksum-v1 "
        if tag not in line:
            continue
        try:
            item = json.loads(line.split(tag, 1)[1])
        except ValueError:
            continue
        if item.get("editionDay") != day:
            continue
        key = (item["day"], item["region"])
        if key in digests or key not in FORMS or len(item["sha256"]) != 64:
            raise ValueError("Invalid edition receipt set")
        int(item["sha256"], 16)
        digests[key] = item
    return digests


def release_receipt(day):
    env = {**os.environ, "GH_PROMPT_DISABLED": "1"}
    command = [
        "gh",
        "run",
        "list",
        "--repo",
        GH_REPO,
        "--workflow",
        "publish-reader.yml",
        "--limit",
        "12",
        "--json",
        "databaseId,conclusion,createdAt",
    ]
    jobs = json.loads(subprocess.check_output(command, env=env, timeout=40))
    for job in jobs:
        if (
            job["conclusion"] != "success"
            or parse_stamp(job["createdAt"])
            .astimezone(ZoneInfo("Asia/Kolkata"))
            .date()
            .isoformat()
            != day
        ):
            continue
        cmd = ["gh", "run", "view", str(job["databaseId"]), "--repo", GH_REPO]
        detail = json.loads(
            subprocess.check_output(cmd + ["--json", "jobs"], env=env, timeout=40)
        )
        if not any(
            s["name"] == "Verify the published edition" and s["conclusion"] == "success"
            for job_detail in detail["jobs"]
            for s in job_detail["steps"]
        ):
            continue
        logs = subprocess.check_output(cmd + ["--log"], env=env, timeout=60).decode()
        return job["databaseId"], list(digests_from_output(logs, day).values())
    return None, []


def attention_rows(baseline):
    required = {}
    for region in baseline.values():
        for section in (
            "attentionLeaders",
            "emergingBeforeMainstream",
            "attentionEvidenceGaps",
        ):
            for item in region.get(section, []):
                provider = item.get("attentionSource")
                if provider not in ("digg", "mts"):
                    continue
                key = item.get("shortId")
                if not key and item.get("id", "").startswith(provider + ":"):
                    key = item["id"][len(provider) + 1 :].rsplit(":", 1)[0]
                if not key:
                    raise ValueError("Missing attention record identifier")
                urls = set(item.get("sourceUrls") or [])
                # Independent verification may supply evidenceUrls absent from the raw feed.
                # Its final URLs and linked claims are checked by the editorial digest.
                required.setdefault((provider, key), set()).update(urls)
    return required


def source_report(args, baseline, cutoff):
    start = cutoff - dt.timedelta(hours=36)
    env = {**os.environ, "PYTHONPATH": str(args.code / "python/ingest/src")}
    cmd = [
        str(args.python),
        "-m",
        "high_signal_ingest.attention_local",
        "export",
        "--db",
        str(args.db),
        "--start",
        start.isoformat(),
        "--end",
        cutoff.isoformat(),
    ]
    expected = attention_rows(baseline)
    served = {}
    observations = []
    seen_slots = {}
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, env=env, text=True) as proc:
        for line in proc.stdout:
            rec = json.loads(line)
            source = rec["provider"]
            feed = rec["feed"]
            observed = parse_stamp(rec["retrievedAt"])
            if observed < start or observed > cutoff:
                continue
            slot = int(parse_stamp(rec["slot"]).timestamp()) // 1800
            feed_id = "digg:" + feed["feedKind"] if source == "digg" else source
            if feed_id not in FEEDS:
                raise ValueError("Unexpected feed")
            seen_slots.setdefault(slot, set()).add(feed_id)
            digest = feed.get("rawPayloadHash") or feed["payloadHash"]
            observations.append([slot, feed_id, observed.isoformat(), digest])
            for item in feed.get("clusters", feed.get("situations", [])):
                key = (source, item.get("shortId") or item.get("situationId"))
                if key in expected:
                    served.setdefault(key, set()).update(item.get("sourceUrls", []))
        if proc.wait() != 0:
            raise RuntimeError("Local collector export failed")
    missing_ids = sorted(f"{p}:{k}" for p, k in expected if (p, k) not in served)
    missing_urls = sum(len(expected[k] - served.get(k, set())) for k in expected)
    # Exclude boundary slots crossing the 36h interval. Keep every complete interval.
    lo = (int(start.timestamp()) + 1799) // 1800
    hi = int(cutoff.timestamp()) // 1800
    missing_slots = {
        str(slot * 1800): sorted(FEEDS - seen_slots.get(slot, set()))
        for slot in range(lo, hi)
        if seen_slots.get(slot, set()) != FEEDS
    }
    raw = json.dumps(
        sorted(observations), ensure_ascii=True, separators=(",", ":")
    ).encode()
    return {
        "window_start": start.isoformat(),
        "window_end": cutoff.isoformat(),
        "export_sha256": hashlib.sha256(raw).hexdigest(),
        "observations": len(observations),
        "required_feed_slots": (hi - lo) * len(FEEDS),
        "missing_feed_slots": missing_slots,
        "public_attention_ids": len(expected),
        "missing_ids": missing_ids,
        "missing_source_urls": missing_urls,
        "covered": bool(observations and not missing_ids and not missing_urls and not missing_slots),
    }


def verification_report(projection, journal, cutoff, published):
    # Mature requests have had the existing 90-minute verification target to settle.
    # A later successful retry for the same source counts toward its coverage.
    end = int(cutoff.timestamp())
    start = (end - 36 * 3600) // 1800 * 1800
    ready_by = end - 90 * 60
    with sqlite3.connect(
        Path(projection).resolve().as_uri() + "?mode=ro", uri=True
    ) as candidate:
        requests = list(
            candidate.execute(
                "SELECT slot,provider,source_id FROM local_attention_requests WHERE slot>=? AND slot<?",
                (start, end),
            )
        )
        cursor = (
            candidate.execute(
                "SELECT MAX(seq) FROM local_attention_compare_journal"
            ).fetchone()[0]
            or 0
        )
    observed = {}
    with sqlite3.connect(journal.resolve().as_uri() + "?mode=ro", uri=True) as src:
        for slot, path, body in src.execute(
            """SELECT slot,path,body FROM local_attention_journal WHERE seq<=?
               AND slot>=? AND recorded_at<? AND path IN ('/digg/verification-results','/mts/verification-results')
               ORDER BY seq""",
            (cursor, start, int(cutoff.timestamp() * 1000)),
        ):
            provider = path.split("/")[1]
            for verdict in json.loads(body)["results"]:
                observed[(slot, provider, verdict["shortId"])] = verdict["status"]
    final = {"verified_candidate", "insufficient_evidence"}
    completed = {key for key, status in observed.items() if status in final}
    due = {row for row in requests if row[0] <= ready_by}
    due_first = {}
    for slot, provider, source in sorted(due):
        due_first.setdefault((provider, source), slot)
    resolved = {
        (p, source)
        for slot, p, source in completed
        if (p, source) in due_first and slot >= due_first[p, source]
    }
    pending = set(due_first) - resolved
    visible_pending = sorted(f"{p}:{key}" for p, key in (pending & set(published)))
    return {
        "requests": len(requests),
        "completed_requests": len(set(requests) & completed),
        "due_sources": len(due_first),
        "completed_due_sources": len(resolved),
        "due_sources_without_completed_retry": len(pending),
        "published_due_sources_without_result": visible_pending,
        "covered": not pending,
    }


def checksums(args, filename, day):
    path = Path(__file__).with_name("edition-checksums.mjs")
    output = subprocess.check_output(
        [args.node, str(path), str(filename)], timeout=60, text=True
    )
    return digests_from_output(output, day)


def available_seed(args, cutoff):
    paths = [args.seed] if args.seed else list(args.db.parent.glob("seed-*.sqlite"))
    seeds = []
    for path in paths:
        if not path.is_file() or path.name.endswith(".partial.sqlite"):
            continue
        connection = sqlite3.connect(
            path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5
        )
        try:
            if not connection.execute(
                "SELECT 1 FROM sqlite_master WHERE name='local_attention_seed'"
            ).fetchone():
                continue
            descriptor = connection.execute(
                "SELECT started,completed FROM local_attention_seed LIMIT 1"
            ).fetchone()
            if not descriptor or not descriptor[0] or not descriptor[1]:
                continue
            started, completed = descriptor
            last = connection.execute(
                "SELECT MAX(latest) FROM (SELECT MAX(last_retrieved_at) AS latest FROM mts_feed_state UNION ALL SELECT MAX(last_retrieved_at) FROM digg_feed_state)"
            ).fetchone()[0]
            if last and completed <= cutoff.timestamp():
                seeds.append((completed, path, last))
        finally:
            connection.close()
    # For the parallel comparison keep the original bootstrap: using ever newer
    # hosted observation states could mask a missing local discovery.
    return min(seeds) if seeds else None


def checkpoint(args, seed, cutoff):
    # Two complete local projections bound repeat work. A later projection
    # cannot be rewound for yesterday's edition.
    store = args.state / "checkpoints"
    for slot in sorted(store.glob("*.sqlite"), reverse=True) if store.is_dir() else []:
        meta = slot.with_suffix(".json")
        if not meta.is_file():
            continue
        ref = json.loads(meta.read_text())
        if ref["seed"] != seed[1].name or parse_stamp(ref["cutoff"]) > cutoff:
            continue
        return slot, ref["last_slot"]
    # Match project-shadow.py by starting after seed completion.
    return seed[1], seed[0]


def save_checkpoint(args, seed, cutoff, projection):
    source = sqlite3.connect(Path(projection).resolve().as_uri() + "?mode=ro", uri=True)
    try:
        last = source.execute("SELECT MAX(slot) FROM local_attention_slots").fetchone()[
            0
        ]
    finally:
        source.close()
    if not last:
        return
    store = args.state / "checkpoints"
    store.mkdir(parents=True, exist_ok=True, mode=0o700)
    name = str(int(cutoff.timestamp()))
    output = store / (name + ".sqlite")
    tmp = store / (name + ".partial")
    # Invalidate the old receipt first. A crash must never pair metadata
    # from a new replay with an earlier projection at the same cutoff.
    output.with_suffix(".json").unlink(missing_ok=True)
    shutil.copyfile(projection, tmp)
    tmp.replace(output)
    persist(
        output.with_suffix(".json"),
        {"seed": seed[1].name, "last_slot": last, "cutoff": cutoff.isoformat()},
    )
    # These exact private files can be recreated from the seed + captured observations.
    for retired in sorted(store.glob("*.sqlite"), reverse=True)[2:]:
        if retired.stem.isdecimal() and retired.with_suffix(".json").is_file():
            retired.unlink()
            retired.with_suffix(".json").unlink()


def replay(args, seed, cutoff, scratch, seq):
    seed_path, last = checkpoint(args, seed, cutoff)
    start = dt.datetime.fromtimestamp((int(last) // 1800 + 1) * 1800, UTC)
    projection = scratch / f"projected-{seq}.sqlite"
    shutil.copyfile(seed_path, projection)
    events = scratch / f"observations-{seq}.jsonl"
    with events.open("w") as out:
        if start < cutoff:
            env = {**os.environ, "PYTHONPATH": str(args.code / "python/ingest/src")}
            subprocess.run(
                [
                    str(args.python),
                    "-m",
                    "high_signal_ingest.attention_local",
                    "export",
                    "--db",
                    str(args.db),
                    "--start",
                    start.isoformat(),
                    "--end",
                    cutoff.isoformat(),
                ],
                stdout=out,
                env=env,
                check=True,
                timeout=1800,
            )
    if events.stat().st_size == 0 and seed_path == seed[1]:
        raise ValueError(
            "Local SQLite contains no observations between bootstrap and this edition"
        )
    replay_program = Path(__file__).with_name("replay-local-attention.mjs")
    cmd = [
        args.node,
        str(replay_program),
        "--comparison",
        "--database",
        str(projection),
        "--input",
        str(events),
        "--until",
        cutoff.isoformat(),
    ]
    # An original can be verified between two half-hour feed observations.
    # Replay that interval even when the preceding feed checkpoint is current.
    journal = getattr(args, "verification_db", None)
    if journal is not None:
        if not journal.is_file():
            raise ValueError("The local verification journal has not been initialized")
        cmd.extend(["--verification-db", str(journal)])
    result = subprocess.run(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=1800
    )
    if result.returncode:
        raise ValueError(
            "Local projection could not replay the source interval: "
            + result.stderr.strip()[-250:]
        )
    return str(projection)


def valid_receipt(ref, day):
    entries = ref.get("entries", [])
    return bool(
        ref.get("run")
        and len(entries) == len(FORMS)
        and {(item["day"], item["region"]) for item in entries} == FORMS
        and all(
            item.get("editionDay") == day
            and item.get("editorialSha256")
            and item.get("coreSha256")
            for item in entries
        )
    )


def read_public_edition(args, base, day, result):
    receipts = base / "publisher.json"
    ref = json.loads(receipts.read_text()) if receipts.exists() else {}
    if not valid_receipt(ref, day):
        job, entries = release_receipt(day)
        ref = {"run": job, "entries": entries}
    result["publication_run"] = ref["run"]
    proof = {(i["day"], i["region"]): i for i in ref["entries"]}
    result["published_checksums"] = len(proof)
    snapshot = base / "reader-input.json"
    program = Path(__file__).with_name("shadow-edition.mjs")
    frozen = json.loads(snapshot.read_text()) if snapshot.exists() else {}
    if frozen.get("editionDay") != day:
        temp = base / "capturing-reader-input.json"
        subprocess.run(
            [args.node, str(program), "capture", str(temp)],
            check=True,
            timeout=300,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        frozen = json.loads(temp.read_text())
        if frozen.get("editionDay") != day:
            raise ValueError("Captured edition has a different date")
        temp.replace(snapshot)
    baseline = checksums(args, snapshot, day)
    if set(baseline) != FORMS:
        raise ValueError("Missing regional reader inputs")
    official = valid_receipt(ref, day)
    if official:
        persist(receipts, ref)
    result["original_unaffected_editorial_input_matches"] = bool(
        official
        and all(baseline[k]["coreSha256"] == v["coreSha256"] for k, v in proof.items())
    )
    groups = {}
    for entry in frozen["entries"]:
        b = entry["brief"]
        if b["publishStatus"] != "published":
            continue
        k = (entry["day"], b["region"])
        original = proof.get(k, {}).get("generatedAt") or b["generatedAt"]
        groups.setdefault(original, {})["/".join(k)] = b
    return snapshot, groups, proof, official


def generate_candidate(args, base, snapshot, groups, result):
    mappings = {}
    verified = {}
    program = Path(__file__).with_name("shadow-edition.mjs")
    candidate_store = args.candidates / result["day"]
    candidate_store.mkdir(parents=True, exist_ok=True, mode=0o700)
    # No mutable hosted attention rows are copied into the candidate after
    # bootstrap. Each temporary projection only sees inputs collected before
    # its particular, immutable public edition cutoff.
    with tempfile.TemporaryDirectory(dir=base, prefix="shadow-replay-") as directory:
        scratch = Path(directory)
        for seq, (timestamp, items) in enumerate(sorted(groups.items())):
            end = parse_stamp(timestamp)
            seed = available_seed(args, end)
            try:
                project = replay(args, seed, end, scratch, seq)
            except ValueError as exc:
                result["status"] = "replay_unqualified"
                result["replay_failure"] = str(exc)
                return None
            if getattr(args, "verification_db", None) is not None:
                verified[timestamp] = verification_report(
                    project, args.verification_db, end, attention_rows(items)
                )
            save_checkpoint(args, seed, end, project)
            result["windows"][timestamp]["seed"] = seed[1].name
            for key in items:
                mappings[key] = {"database": project, "generatedAt": timestamp}
        map_file = scratch / "map.json"
        persist(map_file, mappings)
        candidate = candidate_store / "brief-input.json"
        temporary = scratch / "candidate.json"
        subprocess.run(
            [
                args.node,
                str(program),
                "candidate",
                str(snapshot),
                str(map_file),
                str(temporary),
            ],
            check=True,
            timeout=300,
        )
        temporary.replace(candidate)
    return candidate, verified


def check_candidate_sources(args, groups, candidate, verified, result):
    candidate_entries = json.loads(candidate.read_text())["entries"]
    local_entries = {
        row["day"] + "/" + row["brief"]["region"]: row["brief"]
        for row in candidate_entries
    }
    for timestamp, items in groups.items():
        seed_name = result["windows"][timestamp]["seed"]
        result["windows"][timestamp] = source_report(
            args, {k: local_entries[k] for k in items}, parse_stamp(timestamp)
        )
        result["windows"][timestamp]["seed"] = seed_name
        if timestamp in verified:
            result["windows"][timestamp]["local_verification"] = verified[timestamp]
    persist(
        candidate.parent / "input-provenance.json",
        {
            "input": "local-attention-sqlite",
            "windows": {
                k: {"export_sha256": v["export_sha256"], "seed": v["seed"]}
                for k, v in result["windows"].items()
            },
        },
    )


def compare_editions(args, candidate, day, proof, official, result):
    local = checksums(args, candidate, day)
    result["candidate_generated"] = True
    if official:
        result["editorial_differences"] = [
            "/".join(k)
            for k, v in proof.items()
            if local[k]["editorialSha256"] != v["editorialSha256"]
        ]
        result["full_sha_differences"] = [
            "/".join(k) for k, v in proof.items() if local[k]["sha256"] != v["sha256"]
        ]
        result["edition_match"] = not result["editorial_differences"]
    # The original-run editorial hashes are authoritative for membership,
    # citation coverage, ordering and linked/qualified signals. A later API
    # observation may differ; its raw component diagnostics never promote a day.
    result["matches_all_source_and_edition_checks"] = bool(
        result["edition_match"]
        and result["original_unaffected_editorial_input_matches"]
        and all(
            v["covered"] and v.get("local_verification", {}).get("covered", False)
            for v in result["windows"].values()
        )
    )
    result["status"] = (
        "matched"
        if result["matches_all_source_and_edition_checks"]
        else "unqualified_or_editorial_difference"
    )
    return result


def check(args):
    now = dt.datetime.now(UTC)
    day = now.astimezone(ZoneInfo("Asia/Kolkata")).date().isoformat()
    base = args.state / day
    base.mkdir(mode=0o700, parents=True, exist_ok=True)
    result = {
        "day": day,
        "checked_at": now.isoformat(),
        "windows": {},
        "edition_match": False,
        "matches_all_source_and_edition_checks": False,
    }
    marker = read(PUBLIC + "/daily/published.json")["editionDate"]
    result["published_date"] = marker
    if marker != day:
        result["status"] = "waiting_for_published_edition"
        return result
    snapshot, groups, proof, official = read_public_edition(args, base, day, result)
    if not args.db.is_file() or not args.python.is_file():
        result["status"] = "waiting_for_collector"
        return result
    for timestamp in sorted(groups):
        result["windows"][timestamp] = {"window_end": timestamp}
    if any(not available_seed(args, parse_stamp(timestamp)) for timestamp in groups):
        for timestamp, items in sorted(groups.items()):
            result["windows"][timestamp] = source_report(
                args, items, parse_stamp(timestamp)
            )
        result["status"] = "edition_predates_local_bootstrap_or_bootstrap_in_progress"
        return result
    built = generate_candidate(args, base, snapshot, groups, result)
    if built is None:
        return result
    candidate, verified = built
    check_candidate_sources(args, groups, candidate, verified, result)
    return compare_editions(args, candidate, day, proof, official, result)


def run(args):
    args.state.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (args.state / ".edition-check.lock").open("a") as lock:
        import fcntl

        fcntl.flock(lock, fcntl.LOCK_EX)
        publish_result(args)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    root = Path.home() / "Library/Application Support/High Signal Attention"
    parser.add_argument("--state", type=Path, default=root / "edition-checks")
    parser.add_argument("--db", type=Path, default=root / "attention.sqlite3")
    parser.add_argument("--python", type=Path, default=root / "runtime/bin/python")
    parser.add_argument("--code", type=Path, default=root / "code")
    parser.add_argument(
        "--verification-db", type=Path, default=root / "projection.sqlite"
    )
    parser.add_argument("--seed", type=Path)
    parser.add_argument("--candidates", type=Path, default=root / "candidates")
    parser.add_argument("--node", default=shutil.which("node") or "node")
    args = parser.parse_args()
    os.umask(0o077)
    run(args)


def publish_result(args):
    result = check(args)
    location = args.state / result["day"] / "comparison.json"
    persist(location, result)
    streak = 0
    cursor = dt.date.fromisoformat(result["day"])
    while True:
        previous = args.state / cursor.isoformat() / "comparison.json"
        if not previous.is_file() or not json.loads(previous.read_text()).get(
            "matches_all_source_and_edition_checks"
        ):
            break
        streak += 1
        cursor -= dt.timedelta(days=1)
    summary = {
        "through": result["day"],
        "status": result["status"],
        "consecutive_qualified_editions": streak,
        "required_editions": 7,
        "all_edition_checks_met": streak >= 7,
    }
    persist(args.state / "latest.json", summary)
    print(json.dumps(summary))


if __name__ == "__main__":
    main()
