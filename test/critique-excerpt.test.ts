import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseUnifiedDiff } from '../src/git/diff-parser';
import { MockProvider } from '../src/providers/mock';
import { ProviderRegistry } from '../src/providers/registry';
import type { AgentResult, AgentTask, Provider } from '../src/providers/types';
import { escalationLabel } from '../src/report/common';
import { critiqueFindings, rejectionCandidates } from '../src/review/critique';
import { runReview } from '../src/review/pipeline';
import type { Finding } from '../src/types';
import { silentLogger } from '../src/util/logger';
import { makeRepo, type TempRepo, testConfig } from './helpers';

let repo: TempRepo;

beforeAll(() => {
  repo = makeRepo();
  repo.write({ 'src/a.ts': 'export const a = 1;\nexport const b = 2;\n' });
  repo.commit('initial');
  repo.git('checkout', '-q', '-b', 'feature');
  repo.write({
    'src/a.ts':
      'export const a = 1;\nexport const b = 2;\nexport const x = a / 0; // BUG(major): division by zero\n',
  });
  repo.commit('feature');
  repo.git('checkout', '-q', 'main');
});

afterAll(() => repo.cleanup());

/** The mock provider, recording every task. */
class Recording implements Provider {
  readonly id = 'mock';
  readonly kind = 'mock' as const;
  readonly tasks: AgentTask[] = [];
  private readonly mock = new MockProvider('mock');
  async run(task: AgentTask): Promise<AgentResult> {
    this.tasks.push(task);
    return this.mock.run(task);
  }
  async dispose(): Promise<void> {}
}

async function critiquePromptOf(command: 'review' | 'files'): Promise<string> {
  const config = testConfig((c) => {
    c.output.formats = [];
  });
  const provider = new Recording();
  const registry = new ProviderRegistry(config, silentLogger);
  (registry as unknown as { instances: Map<string, Provider> }).instances.set('mock', provider);
  await runReview({
    command,
    cwd: repo.root,
    ...(command === 'review' ? { base: 'main', head: 'feature' } : { paths: ['src/a.ts'] }),
    config,
    logger: silentLogger,
    providers: registry,
    skipPreflight: true,
  });
  if (command === 'files') repo.git('checkout', '-q', 'main');
  return provider.tasks.find((t) => t.kind === 'verdicts')?.prompt ?? '';
}

describe('critique excerpts', () => {
  it('mark the lines the change added, so the critic can tell a pre-existing problem', async () => {
    const prompt = await critiquePromptOf('review');
    expect(prompt).toContain('"+" the lines this change added or modified');
    expect(prompt).toMatch(/^3 \+> export const x = a \/ 0;/m);
    expect(prompt).toMatch(/^2 {4}export const b = 2;/m);
  });

  it('have no change marks when whole files are reviewed', async () => {
    repo.git('checkout', '-q', 'feature');
    const prompt = await critiquePromptOf('files');
    expect(prompt).toContain('(">" marks the reported lines)');
    expect(prompt).toMatch(/^3 > export const x = a \/ 0;/m);
  });
});

describe('critic verdicts', () => {
  it('apply a corrected title and keep the original in the critique', async () => {
    const { critiqueFindings } = await import('../src/review/critique');
    const finding = {
      id: 'f1',
      file: 'src/a.ts',
      startLine: 3,
      endLine: 3,
      severity: 'major',
      category: 'bug',
      title: 'Parse failure silently drops the settings update',
      description: 'A parse error skips the write.',
      confidence: 0.8,
      skills: [],
      source: { chunkIds: ['c1'], provider: 'mock' },
    } as never;
    const scripted: Provider = {
      id: 'mock',
      kind: 'mock',
      async run(task: AgentTask): Promise<AgentResult> {
        expect(task.kind).toBe('verdicts');
        return {
          submission: {
            calls: 1,
            verdicts: [
              {
                id: 'f1',
                verdict: 'confirmed',
                confidence: 0.7,
                reason: 'Not silent (the error is logged), but the update is dropped.',
                severity: 'minor',
                title: 'Parse failure drops the settings update',
              },
            ],
          },
          text: '',
          toolCalls: 0,
          warnings: [],
        };
      },
      async dispose() {},
    };
    const out = await critiqueFindings([finding], {
      provider: scripted,
      reasoning: 'high',
      mode: 'diff',
      depth: 'full',
      root: repo.root,
      git: false,
      readTools: false,
      maxSteps: 5,
      timeoutMs: 10_000,
      concurrency: 1,
      batchTokenBudget: 10_000,
    });
    expect(out.kept).toHaveLength(1);
    expect(out.kept[0]).toMatchObject({
      title: 'Parse failure drops the settings update',
      severity: 'minor',
      confidence: 0.7,
      critique: {
        verdict: 'confirmed',
        originalTitle: 'Parse failure silently drops the settings update',
        originalSeverity: 'major',
      },
    });
  });
});

