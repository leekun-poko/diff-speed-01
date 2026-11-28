// A faster drop-in for makefun-diff 1.0.0: run(input) returns the house
// program's patch of { old, new }, byte for byte, on every input.
//
// The patch rule (from the reference program's own header, restated):
//   - A text is cut into lines after every "\n"; "\r" is part of its line,
//     and a last line with no "\n" is a line too. Lines are equal only as
//     whole code-unit strings, newline (or its absence) included.
//   - The edit script keeps the common prefix of the lines, then the common
//     suffix of what is left; between them it is the script of Myers's greedy
//     search, which on each diagonal keeps the path reaching furthest into
//     the old text and prefers a deletion over an insertion on a tie, never
//     steps past either end, prunes nothing, and follows every run of equal
//     lines as far as it goes. The first path reaching both ends wins.
//   - The patch is a header line with the line counts and the totals, then
//     hunks holding up to 3 kept lines around each change run (two runs at
//     most 6 kept lines apart share a hunk). Inside a change run the
//     deletions are listed before the insertions. A line that ends its text
//     with no newline is written with one, then a "%" line of its own.
//
// How this entry keeps the same answer while spending less time:
//   1. Lines are interned to small integer ids by a two-hash scan that never
//      builds the line strings; a stored representative line is compared
//      code unit by code unit whenever both hashes and the length agree, so
//      id equality is exactly line equality. The search then compares ints
//      instead of strings, and the patch slices only the lines it prints.
//   2. The middle (what prefix/suffix trimming leaves) is usually a long
//      text with small, scattered edits. Lines occurring exactly once in
//      each side pair up; the longest increasing subsequence of those pairs
//      is a chain of anchors, and a maximal run of at least 3 anchors that
//      step together in both texts is kept outright and splits the middle
//      into small gaps. Each gap is solved by an exact replica of the house
//      search (point 3), so every ambiguous corner — swapped neighbours,
//      repeated-line runs, moved blocks — is decided by the house rule
//      itself, inside a gap, never by the anchor shortcut. A moved block's
//      lines pair up at a different offset, but the longest chain cannot
//      take them without dropping the far longer chain of unmoved lines
//      through the region they jumped, so moved blocks stay inside gaps.
//   3. The exact replica runs the house greedy search on flat typed arrays:
//      a distance pass first (frontier only), then a storage pass that
//      records each step's predecessor in triangular arrays, then a
//      backtrack. The forward choice is recomputed with the house formulas
//      (the candidate further into the old text, the deletion on a tie), so
//      the script is the house script, not merely a shortest one.
//   4. If the anchors are too few, or any gap is large, the replica is run
//      on the whole middle instead. Small middles go straight to it too.
//
// Nothing is kept between calls: every run() interns and solves afresh.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

// ---------------------------------------------------------------------------
// Interning: turn a text into line ids plus the offset of each line.
//
// Two 32-bit hashes are walked over the code units of each line (the "\n"
// included when present). A candidate id is accepted only when the second
// hash and the length also match and the stored representative line is code
// unit for code unit the same, so two different lines never share an id and
// two equal lines always do.
// ---------------------------------------------------------------------------

function makeInterner() {
  return {
    byFirstHash: new Map(), // first hash -> array of ids with that hash
    repText: [], // id -> the text its representative line lives in
    repStart: [], // id -> offset of the representative line in that text
    repHash2: [], // id -> second hash of the representative line
    repLen: [], // id -> length of the representative line
  };
}

function sameLine(textA, startA, textB, startB, len) {
  for (let i = 0; i < len; i++) {
    if (textA.charCodeAt(startA + i) !== textB.charCodeAt(startB + i)) return false;
  }
  return true;
}

