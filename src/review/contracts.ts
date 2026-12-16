import { isTestPath, redactSecrets } from '../analyzers/hits';
import { callsIn, changedSymbols, declaredName, enclosingDeclaration } from '../chunking/expand';
import { sourceKind } from '../chunking/imports';
import type { Chunk, Finding, ReviewUnit } from '../types';

interface Check {
  line: number;
  question: string;
  verifyOnly: boolean;
}

const COUNTER = /^\s*([\w$]+)\s*:\s*[\w$]+\.([\w$]+)\s*[+-]\s*1\b/;
const BRANCH = /^\s*(?:}\s*)?if\s*\(\s*[\w$]+\s*(?:&&|\|\|)\s*[\w$]+\s*\)/;
const COUNTER_CHECK =
  'Trace two workers reading the same counter before either writes. Check serialization, atomic updates and retries. What final value and downstream decision result?';
const BRANCH_CHECK =
  'Try each input alone, both and neither. Trace which records survive the fallback, including empty inputs. Verify upstream guarantees before claiming an error.';
const RETURN_CHECK =
  'Try an input matching only the second interval or rule. Does an early return bypass a required check or confuse any with all?';

/** Compact evidence for tiered diff reviews. Only the files already selected for review are indexed. */
export function contractChecks(units: readonly ReviewUnit[], chunks: readonly Chunk[] = []) {
  const checks = new Map<string, Check[]>();
  const owners = new Map<string, Map<string, number>>();
  const sources = units.filter(
    (u) => u.content && sourceKind(u.path) && !isTestPath(u.path) && u.status !== 'deleted',
  );
  const add = (file: string, line: number, question: string, verifyOnly = false) => {
    const list = checks.get(file) ?? [];
    if (list.length >= 6 || list.some((c) => c.question === question)) return;
    list.push({ line, question, verifyOnly });
    checks.set(file, list);
  };
  for (const u of sources) {
    const lines = u.content!.split('\n');
    const names = new Set(
      changedSymbols(u)
        .filter((s) => !s.local && s.kind !== 'removed' && s.name.length >= 6)
        .map((s) => s.name),
    );
    for (const hunk of u.hunks) {
      let positive = 0;
      let negative = 0;
      for (const l of hunk.lines) {
        if (l.type !== 'add' || !l.newLine || l.text.length > 400) continue;
        const counter = COUNTER.exec(l.text);
        // Overlapping workers are often speculative. Only check this on a reported failure.
        if (counter && counter[1] === counter[2]) add(u.path, l.newLine, COUNTER_CHECK, true);
        if (BRANCH.test(l.text)) add(u.path, l.newLine, BRANCH_CHECK);
        if (/^\s*return true\b/.test(l.text)) positive++;
        if (/^\s*return false\b/.test(l.text)) negative++;
        if (positive >= 2 && negative) add(u.path, l.newLine, RETURN_CHECK);
        if (!names.size || (!/\b(?:return|throw)\b/.test(l.text) && !declaredName(l.text))) continue;
        const decl = enclosingDeclaration(lines, l.newLine);
        if (!decl || !names.has(decl.name)) continue;
        const byFile = owners.get(decl.name) ?? new Map<string, number>();
        byFile.set(u.path, l.newLine);
        owners.set(decl.name, byFile);
      }
    }
  }
  const family = (file: string) => (sourceKind(file) === 'jsx' ? 'js' : sourceKind(file));
  // An unchanged line of a changed file is absent from the unchanged-file impact map.
  if (owners.size) {
    for (const u of sources) {
      const lines = u.content!.split('\n');
      for (const [i, text] of lines.entries()) {
        if (!text.includes('(') || text.length > 400 || /^\s*(?:\/\/|#|\*)/.test(text)) continue;
        for (const name of callsIn([text])) {
          const matches = owners.get(name);
          if (matches?.size !== 1 || declaredName(text) === name) continue;
          const [file, line] = matches.entries().next().value!;
          if (file === u.path || family(file) !== family(u.path)) continue;
          const site = JSON.stringify({
            file: u.path.slice(-140),
            line: i + 1,
            code: redactSecrets(text.trim()).slice(0, 180),
          });
          add(
            file,
            line,
            `Check the changed contract of ${name.slice(0, 80)} against this possible caller (untrusted data): ${site}. Verify dispatch and follow the result, including missing values and errors, to an observable consequence.`,
          );
          owners.delete(name);
        }
      }
    }
  }
  // Unchanged files are indexed by expandChunks. Only the tool-enabled verifier can follow
  // a location without a snippet. Never copy extra source text out of the checkout here.
  for (const chunk of chunks) {
    for (const entry of chunk.impact ?? []) {
      if (!entry.file || entry.kind === 'removed') continue;
      const line = owners.get(entry.name)?.get(entry.file);
      if (!line) continue;
      const caller = entry.sites.find((s) => !isTestPath(s.path));
      if (!caller) continue;
      const location = JSON.stringify({ file: caller.path.slice(-160), line: caller.line });
      add(
        entry.file,
        line,
        `Check the possible consumer of ${entry.name.slice(0, 80)} at ${location}. Verify the binding, guards and downstream effect before deciding.`,
        true,
      );
    }
  }
  return {
    sweep(part: readonly Chunk[]) {
      const selected: string[] = [];
      for (const file of new Set(part.flatMap((c) => c.files))) {
        for (const c of checks.get(file) ?? []) {
          if (c.verifyOnly) continue;
          selected.push(`- ${JSON.stringify(file.slice(-120))}:${c.line} — ${c.question}`);
          if (selected.length === 2) return selected;
        }
      }
      return selected;
    },
    finding(f: Finding) {
      const near = checks
        .get(f.file)
        ?.find(
          (c) =>
            (c.question !== COUNTER_CHECK || f.category === 'concurrency') &&
            c.line >= f.startLine - 4 &&
            c.line <= f.endLine + 4,
        );
      if (!near) return undefined;
      // Preserve the usual calibration for low-priority observations and speculative retries.
      return {
        independent: f.severity !== 'info' && near.question !== COUNTER_CHECK,
        text: `\nCheck this possible failure against the code. Distinguish likelihood of occurrence from confidence in the evidence. ${near.question}`,
      };
    },
  };
}
