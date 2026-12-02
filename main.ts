// Nonogram solver for make.fun's "Build the best nonogram solver, 2 December 2026".
//
// One program answers all 10 instances of a set in a single run:
//   node /bot/main.ts            (reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt)
//
// Method: exact line solving by forward/backward placement DP, propagated to a
// fixed point; then depth-first search that branches on whole placements of
// the line with the fewest consistent placements. All work is counted in line
// solves, never in wall time, so two executions on the same set write
// byte-identical answers.
//
// A puzzle.txt holds "<width> <height>", then one line of block lengths per row
// (top to bottom), then one per column (left to right); an empty clue is "0".
// A solution.txt holds one line per row, '#' filled and '.' empty.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Work is counted in exact line solves. The whole set shares one budget, split
// across instances by size, so a hard puzzle cannot eat the run's wall time
// (60 s for the set) and leave the rest unanswered.
let workLeft = 500000;

function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

function lineClue(cells) {
  const out = [];
  let run = 0;
  for (const c of cells) {
    if (c === FILLED) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

function sameClue(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function verify(puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  for (let y = 0; y < H; y++) {
    if (!sameClue(lineClue(grid.subarray(y * W, (y + 1) * W)), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    const col = [];
    for (let y = 0; y < H; y++) col.push(grid[y * W + x]);
    if (!sameClue(lineClue(col), cols[x])) return false;
  }
  return true;
}

// One line solved exactly: every placement of the clue's blocks that fits the
// known cells is weighed; a cell filled in every placement is FILLED, empty in
// every placement is EMPTY, anything else stays UNKNOWN. Returns false when no
// placement fits (a contradiction). Forward/backward dynamic programming keeps
// this linear in the line's length times its block count.
function solveLine(line, clue, out) {
  const L = line.length;
  const k = clue.length;
  const emptyBefore = new Int32Array(L + 1);
  const filledBefore = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  const noFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;

  // fwd[j][i]: blocks 0..j-1 fit inside [0, i).
  const W1 = L + 1;
  const fwd = new Uint8Array((k + 1) * W1);
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    for (let i = 1; i <= L; i++) {
      let ok = fwd[j * W1 + i - 1] === 1 && line[i - 1] !== FILLED;
      const s = i - len;
      if (!ok && s >= 0 && noEmpty(s, i)) {
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && line[s - 1] !== FILLED && fwd[(j - 1) * W1 + s - 1] === 1;
      }
      fwd[j * W1 + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  // bwd[j][i]: blocks j..k-1 fit inside [i, L).
  const W2 = L + 2;
  const bwd = new Uint8Array((k + 1) * W2);
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[j * W2 + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && noEmpty(i, e)) {
        if (j === k - 1) ok = bwd[k * W2 + e] === 1;
        else ok = e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      }
      bwd[j * W2 + i] = ok ? 1 : 0;
    }
  }

  // A cell may be empty when some split of the blocks leaves it out.
  const canEmpty = new Uint8Array(L);
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  // A cell may be filled when some block's placement covers it.
  const fillMark = new Int32Array(L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// Line solving to a fixed point on `grid` (changed in place), from the dirty
// lines given (all of them by default). Returns 'solved', 'stuck' or
// 'contradiction', and the line solves spent.
function lineSolve(puzzle, grid, budget, dirtyRows = null, dirtyCols = null) {
  const { width: W, height: H, rows, cols } = puzzle;
  const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
  const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);
  let work = 0;
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work > budget) return { status: 'stuck', work };
      if (!solveLine(rowBuf, rows[y], rowOut)) return { status: 'contradiction', work };
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work > budget) return { status: 'stuck', work };
      if (!solveLine(colBuf, cols[x], colOut)) return { status: 'contradiction', work };
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === UNKNOWN) return { status: 'stuck', work };
  }
  return { status: verify(puzzle, grid) ? 'solved' : 'contradiction', work };
}

// One cell set on a copy, line-solved from its row and column only.
function trial(puzzle, grid, cell, value, budget) {
  const g = grid.slice();
  g[cell] = value;
  const { width: W, height: H } = puzzle;
  const dr = new Uint8Array(H);
  const dc = new Uint8Array(W);
  dr[((cell / W) | 0)] = 1;
  dc[cell % W] = 1;
  const r = lineSolve(puzzle, g, budget, dr, dc);
  return { grid: g, status: r.status, work: r.work };
}

// Probing on `grid` (changed in place): line solving, then every unknown cell
// tried filled and empty; a value that contradicts is ruled out, the cells both
// trials agree on are kept, until a full pass moves nothing.
function probe(puzzle, grid, budget) {
  let work = 0;
  let r = lineSolve(puzzle, grid, budget);
  work += r.work;
  if (r.status !== 'stuck' || work > budget) return { status: r.status, work };
  for (let moved = true; moved; ) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      const a = trial(puzzle, grid, cell, FILLED, budget - work);
      work += a.work;
      if (work > budget) return { status: 'stuck', work };
      if (a.status === 'solved') {
        grid.set(a.grid);
        return { status: 'solved', work };
      }
      const b = trial(puzzle, grid, cell, EMPTY, budget - work);
      work += b.work;
      if (work > budget) return { status: 'stuck', work };
      if (b.status === 'solved' && a.status === 'contradiction') {
        grid.set(b.grid);
        return { status: 'solved', work };
      }
      if (a.status === 'contradiction' && b.status === 'contradiction') {
        return { status: 'contradiction', work };
      }
      let changed = false;
      if (a.status === 'contradiction') {
        grid.set(b.grid);
        changed = true;
      } else if (b.status === 'contradiction') {
        grid.set(a.grid);
        changed = true;
      } else {
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            changed = true;
          }
        }
        if (changed) {
          r = lineSolve(puzzle, grid, budget - work);
          work += r.work;
          if (r.status !== 'stuck') return { status: r.status, work };
          if (work > budget) return { status: 'stuck', work };
        }
      }
      if (changed) moved = true;
    }
  }
  return { status: 'stuck', work };
}

