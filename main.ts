import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Cells are 0 (unknown), 1 (painted), or -1 (blank). No puzzle answers are stored.
export function parsePuzzle(text) {
  const lines = text.trim().split(/\r?\n/);
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 70 || height > 70)
    throw new Error('Invalid dimensions');
  if (lines.length !== 1 + width + height) throw new Error('Invalid clue count');
  const clues = lines.slice(1).map((line, i) => {
    const a = line.trim().split(/\s+/).map(Number);
    if (a.length === 1 && a[0] === 0) return [];
    if (a.some(v => !Number.isInteger(v) || v < 1) || a.reduce((s, v) => s + v, a.length - 1) > (i < height ? width : height))
      throw new Error('Invalid clue');
    return a;
  });
  return { width, height, clues };
}

export class Line {
  constructor(length, clue, offset, stride) {
    this.n = length;
    this.clue = clue;
    this.offset = offset;
    this.stride = stride;
    this.pitch = length + 2;
    const size = this.pitch * (clue.length + 1);
    this.forward = new Float64Array(size);
    this.backward = new Float64Array(size);
    this.cells = new Int8Array(length + 1);
    this.prefix = new Int16Array(length + 2);
    this.white = new Uint8Array(length + 1);
    this.cover = new Int16Array(length + 1);
    this.mass = new Float64Array(length + 1);
    this.probability = new Float64Array(length);
    this.support = new Int8Array(length);
    this.cache = new Map();
  }

  evaluate(grid) {
    let key = '', bits = 0;
    for (let p = 0, g = this.offset; p < this.n; p++, g += this.stride) {
      bits |= (grid[g] + 1) << (2 * (p % 8));
      if (p % 8 === 7 || p === this.n - 1) { key += String.fromCharCode(bits); bits = 0; }
    }
    this.lastCost = this.n;
    const old = this.cache.get(key);
    if (old) return old;
    const ways = this.analyze(grid);
    const changes = [];
    if (ways) for (let p = 0, g = this.offset; p < this.n; p++, g += this.stride)
      if (grid[g] === 0 && this.support[p]) changes.push(p, this.support[p]);
    const entry = { ways, changes: Int8Array.from(changes) };
    if (this.cache.size >= 1024) this.cache.clear();
    this.cache.set(key, entry);
    this.lastCost += (this.clue.length + 1) * (this.n + 1);
    return entry;
  }

  // Sum-product messages only order guesses; exact support still proves every deduction.
  message(grid, incoming, outgoing, damping) {
    const n = this.n, k = this.clue.length, pitch = this.pitch;
    if (!this.product) {
      this.product = new Float64Array(n + 1);
      this.emptyWeight = new Float64Array(n + 1);
      this.fullWeight = new Float64Array(pitch * k);
    }
    const a = this.cells, pre = this.prefix, f = this.forward, b = this.backward;
    const product = this.product, empty = this.emptyWeight, weight = this.fullWeight;
    pre[0] = 0; product[0] = 1;
    for (let p = 0, g = this.offset; p < n; p++, g += this.stride) {
      a[p] = grid[g]; pre[p + 1] = pre[p] + (a[p] === -1 ? 1 : 0);
      const black = a[p] === 1 ? 1 : Math.max(0.001, Math.min(0.999, incoming[g]));
      product[p + 1] = product[p] * black;
      empty[p] = a[p] === 1 ? 0 : a[p] === -1 ? 1 : 1 - black;
    }
    a[n] = -1; empty[n] = 1; weight.fill(0);
    for (let j = 0; j < k; j++) for (let p = 0; p + this.clue[j] <= n; p++) {
      const end = p + this.clue[j];
      if (pre[end] === pre[p] && empty[end]) weight[j * pitch + p] = product[end] / product[p] * empty[end];
    }
    f.fill(0); b.fill(0); f[0] = 1;
    for (let j = 0; j <= k; j++) {
      const row = j * pitch, next = row + pitch, len = this.clue[j];
      for (let p = 0; p <= n; p++) {
        const v = f[row + p];
        if (!v) continue;
        f[row + p + 1] += v * empty[p];
        if (j < k && weight[row + p]) f[next + p + len + 1] += v * weight[row + p];
      }
    }
    const total = f[k * pitch + n + 1];
    if (!(total > 0)) return Infinity;
    b[k * pitch + n + 1] = 1;
    for (let j = k; j >= 0; j--) {
      const row = j * pitch, next = row + pitch, len = this.clue[j];
      for (let p = n; p >= 0; p--) {
        let v = b[row + p + 1] * empty[p];
        if (j < k && weight[row + p]) v += b[next + p + len + 1] * weight[row + p];
        b[row + p] = v;
      }
    }
    const mass = this.mass; mass.fill(0);
    for (let j = 0; j < k; j++) {
      const row = j * pitch, next = row + pitch, len = this.clue[j];
      for (let p = 0; p + len <= n; p++) {
        const v = f[row + p] * weight[row + p] * b[next + p + len + 1] / total;
        mass[p] += v; mass[p + len] -= v;
      }
    }
    let painted = 0, change = 0;
    for (let p = 0, g = this.offset; p < n; p++, g += this.stride) {
      painted += mass[p];
      if (a[p]) continue;
      const marginal = Math.max(1e-12, Math.min(1 - 1e-12, painted));
      const input = Math.max(0.001, Math.min(0.999, incoming[g]));
      const black = marginal * (1 - input), white = (1 - marginal) * input;
      const probability = Math.max(0.001, Math.min(0.999, black / (black + white)));
      const value = outgoing[g] * damping + probability * (1 - damping);
      change = Math.max(change, Math.abs(value - outgoing[g])); outgoing[g] = value;
    }
    return change;
  }

