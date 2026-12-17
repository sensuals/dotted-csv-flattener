const { readFileSync, readdirSync, openSync, writeSync, closeSync } = require('node:fs');

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
const name = readdirSync(inDir).find((f) => f.endsWith('.in'));
const rows = JSON.parse(readFileSync(inDir + '/' + name, 'utf8'));

const NEEDS_QUOTE = /[",\n\r]/;
function esc(s) {
  if (s === '' || !NEEDS_QUOTE.test(s)) return s;
  return '"' + (s.indexOf('"') < 0 ? s : s.replaceAll('"', '""')) + '"';
}

// Path trie: each node caches children by key segment, so a repeated nested
// path is a few small-object lookups instead of building and hashing the
// whole dotted name per leaf. A key holding dots is split into segments, so
// {"a.b": 1} and {"a": {"b": 2}} land on the same node and column.
function newNode(full) {
  return { kids: Object.create(null), col: -1, full };
}
const root = newNode('');
const colNames = [];

function child(node, key) {
  let c = node.kids[key];
  if (c !== undefined) return c;
  if (key.indexOf('.') >= 0) {
    const parts = key.split('.');
    for (let i = 0; i < parts.length; i++) node = child(node, parts[i]);
    return node;
  }
  c = newNode(node === root ? key : node.full + '.' + key);
  node.kids[key] = c;
  return c;
}

// One walk: collect each row's cells as (column, escaped text) pairs in two
// flat arrays, remembering where each row starts.
const pairCol = [];
const pairCell = [];
const rowStart = new Int32Array(rows.length + 1);

function walk(obj, node) {
  const ks = Object.keys(obj);
  for (let i = 0; i < ks.length; i++) {
    const key = ks[i];
    const v = obj[key];
    let c = node.kids[key];
    if (c === undefined) c = child(node, key);
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      walk(v, c);
      continue;
    }
    if (c.col < 0) {
      c.col = colNames.length;
      colNames.push(c.full);
    }
    pairCol.push(c.col);
    const t = typeof v;
    if (t === 'string') pairCell.push(esc(v));
    else if (t === 'number') pairCell.push('' + v);
    else if (v === null) pairCell.push('');
    else if (t === 'boolean') pairCell.push(v ? 'true' : 'false');
    else {
      // An array of 2+ items always holds a comma in its JSON text, so it
      // always needs quoting; only quote-doubling is in question.
      const s = JSON.stringify(v);
      pairCell.push(v.length > 1
        ? '"' + (s.indexOf('"') < 0 ? s : s.replaceAll('"', '""')) + '"'
        : esc(s));
    }
  }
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
// Rewrite pair columns as sorted positions once, so emission reads them raw.
for (let i = 0; i < pairCol.length; i++) pairCol[i] = pos[pairCol[i]];

// Emit in 16K chunks: flattening and encoding one giant rope at the end
// costs more than writing row strings out as they accumulate.
const fd = openSync(outDir + '/' + name.slice(0, -3) + '.out', 'w');
let out = header.join(',') + '\n';
const flush = () => { if (out.length > 16384) { writeSync(fd, out); out = ''; } };
// Dense emission costs about one join slot per column per row; sparse costs
// about one insertion step per filled cell. Pick dense while columns stay
// within a small multiple of the average filled cells per row.
const avgPairs = rows.length ? pairCol.length / rows.length : 0;
if (ncols === 0) {
  for (let r = 0; r < rows.length; r++) out += '\n';
} else if (ncols <= 96 || ncols <= avgPairs * 6) {
  // Dense rows: place cells into a reused array and let join make the commas.
  const dense = new Array(ncols).fill('');
  for (let r = 0; r < rows.length; r++) {
    const end = rowStart[r + 1];
    for (let i = rowStart[r]; i < end; i++) dense[pairCol[i]] = pairCell[i];
    out += dense.join(',') + '\n'; flush();
    for (let i = rowStart[r]; i < end; i++) dense[pairCol[i]] = '';
  }
} else {
  // Sparse rows: insertion-sort the row's few pairs by position and emit the
  // empty stretches as slices of one comma string.
  const commas = ','.repeat(ncols);
  const idx = [];
  for (let r = 0; r < rows.length; r++) {
    const start = rowStart[r];
    const end = rowStart[r + 1];
    idx.length = 0;
    for (let i = start; i < end; i++) {
      const p = pairCol[i];
      let j = idx.length;
      while (j > 0 && pairCol[idx[j - 1]] > p) {
        idx[j] = idx[j - 1];
        j--;
      }
      idx[j] = i;
    }
    let prev = -1;
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k];
      const p = pairCol[i];
      out += commas.slice(0, prev < 0 ? p : p - prev) + pairCell[i];
      prev = p;
    }
    out += commas.slice(0, ncols - 1 - (prev < 0 ? 0 : prev)) + '\n'; flush();
  }
}

if (out) writeSync(fd, out);
closeSync(fd);
// Nothing left to do; skip the runtime's teardown work.
process.exit(0);
