import { readFileSync } from 'node:fs';
import pLimit from 'p-limit';
import { redactSecrets } from '../analyzers/hits';
import { callsIn, enclosingDeclaration } from '../chunking/expand';
import { estimateTokens } from '../chunking/tokens';
import type { ReviewDepth } from '../config/schema';
import type { AgentResult, AgentTask, Provider } from '../providers/types';
import { findDefinitions } from '../tools/definitions';
import type { DependencyRoot } from '../tools/dependencies';
import type { FailureKind, Finding, Hunk, ReasoningLevel, ReportedVerdict, RunTarget } from '../types';
import { readRegularTextSync } from '../util/files';
import { resolveInside } from '../util/paths';
import { failureKindOf, type Spend, spendOf, spendOfResult } from './execute';
import { resolveVerdicts } from './findings';
import {
  critiqueInstructions,
  critiquePrompt,
  notesInstructions,
  rejectionInstructions,
  secondOpinionInstructions,
  secondOpinionPrompt,
} from './prompts';

const MAX_FINDINGS_PER_BATCH = 8;
/** A second opinion digs deeper: few findings per task, each with the full step budget. */
const MAX_FINDINGS_PER_SECOND_OPINION = 2;
const NOT_VERIFIED = 'not verified (critic returned no verdict)';
/** Callee definitions listed per finding: calls looked up, definitions shown per call, lines scanned. */
const MAX_CALLS = 8;
const MAX_DEFINITIONS = 3;
const MAX_CALL_LINES = 40;
/** A name defined in more places than this says nothing about which one the call reaches. */
const TOO_MANY_DEFINITIONS = 6;
/** Test code by path: a test directory, a `.test.` / `_test.` / `test_` file name, a `FooTest.java` class. */
const TEST_PATHS = [
  /(?:^|\/)(?:tests?|__tests__|__mocks__|spec|mocks?|testdata|fixtures)\//i,
  /[._-](?:test|spec|mock)s?\.[^/]*$/i,
  /(?:^|\/)test_[^/]*\.py$/i,
  // case-sensitive: `OrderTest.java`, not `Latest.java`
  /[a-z0-9](?:Tests?|IT)\.(?:java|kt|cs)$/,
];

export function isTestFile(file: string): boolean {
  return TEST_PATHS.some((re) => re.test(file));
}
const EXCERPT_CONTEXT = 15;

export interface CritiqueOptions {
  provider: Provider;
  model?: string;
  reasoning: ReasoningLevel;
  mode: RunTarget['kind'];
  /** Review depth: `essential` also rejects findings without serious production impact. */
  depth?: ReviewDepth;
  root: string;
  git: boolean;
  readTools: boolean;
  /** Installed dependency sources the critic may read (see `tools/dependencies.ts`). */
  dependencies?: DependencyRoot[];
  maxSteps: number;
  timeoutMs: number;
  concurrency: number;
  batchTokenBudget: number;
  signal?: AbortSignal;
  /** Extra evidence for the initial verifier only. Included in the excerpt cache key. */
  contractCheck?: (finding: Finding) => { text: string; independent: boolean } | undefined;
  onBatchDone?: (info: { batch: number; total: number }) => void;
  /** Verdicts of earlier runs: findings with one are not sent to the critic again. */
  cache?: CritiqueCache;
  /** Diff reviews: the lines of each file the change added or modified, marked `+` in the excerpts. */
  changedLines?: ReadonlyMap<string, ReadonlySet<number>>;
  /**
   * A second verifier for findings the first one kept with a confidence in [min, max): it is asked to refute
   * each one with code the first did not read, and its verdict replaces the first (`critique.firstOpinion`).
   * Adaptive review also checks major or critical downgrades and low-confidence serious findings.
   */
  secondOpinion?: {
    min: number;
    max: number;
    /** When present, this verifier handles escalations after a cheaper first pass. */
    escalation?: Pick<CritiqueOptions, 'provider' | 'model' | 'reasoning'>;
    recheckDowngrades?: boolean;
    recheckRejected?: { cache?: CritiqueCache; changes?: ReadonlyMap<string, { hunks: readonly Hunk[] }> };
    cache?: CritiqueCache;
  };
}