function internText(it, text) {
  const n = text.length;
  const starts = [];
  const ids = [];
  let start = 0;
  while (start < n) {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    let i = start;
    while (i < n) {
      const ch = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 0x01000193);
      h2 = Math.imul(h2 ^ (ch + 0x9e37), 0x85ebca6b);
      i++;
      if (ch === 10) break;
    }
    const len = i - start;
    let id = -1;
    const bucket = it.byFirstHash.get(h1);
    if (bucket !== undefined) {
      for (let t = 0; t < bucket.length; t++) {
        const cand = bucket[t];
        if (it.repHash2[cand] === h2 && it.repLen[cand] === len &&
            sameLine(it.repText[cand], it.repStart[cand], text, start, len)) {
          id = cand;
          break;
        }
      }
    }
    if (id === -1) {
      id = it.repText.length;
      it.repText.push(text);
      it.repStart.push(start);
      it.repHash2.push(h2);
      it.repLen.push(len);
      if (bucket !== undefined) bucket.push(id);
      else it.byFirstHash.set(h1, [id]);
    }
    starts.push(start);
    ids.push(id);
    start = i;
  }
  return { ids: Int32Array.from(ids), starts: Int32Array.from(starts) };
}

// ---------------------------------------------------------------------------
// The exact replica of the house search on one stretch of lines.
//
// a[ao .. ao+an) and b[bo .. bo+bn) are line ids. The result is a list of
// [kind, count] runs (KEEP / DELETE / INSERT) in order, the house script for
// the stretch. Positions follow the house code: oldPos is the last old line
// consumed (-1 for none) and a diagonal k is oldPos - newPos.
// ---------------------------------------------------------------------------

/** The edit distance alone, frontier only: the house search's d at the end. */
function editDistance(a, ao, an, b, bo, bn) {
  if (an === 0) return bn;
  if (bn === 0) return an;
  const maxD = an + bn;
  const off = maxD + 1;
  const v = new Int32Array(2 * maxD + 3).fill(-2);
  v[off + 1] = 0;
  for (let d = 0; d <= maxD; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) x = v[off + k + 1];
      else x = v[off + k - 1] + 1;
      let y = x - k;
      while (x < an && y < bn && a[ao + x] === b[bo + y]) { x++; y++; }
      v[off + k] = x;
      if (x >= an && y >= bn) return d;
    }
    v[off + d + 1] = -2; // the slot the next round reads as its far edge
  }
  return maxD;
}

/** The house script for one stretch, by storage pass and backtrack. */
function exactScript(a, ao, an, b, bo, bn) {
  if (an === 0) return bn === 0 ? [] : [[INSERT, bn]];
  if (bn === 0) return [[DELETE, an]];
  const D = editDistance(a, ao, an, b, bo, bn);
  // Triangular storage: step (d, k) lives at d*(d+1)/2 + (k+d)/2.
  const size = (D * (D + 1)) / 2 + D + 1;
  const endX = new Int32Array(size).fill(-2); // oldPos after the step's snake
  const editX = new Int32Array(size); // oldPos right after the step's edit
  const prev = new Int32Array(size); // predecessor step's index
  const kind = new Uint8Array(size); // the edit that made the step
  const at = (d, k) => (d * (d + 1)) / 2 + ((k + d) >> 1);

  // Step (0, 0): no edit yet, just the opening snake.
  let x = -1;
  let y = -1;
  while (x + 1 < an && y + 1 < bn && a[ao + x + 1] === b[bo + y + 1]) { x++; y++; }
  endX[0] = x;
  editX[0] = -1;
  let finalStep = -1;
  if (x + 1 >= an && y + 1 >= bn) finalStep = 0;

  for (let d = 1; finalStep < 0 && d <= D; d++) {
    for (let k = -d; k <= d; k += 2) {
      const cur = at(d, k);
      const removeIdx = k > -d ? at(d - 1, k - 1) : -1;
      const addIdx = k < d ? at(d - 1, k + 1) : -1;
      const removeX = removeIdx >= 0 ? endX[removeIdx] : -2;
      const addX = addIdx >= 0 ? endX[addIdx] : -2;
      const canRemove = removeX !== -2 && removeX + 1 < an;
      const canAdd = addX !== -2 && addX - k < bn;
      if (!canRemove && !canAdd) continue; // stays invalid (-2), as the house leaves it undefined
      // The house tie-break: the candidate further into the old text, and
      // the deletion when both reach the same point.
      const byDeletion = canRemove ? removeX + 1 : -2;
      const byInsertion = canAdd ? addX : -2;
      let oldPos;
      if (byDeletion >= byInsertion) {
        oldPos = removeX + 1;
        prev[cur] = removeIdx;
        kind[cur] = DELETE;
      } else {
        oldPos = addX;
        prev[cur] = addIdx;
        kind[cur] = INSERT;
      }
      editX[cur] = oldPos;
      let newPos = oldPos - k;
      while (oldPos + 1 < an && newPos + 1 < bn && a[ao + oldPos + 1] === b[bo + newPos + 1]) {
        oldPos++;
        newPos++;
      }
      endX[cur] = oldPos;
      if (oldPos + 1 >= an && newPos + 1 >= bn) { finalStep = cur; break; }
    }
  }
  if (finalStep < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Backtrack: each step contributes its snake, then its single edit.
  const reversed = [];
  let cur = finalStep;
  for (;;) {
    const snake = endX[cur] - editX[cur];
    if (snake > 0) reversed.push([KEEP, snake]);
    if (cur === 0) break;
    reversed.push([kind[cur], 1]);
    cur = prev[cur];
  }
  reversed.reverse();
  const runs = [];
  for (const [kd, count] of reversed) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kd) last[1] += count;
    else runs.push([kd, count]);
  }
  return runs;
}