  // State (j,p): j complete runs, with their separating blanks, before p.
  // A mandatory blank sentinel makes a run ending at n use the same transition.
  analyze(grid, weights = false) {
    const n = this.n, pitch = this.pitch, k = this.clue.length;
    const a = this.cells, pre = this.prefix, f = this.forward, b = this.backward;
    pre[0] = 0;
    for (let p = 0, g = this.offset; p < n; p++, g += this.stride) {
      a[p] = grid[g];
      pre[p + 1] = pre[p] + (a[p] === -1 ? 1 : 0);
    }
    a[n] = -1;
    f.fill(0); b.fill(0);
    f[0] = 1;
    for (let j = 0; j <= k; j++) {
      const row = j * pitch, next = row + pitch, len = this.clue[j];
      for (let p = 0; p <= n; p++) {
        const v = f[row + p];
        if (v === 0) continue;
        if (a[p] !== 1) f[row + p + 1] += v;
        const end = p + len;
        if (j < k && end <= n && pre[end] === pre[p] && a[end] !== 1) f[next + end + 1] += v;
      }
    }
    const total = f[k * pitch + n + 1];
    if (total === 0) return 0;
    b[k * pitch + n + 1] = 1;
    for (let j = k; j >= 0; j--) {
      const row = j * pitch, next = row + pitch, len = this.clue[j];
      for (let p = n; p >= 0; p--) {
        let v = a[p] !== 1 ? b[row + p + 1] : 0;
        const end = p + len;
        if (j < k && end <= n && pre[end] === pre[p] && a[end] !== 1) v += b[next + end + 1];
        b[row + p] = v;
      }
    }
    const white = this.white, cover = this.cover, mass = this.mass;
    white.fill(0); cover.fill(0);
    if (weights) mass.fill(0);
    for (let j = 0; j <= k; j++) {
      const row = j * pitch, next = row + pitch, len = this.clue[j];
      for (let p = 0; p <= n; p++) {
        const v = f[row + p];
        if (v === 0) continue;
        if (a[p] !== 1 && b[row + p + 1] > 0) white[p] = 1;
        const end = p + len;
        if (j < k && end <= n && pre[end] === pre[p] && a[end] !== 1 && b[next + end + 1] > 0) {
          cover[p]++; cover[end]--; white[end] = 1;
          if (weights) {
            const w = (v / total) * b[next + end + 1];
            mass[p] += w; mass[end] -= w;
          }
        }
      }
    }
    let covering = 0, painted = 0;
    for (let p = 0; p < n; p++) {
      covering += cover[p];
      this.support[p] = covering === 0 ? -1 : white[p] === 0 ? 1 : 0;
      // Floating point is used only to order guesses; deductions use integer support.
      if (weights) {
        painted += mass[p];
        this.probability[p] = Math.max(0, Math.min(1, painted));
      }
    }
    return total;
  }
}

export const SET_WORK_BUDGET = 360000000;
export const MAX_PUZZLE_WORK = 120000000;
export const puzzleBudget = (remaining, count) => Math.max(0, Math.min(MAX_PUZZLE_WORK, Math.floor(remaining / count)));

export function solve(puzzle, budget = MAX_PUZZLE_WORK) {
  return puzzle.width * puzzle.height >= 3000 ? solveWithBeliefs(puzzle, budget) : solveWithProbes(puzzle, budget);
}

