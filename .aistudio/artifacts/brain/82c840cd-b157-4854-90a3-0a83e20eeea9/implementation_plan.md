# ContextSlice v0.5.8 — Token Precision, Adaptive Expansion & Workbench Refinement

ContextSlice v0.5.8 upgrades the structural slicing workbench and its generated CLI/MCP tools by eliminating wasteful peripheral token padding, fixing multi-turn expansion loops revealed by the 7-language benchmark, and refining the Web UI to remove dead/premature export controls and improve typing responsiveness.

## User Review & Critical Decisions

> [!IMPORTANT]
> The following decisions reflect your confirmed requirements and our benchmark-driven recommendations for v0.5.8. Review before proceeding to implementation.

- **Confirmed Decision 1 — Remove Download GitHub Structure ZIP**: Permanently remove the `Download GitHub Structure ZIP` link/button (which pointed to a missing `/ContextSlice-v0.5.2.zip` asset) from the right-hand output panel.
- **Confirmed Decision 2 — Gate Export PDF Brief on Loaded Slices**: Do not offer the `Export PDF Brief` action when no project files or context slices are loaded (`workspace.files.length === 0` or `assembly.nodePlans.length === 0`). The button will only appear once a project is imported and sliced.
- **Confirmed Decision 3 — Benchmark-Driven Token & Expansion Optimization**: Apply all recommended engine improvements from our v0.5.7 benchmark audit:
  1. Tighten peripheral skeleton/header inclusion with a relevance cutoff and lower default MCP budget (`8192`–`12288` instead of `16384` greedy padding) so single-turn slices match the `8K` tier's 100% pass rate without 2–3× token bloat.
  2. Fix `adaptive-expand` loops and `hono`/`ripgrep` regressions by suppressing redundant `[FOLDED]` prompts when focal definitions are already complete, deduplicating repeated `expand_skeleton_cluster` symbol requests (including Rust `struct`/`impl` pairs), and returning a clear completion signal when no new unexpanded symbol content remains.
  3. Add Web UI query debouncing (180ms) and memoized CLI/MCP script generation so typing queries on large repositories stays responsive.
- **Open Choice — Dual-Engine Unification Depth**: Keep the Web TypeScript engine and standalone single-file CLI/MCP generator structurally aligned for v0.5.8 with shared test coverage, deferring full esbuild single-source bundling of the Web engine into CLI/MCP unless you prefer an immediate deep refactor.

---

## 1. Overview & Core Concept

- **What It Does**: ContextSlice parses local codebases (folders, multi-file uploads, or pasted snippets) into an AST/state-machine symbol graph and call network, scores symbol relevance against natural-language or identifier queries, and produces budget-bounded XML context slices for Web Copy-Paste, standalone CLI, Zero-MCP rules, and 1-Tool MCP servers.
- **Target Audience / Persona**: Software engineers and AI coding-agent users (Claude Code, OpenCode, Pi Agent, Cursor, and Web LLM chats) who need accurate code edits on large multi-language repos within tight context budgets.
- **Key Value**: Cuts prompt context from 70K–125K+ tokens down to ~4.5K–8K high-signal tokens while maintaining 100% edit accuracy and eliminating multi-turn grep/read or expansion stalls.

---

## 2. User Experience & Visual Design

### Key User Flows
1. **Zero-State Onboarding**: On initial load with zero imported files, the central canvas presents a focused 1-step local import/paste view (Import Local Folder, Select Files, or Paste Code). The right output panel displays budget status (`0 / budget`) and integration setup tabs without offering `Export PDF Brief` or any ZIP download.
2. **Project Import & Smart Topic Discovery**: Once files are loaded locally in memory, the left Symbol Explorer populates with files and symbols, clickable Smart Topic Chips appear under the query bar, and `Export PDF Brief` becomes visible in the output panel header.
3. **Live Query Slicing & Visual Inspection**: Typing a query or clicking a topic chip triggers debounced relevance scoring (`180ms` debounce on typing; immediate on chip click or `Enter`). Users switch seamlessly across three main views:
   - **Dependency Graph**: Interactive pan/zoom call-graph & hop map with node selection, focal pinning, and tier overrides (`Auto` / `Full` / `Skeleton` / `Exclude`).
   - **Token Savings Dashboard**: Tabular comparison across raw repository, traditional multi-turn agent tax, 1-Tool MCP, and Zero-MCP modes, plus 10-turn session history and high-cost peripheral throttle suggestions.
   - **Skeleton Diff**: Side-by-side raw code vs. folded skeleton comparison for any selected symbol.
