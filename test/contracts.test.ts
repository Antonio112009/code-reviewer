import { describe, expect, it } from 'vitest';
import { contractChecks } from '../src/review/contracts';
import type { Chunk, Finding, ReviewUnit } from '../src/types';

function unit(path: string, lines: string[], changed = [1, 2]): ReviewUnit {
  return {
    path,
    status: 'modified',
    language: 'typescript',
    content: lines.join('\n'),
    focusRanges: [],
    hunks: [
      {
        header: '@@',
        newStart: 1,
        oldStart: 1,
        oldLines: lines.length,
        newLines: lines.length,
        lines: lines.map((text, i) => ({
          text,
          newLine: i + 1,
          type: changed.includes(i + 1) ? 'add' : 'ctx',
        })),
      },
    ],
  };
}
const seller = unit(
  'src/stock.ts',
  ['export function availableStock(item) {', '  return item?.remaining ?? null;', '}'],
  [2],
);
const caller = unit(
  'src/order.tsx',
  ['// changed description', 'if (availableStock(item) < 1) return unavailable;'],
  [1],
);
const part = { files: [seller.path] } as Chunk;
const issue = { file: seller.path, startLine: 2, endLine: 2 } as Finding;

describe('tiered contract checks', () => {
  it('links a changed return to an unchanged call in another reviewed file, across chunks', () => {
    const checks = contractChecks([seller, caller]);
    const prompt = checks.sweep([part]).join('');
    expect(prompt).toContain('src/order.tsx');
    expect(prompt).toContain('availableStock(item) < 1');
    expect(checks.finding(issue)?.text).toContain('src/order.tsx');
    expect(checks.finding({ ...issue, startLine: 99, endLine: 99 })).toBeUndefined();
    expect(checks.sweep([{ files: [caller.path] } as Chunk])).toEqual([]);
  });

  it('does not present ambiguous owners, comments, other languages or fixtures as callers', () => {
    for (const units of [
      [seller, { ...seller, path: 'other.ts' }, caller],
      [seller, { ...caller, path: 'order.test.ts' }],
      [seller, { ...caller, path: 'order.py' }],
      [seller, unit('order.ts', ['// availableStock(item)'])],
    ])
      expect(contractChecks(units).sweep([part])).toEqual([]);
  });

  it('gives only the verifier a location from the impact map', () => {
    const chunk = {
      ...part,
      impact: [
        {
          kind: 'body',
          name: 'availableStock',
          file: seller.path,
          more: 0,
          sites: [
            { path: 'cart.test.ts', line: 9 },
            { path: 'cart.ts', line: 81 },
          ],
        },
      ],
    } as Chunk;
    const checks = contractChecks([seller], [chunk]);
    expect(checks.sweep([part])).toEqual([]);
    expect(checks.finding(issue)?.text).toContain('"file":"cart.ts","line":81');
    expect(contractChecks([seller]).finding(issue)).toBeUndefined();
  });

  it('limits checks to two per sweep and only asks about stale writes when verifying a finding', () => {
    const counter = unit('retry.ts', ['attempts: row.attempts + 1,']);
    const branch = unit('choose.ts', ['if (primary && fallback) {']);
    const intervals = unit('window.ts', ['return true;', 'return true;', 'return false;'], [1, 2, 3]);
    const checks = contractChecks([counter, branch, intervals, seller, caller]);
    const items = checks.sweep([
      { files: [counter.path, branch.path, intervals.path, seller.path] } as Chunk,
    ]);
    expect(items).toHaveLength(2);
    expect(items[0]).toContain('both and neither');
    expect(items[1]).toContain('early return');
    expect(checks.finding({ ...issue, file: counter.path, category: 'error-handling' })).toBeUndefined();
    expect(checks.finding({ ...issue, file: counter.path, category: 'concurrency' })?.text).toContain(
      'two workers',
    );
    expect(
      contractChecks([unit(counter.path, ['attempts: row.other + 1,'])]).finding({
        ...issue,
        file: counter.path,
        category: 'concurrency',
      }),
    ).toBeUndefined();
  });
});