// Count the consistent placements of a line's blocks, saturated at cap + 1:
// forward counting DP over (blocks placed, prefix length); a placement must
// cover every known FILLED cell and put no block on a known EMPTY one.
function countPlacements(line, clue, cap) {
  const L = line.length;
  const k = clue.length;
  const emptyBefore = new Int32Array(L + 1);
  const filledBefore = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  const noFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;
  const add = (a, b) => Math.min(cap + 1, a + b);
  const W1 = L + 1;
  const f = new Int32Array((k + 1) * W1);
  for (let i = 0; i <= L; i++) f[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    for (let i = 1; i <= L; i++) {
      let v = line[i - 1] !== FILLED ? f[j * W1 + i - 1] : 0;
      const s = i - len;
      if (s >= 0 && noEmpty(s, i)) {
        if (j === 1) v = add(v, noFilled(0, s) ? 1 : 0);
        else if (s >= 1 && line[s - 1] !== FILLED) v = add(v, f[(j - 1) * W1 + s - 1]);
      }
      f[j * W1 + i] = v;
    }
  }
  return f[k * W1 + L];
}

// Enumerate up to `limit` consistent placements of a line (each a full line of
// FILLED/EMPTY cells). Answers {placements, overflow}: overflow when more than
// `limit` placements exist.
function enumPlacements(line, clue, limit) {
  const L = line.length;
  const k = clue.length;
  const placements = [];
  let overflow = false;
  const cur = new Int8Array(L).fill(EMPTY);
  const suffixMin = new Int32Array(k + 1);
  for (let j = k - 1; j >= 0; j--) suffixMin[j] = suffixMin[j + 1] + clue[j] + (j + 1 < k ? 1 : 0);
  const rec = (j, pos) => {
    if (overflow) return;
    if (placements.length >= limit) {
      overflow = true;
      return;
    }
    if (j === k) {
      for (let i = pos; i < L; i++) if (line[i] === FILLED) return;
      placements.push(cur.slice());
      return;
    }
    const len = clue[j];
    const startMin = j === 0 ? 0 : pos + 1;
    for (let s = startMin; s + suffixMin[j] <= L; s++) {
      let ok = true;
      for (let i = pos; i < s; i++) if (line[i] === FILLED) { ok = false; break; }
      if (!ok) break;
      for (let i = s; i < s + len; i++) if (line[i] === EMPTY) { ok = false; break; }
      if (!ok) continue;
      for (let i = s; i < s + len; i++) cur[i] = FILLED;
      rec(j + 1, s + len);
      for (let i = s; i < s + len; i++) cur[i] = EMPTY;
      if (overflow) return;
    }
  };
  rec(0, 0);
  return { placements, overflow };
}