describe('second opinion', () => {
  const finding = (id: string, line: number) =>
    ({
      id,
      file: 'src/a.ts',
      startLine: line,
      endLine: line,
      severity: 'major',
      category: 'bug',
      title: `Finding ${id}`,
      description: 'A description long enough.',
      confidence: 0.8,
      skills: [],
      source: { chunkIds: ['c1'], provider: 'mock' },
    }) as never;
  const verdict = (id: string, v: 'confirmed' | 'rejected', confidence: number) => ({
    id,
    verdict: v,
    confidence,
    reason: `${v} ${id}`,
  });
  const options = (provider: Provider) => ({
    provider,
    reasoning: 'high' as const,
    mode: 'diff' as const,
    depth: 'full' as const,
    root: repo.root,
    git: false,
    readTools: false,
    maxSteps: 5,
    timeoutMs: 10_000,
    concurrency: 1,
    batchTokenBudget: 10_000,
    secondOpinion: { min: 0.5, max: 0.75 },
  });
  const scripted = (second: (task: AgentTask) => AgentResult | Error) => {
    const tasks: AgentTask[] = [];
    const provider: Provider = {
      id: 'mock',
      kind: 'mock',
      async run(task: AgentTask): Promise<AgentResult> {
        tasks.push(task);
        if (task.label.startsWith('second-opinion')) {
          const out = second(task);
          if (out instanceof Error) throw out;
          return out;
        }
        return {
          submission: {
            calls: 1,
            verdicts: [
              verdict('f1', 'confirmed', 0.65),
              verdict('f2', 'confirmed', 0.9),
              verdict('f3', 'confirmed', 0.6),
            ],
          },
          text: '',
          toolCalls: 0,
          warnings: [],
        };
      },
      async dispose() {},
    };
    return { provider, tasks };
  };

  it('rechecks a major downgrade outside the normal confidence band in adaptive mode', async () => {
    const { critiqueFindings } = await import('../src/review/critique');
    const { provider, tasks } = scripted(() => ({
      submission: { calls: 1, verdicts: [{ ...verdict('f2', 'confirmed', 0.95), severity: 'major' }] },
      text: '',
      toolCalls: 0,
      warnings: [],
    }));
    const run = provider.run.bind(provider);
    provider.run = async (task) =>
      task.label.startsWith('second-opinion')
        ? run(task)
        : {
            submission: { calls: 1, verdicts: [{ ...verdict('f2', 'confirmed', 0.9), severity: 'minor' }] },
            text: '',
            toolCalls: 0,
            warnings: [],
          };
    const opts = options(provider);
    const out = await critiqueFindings([finding('f2', 2)], {
      ...opts,
      secondOpinion: { ...opts.secondOpinion, recheckDowngrades: true },
    });
    expect(out.secondOpinions).toBe(1);
    expect(tasks[0]?.prompt).toMatch(/"reviewerSeverity":\s*"major"/);
    expect(out.kept[0]?.severity).toBe('major');
  });

  it('rechecks a low-confidence major finding in adaptive mode before filtering', async () => {
    const { critiqueFindings } = await import('../src/review/critique');
    const { provider } = scripted(() => ({
      submission: { calls: 1, verdicts: [verdict('f2', 'confirmed', 0.95)] },
      text: '',
      toolCalls: 0,
      warnings: [],
    }));
    const run = provider.run.bind(provider);
    provider.run = async (task) =>
      task.label.startsWith('second-opinion')
        ? run(task)
        : {
            submission: { calls: 1, verdicts: [verdict('f2', 'confirmed', 0.4)] },
            text: '',
            toolCalls: 0,
            warnings: [],
          };
    const opts = options(provider);
    const out = await critiqueFindings([finding('f2', 2)], {
      ...opts,
      secondOpinion: { ...opts.secondOpinion, recheckDowngrades: true },
    });
    expect(out.kept[0]?.confidence).toBe(0.95);
  });

  it('checks at most two rejections in reviewer severity order and skips prior second opinions', () => {
    const rejected = (id: string, severity: Finding['severity'], confidence: number): Finding => ({
      ...(finding(id, 1) as Finding),
      severity: 'minor',
      failurePath: 'a missing delegate returns null to a caller expecting a count',
      critique: {
        verdict: 'rejected',
        reason: 'not reachable',
        confidence: 0.1,
        originalSeverity: severity,
        originalConfidence: confidence,
      },
    });
    const contract = rejected('contract', 'minor', 0.35);
    const major = rejected('major', 'major', 0.55);
    const critical = rejected('critical', 'critical', 0.3);
    const prior = rejected('prior', 'critical', 0.9);
    prior.critique!.firstOpinion = { verdict: 'confirmed', confidence: 0.6, reason: 'first' };
    expect(rejectionCandidates([contract, prior, major, critical])).toEqual([critical, major]);
    expect(
      rejectionCandidates([
        contract,
        { ...contract, failurePath: undefined },
        { ...critical, nonRejectable: true },
        { ...critical, category: 'maintainability' },
        { ...contract, severity: 'info', critique: { ...contract.critique!, originalSeverity: 'info' } },
      ]),
    ).toEqual([contract]);
  });

  it.each(['off', 'confirmed', 'weak', 'info', 'uncertain', 'missing', 'failed', 'rejected'])(
    'checks rejected contracts independently (%s)',
    async (mode) => {
      const tasks: AgentTask[] = [];
      const provider: Provider = {
        id: 'mock',
        kind: 'mock',
        async dispose() {},
        async run(task) {
          tasks.push(task);
          const first = tasks.length === 1;
          if (!first && mode === 'failed') throw new Error('test failure');
          const v = first
            ? { ...verdict('f1', 'rejected', 0.9), title: 'Title from first critic', reason: 'FIRST REASON' }
            : {
                ...verdict(
                  'f1',
                  mode === 'rejected' ? 'rejected' : 'confirmed',
                  mode === 'weak' ? 0.49 : 0.5,
                ),
                ...(mode === 'uncertain' ? { verdict: 'uncertain' as const } : {}),
                ...(mode === 'info' ? { severity: 'info' as const } : {}),
              };
          return {
            submission: { calls: 1, verdicts: !first && mode === 'missing' ? [] : [v] },
            text: '',
            toolCalls: 0,
            warnings: [],
          };
        },
      };
      const opts = options(provider);
      const candidate: Finding = {
        ...(finding('f1', 1) as Finding),
        severity: 'minor',
        title: 'Getter returns null',
        confidence: 0.35,
        failurePath: 'getter → caller assumes a value',
      };
      const changes = new Map(
        parseUnifiedDiff(
          [
            'diff --git a/src/a.ts b/src/a.ts',
            '@@ -1 +1 @@',
            '-return previousCount;',
            '+return null;',
            '@@ -99 +99 @@',
            '-unrelated edit',
            '+unrelated new line',
          ].join('\n'),
        ).map((file) => [file.path, file]),
      );
      const out = await critiqueFindings([candidate], {
        ...opts,
        secondOpinion: {
          ...opts.secondOpinion,
          escalation: { provider, reasoning: opts.reasoning },
          recheckRejected: mode === 'off' ? undefined : { changes },
        },
      });
      expect(tasks).toHaveLength(mode === 'off' ? 1 : 2);
      if (mode !== 'off') {
        expect(out.escalationResults).toEqual({
          cached: 0,
          missing: mode === 'failed' || mode === 'missing' ? 1 : 0,
        });
        expect(tasks[1]?.prompt).toContain('Getter returns null');
        expect(tasks[1]?.prompt).not.toMatch(/FIRST REASON|Title from first critic|firstVerdict/);
        expect(tasks[1]?.instructions).toContain('interface documentation');
        expect(tasks[1]?.prompt).toContain('-return previousCount;\n+return null;');
        expect(tasks[1]?.prompt).not.toContain('unrelated edit');
        expect(tasks[0]?.prompt).not.toContain('previousCount');
      }
      if (mode === 'confirmed') {
        expect(out.kept).toHaveLength(1);
        expect(out.rejected).toEqual([]);
        expect(out.kept[0]?.droppedReason).toBeUndefined();
        expect(out.kept[0]?.critique?.firstOpinion?.verdict).toBe('rejected');
      } else {
        expect(out.kept).toEqual([]);
        expect(out.rejected).toHaveLength(1);
        expect(out.rejected[0]?.critique?.reason).toBe('FIRST REASON');
      }
    },
  );

  it('asks a second verifier about borderline findings only; its verdict replaces the first', async () => {
    const { critiqueFindings } = await import('../src/review/critique');
    const { provider, tasks } = scripted(() => ({
      submission: { calls: 1, verdicts: [verdict('f1', 'rejected', 0.2), verdict('f3', 'confirmed', 0.85)] },
      text: '',
      toolCalls: 0,
      warnings: [],
    }));
    const out = await critiqueFindings(
      [finding('f1', 1), finding('f2', 2), finding('f3', 3)],
      options(provider),
    );
    const second = tasks.filter((t) => t.label.startsWith('second-opinion'));
    expect(second).toHaveLength(1);
    expect(second[0]!.instructions).toContain('## Second opinion');
    expect(second[0]!.prompt).toContain('"firstVerdict"');
    expect(second[0]!.prompt).toContain('Finding f1');
    expect(second[0]!.prompt).not.toContain('Finding f2'); // 0.9: not borderline
    expect(out.secondOpinions).toBe(2);
    expect(out.kept.map((f) => [f.id, f.confidence])).toEqual([
      ['f2', 0.9],
      ['f3', 0.85],
    ]);
    expect(out.kept[1]!.critique).toMatchObject({
      verdict: 'confirmed',
      originalConfidence: 0.8, // the reviewer's, not the first verifier's
      firstOpinion: { verdict: 'confirmed', confidence: 0.6, reason: 'confirmed f3' },
    });
    expect(out.kept[0]!.critique?.firstOpinion).toBeUndefined();
    expect(out.rejected.map((f) => [f.id, f.droppedReason, f.critique?.firstOpinion?.confidence])).toEqual([
      ['f1', 'critique', 0.65],
    ]);
  });

  it('keeps the first verdicts when the second verifier fails', async () => {
    const { critiqueFindings } = await import('../src/review/critique');
    const { provider } = scripted(() => new Error('agent crashed'));
    const out = await critiqueFindings(
      [finding('f1', 1), finding('f2', 2), finding('f3', 3)],
      options(provider),
    );
    expect(out.kept.map((f) => [f.id, f.confidence])).toEqual([
      ['f1', 0.65],
      ['f2', 0.9],
      ['f3', 0.6],
    ]);
    expect(out.rejected).toEqual([]);
    expect(out.warnings.join(' ')).toContain('second-opinion batch 1 failed');
  });

  it('covers the confidence range around the bar of the main report', async () => {
    const { secondOpinionRange } = await import('../src/review/pipeline');
    const round = (r: { min: number; max: number }) => [r.min.toFixed(2), r.max.toFixed(2)];
    expect(round(secondOpinionRange({ minConfidence: 0.3, advisoryConfidence: 0.6 }))).toEqual([
      '0.50',
      '0.75',
    ]);
    expect(round(secondOpinionRange({ minConfidence: 0.7, advisoryConfidence: 0 }))).toEqual([
      '0.60',
      '0.85',
    ]);
  });
});