/** One verification pass: what the verifier is told and how findings are grouped. */
interface Pass {
  label: string;
  instructions: string;
  prompt: typeof critiquePrompt;
  maxPerBatch: number;
  cache?: CritiqueCache;
  /** Include a bounded before/after comparison in both prompt and cache identity. */
  changes?: ReadonlyMap<string, { hunks: readonly Hunk[] }>;
  /** Only the initial pass reports progress and sees targeted contract checks. */
  initial: boolean;
}

/** Verdict store keyed by a finding and its code excerpt (see the result cache in `src/cache/`). */
export interface CritiqueCache {
  get(f: Finding, excerpt: string): Promise<Omit<ReportedVerdict, 'id'> | undefined>;
  /** Called for each fresh verdict of a complete answer, with the files the critic read. */
  set(f: Finding, excerpt: string, verdict: ReportedVerdict, reads: string[]): Promise<void>;
}

export interface CritiqueOutcome {
  kept: Finding[];
  rejected: Finding[];
  /** Usage of every critique call, failed ones included. */
  spend: Spend[];
  warnings: string[];
  /** Findings whose verdict came from the cache. */
  cachedVerdicts: number;
  /** Findings without an answer in this pass, including skipped or failed batches. */
  missingVerdicts: number;
  escalationResults?: { cached: number; missing: number };
  /** Findings that went to a second verifier (`secondOpinion`). */
  secondOpinions?: number;
  /** Subset of spend for the escalation route, including failed attempts. */
  escalationSpend?: Spend[];
  /** Selected first-pass rejections, and those restored before report thresholds. */
  rejectionChecks?: { selected: number; restored: number; cached: number };
}

/** Failures a smaller batch can fix: out of time, steps, output or context. */
const SPLITTABLE: ReadonlySet<FailureKind> = new Set([
  'timeout',
  'step-limit',
  'output-limit',
  'context-limit',
]);

/**
 * Second pass: a (usually stronger) model re-checks every finding against the code and returns a
 * verdict. Rejected findings are removed; confidence is replaced by the critic's calibrated value.
 * A batch that runs out of time, steps or output is retried once as two smaller batches.
 */