// ---------------------------------------------------------------------------
// Anchor segmentation of the middle.
//
// Returns the script for the middle, or null when the anchors are too weak
// and the caller should run the exact replica on the whole middle.
// ---------------------------------------------------------------------------

const ANCHOR_RUN_MIN = 3; // anchors stepping together that may split the middle
const SEGMENT_MAX = 900; // a gap larger than this sends the caller to the replica
const ANCHOR_RUNS_MIN = 4; // fewer split runs than this is not worth trusting

function anchoredScript(a, ao, an, b, bo, bn, idCount) {
  const countA = new Int32Array(idCount);
  const countB = new Int32Array(idCount);
  for (let i = 0; i < an; i++) countA[a[ao + i]]++;
  for (let j = 0; j < bn; j++) countB[b[bo + j]]++;
  const posB = new Int32Array(idCount).fill(-1);
  for (let j = 0; j < bn; j++) {
    const id = b[bo + j];
    if (countB[id] === 1) posB[id] = j;
  }
  // The unique pairs, in old order: [oldIndex, newIndex].
  const pairOld = [];
  const pairNew = [];
  for (let i = 0; i < an; i++) {
    const id = a[ao + i];
    if (countA[id] === 1 && countB[id] === 1) {
      pairOld.push(i);
      pairNew.push(posB[id]);
    }
  }
  const u = pairOld.length;
  if (u < ANCHOR_RUNS_MIN * ANCHOR_RUN_MIN) return null;

  // Longest increasing subsequence of pairNew (patience, with parents).
  const tails = []; // pair indices, by increasing pairNew
  const parent = new Int32Array(u).fill(-1);
  for (let i = 0; i < u; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairNew[tails[mid]] < pairNew[i]) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) parent[i] = tails[lo - 1];
    if (lo === tails.length) tails.push(i);
    else tails[lo] = i;
  }
  const chain = [];
  for (let i = tails[tails.length - 1]; i !== -1; i = parent[i]) chain.push(i);
  chain.reverse();

  // Maximal runs of chain anchors stepping together in both texts.
  const splits = []; // [oldStart, newStart, length]
  let runStart = 0;
  for (let t = 1; t <= chain.length; t++) {
    const continues = t < chain.length &&
      pairOld[chain[t]] === pairOld[chain[t - 1]] + 1 &&
      pairNew[chain[t]] === pairNew[chain[t - 1]] + 1;
    if (!continues) {
      const len = t - runStart;
      if (len >= ANCHOR_RUN_MIN) {
        splits.push([pairOld[chain[runStart]], pairNew[chain[runStart]], len]);
      }
      runStart = t;
    }
  }
  if (splits.length < ANCHOR_RUNS_MIN) return null;

  const runs = [];
  const pushGap = (gao, gan, gbo, gbn) => {
    if (gan + gbn > SEGMENT_MAX) return false;
    if (gan === 0 && gbn === 0) return true;
    for (const r of exactScript(a, ao + gao, gan, b, bo + gbo, gbn)) runs.push(r);
    return true;
  };
  let ca = 0;
  let cb = 0;
  for (const [o, p, len] of splits) {
    if (!pushGap(ca, o - ca, cb, p - cb)) return null;
    runs.push([KEEP, len]);
    ca = o + len;
    cb = p + len;
  }
  if (!pushGap(ca, an - ca, cb, bn - cb)) return null;
  return runs;
}