function solveWithProbes(puzzle, budget, initial = null) {
  const { width: w, height: h, clues } = puzzle;
  const lines = clues.map((c, i) => i < h ? new Line(w, c, i * w, 1) : new Line(h, c, i - h, w));
  const count = lines.length;
  let work = 0, nodes = 0, probes = 0, exhausted = false;
  let best = new Int8Array(w * h), bestKnown = 0;
  const copy = s => ({ grid: s.grid.slice(), ways: s.ways.slice(), known: s.known });

  function propagate(state, initial) {
    const { grid, ways } = state;
    const queue = initial.slice(), pending = new Uint8Array(count);
    for (const i of queue) pending[i] = 1;
    for (let head = 0; head < queue.length; head++) {
      const i = queue[head], line = lines[i];
      pending[i] = 0;
      const result = line.evaluate(grid);
      work += line.lastCost;
      if (work > budget) { exhausted = true; return -1; }
      if (result.ways === 0) return 0;
      ways[i] = result.ways;
      for (let t = 0; t < result.changes.length; t += 2) {
        const p = result.changes[t], g = line.offset + p * line.stride, v = result.changes[t + 1];
        if (grid[g]) { if (grid[g] !== v) return 0; else continue; }
        grid[g] = v; state.known++;
        const cross = i < h ? h + p : p;
        if (!pending[cross]) { pending[cross] = 1; queue.push(cross); }
      }
    }
    return 1;
  }

  function search(state, dirty, depth) {
    nodes++;
    if (propagate(state, dirty) !== 1) return null;
    for (;;) {
      const { grid, ways, known } = state;
      if (known > bestKnown) { bestKnown = known; best = grid.slice(); }
      if (known === grid.length) return grid;
      work += grid.length;
      if (work > budget) { exhausted = true; return null; }
      const unknown = new Int16Array(count);
      for (let g = 0; g < grid.length; g++) if (!grid[g]) { unknown[Math.floor(g / w)]++; unknown[h + g % w]++; }
      const candidates = [];
      for (let g = 0; g < grid.length; g++) {
        if (grid[g]) continue;
        const y = Math.floor(g / w), x = g % w;
        const er = Math.log2(ways[y]) / unknown[y], ec = Math.log2(ways[h + x]) / unknown[h + x];
        const adjacent = (x === 0 || grid[g - 1] ? 1 : 0) + (x === w - 1 || grid[g + 1] ? 1 : 0)
          + (y === 0 || grid[g - w] ? 1 : 0) + (y === h - 1 || grid[g + w] ? 1 : 0);
        candidates.push({ g, priority: er + ec - adjacent * 0.04 });
      }
      candidates.sort((a, b) => a.priority - b.priority || a.g - b.g);
      let branches = null, quality = -1, forced = false;
      const limit = Math.min(candidates.length, depth < 4 ? 96 : 32);
      for (let t = 0; t < limit; t++) {
        const g = candidates[t].g, row = Math.floor(g / w), col = h + g % w;
        const children = [], gain = [];
        for (const value of [1, -1]) {
          const child = copy(state); child.grid[g] = value; child.known++;
          probes++;
          const status = propagate(child, [row, col]);
          if (exhausted) return null;
          if (status === 0) {
            if (children.length) state = children[0];
            else {
              state = copy(state); state.grid[g] = -value; state.known++;
              if (propagate(state, [row, col]) !== 1) return null;
            }
            forced = true; break;
          }
          if (child.known === grid.length) return child.grid;
          children.push(child); gain.push(child.known - known);
        }
        if (forced) break;
        // Both values cover all completions: consequences shared by them are certain.
        if (gain[0] > 1 && gain[1] > 1) {
          work += grid.length;
          if (work > budget) { exhausted = true; return null; }
          const dirty = new Set();
          for (let c = 0; c < grid.length; c++) {
            const v = children[0].grid[c];
            if (!grid[c] && v && v === children[1].grid[c]) {
              grid[c] = v; state.known++;
              dirty.add(Math.floor(c / w)); dirty.add(h + c % w);
            }
          }
          if (dirty.size) {
            if (propagate(state, [...dirty]) !== 1) return null;
            forced = true; break;
          }
        }
        const q = (gain[0] + 1) * (gain[1] + 1);
        if (q > quality) {
          quality = q;
          branches = gain[0] >= gain[1] ? children : children.reverse();
        }
      }
      if (forced) continue;
      for (const child of branches) {
        const answer = search(child, [], depth + 1);
        if (answer) return answer;
        if (exhausted) return null;
      }
      return null;
    }
  }
  const grid = initial ? initial.slice() : new Int8Array(w * h);
  const known = initial ? grid.reduce((s, v) => s + (v !== 0), 0) : 0;
  const answer = search({ grid, ways: new Float64Array(count), known }, lines.map((_, i) => i), 0);
  return { grid: answer ?? best, solved: answer !== null, work, nodes, probes, exhausted, known: answer ? w * h : bestKnown };
}

