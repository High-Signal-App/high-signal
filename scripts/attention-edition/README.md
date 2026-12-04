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
