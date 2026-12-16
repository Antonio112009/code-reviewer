import { chunkTextFor } from '../chunking/chunker';
import { estimateTokens } from '../chunking/tokens';
import type { Chunk, Finding, ReviewUnit } from '../types';
import { titleSimilarity } from './dedupe';

/** `source.chunkIds` of a finding the sweep reported (`review.sweep`): it comes from no chunk. */
export const SWEEP_SOURCE = 'sweep';

/** Lines a sweep finding may be off from a chunk finding and still be at the same spot. */
const LINE_SLACK = 2;

/**
 * The chunks each sweep call reads together: every chunk once (a focused pass's copy of a chunk shows the same
 * code), in order, grouped up to `maxTokens` of code per call — one call for most changes.
 */
export function sweepParts(chunks: readonly Chunk[], maxTokens: number): Chunk[][] {
  const seen = new Set<string>();
  const parts: Chunk[][] = [];
  let current: Chunk[] = [];
  let tokens = 0;
  for (const c of chunks) {
    const base = c.pass ? c.id.slice(0, -(c.pass.length + 1)) : c.id;
    if (seen.has(base)) continue;
    seen.add(base);
    const size = estimateTokens(chunkTextFor(c, 'review'));
    if (current.length && tokens + size > maxTokens) {
      parts.push(current);
      current = [];
      tokens = 0;
    }
    current.push(c);
    tokens += size;
  }
  if (current.length) parts.push(current);
  return parts;
}

function nearby(f: Finding, o: Finding): boolean {
  return o.file === f.file && f.startLine <= o.endLine + LINE_SLACK && o.startLine <= f.endLine + LINE_SLACK;
}

export function atReportedSpot(f: Finding, reported: readonly Finding[]): boolean {
  return reported.some((o) => nearby(f, o));
}

/** Point the sweep at changed Python truth tests that guard conversion of the same value.
 * Use only line numbers in the trusted instruction. Inspect at most four lines of the branch. */
export function numericGuards(chunks: readonly Chunk[], units: ReadonlyMap<string, ReviewUnit>): number[] {
  const anchors = new Set<number>();
  for (const file of new Set(chunks.flatMap((c) => c.files))) {
    if (!file.endsWith('.py')) continue;
    for (const hunk of units.get(file)?.hunks ?? []) {
      const current = hunk.lines.filter((l) => l.type !== 'del');
      for (const [i, line] of current.entries()) {
        if (line.type !== 'add' || !line.newLine) continue;
        const guard = /^(\s*)if\s+([a-zA-Z_]\w*)\s*:/.exec(line.text);
        if (!guard) continue;
        for (const next of current.slice(i + 1, i + 5)) {
          if (!next.text.trim()) continue;
          if (next.text.search(/\S/) <= guard[1]!.length) break;
          const conversion = /\b(?:int|float|Decimal)\(\s*([a-zA-Z_]\w*)\s*\)/.exec(next.text);
          if (conversion?.[1] === guard[2]) {
            anchors.add(line.newLine);
            if (anchors.size === 3) return [...anchors];
            break;
          }
        }
      }
    }
  }
  return [...anchors];
}

/**
 * Allow one extra candidate per tiered review. A note alone cannot explain a defect.
 * Where a defect already exists, require a different location or category and independent evidence.
 * Validation, deduplication and both verification stages still apply.
 */
export function independentSweepFinding(
  overlaps: readonly Finding[],
  reported: readonly Finding[],
): Finding | undefined {
  let best: Finding | undefined;
  for (const f of overlaps) {
    const path = f.failurePath?.trim();
    if (
      f.category === 'maintainability' ||
      f.severity === 'info' ||
      f.confidence < 0.3 ||
      !path ||
      (best && f.confidence <= best.confidence)
    )
      continue;
    const related = reported.some((o) => {
      if (o.category === 'maintainability' || f.file !== o.file) return false;
      // A broad note can overlap two different anchors for one underlying failure.
      const similarity = titleSimilarity(f.title, o.title);
      if (f.title === o.title || similarity >= 0.5) return true;
      if (!nearby(f, o)) return false;
      if (f.category === o.category && f.startLine <= o.endLine && o.startLine <= f.endLine) return true;
      // Titles are short. Failure paths can share identifiers even for independent defects.
      return similarity >= 0.15 || (!!o.failurePath && titleSimilarity(path, o.failurePath) >= 1 / 3);
    });
    if (!related) best = f;
  }
  return best;
}
