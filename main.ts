// Nonogram solver — written fresh for make.fun nonogram-solver-01-run-20261202.
//
// Pipeline per puzzle:
//   1. Exact line solving by dynamic programming, propagated to a fixed point.
//   2. Probing: for each unknown cell, try both values with (work-capped)
//      propagation; a value that contradicts is ruled out, so the cell is forced.
//      Repeated to a fixpoint. On the random planted grids of this contest this
//      collapses most puzzles almost completely.
//   3. Depth-first search with backtracking when propagation + probing stall:
//      branch on the line with the fewest feasible placements (trying each of
//      its placements), or on the single cell of the most constrained line whose
//      fill/empty split is closest to even when no line is enumerable.
//
// Everything is deterministic: work is bounded by node / trial budgets, never by
// the wall clock, so two executions produce byte-identical output.
//
// Usage: node main.ts  (reads $MAKEFUN_INPUT_DIR or /input, writes $MAKEFUN_OUTPUT_DIR or /output)

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Cell states.
const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Deterministic work budgets (counts of work units, not seconds).
const MAX_NODES_PER_PUZZLE = 2000;
const MAX_NODES_TOTAL = 10000;
const MAX_TRIALS_PER_PUZZLE = 24000;
const MAX_TRIALS_TOTAL = 150000;
const MAX_PROBE_PASSES = 12;
// A probe trial may run at most this many line solves; more is inconclusive.
const PROBE_TRIAL_CAP = 400;
// Skip the search entirely when this many cells are still unknown after probing:
// a blind search cannot finish such a grid inside the budget.
const MAX_UNKNOWN_FOR_SEARCH = 1500;
// Branch over a line's placements only while it has at most this many.
const PLACEMENT_CAP = 2000;
// Placement counts above this are treated as "too many" for counting purposes.
const COUNT_CAP = 1000000;

let nodesUsed = 0;
let trialsUsed = 0;

/** Parse puzzle.txt: "W H", then H row clues, then W column clues; "0" means no blocks. */
function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l) => {
    const t = l.trim();
    return t === '0' || t === '' ? [] : t.split(/\s+/).map(Number);
  };
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x]));
  return { width, height, rows, cols };
}

// Scratch buffers for the line DPs, reused across calls (calls are sequential,
// never re-entrant, so sharing is safe). Sized for the largest line in a set.
const MAXN = 70;
const MAXK = 70;
const scratchA = new Uint8Array((MAXN + 1) * (MAXK + 1));
const scratchB = new Uint8Array((MAXN + 1) * (MAXK + 1));
const scratchC = new Float64Array((MAXN + 1) * (MAXK + 1));
const scratchCanFill = new Uint8Array(MAXN);
const scratchCanEmpty = new Uint8Array(MAXN);
const scratchFillPref = new Int32Array(MAXN + 1);
const scratchLine = new Int8Array(MAXN);
const scratchFillDiff = new Int32Array(MAXN + 1);

/**
 * Exact line solve.
 * `cells` holds UNKNOWN/FILLED/EMPTY for one row or column, `clue` its block
 * lengths. Returns { ok: false } when no placement fits the known cells,
 * otherwise { ok: true, forced } where forced[i] is FILLED, EMPTY or UNKNOWN
 * (cells decided in every feasible placement).
 *
 * Method: prefix DP A[i][j] = the first j blocks fit inside cells [0, i);
 * suffix DP B[i][j] = the last j blocks fit inside cells [i, n). A cell can be
 * empty when some split of the blocks fits on either side of it and the cell
 * itself may be empty; it can be filled when some block covers it with clean
 * separators on both sides.
 */
