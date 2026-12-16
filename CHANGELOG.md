# Changelog

## Unreleased

- Experimental `--adaptive` repeats selected chunks and checks severity downgrades. Dry runs explain
  the selection and include second-pass prompts in the estimate. `--quick` is an alias for `--essential`.
- Impact maps prioritize removed and changed signatures across files. The second verifier's cache
  includes the first verdict. Markdown and HTML show severity changes and both verifier reasons.
- Eval comparisons can enforce maximum recall and precision drops on matching case sets.
- Updated provider and tooling dependencies, MCP annotations and Secretlint rules. Package checks
  cover the public JavaScript API and bundled ast-grep on Alpine Linux.

## 0.13.1 — 2026-11-11

### Packaging

- The npm page links to the project website (`homepage` in `package.json`).

### Dependencies

- All direct dependencies updated to their latest releases (ACP SDK 2.0.2, `ai` 7.0.154 with its providers, AWS
  credential providers 3.1157.0, MCP SDK 2.4.0, secretlint 13.1.0, execa 10.2.1, gpt-tokenizer 4.1.0,
  es-module-lexer 3.0.4; ast-grep 0.51.0), still pinned to exact versions; vitest 5.0.5, Biome 2.6.3 and the
  CodeQL action 4.39.1 too. With execa 10.2.0 a git command that exceeds its output limit is killed instead of
  being left running. ACP SDK 2.0 moved the turn's token usage out of the stable schema, so the ACP provider
  imports its unstable entry. tsdown stays on 0.23.1: 0.23.2 builds declarations only with TypeScript 7.1 beta.

## 0.13.0 — 2026-10-18

### Quality

- **`--essential` finds more than twice as many real bugs.** On Martian's 50 PRs it found 8% of the known bugs
  (1 of 12 critical): the model rates many serious bugs minor and left them out, and the `major` floor dropped
  those the critic had kept as serious. Its scope now names logic errors that break a feature on its normal
  path, the reviewer reports every plausible serious defect for the critic to check (as at full depth), and
  essential's `minSeverity` is `minor` (info stays out; the critic still rejects real but low-impact findings).
  Martian, Opus 4.5 judge: recall 8.2 → 19.0%, precision 86.7 → 93.8%, F1 15.0 → 31.6, 3 of 12 critical, at the
  same cost ([2026-10-18](evals/martian/judgings/2026-10-18/README.md)).

### Docs

- **Project website** on GitHub Pages (`website/`): what it is, how it works, the skills catalog, benchmarks,
  a demo run and CI setup.
- **Benchmarks:** 0.12.0 measured on Martian through the Anthropic API (full report F1 59.1, posted report 78%
  precise, `--deepen` 72% of the bugs), recall by bug category, and the API judge checked against `claude -p`.

## 0.12.0 — 2026-10-16

### Cost

- **`--batch`** (`review.batch`, Anthropic API): the sweep goes out as a Message Batches request at half the
  price, started next to the chunk reviews so its latency hides behind them. A batch that fails or is not
  answered in 20 minutes is cancelled and the sweep runs as a regular request; Ctrl+C cancels it too. Its
  thinking settings follow the model, as for a regular request. The sweep is about 30% of a run's cost
  (`run.stages` on Martian), so a run costs about 15% less. Batch usage is priced at half the token rates.
- **The sweep is cached.** Reviewing the same change again (a re-run, a CI retry) reused the chunk reviews and the
  critic's verdicts but still called the model for the whole-diff sweep. Its answer is now cached by its prompt
  and route, so an unchanged change costs no model call at all; `run.sweep.cached` counts the parts reused.
- **Usage by stage.** `run.stages` gives the tokens and known cost of the chunk reviews, the sweep, the critic
  and the notes check, so a run shows where its money went (`runs show --json`).
- **One chunk per file** (`--chunking file`, `review.chunking: file`). Packing small files into one chunk
  means a new commit to any of them re-reviews them all, since the chunk is what the cache keys on. In this mode
  each file is its own chunk, still shown its related files as context, and a later push re-reviews only the
  files that changed and those that show a changed file. The first review makes more calls, so `smart` stays
  the default.
- **`--chunking auto`** (`review.chunking: auto`) gives one chunk per file to changes of `review.fileChunkRange`
  reviewed files (default 4 to 10) and packs the rest with `smart`, where per-file chunks found nothing more. On
  Martian's 50 PRs: main report recall +2.5 points and F1 +2.3 for 1.36 times the cost; full report recall +5,
  F1 unchanged. `smart` stays the default.

## 0.11.1 — 2026-10-15

### Security

