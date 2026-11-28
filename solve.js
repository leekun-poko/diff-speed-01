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
//   2. The middle (what prefix/suffix trimming leaves) is solved by an
//      exact replica of the house greedy search on flat typed arrays: one
//      storage pass records each step's end position and edit kind in a
//      triangular array (positions stored biased, so the record needs no
//      fill pass), then a backtrack derives each step's predecessor from
//      its recorded kind. Every forward choice is made with the house
//      formulas (the candidate further into the old text, the deletion
//      on a tie), so the script is the house script, not merely a
//      shortest one.
//   3. When the edit distance is so large that the triangular record
//      would exhaust memory, the same search is replayed window by window
//      from frontier snapshots instead (the next level depends only on
//      the current level's row), which keeps the record bounded and makes
//      the same choices.
//
// An anchor-segmented shortcut (unique-line pairs, an LIS chain, gaps
// solved exactly) used to split the middle; adversarial testing with
// moved blocks competing against the main line showed it could keep a
// chain the house search would not — in one case at exactly the same
// edit count as the house script, so no distance verification could
// have caught it — so it was removed and the replica stands alone.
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
  const off = an + bn + 1;
  const v = new Int32Array(2 * (an + bn) + 3).fill(-2);
  // Snake memo, per diagonal: the furthest old position a single snake on
  // that diagonal has verified, and the position that snake started from.
  // A later snake on the same diagonal whose start lies inside the verified
  // stretch may jump straight to its end instead of re-walking it; the
  // frontier values are unchanged, only the re-walking is saved.
  const reach = new Int32Array(2 * (an + bn) + 3).fill(-1);
  const reachFrom = new Int32Array(2 * (an + bn) + 3);
  v[off + 1] = 0;
  for (let d = 0; d <= maxD; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) x = v[off + k + 1];
      else x = v[off + k - 1] + 1;
      const start = x;
      const r = reach[off + k];
      const rf = reachFrom[off + k];
      // Jump only over a stretch one earlier snake verified end to end:
      // the recorded interval [rf, r] was walked by that snake, and this
      // snake's own walk then covers everything past r, so the union the
      // next snake may trust is [rf, x] after a jump and [start, x]
      // after a plain walk.
      const jumped = rf <= x && x <= r;
      if (jumped) x = r;
      let y = x - k;
      while (x < an && y < bn && a[ao + x] === b[bo + y]) { x++; y++; }
      if (x > r) { reach[off + k] = x; reachFrom[off + k] = jumped ? rf : start; }
      v[off + k] = x;
      if (x >= an && y >= bn) return d;
    }
    v[off + d + 1] = -2; // the slot the next round reads as its far edge
  }
  return maxD;
}

/**
 * The house script for one stretch. The storage pass records the search
 * directly, sized for the largest distance the record may hold; it finds
 * the final step itself, so no separate distance pass runs first. When
 * the distance outgrows the record, the same search is replayed window
 * by window from frontier snapshots (checkpointScript), so a stretch
 * with a very large edit distance cannot exhaust memory the way a full
 * triangular record would. Both paths make the same choices.
 */
const STORAGE_CAP = 24_000_000; // steps held by the full record
const STORAGE_D_MAX = 6927; // the largest d whose triangle fits the cap

function exactScript(a, ao, an, b, bo, bn) {
  if (an === 0) return bn === 0 ? [] : [[INSERT, bn]];
  if (bn === 0) return [[DELETE, an]];
  const dTry = Math.min(an + bn, STORAGE_D_MAX);
  const size = (dTry * (dTry + 1)) / 2 + dTry + 1;
  const runs = storageScript(a, ao, an, b, bo, bn, dTry, size);
  if (runs !== null) return runs;
  const D = editDistance(a, ao, an, b, bo, bn);
  return checkpointScript(a, ao, an, b, bo, bn, D);
}