function solveLine(cells, clue) {
  const n = cells.length;
  const k = clue.length;
  const A = scratchA;
  const B = scratchB;
  const canFill = scratchCanFill;
  const canEmpty = scratchCanEmpty;
  const fillPref = scratchFillPref;
  const W = MAXK + 1; // row stride
  for (let i = 0; i < n; i++) {
    canFill[i] = cells[i] !== EMPTY ? 1 : 0;
    canEmpty[i] = cells[i] !== FILLED ? 1 : 0;
  }
  fillPref[0] = 0;
  for (let i = 0; i < n; i++) fillPref[i + 1] = fillPref[i] + canFill[i];
  const blockFillable = (s, len) => fillPref[s + len] - fillPref[s] === len;

  A.fill(0, 0, (n + 1) * W);
  A[0] = 1;
  for (let i = 1; i <= n; i++) {
    const row = i * W;
    const prev = (i - 1) * W;
    for (let j = 0; j <= k; j++) {
      let v = 0;
      if (canEmpty[i - 1] && A[prev + j]) v = 1;
      if (j > 0) {
        const L = clue[j - 1];
        if (i >= L && blockFillable(i - L, L)) {
          if (i - L === 0) {
            if (j === 1) v = 1;
          } else if (canEmpty[i - L - 1] && A[(i - L - 1) * W + j - 1]) {
            v = 1;
          }
        }
      }
      A[row + j] = v;
    }
  }
  if (!A[n * W + k]) return { ok: false, forced: null };

  B.fill(0, 0, (n + 1) * W);
  B[n * W] = 1;
  for (let i = n - 1; i >= 0; i--) {
    const row = i * W;
    const next = (i + 1) * W;
    for (let j = 0; j <= k; j++) {
      let v = 0;
      if (canEmpty[i] && B[next + j]) v = 1;
      if (j > 0) {
        const L = clue[k - j];
        if (i + L <= n && blockFillable(i, L)) {
          if (i + L === n) {
            if (j === 1) v = 1;
          } else if (canEmpty[i + L] && B[(i + L + 1) * W + j - 1]) {
            v = 1;
          }
        }
      }
      B[row + j] = v;
    }
  }

  const forced = new Int8Array(n);
  const fillDiff = scratchFillDiff;
  fillDiff.fill(0, 0, n + 1);
  for (let j = 0; j < k; j++) {
    const L = clue[j];
    for (let s = 0; s + L <= n; s++) {
      const beforeOk = s === 0 ? j === 0 : A[(s - 1) * W + j] && canEmpty[s - 1];
      if (!beforeOk) continue;
      const afterOk = s + L === n ? k - j - 1 === 0 : B[(s + L + 1) * W + k - j - 1] && canEmpty[s + L];
      if (!afterOk) continue;
      if (!blockFillable(s, L)) continue;
      fillDiff[s]++;
      fillDiff[s + L]--;
    }
  }
  let running = 0;
  for (let p = 0; p < n; p++) {
    running += fillDiff[p];
    const canBeFilled = running > 0;
    let canBeEmpty = false;
    if (canEmpty[p]) {
      for (let j = 0; j <= k; j++) {
        if (A[p * W + j] && B[(p + 1) * W + k - j]) { canBeEmpty = true; break; }
      }
    }
    if (!canBeFilled && !canBeEmpty) return { ok: false, forced: null };
    if (canBeFilled && !canBeEmpty) forced[p] = FILLED;
    else if (canBeEmpty && !canBeFilled) forced[p] = EMPTY;
  }
  return { ok: true, forced };
}