describe('callee definitions in critic excerpts', () => {
  let calls: TempRepo;
  beforeAll(() => {
    calls = makeRepo();
    calls.write({
      'src/handler.ts':
        'export function handle(x: number) {\n  try {\n    return 1 / x;\n  } catch {\n    return 0;\n  }\n}\n',
      'src/handler.test.ts': 'function handle() {\n  return 1;\n}\n',
      'src/a.ts':
        "import { handle } from './handler';\nexport const raw = JSON.parse('1');\nexport const x = handle(raw);\n",
    });
    calls.commit('initial');
  });
  afterAll(() => calls.cleanup());

  const promptFor = async (git: boolean) => {
    const { critiqueFindings } = await import('../src/review/critique');
    let prompt = '';
    const provider: Provider = {
      id: 'mock',
      kind: 'mock',
      async run(task: AgentTask): Promise<AgentResult> {
        prompt = task.prompt;
        return { submission: { calls: 1, verdicts: [] }, text: '', toolCalls: 0, warnings: [] };
      },
      async dispose() {},
    };
    const finding = {
      id: 'f1',
      file: 'src/a.ts',
      startLine: 2,
      endLine: 3,
      severity: 'major',
      category: 'bug',
      title: 'handle() failure is not handled',
      description: 'A description long enough.',
      confidence: 0.8,
      skills: [],
      source: { chunkIds: ['c1'], provider: 'mock' },
    } as never;
    await critiqueFindings([finding], {
      provider,
      reasoning: 'high',
      mode: 'diff',
      depth: 'full',
      root: calls.root,
      git,
      readTools: false,
      maxSteps: 5,
      timeoutMs: 10_000,
      concurrency: 1,
      batchTokenBudget: 10_000,
    });
    return prompt;
  };

  it('list where the calls on the reported lines are implemented, product code before tests', async () => {
    const prompt = await promptFor(true);
    expect(prompt).toContain('Defined elsewhere, called on the reported lines of f1');
    expect(prompt).toContain('- handle: src/handler.ts:1  export function handle(x: number) {');
    // the test double is left out while product code defines the name; library calls have no definition
    expect(prompt).not.toContain('handler.test.ts');
    expect(prompt).not.toMatch(/^- parse:/m);
  });

  it('are left out outside a git work tree', async () => {
    expect(await promptFor(false)).not.toContain('Defined elsewhere');
  });
});

