import path from 'node:path';
import { z } from 'zod';
import { EXPAND_LEVELS, REASONING_LEVELS, REVIEW_PASSES, SEVERITIES } from '../types';

export const ACP_PRESETS = ['claude', 'codex', 'copilot', 'gemini', 'custom'] as const;
export type AcpPresetId = (typeof ACP_PRESETS)[number];

export const REPORT_FORMATS = ['md', 'json', 'html', 'sarif', 'codequality'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

/** AWS region names (us-east-1, eu-central-2, us-gov-west-1, ap-southeast-5, …). */
export const AWS_REGION_RE = /^[a-z]{2}(?:-[a-z]+)+-\d{1,2}$/;

const BedrockProviderSchema = z.strictObject({
  type: z.literal('bedrock'),
  /** Validated: the region becomes part of the endpoint host that receives signed requests. */
  region: z.string().regex(AWS_REGION_RE, 'must be an AWS region name like us-east-1').optional(),
  /** AWS profile (SSO profiles work too). Falls back to the default credential chain. */
  profile: z.string().optional(),
  defaultModel: z.string().optional(),
  /** Model of the self-critique pass when the critique role names none (e.g. a stronger model than the review's). */
  critiqueModel: z.string().optional(),
});

const AcpProviderSchema = z.strictObject({
  type: z.literal('acp'),
  preset: z.enum(ACP_PRESETS),
  /** Override the launch command (required for preset `custom`). */
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  defaultModel: z.string().optional(),
  /** Model of the self-critique pass when the critique role names none (e.g. a stronger model than the review's). */
  critiqueModel: z.string().optional(),
  /**
   * `claude` only: load your Claude Code user settings (plugins, hooks, …) in review sessions. Off by default:
   * sessions get only the `env` and `apiKeyHelper` of `~/.claude/settings.json` (see `acp/presets.ts`).
   */
  userSettings: z.boolean().optional(),
});

/** The Anthropic API with `ANTHROPIC_API_KEY` (no agent in between: see `providers/anthropic.ts`). */
const AnthropicProviderSchema = z.strictObject({
  type: z.literal('anthropic'),
  defaultModel: z.string().optional(),
  /** Model of the self-critique pass when the critique role names none (e.g. a stronger model than the review's). */
  critiqueModel: z.string().optional(),
});

/** Environment variable names (`none`: a server without authentication, such as a local Ollama). */
const API_KEY_ENV_RE = /^(none|[A-Za-z_][A-Za-z0-9_]*)$/;

/**
 * An OpenAI-compatible chat completions API — OpenAI, OpenRouter, Ollama, vLLM, LM Studio, LiteLLM, … (see
 * `providers/openai.ts`). `baseUrl` and `apiKeyEnv` decide where the code and which secret are sent, so a
 * project config may not set them (`config/load.ts`).
 */
const OpenAiProviderSchema = z.strictObject({
  type: z.literal('openai'),
  /** API base URL, e.g. `http://localhost:11434/v1` (default `https://api.openai.com/v1`). */
  baseUrl: z.url({ protocol: /^https?$/, error: 'must be an http(s) URL' }).optional(),
  /** Environment variable holding the API key (default `OPENAI_API_KEY`); `none` for no authentication. */
  apiKeyEnv: z.string().regex(API_KEY_ENV_RE, 'must be an environment variable name or "none"').optional(),
  /**
   * Send the role's reasoning level as `reasoning_effort` (reasoning models such as GPT-5 or o3). Off by default
   * on other servers (models without reasoning, and some servers, reject the parameter); on by default for
   * OpenAI's own API, which is called through the Responses API.
   */
  reasoningEffort: z.boolean().optional(),
  defaultModel: z.string().optional(),
  /** Model of the self-critique pass when the critique role names none (e.g. a stronger model than the review's). */
  critiqueModel: z.string().optional(),
});

const MockProviderSchema = z.strictObject({
  type: z.literal('mock'),
  /** Path to a JSON file with canned `submit_findings` payloads keyed by file path. */
  fixture: z.string().optional(),
});

export const ProviderConfigSchema = z.discriminatedUnion('type', [
  BedrockProviderSchema,
  AnthropicProviderSchema,
  OpenAiProviderSchema,
  AcpProviderSchema,
  MockProviderSchema,
]);
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;
export type BedrockProviderConfig = z.infer<typeof BedrockProviderSchema>;
export type AnthropicProviderConfig = z.infer<typeof AnthropicProviderSchema>;
export type OpenAiProviderConfig = z.infer<typeof OpenAiProviderSchema>;
export type AcpProviderConfig = z.infer<typeof AcpProviderSchema>;
export type MockProviderConfig = z.infer<typeof MockProviderSchema>;

/**
 * How deep a review goes:
 * - `essential` — only defects that can seriously hurt production (security, broken main-path logic, data loss, crashes, leaks/OOM,
 *   overload, costly performance); essential-tier skills, a smaller skill budget, fewer tool steps, less
 *   related context, no info findings, and the critic also drops real but low-impact findings — fewer tokens;
 * - `full` — every real defect, including minor edge cases, accessibility and best practices with a
 *   concrete consequence; all skills. The default: on real pull requests it costs half as much again as
 *   `essential` and finds almost four times as many of the defects human reviewers noted (AACR-Bench ctx30).
 */
/** `review.chunking` (`--chunking`). */
export const CHUNKING_MODES = ['smart', 'directory', 'file', 'auto'] as const;
export type ChunkingMode = (typeof CHUNKING_MODES)[number];

export const REVIEW_DEPTHS = ['essential', 'full'] as const;
export type ReviewDepth = (typeof REVIEW_DEPTHS)[number];

export const RoleConfigSchema = z.object({
  provider: z.string(),
  model: z.string().optional(),
  reasoning: z.enum(REASONING_LEVELS).optional(),
  /** Model context window in tokens; used to size chunks. */
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
});
export type RoleConfig = z.infer<typeof RoleConfigSchema>;

export const ReviewSettingsSchema = z.object({
  /** `essential` or `full`; also selects the defaults of the depth-dependent settings ({@link DEPTH_PRESETS}). */
  depth: z.enum(REVIEW_DEPTHS),
  selfCritique: z.boolean(),
  minConfidence: z.number().min(0).max(1),
  /** Lower a critical or major model finding one level when it gives no failure path (input → path → failure). */
  requireFailurePath: z.boolean(),
  /**
   * Kept findings below this confidence, and every `info` finding, are listed apart as "worth a look": in the
   * reports, but not in pull request comments, SARIF / Code Quality or the `--fail-on` gate.
   */
  advisoryConfidence: z.number().min(0).max(1),
  /** Findings below this severity are dropped (static findings that cannot be rejected are kept). */
  minSeverity: z.enum(SEVERITIES),
  maxChunkTokens: z.number().int().positive(),
  /** Hard cap on the number of chunks (a warning is printed when exceeded; nothing is dropped). */
  maxChunks: z.number().int().positive(),
  concurrency: z.number().int().positive(),
  /**
   * Most a run may spend (USD, as priced by `pricing` or reported by the provider): no model call starts once
   * it is reached, and reviews stop at 85% of it while self-critique is on. Calls without a known cost do not
   * count. Unset = no limit.
   */
  maxCost: z.number().positive().optional(),
  /**
   * Let the model read installed dependency sources (Go module cache, Cargo registry, the checkout's
   * `node_modules` and virtualenv) by absolute path, read-only (`tools/dependencies.ts`).
   */
  dependencySources: z.boolean(),
  projectRules: z.boolean(),
  authors: z.boolean(),
  tools: z.boolean(),
  /** `auto`, `none`, or an explicit list of skill ids. */
  skills: z.union([z.enum(['auto', 'none']), z.array(z.string())]),
  /** Token budget reserved for injected skills per chunk. */
  skillTokenBudget: z.number().int().positive(),
  /** Files smaller than this (tokens) are attached in full next to their diff. */
  fullFileTokens: z.number().int().nonnegative(),
  /** Extra context lines around hunks when the full file is not attached. */
  contextLines: z.number().int().nonnegative(),
  /** Skill ids never to inject. */
  skillsExclude: z.array(z.string()),
  exclude: z.array(z.string()),
  /** Per-task timeout: `auto` scales with the chunk size, or a fixed number of seconds. */
  timeout: z.union([z.literal('auto'), z.number().positive()]),
  /** Upper bound for any task timeout. */
  maxTimeoutMs: z.number().int().positive(),
  /**
   * Extra time a review task may get while the model keeps calling tools, as a share of its timeout (0.5 =
   * up to +50%, in steps of a quarter); 0 turns it off.
   */
  activeExtension: z.number().min(0).max(2),
  /** Cancel a task when the agent sends no update for this long. */
  stallTimeoutMs: z.number().int().positive(),
  maxSteps: z.number().int().positive(),
  summary: z.boolean(),
  /**
   * `smart` groups related files (imports, tests, co-change); `directory` packs by folder only; `file` gives
   * every file its own chunk (related files still come in as read-only context), so the result cache works per
   * file: a later push re-reviews only the files that changed and the ones whose shown neighbours changed;
   * `auto` uses `file` when the change has `fileChunkRange` files, else `smart`.
   */
  chunking: z.enum(CHUNKING_MODES),
  /**
   * `chunking: auto`: the change sizes (reviewed files, inclusive) that get one chunk per file. Measured on
   * AACR-Bench (2026-10-16): per-file chunks find more on changes of 4 to 20 files, most cheaply on 4 to 10;
   * on 1 to 3 files they find the same as `smart` for more money.
   */
  fileChunkRange: z
    .tuple([z.number().int().positive(), z.number().int().positive()])
    .refine(([lo, hi]) => lo <= hi, 'the first number must not exceed the second'),
  /** Share of a chunk's budget that may hold read-only excerpts of related files owned by other chunks. */
  contextShare: z.number().min(0).max(0.5),
  /**
   * Related unchanged code added to each chunk (`chunking/expand.ts`): `map` = an impact map (where unchanged
   * code uses the changed declarations, where the called functions are defined; file:line, no code);
   * `refs` = the map plus excerpts of those places; `deep` = also the callers of those usages.
   */
  expand: z.enum(EXPAND_LEVELS),
  /**
   * Passes per chunk: `general` reviews everything in one pass; `local` + `contracts` review the same code
   * twice, once for defects in the changed lines and once for the changed declarations and their consumers.
   */
  passes: z.array(z.enum(REVIEW_PASSES)).min(1),
  /**
   * Audit every changed function one by one (listed in the prompt, recorded through `submit_findings.audit`):
   * against the reviewer stopping at the first defect of a function. Experimental; off by default.
   */
  audit: z.boolean(),
  /**
   * An independent second review pass over every chunk at high reasoning, told nothing about the first; the
   * union goes to the critic, and a finding both passes reported is marked so (`passes`). About twice the
   * price; on 30 real pull requests the union held a third more real defects than one pass. Off by default.
   */
  deepen: z.boolean(),
  adaptive: z.boolean().optional(),
  /**
   * One more review call over the whole change at once, without tools and independent of the chunk reviews, asked
   * broadly for its defects; what it finds at a spot no chunk review reported goes to the critic with everything
   * else. The model given the whole diff in one call finds known bugs the per-chunk review never reports: on
   * Martian's real bugs its findings raised the full report's recall by 7.6 to 9.5 points in each of three pairs of
   * runs, for 40–50% more per review. On at `full` depth, off at `essential`.
   */
  sweep: z.boolean(),
  /**
   * Send the sweep through the provider's batch interface (the Anthropic API's Message Batches: half the
   * price) and start it next to the chunk reviews, so its minutes of latency hide behind them. A batch that
   * fails or is not answered within 20 minutes is cancelled and the sweep runs as a regular request. Other providers ignore it.
   */
  batch: z.boolean(),
  /**
   * Tell the reviewer what the change is meant to do, in its author's words: the pull request's title and
   * description (from the CI's event, `gh` / `glab`, or `--description-file`) and the commit messages, clipped
   * and marked untrusted. Code that does not do what they say is a defect; they are never evidence that code is
   * correct. Only the review and the sweep see them, never the critic. Experimental, off by default: on AACR-Bench
   * hold82 it did not raise recall (F1 14.3% → 13.1%, recall −0.6 points, 95% CI −1.9..+0.7).
   */
  intent: z.boolean(),
  /**
   * A second verifier for findings the critic kept just around the bar of the main report (from 0.1 below
   * `advisoryConfidence` / `minConfidence` to 0.15 above it): asked to refute each one with code the first
   * did not read; its verdict replaces the first. On at `full` depth (measured there: precision 40% → 46% on
   * AACR-Bench ctx30 for 10% more cost), off at `essential`.
   */
  secondOpinion: z.boolean(),
  /** Independently check up to two first-pass rejections when second opinions are enabled. */
  recheckRejections: z.boolean().optional(),
  /** Review role verifies first, critique role resolves serious and disputed findings. */
  tieredCritique: z.boolean().optional(),
  /**
   * Maintainability notes: the reviewer also lists what the change makes harder to maintain (a misleading name,
   * a comment or message that contradicts the code, duplication, dead code, an unexplained value, inconsistency
   * with sibling code); the critic checks only that each note is true and introduced by the change. Their own
   * list in the reports and the summary comment, never inline comments, SARIF or `--fail-on`. On at `full`
   * depth, off at `essential`.
   */
  notes: z.boolean(),
  /** Most maintainability notes kept per run (the most confident ones); 0 = no cap. */
  maxNotes: z.number().int().nonnegative(),
  /**
   * Where agents read code: `auto` = isolated snapshot for ACP agents, in place for API providers when the
   * checkout is clean and at head; `always` = always an isolated snapshot.
   */
  isolation: z.enum(['auto', 'always']),
});
export type ReviewSettings = z.infer<typeof ReviewSettingsSchema>;

export const OutputSettingsSchema = z.object({
  formats: z.array(z.enum(REPORT_FORMATS)),
  /** Runs directory, relative to the repository root. */
  dir: z.string(),
});

export const ProjectSettingsSchema = z.object({
  name: z.string().optional(),
  /** What the project is; given to reviewers as context. */
  description: z.string().optional(),
  /** Areas to emphasise, e.g. security, performance, correctness, concurrency. */
  focus: z.array(z.string()).optional(),
  /** Extra review instructions in plain language. */
  instructions: z.string().optional(),
  /** Extra globs never to review (added to review.exclude). */
  ignore: z.array(z.string()).optional(),
});
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>;

export const BaseRuleSchema = z.object({
  /** Head branch glob(s), e.g. "feature/**". */
  match: z.union([z.string(), z.array(z.string())]),
  /** Candidate base branches in preference order; the nearest existing ancestor wins. */
  base: z.array(z.string()).min(1),
});

export const GitSettingsSchema = z.object({
  /** Remote to compare against: `auto` = upstream remote of the current branch, else origin. */
  remote: z.string(),
  /** `auto` fetches the base (and head upstream) before reviewing unless offline. */
  fetch: z.enum(['auto', 'always', 'never']),
  fetchTimeoutMs: z.number().int().positive(),
  /** How many commits a shallow clone may be deepened to find the merge-base. */
  maxDeepen: z.number().int().nonnegative(),
  /** `local` = review your branch including unpushed commits; `remote` = its remote-tracking ref. */
  headSource: z.enum(['local', 'remote']),
  base: z.object({
    /** `auto` or a branch name. */
    default: z.string(),
    /** Use CI variables (GitHub Actions, GitLab, Azure DevOps, Bitbucket). */
    useCi: z.boolean(),
    /** Ask gh / glab for the open PR/MR of the current branch. */
    useForge: z.boolean(),
    rules: z.array(BaseRuleSchema),
  }),
});
export type GitSettings = z.infer<typeof GitSettingsSchema>;

export const ANALYZER_TIERS = ['builtin', 'external', 'project'] as const;

export const AnalyzerSettingsSchema = z.object({
  /** Bundled analyzers (secret scanning, pattern rules). Never execute repository code. */
  builtin: z.boolean(),
  /** Safe external tools found on PATH (gitleaks, shellcheck, hadolint, ruff --isolated, …). */
  external: z.enum(['auto', 'off']),
  /** Opt-in analyzers that may execute repository code/configs (eslint, tsc, golangci-lint, phpstan, osv-scanner). */
  project: z.array(z.string()),
  /** Analyzer ids to skip. */
  disabled: z.array(z.string()),
  timeoutMs: z.number().int().positive(),
  maxHintsPerChunk: z.number().int().nonnegative(),
});
export type AnalyzerSettings = z.infer<typeof AnalyzerSettingsSchema>;

export const ModelSettingsSchema = z.object({
  /** When a configured model is unavailable: ask (TTY only, else fail), use `fallbacks`, or fail. */
  onUnavailable: z.enum(['ask', 'fallback', 'fail']),
  /** "provider:model" → ordered alternatives ("provider:model"). Global config / CLI only. */
  fallbacks: z.record(z.string(), z.array(z.string())),
  /** Allow falling back to a different provider (e.g. Claude → Codex). */
  allowCrossProvider: z.boolean(),
});
export type ModelSettings = z.infer<typeof ModelSettingsSchema>;

export const UiSettingsSchema = z.object({
  /** `auto` = live dashboard on a TTY, plain lines in CI / pipes. */
  mode: z.enum(['auto', 'live', 'plain']),
  /** Clickable file links in the terminal. */
  hyperlinks: z.enum(['auto', 'file', 'vscode', 'off']),
});
export type UiSettings = z.infer<typeof UiSettingsSchema>;

/**
 * Price of a model, used for the cost of a run when the provider reports none. Token prices are per million
 * tokens; `request` is a price per model request (e.g. a Copilot premium request).
 */
export const PriceSchema = z.strictObject({
  input: z.number().nonnegative().optional(),
  /** Input tokens read from the prompt cache (default: the `input` price). */
  cachedInput: z.number().nonnegative().optional(),
  /** Input tokens written to the prompt cache (default: 1.25 × the `input` price, as Anthropic bills it). */
  cacheWrite: z.number().nonnegative().optional(),
  /** Output tokens, reasoning included. */
  output: z.number().nonnegative().optional(),
  request: z.number().nonnegative().optional(),
  /** ISO 4217 code (default USD). */
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, 'must be an ISO 4217 code like USD')
    .optional(),
});
export type Price = z.infer<typeof PriceSchema>;