/**
 * The house script for one stretch, by storage pass and backtrack, or
 * null when no step reaches both ends within maxD levels (the caller
 * then knows the distance is larger and switches to the checkpointed
 * replay). Only each step's end position and edit kind are recorded;
 * the backtrack derives the predecessor and the post-edit position
 * from the kind.
 *
 * Positions are stored biased by 2, so the array's zero fill reads
 * back as the invalid position -2 and no explicit fill pass is needed
 * over what may be a very large record.
 */
function storageScript(a, ao, an, b, bo, bn, maxD, size) {
  // Triangular storage: step (d, k) lives at d*(d+1)/2 + (k+d)/2.
  const endX = new Int32Array(size); // oldPos after the step's snake, biased +2
  const kind = new Uint8Array(size); // the edit that made the step

  // Step (0, 0): no edit yet, just the opening snake.
  let x = -1;
  let y = -1;
  while (x + 1 < an && y + 1 < bn && a[ao + x + 1] === b[bo + y + 1]) { x++; y++; }
  endX[0] = x + 2;
  let finalStep = -1;
  let finalD = 0;
  if (x + 1 >= an && y + 1 >= bn) finalStep = 0;

  let prevBase = 0; // triangular index of step (d-1, -(d-1))
  for (let d = 1; finalStep < 0 && d <= maxD; d++) {
    const base = (d * (d + 1)) / 2; // triangular index of step (d, -d)
    for (let j = 0; j <= d; j++) {
      const k = 2 * j - d;
      const cur = base + j;
      const removeX = j > 0 ? endX[prevBase + j - 1] - 2 : -2;
      const addX = j < d ? endX[prevBase + j] - 2 : -2;
      const canRemove = removeX !== -2 && removeX + 1 < an;
      const canAdd = addX !== -2 && addX - k < bn;
      if (!canRemove && !canAdd) continue; // stays invalid (-2), as the house leaves it undefined
      // The house tie-break: the candidate further into the old text, and
      // the deletion when both reach the same point.
      const byDeletion = canRemove ? removeX + 1 : -2;
      const byInsertion = canAdd ? addX : -2;
      let oldPos;
      let kd;
      if (byDeletion >= byInsertion) { oldPos = removeX + 1; kd = DELETE; }
      else { oldPos = addX; kd = INSERT; }
      kind[cur] = kd;
      let newPos = oldPos - k;
      while (oldPos + 1 < an && newPos + 1 < bn && a[ao + oldPos + 1] === b[bo + newPos + 1]) {
        oldPos++;
        newPos++;
      }
      endX[cur] = oldPos + 2;
      if (oldPos + 1 >= an && newPos + 1 >= bn) { finalStep = cur; finalD = d; break; }
    }
    prevBase = base;
  }
  if (finalStep < 0) return null;

  // Backtrack: each step contributes its snake, then its single edit.
  const reversed = [];
  let cur = finalStep;
  let d = finalD;
  for (;;) {
    if (d === 0) {
      const snake = endX[cur] - 1;
      if (snake > 0) reversed.push([KEEP, snake]);
      break;
    }
    const base = (d * (d + 1)) / 2;
    const k = 2 * (cur - base) - d;
    const kd = kind[cur];
    const pk = kd === DELETE ? k - 1 : k + 1;
    const pBase = ((d - 1) * d) / 2;
    const prevIdx = pBase + ((pk + d - 1) >> 1);
    const prevEnd = endX[prevIdx] - 2;
    const editX = kd === DELETE ? prevEnd + 1 : prevEnd;
    const snake = endX[cur] - 2 - editX;
    if (snake > 0) reversed.push([KEEP, snake]);
    reversed.push([kd, 1]);
    cur = prevIdx;
    d--;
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

/**
 * The same script as storageScript, for a stretch whose edit distance is
 * too large to record whole. The search's next level depends only on the
 * current level's endX row, so a forward pass keeps just the frontier row
 * of every W-th level; the backtrack then replays each window from its
 * snapshot, recording only that window, and walks back through it. Every
 * choice (candidate validity, the house tie-break, the first step that
 * reaches the end) is recomputed exactly as the storage pass makes it.
 */
function checkpointScript(a, ao, an, b, bo, bn, D) {
  const W = Math.max(1, Math.floor(16_000_000 / (D + 1)));
  // One level of the search from the previous level's endX row.
  const stepLevel = (prevRow, d, record) => {
    const row = new Int32Array(d + 1).fill(-2);
    const kinds = record ? new Uint8Array(d + 1) : null;
    let reachK = null;
    for (let k = -d; k <= d; k += 2) {
      const j = (k + d) >> 1;
      const removeX = j > 0 ? prevRow[j - 1] : -2;
      const addX = j < d ? prevRow[j] : -2;
      const canRemove = removeX !== -2 && removeX + 1 < an;
      const canAdd = addX !== -2 && addX - k < bn;
      if (!canRemove && !canAdd) continue;
      const byDeletion = canRemove ? removeX + 1 : -2;
      const byInsertion = canAdd ? addX : -2;
      let oldPos;
      let kd;
      if (byDeletion >= byInsertion) { oldPos = removeX + 1; kd = DELETE; }
      else { oldPos = addX; kd = INSERT; }
      let newPos = oldPos - k;
      while (oldPos + 1 < an && newPos + 1 < bn && a[ao + oldPos + 1] === b[bo + newPos + 1]) {
        oldPos++;
        newPos++;
      }
      row[j] = oldPos;
      if (record) kinds[j] = kd;
      if (oldPos + 1 >= an && newPos + 1 >= bn) { reachK = k; break; }
    }
    return { row, kinds, reachK };
  };

  // Forward pass: snapshots at levels 0, W, 2W, ...
  let x = -1;
  let y = -1;
  while (x + 1 < an && y + 1 < bn && a[ao + x + 1] === b[bo + y + 1]) { x++; y++; }
  const opening = x;
  const snaps = [new Int32Array([x])];
  let prevRow = snaps[0];
  let finalK = 0;
  for (let d = 1; d <= D; d++) {
    const { row, reachK } = stepLevel(prevRow, d, false);
    if (d % W === 0) snaps.push(row);
    prevRow = row;
    if (d === D) {
      if (reachK === null) throw new Error('makefun-diff: the search ended without reaching both ends');
      finalK = reachK;
    }
  }

  // Backtrack, one window at a time from the top.
  const reversed = [];
  let curD = D;
  let curK = finalK;
  while (curD > 0) {
    const d0 = Math.floor((curD - 1) / W) * W;
    const rows = [snaps[d0 / W]];
    const kinds = [null];
    for (let d = d0 + 1; d <= curD; d++) {
      const { row, kinds: kd } = stepLevel(rows[d - d0 - 1], d, true);
      rows.push(row);
      kinds.push(kd);
    }
    while (curD > d0) {
      const l = curD - d0;
      const j = (curK + curD) >> 1;
      const endX = rows[l][j];
      const kd = kinds[l][j];
      const prevK = kd === DELETE ? curK - 1 : curK + 1;
      const prevEndX = rows[l - 1][(prevK + curD - 1) >> 1];
      const editX = kd === DELETE ? prevEndX + 1 : prevEndX;
      const snake = endX - editX;
      if (snake > 0) reversed.push([KEEP, snake]);
      reversed.push([kd, 1]);
      curK = prevK;
      curD--;
    }
  }
  if (opening + 1 > 0) reversed.push([KEEP, opening + 1]);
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

  // The whole middle goes to the exact replica of the house search. An
  // anchor-segmented shortcut used to sit here; adversarial testing showed
  // it could keep a chain the house search would not, and no verification
  // short of the full search caught every case, so the replica stands
  // alone. Its speed comes from the flat typed arrays, the frontier-only
  // distance pass with memoized snakes, and the checkpointed record.
  const middle = an === 0 && bn === 0 ? [] : exactScript(a.ids, prefix, an, b.ids, prefix, bn);

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  for (const r of middle) runs.push(r);
  if (suffix > 0) runs.push([KEEP, suffix]);
  return buildPatch(input.old, a, input.new, b, runs);
}