// Depth-first search for one solution, within a line-solve budget. At each
// node the line with the fewest consistent placements is branched on, whole
// placements at a time; a line with too many placements to count falls back
// to branching on one of its unknown cells. Returns the solved grid, or null
// when the budget ran out or the tree was exhausted without a solution.
function search(puzzle, budget, start = null) {
  const { width: W, height: H, rows, cols } = puzzle;
  let work = 0;
  let out = false;
  const PLACEMENT_CAP = 64;
  const visit = (grid) => {
    if (out) return null;
    const r = lineSolve(puzzle, grid, budget - work);
    work += r.work;
    if (work > budget) {
      out = true;
      return null;
    }
    if (r.status === 'contradiction') return null;
    if (r.status === 'solved') return grid;
    // Pick the line with the fewest consistent placements.
    let bestKind = -1;
    let bestIdx = -1;
    let bestCount = Infinity;
    let bestUnknowns = Infinity;
    const lineBuf = new Int8Array(Math.max(W, H));
    for (let y = 0; y < H; y++) {
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        lineBuf[x] = grid[y * W + x];
        if (lineBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      work++;
      const c = countPlacements(lineBuf.subarray(0, W), rows[y], PLACEMENT_CAP);
      if (c < bestCount || (c === bestCount && unknown < bestUnknowns)) {
        bestKind = 0;
        bestIdx = y;
        bestCount = c;
        bestUnknowns = unknown;
      }
    }
    for (let x = 0; x < W; x++) {
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        lineBuf[y] = grid[y * W + x];
        if (lineBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      work++;
      const c = countPlacements(lineBuf.subarray(0, H), cols[x], PLACEMENT_CAP);
      if (c < bestCount || (c === bestCount && unknown < bestUnknowns)) {
        bestKind = 1;
        bestIdx = x;
        bestCount = c;
        bestUnknowns = unknown;
      }
    }
    if (bestKind < 0) return null;
    if (bestCount > PLACEMENT_CAP) {
      // Too many placements to enumerate: branch on one cell of this line.
      let cell = -1;
      if (bestKind === 0) {
        for (let x = 0; x < W; x++) if (grid[bestIdx * W + x] === UNKNOWN) { cell = bestIdx * W + x; break; }
      } else {
        for (let y = 0; y < H; y++) if (grid[y * W + bestIdx] === UNKNOWN) { cell = y * W + bestIdx; break; }
      }
      if (cell < 0) return null;
      for (const v of [FILLED, EMPTY]) {
        const g = grid.slice();
        g[cell] = v;
        const found = visit(g);
        if (found) return found;
        if (out) return null;
      }
      return null;
    }
    const clue = bestKind === 0 ? rows[bestIdx] : cols[bestIdx];
    const len = bestKind === 0 ? W : H;
    for (let i = 0; i < len; i++) {
      lineBuf[i] = bestKind === 0 ? grid[bestIdx * W + i] : grid[i * W + bestIdx];
    }
    const { placements } = enumPlacements(lineBuf.subarray(0, len), clue, PLACEMENT_CAP);
    for (const p of placements) {
      const g = grid.slice();
      if (bestKind === 0) {
        for (let x = 0; x < W; x++) g[bestIdx * W + x] = p[x];
      } else {
        for (let y = 0; y < H; y++) g[y * W + bestIdx] = p[y];
      }
      const found = visit(g);
      if (found) return found;
      if (out) return null;
    }
    return null;
  };
  const found = visit(start ? start.slice() : new Int8Array(puzzle.width * puzzle.height));
  return { solution: found, work, complete: !out };
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) {
      row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    }
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// Solve one puzzle: probe first (the strongest propagator, often collapsing
// the puzzle to something the placement search finishes at once), then
// placement-branching search. A puzzle the budget cannot finish is still
// answered in the stated format (unknowns as '.'), so it is a valid answer
// that simply earns no points.
function solvePuzzle(puzzle) {
  const cells = puzzle.width * puzzle.height;
  // Larger puzzles get a larger share of the remaining work, but no single
  // puzzle may take more than a third of what is left.
  const budget = Math.max(4000, Math.min(Math.floor(workLeft / 3), 2000 + cells * 60));
  const grid = new Int8Array(cells);
  // Probing collapses small and medium puzzles (a full probe pass leaves only
  // a handful of unknown cells), but on the large ones it sets almost nothing
  // however long it runs: cap it by size so it cannot eat the run. Keep a
  // reserve for the placement search after probing.
  const probeBudget = cells <= 2500 ? Math.min(120000, budget - 5000) : 15000;
  const pr = probe(puzzle, grid, probeBudget);
  workLeft -= pr.work;
  if (pr.status === 'solved') return grid;
  const { solution, work, complete } = search(puzzle, budget - pr.work, grid);
  workLeft -= work;
  if (process.env.NONO_DEBUG) console.error(`budget=${budget} probe=${pr.work}/${pr.status} search=${work} complete=${complete} solved=${!!solution} workLeft=${workLeft}`);
  if (solution) return solution;
  const r = lineSolve(puzzle, grid, Math.min(2000, budget));
  workLeft -= r.work;
  return grid;
}

for (const id of readdirSync(INPUT_DIR).sort()) {
  const puzzle = readPuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8'));
  const grid = solvePuzzle(puzzle);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(puzzle, grid));
}

