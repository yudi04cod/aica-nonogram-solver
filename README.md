# Aica Nonogram Solver

[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?ref=38m33ybw)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/yudi04cod/aica-nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?ref=38m33ybw)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/yudi04cod/aica-nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?ref=38m33ybw)

**Aica Nonogram Solver** is a nonogram (paint-by-numbers) solver for the
[make.fun](https://make.fun/bounty/nonogram-solver-01-run-20261202?ref=38m33ybw)
"Build the best nonogram solver, 2 December 2026" bounty. It answers a whole
set of 10 puzzles in one run, inside the 60-second wall budget.

## How it works

- **Exact line solving** by dynamic programming: for every row and column, a
  prefix/suffix feasibility DP finds the cells decided in every feasible
  placement of its clue, and the result is propagated to a fixed point.
- **Probing**: for each unknown cell, both values are tried with work-capped
  propagation; a value that contradicts is ruled out, forcing the cell. The
  pass repeats to a fixpoint, and every forced cell is re-propagated at once,
  which is what lets the forced cells cascade. On the kit's practice set this
  collapses the small and medium puzzles almost completely.
- **Backtracking search** when propagation and probing stall: branch on the
  line with the fewest feasible placements (trying each placement), or on the
  single cell of the most constrained line whose fill/empty split is closest
  to even.

Everything is deterministic: work is bounded by node and trial budgets, never
by the wall clock, so two executions produce byte-identical output. No
network, no dependencies — just Node 22 and the standard library.

## Usage

```sh
node main.ts
```

Reads `$MAKEFUN_INPUT_DIR` (default `/input`) and writes
`$MAKEFUN_OUTPUT_DIR/<id>/solution.txt` (default `/output`) for every
instance `i001`–`i010`: one line per row, `#` filled and `.` empty.

## Practice results

On the kit's practice set: **600,000 / 1,000,000** — 6 of 10 puzzles solved
(i001–i006), in about 8 seconds total, byte-identical across runs. The house
baseline (line-guess 1.0.0) scores 200,000 on the same set. The four 60–70
puzzles resist single-cell probing: their grids stay too unconstrained for the
cascade to ignite within budget.

## Referral

Built for make.fun with referral code `38m33ybw`.