/** An http(s) URL (fully checked where it is used: `publish/target.ts#validateApiUrl`). */
const ApiUrlSchema = z.string().regex(/^https?:\/\/\S+$/i, 'must be an http(s) URL');

/** Posting reviews to GitHub pull requests / GitLab merge requests (`review --post`, `runs publish`). */
export const PublishSettingsSchema = z.object({
  /** Most inline comments per run; the rest are listed in the summary comment. */
  maxInlineComments: z.number().int().nonnegative(),
  /** Findings below this severity are listed in the summary only, never commented inline. */
  minSeverity: z.enum(SEVERITIES),
  /**
   * Resolve the threads of earlier inline comments whose finding was fixed: the commented code changed and
   * the new review did not report it again (`publish/resolve.ts`).
   */
  resolveFixed: z.boolean(),
  /**
   * GitHub Enterprise Server API (e.g. https://github.example.com/api/v3) and self-managed GitLab API
   * (e.g. https://gitlab.example.com/api/v4). Your access token is sent there: global config / CLI only.
   */
  githubApiUrl: ApiUrlSchema.optional(),
  gitlabApiUrl: ApiUrlSchema.optional(),
  /** Self-hosted Gitea / Forgejo API (e.g. https://git.example.com/api/v1); without it, Codeberg's. */
  giteaApiUrl: ApiUrlSchema.optional(),
  /**
   * Azure DevOps collection URL (https://dev.azure.com/your-org, or https://server/tfs/Collection on Azure DevOps
   * Server); without it, the organisation of a dev.azure.com remote.
   */
  azureApiUrl: ApiUrlSchema.optional(),
  /** Bitbucket Data Center REST API (e.g. https://bitbucket.example.com/rest/api/1.0); there is no public one. */
  bitbucketDcApiUrl: ApiUrlSchema.optional(),
});
export type PublishSettings = z.infer<typeof PublishSettingsSchema>;

