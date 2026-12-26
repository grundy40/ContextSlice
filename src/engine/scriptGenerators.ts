import { APP_VERSION } from '../version';
import { TREE_SITTER_JS_B64, TREE_SITTER_WASM_B64 } from './treeSitterBundle';
import { EXTRACT_FILE_HEADER_SOURCE, EXTRACT_FOOTER_AND_CONST_SOURCE, SHARED_FALLBACK_EXTRACTOR_SOURCE, SHARED_SLICER_HELPERS_SOURCE } from './sharedSlicerSource';

const SCRIPT_VERSION = APP_VERSION.replace(/^v/, '');

export interface GeneratorConfig {
  query: string;
  budgetTokens: number;
  mcpBudgetTokens?: number;
  maxHops: 1 | 2;
  toolDir?: string;
}

function normalizeToolDir(toolDir?: string): string {
  const cleaned = (toolDir || './tools').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  return cleaned || './tools';
}

export function generateCliScript(config: Partial<GeneratorConfig> = {}): string {
  const safeQuery = (config.query || '').replace(/"/g, '\\"');
  const budgetTokens = config.budgetTokens || 16384;
  const maxHops = config.maxHops || 2;
  return `#!/usr/bin/env node
/**
 * ctxslice.mjs — Zero-Config Multi-Language Local Structural Context Pre-Compiler (${APP_VERSION})
 * Features: Multi-Language Structural Extractors, State-Machine Brace Matcher, True Call Graph (BFS), TF-IDF, Dual-State File Tree
 */
import fs from 'node:fs';
import path from 'node:path';

${SHARED_SLICER_HELPERS_SOURCE}

const args = process.argv.slice(2);
if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write('ctxslice ${APP_VERSION}\\n');
  process.exit(0);
}
if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(
    'ContextSlice CLI ${APP_VERSION} — Zero-Config Multi-Language Structural Code Slicer\\n\\n' +
    'Usage:\\n  ctxslice "<query>" [--root <dir|file>] [--sub <path>] [--budget <tokens>] [--exclude <globs>]\\n\\n' +
    'Options:\\n  --root <dir|file>  Target repository directory or single file path (default: current directory)\\n' +
    '  --sub <path>       Optional sub-directory or single file path relative to --root\\n' +
    '  --budget <num>     Max token budget (default: ${budgetTokens})\\n' +
    '  --exclude <globs>  Glob patterns to exclude (repeatable or comma-separated, e.g. "*.md,*_enhanced.html")\\n' +
    '  -v, --version      Show version\\n' +
    '  -h, --help         Show help\\n\\n' +
    'Hybrid Query Tip:\\n  When querying from any non-English prompt, combine native keywords (for comments/docstrings) with inferred English technical/symbol terms (e.g. "認證 auth login verifyToken" or "авторизация auth token").\\n'
  );
  process.exit(0);
}
let rawRootArg = process.cwd();
let subPathArg = '';
let budget = ${budgetTokens};
const excludeList = [];
const positionalArgs = [];
for (let ai = 0; ai < args.length; ai++) {
  const a = args[ai];
  if (a === '--root' && args[ai + 1]) {
    rawRootArg = path.resolve(args[++ai]);
  } else if (a.startsWith('--root=')) {
    rawRootArg = path.resolve(a.slice(7));
  } else if ((a === '--sub' || a === '--sub-path') && args[ai + 1]) {
    subPathArg = args[++ai];
  } else if (a.startsWith('--sub=')) {
    subPathArg = a.slice(6);
  } else if (a.startsWith('--sub-path=')) {
    subPathArg = a.slice(11);
  } else if (a === '--budget' && args[ai + 1]) {
    budget = Number(args[++ai]);
  } else if (a.startsWith('--budget=')) {
    budget = Number(a.slice(9));
  } else if (a === '--exclude' && args[ai + 1]) {
    for (const p of args[++ai].split(',')) {
      const tp = p.trim();
      if (tp) excludeList.push(tp);
    }
  } else if (a.startsWith('--exclude=')) {
    for (const p of a.slice(10).split(',')) {
      const tp = p.trim();
      if (tp) excludeList.push(tp);
    }
  } else if (!a.startsWith('--')) {
    positionalArgs.push(a);
  }
}
const excludeMatchers = compileExcludeMatchers(excludeList);
const queryArg = positionalArgs[0];
const query = queryArg !== undefined ? queryArg : '${safeQuery}';

// Guardrail: if the first positional arg looks like an existing path, the caller likely
// meant to use it as --root (repository path) but forgot the flag; warn instead of silently treating it as query keywords.
if (queryArg !== undefined && queryArg !== '' && fs.existsSync(queryArg) && !args.some(a => a === '--root' || a.startsWith('--root='))) {
  process.stderr.write('Warning: first positional argument ("' + queryArg + '") looks like an existing file or directory path, but it is being used as the QUERY string.\\n' +
    'Did you mean: ctxslice "<query keywords>" --root ' + queryArg + '\\n');
}

if (!fs.existsSync(rawRootArg)) {
  process.stdout.write('Error: root path not found: ' + rawRootArg + '\\n');
  process.exit(1);
}
const rootStat = fs.statSync(rawRootArg);
let targetRoot = rawRootArg;
let scanRoot = rawRootArg;
let isSingleFile = rootStat.isFile();
if (isSingleFile) {
  if (subPathArg && subPathArg.trim()) {
    const cleanSub = subPathArg.trim().replace(/\\\\/g, '/');
    if (cleanSub !== path.basename(rawRootArg) && cleanSub !== '.') {
      process.stdout.write('Error: --sub "' + subPathArg + '" cannot be used when --root is already a single file\\n');
      process.exit(1);
    }
  }
  targetRoot = path.dirname(rawRootArg);
  scanRoot = rawRootArg;
} else if (subPathArg && subPathArg.trim()) {
  scanRoot = path.resolve(targetRoot, subPathArg);
  const relCheck = path.relative(targetRoot, scanRoot);
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    process.stdout.write('Error: Security Error: --sub "' + subPathArg + '" escapes --root sandbox\\n');
    process.exit(1);
  }
  if (!fs.existsSync(scanRoot)) {
    process.stdout.write('Error: --sub path not found: ' + scanRoot + '\\n');
    process.exit(1);
  }
  isSingleFile = fs.statSync(scanRoot).isFile();
}
const subPathTag = subPathArg && subPathArg.trim() ? ' subPath="' + escapeXmlAttr(subPathArg.trim()) + '"' : '';

const IGNORE = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', 'coverage',
  'venv', '.venv', '__pycache__', 'vendor', 'target', '.build', '.swiftpm', 'DerivedData', 'Pods', 'bin', 'obj',
  'deps', 'third_party', 'cmake-build-debug', 'cmake-build-release'
]);
const BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.icns', '.tif', '.tiff', '.svg',
  '.mp4', '.mov', '.avi', '.mkv', '.webm', '.wmv', '.flv', '.mp3', '.wav', '.ogg', '.flac', '.aac', '.m4a', '.wma',
  '.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz', '.tgz', '.iso', '.dmg',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.o', '.a', '.obj', '.lib', '.wasm', '.class', '.jar', '.war', '.pyc', '.pyo',
  '.ttf', '.otf', '.woff', '.woff2', '.eot',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.odp', '.rtf',
  '.db', '.sqlite', '.sqlite3', '.mdb', '.psd', '.ai', '.sketch', '.fig', '.xd', '.blend'
]);
const NOISE_FILE = /(^|\\/)(package-lock\\.json|npm-shrinkwrap\\.json|yarn\\.lock|pnpm-lock\\.yaml|bun\\.lockb?|Cargo\\.lock|poetry\\.lock|Gemfile\\.lock|composer\\.lock|go\\.sum|Podfile\\.lock|packages\\.lock\\.json|\\.env(\\..*)?|\\.pem|\\.key|credentials\\.json|service-account.*\\.json|secrets\\.json)$|\\.min\\.(js|mjs|cjs|css)$|\\.map$/i;
const CONTROL_WORDS = new Set(['if', 'else', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'typeof', 'do', 'try']);

function isTextCandidate(full) {
  if (BINARY_EXT.has(path.extname(full).toLowerCase())) return false;
  if (NOISE_FILE.test(full.replace(/\\\\/g, '/'))) return false;
  return true;
}

function isBinaryBuffer(buf) {
  const len = Math.min(buf.length, 8192);
  if (len === 0) return false;
  let suspicious = 0;
  for (let i = 0; i < len; i++) {
    const b = buf[i];
    if (b === 0 || b < 9 || b === 11 || b === 12 || (b > 13 && b < 32) || b === 127) suspicious++;
  }
  return suspicious / len > 0.08;
}

function walk(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  let st;
  try { st = fs.statSync(dir); } catch { return acc; }
  if (st.isFile()) {
    if (isTextCandidate(dir)) acc.push(dir);
    return acc;
  }
  if (!st.isDirectory()) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (isTextCandidate(full)) acc.push(full);
  }
  return acc;
}


${SHARED_FALLBACK_EXTRACTOR_SOURCE}
${EXTRACT_FILE_HEADER_SOURCE}
${EXTRACT_FOOTER_AND_CONST_SOURCE}

const files = walk(scanRoot);
const fileLineCounts = new Map();
const fileEntries = [];
const textRecords = [];
const rawContentByFile = new Map();
let excludedSingleFile = false;
for (const filePath of files) {
  try {
    const relPath = path.relative(targetRoot, filePath).replace(/\\\\/g, '/');
    if (isExcludedByGlobs(relPath, excludeMatchers)) {
      if (isSingleFile) excludedSingleFile = true;
      continue;
    }
    const buf = fs.readFileSync(filePath);
    if (isBinaryBuffer(buf)) continue;
    const content = buf.toString('utf8');
    const lineCount = content.replace(/\\r\\n/g, '\\n').split('\\n').length;
    fileLineCounts.set(relPath, lineCount);
    fileEntries.push({ relPath, lineCount });
    textRecords.push({ filePath, relPath, content });
    rawContentByFile.set(relPath, content);
  } catch {}
}

if (isSingleFile && fileEntries.length === 0) {
  process.stdout.write(
    (excludedSingleFile
      ? 'Error: Target file excluded by --exclude rule: '
      : 'Error: Target file is binary, a secret (.env/.pem/.key), or a skipped lockfile/minified asset: ') + scanRoot + '\\n'
  );
  process.exit(1);
}

const terms = expandQueryTerms(query);
const allRawBlocks = [];
const fileHeaders = new Map();
const fileFooters = new Map();

if (query.trim() || isSingleFile) {
  const knownRelPaths = new Set(textRecords.map((r) => r.relPath));
  const recByRel = new Map(textRecords.map((r) => [r.relPath, r]));
  const requestParsedCache = new Map();
  const parseRec = (rec) => {
    if (requestParsedCache.has(rec.relPath)) return;
    const skipHdrFtr = PLAIN_TEXT_CONFIG_EXT_RE.test(rec.relPath) || DOC_EXT_RE.test(rec.relPath) || HTML_EXT_RE.test(rec.relPath) || isPureDataOrLockFile(rec.relPath);
    if (!skipHdrFtr) {
      const hdr = extractFileHeader(rec.content);
      if (hdr) fileHeaders.set(rec.relPath, hdr);
      const ftr = extractFileFooter(rec.content);
      if (ftr) fileFooters.set(rec.relPath, ftr);
    }
    const items = extractBlocks(rec.content, path.extname(rec.filePath), rec.relPath);
    requestParsedCache.set(rec.relPath, items);
    for (const b of items) {
      allRawBlocks.push({ ...b, filePath: rec.relPath });
    }
  };

  if (query.trim() && !isSingleFile && textRecords.length > 1) {
    const { candidates } = prefilterRecordsByQuery(textRecords, query);
    for (const rec of candidates) parseRec(rec);
    const neighborRels = new Set();
    for (const rec of candidates) {
      for (const nb of resolveDirectNeighborRelPaths(rec.relPath, rec.content, knownRelPaths)) {
        if (!requestParsedCache.has(nb)) neighborRels.add(nb);
      }
    }
    for (const nbRel of neighborRels) {
      const nbRec = recByRel.get(nbRel);
      if (nbRec) parseRec(nbRec);
    }
  } else {
    for (const rec of textRecords) parseRec(rec);
  }
}

const outputXml = assembleContextSliceXml({
  blocks: allRawBlocks,
  fileEntries,
  fileLineCounts,
  fileHeaders,
  fileFooters,
  rawQuery: query,
  terms,
  budget,
  maxHops: ${maxHops},
  autoExpand: false,
  rootAttr: path.basename(targetRoot),
  version: '${SCRIPT_VERSION}',
  subPathTag,
  includeParserAttr: false,
  isSingleFile,
  rawContentByFile,
  excludeList,
  controlWords: CONTROL_WORDS,
  maskFn: maskCommentsAndStrings
});
process.stdout.write(outputXml + '\\n');
`;
}

export function generateZeroMcpDesktopConfig(config: Partial<GeneratorConfig> = {}): {
  microRule: string;
  piSkill: string;
  watchCommand: string;
} {
  const safeQuery = config.query || 'active task';
  const budgetTokens = config.budgetTokens || 16384;
  const toolDir = normalizeToolDir(config.toolDir);
  const cliPath = `${toolDir}/ctxslice.mjs`;
  const microRule = `# Global Rule (AGENTS.md / CLAUDE.md):
For code exploration (Read / Explore), ContextSlice is recommended for efficient structural slicing with reduced token usage.
- **Natural Language & Multilingual Expansion**: ContextSlice uses structural AST and comment matching without internal semantic query expansion. When handling natural language queries, AI callers MUST analyze semantic intent, translate non-English prompts to English, and extract programming keywords (functions, classes, variables, technical terms). Recommended query format: "[Language] + [Intent] + [Keywords]" (e.g. \`"TypeScript user auth login verifyToken"\`, \`"データベース schema migration"\`, or \`"авторизация auth token"\`). If focal_complete != "true" or results are incomplete, autonomously retry with alternative keyword combinations.`;

  const piSkill = `---
name: context-slice
description: Global out-of-band multi-language structural code slicing for any active project
---
Run \`node ${cliPath} "$ARGUMENTS" --budget ${budgetTokens}\` via bash in the current project directory.
Natural Language & Multilingual Expansion: AI callers should formulate queries as "[Language] + [Intent] + [Keywords]", translating non-English prompts to English technical symbols (e.g. \`"認證 auth verifyToken"\`), and retrying with alternative terms if results are incomplete.`;

  const watchCommand = `node ${cliPath} "${safeQuery}" --budget ${budgetTokens}`;

  return { microRule, piSkill, watchCommand };
}

export function generateThinMcpServer(config: Partial<GeneratorConfig> = {}): {
  serverCode: string;
  clientConfig: string;
  opencodeConfig: string;
  claudeCodeCmd: string;
  hermesYamlConfig: string;
  autoInvokeRule: string;
  verifyCommand: string;
} {
  const toolDir = normalizeToolDir(config.toolDir);
  const mcpPath = `${toolDir}/ctxslice-mcp.mjs`;
  const budgetTokens = config.mcpBudgetTokens || 8000;
  const maxInlineChars = 38000;
  const maxHops = config.maxHops || 2;
  const serverCode = `#!/usr/bin/env node
/**
 * ctxslice-mcp.mjs — Global Multi-Language MCP Server ${APP_VERSION}
 * Features: Embedded Base64 Tree-sitter WASM + Lazy Cache (~/.contextslice/parsers),
 *           State-Machine Brace Matcher Fallback, True Call Graph (BFS), TF-IDF, subPath Sandbox, mtime Cache
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { createRequire } from 'node:module';

if (process.argv.includes('--version') || process.argv.includes('-v')) {
  process.stdout.write('ctxslice-mcp ${APP_VERSION}\\n');
  process.exit(0);
}

const DEFAULT_MCP_BUDGET = ${budgetTokens};
const MAX_INLINE_CHARS = ${maxInlineChars};

${SHARED_SLICER_HELPERS_SOURCE}

const TOOL_DEF = {
  name: 'get_context_slice',
  description: 'PRIMARY code-reading tool (${APP_VERSION}) with Tree-sitter WASM / State-Machine structural parsing, True Call Graph, Definition-First Intent Weighting, Outline-First Large-File Maps, Near-Duplicate Stub Folding, and Dual-State File Tree. MANDATORY FOR AI AGENTS: ALWAYS pass a descriptive "query" when scanning directories — for non-English requests: FIRST translate the technical intent into pure English, THEN split it into 2-4 short code identifier keywords (function/class/file names, e.g. 依存関係グラフ → dependency graph view) and send query as native terms + those English keywords; never a vague native-only phrase. When focal_complete="true" and needed symbols are already shown in <focal>, answer directly without unnecessary expand_skeleton_cluster calls.',
  annotations: { readOnlyHint: true },
  _meta: { 'anthropic/maxResultSizeChars': 200000 },
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Task or symbol keywords (Universal Unicode across CJK/Kana/Hangul/Thai + all space-delimited scripts). RECOMMENDED QUERY FORMAT: Use a hybrid "Language + Intent + Keywords" format — combine native terms with ENGLISH CODE IDENTIFIERS; NOT the raw user sentence. For NON-ENGLISH requests you MUST add English identifiers next to a few native terms, or a vague native-only phrase collides with docs/README instead of code. Add subPath (e.g. src/engine) to scope the search. MANDATORY FOR AI AGENT CALLERS: ContextSlice performs exact AST symbol, file path, and comment matching without internal semantic expansion. DO NOT OMIT THIS PARAMETER. When handling natural language queries, the calling AI Agent (e.g. Claude) must first analyze semantic intent and extract relevant code identifiers. FOR NON-ENGLISH QUERIES (TWO-STEP MANDATORY): (1) Translate the technical intent into pure English. (2) Split it into 2-4 short code identifier keywords (function/class/type/file names, API endpoints, technical terms; e.g. "依存関係グラフを表示" → "dependency graph view") and send the query as native terms + those English keywords. NEVER send a native-only phrase — it collides with docs/README instead of code. ADAPTIVE RETRY: If search results are sub-optimal (e.g. focal_complete != "true", key symbols missing, or empty matches), the Agent MUST autonomously retry with alternative keyword variations, related symbol names, synonyms, or broader technical terms. When focal_complete != \"true\", the response includes a <note>Suggested keywords (auto-extracted): ...</note> listing candidate terms derived from top-scored files/symbols; use these as retry seeds. CANDIDATE EXTRACTION HINTS: derive terms from (1) file basenames and directory names, (2) exported symbol names, (3) identifiers in import statements, (4) domain nouns in comments/docstrings. Prefer 3-8 precise terms over long sentences. Empty query behavior: when omitted or empty ("") on a directory, returns a file-tree overview (capped at ~1.8K tokens; may omit files in large repos - use native ls/find for a complete listing); when empty on a single file, returns an outline-first symbol map. Pass explicit terms for focused code retrieval.', default: '' },
      projectPath: { type: 'string', description: 'Required. Absolute path to target project directory or single file. Absent/null projectPath returns a <parameter_error> (does not fall back to server cwd).' },
      subPath: { type: 'string', description: 'Optional sub-directory or single file path relative to projectPath (e.g. src/auth or index.html)' },
      budget: { type: 'number', description: 'Max token budget (default ${budgetTokens}, capped by ${maxInlineChars} inline chars)' },
      autoExpand: { type: 'boolean', description: 'Auto-expand high-complexity skeleton clusters (default true)' },
      exclude: { type: 'array', items: { type: 'string' }, description: 'Optional glob patterns to exclude from corpus & output (e.g. ["*.md", "*_enhanced.html"])' },
      timeout: { type: 'number', description: 'Timeout in milliseconds (default 25000) to prevent Agent host 30s timeout. Pass 0 for unlimited.', default: 25000 }
    },
    required: ['projectPath']
  }
};

const EXPAND_TOOL_DEF = {
  name: 'expand_skeleton_cluster',
  description: 'Skeleton Expansion MCP tool to expand specific folded dependencies once (definition-first, prefer exact symbol names from [FOLDED]). Do NOT call when focal_complete="true" unless an unresolved external type reference prevents code completion. Do not repeat identical expand calls when a <note> states all matches are expanded or no additional matches remain.',
  annotations: { readOnlyHint: true },
  _meta: { 'anthropic/maxResultSizeChars': 200000 },
  inputSchema: {
    type: 'object',
    properties: {
      symbols: { type: 'array', items: { type: 'string' }, description: 'Required. Non-empty array of symbol or file names to expand.' },
      projectPath: { type: 'string', description: 'Required. Absolute path to target project directory or single file. Absent/null projectPath returns a <parameter_error> (does not fall back to server cwd).' },
      subPath: { type: 'string', description: 'Optional sub-directory or single file path sandbox' },
      budget: { type: 'number', description: 'Max token budget for expanded code (default ${budgetTokens}, capped by ${maxInlineChars} inline chars)' },
      exclude: { type: 'array', items: { type: 'string' }, description: 'Optional glob patterns to exclude (e.g. ["*.md", "*_enhanced.html"])' }
    },
    required: ['symbols', 'projectPath']
  }
};

const IGNORE_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', 'coverage',
  'venv', '.venv', '__pycache__', 'vendor', 'target', '.build', '.swiftpm', 'DerivedData', 'Pods', 'bin', 'obj',
  'deps', 'third_party', 'cmake-build-debug', 'cmake-build-release'
]);

const BINARY_EXT_RE = /\\.(png|jpe?g|gif|webp|bmp|ico|icns|tiff?|svg|mp4|mov|avi|mkv|webm|wmv|flv|mp3|wav|ogg|flac|aac|m4a|wma|zip|rar|7z|tar|gz|bz2|xz|tgz|iso|dmg|exe|dll|so|dylib|bin|o|a|obj|lib|wasm|class|jar|war|pyc|pyo|ttf|otf|woff2?|eot|pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|db|sqlite3?|mdb|psd|ai|sketch|fig|xd|blend|fbx|glb|gltf)$/i;
const NOISE_FILE_RE = /(^|\\/)(package-lock\\.json|npm-shrinkwrap\\.json|yarn\\.lock|pnpm-lock\\.yaml|bun\\.lockb?|Cargo\\.lock|poetry\\.lock|Gemfile\\.lock|composer\\.lock|go\\.sum|Podfile\\.lock|packages\\.lock\\.json|\\.env(\\..*)?|\\.pem|\\.key|credentials\\.json|service-account.*\\.json|secrets\\.json)$|\\.min\\.(js|mjs|cjs|css)$|\\.map$/i;
const CONTROL_WORDS = new Set(['if', 'else', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'typeof', 'do', 'try']);

// Pure in-memory mtime cache: Map<filePath, { mtime: number, parserMode: string, items: Array<...> }>
const FILE_CACHE = new Map();

function isAcceptedFile(name) {
  if (BINARY_EXT_RE.test(name)) return false;
  if (NOISE_FILE_RE.test(name)) return false;
  return true;
}

function isBinaryBuffer(buf) {
  const len = Math.min(buf.length, 8192);
  if (len === 0) return false;
  let suspicious = 0;
  for (let i = 0; i < len; i++) {
    const b = buf[i];
    if (b === 0 || b < 9 || b === 11 || b === 12 || (b > 13 && b < 32) || b === 127) suspicious++;
  }
  return suspicious / len > 0.08;
}

// Embedded web-tree-sitter@0.22.6 runtime + core WASM (Base64) for zero-install execution
const TREE_SITTER_JS_B64 = '${TREE_SITTER_JS_B64}';
const TREE_SITTER_WASM_B64 = '${TREE_SITTER_WASM_B64}';
const WASM_PARSER_DIR = path.join(os.homedir(), '.contextslice', 'parsers');

const EXT_TO_TS_LANG = {
  '.rs': 'rust',
  '.go': 'go',
  '.py': 'python',
  '.pyw': 'python',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'tsx',
  '.java': 'java',
  '.cs': 'c_sharp',
  '.c': 'cpp',
  '.h': 'cpp',
  '.cpp': 'cpp',
  '.hpp': 'cpp',
  '.cc': 'cpp',
  '.cxx': 'cpp',
};

const WASM_GRAMMAR_URLS = {
  rust: 'https://cdn.jsdelivr.net/npm/tree-sitter-wasms@0.1.13/out/tree-sitter-rust.wasm',
  go: 'https://cdn.jsdelivr.net/npm/tree-sitter-wasms@0.1.13/out/tree-sitter-go.wasm',
  python: 'https://cdn.jsdelivr.net/npm/tree-sitter-wasms@0.1.13/out/tree-sitter-python.wasm',
  javascript: 'https://cdn.jsdelivr.net/npm/tree-sitter-wasms@0.1.13/out/tree-sitter-javascript.wasm',
  typescript: 'https://cdn.jsdelivr.net/npm/tree-sitter-wasms@0.1.13/out/tree-sitter-typescript.wasm',
  tsx: 'https://cdn.jsdelivr.net/npm/tree-sitter-wasms@0.1.13/out/tree-sitter-tsx.wasm',
  cpp: 'https://cdn.jsdelivr.net/npm/tree-sitter-wasms@0.1.13/out/tree-sitter-cpp.wasm',
  java: 'https://cdn.jsdelivr.net/npm/tree-sitter-wasms@0.1.13/out/tree-sitter-java.wasm',
  c_sharp: 'https://cdn.jsdelivr.net/npm/tree-sitter-wasms@0.1.13/out/tree-sitter-c_sharp.wasm',
};

const TREE_SITTER_QUERIES = {
  rust: '(function_item name: (identifier) @name) @body (struct_item name: (type_identifier) @name) @body (enum_item name: (type_identifier) @name) @body (trait_item name: (type_identifier) @name) @body (impl_item type: (type_identifier) @name) @body',
  go: '(function_declaration name: (identifier) @name) @body (method_declaration name: (field_identifier) @name) @body',
  python: '(function_definition name: (identifier) @name) @body (class_definition name: (identifier) @name) @body',
  javascript: '(function_declaration name: (identifier) @name) @body (class_declaration name: (identifier) @name) @body (method_definition name: (property_identifier) @name) @body',
  typescript: '(function_declaration name: (identifier) @name) @body (class_declaration name: (type_identifier) @name) @body (interface_declaration name: (type_identifier) @name) @body (method_definition name: (property_identifier) @name) @body',
  tsx: '(function_declaration name: (identifier) @name) @body (class_declaration name: (type_identifier) @name) @body (interface_declaration name: (type_identifier) @name) @body (method_definition name: (property_identifier) @name) @body',
  java: '(method_declaration name: (identifier) @name) @body (class_declaration name: (identifier) @name) @body (interface_declaration name: (identifier) @name) @body',
  c_sharp: '(method_declaration name: (identifier) @name) @body (class_declaration name: (identifier) @name) @body (interface_declaration name: (identifier) @name) @body',
  cpp: '(function_definition declarator: (function_declarator declarator: (_) @name)) @body (function_definition declarator: (pointer_declarator declarator: (function_declarator declarator: (_) @name))) @body (function_definition declarator: (pointer_declarator declarator: (pointer_declarator declarator: (function_declarator declarator: (_) @name)))) @body (function_definition declarator: (reference_declarator (function_declarator declarator: (_) @name))) @body (class_specifier name: (type_identifier) @name) @body (struct_specifier name: (type_identifier) @name) @body',
};

let tsParserClassPromise = null;
const LANG_CACHE = new Map();

async function getTreeSitterParserClass() {
  if (!tsParserClassPromise) {
    tsParserClassPromise = (async () => {
      try {
        const jsCode = Buffer.from(TREE_SITTER_JS_B64, 'base64').toString('utf8');
        const mod = { exports: {} };
        const req = createRequire(import.meta.url);
        const loader = new Function('exports', 'require', 'module', '__filename', '__dirname', jsCode);
        loader(mod.exports, req, mod, 'tree-sitter.js', '.');
        const Parser = mod.exports;
        const wasmBytes = Buffer.from(TREE_SITTER_WASM_B64, 'base64');
        await Parser.init({ wasmBinary: wasmBytes });
        return Parser;
      } catch {
        return null;
      }
    })();
  }
  return tsParserClassPromise;
}

async function loadLanguageWasm(langName) {
  if (!langName || !WASM_GRAMMAR_URLS[langName]) return null;
  if (LANG_CACHE.has(langName)) return LANG_CACHE.get(langName);
  try {
    const Parser = await getTreeSitterParserClass();
    if (!Parser) { LANG_CACHE.set(langName, null); return null; }

    const cacheFile = path.join(WASM_PARSER_DIR, \`tree-sitter-\${langName}.wasm\`);
    let wasmBytes = null;
    if (fs.existsSync(cacheFile)) {
      wasmBytes = fs.readFileSync(cacheFile);
    } else if (process.env.CTXSLICE_DISABLE_WASM_FETCH !== '1') {
      const res = await fetch(WASM_GRAMMAR_URLS[langName], { signal: AbortSignal.timeout(5000) });
      if (res.ok) {
        wasmBytes = Buffer.from(await res.arrayBuffer());
        try {
          fs.mkdirSync(WASM_PARSER_DIR, { recursive: true });
          fs.writeFileSync(cacheFile, wasmBytes);
        } catch {}
      }
    }
    if (!wasmBytes) {
      LANG_CACHE.set(langName, null);
      return null;
    }
    const language = await Parser.Language.load(new Uint8Array(wasmBytes));
    LANG_CACHE.set(langName, language);
    return language;
  } catch {
    LANG_CACHE.set(langName, null);
    return null;
  }
}

async function extractBlocksWithTreeSitter(code, ext, fileName) {
  const e = (ext || '').toLowerCase();
  const langName = EXT_TO_TS_LANG[e];
  const querySrc = langName ? TREE_SITTER_QUERIES[langName] : null;
  if (!langName || !querySrc) return null;

  const Parser = await getTreeSitterParserClass();
  const language = await loadLanguageWasm(langName);
  if (!Parser || !language) return null;

  let parser = null;
  let tree = null;
  let query = null;
  try {
    parser = new Parser();
    parser.setLanguage(language);
    tree = parser.parse(code);
    query = language.query(querySrc);
    const matches = query.matches(tree.rootNode);
    if (!matches || matches.length === 0) return null;

    const lines = code.split('\\n');
    const seen = new Set();
    const blocks = [];

    for (const m of matches) {
      const bodyCap = m.captures.find((c) => c.name === 'body');
      const nameCap = m.captures.find((c) => c.name === 'name');
      if (!bodyCap || !nameCap) continue;
      const rawStartLine = bodyCap.node.startPosition.row + 1;
      const endLine = bodyCap.node.endPosition.row + 1;
      const rawName = String(nameCap.node.text || '').trim().replace(/^[*&\s]+/, '');
      if (!rawName) continue;

      const nodeType = bodyCap.node.type || 'function';
      let name = rawName;
      let kind = nodeType.includes('class') ? 'class'
        : nodeType.includes('interface') ? 'interface'
        : nodeType.includes('struct') ? 'struct'
        : nodeType.includes('impl') ? 'impl'
        : nodeType.includes('method') ? 'method'
        : 'function';

      if (langName === 'python' && nodeType === 'function_definition') {
        let p = bodyCap.node.parent;
        while (p) {
          if (p.type === 'class_definition') {
            const clsNameNode = p.childForFieldName ? p.childForFieldName('name') : null;
            const clsName = clsNameNode ? String(clsNameNode.text || '').trim() : '';
            if (clsName) {
              name = \`\${clsName}.\${rawName}\`;
              kind = 'method';
            }
            break;
          }
          p = p.parent;
        }
      } else if ((langName === 'typescript' || langName === 'tsx' || langName === 'javascript') && nodeType === 'method_definition') {
        let p = bodyCap.node.parent;
        while (p) {
          if (p.type === 'class_declaration' || p.type === 'class' || p.type === 'abstract_class_declaration') {
            let clsNameNode = p.childForFieldName ? p.childForFieldName('name') : null;
            if (!clsNameNode && p.namedChildren) {
              clsNameNode = p.namedChildren.find((nc) => nc.type === 'type_identifier' || nc.type === 'identifier') || null;
            }
            const clsName = clsNameNode ? String(clsNameNode.text || '').trim() : '';
            if (clsName) {
              name = \`\${clsName}.\${rawName}\`;
              kind = 'method';
            }
            break;
          }
          p = p.parent;
        }
      }

      let decStartLine = rawStartLine;
      if (langName === 'python') {
        const declIndent = (lines[rawStartLine - 1].match(/^\\s*/) || [''])[0].length;
        let decIdx = rawStartLine - 1;
        while (
          decIdx > 0 &&
          lines[decIdx - 1].trimStart().startsWith('@') &&
          (lines[decIdx - 1].match(/^\\s*/) || [''])[0].length === declIndent
        ) {
          decIdx--;
        }
        decStartLine = decIdx + 1;
      }

      const leading = extractLeadingDoc(lines, decStartLine);
      const startLine = leading.docStartLine;
      let bodyDoc = '';
      if (langName === 'python') {
        const sigEndIdx = findPythonSignatureEndIdx(lines, rawStartLine - 1);
        bodyDoc = extractPythonBodyDocstring(lines, sigEndIdx, endLine - 1);
      }
      const docComment = [leading.doc, bodyDoc].filter(Boolean).join('\\n');

      const key = name + '@' + startLine + '-' + endLine;
      if (seen.has(key)) continue;
      seen.add(key);

      const full = lines.slice(startLine - 1, endLine).join('\\n');
      let skeleton = full;
      if (langName === 'python' && kind === 'class') {
        skeleton = buildPythonClassSkeleton(full, startLine);
      } else if (endLine - rawStartLine >= 3) {
        if (langName === 'python') {
          const sigEndIdx = findPythonSignatureEndIdx(lines, rawStartLine - 1);
          const indentStr = (lines[rawStartLine - 1].match(/^\\s*/) || [''])[0];
          const sigText = lines.slice(startLine - 1, sigEndIdx + 1).join('\\n');
          const foldedLines = Math.max(1, endLine - (sigEndIdx + 1));
          skeleton = foldedLines > 2 ? \`\${sigText}\\n\${indentStr}    # ... \${foldedLines} lines folded\` : full;
        } else {
          const declOffset = lines.slice(startLine - 1, rawStartLine - 1).join('\\n').length;
          const sigIdx = full.indexOf('{', declOffset);
          if (sigIdx !== -1 && kind !== 'interface') {
            skeleton = full.slice(0, sigIdx).trim() + \` { /* ... \${endLine - rawStartLine - 1} lines folded */ }\`;
          }
        }
      }
      blocks.push({ name, kind, startLine, endLine, full, skeleton, docComment, defStrength: 'parsed' });
    }

    // Extract TS/JS class field arrow functions & function expressions inside class_body
    // (covers public_field_definition, property_definition, field_definition)
    if (langName === 'typescript' || langName === 'tsx' || langName === 'javascript') {
      const stack = [tree.rootNode];
      while (stack.length > 0) {
        const cur = stack.pop();
        if (!cur) continue;
        if (cur.type === 'class_body') {
          let enclosingClassName = '';
          const clsParent = cur.parent;
          if (clsParent && (clsParent.type === 'class_declaration' || clsParent.type === 'class' || clsParent.type === 'abstract_class_declaration')) {
            let clsNameNode = clsParent.childForFieldName ? clsParent.childForFieldName('name') : null;
            if (!clsNameNode && clsParent.namedChildren) {
              clsNameNode = clsParent.namedChildren.find((nc) => nc.type === 'type_identifier' || nc.type === 'identifier') || null;
            }
            enclosingClassName = clsNameNode ? String(clsNameNode.text || '').trim() : '';
          }
          const children = cur.namedChildren || [];
          for (const fieldNode of children) {
            if (
              fieldNode.type !== 'public_field_definition' &&
              fieldNode.type !== 'property_definition' &&
              fieldNode.type !== 'field_definition'
            ) {
              continue;
            }
            let valNode = fieldNode.childForFieldName
              ? (fieldNode.childForFieldName('value') || fieldNode.childForFieldName('initializer'))
              : null;
            if (!valNode && fieldNode.namedChildren) {
              valNode = fieldNode.namedChildren.find(
                (nc) =>
                  nc.type === 'arrow_function' ||
                  nc.type === 'function_expression' ||
                  nc.type === 'function' ||
                  nc.type === 'parenthesized_expression',
              ) || null;
            }
            while (valNode && valNode.type === 'parenthesized_expression' && valNode.namedChildCount === 1) {
              valNode = valNode.namedChild(0);
            }
            if (
              !valNode ||
              (valNode.type !== 'arrow_function' &&
                valNode.type !== 'function_expression' &&
                valNode.type !== 'function')
            ) {
              continue;
            }
            const nameNode =
              (fieldNode.childForFieldName
                ? (fieldNode.childForFieldName('name') || fieldNode.childForFieldName('property'))
                : null) ||
              (fieldNode.namedChildren || []).find(
                (nc) =>
                  nc.type === 'property_identifier' ||
                  nc.type === 'private_property_identifier' ||
                  nc.type === 'identifier',
              );
            const rawFieldName = nameNode ? String(nameNode.text || '').trim().replace(/^#/, '') : '';
            if (!rawFieldName) continue;
            const qualifiedFieldName = enclosingClassName ? \`\${enclosingClassName}.\${rawFieldName}\` : rawFieldName;

            const rawStartLine = fieldNode.startPosition.row + 1;
            const endLine = fieldNode.endPosition.row + 1;
            const leading = extractLeadingDoc(lines, rawStartLine);
            const startLine = leading.docStartLine;
            const docComment = leading.doc;
            const key = qualifiedFieldName + '@' + startLine + '-' + endLine;
            if (seen.has(key)) continue;
            seen.add(key);

            const full = lines.slice(startLine - 1, endLine).join('\\n');
            let skeleton = full;
            if (endLine - rawStartLine >= 3) {
              const fnBody = valNode.childForFieldName ? valNode.childForFieldName('body') : null;
              if (fnBody && fnBody.type === 'statement_block') {
                const bodyRow = fnBody.startPosition.row;
                const bodyCol = fnBody.startPosition.column;
                const preLines = lines.slice(startLine - 1, bodyRow + 1);
                if (preLines.length > 0) {
                  preLines[preLines.length - 1] = preLines[preLines.length - 1].slice(0, bodyCol);
                  const sigPrefix = preLines.join('\\n').trim();
                  const foldedLines = Math.max(1, endLine - (bodyRow + 1) - 1);
                  skeleton = sigPrefix + \` { /* ... \${foldedLines} lines folded */ }\`;
                }
              } else {
                const declOffset = lines.slice(startLine - 1, rawStartLine - 1).join('\\n').length;
                const sigIdx = full.indexOf('{', declOffset);
                if (sigIdx !== -1) {
                  skeleton = full.slice(0, sigIdx).trim() + \` { /* ... \${endLine - rawStartLine - 1} lines folded */ }\`;
                }
              }
            }
            blocks.push({ name: qualifiedFieldName, kind: 'method', startLine, endLine, full, skeleton, docComment, defStrength: 'parsed' });
          }
          continue;
        }
        const kids = cur.namedChildren || [];
        for (let k = kids.length - 1; k >= 0; k--) {
          stack.push(kids[k]);
        }
      }
    }

    if (blocks.length === 0) return null;
    blocks.sort((a, b) => a.startLine - b.startLine);
    return blocks;
  } catch {
    return null;
  } finally {
    if (query) try { query.delete(); } catch {}
    if (tree) try { tree.delete(); } catch {}
    if (parser) try { parser.delete(); } catch {}
  }
}

${SHARED_FALLBACK_EXTRACTOR_SOURCE}
${EXTRACT_FILE_HEADER_SOURCE}
${EXTRACT_FOOTER_AND_CONST_SOURCE}

function collectFileOverview(root, scanRoot, excludeMatchers = []) {
  const files = [];
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    let st;
    try { st = fs.statSync(d); } catch { return; }
    if (st.isFile()) {
      if (isAcceptedFile(d.replace(/\\\\/g, '/'))) files.push(d);
      return;
    }
    if (!st.isDirectory()) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (IGNORE_DIRS.has(e.name)) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (isAcceptedFile(full.replace(/\\\\/g, '/'))) files.push(full);
    }
  };
  walk(scanRoot);
  const fileEntries = [];
  for (const f of files) {
    try {
      const relPath = path.relative(root, f).replace(/\\\\/g, '/');
      if (isExcludedByGlobs(relPath, excludeMatchers)) continue;
      const buf = fs.readFileSync(f);
      if (isBinaryBuffer(buf)) continue;
      const lineCount = buf.toString('utf8').replace(/\\r\\n/g, '\\n').split('\\n').length;
      fileEntries.push({ relPath, lineCount });
    } catch {}
  }
  return fileEntries;
}

async function collectProjectBlocks(root, scanRoot, includeRawContent = false, excludeMatchers = [], queryOptions = {}) {
  const files = [];
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    let st;
    try { st = fs.statSync(d); } catch { return; }
    if (st.isFile()) {
      if (isAcceptedFile(d.replace(/\\\\/g, '/'))) files.push(d);
      return;
    }
    if (!st.isDirectory()) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (IGNORE_DIRS.has(e.name)) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (isAcceptedFile(full.replace(/\\\\/g, '/'))) files.push(full);
    }
  };
  walk(scanRoot);

  for (const cachedPath of FILE_CACHE.keys()) {
    if (!fs.existsSync(cachedPath)) {
      FILE_CACHE.delete(cachedPath);
    }
  }

  const allBlocks = [];
  const headerMap = new Map();
  const footerMap = new Map();
  const lineCountMap = new Map();
  const fileEntries = [];
  const rawContentMap = includeRawContent ? new Map() : null;
  let excludedCount = 0;

  const scannedRecords = [];
  for (const f of files) {
    const rel = path.relative(root, f).replace(/\\\\/g, '/');
    if (isExcludedByGlobs(rel, excludeMatchers)) {
      excludedCount++;
      continue;
    }
    let stat;
    try { stat = fs.statSync(f); } catch { continue; }
    const mtime = stat.mtimeMs;
    const cached = FILE_CACHE.get(f);
    let rawText = null;
    let fileLines = 0;
    if (cached && cached.mtime === mtime) {
      fileLines = cached.lineCount || 0;
      try {
        const rawBuf = fs.readFileSync(f);
        if (isBinaryBuffer(rawBuf)) continue;
        rawText = rawBuf.toString('utf8');
      } catch { continue; }
    } else {
      try {
        const rawBuf = fs.readFileSync(f);
        if (isBinaryBuffer(rawBuf)) continue;
        rawText = rawBuf.toString('utf8');
        fileLines = rawText.replace(/\\r\\n/g, '\\n').split('\\n').length;
      } catch { continue; }
    }
    lineCountMap.set(rel, fileLines);
    fileEntries.push({ relPath: rel, lineCount: fileLines });
    if (rawContentMap && rawText !== null) rawContentMap.set(rel, rawText);
    scannedRecords.push({ filePath: f, relPath: rel, mtime, content: rawText, fileLines, cached });
  }

  const rawQuery = String(queryOptions?.query || '').trim();
  const isSingleFile = Boolean(queryOptions?.isSingleFile);
  // Two-stage sorting: score files by lightweight text features
  const astParseLimit = 15;
  const queryTokensForRanking = expandQueryTerms(rawQuery);
  let rankedScoredRecords = [];
  let neighborRecords = [];
  const knownRelSet = new Set(scannedRecords.map((r) => r.relPath));
  const recByRel = new Map(scannedRecords.map((r) => [r.relPath, r]));
  const requestParsedRels = new Set();
  let astParseCount = 0;

  // Stage 1: Prefilter by query + collect neighbors
  if (rawQuery && !isSingleFile && scannedRecords.length > 1) {
    const { candidates } = prefilterRecordsByQuery(scannedRecords, rawQuery);
    const candRelSet = new Set(candidates.map((c) => c.relPath));
    for (const c of candidates) {
      for (const nbRel of resolveDirectNeighborRelPaths(c.relPath, c.content, knownRelSet)) {
        if (!candRelSet.has(nbRel)) {
          candRelSet.add(nbRel);
          const nbRec = recByRel.get(nbRel);
          if (nbRec) neighborRecords.push(nbRec);
        }
      }
    }
    // Stage 2: Lightweight scoring for ranking (no AST)
    rankedScoredRecords = [];
    for (const rec of candidates) rankedScoredRecords.push({ rec, score: 0 });
    for (const rec of neighborRecords) rankedScoredRecords.push({ rec, score: 0 });
    // Sort by scoring: query hit in path > filename > content
    // v0.6.5: pure native-script query (no ASCII identifier tokens) demotes doc/data files so
    // source code wins the AST parse slots within the top 15.
    const pureNativeRank = PURE_NATIVE_SCRIPT_RE.test(rawQuery) && !/[A-Za-z][A-Za-z0-9_$-]{1,}/.test(rawQuery);
    const isDocLikeRelPath = (p) => DOC_EXT_RE.test(p) || HTML_EXT_RE.test(p) || isPureDataOrLockFile(p) || /(^|\\/)(docs?|documentation|wiki|guides?)\\//i.test(p);
    rankedScoredRecords.sort((a, b) => {
      const aPath = a.rec.relPath.toLowerCase(), bPath = b.rec.relPath.toLowerCase();
      const aContent = a.rec.content?.toLowerCase() || '', bContent = b.rec.content?.toLowerCase() || '';
      const aHasQuery = queryTokensForRanking.some(t => aPath.includes(t) || aContent.includes(t)) ? 1 : 0;
      const bHasQuery = queryTokensForRanking.some(t => bPath.includes(t) || bContent.includes(t)) ? 1 : 0;
      const aPriority = aHasQuery * (pureNativeRank && isDocLikeRelPath(a.rec.relPath) ? 0.3 : 1);
      const bPriority = bHasQuery * (pureNativeRank && isDocLikeRelPath(b.rec.relPath) ? 0.3 : 1);
      return bPriority - aPriority || aPath.localeCompare(bPath);
    });
  } else {
    rankedScoredRecords = scoreFilesByLightText(scannedRecords, queryTokensForRanking);
  }

  for (const { rec, score } of rankedScoredRecords) {
    if (requestParsedRels.has(rec.relPath)) continue;
    requestParsedRels.add(rec.relPath);
    // Determine if this file should use AST parsing (only top 15 after scoring)
    const shouldUseAst = astParseCount < astParseLimit;
    const f = rec.filePath;
    const rel = rec.relPath;
    const mtime = rec.mtime;
    const cached = rec.cached;
    const isHtmlExt = HTML_EXT_RE.test(rel);
    const skipHdrFtr = PLAIN_TEXT_CONFIG_EXT_RE.test(rel) || DOC_EXT_RE.test(rel) || isHtmlExt || isPureDataOrLockFile(rel);

    let items;
    let parserMode = 'regex';
    let fileHeader = null;
    let fileFooter = null;
    if (cached && cached.mtime === mtime) {
      items = cached.items;
      parserMode = cached.parserMode || 'regex';
      fileHeader = skipHdrFtr ? null : (cached.header ?? null);
      fileFooter = skipHdrFtr ? null : (cached.footer ?? null);
    } else {
      const raw = rec.content;
      fileHeader = skipHdrFtr ? null : extractFileHeader(raw);
      fileFooter = skipHdrFtr ? null : extractFileFooter(raw);
      const ext = path.extname(f);
      const tsBlocks = skipHdrFtr ? null : (shouldUseAst ? await extractBlocksWithTreeSitter(raw, ext, rel) : extractBlocks(raw, ext, rel));
      if (tsBlocks && tsBlocks.length > 0) {
        const extraConsts = extractTopLevelConstants(raw, ext, tsBlocks).map((c) => ({ ...c, defStrength: 'parsed' }));
        items = extraConsts.length > 0 ? [...tsBlocks, ...extraConsts].sort((a, b) => a.startLine - b.startLine) : tsBlocks;
        parserMode = 'tree-sitter-wasm';
        astParseCount++;
      } else {
        items = extractBlocks(raw, ext, rel);
        parserMode = PLAIN_TEXT_CONFIG_EXT_RE.test(rel)
          ? 'plain-text-config'
          : DOC_EXT_RE.test(rel)
            ? 'markdown-doc'
            : isHtmlExt
              ? 'html-script-slicer'
              : 'state-machine-regex';
      }
      FILE_CACHE.set(f, { mtime, parserMode, items, header: fileHeader, footer: fileFooter, lineCount: rec.fileLines });
    }
    if (fileHeader) headerMap.set(rel, fileHeader);
    if (fileFooter) footerMap.set(rel, fileFooter);

    for (const b of items) {
      allBlocks.push({
        ...b,
        filePath: rel,
        rel,
        parserMode: b.parserMode || parserMode,
        defStrength: b.defStrength || (b.kind !== 'module' && !String(b.name || '').startsWith('<') ? 'parsed' : undefined),
        lineCount: Math.max(1, b.endLine - b.startLine + 1),
        rawTk: estimateTokens(b.full),
        skelTk: estimateTokens(b.skeleton)
      });
    }
  }
  return { blocks: allBlocks, headerMap, footerMap, lineCountMap, fileEntries, rawContentMap, excludedCount };
}

function resolveScanRoot(projectPath, subPath) {
  if (!projectPath || typeof projectPath !== 'string' || !projectPath.trim()) {
    throw new Error('projectPath is required');
  }
  const rawProject = path.resolve(projectPath);
  if (!fs.existsSync(rawProject)) throw new Error(\`projectPath not found: \${rawProject}\`);
  let projStat;
  try {
    projStat = fs.statSync(rawProject);
  } catch {
    throw new Error(\`Cannot stat projectPath: \${rawProject}\`);
  }

  if (projStat.isFile()) {
    if (subPath && typeof subPath === 'string' && subPath.trim()) {
      const cleanSub = subPath.trim().replace(/\\\\/g, '/');
      if (cleanSub !== path.basename(rawProject) && cleanSub !== '.') {
        throw new Error(\`subPath '\${subPath}' cannot be used when projectPath is already a file: \${rawProject}\`);
      }
    }
    return { root: path.dirname(rawProject), scanRoot: rawProject, isSingleFile: true };
  }

  if (!subPath || typeof subPath !== 'string' || !subPath.trim()) {
    return { root: rawProject, scanRoot: rawProject, isSingleFile: false };
  }
  const scanRoot = path.resolve(rawProject, subPath);
  const rel = path.relative(rawProject, scanRoot);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(\`Security Error: subPath '\${subPath}' escapes projectPath sandbox\`);
  }
  if (!fs.existsSync(scanRoot)) {
    throw new Error(\`subPath not found: \${scanRoot}\`);
  }
  let scanStat;
  try {
    scanStat = fs.statSync(scanRoot);
  } catch {
    throw new Error(\`Cannot stat subPath: \${scanRoot}\`);
  }
  return { root: rawProject, scanRoot, isSingleFile: scanStat.isFile() };
}

async function expandSkeletonCluster(symbols, projectPath, budget = DEFAULT_MCP_BUDGET, subPath, exclude) {
  try {
    const effectiveBudget = (typeof budget === 'number' && Number.isFinite(budget) && budget > 0) ? budget : DEFAULT_MCP_BUDGET;
    const { root, scanRoot } = resolveScanRoot(projectPath, subPath);
    const excludeList = normalizeExcludeList(exclude);
    const excludeMatchers = compileExcludeMatchers(excludeList);
    const excludedAttr = formatExcludedAttr(excludeList);
    const wantedRaw = (symbols || []).map((s) => String(s || '').trim()).filter(Boolean);
    const wantedLower = wantedRaw.map((s) => s.toLowerCase());
    const { blocks, headerMap, footerMap, lineCountMap } = await collectProjectBlocks(root, scanRoot, false, excludeMatchers, {
      query: wantedRaw.join(' '),
      isSingleFile: false
    });

    const tier1Matches = [];
    const tier2Matches = [];
    const tier3Matches = [];
    for (const b of blocks) {
      const isDef = isStructuralDefBlock(b);
      const bNames = isDef ? extractBlockSymbolNames(b) : [];
      const bNamesLower = bNames.map((n) => n.toLowerCase());
      const bNameLower = String(b.name || '').toLowerCase();
      const bRelLower = String(b.rel || '').toLowerCase();
      const role = classifyFileRole(b.rel);
      const rolePri = role === 'source' ? 0 : role === 'test' ? 1 : 2;
      const strength = b.defStrength === 'fenced' ? 'fenced' : 'parsed';

      if (isDef) {
        const bNameRaw = String(b.name || '').trim();
        const matchesWanted = (w, candidates, fullCand) => {
          if (candidates.includes(w)) return true;
          if (!w.includes('.') && candidates.some((bn) => bn.endsWith('.' + w) || bn.endsWith('::' + w))) return true;
          if (w.includes('.')) {
            const dotIdx = w.lastIndexOf('.');
            const wPrefix = w.slice(0, dotIdx);
            const wLeaf = w.slice(dotIdx + 1);
            if (wLeaf && candidates.includes(wLeaf) && (!fullCand.includes('.') || fullCand.startsWith(wPrefix + '.'))) {
              return true;
            }
          }
          return false;
        };
        const exactTokens = wantedLower.filter((w) => matchesWanted(w, bNamesLower, bNameLower));
        const exactCaseHit = wantedRaw.some((w) => matchesWanted(w, bNames, bNameRaw));
        if (exactTokens.length > 0) {
          const fullDottedHit = wantedLower.some((w) => bNamesLower.includes(w));
          tier1Matches.push({ b, exactCase: exactCaseHit, fullDottedHit, rolePri, strength, matchedTokens: exactTokens });
          continue;
        }
        const subTokens = wantedLower.filter((w) => {
          const wLeaf = w.includes('.') ? w.split('.').pop() : w;
          const wPrefix = w.includes('.') ? w.slice(0, w.lastIndexOf('.')) : '';
          return bNamesLower.some(
            (bn) => bn.includes(w) || (wLeaf && bn.includes(wLeaf) && (!bNameLower.includes('.') || bNameLower.startsWith(wPrefix + '.'))),
          );
        });
        if (subTokens.length > 0) {
          tier2Matches.push({ b, exactCase: false, fullDottedHit: false, rolePri, strength, matchedTokens: subTokens });
          continue;
        }
      }
      const fallbackTokens = wantedLower.filter((w) => bNameLower.includes(w) || bRelLower.includes(w));
      if (fallbackTokens.length > 0) {
        tier3Matches.push({ b, exactCase: false, fullDottedHit: false, rolePri, strength: 'fenced', matchedTokens: fallbackTokens });
      }
    }

    const rawPool = tier1Matches.length > 0 ? tier1Matches : (tier2Matches.length > 0 ? tier2Matches : tier3Matches);
    const parsedMatchedTokens = new Set();
    const sourceRoleMatchedTokens = new Set();
    for (const m of rawPool) {
      if (m.strength === 'parsed') {
        for (const tok of m.matchedTokens) {
          parsedMatchedTokens.add(tok);
          if (m.rolePri === 0) sourceRoleMatchedTokens.add(tok);
        }
      }
    }

    const rawActivePool = [];
    const demotedFencedEntries = [];
    for (const m of rawPool) {
      if (m.strength === 'fenced' && m.matchedTokens.every((tok) => parsedMatchedTokens.has(tok))) {
        demotedFencedEntries.push(m);
        continue;
      }
      if (m.strength === 'parsed' && m.rolePri !== 0 && m.matchedTokens.every((tok) => sourceRoleMatchedTokens.has(tok))) {
        continue;
      }
      const k = String(m.b.kind || '').toLowerCase();
      const kindPri =
        (k === 'struct' || k === 'class' || k === 'enum' || k === 'trait' || k === 'interface' || k === 'type' || k === 'function' || k === 'method')
          ? 0
          : (k === 'const' || k === 'impl')
            ? 1
            : 2;
      const bShortLower = String(m.b.name || '').toLowerCase().split(/[.:]/).pop() || '';
      const exactPrimaryName = wantedLower.includes(String(m.b.name || '').toLowerCase()) || wantedLower.includes(bShortLower) ? 0 : 1;
      rawActivePool.push({ ...m, kindPri, exactPrimaryName });
    }

    rawActivePool.sort((a, b) =>
      (a.strength === b.strength ? 0 : a.strength === 'parsed' ? -1 : 1) ||
      (a.fullDottedHit === b.fullDottedHit ? 0 : a.fullDottedHit ? -1 : 1) ||
      (a.exactCase === b.exactCase ? 0 : a.exactCase ? -1 : 1) ||
      (a.exactPrimaryName - b.exactPrimaryName) ||
      (a.kindPri - b.kindPri) ||
      a.rolePri - b.rolePri ||
      a.b.startLine - b.b.startLine
    );

    const activePool = [];
    const seenLocationKeys = new Set();
    for (const entry of rawActivePool) {
      const locKey = entry.b.rel + ':' + entry.b.startLine;
      if (seenLocationKeys.has(locKey)) continue;
      seenLocationKeys.add(locKey);
      activePool.push(entry);
    }

    const safeBudget = Math.max(0, Math.floor(effectiveBudget * 0.98));
    const FILE_WRAPPER_RESERVE = 20;
    const BLOCK_WRAPPER_RESERVE = 18;
    let used = 95;
    let approxChars = 420;
    const expandedFiles = [];
    const expandedFilesSet = new Set();
    const expandedByFile = new Map();
    const fullStart1EndLine = new Map();
    const coveredRangesByFile = new Map();
    let expandedCount = 0;
    let truncatedByBudget = false;
    for (const entry of activePool) {
      const b = entry.b;
      const isDataOrLock = isPureDataOrLockFile(b.rel);
      let blockText = b.full;
      let blockTk = b.rawTk;
      let blockRanges = [[b.startLine, b.endLine]];
      if (isDataOrLock && (b.lineCount > 100 || b.rawTk > 500)) {
        const winData = sliceDataFileWindow(blockText, wantedRaw, 4, 320, 3);
        blockText = winData.windowedCode;
        blockTk = winData.tokens;
        blockRanges = winData.ranges;
      }
      const openCost = expandedFilesSet.has(b.rel) ? 0 : FILE_WRAPPER_RESERVE;
      if (expandedCount === 0 && !isDataOrLock && (used + blockTk + BLOCK_WRAPPER_RESERVE + openCost > safeBudget || approxChars + blockText.length + 350 > MAX_INLINE_CHARS)) {
        const capByBudget = Math.max(60, safeBudget - used - BLOCK_WRAPPER_RESERVE - openCost);
        const capByChars = Math.max(60, Math.floor((MAX_INLINE_CHARS - approxChars - 500) / 3.5));
        const capTk = Math.min(capByBudget, capByChars);
        const winFallback = sliceFocalWindow(blockText, b.startLine, wantedRaw, capTk);
        blockText = winFallback.windowedCode;
        blockTk = winFallback.tokens;
        blockRanges = winFallback.ranges;
      }
      const blockCost = blockTk + BLOCK_WRAPPER_RESERVE + openCost;
      if (used + blockCost <= safeBudget && approxChars + blockText.length + 280 <= MAX_INLINE_CHARS) {
        used += blockCost;
        approxChars += blockText.length + 140;
        expandedCount++;
        if (!expandedFilesSet.has(b.rel)) {
          expandedFilesSet.add(b.rel);
          expandedFiles.push(b.rel);
        }
        if (!expandedByFile.has(b.rel)) expandedByFile.set(b.rel, []);
        expandedByFile.get(b.rel).push({ ...b, full: blockText, ranges: blockRanges });
        if (!coveredRangesByFile.has(b.rel)) coveredRangesByFile.set(b.rel, []);
        coveredRangesByFile.get(b.rel).push(...blockRanges);
        if (b.startLine === 1) {
          fullStart1EndLine.set(b.rel, Math.max(fullStart1EndLine.get(b.rel) || 0, b.endLine));
        }
      } else {
        truncatedByBudget = true;
      }
    }

    const demotedByFile = new Map();
    for (const dm of demotedFencedEntries) {
      const rel = dm.b.rel;
      if (!demotedByFile.has(rel)) demotedByFile.set(rel, []);
      demotedByFile.get(rel).push(dm.b);
    }

    const renderFiles = [];
    for (const rel of expandedFiles) {
      const skipHF = PLAIN_TEXT_CONFIG_EXT_RE.test(rel) || DOC_EXT_RE.test(rel) || HTML_EXT_RE.test(rel) || isPureDataOrLockFile(rel);
      const hdr = !skipHF ? headerMap.get(rel) : null;
      const hdrTk = hdr ? (estimateTokens(hdr.header) + 12) : 0;
      const showHdr = Boolean(
        hdr &&
        (fullStart1EndLine.get(rel) || 0) < hdr.endLine &&
        used + hdrTk <= safeBudget &&
        approxChars + hdr.header.length + 260 <= MAX_INLINE_CHARS
      );
      if (showHdr) {
        used += hdrTk;
        approxChars += hdr.header.length + 50;
      }
      const hdrEnd = showHdr ? hdr.endLine : 0;
      const ftr = !skipHF ? footerMap.get(rel) : null;
      const ranges = coveredRangesByFile.get(rel) || [];
      const totalLines = lineCountMap.get(rel) || 0;
      const wholeFileCovered = ranges.some(([s, e]) => s <= 1 && e >= totalLines);
      const uncoveredFooter = (!wholeFileCovered && ftr)
        ? ftr.chunks.filter((c) => c.startLine > hdrEnd && !ranges.some(([s, e]) => c.startLine >= s && c.endLine <= e))
        : [];
      const ftrText = uncoveredFooter.length > 0 ? uncoveredFooter.map((c) => c.text).join('\\n') : '';
      const ftrTk = ftrText ? (estimateTokens(ftrText) + 14) : 0;
      const showFtr = Boolean(
        uncoveredFooter.length > 0 &&
        used + ftrTk <= safeBudget &&
        approxChars + ftrText.length + 220 <= MAX_INLINE_CHARS
      );
      if (showFtr) {
        used += ftrTk;
        approxChars += ftrText.length + 50;
      }
      const items = (expandedByFile.get(rel) || []).slice().sort((a, b) => a.startLine - b.startLine);
      const fileDemoted = demotedByFile.get(rel) || [];
      renderFiles.push({
        rel,
        totalLines,
        hdr: showHdr ? hdr : null,
        items,
        fileDemoted,
        ftr: showFtr ? { startLine: uncoveredFooter[0].startLine, endLine: uncoveredFooter[uncoveredFooter.length - 1].endLine, text: ftrText, chunks: uncoveredFooter } : null
      });
    }

    for (const [rel, demotedBlocks] of demotedByFile.entries()) {
      if (expandedFilesSet.has(rel)) continue;
      const totalLines = lineCountMap.get(rel) || 0;
      renderFiles.push({ rel, totalLines, hdr: null, items: [], fileDemoted: demotedBlocks, ftr: null, stubOnly: true });
    }

    let includeExpansionNote = true;
    const renderExpandPacket = () => {
      const sections = [];
      let curExpanded = 0;
      for (const rf of renderFiles) {
        if (rf.stubOnly) {
          sections.push(\`  <file path="\${escapeXmlAttr(rf.rel)}" total_lines="\${rf.totalLines}" shown_lines="1-1">\`);
          for (const db of rf.fileDemoted) {
            sections.push(\`    <stub path="\${escapeXmlAttr(rf.rel)}" symbol="\${escapeXmlAttr(db.name)}" lines="\${db.startLine}-\${db.endLine}" def_strength="fenced" note="weak definition (fenced code in doc)"/>\`);
          }
          sections.push('  </file>');
          continue;
        }
        if (!rf.hdr && !rf.ftr && rf.items.length === 0 && rf.fileDemoted.length === 0) continue;
        const shownRanges = [];
        if (rf.hdr) shownRanges.push([1, rf.hdr.endLine]);
        for (const it of rf.items) {
          shownRanges.push(...(it.ranges || [[it.startLine, it.endLine]]));
          curExpanded++;
        }
        if (rf.ftr) {
          for (const c of rf.ftr.chunks) shownRanges.push([c.startLine, c.endLine]);
        }
        sections.push(\`  <file path="\${escapeXmlAttr(rf.rel)}" total_lines="\${rf.totalLines}" shown_lines="\${formatShownLines(shownRanges)}">\`);
        if (rf.hdr) {
          sections.push(\`    <file_header lines="1-\${rf.hdr.endLine}">\`);
          sections.push(rf.hdr.header);
          sections.push('    </file_header>');
        }
        for (const it of rf.items) {
          const defStrengthAttr = isStructuralDefBlock(it)
            ? \` def_strength="\${it.defStrength === 'fenced' ? 'fenced' : 'parsed'}"\`
            : '';
          const linesStr = it.ranges ? formatShownLines(it.ranges) : \`\${it.startLine}-\${it.endLine}\`;
          sections.push(\`    <focal symbol="\${escapeXmlAttr(it.name)}" lines="\${linesStr}"\${defStrengthAttr} source="expand_skeleton_cluster">\`);
          sections.push(it.full);
          sections.push('    </focal>');
        }
        for (const db of rf.fileDemoted) {
          sections.push(\`    <stub path="\${escapeXmlAttr(rf.rel)}" symbol="\${escapeXmlAttr(db.name)}" lines="\${db.startLine}-\${db.endLine}" def_strength="fenced" note="weak definition (fenced code in doc)"/>\`);
        }
        if (rf.ftr) {
          sections.push(\`    <file_footer lines="\${rf.ftr.startLine}-\${rf.ftr.endLine}">\`);
          sections.push(rf.ftr.text);
          sections.push('    </file_footer>');
        }
        sections.push('  </file>');
      }
      if (curExpanded === 0) {
        sections.unshift(\`  <note>No additional unexpanded matches found for [\${escapeXmlText(wantedRaw.join(', '))}]. Do NOT repeat this expand_skeleton_cluster call; proceed with the symbols already provided.</note>\`);
      } else if (includeExpansionNote && truncatedByBudget) {
        sections.push(\`  <note>Partial expansion: returned \${curExpanded} highest-priority definitions within budget (\${effectiveBudget} tk). Remaining lower-priority matches were omitted; do not repeat this expand call.</note>\`);
      } else if (includeExpansionNote) {
        sections.push(\`  <note>Expanded all \${curExpanded} matching definitions. Do not repeat expand_skeleton_cluster for these symbols.</note>\`);
      }
      return \`<skeleton_expansion version="${SCRIPT_VERSION}" root="\${escapeXmlAttr(root)}" subPath="\${escapeXmlAttr(subPath || '')}"\${excludedAttr} expanded="\${curExpanded}" used="0">\\n\${sections.join('\\n')}\\n</skeleton_expansion>\`;
    };

    let draftXml = renderExpandPacket();
    let finalUsed = estimateTokens(draftXml);
    let guard = 0;
    while (((effectiveBudget > 0 && finalUsed > effectiveBudget) || draftXml.length > MAX_INLINE_CHARS) && guard < 80) {
      guard++;
      let trimmed = false;
      if (includeExpansionNote && expandedCount > 0) {
        includeExpansionNote = false;
        trimmed = true;
      }
      if (!trimmed) {
        for (let fi = renderFiles.length - 1; fi >= 0 && !trimmed; fi--) {
          if (renderFiles[fi].ftr) { renderFiles[fi].ftr = null; trimmed = true; }
        }
      }
      if (!trimmed) {
        for (let fi = renderFiles.length - 1; fi >= 0 && !trimmed; fi--) {
          if (renderFiles[fi].hdr) { renderFiles[fi].hdr = null; trimmed = true; }
        }
      }
      if (!trimmed) {
        for (let fi = renderFiles.length - 1; fi >= 0 && !trimmed; fi--) {
          if (renderFiles[fi].items.length > 1) { renderFiles[fi].items.pop(); trimmed = true; }
        }
      }
      if (!trimmed) {
        for (let fi = renderFiles.length - 1; fi >= 0 && !trimmed; fi--) {
          if (renderFiles[fi].items.length === 1) {
            const it = renderFiles[fi].items[0];
            const curTk = estimateTokens(it.full);
            if (curTk > 60) {
              const targetTk = Math.max(48, curTk - Math.max(0, finalUsed - effectiveBudget) - 48);
              if (targetTk < curTk) {
                const folded = sliceFocalWindow(it.full, (it.ranges && it.ranges[0] ? it.ranges[0][0] : it.startLine), wantedRaw, targetTk);
                if (folded.tokens < curTk) {
                  it.full = folded.windowedCode;
                  it.ranges = folded.ranges;
                  trimmed = true;
                }
              }
            }
          }
        }
      }
      if (!trimmed && renderFiles.length > 1) {
        renderFiles.pop();
        trimmed = true;
      }
      if (!trimmed) break;
      draftXml = renderExpandPacket();
      finalUsed = estimateTokens(draftXml);
    }
    return draftXml.replace(' used="0">', \` used="\${finalUsed}">\`);
  } catch (err) {
    return \`Error: \${err.message}\`;
  }
}

async function sliceProject(query, projectPath, budget = DEFAULT_MCP_BUDGET, autoExpand = true, subPath, exclude, timeout = 25000) {
  try {
    const effectiveBudget = (typeof budget === 'number' && Number.isFinite(budget) && budget > 0) ? budget : DEFAULT_MCP_BUDGET;
    const { root, scanRoot, isSingleFile } = resolveScanRoot(projectPath, subPath);
    const rawQuery = String(query ?? '');
    const subPathTag = subPath ? \` subPath="\${escapeXmlAttr(subPath)}"\` : '';
    const excludeList = normalizeExcludeList(exclude);
    const excludeMatchers = compileExcludeMatchers(excludeList);

    // State A: Empty query on directory -> return repository file tree overview (~1K-2K tokens)
    if (!rawQuery.trim() && !isSingleFile) {
      const fileEntries = collectFileOverview(root, scanRoot, excludeMatchers);
      return assembleContextSliceXml({
        blocks: [],
        fileEntries,
        fileLineCounts: new Map(),
        fileHeaders: new Map(),
        fileFooters: new Map(),
        rawQuery,
        terms: [],
        budget: effectiveBudget,
        maxHops: ${maxHops},
        autoExpand,
        rootAttr: root,
        version: '${SCRIPT_VERSION}',
        subPathTag,
        includeParserAttr: true,
        isSingleFile: false,
        excludeList,
        maxInlineChars: MAX_INLINE_CHARS,
        controlWords: CONTROL_WORDS,
        maskFn: maskCommentsAndStrings
      });
    }

    const terms = expandQueryTerms(rawQuery);
    const { blocks, headerMap, footerMap, lineCountMap, fileEntries, rawContentMap, excludedCount } = await collectProjectBlocks(root, scanRoot, isSingleFile, excludeMatchers, {
      query: rawQuery,
      isSingleFile
    });
    if (isSingleFile && fileEntries.length === 0) {
      return excludedCount > 0
        ? \`Error: Target file excluded by exclude rules: \${scanRoot}\`
        : \`Error: Target file is binary, a secret (.env/.pem/.key), or a skipped lockfile/minified asset: \${scanRoot}\`;
    }
    const readFileByRel = (rel) => {
      try {
        return fs.readFileSync(path.join(root, rel), 'utf8');
      } catch {
        return null;
      }
    };
    return assembleContextSliceXml({
      blocks,
      fileEntries,
      fileLineCounts: lineCountMap,
      fileHeaders: headerMap,
      fileFooters: footerMap,
      rawQuery,
      terms,
      budget: effectiveBudget,
      maxHops: ${maxHops},
      autoExpand,
      rootAttr: root,
      version: '${SCRIPT_VERSION}',
      subPathTag,
      includeParserAttr: true,
      isSingleFile,
      rawContentByFile: rawContentMap,
      readFileByRel,
      excludeList,
      maxInlineChars: MAX_INLINE_CHARS,
      controlWords: CONTROL_WORDS,
      maskFn: maskCommentsAndStrings
    });
  } catch (err) {
    return \`Error: \${err.message}\`;
  }
}

function formatParameterErrorXml(toolName, missingFields) {
  const missingList = (missingFields || []).filter(Boolean);
  const missingStr = missingList.join(',');
  let hint = '';
  let exampleCall = '';
  if (toolName === 'expand_skeleton_cluster') {
    if (missingList.includes('projectPath') && missingList.includes('symbols')) {
      hint = 'Missing projectPath and symbols. Pass an absolute path and a non-empty symbol array. Do not retry the identical call; fix parameters first.';
    } else if (missingList.includes('projectPath')) {
      hint = 'Missing projectPath. Pass an absolute path to the project directory or file. Do not retry the identical call; fix parameters first.';
    } else {
      hint = 'Missing symbols. Pass a non-empty array of symbol or file names. Do not retry the identical call; fix parameters first.';
    }
    exampleCall = '{"projectPath": "<absolute path>", "symbols": ["<symbol>"]}';
  } else {
    if (missingList.includes('projectPath') && missingList.includes('query')) {
      hint = 'Missing projectPath and query. Pass an absolute path and keywords (or query="" for a file tree). DO NOT OMIT QUERY when analyzing code. Do not retry the identical call; fix parameters first.';
    } else if (missingList.includes('projectPath')) {
      hint = 'Missing projectPath. Pass an absolute path to the project directory or file. Do not retry the identical call; fix parameters first.';
    } else {
      hint = 'Missing query. Pass search keywords, or query="" for a file-tree overview. DO NOT OMIT QUERY when analyzing code. Do not retry the identical call; fix parameters first.';
    }
    exampleCall = '{"projectPath": "<absolute path>", "query": "<keywords or empty string>"}';
  }
  const body = '  <hint>' + hint + '</hint>\\n  <example_call>' + exampleCall + '</example_call>';
  const draft = '<parameter_error tool="' + toolName + '" version="${SCRIPT_VERSION}" missing="' + missingStr + '" used="0">\\n' + body + '\\n</parameter_error>';
  const usedTk = estimateTokens(draft);
  return '<parameter_error tool="' + toolName + '" version="${SCRIPT_VERSION}" missing="' + missingStr + '" used="' + usedTk + '">\\n' + body + '\\n</parameter_error>';
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }
  const send = (result) => {
    if (req.id === undefined || req.id === null) return;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) + '\\n');
  };
  if (req.method === 'initialize') {
    return send({
      protocolVersion: req.params?.protocolVersion || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'ctxslice-thin', version: '${SCRIPT_VERSION}' }
    });
  }
  if (req.method === 'ping') return send({});
  if (req.method === 'tools/list') return send({ tools: [TOOL_DEF, EXPAND_TOOL_DEF] });
  if (req.method === 'tools/call' && req.params?.name === 'get_context_slice') {
    try {
      const rawArgs = (req.params.arguments && typeof req.params.arguments === 'object' && !Array.isArray(req.params.arguments))
        ? req.params.arguments
        : {};
      const hasOwn = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);
      const isAbsent = (obj, k) => !hasOwn(obj, k) || obj[k] === undefined || obj[k] === null;
      const projectPathMissing = isAbsent(rawArgs, 'projectPath') || (typeof rawArgs.projectPath === 'string' && !rawArgs.projectPath.trim());
      const queryMissing = isAbsent(rawArgs, 'query');

      if (projectPathMissing) {
        const missing = queryMissing ? ['projectPath', 'query'] : ['projectPath'];
        const text = formatParameterErrorXml('get_context_slice', missing);
        return send({ isError: true, content: [{ type: 'text', text }] });
      }

      const { query, projectPath, budget, autoExpand, subPath, exclude } = rawArgs;
      if (queryMissing) {
        const targetInfo = resolveScanRoot(projectPath, subPath);
        if (!targetInfo.isSingleFile) {
          const text = formatParameterErrorXml('get_context_slice', ['query']);
          return send({ isError: true, content: [{ type: 'text', text }] });
        }
      }

      const text = await sliceProject(query, projectPath, budget, autoExpand !== false, subPath, exclude);
      return send({ content: [{ type: 'text', text }] });
    } catch (err) {
      return send({ isError: true, content: [{ type: 'text', text: String(err?.message || err) }] });
    }
  }
  if (req.method === 'tools/call' && req.params?.name === 'expand_skeleton_cluster') {
    try {
      const rawArgs = (req.params.arguments && typeof req.params.arguments === 'object' && !Array.isArray(req.params.arguments))
        ? req.params.arguments
        : {};
      const hasOwn = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);
      const isAbsent = (obj, k) => !hasOwn(obj, k) || obj[k] === undefined || obj[k] === null;
      const projectPathMissing = isAbsent(rawArgs, 'projectPath') || (typeof rawArgs.projectPath === 'string' && !rawArgs.projectPath.trim());
      const symbolsMissing = isAbsent(rawArgs, 'symbols') || !Array.isArray(rawArgs.symbols) || rawArgs.symbols.filter((s) => String(s || '').trim()).length === 0;

      if (projectPathMissing || symbolsMissing) {
        const missing = [];
        if (projectPathMissing) missing.push('projectPath');
        if (symbolsMissing) missing.push('symbols');
        const text = formatParameterErrorXml('expand_skeleton_cluster', missing);
        return send({ isError: true, content: [{ type: 'text', text }] });
      }

      const { symbols, projectPath, budget, subPath, exclude } = rawArgs;
      const text = await expandSkeletonCluster(symbols, projectPath, budget, subPath, exclude);
      return send({ content: [{ type: 'text', text }] });
    } catch (err) {
      return send({ isError: true, content: [{ type: 'text', text: String(err?.message || err) }] });
    }
  }
  if (req.id !== undefined && req.id !== null) return send({});
});
`;

  const clientConfig = `{
  "mcpServers": {
    "context-slice": {
      "command": "node",
      "args": ["${mcpPath}"]
    }
  }
}`;

  const opencodeConfig = `{
  "mcp": {
    "context-slice": {
      "type": "local",
      "command": ["node", "${mcpPath}"]
    }
  }
}`;

  const claudeCodeCmd = `claude mcp add --scope user context-slice -- node ${mcpPath}`;

  const hermesYamlConfig = `# ~/.hermes/config.yaml
mcp_servers:
  context_slice:
    command: "node"
    args: ["${mcpPath}"]
    tools:
      include: ["get_context_slice"]`;

  const autoInvokeRule = `When inspecting, debugging, or modifying code in any project folder, ALWAYS call the \`get_context_slice\` MCP tool first (passing \`projectPath\` and \`query\`) BEFORE reading raw files.
- **Natural Language & Multilingual Query Expansion**: ContextSlice performs structural AST and comment matching without internal semantic query expansion. The calling AI Agent should first analyze semantic intent and translate non-English prompts to English, extracting programming keywords (functions, classes, variables, technical terms). Recommended query format: "[Language] + [Intent] + [Keywords]" (e.g. \`"TypeScript user auth login verifyToken"\` or \`"Python data export generate_report"\`). If focal_complete != "true" or results are incomplete, autonomously retry with alternative keyword combinations.`;

  const verifyCommand = `node -v && node -e "const s=require('child_process').spawnSync('node',['${mcpPath}'],{input:'{\\"jsonrpc\\":\\"2.0\\",\\"id\\":1,\\"method\\":\\"tools/list\\"}\\n',encoding:'utf8'});console.log(s.stdout||s.stderr)"`;

  return { serverCode, clientConfig, opencodeConfig, claudeCodeCmd, hermesYamlConfig, autoInvokeRule, verifyCommand };
}

export function generateMcpServerScript(config: Partial<GeneratorConfig> = {}): string {
  return generateThinMcpServer(config).serverCode;
}

