import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Config, DEFAULT_CONFIG, DEPTH_PRESETS } from '../src/config/schema';
import { MockProvider } from '../src/providers/mock';
import { ProviderRegistry } from '../src/providers/registry';
import type { AgentResult, AgentTask, Provider } from '../src/providers/types';
import { stagesLabel } from '../src/report/common';
import { runReview } from '../src/review/pipeline';
import { sweepInstructions } from '../src/review/prompts';
import {
  atReportedSpot,
  independentSweepFinding,
  numericGuards,
  SWEEP_SOURCE,
  sweepParts,
} from '../src/review/sweep';
import type { Chunk, Finding, ReportedFinding, ReviewUnit } from '../src/types';
import { silentLogger } from '../src/util/logger';
import { makeRepo, type TempRepo, testConfig } from './helpers';

let repo: TempRepo;

beforeAll(() => {
  repo = makeRepo();
  repo.write({ 'src/a.ts': 'export const a = 1;\n', 'src/b.ts': 'export const b = 2;\n' });
  repo.commit('initial');
  repo.git('checkout', '-q', '-b', 'feature');
  repo.write({
    // the mock reports BUG lines: a.ts has a finding, b.ts none
    'src/a.ts': 'export const a = 1;\nexport const x = a / 0; // BUG(major): division by zero\n',
    'src/b.ts': 'export const b = 2;\nexport const y = b + 1;\n',
  });
  repo.commit('feature');
  repo.git('checkout', '-q', 'main');
});

afterAll(() => repo.cleanup());

const extra = (over: Partial<ReportedFinding>): ReportedFinding => ({
  file: 'src/b.ts',
  startLine: 2,
  endLine: 2,
  severity: 'major',
  category: 'bug',
  title: 'y is computed from the old b',
  description: 'The exported value is computed at import time from a constant that callers expect to change.',
  failurePath: 'b updated → y still holds the old sum → stale value exported',
  confidence: 0.7,
  ...over,
});

/** The mock provider, except that a sweep task (`sweep-*`) gets `more` added to its answer. */
class SweepProvider implements Provider {
  readonly id = 'mock';
  readonly kind = 'mock' as const;
  readonly tasks: AgentTask[] = [];
  private readonly mock = new MockProvider('mock');

  constructor(private readonly more: ReportedFinding[] | Error) {}

  async run(task: AgentTask): Promise<AgentResult> {
    this.tasks.push(task);
    const result = await this.mock.run(task);
    if (!task.label.startsWith('sweep-')) return result;
    if (this.more instanceof Error) throw this.more;
    return {
      ...result,
      submission: { ...result.submission, findings: [...(result.submission.findings ?? []), ...this.more] },
    };
  }

  async dispose(): Promise<void> {}
}

async function review(
  provider: Provider,
  adjust: (c: Config) => void = () => {},
  others: Record<string, Provider> = {},
) {
  const config = testConfig((c) => {
    c.review.selfCritique = false;
    c.review.maxChunkTokens = 60; // one chunk per file
    c.output.formats = [];
    adjust(c);
  });
  const registry = new ProviderRegistry(config, silentLogger);
  const instances = (registry as unknown as { instances: Map<string, Provider> }).instances;
  instances.set('mock', provider);
  for (const [id, p] of Object.entries(others)) instances.set(id, p);
  const outcome = await runReview({
    command: 'review',
    cwd: repo.root,
    base: 'main',
    head: 'feature',
    config,
    logger: silentLogger,
    providers: registry,
    skipPreflight: true,
  });
  return outcome.run!;
}

const sweepOn = (c: Config) => {
  c.review.sweep = true;
};