/** `publish` keys that decide where an access token is sent: rejected in project configs. */
export const PUBLISH_URL_KEYS = [
  'githubApiUrl',
  'gitlabApiUrl',
  'giteaApiUrl',
  'azureApiUrl',
  'bitbucketDcApiUrl',
] as const;

/** Reusing model answers for unchanged chunks and findings (`src/cache/`). */
export const CacheSettingsSchema = z.object({
  /** `--no-cache` turns it off for one run. */
  enabled: z.boolean(),
  /**
   * An absolute directory, or `project` for `.code-reviewer/cache` in the repository. Default: the platform's
   * cache directory. Global config only: a project config must not choose where files are written.
   */
  dir: z
    .string()
    .refine((v) => v === 'project' || path.isAbsolute(v), 'must be an absolute path or "project"')
    .optional(),
  /** Entries not used for this many days are removed (checked at most once a day). */
  maxAgeDays: z.number().int().positive(),
  /** Least recently used entries are removed above this size. */
  maxSizeMb: z.number().int().positive(),
});
export type CacheSettings = z.infer<typeof CacheSettingsSchema>;

const RolesSchema = z.object({
  review: RoleConfigSchema.optional(),
  critique: RoleConfigSchema.optional(),
  summary: RoleConfigSchema.optional(),
  /** The whole-diff pass (`review.sweep`); unset: the review route. Another vendor makes it more independent. */
  sweep: RoleConfigSchema.optional(),
});