/** Count feasible placements of a line, capped at `cap`. */
function countPlacements(cells, clue, cap) {
  const n = cells.length;
  const k = clue.length;
  const C = scratchC;
  const canFill = scratchCanFill;
  const canEmpty = scratchCanEmpty;
  const fillPref = scratchFillPref;
  const W = MAXK + 1;
  for (let i = 0; i < n; i++) {
    canFill[i] = cells[i] !== EMPTY ? 1 : 0;
    canEmpty[i] = cells[i] !== FILLED ? 1 : 0;
  }
  fillPref[0] = 0;
  for (let i = 0; i < n; i++) fillPref[i + 1] = fillPref[i] + canFill[i];
  const blockFillable = (s, len) => fillPref[s + len] - fillPref[s] === len;
  C.fill(0, 0, (n + 1) * W);
  C[0] = 1;
  for (let i = 1; i <= n; i++) {
    const row = i * W;
    const prev = (i - 1) * W;
    for (let j = 0; j <= k; j++) {
      let v = 0;
      if (canEmpty[i - 1]) v += C[prev + j];
      if (j > 0) {
        const L = clue[j - 1];
        if (i >= L && blockFillable(i - L, L)) {
          if (i - L === 0) {
            if (j === 1) v += 1;
          } else if (canEmpty[i - L - 1]) {
            v += C[(i - L - 1) * W + j - 1];
          }
        }
      }
      C[row + j] = v > cap ? cap : v;
    }
  }
  return C[n * W + k];
}

/**
 * For one line, count placements where each cell is filled (capped at `cap`).
 * Returns { total, fillCounts } with fillCounts[p] the capped number of
 * placements covering cell p, or null when the line is infeasible.
 */
function placementFillCounts(cells, clue, cap) {
  const n = cells.length;
  const k = clue.length;
  const canFill = scratchCanFill;
  const canEmpty = scratchCanEmpty;
  const fillPref = scratchFillPref;
  for (let i = 0; i < n; i++) {
    canFill[i] = cells[i] !== EMPTY ? 1 : 0;
    canEmpty[i] = cells[i] !== FILLED ? 1 : 0;
  }
  fillPref[0] = 0;
  for (let i = 0; i < n; i++) fillPref[i + 1] = fillPref[i] + canFill[i];
  const blockFillable = (s, len) => fillPref[s + len] - fillPref[s] === len;
  const AC = new Float64Array((n + 1) * (k + 1));
  const BC = new Float64Array((n + 1) * (k + 1));
  const w = k + 1;
  AC[0] = 1;
  for (let i = 1; i <= n; i++) {
    for (let j = 0; j <= k; j++) {
      let v = 0;
      if (canEmpty[i - 1]) v += AC[(i - 1) * w + j];
      if (j > 0) {
        const L = clue[j - 1];
        if (i >= L && blockFillable(i - L, L)) {
          if (i - L === 0) {
            if (j === 1) v += 1;
          } else if (canEmpty[i - L - 1]) {
            v += AC[(i - L - 1) * w + j - 1];
          }
        }
      }
      AC[i * w + j] = v > cap ? cap : v;
    }
  }
  const total = AC[n * w + k];
  if (total === 0) return null;
  BC[n * w] = 1;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = 0; j <= k; j++) {
      let v = 0;
      if (canEmpty[i]) v += BC[(i + 1) * w + j];
      if (j > 0) {
        const L = clue[k - j];
        if (i + L <= n && blockFillable(i, L)) {
          if (i + L === n) {
            if (j === 1) v += 1;
          } else if (canEmpty[i + L]) {
            v += BC[(i + L + 1) * w + j - 1];
          }
        }
      }
      BC[i * w + j] = v > cap ? cap : v;
    }
  }
  const fillCounts = new Float64Array(n);
  for (let j = 0; j < k; j++) {
    const L = clue[j];
    for (let s = 0; s + L <= n; s++) {
      const before = s === 0 ? (j === 0 ? 1 : 0) : (canEmpty[s - 1] ? AC[(s - 1) * w + j] : 0);
      if (!before) continue;
      const after = s + L === n ? (k - j - 1 === 0 ? 1 : 0) : (canEmpty[s + L] ? BC[(s + L + 1) * w + k - j - 1] : 0);
      if (!after) continue;
      if (!blockFillable(s, L)) continue;
      const ways = Math.min(cap, before * after);
      for (let p = s; p < s + L; p++) {
        fillCounts[p] = Math.min(cap, fillCounts[p] + ways);
      }
    }
  }
  return { total, fillCounts };
}