function solveWithBeliefs(puzzle, budget) {
  const { width: w, height: h, clues } = puzzle, size = w * h;
  const lines = clues.map((c, i) => i < h ? new Line(w, c, i * w, 1) : new Line(h, c, i - h, w));
  let work = 0, nodes = 0, probes = 0, exhausted = false, iterations = 0, backtracks = 0, maxDepth = 0;
  let best = new Int8Array(size), bestKnown = 0;

  function propagate(state, dirty) {
    const queue = dirty.slice(), pending = new Uint8Array(lines.length);
    for (const i of queue) pending[i] = 1;
    for (let head = 0; head < queue.length; head++) {
      const i = queue[head], line = lines[i]; pending[i] = 0;
      const result = line.evaluate(state.grid); work += line.lastCost;
      if (work > budget) { exhausted = true; return -1; }
      if (!result.ways) return 0;
      for (let t = 0; t < result.changes.length; t += 2) {
        const p = result.changes[t], g = line.offset + p * line.stride, v = result.changes[t + 1];
        if (state.grid[g]) { if (state.grid[g] !== v) return 0; continue; }
        state.grid[g] = v; state.known++;
        const cross = i < h ? h + p : p;
        if (!pending[cross]) { pending[cross] = 1; queue.push(cross); }
      }
    }
    return 1;
  }
  function search(state, dirty, depth) {
    nodes++; maxDepth = Math.max(maxDepth, depth);
    if (propagate(state, dirty) !== 1) return null;
    if (state.known > bestKnown) { bestKnown = state.known; best = state.grid.slice(); }
    if (state.known === size) return state.grid;
    // Finish a small residual with exact lookahead instead of repeatedly updating
    // all probability messages around a handful of unresolved cells.
    if (size - state.known <= 256) {
      const tail = solveWithProbes(puzzle, Math.max(0, budget - work), state.grid);
      work += tail.work; nodes += tail.nodes; probes += tail.probes;
      if (tail.known > bestKnown) { bestKnown = tail.known; best = tail.grid.slice(); }
      if (tail.exhausted) exhausted = true;
      return tail.solved ? tail.grid : null;
    }
    if (depth >= 1024) { exhausted = true; return null; }
    // Warm messages survive within each branch; one sweep avoids re-solving the
    // approximate model at every guess. Fixed cells are enforced by exact DP.
    const limit = depth === 0 ? 30 : 1;
    for (let t = 0; t < limit; t++) {
      let change = 0; iterations++;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        change = Math.max(change, line.message(state.grid, i < h ? state.col : state.row, i < h ? state.row : state.col, 0.5));
        work += line.n * (line.clue.length + 1);
        if (work > budget) { exhausted = true; return null; }
      }
      if (change < 0.0001) break;
    }
    let selected = -1, priority = -1, preferred = 1;
    for (let g = 0; g < size; g++) if (!state.grid[g]) {
      const a = state.row[g] * state.col[g], b = (1 - state.row[g]) * (1 - state.col[g]);
      const probability = a / (a + b), score = Math.abs(probability - 0.5);
      if (score > priority) { selected = g; priority = score; preferred = probability >= 0.5 ? 1 : -1; }
    }
    work += size;
    for (const value of [preferred, -preferred]) {
      const child = { grid: state.grid.slice(), row: state.row.slice(), col: state.col.slice(), known: state.known + 1 };
      child.grid[selected] = value;
      const answer = search(child, [Math.floor(selected / w), h + selected % w], depth + 1);
      if (answer) return answer;
      if (exhausted) return null;
      backtracks++;
    }
    return null;
  }
  const row = new Float64Array(size), col = new Float64Array(size); row.fill(0.5); col.fill(0.5);
  const answer = search({ grid: new Int8Array(size), row, col, known: 0 }, lines.map((_, i) => i), 0);
  return { grid: answer ?? best, solved: answer !== null, work, nodes, probes, exhausted,
    known: answer ? size : bestKnown, iterations, backtracks, maxDepth };
}

export function formatGrid(grid, width, height) {
  const out = [];
  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) row += grid[y * width + x] === 1 ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

function main() {
  // Fixed sandbox paths; local tests pass explicit directories as arguments.
  const input = process.argv[2] ?? process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const output = process.argv[3] ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(input).sort();
  let remaining = SET_WORK_BUDGET;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i], p = parsePuzzle(readFileSync(join(input, id, 'puzzle.txt'), 'utf8'));
    const result = solve(p, puzzleBudget(remaining, ids.length - i));
    remaining -= result.work;
    mkdirSync(join(output, id), { recursive: true });
    writeFileSync(join(output, id, 'solution.txt'), formatGrid(result.grid, p.width, p.height));
    console.error(JSON.stringify({ id, solved: result.solved, work: result.work, nodes: result.nodes, known: result.known }));
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