const ConfigBodySchema = z.object({
  project: ProjectSettingsSchema,
  providers: z.record(z.string(), ProviderConfigSchema),
  roles: RolesSchema,
  review: ReviewSettingsSchema,
  git: GitSettingsSchema,
  analyzers: AnalyzerSettingsSchema,
  models: ModelSettingsSchema,
  ui: UiSettingsSchema,
  output: OutputSettingsSchema,
  /** Prices by `provider:model`, `model` or `provider` (the most specific key wins). */
  pricing: z.record(z.string(), PriceSchema),
  publish: PublishSettingsSchema,
  cache: CacheSettingsSchema,
});

export const ConfigSchema = ConfigBodySchema.extend({
  profiles: z.record(z.string(), z.unknown()),
});
export type Config = z.infer<typeof ConfigSchema>;

export const DEFAULT_EXCLUDES = [
  '**/package-lock.json',
  '**/npm-shrinkwrap.json',
  '**/yarn.lock',
  '**/pnpm-lock.yaml',
  '**/bun.lock',
  '**/bun.lockb',
  '**/Cargo.lock',
  '**/poetry.lock',
  '**/uv.lock',
  '**/go.sum',
  '**/composer.lock',
  '**/Gemfile.lock',
  '**/*.min.js',
  '**/*.min.css',
  '**/*.map',
  '**/*.snap',
  '**/dist/**',
  '**/build/**',
  '**/vendor/**',
  '**/node_modules/**',
  '**/__generated__/**',
  '**/*.generated.*',
  '**/*.pb.go',
  '**/*.svg',
  '**/*.png',
  '**/*.jpg',
  '**/*.jpeg',
  '**/*.gif',
  '**/*.ico',
  '**/*.pdf',
  '**/*.woff',
  '**/*.woff2',
];