describe('sweep over the whole change (review.sweep)', () => {
  it('reads every chunk in one call without tools, independently of the chunk reviews', async () => {
    const provider = new SweepProvider([extra({})]);
    const run = await review(provider, sweepOn);
    const sweeps = provider.tasks.filter((t) => t.label.startsWith('sweep-'));
    expect(sweeps).toHaveLength(1);
    const sweep = sweeps[0]!;
    expect(sweep.readTools).toBe(false);
    expect(sweep.maxSteps).toBe(3);
    // the code of every changed file, and nothing of what the chunk reviews found
    expect(sweep.prompt).toContain('## File: src/a.ts');
    expect(sweep.prompt).toContain('## File: src/b.ts');
    expect(sweep.prompt).not.toContain('Already reported');
    expect(sweep.instructions).toContain('An independent verifier checks every finding');

    // the mock repeats "division by zero" at the chunk finding's spot: dropped as a duplicate; the new defect
    // comes from the sweep alone
    const byTitle = new Map(run.findings.map((f) => [f.title, f]));
    expect([...byTitle.keys()].sort()).toEqual(['division by zero', 'y is computed from the old b']);
    expect(byTitle.get('y is computed from the old b')!.source.chunkIds).toEqual([SWEEP_SOURCE]);
    expect(byTitle.get('division by zero')!.source.chunkIds).not.toContain(SWEEP_SOURCE);
    expect(run.sweep).toEqual({ parts: 1, failed: 0, findings: 2, duplicates: 1 });
    // the funnel: 1 chunk finding + 1 new sweep finding reported, nothing lost, no critic in this test
    expect(run.funnel).toEqual({
      reported: 2,
      static: 0,
      validated: 2,
      deduped: 2,
      critiqued: { confirmed: 0, uncertain: 0, rejected: 0, unverified: 2 },
      belowThreshold: 0,
      main: 2,
      advisory: 0,
      notes: 0,
    });
    expect(run.options.sweep).toBe(true);
    expect(stagesLabel(run)).toContain('whole-change sweep (--sweep)');
  });

  it('hands what it found to the critic like any other finding', async () => {
    const provider = new SweepProvider([
      extra({}),
      extra({ startLine: 1, endLine: 1, title: 'A false positive' }),
    ]);
    const run = await review(provider, (c) => {
      sweepOn(c);
      c.review.selfCritique = true;
    });
    // the mock critic rejects titles with "false positive"
    expect(run.findings.map((f) => f.title).sort()).toEqual([
      'division by zero',
      'y is computed from the old b',
    ]);
    const rejected = run.rejected.find((f) => f.title === 'A false positive');
    expect(rejected?.critique?.verdict).toBe('rejected');
    expect(run.funnel).toMatchObject({
      reported: 3,
      critiqued: { confirmed: 2, rejected: 1, unverified: 0 },
      main: 2,
    });
    expect(rejected?.source.chunkIds).toEqual([SWEEP_SOURCE]);
  });

  it('retains and verifies at most one independent overlapping defect only in tiered mode, including on cache hits', async () => {
    const more = [
      extra({ file: 'src/a.ts', category: 'performance', title: 'Expensive calculation', confidence: 0.55 }),
      extra({ file: 'src/a.ts', category: 'resource-leak', title: 'Connection left open', confidence: 0.85 }),
    ];
    const provider = new SweepProvider(more);
    const configure = (c: Config) => {
      sweepOn(c);
      c.review.selfCritique = true;
      c.review.secondOpinion = true;
      c.review.tieredCritique = true;
      c.cache.enabled = true;
    };
    const normal = await review(provider, sweepOn);
    expect(normal.sweep?.duplicates).toBe(3);
    for (const cached of [false, true]) {
      const result = await review(provider, configure);
      expect(result.sweep).toMatchObject({ retainedOverlap: true, duplicates: 2, findings: 3 });
      expect(result.sweep?.cached ?? 0).toBe(Number(cached));
      expect(result.findings).toHaveLength(2);
      expect(result.findings.find((f) => f.title === 'Connection left open')?.critique?.verdict).toBe(
        'confirmed',
      );
    }
  });

  it('leaves the chunk reviews standing when it fails', async () => {
    const run = await review(new SweepProvider(new Error('agent crashed')), sweepOn);
    expect(run.status).toBe('completed');
    expect(run.findings.map((f) => f.title)).toEqual(['division by zero']);
    expect(run.sweep).toEqual({ parts: 1, failed: 1, findings: 0, duplicates: 0 });
    expect(run.warnings.some((w) => w.startsWith('sweep-1 failed (agent crashed)'))).toBe(true);
  });

  it('runs on the sweep role when one is configured, e.g. another vendor', async () => {
    const chunks = new SweepProvider([]);
    const other = new SweepProvider([extra({})]);
    const run = await review(
      chunks,
      (c) => {
        sweepOn(c);
        c.providers.other = { type: 'mock' };
        c.roles.sweep = { provider: 'other', model: 'other-model', reasoning: 'low' };
      },
      { other },
    );
    expect(chunks.tasks.some((t) => t.label.startsWith('sweep-'))).toBe(false);
    const sweeps = other.tasks.filter((t) => t.label.startsWith('sweep-'));
    expect(sweeps).toHaveLength(1);
    expect(sweeps[0]!.reasoning).toBe('low');
    expect(other.tasks.every((t) => t.label.startsWith('sweep-'))).toBe(true);
    expect(run.routing.sweep).toMatchObject({ provider: 'other', model: 'other-model' });
    const found = run.findings.find((f) => f.title === 'y is computed from the old b');
    expect(found?.source.chunkIds).toEqual([SWEEP_SOURCE]);
    // without review.sweep the role is not routed at all
    const off = await review(
      new SweepProvider([]),
      (c) => {
        c.review.sweep = false;
        c.providers.other = { type: 'mock' };
        c.roles.sweep = { provider: 'other' };
      },
      { other: new SweepProvider([]) },
    );
    expect(off.routing.sweep).toBeUndefined();
  });

  it('is on at full depth and off at essential', async () => {
    expect(DEFAULT_CONFIG.review.sweep).toBe(true);
    expect(DEPTH_PRESETS.full.review.sweep).toBe(true);
    expect(DEPTH_PRESETS.essential.review.sweep).toBe(false);
    const provider = new SweepProvider([extra({})]);
    const run = await review(provider, (c) => {
      c.review.sweep = false;
    });
    expect(provider.tasks.some((t) => t.label.startsWith('sweep-'))).toBe(false);
    expect(run.sweep).toBeUndefined();
    expect(run.findings.map((f) => f.title)).toEqual(['division by zero']);
  });
});