// ---------------------------------------------------------------------------
// The patch, built from the full run list exactly as the house builds it.
// ---------------------------------------------------------------------------

function lineOf(text, starts, idx) {
  const start = starts[idx];
  const end = idx + 1 < starts.length ? starts[idx + 1] : text.length;
  return text.slice(start, end);
}

function written(op, text, starts, idx) {
  const line = lineOf(text, starts, idx);
  return line.endsWith('\n') ? op + line : `${op}${line}\n%\n`;
}

function buildPatch(oldText, a, newText, b, runs) {
  const n = a.ids.length;
  const m = b.ids.length;
  // The change runs: stretches of deletions and insertions between keeps.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kd, count] of runs) {
    if (kd === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kd === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }
  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prevC = h === undefined ? undefined : h[h.length - 1];
    if (prevC !== undefined && c.o - (prevC.o + prevC.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', oldText, a.starts, at));
      for (let i = 0; i < c.dels; i++) out.push(written('-', oldText, a.starts, c.o + i));
      for (let i = 0; i < c.ins; i++) out.push(written('+', newText, b.starts, c.p + i));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', oldText, a.starts, at));
  }
  return out.join('');
}

// ---------------------------------------------------------------------------
// run(input): the house program's answer for one case.
// ---------------------------------------------------------------------------

export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  if (input.old === input.new) {
    // Identical texts are the header alone. The line count is the number of
    // "\n"s, plus one for a last line with no newline when the text is not
    // empty and does not end in one; string equality and indexOf are native,
    // so this path never interns a line.
    const t = input.old;
    let lines = 0;
    if (t.length > 0) {
      let at = 0;
      while ((at = t.indexOf('\n', at)) !== -1) {
        lines++;
        at++;
      }
      if (!t.endsWith('\n')) lines++;
    }
    return `${FORMAT} old=${lines} new=${lines} hunks=0 deleted=0 inserted=0\n`;
  }
  const it = makeInterner();
  const a = internText(it, input.old);
  const b = internText(it, input.new);
  const n = a.ids.length;
  const m = b.ids.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a.ids[prefix] === b.ids[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a.ids[n - 1 - suffix] === b.ids[m - 1 - suffix]) suffix++;
  const an = n - prefix - suffix;
  const bn = m - prefix - suffix;

  let middle;
  if (an === 0 && bn === 0) middle = [];
  else if (an + bn <= 500) middle = exactScript(a.ids, prefix, an, b.ids, prefix, bn);
  else {
    middle = anchoredScript(a.ids, prefix, an, b.ids, prefix, bn, it.repText.length);
    if (middle === null) middle = exactScript(a.ids, prefix, an, b.ids, prefix, bn);
  }

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  for (const r of middle) runs.push(r);
  if (suffix > 0) runs.push([KEEP, suffix]);
  return buildPatch(input.old, a, input.new, b, runs);
}
