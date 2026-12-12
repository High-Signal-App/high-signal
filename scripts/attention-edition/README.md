# Daily attention comparison

Build the standalone local checker from a dependency-installed checkout:

```sh
node scripts/attention-edition/build.mjs /path/to/checker
python3 /path/to/checker/attention-edition-check.py --help
node --test scripts/attention-edition/edition-checksums.test.mjs
```

Run the checker on the local collector host shortly after static publication. It takes the original successful publisher's checksums from GitHub, freezes the public regional reader inputs, applies the captured Digg and MTS observations to a copy of the initial seed, and rebuilds all three attention sections with the same Worker queries. The two most recent local projections bound the next replay. Node 22.18+ and an authenticated GitHub CLI must be on the scheduled process's PATH.

The local report counts consecutive editions where all twenty regional day/view editorial checksums match the published run and the visible attention inputs can be traced to local observations. Poll timing and full-byte differences are recorded separately. Failure or incomplete evidence keeps the hosted collection in place. The checker records results locally and makes no deployment changes.

The checker reads `projection.sqlite` (or `--verification-db`) in a read-only SQLite transaction. Its journal contains accepted operations from the local verifier. It replays only those recorded before each edition cutoff through the original Worker admin routes and records an idempotent cursor in the comparison copy. A missing journal, sequence gap, changed checkpoint or operation without a local observation fails the comparison.

Run `project-shadow.py` after each local collection. It resumes from the last committed slot and records permanently missed half hours. Actual partial feed inputs remain available to comparisons. The production handoff rejects a gap in its 36-hour window.

Once per day before the edition, run `refresh-references.py --database /path/to/projection.sqlite --wrangler-repo /path/to/installed/high-signal`. Keep the adjacent `../seed-local-attention.py` when installing this entry point. The normal Wrangler identity reads public Signals and citation rows, entities and independent originals. It compares public IDs and fetches new records via indexes. Each run stops after at most one day of original arrivals and caps new raw reference input at 48 MiB. It makes at most 128 SELECTs and stops issuing them once reported reads reach 100,000. The local result records D1 rows read and written. The collector clock stores when it actually received each increment. The checker preserves that time when rebuilding editions. A second run within 23 hours performs no Cloudflare queries.

With the approved loopback model running, use `node verify-local-attention.mjs --database /path/to/projection.sqlite --python /path/to/python --slot UTC_HALF_HOUR_EPOCH --local-ai-url http://127.0.0.1:49271/v1 --model default_model` from a checkout containing the matching Python source. The normal record and evidence thresholds apply. The local original-source queue and its successful/failed outcomes are journaled independently of the hosted producer.

Before switching, stop hosted polling at a known cutoff and reconcile the exact production starting state on a frozen, read-only checkpoint. A `daily-handoff.py --preview --before previous.sqlite --after current.sqlite --end UTC_BOUNDARY_EPOCH` run reports only changes. Both snapshots must be taken immediately after the preceding full and verified local day. The sender requires seven original publication receipts, an independently verified local candidate, and up-to-date editorial references. Use `--edition-checks directory --output private-day.json.gz --dispatch` only for a qualified handoff. The normal private Wrangler session stages compressed parts and the authenticated GitHub workflow transmits originals and commits the changed current rows with the expected prior contents. Changed live rows abort the current-state commit. Retrying the same digest resumes previously acknowledged original-source deliveries. Set `LOCAL_ATTENTION_HANDOFF=daily` only on the qualified Worker when the migration, workflow, fresh initial checkpoint and fallback are ready. Restore its previous value to resume hosted polling. Keep the published static edition until the current day has a committed handoff.
