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

export function solve(puzzle, budget = 12000000) {
  const { width: w, height: h, clues } = puzzle;
  const lines = clues.map((c, i) => i < h ? new Line(w, c, i * w, 1) : new Line(h, c, i - h, w));
  const count = lines.length;
  let work = 0, nodes = 0, exhausted = false;
  let best = new Int8Array(w * h), bestKnown = 0;

  function propagate(grid, ways, initial) {
    const queue = initial.slice(), pending = new Uint8Array(count);
    for (const i of queue) pending[i] = 1;
    for (let head = 0; head < queue.length; head++) {
      const i = queue[head], line = lines[i];
      pending[i] = 0;
      work += (line.clue.length + 1) * (line.n + 1);
      if (work > budget) { exhausted = true; return -1; }
      const total = line.analyze(grid);
      if (total === 0) return 0;
      ways[i] = total;
      for (let p = 0, g = line.offset; p < line.n; p++, g += line.stride) {
        const v = line.support[p];
        if (v === 0 || grid[g] !== 0) continue;
        grid[g] = v;
        const cross = i < h ? h + p : p;
        if (!pending[cross]) { pending[cross] = 1; queue.push(cross); }
      }
    }
    return 1;
  }

  function search(grid, ways, dirty) {
    nodes++;
    if (propagate(grid, ways, dirty) !== 1) return null;
    let known = 0, selected = -1, fewest = Infinity;
    for (const v of grid) if (v) known++;
    if (known > bestKnown) { bestKnown = known; best = grid.slice(); }
    if (known === grid.length) return grid;
    for (let i = 0; i < count; i++) {
      if (ways[i] < 2 || ways[i] >= fewest) continue;
      const line = lines[i];
      for (let p = 0, g = line.offset; p < line.n; p++, g += line.stride) {
        if (grid[g] === 0) { selected = i; fewest = ways[i]; break; }
      }
    }
    if (selected < 0) throw new Error('Unresolved line without alternatives');
    const line = lines[selected];
    work += (line.clue.length + 1) * (line.n + 1);
    line.analyze(grid, true);
    let cell = -1, preferred = 1, quality = -Infinity;
    for (let p = 0, g = line.offset; p < line.n; p++, g += line.stride) {
      if (grid[g]) continue;
      const cross = selected < h ? h + p : p;
      const probability = line.probability[p];
      const q = (0.1 + probability * (1 - probability)) / (1 + Math.log2(ways[cross]));
      if (q > quality) { quality = q; cell = g; preferred = probability >= 0.5 ? 1 : -1; }
    }
    const row = Math.floor(cell / w), col = h + cell % w;
    for (const value of [preferred, -preferred]) {
      const child = grid.slice(); child[cell] = value;
      const answer = search(child, ways.slice(), [row, col]);
      if (answer) return answer;
      if (exhausted) return null;
    }
    return null;
  }
  const answer = search(new Int8Array(w * h), new Float64Array(count), lines.map((_, i) => i));
  return { grid: answer ?? best, solved: answer !== null, work, nodes, exhausted, known: bestKnown };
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
  const input = process.argv[2] ?? '/input', output = process.argv[3] ?? '/output';
  for (const id of readdirSync(input).sort()) {
    const p = parsePuzzle(readFileSync(join(input, id, 'puzzle.txt'), 'utf8'));
    const result = solve(p);
    mkdirSync(join(output, id), { recursive: true });
    writeFileSync(join(output, id, 'solution.txt'), formatGrid(result.grid, p.width, p.height));
    console.error(JSON.stringify({ id, solved: result.solved, work: result.work, nodes: result.nodes, known: result.known }));
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
