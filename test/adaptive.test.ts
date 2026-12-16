import { describe, expect, it } from 'vitest';
import { applyRoleFlags, applyRunFlags, flagsToOverrides } from '../src/cli/commands/review';
import { riskReasons } from '../src/review/adaptive';
import { resolveRouting, runReview } from '../src/review/pipeline';
import type { ReviewUnit } from '../src/types';
import { silentLogger } from '../src/util/logger';
import { makeRepo, testConfig } from './helpers';

describe('adaptive review', () => {
  function reasons(path: string, text: string, type: 'add' | 'del' | 'ctx' = 'add') {
    const unit: ReviewUnit = {
      path,
      language: 'typescript',
      status: 'modified',
      content: text,
      focusRanges: [],
      hunks: [{ header: '@@', oldStart: 1, newStart: 1, oldLines: 1, newLines: 1, lines: [{ type, text }] }],
    };
    return riskReasons({ files: [path] }, new Map([[path, unit]]), []);
  }

  it.each([
    ['cache.go', 'defer mu.RUnlock()', 'concurrency'],
    ['jobs.go', 'g, ctx := errgroup.WithContext(ctx)', 'concurrency'],
    ['Order.java', '@Transactional', 'data mutation'],
    ['api.ts', "router.post('/export', handler)", 'route change'],
    ['src/user.ts', 'checkPermissions(user)', 'access control'],
    ['src/cart.ts', 'issue_refund(order)', 'financial operation'],
    ['migrations/001.sql', 'alter table orders add amount int', 'data mutation'],
    ['src/store.ts', 'items.deleteMany()', 'data mutation'],
    ['src/list.ts', 'await Promise.allSettled(jobs)', 'concurrency'],
  ])('recognizes %s %s', (file, text, reason) => {
    expect(reasons(file, text)).toEqual([reason]);
  });

  it('uses removed checks, ignoring unchanged context and prose', () => {
    expect(reasons('src/cart.ts', 'authorize(user)', 'del')).toEqual(['access control']);
    expect(reasons('src/cart.ts', 'authorize(user)', 'ctx')).toEqual([]);
    expect(reasons('auth/README.md', 'payment')).toEqual([]);
    expect(reasons('package-lock.json', 'auth')).toEqual([]);
    expect(reasons('src/display.ts', 'return total')).toEqual([]);
  });

  it('ignores test fixtures and comment-only signals while retaining independent static evidence', () => {
    expect(reasons('tests/auth.ts', 'authorize(user)')).toEqual([]);
    expect(reasons('tests/auth.ts', 'await Promise.all(tasks)')).toEqual(['concurrency']);
    expect(reasons('src/cart.ts', ' // check payment')).toEqual([]);
    expect(
      riskReasons({ files: [] }, new Map(), [{ severity: 'major' } as import('../src/types').StaticHit]),
    ).toEqual(['major static hint']);
  });

  it('honors explicit CLI choices over configured passes', () => {
    const config = testConfig((c) => {
      c.review.deepen = true;
    });
    applyRunFlags(config, { adaptive: true });
    expect(config.review).toMatchObject({ adaptive: true, deepen: false });
    applyRunFlags(config, { deepen: true });
    expect(config.review).toMatchObject({ adaptive: false, deepen: true });
    expect(() => applyRunFlags(config, { adaptive: true, deepen: true })).toThrow('--adaptive');
    expect(flagsToOverrides({ quick: true })).toEqual(flagsToOverrides({ essential: true }));
    expect(() => flagsToOverrides({ quick: true, full: true })).toThrow('--quick');
  });
});