describe('isTestFile', () => {
  it('tells test code from product code by its path', async () => {
    const { isTestFile } = await import('../src/review/critique');
    for (const file of [
      'src/handler.test.ts',
      'pkg/http/router_test.go',
      'app/src/test/java/com/acme/OrderService.java',
      'core/OrderServiceTest.java',
      'core/OrderServiceIT.java',
      'pkg/test_utils.py',
      'web/__mocks__/api.ts',
      'spec/models/user_spec.rb',
    ]) {
      expect(isTestFile(file), file).toBe(true);
    }
    for (const file of [
      'src/handler.ts',
      'core/Latest.java',
      'src/contest.ts',
      'pkg/attestation.go',
      'app/Unit.cs',
    ]) {
      expect(isTestFile(file), file).toBe(false);
    }
  });
});

it('keeps a recovered borderline finding advisory and caches its verdict separately', async () => {
  const config = testConfig((c) => {
    c.cache.enabled = true;
    c.review.advisoryConfidence = 0.6;
    c.output.formats = [];
  });
  const provider = new Recording();
  const run = provider.run.bind(provider);
  provider.run = async (task) => {
    const result = await run(task);
    for (const v of result.submission?.verdicts ?? []) {
      if (task.label.startsWith('critique-')) v.verdict = 'rejected';
      else v.confidence = 0.5;
    }
    return result;
  };
  const registry = new ProviderRegistry(config, silentLogger);
  (registry as unknown as { instances: Map<string, Provider> }).instances.set('mock', provider);
  const review = async (recheckRejections: boolean) => {
    config.review.recheckRejections = recheckRejections;
    return (
      await runReview({
        command: 'review',
        cwd: repo.root,
        base: 'main',
        head: 'feature',
        config,
        logger: silentLogger,
        providers: registry,
        skipPreflight: true,
      })
    ).run!;
  };
  expect((await review(false)).rejected).toHaveLength(1);
  for (const [cached, result] of [await review(true), await review(true)].entries()) {
    expect(result.funnel?.rejectionChecks).toEqual({ selected: 1, restored: 1, cached });
    expect(result.options.recheckRejections).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.rejected).toEqual([]);
    expect(result.advisory).toHaveLength(1);
    expect(result.advisory?.[0]?.critique?.firstOpinion?.verdict).toBe('rejected');
  }
  const retries = provider.tasks.filter((t) => t.label.startsWith('recheck-rejections'));
  expect(retries).toHaveLength(1);
  expect(retries[0]?.prompt).toContain('+export const x = a / 0');
  expect((await review(false)).rejected).toHaveLength(1);
});

