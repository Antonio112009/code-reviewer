import { describe, expect, it } from 'vitest';
import { applyRunFlags, flagsToOverrides } from '../src/cli/commands/review';
import { riskReasons } from '../src/review/adaptive';
import type { ReviewUnit } from '../src/types';
import { testConfig } from './helpers';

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