describe('sweep started early (review.batch)', () => {
  it('starts next to the chunk reviews and is still charged when the run skips the sweep phase', async () => {
    let sweepStarted = false;
    const provider: Provider = {
      id: 'mock',
      kind: 'mock',
      run: async (task) => {
        if (task.label.startsWith('sweep-')) {
          expect(task.batch).toBe(true);
          sweepStarted = true;
          return new MockProvider('mock').run(task);
        }
        // Started before the chunk reviews; their auth failure stops the run before the sweep phase.
        expect(sweepStarted).toBe(true);
        throw new Error('missing credentials');
      },
      dispose: async () => {},
    };
    const run = await review(provider, (c) => {
      sweepOn(c);
      c.review.batch = true;
    }).catch((err: unknown) => (err as { run?: unknown }).run as Awaited<ReturnType<typeof review>>);
    expect(run.sweep).toBeUndefined();
    expect(run.stages?.sweep?.usage.inputTokens).toBeGreaterThan(0);
  });
});

describe('sweep parts', () => {
  const chunk = (id: string, text: string, pass?: 'local' | 'contracts'): Chunk =>
    ({
      id,
      index: 0,
      files: [`${id}.ts`],
      parts: [{ role: 'review', text }],
      tokens: 0,
      mentions: [],
      ...(pass ? { pass } : {}),
    }) as unknown as Chunk;

  it('reads each chunk once, a focused pass copy included, in parts that fit', () => {
    const big = 'x '.repeat(400);
    const chunks = [chunk('c1', big), chunk('c1-local', big, 'local'), chunk('c2', big), chunk('c3', big)];
    expect(sweepParts(chunks, 1_000_000).map((p) => p.map((c) => c.id))).toEqual([['c1', 'c2', 'c3']]);
    expect(sweepParts(chunks, 500).map((p) => p.map((c) => c.id))).toEqual([['c1'], ['c2'], ['c3']]);
  });

  it('takes a finding at the spot of a reported one, give or take two lines, for the same defect', () => {
    const f = (file: string, startLine: number, endLine: number) => ({ file, startLine, endLine }) as Finding;
    const reported = [f('a.ts', 10, 12)];
    expect(atReportedSpot(f('a.ts', 14, 14), reported)).toBe(true);
    expect(atReportedSpot(f('a.ts', 5, 8), reported)).toBe(true);
    expect(atReportedSpot(f('a.ts', 15, 20), reported)).toBe(false);
    expect(atReportedSpot(f('b.ts', 10, 12), reported)).toBe(false);
  });
});