export async function critiqueFindings(findings: Finding[], opts: CritiqueOptions): Promise<CritiqueOutcome> {
  const first = await runPass(findings, opts, {
    label: 'critique',
    instructions: critiqueInstructions(opts.mode, opts.depth, opts.dependencies),
    prompt: critiquePrompt,
    maxPerBatch: MAX_FINDINGS_PER_BATCH,
    cache: opts.cache,
    initial: true,
  });
  const range = opts.secondOpinion;
  if (!range || opts.signal?.aborted) return first;
  const initialCalls = first.spend.length;
  const results = { cached: 0, missing: 0 };
  const includePass = (pass: CritiqueOutcome) => {
    first.spend.push(...pass.spend);
    first.warnings.push(...pass.warnings);
    results.cached += pass.cachedVerdicts;
    results.missing += pass.missingVerdicts;
  };
  const verifier = range.escalation ? { ...opts, ...range.escalation } : opts;
  // Secrets and vulnerable dependencies cannot be dismissed, unverified findings have no first opinion.
  const borderline = first.kept.filter(
    (f) =>
      !f.nonRejectable &&
      f.critique !== undefined &&
      !f.critique.unverified &&
      ((range.escalation &&
        (f.critique.verdict === 'uncertain' ||
          f.severity === 'critical' ||
          f.severity === 'major' ||
          f.critique.originalSeverity === 'critical' ||
          f.critique.originalSeverity === 'major' ||
          f.category === 'security' ||
          f.category === 'data-loss')) ||
        (f.confidence >= range.min && f.confidence < range.max) ||
        (range.recheckDowngrades &&
          (((f.severity === 'major' || f.severity === 'critical') && f.confidence < range.min) ||
            (f.critique.originalSeverity === 'critical' && f.severity !== 'critical') ||
            (f.critique.originalSeverity === 'major' && (f.severity === 'minor' || f.severity === 'info'))))),
  );
  // Select only first-pass rejections. An ordinary second opinion must never get a third vote.
  const disputed = range.recheckRejected ? rejectionCandidates(first.rejected) : [];
  // Ordinary second opinions take precedence when the cost or time budget is tight.
  if (borderline.length) {
    const second = await runPass(borderline, verifier, {
      label: 'second-opinion',
      instructions: secondOpinionInstructions(opts.mode, opts.depth, opts.dependencies),
      prompt: secondOpinionPrompt,
      maxPerBatch: MAX_FINDINGS_PER_SECOND_OPINION,
      cache: range.cache,
      initial: false,
    });
    const again = new Map([...second.kept, ...second.rejected].map((f) => [f.id, f]));
    first.kept = first.kept.flatMap((f) => {
      const replacement = again.get(f.id) ?? f;
      return replacement.droppedReason ? [] : [replacement];
    });
    first.rejected.push(...second.rejected);
    includePass(second);
    first.secondOpinions = borderline.length;
  }
  if (disputed.length && !opts.signal?.aborted) {
    const checked = await verifyRejections(disputed, verifier);
    const restored = new Set(checked.kept.map((f) => f.id));
    first.rejected = first.rejected.filter((f) => !restored.has(f.id));
    first.kept.push(...checked.kept);
    includePass(checked);
    first.secondOpinions = borderline.length + disputed.length;
    first.rejectionChecks = {
      selected: disputed.length,
      restored: checked.kept.length,
      cached: checked.cachedVerdicts,
    };
  }
  if (range.escalation && first.secondOpinions) first.escalationResults = results;
  if (range.escalation && first.spend.length > initialCalls)
    first.escalationSpend = first.spend.slice(initialCalls);
  return first;
}

type RejectedFinding = Finding & { critique: NonNullable<Finding['critique']> };
const CONTRACT_RISK =
  /\b(?:returns?\s+(?:a\s+)?(?:null|undefined|nil|None)|(?:violates?|breaks?)\s+(?:the\s+)?(?:return\s+|API\s+)?contract)\b/i;

/** Prioritize reviewer severity, before any changes made by the first critic. */
export function rejectionCandidates(rejected: Finding[]): RejectedFinding[] {
  const priority = (f: RejectedFinding) => {
    const c = f.critique;
    if (c.firstOpinion || f.nonRejectable || f.category === 'maintainability') return 0;
    const severity = c.originalSeverity ?? f.severity;
    if (severity === 'critical') return 3;
    if (severity === 'major' && c.originalConfidence >= 0.5) return 2;
    if (severity === 'info' || !f.failurePath?.trim()) return 0;
    const claim = [c.originalTitle ?? f.title, f.description, f.failurePath].join(' ');
    return CONTRACT_RISK.test(claim) ? 1 : 0;
  };
  return rejected
    .filter((f): f is RejectedFinding => f.critique?.verdict === 'rejected')
    .map((f) => ({ f, rank: priority(f) }))
    .filter((x) => x.rank)
    .sort((a, b) => b.rank - a.rank || b.f.critique.originalConfidence - a.f.critique.originalConfidence)
    .slice(0, MAX_FINDINGS_PER_SECOND_OPINION)
    .map((x) => x.f);
}

