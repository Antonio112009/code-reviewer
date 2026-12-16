import { isTestPath } from '../analyzers/hits';
import type { Chunk, ReviewUnit, StaticHit } from '../types';

// Use only the owned change. A reference excerpt or model output must not trigger extra calls.
const signals = [
  [
    'access control',
    /\b(?:auth|authentication|authorization|authorize|permissions?|roles?|sessions?|oauth|jwt|acl)\b/i,
  ],
  ['route change', /\b(?:router|app)\.(?:get|put|post|patch|delete)\s*\(/i],
  ['financial operation', /\b(?:payments?|refunds?|charges?|transfers?|billing|invoices?|ledger)\b/i],
  [
    'data mutation',
    /\b(?:migrations?|transactions?|transactional|rollback|truncate|unlink|rm\s*sync|delete\s*many|drop\s+(?:table|column|database)|delete\s+from)\b/i,
  ],
  [
    'concurrency',
    /\b(?:(?:rw)?mutex|semaphore|atomic|r?lock|r?unlock|goroutine|errgroup|wait\s*group|go\s+func|select\s+for\s+update|Promise\.(?:all|race|all\s*settled)|asyncio\.gather)\b/i,
  ],
] as const;

/** Stable labels only. Never copy source lines into the plan or the run record. */
export function riskReasons(
  chunk: Pick<Chunk, 'files' | 'impact'>,
  units: ReadonlyMap<string, ReviewUnit>,
  hints: StaticHit[],
): string[] {
  const reasons = new Set<string>();
  if (hints.some((h) => h.severity === 'critical' || h.severity === 'major'))
    reasons.add('major static hint');
  if (chunk.impact?.some((i) => (i.kind === 'removed' || i.kind === 'signature') && i.sites.length)) {
    reasons.add('changed contract with consumers');
  }
  function inspect(text: string, test = false) {
    const words = text.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ');
    for (const [label, pattern] of signals)
      if ((!test || label === 'concurrency') && !reasons.has(label) && pattern.test(words))
        reasons.add(label);
  }
  for (const file of chunk.files) {
    const unit = units.get(file);
    if (!unit || /(?:\.(?:mdx?|rst|txt|lock)|(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml))$/i.test(file))
      continue;
    // Test code can introduce a real race even if its fixture names only describe sample data.
    const test = isTestPath(file);
    if (!test) inspect(file);
    if (unit.status === 'file') inspect(unit.content ?? '', test);
    for (const hunk of unit.hunks)
      for (const line of hunk.lines)
        if (line.type !== 'ctx' && !/^\s*\/\//.test(line.text)) inspect(line.text, test);
  }
  return [...reasons];
}
