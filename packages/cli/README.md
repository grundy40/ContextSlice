# @grundy40/contextslice

> **Zero-dependency multi-language structural code parser & 1-Tool MCP server for AI coding agents.**

`ContextSlice` builds a lightweight local call graph of your repository, keeps **focal target functions complete**, folds direct `1-hop` / `2-hop` neighbors into **signature-only skeletons**, and drops unrelated noise — cutting token costs dramatically with **zero runtime dependencies**.

- **Enhanced Natural Language Query Support for CJK Languages (`v0.6.0`)**: Improved the `get_context_slice` MCP tool's `query` parameter description with detailed CJK (Chinese/Japanese/Korean) language support instructions, 2-gram tokenization guidance, and clear fallback mechanisms. This enhancement ensures better code slicing accuracy when queries are expressed in non-English languages by providing explicit token expansion examples and retry guidance.
- **Zero runtime `dependencies`**: Uses only Node.js built-ins + an embedded `web-tree-sitter` WASM runtime with lazy grammar caching (`~/.contextslice/parsers/`) and automatic offline state-machine fallback.
- **Multi-Language Structural Parsing, HTML Inline `<script>` & Single-File Slicing**: Supports TypeScript/JavaScript, Python (including method-level `ClassName.methodName` extraction & structural class skeletons), Go, Rust, Java, Kotlin, C#, C/C++, Swift, PHP, Ruby, SQL, HTML (landmark sections + inline `<script>` symbols + oversized `<style>`/section windowing), and plain-text configs (`.json`, `.yaml`, `.yml`, `.toml`, `.ini`, `.cfg`, `.conf`, `.xml`, `.properties`, `.txt`) with automatic ±40-line local window truncation for configs over 200 lines. Supports directory repositories and single-file targets via MCP `subPath`/`projectPath` or CLI `--root`/`--sub`.
- **Definition-First Priority, `def_strength` (`parsed` vs `fenced`), Query Intent Detection (`intent="symbol" | "text"`), Near-Duplicate `<stub>` Folding & Per-Call `--exclude`**: Classifies query tokens against structural parser symbol tables so symbol queries prioritize actual defining files over prose mentions, distinguishes real code definitions (`def_strength="parsed"`) from Markdown/HTML `<pre><code>` fenced doc examples (`def_strength="fenced"`) so docs yield when real code exists while fenced-only symbols stay searchable and expandable, collapses near-duplicate pages (Jaccard `>= 0.7`) into single-line `<stub>` entries, supports `--exclude` / MCP `exclude` glob filters, deduplicates Markdown rendering, emits `file_tree_empty_query` / `file_tree_zero_matches` / `single-file-slice` modes with `<file total_lines="..." shown_lines="...">` tags, and safely filters conversational stopwords.
- **Universal Unicode Multilingual Search & Agent Auto-Expansion (`v0.5.0`)**: Zero hardcoded translation dictionaries. Space-separated languages (Russian, Spanish, French, German, Indonesian, Vietnamese, etc.) perform full-word comment & docstring matching via `[\p{L}\p{M}\p{N}_]+` with `/u` (preserving CamelCase/snake_case sub-words and diacritics without 2-gram noise), while unsegmented scripts (CJK Han, Japanese Kana, Korean Hangul, and Thai `฀-๿`) generate dynamic overlapping sliding 2-grams. MCP `get_context_slice`'s tool schema mandates AI agents to auto-expand non-English queries with English code identifiers. Relaxed docstring tolerances and captured Python `"""..."""` and Ruby/SQL comments into `docComment`.
- **Strict Budget Guardrails, Focal Folding & Pure Data Capping (`v0.5.2`)**: Enforces `used <= budget` across every stage (focal slices, 1-hop skeletons, headers/footers, `autoExpand`, and `expand_skeleton_cluster`); retains focal-first AST priority (including deep Kotlin methods) while folding oversized focal targets and emitting `[Budget Notice]` with recommended `budget >= <N>`; and downweights pure data/lockfiles (`.json`, `.csv`, `.yaml`, `.toml`, `.lock`, etc.) while capping `>100`-line data files to compact `±4`-line windows.
- **32K CLI Benchmark Proven (`32,768` CLI / `8,000` MCP Default)**: Evaluated on Hono (TS), HTTPX (Py), and Gin (Go) open-source repos with **85.1% token savings** and **100% refactoring pass rate** at the 32K CLI budget.

---

## Quick Usage via `npx`

### 1. Run CLI Slice Directly

Slice the current repository in one command without installing anything permanently:

```bash
npx @grundy40/contextslice "login token validation" --budget 32768
```

Slice a specific repository path or exclude noisy docs/duplicates:

```bash
npx @grundy40/contextslice "checkout discount" --root ./my-project --budget 32768
npx @grundy40/contextslice "runTest PRESET_ENDPOINTS" --exclude "*.md,*_enhanced.html" --budget 32768
```

Check version or CLI options:

```bash
npx @grundy40/contextslice --version
npx @grundy40/contextslice --help
```

Or install globally (`npm install -g @grundy40/contextslice`) if you prefer short commands (`contextslice`, `ctxslice`, and `ctxslice-mcp`):

```bash
npm install -g @grundy40/contextslice
contextslice "retry queue" --budget 32768
```

Prefer a visual browser UI? Try the **Live Demo** at [https://grundy40.github.io/ContextSlice/](https://grundy40.github.io/ContextSlice/).

---

## Connect 1-Tool MCP to AI Coding Agents

`@grundy40/contextslice` exposes two MCP tools inside a single ultra-lean stdio server (`ctxslice-mcp`):
1. `get_context_slice` — Primary code-reading tool (Tree-sitter WASM / state-machine structural parser + True Call Graph + TF-IDF).
2. `expand_skeleton_cluster` — On-demand symbol expander for folded skeleton hubs.

> **MCP Defaults & Validation (`v0.5.0` / `v0.4.8+`)**: `ctxslice-mcp` defaults to an `8,000`-token budget with a hard `38,000`-character inline cap (plus `_meta["anthropic/maxResultSizeChars"]: 200000`), uses **Outline-First** 1-line `<skeleton>` maps + `Coverage:` summaries for oversized empty-query single files, mandates AI callers to auto-expand non-English queries in tool schema, and requires an explicit `projectPath` (no silent `cwd` fallback). Calling `get_context_slice` on a directory without `query` (or `query: null`) returns a compact `<parameter_error>` instead of a file tree; pass `query=""` explicitly for `file_tree_empty_query`, or point `projectPath` / `subPath` to a single file for `single-file-slice`.

### Claude Code (`npx` Zero-Setup)

```bash
claude mcp add --scope user context-slice -- npx -y -p @grundy40/contextslice ctxslice-mcp
```

Add to `~/.claude/CLAUDE.md` so Claude always slices first before reading raw files:

```markdown
When inspecting, debugging, or modifying code in any project folder, ALWAYS call the `get_context_slice` MCP tool first (passing `projectPath` and `query`) BEFORE reading raw files.
```

### Full Documentation & Benchmark Report
For complete setup guides, dual-state File Tree behavior, and benchmark results, see the [Full GitHub Repository README](https://github.com/grundy40/ContextSlice#readme).

---

## Environment Variables

- `CTXSLICE_DISABLE_WASM_FETCH=1`: Skip downloading `.wasm` language parsers and run purely on the built-in zero-network state-machine structural parser.

---

## License

[MIT](https://github.com/grundy40/ContextSlice/blob/main/LICENSE)