import type { Chunk, ReviewUnit, StaticHit } from '../types';

// Use only the owned change. A reference excerpt or model output must not trigger extra calls.
const signals = [
  [
    'access control',
    /\b(?:auth|authentication|authorization|authorize|permissions?|roles?|sessions?|oauth|jwt|acl)\b/i,
  ],
  ['financial operation', /\b(?:payments?|refunds?|charges?|transfers?|billing|invoices?|ledger)\b/i],
  [
    'data mutation',
    /\b(?:migrations?|transactions?|rollback|truncate|unlink|rm\s*sync|delete\s*many|drop\s+table|delete\s+from)\b/i,
  ],
  [
    'concurrency',
    /\b(?:mutex|semaphore|atomic|lock|unlock|goroutine|Promise\.(?:all|race|all\s*settled)|asyncio\.gather)\b/i,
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
  function inspect(text: string) {
    const words = text.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ');
    for (const [label, pattern] of signals)
      if (!reasons.has(label) && pattern.test(words)) reasons.add(label);
  }
  for (const file of chunk.files) {
    const unit = units.get(file);
    if (!unit || /(?:\.(?:mdx?|rst|txt|lock)|(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml))$/i.test(file))
      continue;
    inspect(file);
    if (unit.status === 'file') inspect(unit.content ?? '');
    for (const hunk of unit.hunks) for (const line of hunk.lines) if (line.type !== 'ctx') inspect(line.text);
  }
  return [...reasons];
}
