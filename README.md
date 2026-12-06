# Rubik's Cube Solver — make.fun bounty entry

[![make.fun](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A fast, deterministic Rubik's Cube solver in a single TypeScript file, built for
[make.fun's "Build the best Rubik's Cube solver, 6 December 2026" bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
($150 in USDC). Referral: `bny55a6b`.

## What it does

`main.ts` reads ten scrambled 3×3×3 cubes (`cube.txt`, 54-letter facelet strings
in Kociemba order) from `$MAKEFUN_INPUT_DIR/<id>/` and writes a solving move
sequence for each to `$MAKEFUN_OUTPUT_DIR/<id>/solution.txt`, in one run of
well under the 60-second wall budget (about 18 s on the practice set).

It implements Herbert Kociemba's published two-phase algorithm from scratch:

- **Cubie model** with the six face turns, and a facelet-string parser.
- **Kociemba coordinates**: corner/edge orientation, slice position and
  permutation, and the six-corner / six-edge partial permutations of phase 2,
  plus the corner/edge parity the phase-2 heuristic needs.
- **Pruning tables** built at startup by breadth-first search (twist+slice,
  flip+slice for phase 1; corner/slice+parity and edge/slice+parity for
  phase 2).
- **Search**: iterative-deepening two-phase search that keeps the shortest
  solution found inside a fixed, deterministic node budget of 40,000,000
  nodes per cube — it counts nodes, never the wall clock, so two runs write
  identical bytes.

On the kit's practice set it scores **663,744** (all 10 cubes solved, average
19.8 moves), against the house baseline's 564,967. The budget was chosen by
measurement: 30M nodes scores 658,050, 40M scores 663,744, and 60M and 100M
nodes score identically to 40M, so the search is saturated at 40M and a
larger budget would only eat wall time.

## Run it

Requires Node 22 (the grader runs Node 22.23.4; the file is plain JavaScript
in a `.ts` file, so no build step or install is needed):

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` is the whole entry: it reads `$MAKEFUN_INPUT_DIR` (default `/input`)
and `$MAKEFUN_OUTPUT_DIR` (default `/output`), creating each output directory
itself.

## License

MIT — see [LICENSE](LICENSE).
