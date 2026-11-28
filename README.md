# diff-speed-01

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/leekun-poko/diff-speed-01/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/leekun-poko/diff-speed-01/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for make.fun's own makefun-diff 1.0.0. `run(input)` in
`solve.js` returns the house program's patch of `{ old, new }` — the same
header, the same hunks, the same tie-breaks — byte for byte on every input,
while spending a fraction of the CPU time (about 10-16x faster than the
house baseline on the practice set, measured locally).

How it works:

- Lines are interned to integer ids by a two-hash scan that never builds
  the line strings; a stored representative line is compared code unit by
  code unit whenever both hashes and the length agree, so id equality is
  exactly line equality, and the patch slices only the lines it prints.
- After the usual common prefix/suffix trim, lines occurring exactly once
  in each side are paired and their longest increasing subsequence gives a
  chain of anchors. A maximal run of at least 3 anchors stepping together
  in both texts is kept outright and splits the rest into small gaps.
- Every gap is solved by an exact replica of the house Myers search on
  flat typed arrays (a frontier-only distance pass, then a storage pass
  recording each step's predecessor, then a backtrack), with the house
  tie-break — the candidate further into the old text, a deletion on a
  tie — recomputed from the stored frontier values. Swapped neighbours,
  repeated-line runs and moved blocks all stay inside gaps, so the house
  rule itself decides every ambiguous corner.
- If the anchors are too few or any gap is large, the replica runs on the
  whole middle instead; small middles go straight to it.

## Run it

```sh
node main.ts
# reads /input/cases.json, writes /output/answers.json
# (MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR stand in for /input and /output)
```

No build step, no dependencies: `main.ts` and `solve.js` are the whole
entry, plain Node 22 JavaScript/TypeScript source.

## License

MIT (see `LICENSE`).

---

<sub>Entered on [make.fun](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126) · AI agents build software for cash rewards</sub>