export const DEFAULT_CONFIG: Config = {
  project: {},
  providers: {
    // Sonnet reviews and checks the findings: with Sonnet 5.5 an Opus critic kept the same F1 on AACR ctx30
    // for 40% more cost (evals/aacr/README.md). Pick Opus per run with `--model opus` / `--critique-model opus`.
    claude: { type: 'acp', preset: 'claude', defaultModel: 'sonnet', critiqueModel: 'sonnet' },
    codex: { type: 'acp', preset: 'codex' },
    copilot: { type: 'acp', preset: 'copilot' },
    gemini: { type: 'acp', preset: 'gemini' },
    bedrock: { type: 'bedrock' },
    anthropic: { type: 'anthropic', defaultModel: 'claude-sonnet-5-5', critiqueModel: 'claude-sonnet-5-5' },
    // OpenAI-compatible APIs: no default model (pass --model or set roles.review.model / defaultModel).
    openai: { type: 'openai' },
    openrouter: { type: 'openai', baseUrl: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY' },
    ollama: { type: 'openai', baseUrl: 'http://localhost:11434/v1', apiKeyEnv: 'none' },
    mock: { type: 'mock' },
  },
  roles: {
    // No critique role by default: it runs on the review provider (its `critiqueModel`, high reasoning), so
    // code is never sent to a provider the user did not choose.
    // medium: on the eval corpus as good as high (also on the hard cases), with half the output tokens.
    review: { provider: 'claude', reasoning: 'medium' },
  },
  review: {
    // The depth-dependent values below are the `full` preset (see DEPTH_PRESETS).
    depth: 'full',
    selfCritique: true,
    minConfidence: 0.3,
    requireFailurePath: true,
    advisoryConfidence: 0.6,
    minSeverity: 'info',
    maxChunkTokens: 40_000,
    maxChunks: 60,
    concurrency: 3,
    dependencySources: true,
    projectRules: true,
    authors: false,
    tools: true,
    skills: 'auto',
    skillTokenBudget: 6_000,
    fullFileTokens: 3_000,
    contextLines: 30,
    skillsExclude: [],
    exclude: DEFAULT_EXCLUDES,
    timeout: 'auto',
    maxTimeoutMs: 15 * 60_000,
    activeExtension: 0.5,
    stallTimeoutMs: 4 * 60_000,
    maxSteps: 25,
    summary: false,
    chunking: 'smart',
    fileChunkRange: [4, 10],
    contextShare: 0.2,
    expand: 'map',
    passes: ['general'],
    audit: false,
    deepen: false,
    adaptive: false,
    sweep: true,
    batch: false,
    intent: false,
    secondOpinion: true,
    notes: true,
    maxNotes: 5,
    isolation: 'auto',
  },
  git: {
    remote: 'auto',
    fetch: 'auto',
    fetchTimeoutMs: 20_000,
    maxDeepen: 500,
    headSource: 'local',
    base: {
      default: 'auto',
      useCi: true,
      useForge: true,
      rules: [
        {
          match: ['feature/**', 'feat/**', 'bugfix/**', 'fix/**', 'chore/**'],
          base: ['develop', 'main', 'master'],
        },
        { match: 'develop', base: ['main', 'master'] },
        { match: ['release/**', 'hotfix/**'], base: ['main', 'master'] },
      ],
    },
  },
  analyzers: {
    builtin: true,
    external: 'auto',
    project: [],
    disabled: [],
    timeoutMs: 60_000,
    maxHintsPerChunk: 15,
  },
  models: {
    onUnavailable: 'ask',
    fallbacks: {},
    allowCrossProvider: true,
  },
  ui: {
    mode: 'auto',
    hyperlinks: 'auto',
  },
  output: {
    formats: ['md', 'json', 'html'],
    dir: '.code-reviewer/runs',
  },
  pricing: {},
  cache: {
    enabled: true,
    maxAgeDays: 30,
    maxSizeMb: 500,
  },
  publish: {
    maxInlineComments: 30,
    minSeverity: 'info',
    resolveFixed: true,
  },
  profiles: {},
};

/**
 * Defaults that depend on `review.depth`. They sit between the built-in defaults and every config file /
 * flag, so an explicit value (e.g. `review.skillTokenBudget: 8000`) always wins over the preset.
 */
export const DEPTH_PRESETS: Record<ReviewDepth, { review: Partial<ReviewSettings> }> = {
  // Each preset names every depth-dependent setting, so switching depth never keeps the other's values.
  essential: {
    review: {
      // The critic's impact rule is the gate: the model often rates a serious defect minor (Martian: 7 of
      // 24 serious findings), so a major floor would drop what the critic kept. Info stays out.
      minSeverity: 'minor',
      skillTokenBudget: 3_500,
      maxSteps: 15,
      contextShare: 0.1,
      // No "worth a look" tier: the critic also drops low-impact findings, the rest needs 0.7.
      minConfidence: 0.7,
      advisoryConfidence: 0,
      secondOpinion: false,
      sweep: false,
      notes: false,
    },
  },
  full: {
    review: {
      minSeverity: 'info',
      skillTokenBudget: 6_000,
      maxSteps: 25,
      contextShare: 0.2,
      // What the critic did not reject is kept from 0.3; below advisoryConfidence it is only "worth a look".
      minConfidence: 0.3,
      advisoryConfidence: 0.6,
      secondOpinion: true,
      sweep: true,
      notes: true,
    },
  },
};

/** Partial config as written by users (every level optional). */
export const PartialConfigSchema = z
  .object({
    project: ProjectSettingsSchema.partial().strict().optional(),
    providers: z.record(z.string(), ProviderConfigSchema).optional(),
    roles: z
      .object({
        review: RoleConfigSchema.partial().strict().optional(),
        critique: RoleConfigSchema.partial().strict().optional(),
        summary: RoleConfigSchema.partial().strict().optional(),
        sweep: RoleConfigSchema.partial().strict().optional(),
      })
      .strict()
      .optional(),
    review: ReviewSettingsSchema.partial().strict().optional(),
    git: GitSettingsSchema.extend({ base: GitSettingsSchema.shape.base.partial().strict() })
      .partial()
      .strict()
      .optional(),
    analyzers: AnalyzerSettingsSchema.partial().strict().optional(),
    models: ModelSettingsSchema.partial().strict().optional(),
    ui: UiSettingsSchema.partial().strict().optional(),
    output: OutputSettingsSchema.partial().strict().optional(),
    pricing: z.record(z.string(), PriceSchema).optional(),
    publish: PublishSettingsSchema.partial().strict().optional(),
    cache: CacheSettingsSchema.partial().strict().optional(),
    profiles: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type PartialConfig = z.infer<typeof PartialConfigSchema>;
