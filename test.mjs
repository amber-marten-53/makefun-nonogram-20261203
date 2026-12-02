import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { Line, parsePuzzle, solve, formatGrid, SET_WORK_BUDGET, puzzleBudget } from './main.ts';

function clue(a) {
  const runs = [];
  let n = 0;
  for (const v of [...a, -1]) {
    if (v === 1) n++;
    else if (n) { runs.push(n); n = 0; }
  }
  return runs;
}
function matches(grid, p) {
  for (let y = 0; y < p.height; y++) assert.deepEqual(clue(grid.slice(y * p.width, (y + 1) * p.width)), p.clues[y]);
  for (let x = 0; x < p.width; x++) assert.deepEqual(clue(Array.from({ length: p.height }, (_, y) => grid[y * p.width + x])), p.clues[p.height + x]);
}

if (process.argv[2] === '--unit') {
  let cases = 0;
  // Exhaust all partial lines through six cells against direct enumeration.
  for (let n = 1; n <= 6; n++) {
    const groups = new Map();
    for (let mask = 0; mask < 2 ** n; mask++) {
      const a = Int8Array.from({ length: n }, (_, i) => (mask >> i) & 1 ? 1 : -1);
      const c = clue(a), key = c.join(',');
      if (!groups.has(key)) groups.set(key, { c, patterns: [] });
      groups.get(key).patterns.push(a);
    }
    for (const { c, patterns } of groups.values()) {
      const line = new Line(n, c, 0, 1);
      for (let code = 0; code < 3 ** n; code++) {
        let v = code;
        const a = Int8Array.from({ length: n }, () => { const t = v % 3; v = Math.floor(v / 3); return [0, -1, 1][t]; });
        const legal = patterns.filter(b => a.every((cell, i) => cell === 0 || cell === b[i]));
        const ways = line.analyze(a, true);
        assert.equal(ways, legal.length);
        const cached = line.evaluate(a);
        assert.equal(cached.ways, ways);
        assert.equal(line.evaluate(a).ways, ways);
        if (ways) {
          for (let i = 0; i < n; i++) {
            const filled = legal.filter(b => b[i] === 1).length;
            assert.equal(line.support[i], filled === 0 ? -1 : filled === ways ? 1 : 0);
            assert.ok(Math.abs(line.probability[i] - filled / ways) < 1e-10);
          }
          const incoming = Float64Array.from({ length: n }, (_, i) => 0.1 + 0.8 * (i + 1) / (n + 1));
          const outgoing = new Float64Array(n); outgoing.fill(0.5);
          assert.ok(Number.isFinite(line.message(a, incoming, outgoing, 0)));
          for (let i = 0; i < n; i++) if (!a[i]) {
            let black = 0, total = 0;
            for (const pattern of legal) {
              let weight = 1;
              for (let j = 0; j < n; j++) if (j !== i && !a[j])
                weight *= pattern[j] === 1 ? incoming[j] : 1 - incoming[j];
              total += weight; if (pattern[i] === 1) black += weight;
            }
            const expected = Math.max(0.001, Math.min(0.999, black / total));
            assert.ok(Math.abs(outgoing[i] - expected) < 1e-9, `weighted line n=${n} cell=${i}`);
          }
          assert.equal(line.evaluate(a).ways, ways);
        }
        cases++;
      }
    }
  }
  let seed = 0x6e6f6e6f;
  const next = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
  for (let i = 0; i < 300; i++) {
    const w = 1 + next() % 10, h = 1 + next() % 10;
    const grid = Int8Array.from({ length: w * h }, () => next() % 100 < 55 ? 1 : -1);
    const rows = Array.from({ length: h }, (_, y) => clue(grid.slice(y * w, (y + 1) * w)));
    const cols = Array.from({ length: w }, (_, x) => clue(Array.from({ length: h }, (_, y) => grid[y * w + x])));
    const text = [`${w} ${h}`, ...rows.map(c => c.join(' ') || '0'), ...cols.map(c => c.join(' ') || '0')].join('\n');
    const p = parsePuzzle(text), r = solve(p);
    assert.ok(r.solved, `small grid ${i}`); matches(r.grid, p);
    const stopped = solve(p, 0);
    assert.equal(formatGrid(stopped.grid, w, h), formatGrid(solve(p, 0).grid, w, h));
  }
  for (const c of [[], [70], Array(35).fill(1), [1, 68]]) {
    const l = new Line(70, c, 0, 1);
    assert.ok(l.analyze(new Int8Array(70), true) > 0);
    const incoming = Float64Array.from({ length: 70 }, (_, i) => i % 2 ? 0.001 : 0.999);
    const outgoing = new Float64Array(70); outgoing.fill(0.5);
    assert.ok(Number.isFinite(l.message(new Int8Array(70), incoming, outgoing, 0.5)));
    assert.ok(outgoing.every(p => Number.isFinite(p) && p >= 0.001 && p <= 0.999));
  }
  const contiguous = new Line(6, [2, 1], 0, 1), strided = new Line(6, [2, 1], 1, 2);
  const input = Float64Array.from([0.1, 0.7, 0.2, 0.8, 0.4, 0.9]), padded = new Float64Array(14);
  for (let i = 0; i < 6; i++) padded[1 + 2 * i] = input[i];
  const plainOut = new Float64Array(6), paddedOut = new Float64Array(14);
  contiguous.message(new Int8Array(6), input, plainOut, 0);
  strided.message(new Int8Array(14), padded, paddedOut, 0);
  for (let i = 0; i < 6; i++) assert.ok(Math.abs(plainOut[i] - paddedOut[1 + 2 * i]) < 1e-12);
  const large = { width: 60, height: 50, clues: Array.from({ length: 110 }, (_, i) => i < 20 || (i >= 50 && i < 70) ? [1] : []) };
  const largeResult = solve(large, 20000000);
  assert.ok(largeResult.solved); matches(largeResult.grid, large);
  assert.ok(largeResult.iterations > 0 && largeResult.probes > 0);
  assert.deepEqual(solve(large, 0), solve(large, 0));
  console.log(JSON.stringify({ exhaustiveLineCases: cases, weightedLineCases: cases, generatedSmallPuzzles: 300, largeHybridPuzzle: true, boundaryLength: 70, status: 'pass' }));
} else {
  const kit = resolve(process.argv[2]), out = resolve(process.argv[3]);
  const { points } = await import(pathToFileURL(join(kit, 'program/scorer/checker/check.mjs')).href);
  const budget = process.argv[4] && process.argv[4] !== 'auto' ? Number(process.argv[4]) : undefined;
  const input = process.argv[5] ? resolve(process.argv[5]) : join(kit, 'practice/input');
  const records = [], ids = readdirSync(input).sort();
  let remaining = SET_WORK_BUDGET;
  const start = performance.now();
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i], text = readFileSync(join(input, id, 'puzzle.txt'), 'utf8');
    const p = parsePuzzle(text), t = performance.now(), r = solve(p, budget ?? puzzleBudget(remaining, ids.length - i));
    remaining -= r.work;
    const ms = performance.now() - t, output = formatGrid(r.grid, p.width, p.height);
    const check = points({ 'puzzle.txt': text }, { width: p.width, height: p.height }, { 'solution.txt': output });
    if (r.solved) { assert.equal(check.points, 1000); matches(r.grid, p); }
    assert.equal(check.valid, true); assert.ok(Buffer.byteLength(output) <= 8192);
    mkdirSync(join(out, id), { recursive: true });
    writeFileSync(join(out, id, 'solution.txt'), output);
    const row = { id, width: p.width, height: p.height, ms: +ms.toFixed(3), ...check, solved: r.solved, work: r.work, nodes: r.nodes, known: r.known, exhausted: r.exhausted };
    records.push(row); console.log(JSON.stringify(row));
  }
  const summary = { solved: records.filter(r => r.points === 1000).length, answered: records.filter(r => r.valid).length, instances: records.length, score: records.reduce((s, r) => s + r.points, 0) * 100, wallMs: +(performance.now() - start).toFixed(3), maxRssKiB: process.resourceUsage().maxRSS };
  writeFileSync(join(out, 'results.json'), JSON.stringify({ summary, records }, null, 2) + '\n');
  console.log(JSON.stringify(summary));
}