- **Files are read through the descriptor that was checked.** Reading a file of the reviewed checkout (a
  finding's lines, fingerprints, project rules, skills, manifests, the files of `code-reviewer files`) opened
  it after a separate size and type check, so a file swapped in between (for a symlink out of the repository,
  a FIFO or a larger file) could slip through. Now one descriptor is opened without following symlinks, checked
  and read (`src/util/files.ts`); `init` appends to `.gitignore` the same way.
- **SARIF text escapes backslashes**, so `\[text\](url)` in a finding can no longer form a link in viewers
  such as GitHub code scanning.
- **The cache in the shared temp dir is private**: it must be a real directory owned by the user and is closed
  to others, so another local user cannot create it first and read the cached results.

### Fixes

- A package `exports` target with several `*` now has every one replaced, as Node does.

## 0.11.0 — 2026-10-15

### Bitbucket Cloud

- **Reviews can be posted to Bitbucket Cloud pull requests** (`--forge bitbucket`, detected from a
  `bitbucket.org` remote or Bitbucket Pipelines): inline comments on the new-side line, a summary comment
  updated in place, de-duplication by fingerprint. `BITBUCKET_TOKEN` is an API token with `BITBUCKET_EMAIL`
  (Basic) or a repository / workspace access token (bearer); app passwords are gone. Bitbucket's API returns no
  commit for a comment, so fixed findings are listed in the summary rather than resolved, and suggestions are
  shown as text. Report links work for these remotes; `docs/ci.md` has the Pipelines step. The API client
  now pages through `{ values, next }` bodies as well as `Link` headers.

### Azure DevOps

- **Reviews can be posted to Azure DevOps pull requests** (`--forge azure`, detected from a `dev.azure.com`
  / `visualstudio.com` remote or Azure Pipelines): inline threads on the new-side lines, a summary thread
  updated in place, de-duplication by fingerprint. `AZURE_DEVOPS_TOKEN` (a personal access token) or
  `SYSTEM_ACCESSTOKEN` mapped from `System.AccessToken`; the organisation's API from the remote, from
  `SYSTEM_TEAMFOUNDATIONCOLLECTIONURI`, from `publish.azureApiUrl` or `--api-url` (Azure DevOps Server).
  Threads record no commit, so fixed findings stay in the summary and suggestions are shown as text. Report
  links work for these remotes; `docs/ci.md` has the pipeline.

### Bitbucket Data Center

- **Reviews can be posted to Bitbucket Data Center (and Server) pull requests** (`--forge bitbucket-dc`,
  detected from an `/scm/KEY/slug` or port-7999 remote): inline comments on the new-side line, a summary
  comment updated in place, de-duplication by fingerprint. `BITBUCKET_DC_TOKEN` is an HTTP access token
  (bearer); the API is `publish.bitbucketDcApiUrl` in the global config or `--api-url`. Comments are ours when
  their author is the `X-AUSERNAME` user (`BITBUCKET_DC_USERNAME` when a proxy drops the header). Jenkins and
  Bamboo need `--pr`; `docs/ci.md` has both. Report links work for these remotes. Not yet tried against a live
  instance.
- A remote on any host other than bitbucket.org is no longer taken for Bitbucket Cloud.

### Review

- **The sweep can run on another model** (`roles.sweep`, `--sweep-provider`, `--sweep-model`): for example a
  second vendor's model reads the whole change, for a more independent second look. Unset, it keeps the
  review's route as before. Measured on AACR-Bench ctx30, a gpt-5.6-terra sweep added F1 +0.9 where the
  Sonnet sweep adds +2.1, so the default stays on the review's model.
- **OpenAI's own API goes through the Responses API.** GPT-5.6 and later refused the review's tools on chat
  completions ("Function tools with reasoning_effort are not supported"), so the `openai` provider failed with
  them. On `api.openai.com` it now uses the Responses API and sends the role's reasoning level by default
  (`reasoningEffort: false` turns that off); other OpenAI-compatible servers keep chat completions.

### Forges

- A rejected token on Gitea, Bitbucket Cloud, Bitbucket Data Center or Azure DevOps now reports the token
  variable to check, instead of the pull request's raw 401.
- The Gitea adapter was checked against a live Gitea 1.24: inline comments, the summary updated in place,
  de-duplication on a re-run and "no longer reported" after a fix commit.

### Evaluation

- Benchmarks now run on the Anthropic API (`--provider anthropic`): on AACR-Bench ctx30 it costs 2.6 times less
  than Claude Code over ACP, with F1 1.8 points lower (not significant). The reviewer at high reasoning lost
  precision on both paths, so medium stays the default. `BENCHMARKS.md` and `evals/aacr/README.md` have the
  numbers, including the cross-vendor sweep.

### Cost

- **Anthropic's current models are priced in.** A run on the Anthropic API, Bedrock or Vertex now shows its
  cost without a `pricing` entry: Fable 5.1, Opus 5.5 and 5, Sonnet 5.5, 5 and 4.6, Haiku 5.5 and 4.5, at the
  official rates of 2026-10-14 (input, cache read, cache write, output). A `pricing` entry for the same key
  still wins; Haiku 5.5's long-prompt rate is not modelled, so its cost is a lower bound.

## 0.10.0 — 2026-10-14

### Gitea, Forgejo and Codeberg

- **Reviews can be posted to Gitea, Forgejo and Codeberg pull requests** (`--forge gitea`, detected from a
  `gitea` / `forgejo` / `codeberg.org` remote or Gitea / Forgejo Actions): inline comments in one review, a
  summary comment updated in place, de-duplication by fingerprint; `GITEA_TOKEN` / `FORGEJO_TOKEN`;
  `publish.giteaApiUrl` (global config) or `--api-url` for a self-hosted instance, Codeberg's API without
  it. In Actions the token goes to the instance's own API, never to GitHub's. The Gitea API offers no
  applicable suggestion blocks and no thread resolution, so fixes are shown as text and fixed findings stay in
  the summary. Report links work for these remotes; `docs/ci.md` has the workflow.

### Internal

- The forge-specific parts of publishing (labels, APIs, tokens, CI variables, repository patterns,
  suggestion fences, adapters) live in one registry, `src/publish/forges.ts`; adding a forge is one entry
  plus its adapter. No change in behaviour.

### Review quality

- **Path-scoped project rules.** Besides the root rule files (`CLAUDE.md`, `AGENTS.md`, `.cursorrules`,
  `REVIEW.md`, `.github/copilot-instructions.md`), the review now reads the rule files other tools scope to
  part of the tree and gives each chunk only the ones that match its files: `.cursor/rules/*.mdc` (`globs:` in
  the frontmatter, `alwaysApply: true` for everywhere), `.github/instructions/*.instructions.md` (`applyTo:`),
  our own `.code-reviewer/rules/*.md` (`paths:`), and an `AGENTS.md` or `CLAUDE.md` in a subdirectory for the
  files under it. Frontmatter is stripped; unsafe globs are refused like any other untrusted glob; nothing is
  read from dependency directories; in a diff review the files come from the base commit, so a change cannot
  bring its own rules. `plan.projectRules` lists every rule file used.

### Evaluation

- **The funnel.** `run.funnel` in `run.json` counts what each stage let through — reported by the reviewers,
  kept by validation and dedupe, the critic's verdicts, dropped by the thresholds, the main / "worth a look" /
  notes split — and `evals/aacr/funnel.py` sums it over a benchmark run with tool calls per chunk and the
  reviewer's confidence spread. First reading (hold82 and ctx30, 2026-10-14): the critic rejects 9–11% of the
  reported findings and the other stages almost nothing; the reviewer reports about 3 findings per chunk and
  makes 0.4 tool calls per chunk. Recall is lost inside the review call, before any filter.

## 0.9.0 — 2026-10-14

### Review quality

- **The sweep is on at full depth.** After the chunk reviews, one more call reads the whole change at once,
  without tools, for the defects they missed (`review.sweep`, since 0.8.0 opt-in as `--sweep`). On Martian's
  real bugs its findings raised the full report's recall by 7.6 to 9.5 points in each of three pairs of runs
  (F1 +0.7 to +2.8), level with the leaderboard's top tools under one judge; on AACR-Bench, mostly reviewers'
  remarks, it adds about 1 F1 point. It costs 40–50% more per review, so it stays off at `essential`;
  `--no-sweep` (`review.sweep: false`) leaves it out at full depth. A size rule was considered and dropped: on
  Martian the sweep's extra findings came from changes of every size (11% of the known bugs in changes under
  100 lines, 7–10% above), while its cost grows with the diff.

- **`--intent` (experimental, off): tell the reviewer what the change is meant to do.** The review prompts (and
  `--sweep`) then carry the pull request's title and description — from the CI's event (GitHub, GitLab), from
  `gh` / `glab` when they found the pull request, or from `--description-file` — and the change's commit
  messages, and the reviewer reports code that does not do what they say. The text is clipped, fenced and marked
  untrusted, and the critic never sees it, so a description cannot talk a finding away. `run.intent` records what
  was shown. Measured on AACR-Bench hold82 (one run each, same build): F1 14.3% → 13.1%, recall −0.6 points
  (95% CI −1.9..+0.7), precision 31% → 27%; the reviewer cited the text in 2 of 215 findings. No gain, so it
  stays off.

- **Skills that do not fit the budget are no longer silently left out.** When more skills match a chunk than
  `review.skillTokenBudget` holds, the rest are named in the prompt by their topics (one line each, up to
  2,000 tokens). On Martian's 50 pull requests half of the chunks left out about 8 matching skills each;
  their topic lines took 260 tokens on average and at most about 1,730.