4. **Export & Agent Integration**: Users copy prompt-wrapped XML packets (`Copy & Paste`), download standalone `ctxslice.mjs` (`CLI`) or `ctxslice-mcp.mjs` (`1-Tool MCP`), copy `Zero-MCP` micro-rules, or export an offline A4 PDF brief (only when a project slice is active).

### Visual Identity & Theme
- **Aesthetic Direction**: Precision dark-mode IDE workbench — restrained, technical, high-density without clutter.
- **Color Palette & Mood**: Deep slate neutral canvas (`--bg-canvas: #0B0F17`, ~60%), structural panels (`#0E1420` and `#111827`, ~30%) separated by crisp 1px hairline borders (`rgba(148, 163, 184, 0.14)`), and focused sky-blue (`#38BDF8`) interactive accents (~10%), with semantic emerald/amber/rose strictly paired with explicit labels and icons for budget and status clarity.
- **Typography & Hierarchy**: `Plus Jakarta Sans` for display headings and navigation, `DM Sans` for compact UI prose (`12px`–`14px`), and `JetBrains Mono` with `font-variant-numeric: tabular-nums` for all token counts, line numbers, budget bars, and code blocks.
- **Component Styling & Layout**: Full-width 3-column workbench (`272px` Symbol Explorer | flexible primary viewport | `430px` Universal Output Panel) beneath a single-row 3-zone header and compact query/budget toolbar. Single-elevation flat surfaces with clean whitespace and zero nested card borders or decorative pulsing badges.

### Interactive Feedback & Motion
- Snappy `150ms` transitions on tab switches, budget bar fills, copy confirmations, and PDF generation states.
- Clear empty states, import warning banners (skipped binary/oversized/noise files), and actionable `[Budget Notice]` callouts whenever focal symbols exceed the selected token cap.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Conservative Budget Allocation & Relevance Cutoff Over Greedy Filling**:
  - *Chosen Approach*: Lower the default MCP budget from `16384` to `10240` (with `8192` as a first-class lean preset), and introduce a minimum relevance/hop threshold for non-focal peripheral skeletons and optional headers/footers so the assembler stops packing low-value filler just because budget remains.
  - *Why*: The 7-language benchmark proved `slice-8k` hit 7/7 (100%) using ~4.5K–5.6K tokens, whereas greedy `32K`/`16K` filling added 10K–16K extra tokens without accuracy gains.
  - *Alternatives Considered*: Keeping 16K/32K greedy filling (penalizes token-savings metrics against Native Agent) or hard-capping everything at 4K (risks truncating genuinely large focal functions).

- **Decision 2 — Convergence-Safe `expand_skeleton_cluster` & Anti-Loop Guardrails**:
  - *Chosen Approach*: Suppress `[FOLDED]` coverage entries for low-relevance peripheral symbols once focal definitions are already included in full; add symbol-kind/prefix disambiguation (`struct Config` vs `impl Config`) and duplicate-expansion detection in `expand_skeleton_cluster` so repeated or exhausted expansions return a concise `<expansion_complete>` hint instructing the caller to answer directly.
  - *Why*: Directly eliminates the two benchmark failure modes (`hono` over-expanding into 31K tokens and `ripgrep` hitting `MAX_TURNS_REACHED` on `<expand_symbol>Config</expand_symbol>`).
  - *Alternatives Considered*: Disabling `autoExpand` / `expand_skeleton_cluster` entirely (removes genuine multi-hop recovery when focal symbols are genuinely folded under tiny budgets).

- **Decision 3 — Strict Export Gating & Dead Asset Removal in Web UI**:
  - *Chosen Approach*: Remove the broken `Download GitHub Structure ZIP` link completely, and conditionally render `Export PDF Brief` only when `workspace.files.length > 0 && assembly.nodePlans.length > 0`.
  - *Why*: Prevents broken 404 downloads and meaningless blank PDF exports in the zero-state workbench.
  - *Alternatives Considered*: Rendering a permanently disabled `Export PDF Brief` button in zero-state (adds visual noise when no slice exists).

- **Decision 4 — Client-Side Memoization & Query Debouncing**:
  - *Chosen Approach*: Debounce live query parsing (`180ms`) in the Web workbench while preserving instant updates on Enter, topic-chip click, focal pinning, or budget changes; memoize `generateCliScript`, `generateZeroMcpDesktopConfig`, and `generateThinMcpServer` in the output panel.
  - *Why*: Eliminates typing lag on large local folders and prevents redundant multi-hundred-KB string generation on unrelated UI state toggles.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### System Architecture Diagram

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                         ContextSlice Studio (v0.5.8)                         │
├────────────────────┬────────────────────────────────┬────────────────────────┤
│  HeaderBar         │  ToolbarControls               │  Local Importer        │
│  (3-zone nav,      │  (Debounced query, topic chips,│  (Folder/File/Paste    │
│   rescan, cleanup) │   hops, budget, auto-expand)   │   + .gitignore filter) │
└────────┬───────────┴───────────────┬────────────────┴───────────┬────────────┘
         │                           │                            │
         ▼                           ▼                            ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                    Core Slicing & Scoring Engine (In-Memory)                 │
