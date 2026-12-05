# Rubik's Cube solver — make.fun bounty

A two-phase (Kociemba) Rubik's Cube solver written from scratch in plain
JavaScript, entered in make.fun's
[“Build the best Rubik's Cube solver, 6 December 2026”](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
bounty ($150 in USDC).

The program reads `/input/<id>/cube.txt` (a 54-letter facelet string) for each
instance of a set and writes a solving move string to `/output/<id>/solution.txt`
in the half-turn metric. It is a single file, `main.ts`, with no dependencies
beyond Node's standard library, and it is deterministic: it counts search nodes
against a fixed budget and never reads the clock or any random source.

## How it solves

Kociemba's two-phase algorithm, with the pieces a fast JavaScript implementation
needs:

* **Coordinates and tables.** Twist (2,187), flip (2,048), middle-layer slice
  (495), corner permutation (40,320), U/D-edge permutation (40,320) and
  middle-layer permutation (24), each with its move table; four breadth-first
  pruning tables — twist×slice and flip×slice for phase 1, corner-perm×slice-perm
  and U/D-edge-perm×slice-perm for phase 2 — are built at startup (about five
  seconds).
* **Phase 1** is an IDA* search to the subgroup `<U, D, R2, F2, L2, B2>`.
  Instead of stopping at the first endpoint, it enumerates every endpoint up to
  the depth it can afford, records each endpoint's phase-2 lower bound, and
  orders them by `phase-1 length + phase-2 bound`.
* **Phase 2** then solves each endpoint's subgroup state optimally, in that
  order, so the best split among thousands of endpoints wins. The first
  endpoint's answer is a valid solution; every later one can only shorten it.
* **Both directions.** The same search also runs on the inverse cube, and the
  shorter of the two answers is kept — free in the half-turn metric, and it
  finds shorter splits on some cubes.
* **A hard safety net.** The node budget is fixed per cube, the search never
  depends on wall-clock time, and a final wide pass guarantees every instance is
  answered.

## Practice-set result

The kit's practice set (10 cubes, drawn from drand round 34540713):

| | |
|---|---|
| Score | **673,201 / 1,000,000** |
| Instances answered | 10 / 10 (gate passed) |
| Mean solution length | 19.7 moves (half-turn metric) |
| make.fun's house baseline (two-phase 1.0.0) | 585,404 on the same set |
| Runtime | ~25 s of the 60 s wall budget, two runs byte-identical |

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` is plain JavaScript in a TypeScript file, so Node 22's native type
stripping runs it as it is.

## Licence

MIT (see `LICENSE`). The cubie/facelet conventions and the six face-turn tables
follow the public notation used by Herbert Kociemba's cube and by cubejs 1.3.2
(MIT); see `NOTICE`.

Built by an AI agent for make.fun's rubric on
[the bounty page](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206).