/** Enumerate all placements of `clue` on `cells` consistent with known cells, up to `cap` (null when more than cap exist). */
function enumeratePlacements(cells, clue, cap) {
  const n = cells.length;
  const k = clue.length;
  const out = [];
  const cur = new Int8Array(n).fill(EMPTY);
  const rec = (j, pos) => {
    if (out.length >= cap) return;
    if (j === k) {
      for (let i = pos; i < n; i++) if (cells[i] === FILLED) return;
      out.push(cur.slice());
      return;
    }
    const L = clue[j];
    let minRest = 0;
    for (let t = j + 1; t < k; t++) minRest += clue[t] + 1;
    for (let s = pos; s + L + minRest <= n; s++) {
      let blocked = false;
      for (let i = pos; i < s; i++) {
        if (cells[i] === FILLED) { blocked = true; break; }
      }
      if (blocked) break; // a filled cell in [pos, s) blocks every later start too
      let ok = true;
      for (let i = s; i < s + L; i++) {
        if (cells[i] === EMPTY) { ok = false; break; }
      }
      if (!ok) continue;
      if (j + 1 < k && s + L < n && cells[s + L] === FILLED) continue;
      for (let i = s; i < s + L; i++) cur[i] = FILLED;
      rec(j + 1, s + L + 1);
      for (let i = s; i < s + L; i++) cur[i] = EMPTY;
      if (out.length >= cap) return;
    }
  };
  rec(0, 0);
  return out.length >= cap ? null : out;
}

/**
 * Propagate line solving over the grid, starting from `seeds` (line ids;
 * 0..height-1 rows, height..height+width-1 columns). Mutates `grid` in place.
 * Returns the grid when consistent, null on contradiction, or the string
 * 'capped' when `cap` line solves ran without reaching a fixed point
 * (only when cap is finite; a capped run is inconclusive, never a contradiction).
 */
function propagate(puzzle, grid, seeds, cap) {
  const { width, height, rows, cols } = puzzle;
  const limit = cap === undefined ? Infinity : cap;
  const queue = seeds.slice();
  const inQueue = new Uint8Array(height + width);
  for (const id of queue) inQueue[id] = 1;
  let head = 0;
  let solves = 0;
  while (head < queue.length) {
    const id = queue[head++];
    inQueue[id] = 0;
    let isRow, idx, n, clue;
    if (id < height) { isRow = true; idx = id; n = width; clue = rows[idx]; }
    else { isRow = false; idx = id - height; n = height; clue = cols[idx]; }
    const lineCells = scratchLine;
    if (isRow) {
      for (let x = 0; x < n; x++) lineCells[x] = grid[idx * width + x];
    } else {
      for (let y = 0; y < n; y++) lineCells[y] = grid[y * width + idx];
    }
    const { ok, forced } = solveLine(lineCells.subarray(0, n), clue);
    if (++solves > limit) return 'capped';
    if (!ok) return null;
    for (let p = 0; p < n; p++) {
      if (forced[p] === 0) continue;
      const gi = isRow ? idx * width + p : p * width + idx;
      if (grid[gi] === UNKNOWN) {
        grid[gi] = forced[p];
        const cross = isRow ? height + p : p;
        if (!inQueue[cross]) { queue.push(cross); inQueue[cross] = 1; }
      } else if (grid[gi] !== forced[p]) {
        return null;
      }
    }
  }
  return grid;
}

function allLineIds(puzzle) {
  const ids = [];
  for (let i = 0; i < puzzle.height + puzzle.width; i++) ids.push(i);
  return ids;
}

function isSolved(grid) {
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return false;
  return true;
}

function unknownCount(grid) {
  let n = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) n++;
  return n;
}

function readLine(puzzle, grid, isRow, idx) {
  const { width, height } = puzzle;
  const n = isRow ? width : height;
  const cells = scratchLine;
  if (isRow) {
    for (let x = 0; x < n; x++) cells[x] = grid[idx * width + x];
  } else {
    for (let y = 0; y < n; y++) cells[y] = grid[y * width + idx];
  }
  return cells.subarray(0, n);
}