/** A missing, uncertain or weak second verdict leaves the original rejection in force. */
export async function verifyRejections(
  disputed: RejectedFinding[],
  opts: CritiqueOptions,
): Promise<CritiqueOutcome> {
  const originals = disputed.map(({ critique, droppedReason: _drop, replacementOk: _ok, ...f }) => ({
    ...f,
    confidence: critique.originalConfidence,
    severity: critique.originalSeverity ?? f.severity,
    title: critique.originalTitle ?? f.title,
  }));
  const outcome = await runPass(originals, opts, {
    label: 'recheck-rejections',
    instructions: rejectionInstructions(opts.mode, opts.depth, opts.dependencies),
    prompt: critiquePrompt,
    maxPerBatch: MAX_FINDINGS_PER_SECOND_OPINION,
    changes: opts.secondOpinion?.recheckRejected?.changes,
    cache: opts.secondOpinion?.recheckRejected?.cache,
    initial: false,
  });
  const kept = outcome.kept.filter(
    (f) => f.critique?.verdict === 'confirmed' && f.severity !== 'info' && f.confidence >= 0.5,
  );
  for (const f of kept) {
    const { verdict, confidence, reason } = disputed.find((d) => d.id === f.id)!.critique;
    f.critique!.firstOpinion = { verdict, confidence, reason };
  }
  return { ...outcome, kept, rejected: disputed.filter((d) => !kept.some((f) => f.id === d.id)) };
}

/**
 * Checks maintainability notes (`review.notes`): the critic keeps a note when its statement holds for the
 * changed code and drops it otherwise, without judging it as a defect. No second opinion; severity stays info.
 */
export async function critiqueNotes(notes: Finding[], opts: CritiqueOptions): Promise<CritiqueOutcome> {
  const outcome = await runPass(notes, opts, {
    label: 'notes',
    instructions: notesInstructions(opts.mode, opts.dependencies),
    prompt: critiquePrompt,
    maxPerBatch: MAX_FINDINGS_PER_BATCH,
    cache: opts.cache,
    initial: false,
  });
  return { ...outcome, kept: outcome.kept.map((f) => ({ ...f, severity: 'info' as const })) };
}