describe('tiered sweep selection', () => {
  const candidate = (over: Partial<ReportedFinding>) => extra(over) as Finding;
  it('keeps a nearby note from hiding a defect and ignores unsupported claims', () => {
    const note = candidate({ category: 'maintainability' });
    const bug = candidate({ confidence: 0.4 });
    expect(independentSweepFinding([bug], [note])).toBe(bug);
    expect(
      independentSweepFinding(
        [note, candidate({ failurePath: ' ' }), candidate({ severity: 'info' })],
        [note],
      ),
    ).toBeUndefined();
  });

  it('rejects reworded duplicates and distinguishes independent critical failure paths', () => {
    const original = candidate({
      title: 'Dropped writes',
      failurePath: 'Database connection lost during commit',
    });
    const same = candidate({
      title: 'Failed update',
      category: 'error-handling',
      failurePath: original.failurePath,
    });
    const distinct = candidate({
      title: 'Wrong tenant records deleted',
      category: 'data-loss',
      severity: 'critical',
      confidence: 0.91,
      failurePath: 'Empty tenant filter removes every customer row',
    });
    expect(independentSweepFinding([same], [original])).toBeUndefined();
    expect(independentSweepFinding([distinct], [original])).toBe(distinct);
    expect(
      independentSweepFinding([distinct], [{ ...original, failurePath: distinct.failurePath }]),
    ).toBeUndefined();
  });

  it('retains a zero-value bug inside a wider error-handling finding', () => {
    const original = candidate({
      startLine: 10,
      endLine: 19,
      category: 'error-handling',
      title: 'Bad input silently ignored',
      failurePath: 'invalid value causes exception when parsing user input',
    });
    const zero = candidate({
      startLine: 14,
      endLine: 16,
      title: 'Numeric zero is discarded',
      confidence: 0.4,
      failurePath: 'zero value skips parsing and leaves stale output',
    });
    expect(independentSweepFinding([zero], [original])).toBe(zero);
    expect(independentSweepFinding([zero], [{ ...original, category: 'bug' }])).toBeUndefined();
  });

  it('anchors only changed truth tests guarding numeric conversion in the same branch', () => {
    const lines = [
      'if rate:',
      '    try:',
      '        parsed = float(rate)',
      'if limit:',
      '    parsed = int(other)',
      'if price:',
      '    pass',
      'parsed = Decimal(price)',
      'if amount is not None:',
      '    parsed = int(amount)',
      'if units:',
      '    parsed = int(units)',
    ].map((text, i) => ({ text, newLine: i + 1, type: i === 10 ? 'ctx' : 'add' }));
    const unit = { hunks: [{ lines }] } as ReviewUnit;
    const anchors = numericGuards([{ files: ['main.py'] } as Chunk], new Map([['main.py', unit]]));
    expect(anchors).toEqual([1]);
    expect(sweepInstructions('diff', 'full', anchors)).toContain('line(s) 1');
    expect(sweepInstructions('files', 'full', anchors)).toEqual(sweepInstructions('files'));
  });
});