it('routes initial checks and notes to the review model, separating cache entries by model', async () => {
  const config = testConfig((c) => {
    c.pricing = { mock: { request: 1 } };
    c.roles.review = { provider: 'mock', model: 'fast', reasoning: 'medium' };
    c.roles.critique = { provider: 'mock', model: 'strong', reasoning: 'high' };
    c.review.secondOpinion = true;
    c.review.notes = true;
    c.cache.enabled = true;
    c.output.formats = [];
  });
  const provider = new Recording();
  const record = provider.run.bind(provider);
  provider.run = async (task) => {
    const result = await record(task);
    if (task.kind === 'findings') {
      const first = result.submission.findings![0]!;
      result.submission.findings!.push({
        ...first,
        title: 'Misleading documentation',
        category: 'maintainability',
        severity: 'info',
      });
    }
    return result;
  };
  const registry = new ProviderRegistry(config, silentLogger);
  (registry as unknown as { instances: Map<string, Provider> }).instances.set('mock', provider);
  const review = async (tiered: boolean) => {
    config.review.tieredCritique = tiered;
    return (
      await runReview({
        command: 'review',
        cwd: repo.root,
        base: 'main',
        head: 'feature',
        config,
        logger: silentLogger,
        providers: registry,
        skipPreflight: true,
      })
    ).run!;
  };
  await review(false);
  provider.tasks.length = 0;
  const result = await review(true);
  expect(result.options.tieredCritique).toBe(true);
  expect(result.funnel?.escalated).toBe(1);
  expect(result.escalationCost?.amount).toBe(1);
  expect(escalationLabel(result)).toMatch(
    /1 selected · 1 fresh · 0 cached · 0 without verdict .*included in total/,
  );
  expect(result.stages?.critique?.cost?.amount).toBe(2);
  expect(result.cost?.amount).toBe(3);
  expect(
    provider.tasks.filter((t) => t.kind === 'verdicts').map((t) => [t.label, t.model, t.reasoning]),
  ).toEqual([
    ['critique-1', 'fast', 'medium'],
    ['second-opinion-1', 'strong', 'high'],
    ['notes-1', 'fast', 'medium'],
  ]);
  provider.tasks.length = 0;
  const cached = await review(true);
  expect(cached.escalationCost).toBeUndefined();
  expect(escalationLabel(cached)).toBe('1 selected · 0 fresh · 1 cached · 0 without verdict');
  expect(provider.tasks).toHaveLength(0);
});