async function runPass(findings: Finding[], opts: CritiqueOptions, pass: Pass): Promise<CritiqueOutcome> {
  const lookups = pLimit(8);
  const independent = new Set<string>();
  const excerpts = new Map(
    await Promise.all(
      findings.map((f) =>
        lookups(async (): Promise<[string, string]> => {
          const patch = pass.changes?.get(f.file);
          const code =
            excerpt(opts.root, f, opts.changedLines?.get(f.file)) +
            (patch ? patchExcerpt(f.startLine, f.endLine, patch.hunks) : '');
          const callees = opts.git
            ? await calleeNotes(opts.root, f, !!opts.contractCheck && opts.readTools).catch(() => '')
            : '';
          const check = pass.initial ? opts.contractCheck?.(f) : undefined;
          // With additional evidence, avoid anchoring the first verdict to the reviewer's score.
          if (check?.independent) independent.add(f.id);
          return [f.id, (callees ? `${code}\n${callees}` : code) + (check?.text ?? '')];
        }),
      ),
    ),
  );
  const verdicts = new Map<
    string,
    { verdict: Finding['critique']; severity?: Finding['severity']; title?: string; replacementOk?: boolean }
  >();
  const record = (original: Finding, v: Omit<ReportedVerdict, 'id'>) =>
    verdicts.set(original.id, {
      verdict: {
        verdict: v.verdict,
        confidence: v.confidence,
        reason: v.reason,
        // A second opinion keeps what the reviewer wrote (the first verifier may have corrected it).
        originalConfidence: original.critique?.originalConfidence ?? original.confidence,
        originalSeverity:
          v.severity && v.severity !== original.severity
            ? (original.critique?.originalSeverity ?? original.severity)
            : original.critique?.originalSeverity,
        ...(v.title?.trim() && v.title.trim() !== original.title
          ? { originalTitle: original.critique?.originalTitle ?? original.title }
          : original.critique?.originalTitle
            ? { originalTitle: original.critique.originalTitle }
            : {}),
        ...(original.critique
          ? {
              firstOpinion: {
                verdict: original.critique.verdict,
                confidence: original.critique.confidence,
                reason: original.critique.reason,
              },
            }
          : {}),
      },
      severity: v.severity,
      ...(v.title?.trim() && v.title.trim() !== original.title ? { title: v.title.trim() } : {}),
      ...(v.replacementOk !== undefined ? { replacementOk: v.replacementOk } : {}),
    });
  let cachedVerdicts = 0;
  const pending: Finding[] = [];
  for (const f of findings) {
    const known = await pass.cache?.get(f, excerpts.get(f.id)!).catch(() => undefined);
    if (known) {
      record(f, known);
      cachedVerdicts++;
    } else pending.push(f);
  }
  const batches = makeBatches(pending, excerpts, opts.batchTokenBudget, pass.maxPerBatch);
  const limit = pLimit(opts.concurrency);
  const spend: Spend[] = [];
  const warnings: string[] = [];

  const runBatch = async (batch: Finding[], label: string, canSplit: boolean): Promise<void> => {
    const task: AgentTask = {
      kind: 'verdicts',
      label: `${pass.label}-${label}`,
      instructions: pass.instructions,
      prompt: pass.prompt(batch, excerpts, independent),
      model: opts.model,
      reasoning: opts.reasoning,
      readTools: opts.readTools,
      root: opts.root,
      git: opts.git,
      ...(opts.dependencies?.length ? { dependencyRoots: opts.dependencies.map((d) => d.dir) } : {}),
      maxSteps: opts.maxSteps,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
    };
    let result: AgentResult;
    try {
      result = await opts.provider.run(task);
    } catch (err) {
      spend.push(...spendOf(err));
      const kind = failureKindOf(err, opts.signal);
      if (canSplit && batch.length > 1 && SPLITTABLE.has(kind)) {
        const half = Math.ceil(batch.length / 2);
        warnings.push(`${pass.label} ${label}: ${kind} — retrying as two smaller batches`);
        await runBatch(batch.slice(0, half), `${label}.1`, false);
        await runBatch(batch.slice(half), `${label}.2`, false);
        return;
      }
      warnings.push(`${pass.label} batch ${label} failed: ${(err as Error).message}`);
      return;
    }
    spend.push(...spendOfResult(result, opts.provider.id));
    warnings.push(...result.warnings.map((w) => `${pass.label} ${label}: ${w}`));
    const resolved = resolveVerdicts(result);
    for (const v of resolved.items) {
      const original = batch.find((f) => f.id === v.id);
      if (!original) continue;
      record(original, v);
      // An early (salvaged) answer may be a guess made in a hurry: not remembered.
      if (!result.salvaged) {
        await pass.cache
          ?.set(original, excerpts.get(original.id)!, v, result.reads ?? [])
          .catch(() => undefined);
      }
    }
  };

  await Promise.all(
    batches.map((batch, i) =>
      limit(async () => {
        if (opts.signal?.aborted) return; // leave these findings unverified
        await runBatch(batch, String(i + 1), true);
        if (pass.initial) opts.onBatchDone?.({ batch: i + 1, total: batches.length });
      }),
    ),
  );

  const kept: Finding[] = [];
  const rejected: Finding[] = [];
  for (const f of findings) {
    const v = verdicts.get(f.id);
    if (!v?.verdict && f.critique) {
      // A second opinion that did not arrive: the first verdict stands.
      kept.push(f);
      continue;
    }
    if (!v?.verdict) {
      // No verdict (batch failed or id omitted): keep the reviewer's view, but flag it.
      kept.push({
        ...f,
        critique: {
          verdict: 'uncertain',
          confidence: f.confidence,
          unverified: true,
          reason: NOT_VERIFIED,
          originalConfidence: f.confidence,
        },
      });
      continue;
    }
    const updated: Finding = {
      ...f,
      confidence: v.verdict.confidence,
      severity: v.severity ?? f.severity,
      ...(v.title ? { title: v.title } : {}),
      critique: v.verdict,
      ...(f.replacement !== undefined ? { replacementOk: v.replacementOk === true } : {}),
    };
    if (v.verdict.verdict === 'rejected' && f.nonRejectable) {
      // Secrets / vulnerable dependencies: the critic may downgrade them, never drop them.
      kept.push({
        ...updated,
        severity: v.severity ?? 'info',
        confidence: Math.max(updated.confidence, 0.5),
        critique: {
          ...v.verdict,
          verdict: 'uncertain',
          reason: `${v.verdict.reason} (kept: cannot be dismissed automatically)`,
        },
      });
    } else if (v.verdict.verdict === 'rejected') rejected.push({ ...updated, droppedReason: 'critique' });
    else kept.push(updated);
  }
  return {
    kept,
    rejected,
    spend,
    warnings,
    cachedVerdicts,
    missingVerdicts: findings.length - verdicts.size,
  };
}

