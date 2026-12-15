import { readFileSync, writeFileSync, readdirSync } from 'node:fs';

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
const name = readdirSync(inDir).find((f) => f.endsWith('.in'));
const rows = JSON.parse(readFileSync(inDir + '/' + name, 'utf8'));

const NEEDS_QUOTE = /[",\n\r]/;
function esc(s) {
  if (!NEEDS_QUOTE.test(s)) return s;
  return '"' + (s.indexOf('"') < 0 ? s : s.replaceAll('"', '""')) + '"';
}

// Path trie: each node caches its children by key segment, so a repeated
// nested path is a few small-object lookups instead of building and hashing
// the whole dotted name for every leaf. A key holding dots is split into
// segments, so {"a.b": 1} and {"a": {"b": 2}} land on the same node.
function newNode(full) {
  return { kids: Object.create(null), col: -1, full };
}
const root = newNode('');
const colNames = [];

function child(node, key) {
  if (key.indexOf('.') >= 0) {
    const parts = key.split('.');
    for (let i = 0; i < parts.length; i++) node = child(node, parts[i]);
    return node;
  }
  let c = node.kids[key];
  if (c === undefined) {
    c = newNode(node === root ? key : node.full + '.' + key);
    node.kids[key] = c;
  }
  return c;
}

// One walk: collect each row's cells as (column, escaped text) pairs in two
// flat arrays, remembering where each row starts.
const pairCol = [];
const pairCell = [];
const rowStart = new Int32Array(rows.length + 1);

function walk(obj, node) {
  for (const key in obj) {
    const v = obj[key];
    const c = child(node, key);
    if (v !== null && typeof v === 'object') {
      if (Array.isArray(v)) leaf(c, esc(JSON.stringify(v)));
      else walk(v, c);
    } else if (typeof v === 'string') leaf(c, esc(v));
    else if (typeof v === 'number') leaf(c, '' + v);
    else if (v === null) leaf(c, '');
    else leaf(c, v ? 'true' : 'false');
  }
}
function leaf(node, cell) {
  let col = node.col;
  if (col < 0) {
    col = colNames.length;
    node.col = col;
    colNames.push(node.full);
  }
  pairCol.push(col);
  pairCell.push(cell);
}

for (let r = 0; r < rows.length; r++) {
  rowStart[r] = pairCol.length;
  walk(rows[r], root);
}
rowStart[rows.length] = pairCol.length;

const ncols = colNames.length;
const order = colNames.map((_, i) => i).sort((a, b) =>
  colNames[a] < colNames[b] ? -1 : colNames[a] > colNames[b] ? 1 : 0);
const pos = new Int32Array(ncols);
const header = new Array(ncols);
for (let i = 0; i < ncols; i++) {
  pos[order[i]] = i;
  header[i] = esc(colNames[order[i]]);
}

const parts = [header.join(','), '\n'];
if (ncols === 0) {
  for (let r = 0; r < rows.length; r++) parts.push('\n');
} else if (ncols <= 96) {
  // Dense rows: place cells into a reused array and let join make the commas.
  const dense = new Array(ncols).fill('');
  for (let r = 0; r < rows.length; r++) {
    const end = rowStart[r + 1];
    for (let i = rowStart[r]; i < end; i++) dense[pos[pairCol[i]]] = pairCell[i];
    parts.push(dense.join(','), '\n');
    for (let i = rowStart[r]; i < end; i++) dense[pos[pairCol[i]]] = '';
  }
} else {
  // Sparse rows: sort the row's few pairs by column position and emit the
  // empty stretches as prebuilt comma runs.
  const runs = [''];
  for (let i = 1; i <= ncols; i++) runs.push(runs[i - 1] + ',');
  const idx = [];
  for (let r = 0; r < rows.length; r++) {
    const start = rowStart[r];
    const end = rowStart[r + 1];
    idx.length = 0;
    for (let i = start; i < end; i++) idx.push(i);
    idx.sort((a, b) => pos[pairCol[a]] - pos[pairCol[b]]);
    let prev = -1;
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k];
      const p = pos[pairCol[i]];
      parts.push(runs[prev < 0 ? p : p - prev], pairCell[i]);
      prev = p;
    }
    parts.push(runs[ncols - 1 - (prev < 0 ? 0 : prev)], '\n');
  }
}

writeFileSync(outDir + '/' + name.slice(0, -3) + '.out', parts.join(''));