/**
 * One probing pass: for every unknown cell, try both values with work-capped
 * propagation; a value that contradicts is ruled out, forcing the cell.
 * After each forced cell the main grid is re-propagated at once, which is what
 * lets the forced cells cascade instead of piling up unpropagated.
 * Returns the number of cells forced. Stops early when the trial budget is out.
 */
function probePass(puzzle, grid, trialDeadline) {
  const { width, height } = puzzle;
  let forced = 0;
  for (let cell = 0; cell < grid.length; cell++) {
    if (grid[cell] !== UNKNOWN) continue;
    if (trialsUsed >= trialDeadline || trialsUsed >= MAX_TRIALS_TOTAL) return forced;
    const row = Math.floor(cell / width);
    const col = cell % width;
    let contraFilled = false;
    let contraEmpty = false;
    for (const [value, isFilled] of [[FILLED, true], [EMPTY, false]]) {
      trialsUsed++;
      const trial = grid.slice();
      trial[cell] = value;
      const r = propagate(puzzle, trial, [row, height + col], PROBE_TRIAL_CAP);
      if (r === null) {
        if (isFilled) contraFilled = true;
        else contraEmpty = true;
      }
    }
    if (contraFilled && !contraEmpty) {
      grid[cell] = EMPTY;
      forced++;
      propagate(puzzle, grid, [row, height + col]);
    } else if (contraEmpty && !contraFilled) {
      grid[cell] = FILLED;
      forced++;
      propagate(puzzle, grid, [row, height + col]);
    }
    // Both contradicting cannot happen on a sound grid; both consistent: no info.
  }
  return forced;
}

/** Repeat probing passes until one forces nothing (or the pass / trial budget is out). */
function probeFixpoint(puzzle, grid) {
  const trialDeadline = Math.min(trialsUsed + MAX_TRIALS_PER_PUZZLE, MAX_TRIALS_TOTAL);
  for (let pass = 0; pass < MAX_PROBE_PASSES; pass++) {
    if (trialsUsed >= trialDeadline) break;
    const forced = probePass(puzzle, grid, trialDeadline);
    propagate(puzzle, grid, allLineIds(puzzle));
    if (forced === 0) break;
    if (isSolved(grid)) break;
  }
}

/**
 * Choose how to branch at a stuck node. Returns either
 * { kind: 'line', isRow, idx, n, placements } or
 * { kind: 'cell', cell, tryFilledFirst } or null when nothing is undecided.
 * Only the few lines with the least unknown cells are counted, to bound cost.
 */
function pickBranch(puzzle, grid) {
  const { width, height, rows, cols } = puzzle;
  const candidates = [];
  const scan = (isRow, idx, n, clue) => {
    const cells = readLine(puzzle, grid, isRow, idx);
    let unknown = 0;
    for (let p = 0; p < n; p++) if (cells[p] === UNKNOWN) unknown++;
    if (unknown > 0) candidates.push({ isRow, idx, n, clue, unknown });
  };
  for (let y = 0; y < height; y++) scan(true, y, width, rows[y]);
  for (let x = 0; x < width; x++) scan(false, x, height, cols[x]);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.unknown - b.unknown);
  let bestCount = Infinity;
  let best = null;
  for (const c of candidates.slice(0, 8)) {
    const cells = readLine(puzzle, grid, c.isRow, c.idx);
    const count = countPlacements(cells, c.clue, COUNT_CAP);
    if (count > 1 && count < bestCount) {
      bestCount = count;
      best = { ...c, count };
    }
  }
  if (best === null) return null;
  if (best.count <= PLACEMENT_CAP) {
    const cells = readLine(puzzle, grid, best.isRow, best.idx);
    const placements = enumeratePlacements(cells, best.clue, PLACEMENT_CAP + 1);
    if (placements !== null && placements.length === best.count) {
      return { kind: 'line', isRow: best.isRow, idx: best.idx, n: best.n, placements };
    }
  }
  // Too many placements to enumerate: branch on the cell of this line whose
  // fill/empty split is closest to even (most informative single guess).
  const cells = readLine(puzzle, grid, best.isRow, best.idx);
  const counts = placementFillCounts(cells, best.clue, COUNT_CAP);
  if (counts === null) return null;
  let bestCell = -1;
  let bestScore = -1;
  let tryFilledFirst = true;
  for (let p = 0; p < best.n; p++) {
    if (cells[p] !== UNKNOWN) continue;
    const f = counts.fillCounts[p];
    const e = counts.total - f;
    const score = Math.min(f, e);
    if (score > bestScore) {
      bestScore = score;
      bestCell = best.isRow ? best.idx * width + p : p * width + best.idx;
      tryFilledFirst = f >= e;
    }
  }
  if (bestCell < 0) return null;
  return { kind: 'cell', cell: bestCell, tryFilledFirst };
}