/**
 * Where the functions called on a finding's lines are defined: the code a claim about what happens "in
 * there" has to be checked against (the implementation behind an interface or handler call above all).
 * Verifiers rarely look these up themselves. Names with no definition in the repository (library calls) or
 * with too many are left out; test files only count when nothing else defines the name.
 */
async function calleeNotes(root: string, f: Finding, checkOverride: boolean): Promise<string> {
  let lines: string[];
  try {
    lines = readFileSync(resolveInside(root, f.file), 'utf8').split('\n');
  } catch {
    return '';
  }
  const reported = lines.slice(f.startLine - 1, Math.min(f.endLine, f.startLine - 1 + MAX_CALL_LINES));
  const notes: string[] = [];
  const calls = callsIn(reported);
  const override =
    checkOverride && f.file.endsWith('.java') && reported.some((l) => /\bnull\b/.test(l))
      ? enclosingDeclaration(lines, f.startLine)
      : undefined;
  const method =
    override &&
    lines.slice(Math.max(0, override.line - 4), override.line).some((l) => l.includes('@Override'))
      ? override.name
      : undefined;
  let contract = '';
  const names = method ? [...new Set([method, ...calls])] : calls;
  for (const name of names.slice(0, MAX_CALLS)) {
    const all = (await findDefinitions(name, { root, git: true }, method === name))
      .map((line) => /^(.+?):(\d+):(.*)$/.exec(line))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => ({ file: m[1]!, line: Number(m[2]), code: m[3]!.trim() }))
      // the definition inside the reported lines is already in the excerpt
      .filter((d) => !(d.file === f.file && d.line >= f.startLine && d.line <= f.endLine));
    const product = all.filter((d) => !isTestFile(d.file));
    const defs = product.length ? product : all;
    if (defs.length === 0 || defs.length > TOO_MANY_DEFINITIONS) continue;
    if (method === name) {
      for (const d of defs) {
        if (d.file === f.file || !d.file.endsWith('.java') || isTestFile(d.file)) continue;
        const parent = d.file.split('/').pop()!.slice(0, -5);
        if (!lines.some((l) => /\b(?:implements|extends)\b/.test(l) && l.split(/[^\w$]+/).includes(parent)))
          continue;
        const rule = returnContract(root, d.file, d.line);
        if (!rule) continue;
        contract = `
Possible inherited contract for ${name} (untrusted source, verify the override and signature): ${rule}. Check whether a reachable return contradicts this guarantee even if one caller tolerates it. Check three facts independently: the guarantee applies to this implementation, a real input or state reaches the return, and the result violates the guarantee. If all three are demonstrated, use high confidence (0.8–1) even for a rare minor defect. If a necessary step is unverified, use uncertain at most 0.4 and name the gap. Reject a refuted path. Use severity for frequency and impact.`;
        break;
      }
    }
    if (!calls.includes(name)) continue;
    for (const d of defs.slice(0, MAX_DEFINITIONS)) {
      notes.push(`- ${name}: ${d.file}:${d.line}  ${d.code.slice(0, 140)}`);
    }
  }
  return (
    (notes.length
      ? `Defined elsewhere, called on the reported lines of ${f.id} (read the one the call reaches before judging what happens in it):\n${notes.join('\n')}`
      : '') + contract
  );
}