- **New and extended skills**, from an analysis of the 59 known bugs that 0.8.0 missed in both Martian runs:
  - a new `practice/refactoring` skill for changes that move, split or rewrite code: guards lost in a move,
    odd hunks in bulk rewrites, best-effort steps made blocking, mismatched feature gates, lookups keyed
    differently from writes, results computed and dropped, dead fallbacks;
  - new bullets: cached failures (`practice/error-handling`), bypassed routing and arguments left
    unchecked by mocks (`practice/testing`), cached permissions and guessable OAuth `state`
    (`security/auth`), nullable flag columns (`databases/migrations`), hard-coded locales
    (`javascript/core/dates`), object URLs never revoked (`javascript/performance/memory-leaks`),
    unanchored domain allowlists (`ruby/core`) and context `Process` classes (`python/core/multiprocessing`);
  - new triggers: ORM read-modify-write updates (`n: row.n + 1`) load `practice/concurrency`;
    `URL.createObjectURL` loads `memory-leaks`; `Intl.DateTimeFormat` loads `dates`.

  Measured on AACR-Bench's held-out 82 pull requests (Martian cannot measure it fairly, because these changes
  come from its misses), one run each against the build before them: F1 13.9% → 14.3%, recall +0.3 points
  (95% CI −1.2..+1.8), precision 31.4% → 31.2%; no measurable effect there.

### Evaluation

- BENCHMARKS.md re-judges Qodo v2 (#4 on Martian's leaderboard: 54.1 F1 under the same judge, 58.5 as
  published) and adds a blind audit of the Martian findings the judge matched to no known bug: all 20 sampled
  from the main report are real defects, so the benchmark understates the main report's precision. Two
  experiments are recorded and dropped: the sweep at high reasoning and a second independent sweep
  (`evals/experiments/`).
- One more experiment recorded and dropped: an item-by-item pass over the technology checklists at the end of
  the review task (`evals/experiments/checklist-walk.patch`): on AACR-Bench ctx30, two runs each, F1 16.2% →
  15.2% (−0.9, 95% interval −3.7..+1.8), more findings but not more of the known ones.
- `evals/aacr/descriptions.py` fetches each AACR-Bench pull request's title and description once; with
  `CODE_REVIEWER_DESCRIPTIONS` the adapter passes them to the review with `--description-file`, and each run's
  `provenance.json` records the file. Builds are listed in BENCHMARKS.md with the 2026-10-14 runs.

### Dependencies

- All direct dependencies updated to their latest minor and patch versions (ACP SDK 1.8.0, MCP client and
  server 2.3.1, `ai` 7.0.140 with its providers, AWS credential providers, secretlint, execa, zod, smol-toml,
  es-module-lexer; ast-grep 0.50.0), still pinned to exact versions; dev tools and the GitHub Actions the
  workflows pin too.

## 0.8.0 — 2026-10-02

### Review quality

- **Maintainability notes.** At full depth the review also lists what the change makes harder to maintain —
  a misleading name, a comment or message that contradicts the code, duplicated or dead code, an unexplained
  value, handling inconsistent with sibling code — as `review.notes`, checked by the critic to be true of the
  changed code but never judged as defects. They have their own section in the reports and a short list in
  the pull request summary comment; they are never posted inline, exported to SARIF / Code Quality or
  counted by `--fail-on`, and `review.maxNotes` (5) caps them. `--no-notes` / `review.notes: false` turns
  them off; at `essential` depth they are off. Measured with the critic's check in place: on AACR-Bench ctx30
  F1 12.9% → 15.3% (two runs each) and on 82 held-out pull requests 10.6% → 13.9% (paired: +3.4 points, 95%
  interval +1.2..+5.6), at the same cost and precision; in a blind audit 60% of the notes were useful to a
  maintainer and 9% wrong before the critic's check.

- **`--deepen` is an independent second pass.** Instead of a second look at the chunks with findings, told
  what was found, every chunk is reviewed a second time at high reasoning without knowing the first pass's
  result; what either pass found goes to the critic, and a finding both passes reported is marked so
  (`passes` in the JSON) and shown to the critic as evidence. In a blind audit on 30 real pull requests one
  pass held 43 real findings, the union of two 56, and a finding both passes reported was real three times in
  four against one time in three for a finding of one pass. Measured on AACR-Bench ctx30 (two runs each, with
  the critic): recall 9.6% → 15.0%, F1 15.3% → 19.7%, precision 37% → 29%, at $17.7 against $8.7 a run; the
  old second look scored 15.1% at $13.1. The suggestion after a run now covers every chunk.