it('sends serious, disputed and selected rejected findings to the stronger verifier only', async () => {
  const first = new Recording();
  const strong = new Recording();
  const run = first.run.bind(first);
  first.run = async (task) => {
    const result = await run(task);
    for (const v of result.submission.verdicts ?? []) {
      if (v.id === 'downgraded') v.severity = 'minor';
      if (v.id === 'unsure') {
        v.verdict = 'uncertain';
        v.confidence = 0.4;
      }
    }
    return result;
  };
  const items = ['simple', 'downgraded', 'unsure', 'rejected', 'risk'].map(
    (id): Finding => ({
      id,
      file: 'src/a.ts',
      startLine: 1,
      endLine: 1,
      category: id === 'risk' ? 'security' : 'bug',
      severity: id === 'downgraded' || id === 'rejected' ? 'major' : 'minor',
      title: id === 'rejected' ? 'false positive claim' : id,
      description: 'A concrete description of a failure',
      confidence: 0.9,
      source: { provider: 'mock', chunkIds: ['c1'] },
      skills: [],
    }),
  );
  const outcome = await critiqueFindings(items, {
    provider: first,
    reasoning: 'medium',
    mode: 'diff',
    root: repo.root,
    git: false,
    readTools: false,
    maxSteps: 4,
    timeoutMs: 10000,
    concurrency: 1,
    batchTokenBudget: 20000,
    secondOpinion: {
      min: 0.5,
      max: 0.75,
      escalation: { provider: strong, model: 'large', reasoning: 'high' },
      recheckRejected: {},
    },
  });
  expect(first.tasks).toHaveLength(1);
  expect(outcome.secondOpinions).toBe(4);
  expect(strong.tasks.every((t) => t.model === 'large' && t.reasoning === 'high')).toBe(true);
  const prompts = strong.tasks.map((t) => t.prompt).join('\n');
  expect(prompts).not.toContain('"id": "simple"');
  for (const id of ['downgraded', 'unsure', 'rejected', 'risk']) expect(prompts).toContain(`"id": "${id}"`);
});

