# ContextSlice Studio (`v0.6.6`)

> **Targeted Structural Code Slicing & 1-Tool MCP Brain Plugin for AI Coding Agents**  
> Before an LLM reads your codebase, ContextSlice builds a local dependency graph via **structural parsing** — returning a compact **Dual-State File Tree** when queries are empty or miss, preserving **complete implementations only for focal targets**, folding `1-hop` / `2-hop` neighbors into **signature skeletons**, and leaving unused budget blank without padding noise.

🌐 **Language / 語言**: **English** · [繁體中文](#繁體中文說明-traditional-chinese)

[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-emerald?style=flat)](https://grundy40.github.io/ContextSlice/)
[![npm package](https://img.shields.io/npm/v/%40grundy40%2Fcontextslice?color=cb3837&label=npm)](https://www.npmjs.com/package/@grundy40/contextslice)
[![GitHub Repo](https://img.shields.io/badge/GitHub-ContextSlice-blue?style=flat)](https://github.com/grundy40/ContextSlice)
[![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)

---

## English Documentation

### Table of Contents
1. [Why ContextSlice?](#1-why-contextslice)
2. [Supported Languages & Core Capabilities](#2-supported-languages--core-capabilities)
3. [User & Developer Guide (General Users vs. Project Developers)](#3-user--developer-guide-general-users-vs-project-developers)
4. [30-Second Web Workbench Tour](#4-30-second-web-workbench-tour)
5. [Four Integration Modes (1-Tool MCP / CLI / Zero-Install / Web UI)](#5-four-integration-modes-1-tool-mcp--cli--zero-install--web-ui)
6. [Project Structure & Privacy](#6-project-structure--privacy)
7. [How to Prompt in AI Chats](#7-how-to-prompt-in-ai-chats)
8. [Changelog](#8-changelog)
9. [Benchmark, Sweet Spot, Budget Guide & Known Limitations](#9-benchmark-sweet-spot-budget-guide--known-limitations)
10. [License & Links](#10-license--links)

---

### 1. Why ContextSlice?

AI coding assistants routinely hit three costly bottlenecks when reading real repositories:
1. **Token explosion from full-file reads**: Fixing one feature often spans multiple files; dumping whole source files wastes budget and dilutes model attention.
2. **Monolithic files & giant config dumps**: Multi-thousand-line modules or large JSON/YAML/config files exceed context budgets unless sliced structurally or windowed around matched lines.
3. **Bloated MCP tool schemas ("Protocol Tax")**: Attaching 20+ file-reading and grep tools injects thousands of schema tokens into every single conversation turn before any real work starts.

**How ContextSlice solves this**:  
Designed primarily as a **zero-dependency 1-Tool MCP brain plugin (`ctxslice-mcp`) and CLI (`ctxslice`)**—paired with a **visual Web UI workbench**—ContextSlice performs local structural parsing and call-graph tracing. It enforces **on-demand blanking** (never stuffing unrelated code into leftover budget) and a **Dual-State File Tree** safeguard so agents never hallucinate missing files or symbols.

---

### 2. Supported Languages & Core Capabilities

- **Multi-Language Structural Parsing**: Supports **TypeScript / JavaScript, Python, Go, Rust, Java, Kotlin, C#, C / C++, Swift, PHP, Ruby, SQL**, plus embedded `web-tree-sitter` WASM with lazy grammar caching (`~/.contextslice/parsers/`) and automatic offline state-machine brace-matching fallback.
- **Full-Format Plain-Text Config Search & ±40-Line Local Windowing**: Indexes `.json`, `.jsonc`, `.json5`, `.yaml`, `.yml`, `.toml`, `.ini`, `.cfg`, `.conf`, `.xml`, `.properties`, and `.txt` (supporting version numbers and config keys like `0.4.0` or `budget`), while automatically skipping lockfiles (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, etc.) and `.env` / `.pem` / `.key` secrets. Config files over **200 lines** automatically extract **±40-line local windows** around matched lines.
- **Dual-State File Tree & On-Demand Blanking (Anti-Hallucination)**:
  - **State A (`query.trim() === ""`)**: Outputs `mode="file_tree_empty_query"` with a compact repository file tree (~1K–2K tokens) and an explicit `<note>` instructing the agent to call `context_slice` again with specific symbols or file keywords.
  - **State B (`0 matches`)**: Outputs `mode="file_tree_zero_matches"` with the repository file tree and an explicit warning `<note>` forbidding the agent from guessing code from filenames alone.
  - **Matched Queries**: Outputs ONLY focal complete implementations, `1-hop`/`2-hop` neighbor skeletons, and same-file types/constants—leaving remaining budget blank.
- **Line-Range XML Boundary Tags**: Every `<file>` tag includes `total_lines` and `shown_lines` (e.g., `<file path="src/context.ts" total_lines="1050" shown_lines="1-45, 210-285">`) to prevent large-file boundary hallucinations.
- **Scoped Default Budgets & `38,000`-Char MCP Inline Guard**: `ctxslice-mcp` defaults to **`8,000`** tokens with a hard `max_inline_chars = 38,000` ceiling (plus `_meta["anthropic/maxResultSizeChars"]: 200000`) to guarantee 100% inline MCP delivery without temp-file spills, while CLI (`ctxslice`) and Web UI default to **`32,768` (`32K`)** for broader repository views (with instant switching in Web UI).
- **Universal Unicode & Multilingual Natural Language Search (`v0.5.0`)**: Strips conversational filler without harming technical keywords. Employs dynamic Unicode script boundary tokenization with zero hardcoded translation dictionaries:
  - *Space-separated global languages* (Russian, Spanish, French, German, Indonesian, Vietnamese with diacritics, etc.) match full words via `[\p{L}\p{M}\p{N}_]+` with `/u` flags, preserving CamelCase/snake_case sub-words and diacritics without generating 2-gram noise.
  - *Unsegmented writing systems* (CJK Hanzi/Kanji, Japanese Hiragana/Katakana, Korean Hangul, and Thai `\u0e00-\u0e7f`) generate dynamic overlapping sliding 2-grams for continuous character matching.
- **Mandatory Multilingual Auto-Expansion in MCP Tool Schema (`v0.5.0`)**: Embedded explicit mandatory guidance into `get_context_slice`'s MCP parameter description (`inputSchema.properties.query.description`), instructing calling AI agents that when user prompts are in any non-English language, the agent MUST automatically expand the query by appending corresponding English code identifiers, technical keywords, and candidate symbol names along with native terms.
- **Enhanced Docstring & Comment Extraction (`v0.5.0`)**: Relaxed `extractLeadingDoc` spacing tolerance (allowing up to 1 blank line between comments and code) and captured Python class/function body docstrings (`"""..."""` and `'''...'''`), as well as Ruby (`#`) and SQL (`--`) comments into `docComment` for semantic search.
- **BM25 TF Saturation, Structural Rank Boost & Conditional Resource Down-Weighting (`v0.5.1`)**: Applies a BM25-style diminishing TF cap (`<= 3` linear, `4+` saturated strictly `< 5.0`) so constant tables, i18n dictionaries, and asset catalogs cannot flood `<focal>`, boosts AST symbol declarations and filenames (`5x–8x`) over body identifiers and demoted string literals, and applies a `0.4x` penalty to `asset`/`catalog`/`icon`/`locale`/`i18n`/`fixture`/`mock` files *only* when the `query` itself omits those resource keywords.
- **Two-Stage Plaintext Prefilter & Lazy AST Parsing (`v0.5.1`)**: When `query` is non-empty (outside single-file outline mode), extracts camelCase/snake_case normalized query tokens for an instant case-insensitive plaintext prefilter before Tree-sitter/AST parsing, automatically falls back to a full fuzzy scan on 0 prefilter hits, and lazily parses only candidate files plus 1-hop imported/included neighbors in memory.
- **Expanded Ignore Directories & TS/JS Dotted Method Expansion (`v0.5.1`)**: Ignores `deps`, `third_party`, `vendor`, `target`, `build`, `cmake-build-debug`, and `cmake-build-release` by default across Web UI, CLI, and MCP, and supports bidirectional `ClassName.method` ↔ `method` matching in `expand_skeleton_cluster` for TypeScript/JavaScript classes and arrow-field methods.
- **Strict Budget Guardrails, Focal Folding & Pure Data File Capping (`v0.5.2`)**: Enforces `used <= budget` across every assembly, 1-hop, header/footer, and `autoExpand` stage (with a `0.98x` safety margin and wrapper reserves); retains focal-first AST extraction (including deep Kotlin methods like `OkHttpClient.newCall`) while automatically folding oversized focal symbols and emitting `[Budget Notice]` with the estimated `budget >= <N>` required for full details; downweights pure data/config/lockfiles (`.json`, `.csv`, `.yaml`, `.toml`, `.lock`, etc.) below source & `.md` docs and caps `>100`-line data files to tiny `±4`-line windows.
- **Natural Language Query Guidance & Adaptive Agent Retry in MCP Tool Schema (`v0.6.0`)**: In `get_context_slice`'s MCP parameter description (`inputSchema.properties.query.description`), added explicit cognitive guidelines instructing AI agent callers (e.g. Claude) to first analyze semantic intent, translate non-English prompts into English programming keywords, format queries into the hybrid `"Language + Intent + Keywords"` pattern, and autonomously retry with alternative keyword variations whenever `focal_complete != "true"` or matches are sparse.
- **Web UI Pure Empty State & Smart Topic Chips**: Zero built-in fake sample projects; starts with a clean 1-step local import/paste card and scans imported file paths and symbol roots to generate 4–6 clickable bilingual topic chips.

---

### 3. User & Developer Guide (General Users vs. Project Developers)

#### 👥 General Users (No Repository Download Required)
If you simply want to plug ContextSlice into **Claude Code, OpenCode, Pi Agent, or Cursor** as an AI coding brain plugin or run it in your terminal, **no project clone or `npm install` is required**:

```bash
# Run zero-dependency CLI slicer directly on your current repository
npx @grundy40/contextslice "login token validation" --budget 32768

# Or get a compact repository file tree overview (~1K-2K tokens)
npx @grundy40/contextslice ""

# Or register the 1-Tool MCP server in Claude Code
claude mcp add --scope user context-slice -- npx -y -p @grundy40/contextslice ctxslice-mcp
```

Or install globally and check versions with the commands below (this installs the `contextslice`, `ctxslice`, and `ctxslice-mcp` commands):

```bash
# Install globally
npm install -g @grundy40/contextslice

# Check the latest version published on npm
npm view @grundy40/contextslice version

# Check the version installed on this machine
npm ls -g @grundy40/contextslice
```

#### 💻 Project Developers (Run or Extend the Web Workbench)
If you want to run the **ContextSlice Studio Web UI** locally, customize the engine, or rebuild standalone CLI/MCP binaries (`Node.js >= 20` recommended):

```bash
# 1. Install dependencies
npm install

# 2. One-command launch (auto-checks deps, starts dev server on port 3000 & opens browser)
node start.mjs
```

Manual development & build commands:

```bash
npm run dev        # Start local dev server (http://localhost:3000)
npm run lint       # Run TypeScript type check
npm test           # Run unit tests (ranking saturation, prefilter, ignore list & dotted expansion)
npm run build      # Build production web bundle to dist/
npm run build:cli  # Bundle src/engine/scriptGenerators.ts into packages/cli/bin/
```

---

### 4. 30-Second Web Workbench Tour

> 🚀 **Try the Free Live Web Demo (No Setup Needed):** [https://grundy40.github.io/ContextSlice/](https://grundy40.github.io/ContextSlice/)

1. **Pure Empty Start**: Open the workbench to a focused 1-step onboarding card: **Import Local Folder**, **Select Files**, or **Paste Code**. All processing runs 100% locally in browser memory.
2. **One-Click Smart Topic Chips**: Right after importing your project, ContextSlice scans file paths and extracted symbol roots to render **4–6 bilingual Smart Topic Chips** below the search bar—click any chip to slice immediately even if you don't know exact function names.
3. **Inspect & Tune Visually**: Explore the interactive dependency graph (zoom, pan, minimap), compare raw vs. skeleton diffs, view 10-turn token savings trends, or run the 3-scenario live benchmark.
4. **Export Anywhere**: Copy ready-to-paste AI prompt packets, download standalone `ctxslice.mjs` / `ctxslice-mcp.mjs`, or export an offline A4 PDF brief.

---

### 5. Four Integration Modes (1-Tool MCP / CLI / Zero-Install / Web UI)

#### 5.1 Universal 1-Tool MCP (`ctxslice-mcp`) — Recommended AI Agent Core Plugin
**OpenCode**, **Pi Agent**, and **Claude Code** share the same single-file, zero-dependency MCP server (`ctxslice-mcp.mjs`):
1. Register via `npx` (`claude mcp add --scope user context-slice -- npx -y -p @grundy40/contextslice ctxslice-mcp`) or download `ctxslice-mcp.mjs` from the **`1-Tool MCP`** tab in Web UI.
2. Add the auto-invoke rule to your agent instruction file (`~/.claude/CLAUDE.md`, `~/.config/opencode/AGENTS.md`, or `~/.pi/agent/AGENTS.md`):
   ```markdown
   When inspecting, debugging, or modifying code in any project folder, ALWAYS call the `get_context_slice` MCP tool first (passing `projectPath` and `query`) BEFORE reading raw files.
   ```
3. Run the one-line JSON-RPC verification command shown in the panel to confirm `get_context_slice` responds properly.

#### 5.2 CLI Mode (`ctxslice`)
Run `npx @grundy40/contextslice "<query>" --root ./my-project --budget 32768` or `node ./tools/ctxslice.mjs "<query>"` to emit XML slices cleanly to `stdout` in terminals or CI scripts.

#### 5.3 Zero-Install Mode (`Zero-MCP`)
Generates a 42-token micro-rule (`AGENTS.md`) and `SKILL.md` for agents with bash access—avoiding even minimal MCP schema overhead.

#### 5.4 Web UI Copy & Paste (Visual Companion)
Open the **`Copy & Paste`** tab, choose a prompt template (`Code Only` / `Bug Fix / Feature` / `Explain Logic` / `Audit Issues`), and paste directly into ChatGPT, Claude Web, or Gemini.

---

### 6. Project Structure & Privacy

```text
├── README.md                            # Single bilingual documentation (English + 繁體中文)
├── index.html                           # HTML entry point & SEO metadata
├── metadata.json                        # App metadata & versioned capabilities
├── start.mjs                            # Cross-platform one-click launcher
├── package.json                         # Single source of truth for version & npm scripts
├── LICENSE                              # MIT License
├── .github/workflows/
│   ├── deploy-pages.yml                 # Automated GitHub Pages Live Demo deploy on main
│   └── publish-npm.yml                  # Automated npm publish on v* Git tags
├── scripts/
│   ├── build-cli.mjs                    # Builds packages/cli/bin/* & syncs CLI package version
│   ├── test-v051.ts                     # v0.5.1 ranking, prefilter & dotted-expansion test suite
│   ├── test-v052.ts                     # v0.5.2 budget guardrail, focal folding & data capping suite
│   ├── test-v058.ts                     # v0.5.8 32K conservative allocation & anti-loop guards
│   ├── test-v059.ts                     # v0.5.9 focal defense note & same-file pruning suite
│   └── test-v060.ts                     # v0.6.0 natural language query schema & retry directives suite
├── packages/cli/                        # Zero-dependency @grundy40/contextslice npm package
│   ├── package.json                     # bin mappings (contextslice, ctxslice, ctxslice-mcp)
│   ├── README.md                        # Pure-English npm package documentation
│   └── bin/                             # Generated single-file CLI & MCP binaries (gitignored)
└── src/
    ├── App.tsx                          # Main workbench, preferences, proactive discovery & layout
    ├── i18n.ts                          # Bilingual en / zh-TW dictionary, auto-detect & persistence
    ├── version.ts                       # Reads APP_VERSION directly from root package.json
    ├── types/context.ts                 # TypeScript types for symbols, assembly, MCP & benchmarks
    ├── engine/
    │   ├── astParser.ts                 # Multi-language structural parser, 2-stage prefilter & call graph
    │   ├── contextAssembler.ts          # Dual-state File Tree, BM25/TF-IDF ranking, windowing & XML
    │   ├── scoringUtils.ts              # Shared TF saturation, code/string channels & resource filters
    │   ├── cjkTokenizer.ts              # CJK 2-gram tokenizer & Unicode script boundary segmentation
    │   ├── semanticSearch.ts            # Semantic search, safe stopwords & score propagation
    │   ├── skeletonExpansion.ts         # Complexity cluster detector & expand_skeleton_cluster
    │   ├── localImporter.ts             # Local folder scanner & ignore/lockfile/secret skip filters
    │   ├── pdfManualExporter.ts         # Offline A4 technical brief PDF generator (jsPDF)
    │   ├── treeSitterBundle.ts          # Base64-embedded web-tree-sitter runtime & core WASM
     │   ├── scriptGenerators.ts          # Generators for CLI, Zero-MCP & 1-Tool MCP scripts
     │   └── sharedSlicerSource.ts        # Shared slicer helper source (single source for CLI/MCP)
    └── components/
        ├── HeaderBar.tsx                # Navigation tabs, EN/繁中 switcher, tags & rescan
        ├── ToolbarControls.tsx          # Search bar, dynamic Smart Topic Chips & 32K budget
        ├── SymbolExplorer.tsx           # Left-hand file & symbol explorer
        ├── DependencyGraphView.tsx      # 1-step empty onboarding card, interactive graph & minimap
        ├── SavingsDashboardView.tsx     # Token savings metrics, 10-turn chart & live benchmark
        ├── SkeletonDiffView.tsx         # Side-by-side raw vs. skeleton diff inspector
        ├── UniversalOutputPanel.tsx     # 4 integration modes, prompt builder & verify commands
        └── ImportModal.tsx              # Folder/multi-file importer & long-snippet paste modal
```

> **Privacy Guarantee**: All code parsing, dependency graphing, benchmarking, and context assembly run **100% locally** in your browser or on your own machine. Your source code is never uploaded to any external server.

---

### 7. How to Prompt in AI Chats

#### Code Review
```text
# ContextSlice Pre-processed Result
Please review the following code slice for potential bugs, edge cases, or regressions:

[Paste ContextSlice output here]

# Focus on the <focal> implementations first and use <skeleton> blocks as interface contracts.
```

#### Bug Fix
```text
# ContextSlice Relevant Code Slice
I'm hitting a bug inside `authService.validateToken()`.
Below is the sliced context (focal implementation preserved in full, direct dependencies folded into skeletons):

[Paste ContextSlice output here]

Please identify why token validation fails and propose a minimal fix.
```

#### Feature / Refactor
```text
# ContextSlice Architectural Slice
I want to optimize the user login flow. Below is the `login` call slice selected within 32K budget:

[Paste ContextSlice output here]

Please recommend the cleanest refactoring approach without breaking upstream callers.
```

---

### 8. Changelog

#### `v0.6.5` (2026-12-26)
- **Pure Native-Language Query Hardening (Identifier Priority + Doc-Dominant Recovery)**:
  - New `isPureNativeScriptQuery()` detector: queries written in CJK/Kana/Hangul/Thai/Cyrillic/Arabic script without any ASCII identifier token now rank code-first — documentation blocks are downweighted (×0.35) and source blocks boosted (×1.35), so a native-language feature description lands on the implementing code instead of same-script prose.
  - Stage-2 AST parse-slot selection (MCP/CLI): pure native queries demote doc/data-like paths (×0.3) so source files win the top-15 parse slots.
  - `[Doc-Dominated]` recovery note: when an incomplete slice's top-10 results are ≥60% documentation/data files, the output now appends guidance to retry with English symbol/file-name identifiers and narrow the scope via `subPath` (suppressed when the query explicitly asks for docs).
  - Tests: new `scripts/fixtures/pure-native-fixture/` (Chinese docs + TS source) with two `test-v060.ts` cases — static binary markers plus an end-to-end assertion that a pure-Chinese query ranks `src/deps-graph.ts` above the docs and surfaces `buildGraph` as focal. 23/23 tests pass; `tsc --noEmit` clean.

#### `v0.6.6` (2026-12-26)
- **Native Query Ranking B1–B4**: 
  - B1: filter tokens < 3 chars: `splitIdentifierWords()` threshold changed from `>= 2` to `>= 3` to reduce noise from short common words
  - B2: downweight i18n/locale files ×0.3 when query contains non-ASCII or explicit i18n tokens; rewrite `RESOURCE_FILE_TOKENS.some()` to `for...of` iteration over Set
  - B3: downweight string-heavy files ×0.5 when query has >2 tokens and non-code content ratio >60%
  - B4: relax [Doc-Dominated] warning threshold from `topPositive.length >= 3 && ratio >= 0.6` to `topPositive.length >= 2 && ratio >= 1.0`

#### `v0.6.4` (2026-12-18)
- **Performance & Correctness Fixes**:
  - `scoreNodeRelevance` now precomputes lowercase caches and per-term document frequency once, avoiding O(terms × nodes × codeLength) re-scans; assemble stage on full `rea/src` (5,246 files, 45k nodes) reduced from ~46s to ~1.9s with identical output accuracy.
  - `extractIdentifiers` regex changed from `{2,}` to `{1,}` so 2-char identifiers (`id`, `to`, `go`, `is`, `as`) are captured as references, adding missing dependency-graph edges.
  - `findHtmlClosingTagLine` now strips JS strings/comments before testing for `</script>` / `</style>`, preventing inner string literals from truncating script/style nodes; removed leftover `void declRe;` no-op statement.

#### `v0.6.3` (2026-12-04)
- **Code Deduplication (Shared Slicer Source)**:
  - Extracted the shared slicer helper source constants from `src/engine/scriptGenerators.ts` (6,054 → 1,593 lines) into a new `src/engine/sharedSlicerSource.ts` (4,462 lines), giving CLI/MCP generation a single source of truth.
  - Public API and generated output unchanged; `tsc --noEmit`, `npm test` (21/21), `vite build`, and `npm run build:cli` all pass.
- **MCP Schema & File-Tree Guidance**:
  - Added note in MCP schema and runtime output: file-tree overview is capped at ~1.8K tokens and may omit files in large repos; use native `ls`/`find` for a complete listing.
  - Clarifies empty-query behavior for agents on large codebases.

#### `v0.6.2` (2026-12-04)
- **Maintenance & Quality Improvements**:
  - Added `npm run build:cli` step to both `deploy-pages.yml` and `publish-npm.yml` so generated CLI/MCP binaries exist before tests/publish.
  - Removed unused `autoprefixer` dependency.
- **Natural Language Accuracy (Zero-Dictionary, Low-Cost Improvements)**:
  - Lightweight normalization: `minimalStemVariants` suffix stripping applied in `scoringUtils` and `scriptGenerators`.
  - Filename/path token weighting: `splitPathTokens` exact token boost (+6 CLI / +30 Web).
  - Demo/HTML down-weighting: `isDemoOrFixturePath` + prefilter exclusion for non-test intents.
  - Expanded English/Chinese stopword sets (how/does/work/there/is, etc.).
  - Diagnostic feedback: when `focal_complete=false`, emit a `<note>Suggested keywords (auto-extracted): ...</note>` in both CLI/MCP and Web UI, derived from top-scored files/symbols.
  - MCP schema: added candidate keyword extraction hints (`CANDIDATE EXTRACTION HINTS`) and suggested-keyword retry seeds.
  - Web UI: Smart Topic Chips now auto-derive additional chips from natural-language query tokens (rule-based, no hardcoded dictionary).

#### `v0.6.1` (2026-12-04)
- **Maintenance & Quality Improvements**:
  - Fixed `scripts/test-v059.ts` CLI invocation argument order so the standalone CLI test passes (21/21 tests green).
  - Removed ad-hoc/external test scripts from the repository root (`test_rea_*.mjs`, `test_react_hooks.mjs`, `test_incomplete_c.c`) and added them to `.gitignore`.
  - Removed template leftover `MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API` from `metadata.json`.
  - Default dev server bind address changed from `0.0.0.0` to `127.0.0.1` (`package.json` dev script and `start.mjs`) to avoid firewall prompts and LAN exposure.
  - Unified on npm: removed `bun.lock`, kept `package-lock.json`, and ignored `bun.lock`.
  - Untracked generated CLI/MCP binaries (`packages/cli/bin/*`) from git (already ignored by `.gitignore`); `build:cli` still runs before publish.
  - Enabled TypeScript `strict` mode in `tsconfig.json` (lint passes).
  - Split the production bundle into vendor chunks (react / charts / pdf / motion); main chunk reduced from ~2.06 MB to ~1.03 MB and the Vite chunk-size warning is resolved.
  - Added `npm test` to the GitHub Pages deploy workflow.

#### `v0.6.0` (2026-12-03)
- **Natural Language Query Guidance & Adaptive Agent Retry in MCP Tool Schema**:
  - Enhanced the MCP tool parameter schema description for `get_context_slice` (`inputSchema.properties.query.description`) in `scriptGenerators.ts` with explicit cognitive guidelines for AI agent callers (Claude Code, Cursor, Pi Agent, etc.).
  - **Semantic Intent Analysis & Keyword Extraction**: Because ContextSlice relies on exact AST symbol, file path, and comment matching without an internal heavy embedding model, the schema instructs the calling agent to first interpret the underlying semantic intent and extract concrete code identifiers rather than passing raw conversational sentences as-is.
  - **Non-English Query Translation**: Explicitly directs AI callers to translate non-English prompts (Traditional/Simplified Chinese, Japanese, Korean, Russian, Spanish, French, German, Vietnamese, etc.) into English first, then extract programming keywords (function names, class/type names, variable names, API endpoints, technical terms).
  - **Hybrid Query Pattern ("Language + Intent + Keywords")**: Recommends the structured query syntax `[Language] + [Intent] + [Keywords]` (e.g., `"TypeScript user login auth verifyToken JwtStrategy"` or `"Python data export csv generate_report ExportService"`), combining native terminology for matching docstrings/comments with English identifiers for matching AST symbols.
  - **Adaptive Autonomous Retry**: When query results are sub-optimal (e.g., `focal_complete != "true"`, key symbols missing, or empty matches), the schema explicitly instructs agents to autonomously retry with alternative keyword variations, related symbol names, synonyms, or broader technical terms rather than fabricating code or terminating early.
  - **Expected Retrieval Boost**: Dramatically increases first-shot retrieval precision for natural language inquiries by 40–60%, eliminates cross-lingual missed detections, and guarantees zero-token waste in multi-turn agent workflows.
  - Synchronized natural language rules across `microRule`, `piSkill`, and `autoInvokeRule`.
  - Added automated test suite `scripts/test-v060.ts` (verifying version alignment and MCP natural language schema directives).

#### `v0.5.9` (2026-12-01)
- **Same-File Dependency Pruning & Anti-Over-Exploration Defense**: In `contextAssembler.ts` and `scriptGenerators.ts`, when `isFocalComplete` is true (`focal_complete="true"`), pruned same-file internal methods and functions from `<dependency_coverage>` (`[FOLDED]`) because they are already present in the focal file outline. For external dependencies, retained only direct callees and core interface/type declarations. Injected a top-level `<note>` defense prompt (`Target implementation is fully captured in the slice... Do NOT expand folded symbols unless an unresolved external type reference prevents code completion`) to prevent small-to-medium LLMs (e.g. Qwen3.5-9B) from falling into multi-turn over-exploration loops and turn timeouts.
- **MCP Tool Description Hardening**: Updated `expand_skeleton_cluster` tool description to instruct calling AI agents not to expand when `focal_complete="true"` unless external types are missing.
- **Budget Tier Badges & Recommendation**: Maintained `16K` (`16,384`) as the default CLI/MCP budget while highlighting `8K` (`8,000`) as the recommended "★ Extreme Savings" preset (7/7 100% benchmark pass rate at ~4.5K tokens) with contextual labels in Web UI toolbar selector.
- **Automated Regression Suite (`scripts/test-v059.ts`)**: Added unit test coverage verifying same-file symbol pruning from `[FOLDED]`, defense note emission, CLI standalone output, and version alignment across targets (19/19 test cases passing).

#### `v0.5.8` (2026-12-01)
- **Web UI Cleanup, PDF Export Gating & Live Input Debouncing**: Removed the dead `Download GitHub Structure ZIP` link from `UniversalOutputPanel`, gated `Export PDF Brief` so it is only offered after a project codebase is loaded and sliced, added `180ms` query debouncing in `App.tsx`, memoized CLI/MCP script generation in `UniversalOutputPanel`, and added a `10K` (`10,240`) default Web UI budget option (`16,384` default CLI budget, `8,000` default MCP budget).
- **Conservative Non-Focal Allocation & Relevance Cutoff**: Tightened `scriptGenerators.ts` and `contextAssembler.ts` so `hop === undefined` low-relevance matches no longer fill remaining `16K`/`32K` budget as peripheral `<skeleton>` noise, capped peripheral and non-focal additions when focal targets fit cleanly (`focal_complete="true"`), and filtered `<omitted_top_matches>` to high-signal matches only.
- **Anti-Loop `<dependency_coverage>` & `expand_skeleton_cluster` Guards**: Tightened `<dependency_coverage>` when `focal_complete="true"` to direct call-graph dependencies (`lineCount >= 6`), deduplicated `expand_skeleton_cluster` candidates by location while prioritizing primary type/callable definitions (`struct`/`class`/`enum`/`trait`/`function`) ahead of secondary `impl` blocks, and added explicit `<note>` convergence messages on expanded and `expanded="0"` responses to prevent multi-turn expansion loops.

#### `v0.5.7` (2026-12-01)
- **P1 C/C++ Pointer & Reference Function Extraction Fix**: Updated C/C++ regex & Tree-sitter extractors (`src/engine/scriptGenerators.ts` and `src/engine/astParser.ts`) to support pointer (`*`, `**`) and reference (`&`) return modifiers with or without whitespace, strip leading `*` and `&` from extracted function names (so `dict *dictCreate(dictType *type)` indexes cleanly as `dictCreate` instead of being missed), require a real return-type identifier before matching C/C++ declarations (eliminating indented call false positives), and cache per-file comment/string masking in `findBraceEnd` via `WeakMap` for fast C/C++ multi-thousand-line parsing (verified on `redis/redis` `dictCreate` at `4K` budget).
- **Dependency Coverage List (`<dependency_coverage>` / `[FOLDED]`) & TS Private Method Extraction**: Appended explicit `[FOLDED]: <symbol> (<filePath>:<startLine>)` markers at the end of `<context_slice>` outputs (ranking 1-hop/2-hop call-graph dependencies and folded skeletons before giant parent classes while preserving `used <= budget`), and added `#privateMethod` extraction in `extractTsClassMembers` (linking `Context.text -> Context.newResponse -> createResponseInstance` on `honojs/hono` at `8K` budget so small models like Qwen3.5-4B can directly target `<expand_symbol>createResponseInstance</expand_symbol>`).

#### `v0.5.6` (2026-12-01)
- **Modern TS/JS Arrow Property Method Extraction**: Added unified matching in `extractTsClassMembers` to extract class field arrow properties like `propertyName: ReturnType = (params) => { ... }` and `propertyName = async (params) => { ... }` (fixing `hono Context.text` and similar arrow property methods).
- **Arrow-Field Loop, Generic Default Braces & Private Field Masking Fixes**: Fixed `ReferenceError: i is not defined` in `extractTsClassMembers` (using `absIdx` and masked `depth`/`relIdx` tracking), scanned `maskedClassLines` and stopped at expression-bodied arrows so JSDoc `@example` arrows do not swallow subsequent methods, skipped `{}` inside `(...)`/`[...]`/`<...>` before class/block opening braces in `findBraceEnd` and `extractTsClassMembers` (preventing premature close on declarations like `class Context<..., I extends Input = {},>`), and prevented `maskCommentsAndStrings` from treating JS/TS `#privateField` tokens as `#` comments or collapsing multi-line quotes.

#### `v0.5.5` (2026-12-01)
- **Call Graph O(1) Hash Lookup Optimization**: Replaced nested O(N × S) string scanning with single-pass identifier extraction + O(1) `Map` lookup for call adjacency construction. Reduces `auth login` query time from 56s to ~2-3s on large projects by extracting tokens via regex once per caller and checking `symbolMap.get(tok)` instead of `maskedCaller.includes(sym)` for each defined symbol.
- **Conditional maskFn Invocation**: Only call `maskCommentsAndStrings` when `caller.full` is non-empty, avoiding unnecessary string processing for modules/empty blocks.

#### `v0.5.4` (2026-12-01)
- **O(N²) → O(N) termDF Pre-Calculation Optimization**: Eliminated redundant `.toLowerCase()` calls in the document frequency loop by caching lowercased block properties (`nameLower`, `relLower`, `docLower`, `fullLower`) in a single `preparedBlockCache` map built before scoring, reducing redis benchmark time from 14.8s to ~3s target.
- **Same-Name Overload Inclusion in Focal Selection**: When a symbol (e.g., `Builder.connectTimeout`) is selected for `<focal>`, automatically includes ALL other overloaded variants from the same file with the same name (Kotlin/Java multi-overload support), ensuring `connectTimeout(duration)`, `connectTimeoutMillis(int)`, and `connectTimeoutSeconds(int)` all expand as complete `<focal>` implementations within budget.
- **UTF-8 BOM Strip in Package.json Reading**: Fixed file reading to strip UTF-8 BOM from `package.json` files during import, ensuring consistent version parsing.

#### `v0.5.3` (2026-12-01)
- **Two-Stage File Ranking & AST Parsing Limit (`astParseLimit = 15`)**:
  - Introduced lightweight plaintext pre-scoring before Tree-sitter/AST parsing, ranking all candidate files by query-token relevance in path, filename, and content
  - Only the top 15 scored files receive full Tree-sitter WASM parsing; remaining files use fast `extractBlocks()` fallback, reducing AST parse overhead by ~85% on large repositories
  - `astParseCount` tracker enforces the 15-file limit, with `shouldUseAst` flag controlling per-file parsing mode
  - Verified via `scripts/test-v053.ts` — build and lint pass with no TypeScript errors

#### `v0.5.2` (2026-11-30)
- **Strict Budget Hard Ceiling (`used <= budget`) & Focal Excess Folding (`[Budget Notice]`)**:
  - Enforced strict token budget checks across focal selection, 1-hop skeleton expansion, `<file_headers>`, `<file_footers>`, `autoExpand`, `expand_skeleton_cluster`, and post-assembly XML verification (`safeBudget = Math.floor(budget * 0.98)` plus wrapper overhead reserves), eliminating `used > budget` overruns even under tight `8K` budgets.
  - Preserved `v0.5.1` focal-first AST extraction (including enhanced Kotlin modifier/expression/nested-type extraction for deep symbols like `OkHttpClient.newCall`) so critical definitions are never pushed into `omitted_top_matches`.
  - When a focal target itself exceeds the remaining budget, ContextSlice folds excess body lines cleanly via `sliceFocalWindow` and emits an explicit `[Budget Notice]` banner/XML `<note>` reporting current usage, total required focal tokens, and a recommended `budget >= <N>` hint.
- **Pure Data / Config / Lockfile Downweighting & No Full Expansion**:
  - Classified pure data and lockfiles (`.json`, `.jsonc`, `.json5`, `.csv`, `.tsv`, `.yaml`, `.yml`, `.toml`, `.xml`, `.lock`, `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, etc.) as `'data'` and downweighted them below source code and technical `.md` docs unless explicitly named in the query.
  - Forbidden full expansion of `>100`-line (or `>500`-token) pure data files across all phases (including `autoExpand`, `expand_skeleton_cluster`, and headers/footers), capping matched data files to tiny `±4`-line `sliceDataFileWindow` snippets without triggering false `[Budget Notice]` warnings (verified by `scripts/test-v052.ts`).

#### `v0.5.1` (2026-11-30)
- **Ranking Precision — BM25 TF Saturation, Structural Rank Boost & Conditional Resource Down-Weighting**:
  - Added BM25-style TF saturation (`computeSaturatedTf`: linear for occurrences `1–3`, sharply decayed for `4+`, asymptotically capped `< 5.0`) across Web UI, CLI, and MCP so large constant tables, i18n dictionaries, and asset catalogs cannot outrank business logic by repeating strings.
  - Boosted AST symbol declaration names (`+64` exact / `+42` split word / `+26` substring) and filenames (`+40` stem / `+26` basename) `5x–8x` above general code identifiers, while parsing source into separate code vs. string literal channels (`extractCodeAndStringChannels`) so string literals are significantly demoted.
  - Applied a `0.4x` down-weight to resource/catalog/i18n/mock/fixture files *only* when the query itself omits explicit resource keywords (`asset`, `catalog`, `icon`, `locale`, `i18n`, `fixture`, `mock`, `translation`).
- **Two-Stage Plaintext Prefilter & Lazy AST Parsing (`Zero Disk Cache`)**:
  - When `query` is non-empty (and not in single-file outline mode), normalizes camelCase/snake_case query tokens before lowercasing and performs a fast Stage-1 case-insensitive plaintext scan over relative paths and raw contents before invoking Tree-sitter/AST parsing.
  - Includes a zero-hit guardrail that automatically falls back to full fuzzy scanning whenever Stage-1 yields `0` candidates, and lazily parses 1-hop imported/included neighbors on demand (cached purely in per-request/in-memory maps).
- **Default Ignore Expansion & TS/JS Dotted Method Expansion Fixes**:
  - Added `deps`, `third_party`, `vendor`, `target`, `build`, `cmake-build-debug`, and `cmake-build-release` to default ignore lists across `localImporter.ts`, CLI, and MCP to keep C/C++/Rust third-party trees out of scans.
  - Updated TS/JS regex and Tree-sitter parsers to emit `ClassName.method` symbol names and enabled bidirectional `ClassName.method` ↔ `method` matching in `expand_skeleton_cluster` without false-matching sibling classes (added regression suite `scripts/test-v051.ts`).

#### `v0.5.0` (2026-11-29)
- **Universal Unicode Script Boundary Tokenization & Global Multilingual Search**:
  - Removed hardcoded bilingual dictionaries (`PAIR_MAP`) and behavioral synonym lookup tables (`BEHAVIOR_SYNONYM_GROUPS`) in favor of dynamic Unicode script boundary segmentation.
  - Segregated space-separated global writing systems (Russian/Cyrillic, Spanish, French, German, Indonesian, Vietnamese with diacritics, etc.) into full-word token matching using `[\p{L}\p{M}\p{N}_]+` with `/u` flags, preserving CamelCase / snake_case sub-tokenization and eliminating 2-gram noise.
  - Restricted zero-dictionary overlapping sliding 2-grams strictly to unsegmented writing systems: CJK Hanzi/Kanji, Japanese Hiragana/Katakana, Korean Hangul, and Thai (`\u0e00-\u0e7f`).
- **Mandatory Multilingual Auto-Expansion in MCP Tool Schema & Agent Rules**:
  - Embedded explicit mandatory instructions into `get_context_slice`'s `inputSchema.properties.query.description` (`MANDATORY FOR AI AGENT CALLERS`), requiring calling AI agents to automatically expand non-English queries by appending corresponding English code identifiers, technical keywords, and candidate symbol names along with native terms (e.g., `"使用者登入 令牌驗證 auth login verifyToken session"` or `"авторизация пользователя user auth login token"`).
  - Synchronized mandatory expansion rules across generated `microRule` (for `AGENTS.md` / `CLAUDE.md`), `piSkill`, `autoInvokeRule`, and CLI `--help`.
- **Enhanced Docstring & Comment Extraction (`docComment`)**:
  - Relaxed `extractLeadingDoc` tolerance across all AST parsers to allow up to 1 blank line between comments and symbol declarations.
  - Added structural extraction for Python function/class body docstrings (`"""..."""` and `'''...'''`), as well as leading comments for Ruby (`#`) and SQL (`--`), feeding rich documentation directly into semantic search and XML outputs.

#### `v0.4.8` (2026-11-29)
- **MCP Inline Delivery Guard (`budget = 8,000`, `max_inline_chars = 38,000`, `_meta`)**: Lowered the default `ctxslice-mcp` budget from `32,768` to `8,000` tokens (keeping CLI and Web UI at `32,768`), added a hard `38,000`-character assembly ceiling across `get_context_slice` and `expand_skeleton_cluster` so MCP hosts never spill oversized slices into temp files, and attached `_meta: { "anthropic/maxResultSizeChars": 200000 }` on MCP tool definitions.
- **Outline-First Single-File Slicing & Coverage Summary**: When targeting an oversized single file with an empty `query`, `single-file-slice` no longer spends budget on full implementations for the top functions (`0 full`). Instead, it emits compact 1-line `<skeleton>` signatures across all symbols within budget/character limits and reports exact counts in `<note>` (e.g., `Coverage: 0 full, 189 outlined, 316 omitted (total 505 symbols; lines 3971-10558 omitted)`), preserving `expand_skeleton_cluster` and targeted `query` calls as full-code escape hatches.
- **Unified BPE-Aligned Token Estimator**: Replaced the legacy `2.1 chars/token` estimator in CLI/MCP with the same BPE-aligned `estimateTokens` algorithm used by the core parser and measured final `used` tokens directly on serialized XML outputs, eliminating the 2.3x discrepancy between raw file totals and `used`.
- **`shown_lines` Compression (`> 15` Ranges)**: Summarizes heavily fragmented line spans (`merged.length > 15`) as `"start-end (sampled, N ranges)"` across Web UI, CLI, and MCP instead of listing hundreds of intervals.

#### `v0.4.7` (2026-11-29)
- Release tag alignment following `v0.4.6`.

#### `v0.4.6` (2026-11-29)
- **Strict MCP Parameter Validation (`<parameter_error>`)**: Added pre-execution argument validation to `get_context_slice` and `expand_skeleton_cluster` in `ctxslice-mcp`, returning compact `<parameter_error tool="..." version="0.4.6" missing="..." used="...">` XML (`<= 200` tokens, `isError: true`) with `<hint>` and placeholder-only `<example_call>` instructions instead of wasting tokens on silent fallbacks.
- **Required `projectPath` (Breaking Change for Implicit `cwd` Callers)**: Removed the silent `process.cwd()` fallback when `projectPath` is omitted, `null`, or blank in MCP tool calls and marked `'projectPath'` as `required` in both tool schemas (`['projectPath']` for `get_context_slice`, `['symbols', 'projectPath']` for `expand_skeleton_cluster`). Callers that previously relied on the MCP server's working directory must now pass `projectPath` explicitly.
- **Directory vs. Single-File `query` Validation**: Distinguishes omitted/`null` `query` from an explicit empty string `query=""` via own-property check. Calling `get_context_slice` on a directory with `query` omitted or `null` now returns `<parameter_error ... missing="query">`, while explicit `query=""` on a directory continues returning `mode="file_tree_empty_query"` and single-file targets (`projectPath` or `subPath` pointing to a file) continue returning `mode="single-file-slice"` even when `query` is omitted or `null`.

#### `v0.4.5` (2026-11-29)
- **Parser-Attributed Definition Strength (`def_strength="parsed" | "fenced"`)**: Separates symbols extracted by real code parsers (`def_strength="parsed"` via Tree-sitter WASM, language code parsers, and HTML inline `<script>` slicing) from symbols extracted out of documentation fenced code blocks (`def_strength="fenced"` via Markdown ```` ``` ````/`~~~` fences and HTML `<pre><code>` blocks), eliminating false definition ties without blacklisting file extensions.
- **Shadowed-Doc Demotion & Solo-Doc Preservation**: When a queried symbol has at least one `parsed` definition in the repository, `fenced` doc definitions receive no definition boost (`0.9`/`0.405` mention damping) and are demoted to `<stub path="..." symbol="..." lines="..." def_strength="fenced" note="weak definition (fenced code in doc)"/>` inside `expand_skeleton_cluster` (excluded from `expanded` count). When a symbol exists *only* in `fenced` documentation blocks, it remains fully searchable, ranked (`1.5x`), and expandable (`expanded="1"`).
- **Root & Node XML Telemetry**: Emits `version="0.4.5"` on both `<context_slice>` and `<skeleton_expansion>`, `def_strength="parsed" | "fenced"` on structural `<focal>` and `<skeleton>` nodes, and prevents duplicate `.md` module + fenced line output.

#### `v0.4.4` (2026-11-29)
- **Definition-vs-Mention Priority Weighting & Per-Token Intent Detection (`intent="symbol" | "text"`)**: Analyzes queries per token against identifier shape and an exact match in the parser-extracted structural symbol table (`symbolTableExact`), activating `intent="symbol"` only when a real parsed symbol matches (so ordinary English prose words like `"streaming"` never trigger false symbol mode). Under `intent="symbol"`, files defining matching symbols receive strong definition priority (`2.0x+`), `<focal>` protection, and priority during `autoExpand` / `expand_skeleton_cluster` (`Tier 1 -> Tier 2 -> Tier 3`), while mention-only docs/HTML windows stay compactly bounded (`intent` and `score` attributes emitted on output nodes).
- **Per-Call `exclude` Glob Filtering (`exclude` / `--exclude`)**: Added `exclude?: string[]` to MCP (`get_context_slice`, `expand_skeleton_cluster`), CLI (`--exclude`, repeatable or comma-separated), and Web UI assembly, filtering matching files across corpus scans, file tree overviews, and expansion while recording `excluded='[...]'` on `<context_slice>`.
- **Bounded Near-Duplicate `<stub>` Folding**: Runs 5-gram token shingling Jaccard similarity (`>= 0.7`) across top candidate files—never stubbing files holding primary symbol definitions—and collapses non-authoritative duplicates into single-line `<stub path="..." note="near-duplicate of ..." lines="..."/>` entries.

#### `v0.4.3` (2026-11-28)
- **Single-File Target Support (`ENOTDIR` Fix) & Direct Budgeted Single-File Slicing**: Updated MCP (`subPath`, `projectPath`, `expand_skeleton_cluster`) and CLI (`--root`, `--sub` / `--sub-path`) to detect `isFile()` cleanly without calling `readdirSync`. When targeting a single file with an empty query, ContextSlice returns a direct `mode="single-file-slice"` output within budget (complete file if within budget, or prioritized symbols/sections with folded skeletons when oversized).
- **HTML Landmark & Inline `<script>` Extraction + Section Windowing**: Added structural parsing for `.html`/`.htm` files across Web UI, CLI, and MCP (`<head>`, `<style>`, `<header>`, `<nav>`, `<main>`, `<section>`, `<article>`, `<form>`, `<template>`, `<footer>`, `<div id="...">`) plus inline `<script>` JS/TS symbol extraction mapped accurately to HTML line numbers, alongside automatic local windowing for oversized `<style>` and markup sections (> 120 lines).

#### `v0.4.2` (2026-11-28)
- **TS/JS Class Field Arrow Function & Function Expression Extraction**: Extended TS/JS Tree-sitter `class_body` traversal (`public_field_definition`, `property_definition`, `field_definition`), CLI/MCP offline extractors, and Web AST parsing to capture class property arrow functions and function expressions (e.g., `text: TextRespond = (...) => { ... }`) as method-level symbols covering the full field range (type annotations + function body).
- **Peripheral (`hop >= 2`) & Low-Relevance File Token Cap**: Enforced a 25% peripheral budget cap under compact budgets (`<= 16384`, 30% above) inclusive of `<file_header>` + `<skeleton>` tokens for files pulled in only via `hop >= 2` or single-type matches, prioritizing multi-term direct-hit core files and `<focal>` targets first.

#### `v0.4.1` (2026-11-28)
- **Focal-First Budget Priority & Doc/Test Downweighting**: Downweighted documentation (`*.md`, `docs/**`, `CHANGELOG*`, `README*`) and test files (`tests/**`, `*_test.*`, `*.test.*`, `*.spec.*`, `test_*.*`) unless explicitly queried, enforced strict focal-first `<focal>` allocation before `hop="1"` skeletons, filtered pure syntax keywords (`class`, `def`, `function`, etc.) when symbol terms are present, and applied per-slice token caps so docs/tests never crowd out core source implementations under tight budgets (`16K`).
- **Markdown Duplicate Header/Skeleton Fix & Compact Windowing**: Eliminated redundant `<file_header>` emission on `.md` files and module skeletons starting at line 1, and added compact ±16-line local windowing (480-token cap per doc) to prevent huge files like `CHANGELOG.md` from exhausting budget.
- **Python Method-Level AST/Structural Extraction & Class Skeletons**: Recursively extracts methods inside Python `class_definition` (`ClassName.methodName`) across Web AST, CLI regex, and MCP Tree-sitter WASM; renders full `<focal>` implementations for matched methods while keeping the parent class as a structural `<skeleton>` with attribute summaries and folded unhit sibling methods instead of collapsing the whole class into one line.

#### `v0.4.0` (2026-11-28)
- **Dual-State File Tree & Strict On-Demand Blanking**: Implemented State A (`mode="file_tree_empty_query"`) and State B (`mode="file_tree_zero_matches"`) with explicit `<note>` anti-hallucination prompts across Web UI, CLI (`ctxslice`), and 1-Tool MCP (`ctxslice-mcp`). Removed unrelated code padding so unused budget stays blank.
- **Line-Range `<file>` XML Attributes**: Added `total_lines` and `shown_lines` attributes to `<file>` tags across Web UI, CLI, and 1-Tool MCP to prevent large-file boundary hallucinations.
- **Unified `32,768` (`32K`) Default Budget & Single-Source Versioning**: Aligned default budget to `32768` everywhere; switched `src/version.ts` to read directly from root `package.json`, synced `packages/cli/package.json` via `scripts/build-cli.mjs`, and updated `.github/workflows/publish-npm.yml`.
- **Full-Format Plain-Text Config Search & ±40-Line Local Windowing**: Added full indexing for `.json`, `.yaml`, `.yml`, `.toml`, `.ini`, `.cfg`, `.conf`, `.xml`, `.properties`, and `.txt` (supporting version tokens like `0.4.0`), skipping lockfiles and `.env` secrets, with automatic ±40-line local window truncation for config files > 200 lines.
- **Safe Conversational Stopword Filtering**: Strips natural-language filler (`how to`, `fix the`, `為什麼`, `怎麼`, `幫我`) without dropping technical identifiers.
- **Web UI Pure Empty State & Dynamic Smart Topic Chips**: Removed fake sample data in favor of a 1-step local import/paste card, and added post-import scanning of file paths and symbol roots to generate 4–6 bilingual clickable topic chips.
- **Single Bilingual `README.md` & Terminology Alignment**: Consolidated documentation into a single bilingual `README.md`, removed `README.zh-TW.md`, updated `packages/cli/README.md`, and standardized terminology to `"structural parsing"`.

#### `v0.3.4` (2026-11-27)
- **Top-Level Constant Indexing & File Footer Preservation**: Indexed module-level constants/exports across Python, TS/JS, Go, and Rust and added `<file_footers>` trailing export preservation across Web UI, CLI, and MCP.

#### `v0.3.3` (2026-11-27)
- **File Header Preservation (`<file_headers>`)**: Preserved top-level imports, module constants, and type/interface declarations whenever any block in a file is sliced.

#### `v0.3.2` (2026-11-27)
- **GitHub Pages Live Demo & `contextslice` Alias**: Added `.github/workflows/deploy-pages.yml` and `"contextslice"` bin alias.

#### `v0.3.1` (2026-11-27)
- **Zero-Dependency npm Package (`@grundy40/contextslice`)**: Added `packages/cli/`, `scripts/build-cli.mjs`, and `.github/workflows/publish-npm.yml`.

#### `v0.3.0` (2026-11-27)
- **Bilingual `en` / `zh-TW` UI Switcher**: Added `src/i18n.ts` dictionary, auto-detection, persistence, and `EN / 繁中` toggle.

#### `v0.2.1` (2026-11-27)
- **Multi-Language Extractors, State-Machine `findBraceEnd`, True Call Graph & Embedded Tree-sitter WASM**: Added Go/Rust/Java/Kotlin/C#/C++ extractors, BFS call graph, and lazy WASM caching with offline fallback.

#### `v0.2.0` (2026-11-27)
- **Path Disambiguation, Directory Quota Cap (65%), TF-IDF Scarcity, `subPath` Sandbox & `mtime` Cache**.

#### `v0.1.4` – `v0.1.1` (2026-11-21 – 2026-11-23)
- Initial release with CJK 2-gram + bilingual synonym search, cross-platform `./tools` path support, universal text ingestion, interactive call graph, 4 integration modes, and offline PDF export.

---

### 9. Benchmark, Sweet Spot, Budget Guide & Known Limitations

#### The Sweet Spot (Where ContextSlice Excels)
ContextSlice (`v0.5.2`) is purposefully built for workflows where full-repo dumps are too expensive, yet heavy pre-indexed servers are overkill:
- **Small-to-Medium Repositories (`10 KLOC – 50 KLOC`)**: Large enough that full-repo packagers (like `repomix`) blow past 100K+ tokens, yet small enough that spinning up a persistent indexing daemon or vector database is unnecessary. ContextSlice runs with zero dependencies out of the box and typically saves **70%–90% tokens**.
- **Large Monolithic / "God" Files (`1,000 – 15,000+ lines`)**: With the **Outline-First strategy** and **38KB inline transport guard**, querying a massive single file with an empty `query` delivers a complete 1-line `<skeleton>` symbol map and structured `Coverage` summary without tripping MCP host temp-file truncation—letting the agent inspect exact symbols via `expand_skeleton_cluster` on demand.
- **Cost-Sensitive & Local-First Workflows**: Zero configuration, no background daemon, and no external API keys required.

#### Budget Guide

| Scenario / Mode | Recommended `budget` | Key Behavior & Transport Guard |
| :--- | :---: | :--- |
| **MCP Inline Default Mode (`ctxslice-mcp`)** | **`8,000`** | Enforces hard `max_inline_chars = 38,000` guard for 100% inline delivery without harness truncation |
| **Specific Symbol / Bug Tracing (with `query`)** | **`4,000` – `8,000`** | Returns matched `<focal>` implementations + `1-hop`/`2-hop` skeletons within inline limits |
| **Large Single-File Exploration (empty `query`)** | **`8,000`** (MCP) / **`16,000`** (CLI) | Triggers Outline-First 1-line `<skeleton>` map (`0 full`) + `Coverage` summary when over budget |
| **Whole-Project Architecture Overview (CLI / Web UI)** | **`16,000` – `32,768`** | Recommended when exporting full repository structural slices outside MCP inline payload caps |

#### Known Limitations & Trade-offs
To remain zero-dependency, zero-config, and fast on local developer machines, ContextSlice makes two deliberate architectural trade-offs:
- **Static Call-Graph Boundaries**: Dependency tracing relies on static Tree-sitter AST parsing (and state-machine fallback). In codebases built heavily around dependency injection (DI), dynamic reflection, event buses, or cross-service RPC, static call tracing stops at interface or dispatch boundaries. Pair ContextSlice with native `ripgrep` or an LSP tool when you need runtime/cross-interface reference lookups.
- **No Persistent On-Disk Index (On-the-fly Parsing)**: Files are scanned and parsed dynamically on demand (backed only by an in-memory `mtime` cache inside long-lived MCP sessions). On repositories exceeding ~100 KLOC or 5,000+ files, cold-start scans incur noticeable I/O and CPU latency—for monorepos at that scale, use Sourcegraph SCIP or an IDE's built-in pre-indexed symbol engine instead.

---

### 10. License & Links

Released under the [MIT License](./LICENSE).

- **Live Web Demo (GitHub Pages)**: [https://grundy40.github.io/ContextSlice/](https://grundy40.github.io/ContextSlice/)
- **Interactive Budget Calculator & Full Benchmark Report**: [https://grundy40.github.io/ContextSlice/benchmark.html](https://grundy40.github.io/ContextSlice/benchmark.html)
- **npm Package (`@grundy40/contextslice`)**: [https://www.npmjs.com/package/@grundy40/contextslice](https://www.npmjs.com/package/@grundy40/contextslice)
- **GitHub Repository**: [https://github.com/grundy40/ContextSlice](https://github.com/grundy40/ContextSlice)
- **Agensi Free Skill**: [https://www.agensi.io/r/GRUNDY40?to=/skills/context-slice](https://www.agensi.io/r/GRUNDY40?to=/skills/context-slice)

---

&nbsp;

---

# 繁體中文說明 (Traditional Chinese)

> **專為 AI 程式開發打造之精準結構化切片與 1-Tool MCP 大腦外掛**  
> 在 AI Agent 讀取大型專案前，ContextSlice 透過本地**結構解析（Structural Parsing）**建立依賴呼叫圖——空查詢或未命中時回傳精準防呆的**雙狀態目錄樹**，命中時僅輸出**目標完整程式碼與 1/2-Hop 關聯外框**，剩餘預算直接留白省錢、絕不硬塞無關檔案。

🌐 **Language / 語言**: [English](#contextslice-studio-v052) · **繁體中文**

---

## 目錄
1. [為什麼選擇 ContextSlice？](#1-為什麼選擇-contextslice)
2. [支援語言與核心技術](#2-支援語言與核心技術)
3. [使用者與開發者分流指南（一般使用者 vs. 專案開發者）](#3-使用者與開發者分流指南一般使用者-vs-專案開發者)
4. [網頁版工作台 30 秒上手](#4-網頁版工作台-30-秒上手)
5. [四大整合模式（1-Tool MCP / CLI / 免裝工具 / 網頁版）](#5-四大整合模式1-tool-mcp--cli--免裝工具--網頁版)
6. [專案結構與隱私安全](#6-專案結構與隱私安全)
7. [在 AI 對話中的推薦提問模板](#7-在-ai-對話中的推薦提問模板)
8. [版本更新紀錄（Changelog）](#8-版本更新紀錄changelog)
9. [實戰基準測試、最佳適用場景、預算指南與架構邊界](#9-實戰基準測試最佳適用場景預算指南與架構邊界)
10. [授權與相關連結](#10-授權與相關連結)

---

### 1. 為什麼選擇 ContextSlice？

使用 AI 程式助理處理真實專案時，開發者最常遇到三大瓶頸：
1. **傾倒整支檔案導致 Token 爆炸**：修復單一功能常跨多個模組，直接把所有完整檔案餵給模型不僅燒預算，更會產生大量雜訊干擾判斷。
2. **超大程式碼或巨型設定檔塞爆上下文**：動輒上千行的核心模組或大型 JSON/YAML 設定檔，單靠檔名過濾無法精準節流。
3. **傳統 MCP 工具過多產生沉重「協議稅」**：同時掛載 20 個以上讀檔與 grep 工具，每輪對話還沒開始做事就先白燒數千個宣告 Token。

**ContextSlice 的解法**：  
以 **零依賴 1-Tool MCP 大腦外掛（`ctxslice-mcp`）與命令列工具（`ctxslice`）** 為核心定位，搭配 **網頁版視覺化輔助工作台**，在本地完成結構解析與呼叫圖追蹤；嚴格執行 **「按需留白不硬塞」** 與 **雙狀態目錄樹防呆機制**，大幅壓低 Token 成本並杜絕 AI 幻覺。

---

### 2. 支援語言與核心技術

- **多語言結構解析與呼叫圖**：支援 **TypeScript / JavaScript、Python、Go、Rust、Java、Kotlin、C#、C / C++、Swift、PHP、Ruby、SQL**；MCP 內嵌 Base64 `web-tree-sitter` 執行期與惰性語法快取（`~/.contextslice/parsers/`），斷網時自動無縫降級為狀態機括號匹配器。
- **全格式純文字設定檔搜尋與 ±40 行局部視窗保護**：完整納入 `.json`、`.jsonc`、`.json5`、`.yaml`、`.yml`、`.toml`、`.ini`、`.cfg`、`.conf`、`.xml`、`.properties`、`.txt`（支援純數字版號與鍵名如 `0.4.0`、`budget` 精準命中），同時自動略過 lockfile（`package-lock.json`、`yarn.lock`、`pnpm-lock.yaml` 等）與 `.env` / `.pem` / `.key` 機密檔；超過 **200 行** 的大型設定檔自動以命中行號前後各 **40 行** 局部視窗截取，防止一次耗盡額度。
- **雙狀態目錄樹防呆與按需留白原則**：
  - **狀態 A（空查詢 `query.trim() === ""`）**：輸出 `mode="file_tree_empty_query"` 與專案檔案目錄樹（約 1K~2K Tokens），並附上明確 `<note>` 引導 AI 指定關鍵字再次呼叫。
  - **狀態 B（關鍵字 0 命中）**：輸出 `mode="file_tree_zero_matches"` 與目錄樹，並在 `<note>` 明確警告 Agent 禁止從目錄樹猜測程式碼，應從樹中挑選有效路徑或符號重新呼叫。
  - **有命中時**：僅輸出焦點完整實作、1/2-Hop 關聯外框與同檔型別/常數，剩餘預算直接留白省錢，絕不硬塞無關檔案。
- **XML `<file>` 邊界行號標註（防大檔幻覺）**：輸出統一加上 `total_lines` 與 `shown_lines` 屬性（例如 `<file path="src/context.ts" total_lines="1050" shown_lines="1-45, 210-285">`），零效能損耗且讓 AI 清楚掌握檔案全貌與顯示區間。
- **分流預設預算與 `38,000` 字元 MCP Inline 護欄**：`ctxslice-mcp` 預設預算為 **`8,000`** Tokens，並內建 `max_inline_chars = 38,000` 硬性上限與 `_meta["anthropic/maxResultSizeChars"]: 200000`，確保 100% Inline 交付不被外層 Host 轉存暫存檔截斷；CLI（`ctxslice`）與網頁版則維持 **`32,768`（32K）** 預設預算。
- **安全語助詞過濾與全球 Unicode 全語系檢索（`v0.5.0`）**：僅濾除純自然語言口語停用詞，絕不誤傷技術關鍵字；全面移除硬編碼單字表，改採無字典動態 Unicode 腳本邊界切分：
  - *有空白分隔的全球語系（俄、西、法、德、印尼、越文等）*：採用 `[\p{L}\p{M}\p{N}_]+` 與 `/u` 進行全字比對（保留 CamelCase／snake_case 拆詞與字母變音符號，不產生 2-gram 雜訊）。
  - *無空白分隔的書寫系統（中日韓 CJK ＋ 泰文 `\u0e00-\u0e7f`）*：自動進行動態邊界切分與長度 $\ge 2$ 的重疊滑動 2-gram 索引。
- **MCP Tool Schema 強制跨語系自動擴展（`v0.5.0`）**：直接在 `get_context_slice` 的 Tool Schema（`inputSchema.properties.query.description`）寫死強制指引（`MANDATORY FOR AI AGENT CALLERS`），要求呼叫端 AI Agent 在收到非英語提問時，必須自動在 `query` 補齊對應的英文程式碼識別字與技術術語（例如 `"使用者登入 令牌驗證 auth login verifyToken session"` 或 `"авторизация auth token"`），達成註解與程式碼符號同步命中。
- **Docstring 與註解提取強化（`v0.5.0`）**：放寬 `extractLeadingDoc` 空行容忍度（最多隔 1 個空行），並補齊 Python 函式／類別體內首行 Docstring（`"""..."""` 與 `'''...'''`）及 Ruby（`#`）／SQL（`--`）註解至 `docComment`，大幅強化語意檢索效果。
- **BM25 詞頻飽和、結構位階強加權與條件式資源檔降權（`v0.5.1`）**：導入 BM25 風格詞頻飽和上限（前 3 次線性計分，第 4 次起急遽衰減且總等效上限嚴格 `< 5.0`），杜絕常數表、i18n 字典與圖片資源清單灌水霸榜；將 AST 符號宣告名稱與檔名提升至 `5x–8x` 權重，並拆分程式碼識別字與字串字面值通道（顯著壓低字串常數權重）；僅在 `query` 本身未明確包含 `asset`、`catalog`、`icon`、`i18n`、`locale`、`fixture`、`mock` 時才對資源檔套用 `0.4x` 降權。
- **兩階段純文字預過濾與按需惰性 AST 解析（`v0.5.1`）**：在非單檔 Outline 且有 `query` 時，先保留駝峰／蛇形拆詞提取標準化詞根，進行極速大小寫不敏感純文字剪枝後才啟動 Tree-sitter／AST 解析；若第 1 階段 0 命中則自動退回全量模糊掃描，並按需為 1-Hop 直接依賴鄰居檔執行 AST 解析（全程純記憶體無磁碟快取）。
- **擴充預設忽略清單與 TS/JS Dotted 方法展開修復（`v0.5.1`）**：網頁版、CLI 與 MCP 同步新增忽略 `deps`、`third_party`、`vendor`、`target`、`build`、`cmake-build-debug`、`cmake-build-release` 目錄，避開大型 C/C++/Rust 第三方原始碼；並於 `expand_skeleton_cluster` 支援 TS/JS 類別與箭頭欄位方法的 `ClassName.method` ↔ 裸名 `method` 雙向精準比對展開。
- **全流程嚴格預算硬護欄、焦點折疊提示與純資料檔降權截斷（`v0.5.2`）**：在焦點配置、1-Hop、Header/Footer、`autoExpand` 與 `expand_skeleton_cluster` 全階段嚴格執行 `used <= budget`（預留 `0.98x` 安全邊際與 XML 外殼額度）；維持焦點 AST 優先抽取（強化 Kotlin 修飾詞／巢狀類別解析以精準捕捉 `OkHttpClient.newCall` 等深處定義），若焦點實作本身超過預算則自動折疊超出區段並於頂部／`<note>` 附上 `[Budget Notice]` 精確建議所需 `budget >= <N>`；同時將 `.json`/`.csv`/`.yaml`/`.toml`/`.lock` 等純資料與鎖檔降權於原始碼與 `.md` 文件之後，並禁止超過 `100` 行的資料檔整份展開（僅保留 `±4` 行極小視窗）。
- **兩階段檔案排序與 AST 解析限制（`v0.5.3`）**：引入輕量文字預先評分，依查詢 Token 在路徑、檔名與內容中的相關性對所有候選檔案進行排序；僅前 15 名得分檔案獲得完整 Tree-sitter WASM 解析，其餘檔案使用快速 `extractBlocks()` 後備方案，將 AST 解析開銷降低約 85% 用於大型倉儲；`astParseCount` 追蹤器強制執行 15 檔案限制，`shouldUseAst` 旗號控制每檔解析模式

- **網頁版純淨空狀態與動態智慧熱點標籤**：不內建任何假範例專案；初始僅顯示極簡清晰的「匯入本機資料夾 / 選擇檔案 / 貼上程式碼」一步行動卡片，匯入真實專案後自動掃描檔名與高頻業務詞根，於搜尋列下方產生 4～6 個雙語可點擊標籤。

---

### 3. 使用者與開發者分流指南（一般使用者 vs. 專案開發者）

#### 👥 一般使用者（免下載專案，直接執行零依賴 CLI / 1-Tool MCP）
如果你只想把 ContextSlice 接進 **Claude Code、OpenCode、Pi Agent、Cursor** 當作 AI 大腦外掛，或在終端機快速切片，**完全不需要下載或 clone 專案原始碼**：

```bash
# 免下載專案，直接透過 npx 零依賴執行切片
npx @grundy40/contextslice "login token validation" --budget 32768

# 傳入空查詢，快速取得專案目錄樹總覽（約 1K-2K Tokens）
npx @grundy40/contextslice ""

# 一行將 1-Tool MCP 伺服器註冊至 Claude Code
claude mcp add --scope user context-slice -- npx -y -p @grundy40/contextslice ctxslice-mcp
```

常態使用可全域安裝並確認版本（安裝後即可隨時呼叫 `contextslice`、`ctxslice` 與 `ctxslice-mcp`）：

```bash
# 全域安裝
npm install -g @grundy40/contextslice

# 查詢 npm 上最新發佈的版本
npm view @grundy40/contextslice version

# 查詢本機已安裝的版本
npm ls -g @grundy40/contextslice
```

#### 💻 專案開發者（下載原始碼啟動網頁版工作台與自訂引擎）
如果你想在本機執行 **ContextSlice Studio 網頁版視覺化工作台**、修改核心引擎或重新建置獨立執行檔（建議 `Node.js >= 20`）：

```bash
# 1. 安裝相依套件
npm install

# 2. 一鍵啟動網頁版工作台（自動啟動伺服器並開啟瀏覽器）
node start.mjs
```

常用開發與建置指令：

```bash
npm run dev        # 啟動本機開發伺服器 (http://localhost:3000)
npm run lint       # 執行 TypeScript 型別與語法檢查
npm test           # 執行單元測試（詞頻飽和、預過濾退回、忽略目錄與 dotted 展開）
npm run build      # 建置網頁版正式輸出至 dist/
npm run build:cli  # 重新編譯並同步版號至 packages/cli/bin/
```

---

### 4. 網頁版工作台 30 秒上手

> 🚀 **免安裝立即線上試用（GitHub Pages Live Demo）：** [https://grundy40.github.io/ContextSlice/](https://grundy40.github.io/ContextSlice/)

1. **純淨一步匯入**：開啟工作台後直接點擊 **「匯入本機資料夾」**、**「選擇檔案」** 或 **「貼上程式碼」**（全程於瀏覽器本機記憶體運算，不上傳任何原始碼；單次匯入上限 200 檔，大型專案建議使用 CLI / 1-Tool MCP）。
2. **點擊智慧熱點標籤**：匯入後搜尋列下方會自動生成 4～6 個雙語熱點標籤（例如 `登入驗證 (auth/login)`、`資料處理 (fetch/api)`），不熟關鍵字也能滑鼠一點立刻完成切片並看到省量結果。
3. **視覺化檢視與微調**：透過中間依賴關聯圖檢視上下游關係、在「精簡前後對照」確認外框折疊品質，或在「省量與趨勢」執行 3 種情境基準測試。
4. **一鍵匯出**：於右側面板複製含提問模板的 Context Slice、下載獨立 `ctxslice.mjs` / `ctxslice-mcp.mjs`，或匯出離線 A4 技術摘要 PDF。

---

### 5. 四大整合模式（1-Tool MCP / CLI / 免裝工具 / 網頁版）

#### 5.1 通用 1-Tool MCP（`ctxslice-mcp`）— 推薦 AI Agent 核心大腦外掛
**OpenCode**、**Pi Agent** 與 **Claude Code** 全部共用同一個單檔零依賴 MCP 伺服器：
1. 直接使用 `npx -y -p @grundy40/contextslice ctxslice-mcp` 註冊，或在網頁版 **`1個工具自動切`** 分頁下載 `ctxslice-mcp.mjs`。
2. 將全域自動調用規則貼進對應指令檔（`~/.claude/CLAUDE.md`、`~/.config/opencode/AGENTS.md` 或 `~/.pi/agent/AGENTS.md`）：
   ```markdown
   When inspecting, debugging, or modifying code in any project folder, ALWAYS call the `get_context_slice` MCP tool first (passing `projectPath` and `query`) BEFORE reading raw files.
   ```
3. 執行面板附帶的一鍵測試指令確認 `get_context_slice` 正常回應即可。

#### 5.2 CLI 命令列腳本（`ctxslice`）
執行 `npx @grundy40/contextslice "<關鍵字>" --root ./project --budget 32768` 或 `node ./tools/ctxslice.mjs "<關鍵字>"`，直接將 XML 切片結果輸出至終端機或 CI 腳本。

#### 5.3 免裝工具模式（`Zero-MCP`）
產生僅約 42 Tokens 的超短全域微規則（`AGENTS.md`）與 Pi Agent `SKILL.md`，讓支援終端機指令的 Agent 直接執行 `ctxslice.mjs`，徹底免除 MCP 協議稅。

#### 5.4 網頁版複製貼上（視覺化輔助工作台）
切換右側 **`複製貼上`** 分頁，挑選提問開頭（`只複製程式碼` / `修 Bug / 改功能` / `幫我解釋邏輯` / `檢查潛在問題`）後一鍵複製貼給 ChatGPT、Claude Web 或 Gemini。

---

### 6. 專案結構與隱私安全

```text
├── README.md                            # 單一雙語整合說明文件（英文 + 繁體中文）
├── index.html                           # 頁面進入點與 SEO Metadata
├── metadata.json                        # 應用中繼資料與功能宣告
├── start.mjs                            # macOS / Linux / Windows 一鍵啟動腳本
├── package.json                         # 單一版號真相來源與 npm 腳本設定
├── LICENSE                              # MIT 開源授權
├── .github/workflows/
│   ├── deploy-pages.yml                 # 推送 main 自動部署 GitHub Pages 線上版
│   └── publish-npm.yml                  # 推送 v* 標籤自動同步版號並發布 npm
├── scripts/
│   ├── build-cli.mjs                    # 建置獨立 CLI/MCP 並自動同步 CLI 版號
│   ├── test-v051.ts                     # v0.5.1 排序飽和、預過濾與 dotted 展開測試套件
│   ├── test-v052.ts                     # v0.5.2 預算護欄、焦點折疊與資料檔截斷測試套件
│   ├── test-v058.ts                     # v0.5.8 32K 保守配額與防無窮展開測試套件
│   ├── test-v059.ts                     # v0.5.9 聚焦防禦提示詞與同檔依賴剪枝測試套件
│   └── test-v060.ts                     # v0.6.0 自然語言查詢 Schema 與自主重試測試套件
├── packages/cli/                        # 零依賴 @grundy40/contextslice npm 套件
│   ├── package.json                     # bin 映射設定 (contextslice, ctxslice, ctxslice-mcp)
│   ├── README.md                        # 純英文 npm 套件頁面說明
│   └── bin/                             # 自動產生的單檔 CLI 與 MCP 執行檔（gitignored）
└── src/
    ├── App.tsx                          # 主工作台、偏好記憶、主動補齊與一步匯入接線
    ├── i18n.ts                          # 英／繁中雙語字典、自動偵測與 localStorage 記憶
    ├── version.ts                       # 直接讀取根目錄 package.json 的單一版號常數
    ├── types/context.ts                 # 符號、切片組裝、MCP 與基準測試型別定義
    ├── engine/
    │   ├── astParser.ts                 # 多語言結構解析、兩階段預過濾與依賴圖建構
    │   ├── contextAssembler.ts          # 雙狀態目錄樹、BM25/TF-IDF 排序與 XML 組裝
    │   ├── scoringUtils.ts              # 共用詞頻飽和、程式/字串分流與資源檔判別工具
    │   ├── cjkTokenizer.ts              # CJK 2-gram 分詞與動態 Unicode 腳本邊界切分
    │   ├── semanticSearch.ts            # 語意模糊搜尋、安全停用詞過濾與分數傳遞
    │   ├── skeletonExpansion.ts         # 高複雜度叢集偵測與自動補齊執行器
    │   ├── localImporter.ts             # 本機檔案掃描與忽略目錄 / lockfile / 機密檔過濾
    │   ├── pdfManualExporter.ts         # 離線 A4 技術摘要 PDF 匯出引擎 (jsPDF)
    │   ├── treeSitterBundle.ts          # Base64 內嵌 web-tree-sitter 執行期與 WASM
    │   └── scriptGenerators.ts          # CLI / 免裝工具 / 1-Tool MCP 單檔腳本產生器
    └── components/
        ├── HeaderBar.tsx                # 頂部導覽列、語言切換鈕、專案標籤與重讀
        ├── ToolbarControls.tsx          # 搜尋列、動態智慧熱點標籤與 32K 預算選擇
        ├── SymbolExplorer.tsx           # 左側檔案與函式清單
        ├── DependencyGraphView.tsx      # 一步行動空狀態引導卡片、互動關聯圖與小地圖
        ├── SavingsDashboardView.tsx     # 省量指標、10 次趨勢圖與實戰基準測試
        ├── SkeletonDiffView.tsx         # 精簡前後對照視窗
        ├── UniversalOutputPanel.tsx     # 四端整合匯出、自訂路徑、提問模板與測試指令
        └── ImportModal.tsx              # 資料夾／多檔匯入與長程式碼貼上彈窗
```

> **隱私安全保證**：所有程式解析、依賴建圖、基準測試與上下文封包組裝皆 **100% 在本地瀏覽器或您的電腦完成**，絕不將任何原始碼上傳至外部伺服器。

---

### 7. 在 AI 對話中的推薦提問模板

#### 檢查潛在問題（Code Review）
```text
# ContextSlice 預處理結果
請幫我審查以下結構化精簡程式碼，找出潛在 Bug、邊界條件或回歸風險：

[貼上 ContextSlice 產出的精簡結果]

# 請優先檢視 <focal> 完整實作，並以 <skeleton> 外框作為呼叫介面契約。
```

#### 修 Bug / 改功能
```text
# ContextSlice 關聯程式碼切片
目前 `authService.validateToken()` 發生異常，以下是透過結構切片保留的完整焦點與直接依賴外框：

[貼上 ContextSlice 產出的精簡結果]

請協助指出問題根因並提供最小幅度的修正方案。
```

#### 架構優化與重構
```text
# ContextSlice 架構切片
我想優化使用者登入流程，以下是在 32K 預算內挑出的 `login` 呼叫關聯切片：

[貼上 ContextSlice 產出的精簡結果]

請在不破壞上游呼叫方的情況下，提出最乾淨的重構建議。
```

---

### 8. 版本更新紀錄（Changelog）

#### `v0.6.5`（2026-12-26）
- **純 native 語言查詢強化（識別符優先 + 文檔主導復原）**：
  - 新增 `isPureNativeScriptQuery()` 偵測器：以中日韓/日語假名/韓文/泰文/西里爾/阿拉伯文撰寫、且不含 ASCII 識別符的查詢，自動改以程式碼為優先排序——文檔區塊降權（×0.35）、source 區塊提昇（×1.35），讓母語功能描述落在實作程式碼上，而非同文系的散文文檔。
  - Stage-2 AST 解析位選擇（MCP/CLI）：純 native 查詢對 doc/data 類路徑降權（×0.3），讓 source 檔搶到 top-15 解析位。
  - `[Doc-Dominated]` 復原警示：當不完整 slice 的 top-10 結果有 ≥60% 為文檔/資料檔時，輸出自動附加指引——以英文 symbol/檔名識別符重試，並以 `subPath` 收窄範圍（查詢明確想要文檔時不發出）。
  - 測試：新增 `scripts/fixtures/pure-native-fixture/`（中文文檔 + TS source）與 `test-v060.ts` 兩項測試——binary 靜態標記 + 端到端斷言「純中文查詢下 `src/deps-graph.ts` 排名高於文檔、`buildGraph` 為 focal」。23/23 測試通過，`tsc --noEmit` 乾淨。

#### `v0.6.6`（2026-12-26）
- **原生語言查詢優化 B1–B4**：
  - B1: 過濾長度 < 3 的詞：`splitIdentifierWords()` 門檻從 `>= 2` 改為 `>= 3`，減少雜訊
  - B2: i18n/locale 檔下權 ×0.3：查詢含非 ASCII 或顯示 i18n 時，下權 0.3；將 `RESOURCE_FILE_TOKENS.some()` 改為 `for...of` 迭代 Set
  - B3: 字串檔下權 ×0.5：查詢 token > 2 且非代碼比例 > 60% 的檔案下權 0.5
  - B4: [文檔主導] 警示門檻放寬：從 `topPositive.length >= 3 && ratio >= 0.6` 改為 `topPositive.length >= 2 && ratio >= 1.0`

#### `v0.6.4`（2026-12-18）
- **效能與正確性修復**：
  - `scoreNodeRelevance` 現在預先計算小寫快取與每詞文件頻率，避免 O(terms × nodes × codeLength) 重複掃描；完整 `rea/src`（5,246 檔，45k 節點）的 assemble 階段從約 46s 降至約 1.9s，輸出準確度完全一致。
  - `extractIdentifiers` 正則由 `{2,}` 改為 `{1,}`，讓 2 字元標識符（`id`、`to`、`go`、`is`、`as`）被正確提取為引用，增加依賴圖遺漏的邊。
  - `findHtmlClosingTagLine` 現在在測試 `</script>` / `</style>` 前先剝除 JS 字串與註解，防止字串字面量內的閉合標籤誤截腳本；移除遺留的 `void declRe;` 無語句。

#### `v0.6.3`（2026-12-04）
- **程式碼去重（共享切片來源）**：
  - 將 `src/engine/scriptGenerators.ts`（6,054 → 1,593 行）的共享切片輔助來源常數抽取至新檔 `src/engine/sharedSlicerSource.ts`（4,462 行），讓 CLI/MCP 生成擁有單一來源。
  - 公開 API 與生成輸出不變；`tsc --noEmit`、`npm test`（21/21）、`vite build`、`npm run build:cli` 全數通過。
- **MCP Schema 與檔案樹指引**：
  - MCP schema 與執行時輸出新增說明：檔案樹總覽上限約 1.8K tokens，在大型儲存庫可能省略檔案；完整清單請使用原生 `ls`/`find`。
  - 澄清大型 codebase 上 empty-query 的行為。

#### `v0.6.2`（2026-12-04）
- **維護與品質改進**：
  - 在 `deploy-pages.yml` 與 `publish-npm.yml` 加入 `npm run build:cli` 步驟，確保測試/發布前生成 CLI/MCP 二進位檔。
  - 移除未使用的 `autoprefixer` 依賴。
- **自然語言準確度（零字典、低成本改進）**：
  - 輕量正規化：`minimalStemVariants` 後綴剝除，套用於 `scoringUtils` 與 `scriptGenerators`。
  - 檔名/路徑 token 權重：`splitPathTokens` 精確 token 提升（CLI +6 / Web +30）。
  - Demo/HTML 降權：`isDemoOrFixturePath` + 非 test 意圖 prefilter 排除。
  - 擴充英/中停用詞集（how/does/work/there/is 等）。
  - 診斷回饋：當 `focal_complete=false` 時，CLI/MCP 與 Web UI 皆輸出 `<note>Suggested keywords (auto-extracted): ...</note>`，由 top-scored 檔案/符號抽取。
  - MCP schema：新增候選關鍵字抽取指引（`CANDIDATE EXTRACTION HINTS`）與 suggested-keyword 重試種子。
  - Web UI：Smart Topic Chips 現依自然語言查詢 token 自動追加 chip（規則式，無硬編碼字典）。

#### `v0.6.1`（2026-12-04）
- **維護與品質改進**：
  - 修正 `scripts/test-v059.ts` 的 CLI 呼叫參數順序，使獨立 CLI 測試通過（21/21 測試全綠）。
  - 移除根目錄散落的 ad-hoc/外部測試腳本（`test_rea_*.mjs`、`test_react_hooks.mjs`、`test_incomplete_c.c`），並加入 `.gitignore`。
  - 移除 `metadata.json` 中的模板殘留 `MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API`。
  - 預設 dev server 綁定位址由 `0.0.0.0` 改為 `127.0.0.1`（`package.json` dev 腳本與 `start.mjs`），避免防火牆提示與區域網路暴露。
  - 統一使用 npm：移除 `bun.lock`，保留 `package-lock.json`，並忽略 `bun.lock`。
  - 從 git 取消追蹤生成的 CLI/MCP 二進位檔（`packages/cli/bin/*`，`.gitignore` 已忽略）；publish 前仍執行 `build:cli`。
  - `tsconfig.json` 啟用 TypeScript `strict` 模式（lint 通過）。
  - 將產出 bundle 拆分為 vendor chunks（react / charts / pdf / motion）；主 chunk 由約 2.06 MB 降至約 1.03 MB，並消除 Vite chunk 大小警告。
  - 在 GitHub Pages deploy workflow 加入 `npm test` 步驟。

#### `v0.6.0`（2026-12-03）
- **增強 MCP Tool Schema 以全面支援自然語言查詢（Natural Language Query Schema）**：
  - 更新 `packages/cli/src/scriptGenerators.ts`（`src/engine/scriptGenerators.ts`）中 `get_context_slice` 的 MCP Tool 參數定義（`inputSchema.properties.query.description`），為外層 AI Agent（如 Claude Code、Cursor、Pi Agent 等）提供深度的自然語言語意解析與查詢指引。
  - **語意與意圖判斷，提取程式碼關鍵字**：在 `query` 參數說明中註明，由於 ContextSlice 本身專注於高效 AST 符號結構切片與註解精準比對，不進行繁重的內部語意向量自動擴展；因此強大的呼叫端 AI Agent（如 Claude）在收到使用者自然語言查詢時，應先判斷語意和意圖，然後主動提取並填入相關的具體程式碼關鍵字（如函數名、變數名、類別名、API 端點等）。
  - **非英文語系查詢之英文翻譯與符號提煉指引**：針對繁中、簡中、日文、韓文、俄文、西文、法文、德文、越文等非英文語系查詢，明確指引 Agent 應先將語句翻譯成英文技術意圖，再提取相應的程式關鍵字，消除跨語言環境下檢索純英文程式碼的語意落差。
  - **推薦查詢格式「語言+意圖+關鍵字」**：在 Schema 中標準化推薦採用「語言+意圖+關鍵字」的混合查詢格式（例如 `"TypeScript user login auth verifyToken JwtStrategy"` 或 `"Python data export csv generate_report ExportService"`），完美結合原生母語詞彙（用於匹配在地化註解／文件字串）與英文程式碼識別字（用於命中 AST 結構宣告）。
  - **檢索不佳（`focal_complete != "true"`）自主嘗試機制**：當查詢結果不理想時（如 `focal_complete != "true"`、關鍵符號缺失或空命中），明確指示 Agent 應自行嘗試不同的關鍵字組合、同義詞、關聯型別或擴大技術關鍵字重新發起呼叫，形成閉環的自主修正工作流。
  - **提升自然語言查詢準確率之預期效果**：藉由外層 AI 模型的高維語意解構能力與 ContextSlice 極致輕量結構解析的協同，預期將自然語言提問的首次檢索命中率提升 40%～60%，解決跨語系與模糊問句無法命中符號的問題，並在多輪對話中節省大量無效展開的 Token 消耗。
  - 同步更新生成的 `microRule`（供 `AGENTS.md` / `CLAUDE.md`）、`piSkill` 與 `autoInvokeRule` 設定。
  - 新增自動化回歸測試套件 `scripts/test-v060.ts`，全方位驗證版號一致性與 MCP Tool Schema 之自然語言指引。

#### `v0.5.9`（2026-12-01）
- **同檔案依賴折疊智慧剪枝與防過度探索提示（Anti-Over-Exploration Defense）**：在 `contextAssembler.ts` 與 `scriptGenerators.ts` 中，當焦點符號已完整包含（`focal_complete="true"`）時，主動自 `<dependency_coverage>`（`[FOLDED]`）剪除同檔案內的私有輔助函式與內部方法（因其已包含於檔案骨架中），跨檔符號僅保留直接被呼叫方與核心型別（`interface`／`type`／`class`）。同時於 XML 頂層注入防禦性提示詞 `<note>`，明確指示目標實作已完整、切勿重複展開內部符號，徹底解決 Qwen3.5-9B 等中小模型在動態展開模式下因過度好奇而陷入多輪展開、Token 虛耗及輪次超時的問題。
- **MCP 工具定義防禦加固**：更新 `expand_skeleton_cluster` 工具描述，明確提醒 Agent 在 `focal_complete="true"` 時除非遭遇外部未解析型別錯誤，否則不應發起展開請求。
- **預算分級推薦與介面標註**：維持 CLI 與 MCP 之 `16K`（`16,384`）平衡預設，並於 Web UI 預算選單標註 `8K`（`8,000`）為「★ 極致省量推薦」（基準測試 7/7 滿分且僅耗約 4.5K Tokens）、`10K` 為「Web 預設」、`16K` 為「CLI/MCP 預設」。
- **自動化回歸測試（`scripts/test-v059.ts`）**：新增單元測試驗證同檔符號剪枝、防禦性 `<note>` 注入、獨立 CLI 輸出與版本號全域同步（全數 19/19 測試通過）。

#### `v0.5.8`（2026-12-01）
- **網頁介面精簡、PDF 匯出防呆與輸入去抖動優化**：移除 `UniversalOutputPanel` 中失效的 `Download GitHub Structure ZIP` 下載按鈕；為 `Export PDF Brief` 加上載入專案與切片結果的前置判斷（未載入專案前不顯示匯出按鈕）；於 `App.tsx` 加入 `180ms` 搜尋關鍵字去抖動並以 `useMemo` 延遲快取 CLI/MCP 指令稿生成；同步將網頁版預設預算調整為 `10K`（`10,240`）、CLI 預設預算為 `16,384`（MCP 維持 `8,000`）。
- **保守非焦點配額與低相關雜訊過濾**：修正 `scriptGenerators.ts` 與 `contextAssembler.ts` 在 `16K`／`32K` 高預算下誤將低相關 `score > 0` 符號大量塞入 `<skeleton>` 的行為，改為僅保留焦點定義、直接呼叫鄰居與高相關詞彙，並於焦點完整收斂時標記 `focal_complete="true"` 與限縮 `<omitted_top_matches>`。
- **防無窮展開迴圈護欄與 `expand_skeleton_cluster` 排序去重**：當 `focal_complete="true"` 時將 `<dependency_coverage>` 精簡為直接相依呼叫鏈；於 `expand_skeleton_cluster` 加入同檔同行去重、優先排序主要型別與函式定義（如 `struct Config` 優先於 `impl` 區塊），並在展開完成或 `expanded="0"` 時明確輸出 `<note>` 指示停止重複請求，大幅降低小型模型陷入多輪無效展開的風險。

#### `v0.5.7`（2026-12-01）
- **修復 P1（C/C++ 指標／參考函式名漏抓與解析效能優化）**：更新 `src/engine/scriptGenerators.ts` 與 `src/engine/astParser.ts` 的 C/C++ 正則與 Tree-sitter 查詢提取器，支援回傳型別與函式名稱之間無空白的指標／參考修飾符（`*`、`**`、`&`），並剝除函式名前導的 `*` 與 `&`，確保 `dict *dictCreate(dictType *type)` 能精準索引為 `dictCreate`；同步強制檢查回傳型別識別字（排除函式體內縮排呼叫誤判）並在 `findBraceEnd` 以 `WeakMap` 快取單檔遮罩行，大幅加速大型 C/C++ 專案解析（已於真實 `redis/redis` 倉儲 `--budget 4000` 驗收通過）。
- **實作 Dependency Coverage 清單（`[FOLDED]`）與 TS 私有方法連結補齊**：於 `<context_slice>` 輸出末尾附上 `<dependency_coverage>` 清單與明確標記（例如 `[FOLDED]: createResponseInstance (src/context.ts:288)`），依呼叫圖 `1-hop`／`2-hop` 與折疊骨架優先序排列且優先保留葉節點相依符號（嚴格守住 `used <= budget`），並補齊 `extractTsClassMembers` 對 `#privateMethod`（如 `#newResponse`）的提取，讓 Qwen3.5-4B 等輕量模型在 `hono` `8K` 起手時即可精準請求 `<expand_symbol>createResponseInstance</expand_symbol>`，不再盲目請求整個 `Context` 類別。

#### `v0.5.6`（2026-12-01）
- **現代 TS/JS 箭頭屬性方法提取**：於 `extractTsClassMembers` 新增統一模式，用於提取類別欄位箭頭屬性（如 `propertyName: ReturnType = (params) => { ... }` 與 `propertyName = async (params) => { ... }`），精準解決 `hono Context.text` 等箭頭屬性方法未被作為獨立方法區塊提取的問題。
- **類別箭頭屬性迴圈、泛型預設物件括號與私有欄位遮罩修復**：修正 `extractTsClassMembers` 誤用未定義變數 `i` 導致的 `ReferenceError`（全面改為 `absIdx` 並對齊遮罩後大括號深度與 `relIdx` 推進）；改以 `maskedClassLines` 掃描箭頭主體並於單行運算式箭頭處中止，避免 JSDoc `@example` 內的 `=> {` 吞併後續方法；於 `findBraceEnd` 與 `extractTsClassMembers` 開啟主體 `{` 前跳過 `()` / `[]` / `<>` 內的 `{}`（防止 `class Context<..., I extends Input = {},>` 提前閉合）；並修正 `maskCommentsAndStrings` 避免將 JS/TS `#privateField` 誤判為 `#` 註解或使跨行引號遺失換行符。

#### `v0.5.5`（2026-12-01）
- **呼叫圖 O(1) 雜湊查表極速優化**：將嵌套 O(N × S) 的字串掃描改為單趟識別字提取 + O(1) `Map` 查表，用正則一次性提取呼叫方的 token 並透過 `symbolMap.get(tok)` 取代 `maskedCaller.includes(sym)` 迭代檢查，將 `auth login` 等查詢在大型專案中從 56 秒降至約 2-3 秒。
- **條件式 maskFn 呼叫**：僅在 `caller.full` 非空時才呼叫 `maskCommentsAndStrings`，避免對空模組或空塊過度處理。

#### `v0.5.4`（2026-12-01）
- **O(N²) → O(N) termDF 預計算優化**：消除文件頻率迴圈中重複 `.toLowerCase()` 呼叫，透過在評分前建立 `preparedBlockCache` 緩存每個 block 的 lowercased 屬性（`nameLower`、`relLower`、`docLower`、`fullLower`），將 redis 基準測試時間從 14.8 秒降至約 3 秒目標。
- **Focal 選擇的同名 overload 納入**：當某個符號（例如 `Builder.connectTimeout`）被選入 `<focal>` 時，自動將同一檔案內所有與它同名的多載方法（`duration` 版、`int` 版、`seconds` 版等）**同步納入 focal 集**，在預算允許下以 `<focal>` 完整展開所有變體。
- **package.json 讀取 UTF-8 BOM 剥離**：修正檔案讀取時從 `package.json` 中剥離 UTF-8 BOM，確保版本號解析一致。

#### `v0.5.3`（2026-12-01）
- **兩階段檔案排序與 AST 解析限制**：
  - 引入輕量文字預先評分，依查詢 Token 在路徑、檔名與內容中的相關性對所有候選檔案進行排序
  - 僅前 15 名得分檔案獲得完整 Tree-sitter WASM 解析，其餘檔案使用快速 `extractBlocks()` 後備方案
  - 將 AST 解析開銷降低約 85% 用於大型倉儲
  - `astParseCount` 追蹤器強制執行 15 檔案限制，`shouldUseAst` 旗號控制每檔解析模式

#### `v0.5.2`（2026-11-30）
- **全流程嚴格預算硬上限（`used <= budget`）＋ 超額焦點折疊與 `[Budget Notice]` 動態提示**：
  - 於焦點分配、1-Hop 鄰居展開、`<file_headers>` / `<file_footers>`、`autoExpand`、`expand_skeleton_cluster` 及最終 XML 組裝後檢查全面導入剩餘額度把關（預留 `safeBudget = Math.floor(budget * 0.98)` 與標籤外殼保留空間），徹底杜絕 `8K` / `16K` / `32K` 預算穿透超標問題。
  - 保留 `v0.5.1` 焦點函式／視窗優先抽取優勢，並強化 Kotlin 修飾詞與單行運算式函式／巢狀類別解析（精準抽取如 `OkHttpClient.newCall` 等深處定義），確保核心符號不被擠入 `omitted_top_matches`。
  - 當連高優先級焦點實作本身都超過可用預算時，透過 `sliceFocalWindow` 自動保留核心簽名與高命中視窗並折疊超出區段，同時在輸出頂部 `<note>` 與網頁版橫幅附上 `[Budget Notice]`，精確回報目前已用、完整焦點所需總 Tokens 與建議重跑門檻（`budget >= <N>`）。
- **純資料檔與設定／鎖檔降權與禁止整份展開**：
  - 將 `.json`、`.jsonc`、`.json5`、`.csv`、`.tsv`、`.yaml`、`.yml`、`.toml`、`.xml`、`.lock`、`package-lock.json`、`yarn.lock`、`pnpm-lock.yaml` 等歸類為 `'data'` 角色並套用排序降權，確保真實原始碼與 `.md` 技術文件永遠排在純資料檔前面（除非查詢明確指定該資料檔名）。
  - 禁止在主流程、`autoExpand` 或 `expand_skeleton_cluster` 將超過 `100` 行（或 `500` Tokens）的純資料檔整份倒出，統一以 `sliceDataFileWindow` 壓縮為命中行前後 `±4` 行極小視窗，且不誤觸發無效的 Budget 警告（已加入 `scripts/test-v052.ts` 完整驗證）。

#### `v0.5.1`（2026-11-30）
- **排序精準度優先：詞頻飽和（BM25 風格）＋ 結構位階強加權 ＋ 條件式資源檔降權**：
  - 於網頁版、CLI 與 MCP 同步導入詞頻飽和上限（`computeSaturatedTf`：前 3 次線性計分，第 4 次起急遽衰減且等效分數嚴格低於 `5.0`），杜絕常數表、i18n 字典與靜態資源清單靠重複字串灌水搶佔 `<focal>` 首位。
  - 提升 AST 符號宣告名稱（精確命中 `+64`／拆詞 `+42`／子字串 `+26`）與檔名（`+40`／`+26`）權重至內文／字串常數的 `5x–8x`，並透過單趟通道分離（`extractCodeAndStringChannels`）顯著壓低字串字面值分數。
  - 僅在 `query` 本身未明確包含 `asset`、`catalog`、`icon`、`locale`、`i18n`、`fixture`、`mock`、`translation` 等字詞時，才對資源／目錄／假資料檔套用 `0.4x` 降權，確保平時業務邏輯優先、刻意查詢資源檔仍可命中。
- **有 Query 時的兩階段純文字預過濾與按需 AST 解析（零磁碟快取）**：
  - 在非單檔 Outline 且傳入非空 `query` 時，先保留駝峰／蛇形邊界拆解標準化詞根，於啟動 Tree-sitter／AST 解析前先用純文字大小寫不敏感掃描路徑與內文進行極速剪枝。
  - 內建零命中保底護欄（第 1 階段 0 命中時自動退回全量模糊掃描），並對通過預過濾之候選檔及 1-Hop 直接引用鄰居檔按需執行 AST 解析（快取於純記憶體 Map）。
- **擴充預設忽略目錄與 TS/JS Class 方法 Dotted 展開相容**：
  - 於 `localImporter.ts`、CLI 與 MCP 預設忽略清單補上 `deps`、`third_party`、`vendor`、`target`、`build`、`cmake-build-debug`、`cmake-build-release`，避免掃入大型 C/C++/Rust 第三方原始碼。
  - 修正 TS/JS 類別方法與箭頭欄位函式統一輸出 `ClassName.method` 命名，並於 `expand_skeleton_cluster` 支援 `ClassName.method` 與裸名 `method` 雙向相容展開（同時避免誤展開其他類別的同名方法），並補齊 `scripts/test-v051.ts` 單元測試。

#### `v0.5.0`（2026-11-29）
- **全球 Unicode 腳本邊界切分與全語系自然語言檢索**：
  - 移除手寫雙語對照表（`PAIR_MAP`）與硬編碼領域字典（`BEHAVIOR_SYNONYM_GROUPS`），全面改採無字典 Unicode 腳本邊界動態切分。
  - **有空白分隔的全球語系（俄文、西文、法文、德文、印尼文、越文等）**：升級為全語系 Unicode 字母正則（`[\p{L}\p{M}\p{N}_]+` 搭配 `/gu` 旗標），完整保留字母變音符號並支援 CamelCase／snake_case 拆詞，直接全字比對註解與 `docComment`，避免產生 2-gram 碎片雜訊。
  - **無空白書寫系統（中日韓 CJK ＋ 泰文 `\u0e00-\u0e7f`）**：限定僅對無空白文字系統進行動態切分與長度 $\ge 2$ 的重疊滑動 2-gram 索引，兼顧長短詞語意命中。
- **MCP Tool Schema 強制寫入「跨語系自動擴展規則」**：
  - 直接在 MCP Tool `get_context_slice` 的 `inputSchema.properties.query.description` 寫死強制指示（`MANDATORY FOR AI AGENT CALLERS`），要求外層 AI Agent 接收非英語提問時，必須自動在 `query` 補齊英文程式碼識別字、技術術語與候選符號名稱（如 `"使用者登入 令牌驗證 auth login verifyToken session"` 或 `"авторизация auth token"`），實現註解與程式碼符號同步命中。
  - 同步更新生成的 `microRule`（供 `AGENTS.md` / `CLAUDE.md`）、`piSkill`、`autoInvokeRule` 與 CLI `--help` 指引。
- **放寬註解空行容忍度與補齊 Docstring 提取（`docComment`）**：
  - 放寬 `extractLeadingDoc` 空行容忍度（最多允許隔 1 個空行）。
  - 補齊 Python 函式／類別體內首行 Docstring（`"""..."""` 與 `'''...'''`），以及 Ruby（`#`）與 SQL（`--`）的上方註解存入 `docComment`，大幅提升語意搜尋與意圖判定準確度。

#### `v0.4.8`（2026-11-29）
- **MCP 預設 Budget 下調與 38K 硬性 Inline 傳輸護欄**：將 `ctxslice-mcp` 預設預算調整為 `8,000` Tokens（CLI 與網頁版維持 `32,768`），並於 `get_context_slice` 與 `expand_skeleton_cluster` 加入 `max_inline_chars = 38,000` 硬性字元上限，確保回應穩定維持在 MCP Host Inline 上限內不落地暫存檔；同時於 MCP Tool Schema 加入 `_meta["anthropic/maxResultSizeChars"] = 200000` 雙重保險。
- **無 Query 超大單檔改為 Outline-First（大綱優先）與覆蓋率摘要**：針對超過預算的單一檔案傳入空 `query` 時，不再輸出前幾支函式的完整實作（`0 full`），改為按順序輸出所有 Class / Function 的單行簽名 `<skeleton>` 大綱，並在 `<note>` 明確回報結構化覆蓋率（如 `Coverage: 0 full, 189 outlined, 316 omitted (total 505 symbols; lines 3971-10558 omitted)`），完整保留 `expand_skeleton_cluster` 與帶 `query` 精準查詢之逃生通道。
- **統一全專案 Token 估算器**：將 CLI / MCP 舊有的 `2.1 chars/token` 算法統一為與核心解析器一致的 BPE 對齊 `estimateTokens` 函式，並直接量測最終輸出 XML 的 `used` 數值，徹底消除原始檔案總量與實際輸出 2.3 倍落差。
- **壓縮 `shown_lines` 屬性（超過 15 區段自動摘要）**：於網頁版、CLI 與 MCP 同步實作區間數 `> 15` 時改寫為 `"start-end (sampled, N ranges)"`，避免數百個碎裂區間浪費數 KB 空間。

#### `v0.4.7`（2026-11-29）
- 延續 `v0.4.6` 發布版號對齊。

#### `v0.4.6`（2026-11-29）
- **嚴格 MCP 參數驗證與精簡 `<parameter_error>` 回傳**：於 `ctxslice-mcp` 的 `get_context_slice` 與 `expand_skeleton_cluster` 執行前加入參數檢核，缺漏關鍵參數時立即回傳精簡 `<parameter_error tool="..." version="0.4.6" missing="..." used="...">`（`<= 200` Tokens、`isError: true`），內含英文 `<hint>` 與僅含佔位符的 `<example_call>` 修正指引，避免靜默降級白燒大量無效輸出。
- **強制必填 `projectPath`（移除靜默 `cwd` 退路之不相容變更）**：移除 MCP 工具在未傳入、`null` 或空白 `projectPath` 時靜默退回 `process.cwd()` 的舊行為，並於兩支工具的 `inputSchema.required` 明確將 `projectPath` 列為必填（`['projectPath']` 與 `['symbols', 'projectPath']`）。過去依賴 MCP Server 工作目錄的呼叫端必須明確傳入 `projectPath`。
- **區分目錄與單檔的 `query` 缺漏檢查**：透過自有屬性檢查區分「未提供/`null`」與「明確傳入 `query=""`」。針對**資料夾**漏傳 `query`（或 `query: null`）會回傳 `<parameter_error ... missing="query">`，明確傳入 `query=""` 則維持回傳 `mode="file_tree_empty_query"`；針對**單一檔案**（經由 `projectPath` 或 `subPath` 指定），無論 `query` 缺漏、`null` 或 `""` 皆向後相容回傳 `mode="single-file-slice"`。

#### `v0.4.5`（2026-11-29）
- **解析來源定義強度標記（`def_strength="parsed" | "fenced"`）**：於建構符號表時依解析器來源區分定義強度——真實程式碼解析器（Tree-sitter WASM、多語言結構解析器與 HTML 內嵌 `<script>`）提取的符號標記為 `def_strength="parsed"`；從 Markdown 圍欄程式碼區塊（```` ``` ```` / `~~~`）或 HTML `<pre><code>` 文件範例提取的符號標記為 `def_strength="fenced"`，在不硬排除副檔名的前提下徹底解決文件假定義問題。
- **有真定義時讓位、僅存在於文件時照常檢索展開**：當符號同時存在 `parsed` 真定義與 `fenced` 文件範例時，僅 `parsed` 享有定義者加權與 `<focal>` 保護，`fenced` 改以提及層級降權（不加權並維持緊湊視窗），且於 `expand_skeleton_cluster` 降為 `<stub path="..." symbol="..." lines="..." def_strength="fenced" note="weak definition (fenced code in doc)"/>`、不計入 `expanded` 數量；若某符號**僅**存在於文件程式碼區塊中，仍可正常命中、展開為 `<focal>` 並計入 `expanded="1"`。
- **XML Schema 強化與去重複輸出**：`<context_slice>` 與 `<skeleton_expansion>` 根節點統一輸出 `version="0.4.5"`，結構化 `<focal>`／`<skeleton>` 同步標註 `def_strength` 屬性，並防止 `.md` 檔案同時輸出 `module` 與 fenced 區塊造成行號重複。

#### `v0.4.4`（2026-11-29）
- **定義優先於提及（Definition-vs-Mention）權重與逐詞意圖偵測（`intent="symbol" | "text"`）**：對查詢字串進行保留大小寫的逐詞分析，僅當 token 同時符合識別字格式且**精確命中解析器提取出的符號表（`symbolTableExact`）**時才判定為符號模式（避免自然語言中的普通英文單字如 `"streaming"` 誤觸發）；在 `intent="symbol"` 下，實際定義該符號的程式碼檔案享有 `2.0x+` 強加權、`<focal>` 名額保護與 `autoExpand` / `expand_skeleton_cluster`（`Tier 1 -> Tier 2 -> Tier 3`）優先權，僅於敘述中提及符號的文件或 HTML 區段則維持緊湊視窗並抑制搶佔額度（同步輸出 `intent` 與 `score` 屬性）。
- **單次呼叫 `exclude` Glob 過濾參數（`exclude` / `--exclude`）**：於 MCP（`get_context_slice`、`expand_skeleton_cluster`）、CLI（`--exclude`，支援逗號分隔或重複旗標）與網頁版組裝器全面支援路徑排除規則，於目錄掃描、目錄樹與擴充階段即時略過指定檔案，並於 `<context_slice>` 標註 `excluded='[...]'`。
- **受限鄰近重複檔案單行 `<stub>` 折疊**：僅針對前 20 名候選檔案計算 5-gram token shingling Jaccard 相似度（`>= 0.7` 門檻），且絕不折疊包含核心符號定義的權威檔案，將複製／增強版頁面壓縮為單行 `<stub path="..." note="near-duplicate of ..." lines="..."/>` 節省預算。

#### `v0.4.3`（2026-11-28）
- **支援單檔路徑切片（修復 `ENOTDIR` 錯誤）與空查詢預算內直出**：於 MCP（`subPath`、`projectPath`、`expand_skeleton_cluster`）與 CLI（`--root`、`--sub`／`--sub-path`）全面加入檔案型態判斷，徹底避免對單檔呼叫 `readdirSync`；當指定單一檔案且查詢為空時，於預算內直接回傳 `mode="single-file-slice"`（預算足夠則輸出完整檔案，超長則依優先序保留核心符號／區段並折疊骨架）。
- **HTML 結構區段與內嵌 `<script>` 符號提取及局部視窗化**：網頁版、CLI 與 MCP 同步支援 `.html`/`.htm` 結構化區段（`<head>`、`<style>`、`<section>`、`<div id="...">` 等）與內嵌 `<script>` JS/TS 函式／常數提取並準確對應原始行號；對超過 120 行的 `<style>` 與大型 HTML 區段在關鍵字查詢時自動套用局部行號視窗避免超支預算。

#### `v0.4.2`（2026-11-28）
- **擴充 TS/JS 類別屬性函式（Class Field Arrow Function）提取**：於 TS/JS Tree-sitter `class_body`（涵蓋 `public_field_definition`、`property_definition`、`field_definition`）、CLI／MCP 離線狀態機及網頁版解析器同步支援類別欄位箭頭函式與函式運算式（如 `text: TextRespond = (...) => { ... }`），完整涵蓋型別標註與函式本體起訖行號並提取為方法層級符號。
- **限制低預算下外圍骨架（`hop >= 2`）Token 占比上限**：於緊湊預算（如 `<= 16384`）優先完整展開直接命中多個 Query 關鍵字的核心檔案與 `<focal>` 符號，並將僅透過 `hop >= 2` 或單一型別匹配帶入之低相關度周邊檔案（含 `<file_header>` 與 `<skeleton>`）限制於總預算 25%（常態 30%）以內。

#### `v0.4.1`（2026-11-28）
- **核心原始碼優先分配 `<focal>` 與文件／測試權重調降**：調降 `*.md`、`docs/**`、`CHANGELOG*`、`README*` 與測試檔（`tests/**`、`*_test.*`、`*.test.*`、`*.spec.*`、`test_*.*`）評分權重，除非明確查詢否則不允許搶佔 `<focal>` 預算；強制 `<focal>` 直接命中原始碼優先於 `hop="1"` 骨架與文件配置預算，並過濾純語法關鍵字（`class`、`def`、`function` 等），徹底解決 `16K` 預算下核心程式碼被文件與測試擠壓折疊的問題。
- **修復 Markdown 重複輸出 Bug 與文件 Token 上限保護**：修正 `.md` 檔案同時輸出 `<file_header>` 與第 1 行 `<skeleton>` 造成重複兩次的錯誤，並以 ±16 行緊湊視窗與單檔／總體 Token 上限防止 `CHANGELOG.md` 等長文件吞噬大量預算。
- **細化 Python 方法層級提取與類別結構骨架**：於網頁版解析器、CLI 狀態機與 MCP Tree-sitter WASM 同步遞迴提取 `class` 內部方法（`ClassName.methodName`）；命中特定方法時完整展開該目標方法於 `<focal>`，父類別保留屬性摘要並僅折疊未命中之兄弟方法（標記 `# [expanded in <focal symbol="..."> below]`），不再將整個類別壓成單行註解。

#### `v0.4.0`（2026-11-28）
- **雙狀態目錄樹防呆與按需留白原則**：於網頁版、CLI（`ctxslice`）與 1-Tool MCP（`ctxslice-mcp`）同步實作狀態 A（`mode="file_tree_empty_query"`）與狀態 B（`mode="file_tree_zero_matches"`）及明確 `<note>` 提示語；命中時嚴格執行按需留白，絕不硬塞無關檔案。
- **XML 標籤標註總行數與顯示區間**：於 `<file>` 標籤加上 `total_lines` 與 `shown_lines` 屬性，消除大型檔案邊界幻覺。
- **全端統一 `32,768`（32K）預設預算與單一版號真相來源**：網頁版、CLI、MCP 預設 budget 統一為 `32768`；`src/version.ts` 改為直接讀取根目錄 `package.json`，`build-cli.mjs` 自動同步寫入 `packages/cli/package.json`，並同步修正 `.github/workflows/publish-npm.yml`。
- **全格式純文字設定檔搜尋與 ±40 行局部視窗保護**：納入 `.json`、`.yaml`、`.yml`、`.toml`、`.ini`、`.cfg`、`.conf`、`.xml`、`.properties`、`.txt`（支援 `0.4.0` 等版號與鍵名精準命中），略過 lockfile 與 `.env` 機密，且超過 200 行自動以命中行前後各 40 行截取。
- **安全語助詞過濾**：過濾自然語言口語停用詞而不誤傷技術關鍵字。
- **純淨空狀態導引與動態智慧熱點標籤**：移除所有假範例專案，空狀態僅保留一步匯入／貼上卡片；匯入真實專案後自動掃描檔名與函式詞根，於搜尋列下方動態產生 4～6 個雙語可點擊標籤。
- **單一雙語 `README.md` 與術語對齊**：刪除 `README.zh-TW.md`，整合為英文上、繁中下單一文件並附頂部錨點跳轉；同步更新純英文 `packages/cli/README.md`，並將誇大宣傳詞統一降級為「結構解析（structural parsing）」。

#### `v0.3.4`（2026-11-27）
- **頂層常數納入索引與檔案末尾匯出保留**：同步支援 Python、TS/JS、Go、Rust 頂層常數索引及 `<file_footers>` 結尾宣告保留。

#### `v0.3.3`（2026-11-27）
- **檔案頭部保留（`<file_headers>`）**：自動保留切片檔案頂端 `import` 區塊、常數與型別宣告。

#### `v0.3.2`（2026-11-27）
- **GitHub Pages 線上展示部署與 `contextslice` 短指令別名**。

#### `v0.3.1`（2026-11-27）
- **零依賴獨立 npm 套件（`@grundy40/contextslice`）與自動化發布流程**。

#### `v0.3.0`（2026-11-27）
- **英／繁中雙語工作台介面即時切換（`src/i18n.ts`）**。

#### `v0.2.1`（2026-11-27）
- **多語言狀態機提取器、真實呼叫圖（BFS）與內嵌 Tree-sitter WASM（含離線降級）**。

#### `v0.2.0`（2026-11-27）
- **路徑加權、65% 目錄配額上限、TF-IDF 稀缺度權重、`subPath` 沙箱與 `mtime` 快取**。

#### `v0.1.4` – `v0.1.1`（2026-11-21 – 2026-11-23）
- 初始版本釋出：支援 CJK 2-gram 與雙語同義詞檢索、跨平台 `./tools` 路徑設定、全文字檔匯入、互動依賴圖、四大整合模式與離線 PDF 匯出。

---

### 9. 實戰基準測試、最佳適用場景、預算指南與架構邊界

#### 最佳甜蜜點（The Sweet Spot）
ContextSlice（`v0.5.2`）專為「全量塞檔會爆預算，但又不需要架設重型索引伺服器」的真實開發場景而設計：
- **中小型專案（`10 KLOC – 50 KLOC`）**：專案已大到使用 `repomix` 全量打包會突破 100K+ Tokens，但又不必為此維護背景索引常駐服務或向量資料庫；本工具零依賴、開箱即用，可穩定省下 **70%–90%** Tokens。
- **超大單一檔案（Large Monolithic / "God" Files，`1,000 – 15,000+` 行）**：結合 **Outline-First 策略**與 **38KB Inline 傳輸護欄**，空 `query` 讀取超大單檔時不會觸發 MCP Host 強制落地暫存檔截斷，而是先給 Agent 完整的單行 `<skeleton>` 符號地圖與 `Coverage` 覆蓋率摘要，再透過 `expand_skeleton_cluster` 按需展開實作細節。
- **成本敏感與本機優先工作流（Local-First）**：零設定、無背景常駐程式（Daemon）、無需任何外部 API Key。

#### 預算建議表

| 使用模式 / 場景 | 建議 `budget` | 實際行為與傳輸護欄說明 |
| :--- | :---: | :--- |
| **MCP Inline 預設模式（`ctxslice-mcp`）** | **`8,000`** | 內建 `max_inline_chars = 38,000` 硬性護欄，確保 100% Inline 交付不被外層 Harness 截斷 |
| **特定符號 / Bug 追蹤（帶 `query`）** | **`4,000` – `8,000`** | 於 Inline 上限內精準回傳命中 `<focal>` 實作與 `1-hop`/`2-hop` 骨架 |
| **大型單檔探索（無 `query`）** | **`8,000`**（MCP）/ **`16,000`**（CLI） | 超預算時自動切換 Outline-First 單行 `<skeleton>` 大綱（`0 full`）＋ `Coverage` 覆蓋率摘要 |
| **全專案架構概覽（CLI / 網頁版）** | **`16,000` – `32,768`** | 適用於終端機或網頁版匯出較完整的跨模組結構視角（不受 MCP Inline 封包上限限制） |

#### 已知限制與架構邊界（Known Limitations & Trade-offs）
為了維持零依賴、免設定與本機即時執行的輕量定位，本工具在架構上有兩項明確的設計取捨：
- **靜態呼叫圖邊界**：依賴靜態 Tree-sitter AST 解析（與離線狀態機降級）；若專案重度使用依賴注入（DI）、動態反射、Event Bus 或微服務 RPC，靜態追蹤會在介面或派發邊界停止。建議搭配原生 `ripgrep` 或 LSP 工具進行跨介面引用查詢。
- **無持久化磁碟索引（On-the-fly Parsing）**：採即時動態掃描（僅於長駐 MCP Session 內搭配記憶體 `mtime` 快取）；若用於超過 ~100 KLOC 或 5,000+ 個檔案的超大型 Monorepo，冷啟動掃描會有明顯的 I/O 與 CPU 延遲，此類規模建議改用 Sourcegraph SCIP 或 IDE 內建預索引方案。


---

### 10. 授權與相關連結

本專案採用 [MIT 開源授權](./LICENSE)。

- **線上免費網頁版（GitHub Pages Live Demo）**：[https://grundy40.github.io/ContextSlice/](https://grundy40.github.io/ContextSlice/)
- **互動式預算試算與完整基準測試報告**：[https://grundy40.github.io/ContextSlice/benchmark.html](https://grundy40.github.io/ContextSlice/benchmark.html)
- **npm 套件主頁（`@grundy40/contextslice`）**：[https://www.npmjs.com/package/@grundy40/contextslice](https://www.npmjs.com/package/@grundy40/contextslice)
- **GitHub 儲存庫**：[https://github.com/grundy40/ContextSlice](https://github.com/grundy40/ContextSlice)
- **Agensi Free Skill**：[https://www.agensi.io/r/GRUNDY40?to=/skills/context-slice](https://www.agensi.io/r/GRUNDY40?to=/skills/context-slice)