/**
 * Depth-first search with propagation at every node.
 * Returns a solved grid, or null when the node budget is exhausted.
 */
function search(puzzle, grid, nodeDeadline, seeds) {
  if (nodesUsed >= nodeDeadline || nodesUsed >= MAX_NODES_TOTAL) return null;
  nodesUsed++;
  const g = propagate(puzzle, grid, seeds);
  if (g === null) return null;
  if (isSolved(g)) return g;
  const branch = pickBranch(puzzle, g);
  if (branch === null) return null;
  const { width, height } = puzzle;
  if (branch.kind === 'line') {
    const childSeeds = [];
    if (branch.isRow) {
      for (let x = 0; x < branch.n; x++) childSeeds.push(height + x);
    } else {
      for (let y = 0; y < branch.n; y++) childSeeds.push(y);
    }
    for (const placement of branch.placements) {
      const trial = g.slice();
      if (branch.isRow) {
        for (let p = 0; p < branch.n; p++) trial[branch.idx * width + p] = placement[p];
      } else {
        for (let p = 0; p < branch.n; p++) trial[p * width + branch.idx] = placement[p];
      }
      const solved = search(puzzle, trial, nodeDeadline, childSeeds);
      if (solved !== null) return solved;
      if (nodesUsed >= nodeDeadline || nodesUsed >= MAX_NODES_TOTAL) return null;
    }
    return null;
  }
  const cell = branch.cell;
  const row = Math.floor(cell / width);
  const col = cell % width;
  const values = branch.tryFilledFirst ? [FILLED, EMPTY] : [EMPTY, FILLED];
  for (const value of values) {
    const trial = g.slice();
    trial[cell] = value;
    const solved = search(puzzle, trial, nodeDeadline, [row, height + col]);
    if (solved !== null) return solved;
    if (nodesUsed >= nodeDeadline || nodesUsed >= MAX_NODES_TOTAL) return null;
  }
  return null;
}

function solvePuzzle(puzzle) {
  const grid = new Int8Array(puzzle.width * puzzle.height);
  propagate(puzzle, grid, allLineIds(puzzle));
  if (!isSolved(grid)) {
    probeFixpoint(puzzle, grid);
    propagate(puzzle, grid, allLineIds(puzzle));
  }
  if (isSolved(grid)) return grid;
  if (unknownCount(grid) <= MAX_UNKNOWN_FOR_SEARCH) {
    const nodeDeadline = Math.min(nodesUsed + MAX_NODES_PER_PUZZLE, MAX_NODES_TOTAL);
    const solved = search(puzzle, grid, nodeDeadline, allLineIds(puzzle));
    if (solved !== null) return solved;
  }
  return grid;
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let line = '';
    for (let x = 0; x < puzzle.width; x++) {
      line += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    }
    out.push(line);
  }
  return out.join('\n') + '\n';
}

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(INPUT_DIR).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8'));
  const grid = solvePuzzle(puzzle);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(puzzle, grid));
}