it.each(['critique', 'second-opinion'])(
  'counts an omitted %s verdict separately from uncertainty',
  async (pass) => {
    const config = testConfig((c) => {
      c.review.secondOpinion = true;
      c.review.tieredCritique = true;
      c.cache.enabled = false;
      c.output.formats = [];
    });
    const provider = new Recording();
    const record = provider.run.bind(provider);
    provider.run = async (task) => {
      const result = await record(task);
      if (task.label.startsWith(`${pass}-`)) result.submission.verdicts = [];
      return result;
    };
    const registry = new ProviderRegistry(config, silentLogger);
    (registry as unknown as { instances: Map<string, Provider> }).instances.set('mock', provider);
    const { run } = await runReview({
      command: 'review',
      cwd: repo.root,
      base: 'main',
      head: 'feature',
      config,
      logger: silentLogger,
      providers: registry,
      skipPreflight: true,
    });
    if (pass === 'critique') {
      expect(run?.funnel?.critiqued).toMatchObject({ unverified: 1, uncertain: 0 });
      expect(run?.funnel?.escalated).toBe(0);
    } else {
      expect(run?.funnel?.critiqued).toMatchObject({ unverified: 0, confirmed: 1 });
      expect(run?.funnel?.escalationResults).toEqual({ cached: 0, missing: 1 });
    }
  },
);

describe('inherited return contracts in tiered verification', () => {
  it.each(['Long totalCount();', 'default Long totalCount() { return 0L; }'])(
    'checks the parent guarantee for %s and invalidates the verdict when it changes',
    async (declaration) => {
      const fixture = makeRepo();
      try {
        const parent = (rule: string) =>
          ['interface Counter {', '/**', ` * @return ${rule}`, ' */', declaration, '}'].join('\n');
        const implementation = (value: string) =>
          [
            'class Store implements Counter {',
            '  @Override',
            '  public Long totalCount() {',
            `    return ${value};`,
            '  }',
            '}',
          ].join('\n');
        fixture.write({
          'Counter.java': parent('Never returns {@code null}.'),
          'Store.java': implementation('0L'),
        });
        fixture.commit('contract');
        fixture.write({ 'Store.java': implementation('null') });
        fixture.commit('modified');
        const provider = new Recording();
        const seen: string[] = [];
        const options = {
          provider,
          root: fixture.root,
          git: true,
          mode: 'diff' as const,
          reasoning: 'low' as const,
          readTools: true,
          maxSteps: 3,
          timeoutMs: 10000,
          concurrency: 1,
          batchTokenBudget: 8000,
          contractCheck: () => ({ text: 'contract question', independent: true }),
          cache: {
            async get(_f: Finding, excerpt: string) {
              seen.push(excerpt);
              return undefined;
            },
            async set() {},
          },
        };
        const item = {
          id: 'f-count',
          file: 'Store.java',
          startLine: 4,
          endLine: 4,
          title: 'Missing count',
          description: 'Counter can return null',
          severity: 'minor',
          category: 'bug',
          confidence: 0.4,
          source: { chunkIds: ['c1'], provider: 'mock' },
          skills: [],
        } as Finding;
        await critiqueFindings([item], { ...options, contractCheck: undefined });
        await critiqueFindings([item], { ...options, readTools: false });
        await critiqueFindings([item], options);
        expect(seen[0]).not.toContain('Never returns');
        expect(seen[1]).not.toContain('Never returns');
        expect(seen[2]).toContain('Never returns {@code null}');
        expect(provider.tasks[2]?.prompt).toContain('Counter.java');
        expect(provider.tasks[0]?.prompt).toContain('"confidence": 0.4');
        expect(provider.tasks[2]?.prompt).not.toContain('"confidence": 0.4');
        fixture.write({ 'Counter.java': parent('May be null.') });
        await critiqueFindings([item], options);
        expect(seen[3]).not.toContain('Never returns');
        expect(seen[3]).not.toEqual(seen[2]);
      } finally {
        fixture.cleanup();
      }
    },
  );
});