│  AST / State-Machine Parser ──► BM25-Sat & Def-First Scorer ──► Call Graph   │
│  Budget-Safe XML Assembler (Relevance Cutoff + Anti-Loop Coverage Hints)     │
└────────┬───────────────────────────┬────────────────────────────┬────────────┘
         │                           │                            │
         ▼                           ▼                            ▼
┌─────────────────┐        ┌───────────────────┐        ┌──────────────────────┐
│ SymbolExplorer  │        │ Main Viewport     │        │ UniversalOutputPanel │
│ (Files & nodes, │        │ • DependencyGraph │        │ • Budget & Tier Bar  │
│  focal/override │        │ • SavingsDashboard│        │ • Gated PDF Export   │
│  controls)      │        │ • SkeletonDiff    │        │ • Memoized Outputs:  │
└─────────────────┘        └───────────────────┘        │   Copy / CLI / MCP   │
                                                        └──────────────────────┘
```

### Data Model & State
- **Workspace Store**: Holds imported `{ path, content }` records, `ImportReport`, `DirectoryHandleLike` for one-click rescan, and a revision-keyed parsed-file cache.
- **Query & Tuning State**: `rawQuery` (immediate input value) paired with `debouncedQuery` (feeds workspace prefiltering and slicing), `budgetTokens` (default updated or tuned with lean presets), `maxHops` (`1 | 2`), `proactiveDiscovery` boolean, `pinnedFocalIds`, and per-node `OverrideMode` map.
- **Assembly Result (`ContextAssemblyResult`)**: Computed `nodePlans`, `focalNodeIds`, `countsByTier`, `ProtocolComparisonMetrics`, `detectedClusters`, `BudgetNoticeInfo`, and the final budget-verified `assembledPacket` XML string.
- **Generated Tooling Artifacts (`v0.5.8`)**: Standalone `ctxslice.mjs` and `ctxslice-mcp.mjs` bundles synchronized with `package.json` version `0.5.8`, built with the same cutoff and anti-loop expansion improvements and verified via unit tests and CLI build scripts.

### Interactive Component & State Mapping
- **Empty State → Import**: Picking a folder/files or pasting code populates `customFiles`, resets stale pins/overrides, enables `Export PDF Brief`, and renders Smart Topic Chips.
- **Query Typing → Debounced Slice**: Input updates `rawQuery` immediately for responsive typing; after `180ms` (or immediately on `Enter` / chip click), `debouncedQuery` triggers prefiltering, symbol scoring, BFS neighbor resolution, and XML re-assembly.
- **Node Selection & Overrides**: Clicking a node in `SymbolExplorer` or `DependencyGraphView` updates `selectedNodeId` and focuses the graph/diff inspector; toggling focal or cycling override (`auto` → `full` → `skeleton` → `exclude`) recalculates `assembly` without re-parsing files.
- **Output Panel Export & Copy**: Switching between `Copy & Paste`, `CLI`, `Zero-MCP`, and `1-Tool MCP` renders memoized scripts/instructions; `Export PDF Brief` renders only when `workspace.files.length > 0 && assembly.nodePlans.length > 0` and generates an offline A4 summary PDF.

### Verification Strategy & Results
- Ported the full ContextSlice project into the workspace, synchronized version across `package.json`, `packages/cli/package.json`, `src/version.ts`, and generated tooling to `0.5.8`.
- Removed `Download GitHub Structure ZIP` from `UniversalOutputPanel.tsx`, and gated `Export PDF Brief` so it only displays when active slices are loaded.
- Added live query debouncing (`180ms`), memoized CLI/MCP generator scripts, and set default budget to `10240` (with `16384` CLI default).
- Implemented conservative non-focal allocation caps, relevance cutoff, and `focal_complete="true"` to prevent peripheral token bloat.
- Implemented anti-loop guardrails in `<dependency_coverage>` and `expand_skeleton_cluster` with exact definition-first ranking, location deduplication, and termination `<note>` tags.
- Verified with 16 automated unit tests across `scripts/test-v051.ts`, `scripts/test-v052.ts`, and `scripts/test-v058.ts` (100% pass), built CLI/MCP binaries via `npm run build:cli`, and passed `compile_applet` and `lint_applet` with zero errors.