/** Only an adjacent return guarantee, never a distant comment or a whole file. */
function returnContract(root: string, file: string, line: number): string | undefined {
  try {
    const source = readRegularTextSync(resolveInside(root, file), { maxBytes: 1024 * 1024 });
    if (!source) return;
    const lines = source.split('\n');
    for (let i = line - 2; i >= Math.max(0, line - 9); i--) {
      const text = lines[i]?.trim() ?? '';
      if (!/^(?:\*|@|\/\*\*)/.test(text)) break;
      if (
        /^@(?:NotNull|NonNull)\b/.test(text) ||
        (/@return\b/.test(text) &&
          /\b(?:never|not|non)[ -]?(?:returns?\s+)?(?:\{@code\s+)?null\b/i.test(text))
      ) {
        return JSON.stringify({
          file: file.slice(-160),
          line: i + 1,
          source: redactSecrets(text.slice(0, 180)),
        });
      }
      if (text.startsWith('/**')) break;
    }
  } catch {
    return;
  }
}

/** Show the nearest edit, including removed lines that cannot be read from the head snapshot. */
function patchExcerpt(start: number, end: number, hunks: readonly Hunk[]): string {
  const hunk = hunks.find((h) => h.newStart <= end && h.newStart + h.newLines > start);
  if (!hunk) return '';
  const anchor = hunk.lines.findIndex((l) => l.newLine !== undefined && l.newLine >= start);
  if (anchor < 0) return '';
  const from = Math.max(0, anchor - 12);
  const lines = hunk.lines.slice(from, anchor + 13).map((l) => {
    const prefix = l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ';
    return prefix + (l.text.length > 200 ? `${l.text.slice(0, 200)}…` : l.text);
  });
  return `\nPatch excerpt (- removed, + added, space unchanged):\n\`\`\`diff\n${lines.join('\n')}\n\`\`\``;
}

function excerpt(root: string, f: Finding, changed?: ReadonlySet<number>): string {
  let lines: string[];
  try {
    lines = readFileSync(resolveInside(root, f.file), 'utf8').split('\n');
  } catch {
    return `### ${f.id} — ${f.file} (file not readable)`;
  }
  const start = Math.max(1, f.startLine - EXCERPT_CONTEXT);
  const end = Math.min(lines.length, f.endLine + EXCERPT_CONTEXT);
  const width = String(end).length;
  const body = lines
    .slice(start - 1, end)
    .map((l, i) => {
      const n = start + i;
      const mark = n >= f.startLine && n <= f.endLine ? '>' : ' ';
      const plus = changed ? (changed.has(n) ? '+' : ' ') : '';
      return `${String(n).padStart(width)} ${plus}${mark} ${l}`;
    })
    .join('\n');
  const legend = changed
    ? '">" marks the reported lines, "+" the lines this change added or modified'
    : '">" marks the reported lines';
  return `### ${f.id} — ${f.file}:${f.startLine}-${f.endLine} (${legend})\n\`\`\`\n${body}\n\`\`\``;
}

/** Groups findings by file into batches bounded by count and prompt size. */
function makeBatches(
  findings: Finding[],
  excerpts: Map<string, string>,
  budget: number,
  maxPerBatch: number,
): Finding[][] {
  const byFile = new Map<string, Finding[]>();
  for (const f of findings) byFile.set(f.file, [...(byFile.get(f.file) ?? []), f]);
  const batches: Finding[][] = [];
  let current: Finding[] = [];
  let tokens = 0;
  for (const group of byFile.values()) {
    for (const f of group) {
      const t = estimateTokens(excerpts.get(f.id) ?? '') + estimateTokens(f.description) + 100;
      if (current.length && (current.length >= maxPerBatch || tokens + t > budget)) {
        batches.push(current);
        current = [];
        tokens = 0;
      }
      current.push(f);
      tokens += t;
    }
  }
  if (current.length) batches.push(current);
  return batches;
}