it('includes only the selected second pass in a mixed dry-run estimate', async () => {
  const repo = makeRepo();
  try {
    repo.write({
      'src/display.ts': 'export const label = "old";\n',
      'src/payments.ts': 'export const amount = 0;\n',
    });
    repo.commit('base');
    repo.git('checkout', '-q', '-b', 'feature');
    repo.write({
      'src/display.ts': 'export const label = "new";\n',
      'src/payments.ts': 'export const amount = 1;\n',
    });
    repo.commit('change');
    const plan = async (mode: 'off' | 'adaptive' | 'all') =>
      (
        await runReview({
          cwd: repo.root,
          command: 'review',
          base: 'main',
          head: 'feature',
          dryRun: true,
          logger: silentLogger,
          config: testConfig((c) => {
            c.review.chunking = 'file';
            c.review.adaptive = mode === 'adaptive';
            c.review.deepen = mode === 'all';
            c.analyzers.external = 'off';
          }),
        })
      ).plan;
    const once = await plan('off');
    const selective = await plan('adaptive');
    const twice = await plan('all');
    expect(selective.chunks).toHaveLength(2);
    expect(selective.chunks.filter((c) => c.adaptiveReasons).map((c) => c.files)).toEqual([
      ['src/payments.ts'],
    ]);
    expect(selective.estimate!.inputTokens).toBeGreaterThan(once.estimate!.inputTokens);
    expect(selective.estimate!.inputTokens).toBeLessThan(twice.estimate!.inputTokens);
    expect(twice.estimate!.inputTokens).toBe(2 * once.estimate!.inputTokens);
  } finally {
    repo.cleanup();
  }
});

describe('hybrid routing', () => {
  it('keeps the sweep on Haiku and verifies with Sonnet even when verification was off', () => {
    const config = testConfig((c) => {
      c.review.selfCritique = false;
      c.review.sweep = true;
      c.roles.sweep = { provider: 'mock' };
    });
    applyRoleFlags(config, { hybrid: true });
    expect(resolveRouting(config)).toMatchObject({
      review: { provider: 'anthropic', model: 'claude-haiku-5-5' },
      sweep: { provider: 'anthropic', model: 'claude-haiku-5-5' },
      critique: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
    });
    expect(config.models.onUnavailable).toBe('fail');
    expect(config.review.adaptive).toBe(false);
  });
  it.each([
    { model: 'other' },
    { sweepProvider: 'mock' },
    { selfCritique: false },
    { critiqueModel: 'other' },
  ])('rejects conflicting overrides %o', (flags) => {
    expect(() => applyRoleFlags(testConfig(), { hybrid: true, ...flags })).toThrow('--hybrid');
  });
});

it('requires both verification stages for explicit rejection checks and honors opt-out', () => {
  const config = testConfig();
  applyRunFlags(config, { recheckRejections: true });
  expect(config.review.recheckRejections).toBe(true);
  applyRunFlags(config, { recheckRejections: false });
  expect(config.review.recheckRejections).toBe(false);
  expect(() => applyRunFlags(config, { recheckRejections: true, secondOpinion: false })).toThrow(
    '--second-opinion',
  );
  config.review.selfCritique = false;
  expect(() => applyRunFlags(config, { recheckRejections: true, secondOpinion: true })).toThrow(
    '--self-critique',
  );
});

describe('economy hybrid preset', () => {
  it('reserves the critic for escalations even with essential defaults', () => {
    const config = testConfig((c) => {
      c.review.selfCritique = false;
      c.review.secondOpinion = false;
    });
    applyRoleFlags(config, { hybridEconomy: true });
    expect(config.review).toMatchObject({
      selfCritique: true,
      secondOpinion: true,
      tieredCritique: true,
      recheckRejections: true,
    });
    expect(resolveRouting(config)).toMatchObject({
      review: { model: 'claude-haiku-5-5' },
      critique: { model: 'claude-sonnet-5-5' },
    });
    applyRunFlags(config, { recheckRejections: false });
    expect(config.review.recheckRejections).toBe(false);
  });
  it.each([
    { hybrid: true },
    { secondOpinion: false },
    { provider: 'mock' },
    { selfCritique: false },
    { critiqueModel: 'other' },
  ])('prevents conflicting economy settings %o', (flags) => {
    expect(() => applyRoleFlags(testConfig(), { hybridEconomy: true, ...flags })).toThrow();
  });
});