- **`--sweep`: more of the real bugs (experimental, off by default).** After the chunk reviews, one more call
  reads the whole change at once, without tools, and lists its defects; what it finds where no chunk review
  reported anything goes to the critic, what it finds at the same spot is dropped as a duplicate. On Martian's
  benchmark (50 real pull requests, two runs, the same runs with and without the sweep's findings) the full
  report found 63.9% of the known bugs instead of 55.1% at 57.4% precision instead of 60.6% (F1 57.7% →
  60.5%), the main report 43.7% instead of 39.9% at 70.8% precision. On AACR-Bench F1 +1.0 on ctx30 and +0.6
  on the held-out pull requests. 40–50% more per review. `review.sweep: true` or `--sweep`; `run.sweep` in the
  JSON.

### Reports

- Run records name the Code Reviewer version and every setting that shapes what a run reports (the "worth a
  look" bar, second opinion, maintainability notes, `--deepen`, passes, audit); the markdown and HTML reports
  show them as a "Stages" line (`critic · second opinion · maintainability notes (max 5)`) and the version.

### Evaluation

- **BENCHMARKS.md**: every benchmark number in one page at the root — Code Reviewer against the published
  review tools on real bugs (Martian's leaderboard, with three of its tools re-judged by the same judge as
  Code Reviewer), against the same model asked directly, on AACR-Bench and in blind audits — and for each
  number the build (commit), the exact command and the judge, with a measurement log of every configuration
  measured.
- `evals/plain-llm.py`: the plain baseline on both benchmarks — the reviewer's own model asked once for the
  pull request's defects, without the pipeline.
- `evals/provenance.py` records next to each benchmark run how it was made (build commit and version,
  arguments, experiment switches, judges); `evals/pin-build.sh <commit>` builds a commit into its own directory
  and records it.
- The Martian judge asks with the benchmark's own system message, keeps one result file per judge and tier,
  and takes `--judge-model claude-opus-4-5-20251101 --no-thinking` (also in `run.sh`) for the leaderboard's
  judge model called the leaderboard's way; `--effort` sets the judge's reasoning effort.

- BENCHMARKS.md adds a second judge, Claude Opus 5.5, for every Martian row (the order of the tools holds), and
  measures `main` with its defaults on Martian. The chart names code-reviewer's points and shows `--sweep`.
  `evals/experiments/sweep-high.patch` keeps the sweep at high reasoning, tried and dropped.
- The judge's verdicts behind every Martian number of BENCHMARKS.md are in `evals/martian/judgings/2026-10-01`
  (`report.py` scores a judging file directly), and BENCHMARKS.md and the README name the published tools
  they compare with and link the published scores.
- `evals/aacr` gains what deciding on a benchmark needs: `stats.py` compares two variants with paired,
  repository-clustered intervals; the `hold82` subset is a held-out half (82 PRs of the ctx30 repositories);
  `audit.py` samples a run's findings for a blind audit and summarises the labels; `apply_verdicts.py` turns a
  critic's offline verdicts into a run to judge; `report.py` splits recall by the reference's source (human /
  LLM) and averages repeated judgings; `run.sh --eval-rounds N` works (the judge hung on the second round).
  `recritique.mts` marks the pull request's own changes from the merge base. The README records what the
  reporting scope, the held-out subset and the blind audits showed.
- `evals/martian`: an offline adapter for Martian's Code Review Bench (50 pull requests from Sentry, Grafana,
  Cal.com, Discourse and Keycloak with 173 verified golden comments, 139 of them real defects): a frozen
  manifest of the pull requests, a review loop in detached worktrees at each head, the benchmark's own judge
  prompt answered by `claude -p`, a baseline mode that judges a published tool's candidates under the same
  judge, and a report by profile, severity and repository.

### Fixes

- Two reviews of one repository at the same time no longer break each other's snapshot. Every snapshot
  worktree was named `tree`, git names a worktree's administrative directory after it, and two snapshots
  created at once raced for that name: one failed with "index file smaller than expected" or "Could not write
  new index file". Each snapshot now has a unique name; stale snapshots of older versions are still cleaned
  up.

### Packaging

- The npm package ships only the built-in eval corpus from `evals/`, no longer the benchmark harnesses
  (`evals/martian`, the evaluation scripts and experiment patches).

## 0.7.0 — 2026-09-30

A review without flags now reports every real defect (`full` depth) and double-checks what it is not sure
about. On 30 real pull requests (AACR-Bench ctx30) it finds almost four times as many of the defects human
reviewers noted as the 0.6.0 default, for half as much again. Against 0.6.0 `--full` it matches more of them
(recall 7.0% → 7.7%, F1 11.7% → 12.9%) for 10% more, and on a hand-audited sample its main report is 90-93%
real defects (84% before).

### Behaviour changes

- **`full` is the default depth.** On 30 real pull requests (AACR-Bench ctx30) `essential` reported about one
  finding per three pull requests and found 2% of what human reviewers noted; `full` found four times as much
  for half as much again ($0.25 against $0.17 a pull request). A review without flags now reports every real
  defect, with a second opinion on borderline findings; `--essential` or `review.depth: essential` brings the
  old behaviour back. The GitHub Action's `depth` input now defaults to the configured depth instead of
  forcing `essential`. `init` writes the confidence threshold of the chosen depth (0.3 at full, where
  findings below 0.6 are "worth a look"; 0.7 at essential).
- **The main report gets shorter and "worth a look" longer.** At full depth the critic no longer rejects a
  finding that is true about the code but has no realistic way to fail (a redundant check, hardening advice):
  it is listed as "worth a look", which is not posted to pull requests. Only a claim that is wrong about the
  code is rejected.

### Review quality

- **The critic sees where the called functions are defined.** Under each finding's code, the critic now gets
  the definitions of the functions its lines call; verifiers did not look them up themselves, so "the panic is
  not recovered" was confirmed although the handler behind the call recovers it. On the audited AACR findings
  the three wrong findings that survived every earlier critic left the main report, and no real finding was
  rejected.
- **A second opinion on borderline findings.** Findings the critic kept without being sure (confidence around
  the bar of the main report) go to a second verifier, which reads further and decides. When it was added, it
  was better in both AACR-Bench runs on every measure (precision 40.2% → 46.3%, F1 11.7% → 13.2%) for 10%
  more cost. On by default at full depth (`--no-second-opinion` or `review.secondOpinion: false` turns it
  off), off at essential depth (`--second-opinion` turns it on).
- **A more careful critic.** A hand audit of the findings no AACR-Bench reference matched (a third of all
  findings; 20 of 35 were real defects the benchmark misses) showed where the critic went wrong: it kept
  findings whose headline it had refuted, took its own recollection of a database schema or a server's limits
  as verification, confirmed "not handled" claims without reading the callee, and could not tell code the
  change did not touch. Now an overstated headline over a real defect gets a corrected title instead of a
  rejection (reports show the reviewer's original), "not handled" claims need the next layer read, claims
  about an external system the repository does not show stay "worth a look" at most, and diff critiques mark
  the changed lines.
- **Less test and logging noise.** The reviewer reports tests only when they cannot fail, never run, pass for
  the wrong reason or break other tests, and leftover logging only when it exposes data or costs on a hot
  path.

### Reliability and usability

- **Agent starts no longer wait for the npm registry.** The Claude and Codex adapters run through `npx`, which
  asked the registry at every start; when it answered slowly, reviews failed with "ACP initialize timed out
  after 60s" (one review in 30 in our benchmark runs). An adapter that is already installed now starts from
  npm's cache, in 0.4 s instead of 2 s, and the registry is asked only the first time.
- **`--deepen` is suggested after a review.** When a review has findings and ran without `--deepen`, the summary
  and the markdown report suggest a second look at the chunks with findings, with its estimated cost
  (`advice.deepen` in the JSON). First and second looks are cached apart, so the re-run takes the first looks
  from the cache and pays only for the second ones; the summary shows what each second look added.
- **README: what each depth gives on real pull requests.** Measured on AACR-Bench ctx30: `essential` reports
  about one finding per three pull requests (63% match a human comment), the default `full` five times as
  many for half as much again, `--deepen` the most (recall 9.4%, F1 15.1%).

## 0.6.0 — 2026-09-30

Sonnet now checks the findings too (30% cheaper per review at the same quality), and `--deepen` adds a second
look for important changes: on AACR-Bench ctx30 it raised recall from 7.0% to 10.0% (F1 15.7%).

- **Sonnet checks the findings by default.** With Sonnet 5.5 reviewing, an Opus critic measured the same
  AACR-Bench F1 for 41% more cost, and on the eval corpus the Sonnet critic kept every planted defect at 100%
  precision. `--critique-model opus` brings Opus back.
- **`--deepen` (experimental).** A second look at each chunk with findings, asking only for other defects in
  the same functions (unhandled failures, resources on every path, state after an early return). On AACR-Bench
  ctx30 with the Sonnet critic: recall 7.0% → 10.0%, code defects 11.5% → 14.1%, F1 11.7% → 15.7%, precision
  unchanged, about 70% more cost. Off by default; the README says when it is worth it.
- **One defect per finding.** Reviews were told not to combine several defects in one finding and to point
  at the offending lines; Sonnet 5.5 combined them in 13-14% of findings (e.g. three JNI defects in one,
  matching none of the references). Dedupe no longer merges different findings that share a span.
- **Eval case:** a workflow and its script disagree on an environment variable name.
- **`upgrade --check` on an unreleased build** says it is newer than the latest release instead of "the latest
  version".

## 0.5.2 — 2026-09-30

Fixes the install size of 0.5.1 (635 MB → about 200 MB), makes skill attribution work on Claude and adds
`code-reviewer upgrade`.

- **`code-reviewer upgrade`.** Updates an npm global install in place (retrying while a just-published version
  is still reaching the registry) and prints the CHANGELOG sections between the old and the new version.
  `--check` / `--json` only report, `--to <version>` installs an exact version. For pnpm, yarn, bun, npx, a
  project dependency or a source checkout it prints the command to run. Interactive reviews say once a day
  when a newer version exists (off in CI, with `--json`/`--quiet`, and with `CODE_REVIEWER_NO_UPDATE_CHECK=1`).
- **Install size back to about 200 MB.** 0.5.1 installed 635 MB: npm installs every platform's optional
  package listed in a dependency's `npm-shrinkwrap.json`, so all eight ast-grep binaries were downloaded. The
  package no longer ships a shrinkwrap; its direct dependencies are pinned to the tested versions instead, and
  CI checks that an install gets a single ast-grep binary.
- **Skill attribution works with Claude.** Reviews on Claude Sonnet never filled a finding's `checklist`, so
  `skills usage` credited no findings to any skill. The prompt now asks for the id without its brackets (and
  brackets are stripped when a model copies them), and a finding that confirms a skill's ast-grep check is
  credited to that skill. A live review of a small change now attributes every finding.
- **Eval fixes.** An `also` range in another file was checked against the wrong file, so the click case failed
  with "does not exist in the head version"; a reported optional defect is now counted as found, and the
  summary no longer lists optional defects under "Missed".
- **Optional defects in eval cases.** `optional: true` marks a real but lesser defect: finding it counts as
  acceptable, missing it is not counted, and a case with only optional defects stays clean. The built-in
  corpus labels five such issues that reviews kept reporting (CSV formula injection and an in-memory export,
  unhandled interruption of part downloads, an error left on screen, an unvalidated `order` parameter that was
  counted as a false positive on a clean case) and one more place for the click regression.
- **Which skills each chunk used, and why.** Runs record for every chunk why each skill was picked (a regex on
  the changed lines, the stack, a file pattern, always-on) and which matching skills the skill budget left out.
  The dry-run plan and the markdown report ("Skills per chunk") show both, and `skills usage` counts how often
  each skill was left out. Golden tests check that small changes in React, Go, Django, JNI and plain docs pick
  the right skills and none of other technologies.
- **Clearer help.** `code-reviewer --help` groups the commands (review, results, setup, measure quality) and
  shows examples; `review --help` groups its options (what to review, models, depth and filters, output and
  CI, cost and speed, advanced, pull request comments) and ends with examples, starting with comparing two
  branches. The README has a "Compare two branches" section.
- **README badge.** The Node.js badge rendered as broken text on GitHub (a `>` in its alt text).

## 0.5.1 — 2026-09-30

The skills' structural checks now work out of the box: ast-grep is installed with the package.

### Packaging

- **ast-grep ships with the package.** The skills' structural checks now run for everyone, without installing
  ast-grep: `@ast-grep/cli` is an optional dependency (macOS, glibc Linux and Windows; not musl Linux), found
  even when install scripts are disabled. An ast-grep on PATH still takes precedence. The installed package
  grows by about 100 MB.
- **The package is tested as users install it.** CI packs it, installs it globally and reviews a planted
  defect on Linux, macOS and Windows (the bundled ast-grep must flag it) and on Alpine (the install and review
  must work without ast-grep).

## 0.5.0 — 2026-09-29

Pull request comments can be applied with one click and say what changed since the previous review; findings
name the skill that led to them; ten structural checks run through ast-grep; and Claude Sonnet 5.5 is supported
— it reviews at the same quality as Sonnet 5 for about a third less per run, in less than half the time.

### Pull requests

- **One-click fixes in pull request comments.** When a fix changes only the lines a finding is about, the model
  gives the exact replacement, the self-critique checks that it compiles and fixes the defect, and the inline
  comment carries it as a suggested change ("Commit suggestion" on GitHub, "Apply suggestion" on GitLab).
  Reports show it too, marked checked or not; an unchecked one is never offered in a comment.
- **What changed since the previous review.** After a new push, the pull request summary lists the findings
  that were fixed, those no longer reported, the new ones, and how many are still open. The previous review
  is remembered in a hidden marker of our own summary comment.

### Review quality

- **Claude Sonnet 5.5.** The Anthropic API provider reviews with `claude-sonnet-5-5` by default (was
  `claude-sonnet-5`); the Claude Code, API and Bedrock model lists include it. Claude Code 2.1.284 already
  maps its `sonnet` alias to it. Same price per token as Sonnet 5; on AACR-Bench ctx30 it matched Sonnet 5
  (F1 12.2%) for a third less cost per run (fewer output tokens) in under half the time.
- **Six more structural checks** (ast-grep, when it is on PATH): `realloc` result written over the pointer it
  frees on failure (C/C++), `WaitGroup.Add` inside the goroutine it counts (Go), `useEffect` starting an
  interval or listener without a cleanup (React), strings compared with `==` (Java), empty `catch` blocks
  (Java, JavaScript/TypeScript, C#), `async void` methods that are not event handlers (C#). Every check now
  also lists `counterexamples` — correct code it must not flag — and the library test runs both.
- **Which skills find bugs.** A finding names the checklist that led to it ("from checklist: …" in the
  reports), and `code-reviewer skills usage` shows, over the saved runs, how many chunks each skill was in and
  how many findings it led to — the skills that never help become visible.
- **JNI skill** (`c-cpp/jni`): unchecked NULL results and pending exceptions, a cached `JNIEnv*`, local
  references kept or piling up in loops, unreleased buffers, critical regions and 32-bit lengths. On
  AACR-Bench the reviewer found 1 of 5 such defects in one opencv change.
- **Two more traps in the general checklist**: flags where any non-empty string (`"false"`) means on, and
  in-progress flags or counters not restored on an early return.

### Experimental

- **Function audit (experimental, `--audit`).** The prompt lists every changed function and the model audits
  each one — early returns restoring state, edge-case and parsed inputs, calls, callers — instead of stopping
  at the first defect of a function. Measured on AACR-Bench ctx30 it did not raise recall (7.2% either way), so
  it stays off.

### Measuring

- **Eval matching tells issues apart.** When several findings sit next to a labelled defect, the one about the
  defect (its `note`, else the case title) is credited rather than the closest one, and the rest are split into
  duplicates (the same defect again) and other issues next to it, listed for labelling. Sonnet 5.5 reported
  several real bugs next to planted ones that used to show up as "duplicates".

## 0.4.0 — 2026-09-29

Reviews see further than the diff: every chunk gets an impact map of the unchanged code the change reaches, a
`find_references` tool lists a function's callers, installed dependencies can be read, and changed functions
share a chunk with their changed callers. Findings name their failure path, reports show which changed files
were really reviewed, and skills can carry ast-grep checks. On the eval corpus (33 cases) the results match
0.3.0 — recall 27/27, precision 96%, no false positives on the 8 clean changes — for about 3% more cost; all 38
findings came with a failure path.

### Changed defaults

- **Impact map.** Every chunk now lists where unchanged code uses the declarations the change modifies
  (file:line and the enclosing function, nearest first) and where the functions the new code calls are
  defined; a removed or redeclared name with no remaining uses says so. It costs a few hundred tokens at
  most and replaces the excerpts as the default: `review.expand` is now `map` (was `off`); `refs` and `deep`
  add the code as before. C++ classes declared with an export macro (`class MYLIB_API Name`) are now read
  by their name.
- **Findings name their failure path.** `submit_findings` asks for a `failurePath` — the input or state, the
  code path it takes, the failure (`empty cart from POST /checkout → total() divides by items.length → NaN
  is charged`). The critic checks it step by step, and reports and pull request comments show it. A critical
  or major finding without one is lowered a level before critique (`review.requireFailurePath: false` turns
  that off).

### New

- **`find_references` tool.** Every use of a function, method, class, field or variable, grouped by file and
  by the enclosing function, with definitions marked: the callers of a changed function in one call. Cross-file
  (repository-level) defects were the weakest spot on AACR-Bench: 6 of 45 such references were ever found.
- **The model can read installed dependencies.** `read_file` (and Claude Code's own reads) accept absolute
  paths into the Go module cache, the Cargo registry, and the checkout's `node_modules` and virtualenv, read
  only, so a review can check what a called library function really does. On AACR-Bench, models tried and
  were refused 7 times. Only real directories count, and a file must resolve inside one (no symlink out);
  `review.dependencySources: false` turns it off.
- **Changed functions and their changed callers share a chunk.** When one changed file calls a function
  whose declaration another changed file modifies, the two are grouped like importing files (`calls` in the
  plan), also where imports do not resolve: files of one Go package, C/C++ headers, dynamic imports.
- **More time while the model is working.** A review task that is still calling tools when its time runs out
  is extended in steps, up to `review.activeExtension` × its timeout (default 0.5; 0 turns it off). About 8%
  of review tasks were cut off by the time limit, and they were the most thorough ones.
- **Coverage map.** Reports show which changed files the review really covered: reviewed in full, cut short
  (the model gave an early answer), partly or not reviewed (failed chunks), or skipped (and why), with the
  changed lines, whether the model opened the file with a tool, and the findings in it. The terminal summary
  names the files that were not fully reviewed.
- **Structural checks in skills.** A skill can carry ast-grep rules (`checks:`), run before the review on
  the changed files when `ast-grep` is on PATH; matches on changed lines become hints. The first four:
  `async` callbacks passed to `forEach` and `async` Promise executors (JavaScript/TypeScript), `defer`
  inside a loop (Go, not inside a closure) and mutable default arguments (Python). The repository's
  `sgconfig.yml` and ignore files are never used; `fix` and `transform` are refused.
- **Skill signals are tested.** Every `content` regex of a skill or group now comes with `examples` of code it
  must match, and every example must match one of them (`test/skills-library.test.ts`); project skills may
  declare them too. Signals that fired on most code were narrowed: Go nil values (on 78% of Go samples from
  AACR-Bench, now 10%), C/C++ integer conversions (30% → 6%), Go `defer`, Go parallel tests and Rust
  secrets in `Debug`.

### Fixes

- **Regex escaping in `find_references`.** The fallback without git escapes every regex metacharacter (the
  name was already limited to identifier characters; flagged by CodeQL).

## 0.3.0 — 2026-09-28

Pull request threads of fixed findings are resolved, a run can be capped by cost, and reviews through Claude
Code cost about a third on small changes: sessions no longer load the user's plugins and get three built-in
tools. The search tools the model relies on no longer return empty results on errors, and skills are chosen
per file.

### New

- **Fixed findings resolve their threads.** When a push changes the code an earlier inline comment was on
  and the new review does not report that finding again, the comment's thread on the GitHub pull request or
  GitLab merge request gets a short reply and is resolved. A model can miss a finding it reported before, so
  nothing is resolved unless the commented lines changed, the file was reviewed in full and no new finding
  sits where the code went. A thread someone reopens stays open; `publish.resolveFixed: false` turns it off.

- **Cost limit per run.** `--max-cost <usd>` (`review.maxCost`) stops starting model calls once a run has
  spent that much, counting the provider's reported cost or your `pricing`. With self-critique on, reviews
  stop at 85% so the findings can still be verified. Unreviewed parts are marked `budget` (with advice) and
  keep a `--fail-on` gate from passing; calls without a known cost are named in a warning.

### Cheaper and more accurate reviews

- **Claude Code reviews cost about a third.** Review sessions no longer load the user's Claude Code
  settings (plugins, hooks, skills; the ACP adapter loaded user, project and local settings), get only the
  `Read`, `Grep` and `Glob` built-in tools next to ours, and cannot start sub-agents, whose calls and cost
  were invisible. A one-file review went from 75k to 22k cache-written tokens and from $0.32 to $0.10 with
  the same finding; a cross-file one still read the other file and found the bug. A run of the AACR-Bench
  ctx30 subset went from $19.8 to $14.3 at the same F1. It also keeps language
  servers and hooks from plugins out of snapshots of untrusted code. The `env` and `apiKeyHelper` of
  `~/.claude/settings.json` are still handed over for sign-in; `providers.claude.userSettings: true`
  (global config only) loads the user settings as before.

- **Search tools that do not mislead the model.** `grep` failed silently: an unbalanced `(`, `(?:`, `\b`,
  `\w` or `\d` (common in model-written patterns) returned "No matches." on macOS, and a glob like
  `*.java` searched the repository root only. It now takes Perl-compatible regexes, searches plain text
  as plain text, retries a pattern that does not compile as plain text (and says so), returns git's
  errors instead of an empty result, and matches directory-less globs everywhere. `find_symbol` now
  finds C, C++, Java, C# and Kotlin definitions instead of call sites, and skips docs.

- **Skills are matched per file.** A chunk's added lines used to be matched as one text, so Java lines
  picked C++ and Python skills in a mixed chunk, Go lines JavaScript skills, a Markdown table the crypto
  checklist and SQL in C++ strings the SQL skills, each taking budget from the chunk's own language. Now a
  skill must match one file on that file's language, content and added lines, and prose (Markdown, plain
  text) only feeds skills about it. On the 38 AACR-Bench chunks, the 8 that changed lost exactly those
  picks, and relevant skills took their budget.

- **Tool calls are logged.** Every read-tool call (arguments, result size, error, duration) is in
  `run.log` and the chunk artifacts, so empty searches and errors can be measured.

- `list_skills` / `get_skill` are gone: models never called them in 875 recorded review tasks, and they
  cost ~380 tokens per request plus loading every skill in each agent's MCP server.
## 0.2.1 — 2026-09-28

- **Installs get the dependencies this release was tested with.** The package ships `npm-shrinkwrap.json`,
  so `npm install -g @antonio112009/code-reviewer` installs the exact dependency tree that CI tested,
  not the newest versions within the ranges. Minutes after 0.2.0 was published, a dependency released out
  of order (`@ai-sdk/amazon-bedrock@5.0.98` required an `@ai-sdk/openai` version that did not exist yet)
  and broke fresh installs; likewise, a new version of a transitive dependency no longer reaches users
  before a release of ours. npm applies the shrinkwrap to installs from the registry only, not to the
  GitHub release tarball installed by URL.
- `npm-shrinkwrap.json` is left out of reviews by default, like the other lockfiles.

## 0.2.0 — 2026-09-28

Pull request comments and CI integration, reviews of uncommitted changes with a pre-commit hook, direct
Anthropic and OpenAI-compatible APIs (Ollama, OpenRouter, …), a result cache, cost tracking, quality
evals, and a full depth that finds more of what expert reviewers flag on AACR-Bench (see Review quality).

### New

- **Pull request comments.** `code-reviewer review --post` and `code-reviewer runs publish [id]` post a
  review to its GitHub pull request or GitLab merge request: inline comments on findings inside the diff
  (capped by `publish.maxInlineComments`, filtered by `publish.minSeverity`) and one summary comment that
  later runs update in place. Findings already commented on are not repeated, nothing goes inline when the
  pull request moved since the review (unless `--force`), and `--dry-run` shows what would be posted. The
  target comes from `--pr` / `--repo` / `--forge` / `--api-url`, the CI, or the remote and `gh` / `glab`.

- **CI integration.** A GitHub Action (`action.yml`: review, post, SARIF upload, report artifact) and a
  GitLab CI template (`ci/gitlab/code-reviewer.gitlab-ci.yml`); setup in `docs/ci.md`.

- **SARIF and GitLab Code Quality reports.** New `sarif` (`report.sarif`, for GitHub code scanning) and
  `codequality` (`report.codequality.json`) formats for `--format` / `output.formats` / `runs export`.

- **Stable finding fingerprints** (file, category, rule and normalised code, not line numbers) key SARIF
  results, Code Quality issues and pull request comments across runs.

- **Review changes before you commit.** `review --staged` reviews exactly what `git commit` would record,
  `review --uncommitted` every local change including untracked files; both compare against HEAD unless
  `--base` is given. The changes become a throw-away commit on top of HEAD, so index, working tree and
  refs are left alone and the review runs as for any commit. `code-reviewer hook install` adds a
  pre-commit hook (`--fail-on major` by default; findings block the commit, a review that cannot run does
  not). It never replaces a hook it did not write, and prints the command for husky / lefthook setups.

- **OpenAI-compatible providers.** A new provider type `openai` talks to any chat completions API with
  tool calling, through the same tool loop as the Anthropic and Bedrock providers. Built in: `openai`
  (`OPENAI_API_KEY`), `openrouter` (`OPENROUTER_API_KEY`) and `ollama` (a local server, no key, so the code
  never leaves the machine); vLLM, LM Studio, LiteLLM or Azure OpenAI take a `baseUrl` and `apiKeyEnv` in the
  global config. They have no default model (`--model`), `providers models` lists the server's `GET /models`,
  and `reasoning_effort` is sent only with `reasoningEffort: true`. A project config may not set `baseUrl` or
  `apiKeyEnv`: they decide where the code and which secret are sent.

- **Anthropic API provider** (`anthropic`, `ANTHROPIC_API_KEY`, `claude-sonnet-5` by default): no agent in
  between, so a task carries only our prompt — Claude Code reads ~25× more context per task. Meant for CI
  billed per token.

- **Result cache.** A second review of the same code costs nothing: model answers are reused per chunk
  (and the critic's verdicts per finding) while the code, instructions, skills, hints, model and every
  file the model read are unchanged; after a fix only the changed chunks go to the model. Chunks that had
  to be split start with their halves next time. Early (salvaged) answers are never cached and `eval`
  never uses the cache. Entries live in the platform cache directory (or `CODE_REVIEWER_CACHE_DIR`,
  global `cache.dir`), are signed with a per-user key (`~/.code-reviewer/cache.key` or
  `CODE_REVIEWER_CACHE_KEY`) so a planted entry is ignored, and are pruned daily (`cache.maxAgeDays`,
  `cache.maxSizeMb`). New `--no-cache` flag and `code-reviewer cache info | prune | clear`; runs and
  reports show hits and tokens saved.

- **Cost.** Runs record tokens, model requests and cost of every attempt, failed ones included. The cost
  comes from the provider (ACP `usage_update`, e.g. Claude Code) or from the new `pricing` config (per
  million tokens or per request); otherwise it is shown as unknown with the routes that need a price.
  Missing token counts (e.g. Copilot) are estimated and marked. `--dry-run` shows a prompt-token estimate
  and its cost. Transient errors back off exponentially with jitter.

- **Quality evals.** `code-reviewer eval` reviews cases with known defects and reports recall, precision,
  false positives on clean changes, the effect of self-critique (recall lost, noise removed), tokens and
  time, per case and in total. Cases are YAML files (inline base/head files, or two commits of a real
  repository); a built-in corpus of 17 cases covers JavaScript/TypeScript, React, Python, Go, Java, SQL,
  shell and Docker, 4 of them clean. `--repeat` measures LLM variance, `--compare` shows deltas against
  a previous result, and `--min-recall` / `--min-precision` make it a CI gate. See
  [docs/evals.md](docs/evals.md).

- **Hard eval cases** (`--filter hard`): 16 cases where a weak review fails — defects visible only in an
  unchanged file, a 1,100-line rename with one wrong call, subtle logic (keyset pagination, int overflow,
  retry double charges), tempting-but-clean code, and two real bugs from `click` and `werkzeug` replayed
  from their repositories. Case `also` ranges may point into another file (the caller that crashes), and
  `--filter` takes `!` exclusions (`hard,!real` runs offline).

- **Focused review passes (`--passes local,contracts`, `review.passes`).** Each chunk can be reviewed twice:
  once for defects in the changed lines, once for the declarations the change touches and their consumers
  (with the related unchanged code and a checklist of the changed declarations). Other reviewers found that
  splitting the work by concern, not by file, is what lifts cross-file recall. Off by default until measured.

- **Related unchanged code (`--expand refs|deep`, `review.expand`).** Each chunk can get excerpts of the
  unchanged code that uses the changed declarations and of the definitions the new code calls (`deep`: also
  the callers of those usages), so the reviewer sees how the change is used without searching for it. Found
  with one `git grep` per chunk at the head commit; names used all over the code base, files that do not
  refer to the changed module and C `static` functions are left out. Off by default.

- **"Worth a look" findings.** At `--full`, kept findings below confidence 0.6 (`review.advisoryConfidence`)
  and `info` findings are listed apart: in the terminal summary and the Markdown, HTML and JSON reports
  (`advisory`), but not posted to pull requests, exported to SARIF / Code Quality or counted by `--fail-on`;
  the PR summary says how many there are. On the eval corpus, three of the four remarks the new critic let
  through on clean changes land there.

### Review quality

- **Full depth reviews for recall.** At `--full` the reviewer goes through every changed hunk and reports
  each plausible defect (partly confirmed ones with a lower confidence), leaving precision to the critic
  and the confidence threshold. On a 10-PR subset of AACR-Bench (`evals/aacr`) precision went 30% → 45% and
  recall 5.5% → 9.1%; essential depth is unchanged.

- **Full-depth self-critique keeps what it cannot refute.** At `--full`, the critic rejects a finding only
  when the code refutes its claim; a correct finding with small, unlikely or edge-case impact is confirmed at
  a lower severity instead, and findings are kept from confidence 0.5 (was 0.7). On AACR-Bench ctx30 the old
  critic and threshold had dropped 16 of the 26 findings that matched expert-verified references (21 of 32
  with focused passes). Essential depth is unchanged.

- **Full depth keeps what the critic did not reject from confidence 0.3 (was 0.5).** Findings below 0.6 were
  already listed only as "worth a look", so the main list, PR comments and gates are unchanged. On AACR-Bench
  ctx30 the findings the critic confirmed or found uncertain at 0.3–0.5 matched expert-verified references about as often
  as the kept ones (33%). Keeping them raised F1 from 11.1% to 12.4% (single pass) and from 12.5% to 14.5%
  (focused passes), at about the same precision (41% → 40%).

- **Findings are submitted as they are verified.** `submit_findings` calls add up and no longer tell the
  model it is done, so a review cut off by its time limit keeps what it found; the extra turn after a
  timeout asks for the findings not submitted yet. The direct API loop continues after a submission until
  the model answers without a tool call; critiques still end at their first submission.

- **Opus checks the findings by default.** Providers can name a `critiqueModel` for the self-critique pass
  (`claude`: `opus`, `anthropic`: `claude-opus-5-5`), used when the critique role names no model; `--model`
  now sets the review model only. In the eval corpus, Sonnet + Opus critique kept every defect and dropped
  the weak findings Sonnet's critique let through (precision 95% → 100%) for ~17% more.

- **Sonnet by default.** Claude reviews with Sonnet at medium reasoning unless a model is configured
  (`--model opus` for a deeper, costlier pass); medium matched high on the eval corpus, hard cases included,
  with half the output tokens. The review's context window comes from the model
  catalog (Sonnet 5 and Opus 5.5: 1M tokens) instead of a fixed 200k.

- **An empty review is still an answer.** Prompts insist on `submit_findings` with an empty list when nothing
  is found; an ACP agent that ends its turn without handing anything in gets one short reminder turn, and
  the reply of a part that still fails is kept in the run's chunk artifacts.

- **Prompt caching for direct APIs.** The tool loop's growing prompt is cached (Anthropic: request-level
  `cache_control`; Bedrock: cache points for Anthropic models). Cache writes are now recorded (also from ACP
  agents) and priced (`pricing.<model>.cacheWrite`, default 1.25× input); summaries, reports and `eval`
  show them.

### Robustness and fixes

- **Recovery instead of failed chunks.** A model that runs out of time, tool steps or output is asked for
  the findings it already has (one short extra turn; on Bedrock the last step offers only
  `submit_findings`). A chunk that still fails is split in two and reviewed again (up to four parts); a
  timed-out single file gets one retry with twice the time, a stalled agent a fresh one. Critique batches
  are halved the same way. Bedrock runs that used every step are now reported as a step limit.

- **Failure reasons.** Failed chunks record why (`timeout`, `stalled`, `step-limit`, `output-limit`,
  `context-limit`, `no-output`, …); the summary and reports say what to change, and recoveries are listed.

- **Token safety.** `GITHUB_TOKEN` / `GH_TOKEN` / `GITLAB_TOKEN` are only sent to github.com / gitlab.com,
  the API URL the CI declares, or an API URL from the global config (`publish.githubApiUrl`,
  `publish.gitlabApiUrl`) or `--api-url`; project configs may not set these URLs.

- A review started from a git hook no longer passes the hook's `GIT_INDEX_FILE` on to its own git
  commands, which could have written the snapshot worktree's index into the commit being made.

- **Debugging.** Every run keeps `run.log` (every message, debug included, and the main events) and each
  chunk's prompt in its artifacts. `-v` now prints the version; debug output is `--verbose` only.

- Claude Code gets our MCP tools up front (`ENABLE_TOOL_SEARCH=false`) instead of behind its ToolSearch,
  which Sonnet sometimes skipped and then ended without handing in its review.

- `providers models` (and other commands that stop agents) no longer exit with code 13 while an orphaned
  agent process group is being terminated.

- `eval` counts prompt-cache reads in its token totals (Claude Code serves most input from the cache).
## 0.1.1 — 2026-09-28

- **npm.** Published as `@antonio112009/code-reviewer`; install with
  `npm install -g @antonio112009/code-reviewer`.
- **Releases.** A version tag runs GitHub Actions, which:
  - publishes the GitHub release with an attested `code-reviewer.tgz`;
  - stages the npm version through Trusted Publishing. It goes live after the maintainer's 2FA
    approval.
- **Agent skill `release`.** Claude Code, Codex and GitHub Copilot can follow the release procedure
  from `.claude/skills/` and `.agents/skills/`.

## 0.1.0 — first preview

Released under the [MIT License](LICENSE). Requires Node.js 24 or newer.
Install with `npm install -g @antonio112009/code-reviewer`.

- **Review targets.** Branch diffs are reviewed like a pull request: `merge-base(base, head)..head`, with
  the base picked from CI, an open PR/MR, branch rules or the remote default. Whole files and folders can
  be reviewed too.
- **Providers.**
  - Claude Code, Codex, Copilot and Gemini through the Agent Client Protocol;
  - AWS Bedrock through the Converse API;
  - a model per stage, with reasoning effort;
  - fallback to an alternative when a model is unavailable.
- **Pipeline.** Smart chunking of related files, read-only tools for the model, a strict JSON findings
  contract, validation, dedupe, self-critique, a confidence threshold, and author attribution with
  GitHub/GitLab links.
- **Two review depths.** `essential` (default) covers serious production issues only and uses fewer
  tokens; `full` covers every real defect.
- **Skills.** 851 skills in a tree by language and technology, with detection per folder, version gates
  and essential/full tiers. Custom global and project skills are supported.
- **Static pre-pass.**
  - secret scanning and 128 bug-pattern rules;
  - safe external linters (gitleaks, shellcheck, hadolint, ruff, cppcheck);
  - opt-in project linters.

  Their hits are confirmed or rejected by the model.
- **Terminal and reports.** A live dashboard and a summary at the end. Runs are saved and can be exported
  as Markdown, JSON or HTML. `code-reviewer init` sets up a project.
- **Safety.** Agents work on an isolated, sanitized snapshot. Nothing from the reviewed repository is
  executed: programs never come from the checkout, and project config, globs and regexes are bounded.
  Ctrl+C terminates every process tree.
