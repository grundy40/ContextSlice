import { getMessages, Locale } from '../i18n';
import { APP_VERSION } from '../version';
import {
  AstSymbolNode,
  CodeFile,
  ComputedNodePlan,
  ContextAssemblyResult,
  McpToolInvocationRecord,
  NodeTier,
  OverrideMode,
  ParsedWorkspace,
  ProtocolComparisonMetrics,
} from '../types/context';
import { buildPythonClassSkeleton, estimateTokens } from './astParser';
import {
  detectHighComplexityClusters,
  invokeSkeletonExpansionMcpTool,
} from './skeletonExpansion';

import { tokenizeCJK2gram, bilingualLookup } from './cjkTokenizer';

/** CJK 字符檢測正則 */
const CJK_REGEX = /[一-鿿぀-ゟ゠-ヿ가-힯]/;

/** 檢測文本是否包含 CJK 字符 */
function containsCJK(text: string): boolean {
  return CJK_REGEX.test(text);
}

const PLAIN_TEXT_CONFIG_EXT_RE = /\.(json|jsonc|json5|yaml|yml|toml|ini|cfg|conf|xml|properties|txt)$/i;
const DOC_EXT_RE = /\.(md|mdx|markdown|rst|adoc|asciidoc)$/i;
const DOC_PATH_RE =
  /(^|\/)(docs?|documentation|wiki|guides?)\/|(^|\/)(README|CHANGELOG|HISTORY|CONTRIBUTING|CHANGES|RELEASES|MIGRATION|UPGRADING|AUTHORS|NOTICE|LICENSE)([^/]*)$/i;
const TEST_PATH_RE =
  /(^|\/)(tests?|__tests__|spec|specs|testing|fixtures?|benchmarks?|examples?|samples?)\/|(\.|_)(test|spec)\.[^/]+$|(^|\/)test_[^/]+\.[^/]+$/i;

type FileRole = 'doc' | 'test' | 'source';

function classifyFileRole(filePath: string): FileRole {
  const norm = filePath.replace(/\\/g, '/');
  if (DOC_EXT_RE.test(norm) || DOC_PATH_RE.test(norm)) return 'doc';
  if (TEST_PATH_RE.test(norm)) return 'test';
  return 'source';
}

function getQueryRoleIntents(query: string): { wantsDocs: boolean; wantsTests: boolean } {
  const q = query.toLowerCase();
  return {
    wantsDocs: /\b(readme|changelog|docs|documentation|markdown|guide)\b|\.md\b|文件|說明/.test(q),
    wantsTests: /\b(tests?|specs?|pytest|unittest|jest|vitest)\b|測試/.test(q),
  };
}

const EN_CONVERSATIONAL_STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am',
  'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'as', 'into', 'about',
  'how', 'why', 'what', 'when', 'where', 'who', 'which', 'whom', 'whose',
  'can', 'could', 'would', 'should', 'will', 'shall', 'may', 'might', 'must',
  'do', 'does', 'did', 'done', 'doing', 'have', 'has', 'had', 'having',
  'please', 'pls', 'help', 'me', 'my', 'we', 'our', 'you', 'your', 'they', 'their',
  'it', 'its', 'this', 'that', 'these', 'those', 'there', 'here',
  'and', 'or', 'but', 'so', 'than', 'too', 'very', 'just', 'only', 'also',
  'fix', 'modify', 'want', 'need', 'tell',
]);

const SYNTAX_NOISE_WORDS = new Set([
  'class', 'def', 'function', 'func', 'fn', 'struct', 'interface', 'type', 'enum',
  'const', 'let', 'var', 'async', 'await', 'import', 'export', 'return',
  'public', 'private', 'protected', 'static',
]);

const ZH_CONVERSATIONAL_STOPWORDS_RE =
  /為什麼|为什么|怎麼樣|怎么样|怎麼|怎么|如何|請幫我|请帮我|幫我|帮我|請問|请问|修改|更改|調整|调整|一下|什麼|什么|這個|这个|那個|那个|哪裡|哪里|[的了嗎呢啊吧著着過把被給跟與及]/g;

const BILINGUAL_KEYWORDS: Array<[RegExp, string[]]> = [
  [/折扣|優惠|折價|coupon|discount/i, ['discount', 'coupon', 'promo', 'applydiscount', 'validatecoupon']],
  [/庫存|存貨|鎖定|競態|inventory|stock|lock/i, ['inventory', 'stock', 'lock', 'acquire', 'release', 'reserve']],
  [/結帳|訂單|購物車|checkout|order/i, ['checkout', 'order', 'cart', 'processorder', 'submitorder']],
  [/付款|金流|刷卡|payment|charge/i, ['payment', 'charge', 'refund', 'gateway', 'stripe']],
  [/稅|金額|價格|定價|tax|price|pricing/i, ['tax', 'price', 'pricing', 'subtotal', 'total', 'calculate']],
  [/認證|登入|權限|token|auth/i, ['auth', 'token', 'session', 'jwt', 'interceptor', 'refresh']],
  [/快取|同步|cache|sync/i, ['cache', 'sync', 'invalidate', 'revalidate', 'workspace']],
  [/驗證|檢查|校驗|valid/i, ['validate', 'verify', 'schema', 'check', 'guard']],
  [/重試|佇列|失敗|retry|queue/i, ['retry', 'queue', 'backoff', 'deadletter', 'recover']],
  [/通知|推播|webhook|audit|log/i, ['webhook', 'notify', 'audit', 'log', 'dispatch']],
  [/匯出|下載|報表|export|csv/i, ['export', 'download', 'serialize', 'report']],
];

function expandQueryTerms(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const tokens = new Set<string>();

  // 1. ASCII 部分（保留版號與連字號識別碼如 0.4.1、v0.4.1、ctxslice-mcp，同時安全濾除自然語言口語停用詞）
  const asciiParts = trimmed.toLowerCase().match(/[a-z0-9_]+(?:[.-][a-z0-9_]+)*/g) ?? [];
  for (const p of asciiParts) {
    if (p.length >= 2 && !EN_CONVERSATIONAL_STOPWORDS.has(p)) {
      tokens.add(p);
      if (/^v\d/.test(p) && p.length >= 3) {
        tokens.add(p.slice(1));
      }
      if (p.includes('.') || p.includes('-')) {
        for (const sub of p.split(/[.-]/)) {
          if (sub.length >= 2 && !EN_CONVERSATIONAL_STOPWORDS.has(sub)) {
            tokens.add(sub);
          }
        }
      }
    }
  }

  // 2. Bilingual 關鍵字映射
  for (const [pattern, synonyms] of BILINGUAL_KEYWORDS) {
    if (pattern.test(trimmed)) {
      for (const s of synonyms) tokens.add(s);
    }
  }

  // 3. CJK 2-gram 分詞（先濾除自然語言口語停用詞，保留技術關鍵字）
  if (containsCJK(trimmed)) {
    const cleanedCjk = trimmed.replace(ZH_CONVERSATIONAL_STOPWORDS_RE, ' ');
    if (containsCJK(cleanedCjk)) {
      const cjkTerms = tokenizeCJK2gram(cleanedCjk);
      cjkTerms.forEach((term) => tokens.add(term));
    }
  }

  // 4. 雙語查詢擴展
  const allTerms = Array.from(tokens);
  for (const term of allTerms) {
    const bilingual = bilingualLookup(term);
    bilingual.forEach((t) => tokens.add(t));
  }

  // 5. Filter pure syntax keywords (class, def, function...) whenever non-syntax identifiers exist
  const collected = Array.from(tokens);
  const nonSyntax = collected.filter((t) => !SYNTAX_NOISE_WORDS.has(t));
  return nonSyntax.length > 0 ? nonSyntax : collected;
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function mergeLineRanges(ranges: Array<[number, number]>): Array<[number, number]> {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const [rawS, rawE] of sorted) {
    const s = Math.max(1, rawS);
    const e = Math.max(s, rawE);
    if (merged.length === 0) {
      merged.push([s, e]);
    } else {
      const prev = merged[merged.length - 1];
      if (s <= prev[1] + 1) {
        prev[1] = Math.max(prev[1], e);
      } else {
        merged.push([s, e]);
      }
    }
  }
  return merged;
}

function formatShownLines(ranges: Array<[number, number]>): string {
  const merged = mergeLineRanges(ranges);
  if (merged.length === 0) return 'none';
  if (merged.length > 15) {
    return `${merged[0][0]}-${merged[merged.length - 1][1]} (sampled, ${merged.length} ranges)`;
  }
  return merged.map(([s, e]) => (s === e ? String(s) : `${s}-${e}`)).join(', ');
}

interface ConfigWindowSlice {
  windowedCode: string;
  ranges: Array<[number, number]>;
  tokens: number;
}

function slicePlainTextConfigWindow(
  content: string,
  queryTerms: string[],
): ConfigWindowSlice | null {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  if (lines.length <= 200) return null;

  const matchedLines: number[] = [];
  if (queryTerms.length > 0) {
    for (let i = 0; i < lines.length; i++) {
      const lower = lines[i].toLowerCase();
      if (queryTerms.some((t) => lower.includes(t))) {
        matchedLines.push(i + 1);
      }
    }
  }

  const rawRanges: Array<[number, number]> =
    matchedLines.length > 0
      ? matchedLines.map((ln) => [Math.max(1, ln - 40), Math.min(lines.length, ln + 40)])
      : [[1, Math.min(lines.length, 81)]];

  const merged = mergeLineRanges(rawRanges);
  const parts: string[] = [];
  for (let idx = 0; idx < merged.length; idx++) {
    const [s, e] = merged[idx];
    if (idx > 0) {
      const prevEnd = merged[idx - 1][1];
      parts.push(`// ... lines ${prevEnd + 1}-${s - 1} omitted ...`);
    }
    parts.push(lines.slice(s - 1, e).join('\n'));
  }

  const windowedCode = parts.join('\n');
  return {
    windowedCode,
    ranges: merged,
    tokens: estimateTokens(windowedCode),
  };
}

function buildRepositoryFileTree(files: CodeFile[], maxTokens = 1800): string[] {
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  const out: string[] = [];
  let usedTokens = 0;
  let omittedCount = 0;

  for (const f of sorted) {
    const line = `    ${f.path} (${f.lineCount} lines)`;
    const tk = estimateTokens(line);
    if (usedTokens + tk > maxTokens && out.length > 0) {
      omittedCount++;
      continue;
    }
    usedTokens += tk;
    out.push(line);
  }

  if (omittedCount > 0) {
    out.push(`    ... (${omittedCount} more files omitted to keep overview within ~1.8K tokens)`);
  }
  return out;
}

function sliceDocWindow(
  content: string,
  queryTerms: string[],
  radius = 16,
  maxTokens = 480,
  maxWindows = 2,
): ConfigWindowSlice {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  if (lines.length <= 45) {
    return {
      windowedCode: content,
      ranges: [[1, Math.max(1, lines.length)]],
      tokens: estimateTokens(content),
    };
  }

  const matchedLines: number[] = [];
  if (queryTerms.length > 0) {
    for (let i = 0; i < lines.length; i++) {
      const lower = lines[i].toLowerCase();
      if (queryTerms.some((t) => lower.includes(t))) {
        matchedLines.push(i + 1);
        if (matchedLines.length >= Math.max(3, maxWindows)) break;
      }
    }
  }

  const rawRanges: Array<[number, number]> =
    matchedLines.length > 0
      ? matchedLines.slice(0, Math.max(1, maxWindows)).map((ln) => [Math.max(1, ln - radius), Math.min(lines.length, ln + radius)])
      : [[1, Math.min(lines.length, 24)]];

  const merged = mergeLineRanges(rawRanges);
  const parts: string[] = [];
  const usedRanges: Array<[number, number]> = [];
  let accTokens = 0;

  for (let idx = 0; idx < merged.length; idx++) {
    const [s, e] = merged[idx];
    const sliceLines: string[] = [];
    let endWritten = s - 1;
    for (let ln = s; ln <= e; ln++) {
      const candidate = lines[ln - 1];
      const tk = estimateTokens(candidate);
      if (accTokens + tk > maxTokens && sliceLines.length > 0) break;
      sliceLines.push(candidate);
      accTokens += tk;
      endWritten = ln;
    }
    if (sliceLines.length === 0) break;
    if (idx > 0 && usedRanges.length > 0) {
      const prevEnd = usedRanges[usedRanges.length - 1][1];
      if (s > prevEnd + 1) parts.push(`<!-- ... lines ${prevEnd + 1}-${s - 1} omitted ... -->`);
    }
    parts.push(sliceLines.join('\n'));
    usedRanges.push([s, endWritten]);
    if (accTokens >= maxTokens) break;
  }

  if (usedRanges.length > 0 && usedRanges[usedRanges.length - 1][1] < lines.length) {
    parts.push(`<!-- ... ${lines.length - usedRanges[usedRanges.length - 1][1]} remaining doc lines omitted ... -->`);
  }

  const windowedCode = parts.join('\n');
  return {
    windowedCode,
    ranges: usedRanges.length > 0 ? usedRanges : [[1, Math.min(lines.length, 20)]],
    tokens: estimateTokens(windowedCode),
  };
}

function countNodeMatchedTerms(node: AstSymbolNode, queryTerms: string[]): number {
  if (queryTerms.length === 0) return 0;
  const haystackName = node.name.toLowerCase();
  const shortName = haystackName.includes('.') ? haystackName.split('.').pop()! : haystackName;
  const haystackPath = node.filePath.toLowerCase();
  const haystackDoc = node.docComment.toLowerCase();
  const haystackBody = node.fullCode.toLowerCase();
  let matched = 0;
  for (const term of queryTerms) {
    if (
      haystackName.includes(term) ||
      shortName.includes(term) ||
      haystackPath.includes(term) ||
      haystackDoc.includes(term) ||
      haystackBody.includes(term)
    ) {
      matched++;
    }
  }
  return matched;
}

function normalizeExcludeList(excludeInput?: string[] | string): string[] {
  if (!excludeInput) return [];
  const rawArr = Array.isArray(excludeInput) ? excludeInput : String(excludeInput).split(',');
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of rawArr) {
    const cleaned = String(item || '').trim().replace(/\\/g, '/');
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

function escapeSingleQuotedXmlAttr(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/'/g, '&apos;');
}

function formatExcludedAttr(excludeList: string[]): string {
  if (!excludeList || excludeList.length === 0) return '';
  return ` excluded='${escapeSingleQuotedXmlAttr(JSON.stringify(excludeList))}'`;
}

function compileExcludeMatchers(excludeList: string[]): RegExp[] {
  const matchers: RegExp[] = [];
  for (const rawPat of excludeList) {
    let pat = rawPat.replace(/^\.\/+/, '').replace(/^\/+/, '');
    if (!pat) continue;
    if (pat.endsWith('/')) pat = `${pat}**`;
    const hasSlash = pat.includes('/');
    const hasGlob = /[*?]/.test(pat);
    let regexStr = '';
    for (let i = 0; i < pat.length; i++) {
      const ch = pat[i];
      if (ch === '*') {
        if (pat[i + 1] === '*') {
          if (pat[i + 2] === '/') {
            regexStr += '(?:.*/)?';
            i += 2;
          } else {
            regexStr += '.*';
            i += 1;
          }
        } else {
          regexStr += '[^/]*';
        }
      } else if (ch === '?') {
        regexStr += '[^/]';
      } else {
        regexStr += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }
    }
    const finalRe = hasSlash
      ? new RegExp(`^${regexStr}$`, 'i')
      : hasGlob
        ? new RegExp(`(?:^|/)${regexStr}$`, 'i')
        : new RegExp(`(?:^|/)${regexStr}(?:/.*)?$`, 'i');
    matchers.push(finalRe);
  }
  return matchers;
}

function isExcludedByGlobs(relPath: string, matchers: RegExp[]): boolean {
  if (!matchers.length) return false;
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
  return Boolean(norm) && matchers.some((re) => re.test(norm));
}

function isStructuralDefNode(n: AstSymbolNode): boolean {
  if (!n || !n.name) return false;
  if (n.kind === 'module') return false;
  if (n.name.startsWith('<')) return false;
  return true;
}

function extractNodeSymbolNames(n: AstSymbolNode): string[] {
  if (!isStructuralDefNode(n)) return [];
  const raw = n.name.trim();
  if (!raw) return [];
  const out: string[] = [];
  if (n.kind === 'const' && raw.includes(',')) {
    for (const part of raw.split(',')) {
      const tp = part.trim();
      if (tp) out.push(tp);
    }
    return out;
  }
  out.push(raw);
  if (raw.includes('.')) {
    const leaf = raw.split('.').pop();
    if (leaf) out.push(leaf);
  }
  return out;
}

interface WebSymbolDefEntry {
  fileId: string;
  filePath: string;
  startLine: number;
  endLine: number;
  strength: 'parsed' | 'fenced';
  name: string;
}

function buildWebSymbolRegistry(nodes: AstSymbolNode[]): {
  symbolTableExact: Set<string>;
  symbolBestStrength: Map<string, 'parsed' | 'fenced'>;
  symbolDefsByName: Map<string, WebSymbolDefEntry[]>;
  defSymbolsByFileId: Map<string, Set<string>>;
  parsedDefSymbolsByFileId: Map<string, Set<string>>;
} {
  const symbolTableExact = new Set<string>();
  const symbolBestStrength = new Map<string, 'parsed' | 'fenced'>();
  const symbolDefsByName = new Map<string, WebSymbolDefEntry[]>();
  const defSymbolsByFileId = new Map<string, Set<string>>();
  const parsedDefSymbolsByFileId = new Map<string, Set<string>>();

  for (const n of nodes) {
    if (!isStructuralDefNode(n)) continue;
    const names = extractNodeSymbolNames(n);
    if (names.length === 0) continue;
    const strength: 'parsed' | 'fenced' = n.defStrength === 'fenced' ? 'fenced' : 'parsed';
    let fileSet = defSymbolsByFileId.get(n.fileId);
    if (!fileSet) {
      fileSet = new Set<string>();
      defSymbolsByFileId.set(n.fileId, fileSet);
    }
    let parsedFileSet = parsedDefSymbolsByFileId.get(n.fileId);
    if (strength === 'parsed' && !parsedFileSet) {
      parsedFileSet = new Set<string>();
      parsedDefSymbolsByFileId.set(n.fileId, parsedFileSet);
    }
    for (const name of names) {
      symbolTableExact.add(name);
      fileSet.add(name);
      if (parsedFileSet) parsedFileSet.add(name);
      const prev = symbolBestStrength.get(name);
      if (prev !== 'parsed') symbolBestStrength.set(name, strength);
      const arr = symbolDefsByName.get(name) ?? [];
      arr.push({
        fileId: n.fileId,
        filePath: n.filePath,
        startLine: n.startLine,
        endLine: n.endLine,
        strength,
        name: n.name,
      });
      symbolDefsByName.set(name, arr);
    }
  }
  return {
    symbolTableExact,
    symbolBestStrength,
    symbolDefsByName,
    defSymbolsByFileId,
    parsedDefSymbolsByFileId,
  };
}

function detectWebQueryIntent(
  rawQuery: string,
  symbolTableExact: Set<string>,
): { intent: 'symbol' | 'text'; matchedSymbolTokensExact: Set<string> } {
  const matchedSymbolTokensExact = new Set<string>();
  const rawTokens = rawQuery.match(/[A-Za-z_$][A-Za-z0-9_$.]*(?:\(\))?/g) ?? [];
  for (const rawTok of rawTokens) {
    const cleanTok = rawTok.replace(/\(\)$/, '').replace(/^\.+|\.+$/g, '');
    if (cleanTok.length < 2) continue;
    if (!/^[A-Za-z_$][A-Za-z0-9_$.]*$/.test(cleanTok)) continue;
    const lower = cleanTok.toLowerCase();
    if (EN_CONVERSATIONAL_STOPWORDS.has(lower) || SYNTAX_NOISE_WORDS.has(lower)) continue;

    // Shape is necessary, NOT sufficient: token must exact-match the parser's symbol table.
    let matchedExact: string | null = null;
    if (symbolTableExact.has(cleanTok)) {
      matchedExact = cleanTok;
    } else if (cleanTok.includes('.')) {
      const leaf = cleanTok.split('.').pop();
      if (
        leaf &&
        leaf.length >= 2 &&
        !EN_CONVERSATIONAL_STOPWORDS.has(leaf.toLowerCase()) &&
        !SYNTAX_NOISE_WORDS.has(leaf.toLowerCase()) &&
        symbolTableExact.has(leaf)
      ) {
        matchedExact = leaf;
      }
    }

    if (matchedExact) {
      matchedSymbolTokensExact.add(matchedExact);
      if (cleanTok !== matchedExact) matchedSymbolTokensExact.add(cleanTok);
    }
  }
  return {
    intent: matchedSymbolTokensExact.size > 0 ? 'symbol' : 'text',
    matchedSymbolTokensExact,
  };
}

function hashShingle5Gram(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function compute5GramShingles(text: string): Set<number> {
  const tokens = text.toLowerCase().match(/[a-z0-9_]+|[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? [];
  const set = new Set<number>();
  if (tokens.length === 0) return set;
  if (tokens.length < 5) {
    set.add(hashShingle5Gram(tokens.join(' ')));
    return set;
  }
  const limit = Math.min(tokens.length, 4000);
  for (let i = 0; i <= limit - 5; i++) {
    set.add(hashShingle5Gram(`${tokens[i]} ${tokens[i + 1]} ${tokens[i + 2]} ${tokens[i + 3]} ${tokens[i + 4]}`));
  }
  return set;
}

function jaccardSimilarity(setA: Set<number>, setB: Set<number>): number {
  if (setA.size === 0 || setB.size === 0) return 0;
  const small = setA.size <= setB.size ? setA : setB;
  const large = setA.size <= setB.size ? setB : setA;
  let inter = 0;
  for (const v of small) {
    if (large.has(v)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

export function scoreNodeRelevance(
  node: AstSymbolNode,
  queryTerms: string[],
  allNodes: AstSymbolNode[] = [],
  roleIntents: { wantsDocs: boolean; wantsTests: boolean } = { wantsDocs: false, wantsTests: false },
  intent: 'symbol' | 'text' = 'text',
): number {
  if (queryTerms.length === 0) return 0;
  const totalNodes = Math.max(1, allNodes.length);

  // Compute Document Frequency (DF) for each query term across workspace nodes
  const termDF = new Map<string, number>();
  for (const term of queryTerms) {
    let df = 0;
    for (const n of allNodes) {
      if (
        n.name.toLowerCase().includes(term) ||
        n.filePath.toLowerCase().includes(term) ||
        n.fullCode.toLowerCase().includes(term)
      ) {
        df++;
      }
    }
    termDF.set(term, Math.max(1, df));
  }

  const haystackName = node.name.toLowerCase();
  const shortName = haystackName.includes('.') ? haystackName.split('.').pop()! : haystackName;
  const haystackPath = node.filePath.toLowerCase();
  const haystackDoc = node.docComment.toLowerCase();
  const haystackBody = node.fullCode.toLowerCase();

  let score = 0;
  let matchedTerms = 0;
  const isCjkMatch = /[一-鿿぀-ゟ゠-ヿ가-힯]/.test(queryTerms.join(''));

  for (const term of queryTerms) {
    const df = termDF.get(term) || 1;
    const idf = Math.log(1 + (totalNodes / df));
    const scarcityMultiplier = df / totalNodes > 0.3 ? 0.35 : df / totalNodes > 0.15 ? 0.7 : 1.25;

    let termScore = 0;
    let termHit = false;
    // 1. 名稱精確匹配（含 Method 短名精確匹配如 Timeout.__init__ 命中 __init__）
    if (haystackName === term || shortName === term) {
      termScore += isCjkMatch ? 46 : 44;
      termHit = true;
    } else if (haystackName.includes(term)) {
      termScore += isCjkMatch ? 24 : 22;
      termHit = true;
    }

    // 2. 路徑匹配
    if (haystackPath.includes(term)) {
      termScore += isCjkMatch ? 10 : 8;
      termHit = true;
    }

    // 3. 註解/Docstring 匹配
    if (haystackDoc.includes(term)) {
      termScore += isCjkMatch ? 8 : 6;
      termHit = true;
    }

    // 4. 函式體內文本語義匹配 (BM25-like saturation)
    const occ = haystackBody.split(term).length - 1;
    if (occ > 0) {
      termScore += Math.min(12, 3 * Math.log1p(occ));
      termHit = true;
    }

    if (termHit) matchedTerms++;
    score += termScore * idf * scarcityMultiplier;
  }

  if (matchedTerms >= 2) {
    score *= 1 + 0.35 * (matchedTerms - 1);
  }

  // 5. 偏好函式/方法/類別定義
  if (score > 0 && (node.kind === 'function' || node.kind === 'method')) {
    score *= isCjkMatch ? 1.1 : 1.18;
  } else if (score > 0 && (node.kind === 'class' || node.kind === 'interface' || node.kind === 'type')) {
    score *= 1.08;
  }

  // 6. CJK 中英雙語查詢加成
  if (isCjkMatch) {
    const englishTerms = queryTerms.filter((t) => /^[a-z0-9_]+$/.test(t));
    if (englishTerms.length > 0) {
      const hasEnglishMatch = englishTerms.some(
        (eTerm) => haystackName.includes(eTerm) || haystackDoc.includes(eTerm),
      );
      if (hasEnglishMatch) score *= 1.1;
    }
  }

  // 7. File-role weighting: symbol queries protect source definers; text queries keep doc ranking natural
  if (score > 0) {
    const role = classifyFileRole(node.filePath);
    if (intent === 'symbol') {
      if (role === 'doc' && !roleIntents.wantsDocs) score *= 0.12;
      else if (role === 'test' && !roleIntents.wantsTests) score *= 0.22;
      else if (role === 'source') score *= 1.25;
    } else {
      if (role === 'test' && !roleIntents.wantsTests) score *= 0.35;
      else if (role === 'doc') score *= 1.1;
      else if (role === 'source') score *= 1.15;
    }
  }

  return Number(score.toFixed(2));
}
export interface AssembleOptions {
  workspace: ParsedWorkspace;
  query: string;
  pinnedFocalIds: string[];
  overrides: Record<string, OverrideMode>;
  budgetTokens: number;
  maxHops: 1 | 2;
  autoExpandClusters?: boolean;
  proactiveExpandedIds?: string[];
  proactiveToolCall?: McpToolInvocationRecord | null;
  exclude?: string[];
  locale?: Locale;
}

/**
 * Preserves top-of-file imports, module-level constants, and top-level type/interface declarations
 * up to the first function/class or any object/array literal exceeding 60 lines (capped at ~50 lines).
 */
export function extractFileHeader(
  content: string,
  maxLines = 50,
  maxObjectLines = 60,
): { header: string; endLine: number } | null {
  if (!content) return null;
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const limit = Math.min(lines.length, maxLines);
  const funcOrClassStartRe =
    /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?(?:function\*?\s+|class\s+)|^(?:async\s+)?def\s+|^func\s+|^(?:pub(?:\([^)]+\))?\s+)?(?:async\s+)?(?:fn|struct|impl|trait)\s+|^(?:public|private|protected|internal|static|final|abstract|async|override|\s)*(?:class|record)\s+/;
  const importOrTypeOrVarRe =
    /^(?:import\b|export\s+(?:type|interface|const|let|var|enum)\b|type\s+|interface\s+|const\s+|let\s+|var\s+|package\s+|using\s+|from\s+\S+\s+import\b|#include\b|#define\b)/;

  const stripLineNoise = (line: string) =>
    line
      .replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""')
      .replace(/\/\/.*$|#.*$/g, '');

  const countBlockSpan = (startIdx: number): number => {
    let depth = 0;
    let opened = false;
    const scanMax = Math.min(lines.length, startIdx + maxObjectLines + 5);
    for (let j = startIdx; j < scanMax; j++) {
      const clean = stripLineNoise(lines[j]);
      for (let k = 0; k < clean.length; k++) {
        const ch = clean[k];
        if (ch === '{' || ch === '[') {
          depth++;
          opened = true;
        } else if (ch === '}' || ch === ']') {
          depth--;
          if (opened && depth <= 0) {
            return j - startIdx + 1;
          }
        }
      }
    }
    return opened ? maxObjectLines + 1 : 1;
  };

  let inBlockComment = false;
  let lastSafeEnd = 0;
  let i = 0;

  while (i < limit) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (inBlockComment) {
      if (trimmed.includes('*/')) inBlockComment = false;
      i++;
      continue;
    }

    if (trimmed === '' || trimmed.startsWith('//') || trimmed.startsWith('#')) {
      i++;
      continue;
    }

    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) inBlockComment = true;
      i++;
      continue;
    }

    if (funcOrClassStartRe.test(trimmed)) break;

    if (/^(?:export\s+)?(?:const|let|var)\s+[A-Za-z0-9_$]+[^;\n]*=>/.test(trimmed)) break;
    if (/^(?:export\s+)?(?:const|let|var)\s+[A-Za-z0-9_$]+\s*=\s*(?:async\s*)?\([^)]*$/.test(trimmed)) {
      const lookahead = lines.slice(i, Math.min(lines.length, i + 6)).join(' ');
      if (lookahead.includes('=>')) break;
    }

    if (
      !importOrTypeOrVarRe.test(trimmed) &&
      /^(?:[\w<>[\],*&:.]+\s+)+[A-Za-z_][A-Za-z0-9_]*\s*\([^;]*\)\s*(?:const|override|throws\s+[\w,\s]+)?\s*\{?$/.test(
        trimmed,
      )
    ) {
      break;
    }

    const cleanLine = stripLineNoise(raw);
    let netDelta = 0;
    let hasOpener = false;
    for (let k = 0; k < cleanLine.length; k++) {
      if (cleanLine[k] === '{' || cleanLine[k] === '[') {
        netDelta++;
        hasOpener = true;
      } else if (cleanLine[k] === '}' || cleanLine[k] === ']') {
        netDelta--;
      }
    }

    if (hasOpener && netDelta > 0) {
      const span = countBlockSpan(i);
      const isImport = /^(?:import|export\s+type\s*\{)/.test(trimmed);
      if ((!isImport && span > maxObjectLines) || i + span > limit) {
        break;
      }
      i += span;
      lastSafeEnd = i;
      continue;
    }

    if (
      /^(?:import|export\s+type|type|const|let|var)\b/.test(trimmed) &&
      (trimmed.endsWith('(') || trimmed.endsWith('=')) &&
      i + 1 < limit
    ) {
      let j = i + 1;
      while (j < limit) {
        const nextT = lines[j].trim();
        if (nextT.endsWith(')') || nextT.endsWith(';')) {
          j++;
          break;
        }
        if (
          nextT === '' ||
          (!nextT.startsWith('|') &&
            !nextT.startsWith('&') &&
            !nextT.startsWith('"') &&
            !nextT.startsWith("'"))
        ) {
          break;
        }
        j++;
      }
      if (j <= limit) {
        i = j;
        lastSafeEnd = i;
        continue;
      }
      break;
    }

    i++;
    lastSafeEnd = i;
  }

  if (lastSafeEnd <= 0) return null;
  const headerLines = lines.slice(0, lastSafeEnd);
  while (headerLines.length > 0 && headerLines[headerLines.length - 1].trim() === '') {
    headerLines.pop();
  }
  if (headerLines.length === 0) return null;
  return {
    header: headerLines.join('\n'),
    endLine: headerLines.length,
  };
}

export interface FileFooterChunk {
  startLine: number;
  endLine: number;
  text: string;
}

/**
 * Preserves module-level exports and top-level constant assignments found within the
 * trailing `tailLines` (~20) lines of a file (e.g., `export default`, `module.exports`,
 * Python `DEFAULT_TIMEOUT_CONFIG = ...`, TS `export const`, Go `const (...)` / `var`).
 */
export function extractFileFooter(
  content: string,
  tailLines = 20,
): { footer: string; startLine: number; endLine: number; chunks: FileFooterChunk[] } | null {
  if (!content) return null;
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  let lastNonEmpty = lines.length - 1;
  while (lastNonEmpty >= 0 && lines[lastNonEmpty].trim() === '') {
    lastNonEmpty--;
  }
  if (lastNonEmpty < 0) return null;

  const windowStart = Math.max(0, lastNonEmpty - tailLines + 1);
  const stripFooterNoise = (line: string) =>
    line
      .replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""')
      .replace(/\/\/.*$|#.*$/g, '');

  const findTailStmtEnd = (startIdx: number): number => {
    let paren = 0;
    let bracket = 0;
    let brace = 0;
    for (let j = startIdx; j <= lastNonEmpty; j++) {
      const clean = stripFooterNoise(lines[j]);
      for (let k = 0; k < clean.length; k++) {
        const ch = clean[k];
        if (ch === '(') paren++;
        else if (ch === ')') paren = Math.max(0, paren - 1);
        else if (ch === '[') bracket++;
        else if (ch === ']') bracket = Math.max(0, bracket - 1);
        else if (ch === '{') brace++;
        else if (ch === '}') brace = Math.max(0, brace - 1);
      }
      if (paren <= 0 && bracket <= 0 && brace <= 0) {
        const t = lines[j].trimEnd();
        if (t.endsWith('\\') || (t.endsWith('=') && !t.endsWith('=>'))) continue;
        return j;
      }
    }
    return lastNonEmpty;
  };

  const footerStartRe =
    /^(?:export\s+default\s+(?!(?:async\s+)?(?:function|class|abstract\s+class|interface)\b)|export\s+(?:type\s+)?\{|export\s+\*\s+from\b|export\s+(?:const|let|var)\s+|module\.exports\s*=|exports\.[A-Za-z_$][A-Za-z0-9_$]*\s*=|(?:pub(?:\([^)]+\))?\s+)?(?:const|static)\s+[A-Za-z_][A-Za-z0-9_]*|(?:const|var)\s*\(|(?:const|var)\s+[A-Z][A-Za-z0-9_]*\b|(?:[A-Z][A-Z0-9_]+|__all__|__version__)\s*(?::\s*[^=\n]+)?=\s*(?!=))/;

  const chunks: FileFooterChunk[] = [];
  let i = windowStart;
  while (i <= lastNonEmpty) {
    const raw = lines[i];
    if (!raw || /^\s/.test(raw)) {
      i++;
      continue;
    }
    const trimmed = raw.trim();
    if (
      trimmed.startsWith('//') ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('/*') ||
      !footerStartRe.test(raw)
    ) {
      i++;
      continue;
    }
    const endIdx = findTailStmtEnd(i);
    chunks.push({
      startLine: i + 1,
      endLine: endIdx + 1,
      text: lines.slice(i, endIdx + 1).join('\n'),
    });
    i = endIdx + 1;
  }

  if (chunks.length === 0) return null;
  return {
    footer: chunks.map((c) => c.text).join('\n'),
    startLine: chunks[0].startLine,
    endLine: chunks[chunks.length - 1].endLine,
    chunks,
  };
}

export function assembleDynamicContext(options: AssembleOptions): ContextAssemblyResult {
  const {
    workspace,
    query,
    pinnedFocalIds,
    overrides,
    budgetTokens,
    maxHops,
    autoExpandClusters = true,
    proactiveExpandedIds,
    proactiveToolCall,
    exclude,
    locale = 'zh-TW',
  } = options;
  const { engine: eng } = getMessages(locale);
  const excludeList = normalizeExcludeList(exclude);
  const excludeMatchers = compileExcludeMatchers(excludeList);
  const excludedAttr = formatExcludedAttr(excludeList);
  const activeFiles = excludeMatchers.length > 0
    ? workspace.files.filter((f) => !isExcludedByGlobs(f.path, excludeMatchers))
    : workspace.files;
  const activeFileIds = new Set(activeFiles.map((f) => f.id));
  const nodes = excludeMatchers.length > 0
    ? workspace.nodes.filter((n) => activeFileIds.has(n.fileId) && !isExcludedByGlobs(n.filePath, excludeMatchers))
    : workspace.nodes;
  const edges = excludeMatchers.length > 0
    ? workspace.edges.filter((e) => activeFileIds.has(e.sourceFileId) && activeFileIds.has(e.targetFileId))
    : workspace.edges;
  const { totalRawTokens } = workspace;
  const trimmedQuery = query.trim();
  const hasManualOverride = Object.values(overrides).some((m) => m === 'full' || m === 'skeleton');
  const validPinnedIds = pinnedFocalIds.filter((id) => nodes.some((n) => n.id === id));

  // State A: Empty query with no manual pins/overrides -> return repository file tree overview
  if (trimmedQuery === '' && validPinnedIds.length === 0 && !hasManualOverride) {
    const emptyPlans: ComputedNodePlan[] = nodes.map((node) => ({
      node,
      tier: 'excluded',
      override: overrides[node.id] ?? 'auto',
      hopDistance: null,
      relevanceScore: 0,
      isFocal: false,
      injectedTokens: 0,
      reason: eng.reasonDefaultExcluded,
    }));
    const treeLines = buildRepositoryFileTree(activeFiles, 1800);
    const packetSections: string[] = [
      `<context_slice mode="file_tree_empty_query" version="${APP_VERSION.replace(/^v/, '')}"${excludedAttr} total_files="${activeFiles.length}">`,
      '  <note>Empty query received. Returning repository file tree overview; call context_slice again with specific symbol or file keywords to retrieve code.</note>',
      '  <repository_file_tree>',
      ...treeLines,
      '  </repository_file_tree>',
      '</context_slice>',
    ];
    const assembledPacket = packetSections.join('\n');
    const totalInjectedTokens = activeFiles.length === 0 ? 0 : estimateTokens(assembledPacket);
    return {
      nodePlans: emptyPlans,
      focalNodeIds: [],
      totalInjectedTokens,
      budgetTokens,
      budgetUtilizationPercent:
        budgetTokens > 0 ? Math.min(999, Number(((totalInjectedTokens / budgetTokens) * 100).toFixed(1))) : 0,
      overBudget: totalInjectedTokens > budgetTokens,
      countsByTier: { full: 0, skeleton: 0, map: 0, excluded: nodes.length },
      metrics: {
        rawRepoTokens: totalRawTokens,
        slicedCodeTokens: totalInjectedTokens,
        codeReductionPercent:
          totalRawTokens > 0
            ? Math.max(0, Number((((totalRawTokens - totalInjectedTokens) / totalRawTokens) * 100).toFixed(1)))
            : 0,
        traditionalSkillAndMcpTax: 4850,
        traditionalMultiTurnReadBloat: Math.round(totalRawTokens * 1.15),
        traditionalTotalTokens: 4850 + Math.round(totalRawTokens * 1.15),
        thinMcpSchemaTax: 185,
        thinMcpTotalTokens: 185 + totalInjectedTokens,
        zeroTaxSchemaOverhead: 0,
        zeroMcpRuleTax: 42,
        zeroTaxTotalTokens: totalInjectedTokens,
        netSavingsVsTraditionalPercent: 0,
      },
      assembledPacket: activeFiles.length === 0 ? '' : assembledPacket,
      detectedClusters: [],
      autoExpandedNodeIds: [],
      autoExpansionToolCall: null,
      remainingBudgetForExpansion: budgetTokens,
    };
  }

  const queryTerms = expandQueryTerms(query);
  const roleIntents = getQueryRoleIntents(query);
  const { symbolTableExact, symbolBestStrength, defSymbolsByFileId, parsedDefSymbolsByFileId } =
    buildWebSymbolRegistry(nodes);
  const { intent, matchedSymbolTokensExact } = detectWebQueryIntent(query, symbolTableExact);

  const fileHasParsedDefMap = new Map<string, boolean>();
  const fileHasEffectiveDefMap = new Map<string, boolean>();
  let repoHasAnyParsedDef = false;
  let repoHasAnyQueriedDef = false;
  if (intent === 'symbol') {
    for (const [fId, parsedSet] of parsedDefSymbolsByFileId.entries()) {
      const hasParsedDef = [...matchedSymbolTokensExact].some((tok) => parsedSet.has(tok));
      fileHasParsedDefMap.set(fId, hasParsedDef);
      if (hasParsedDef) repoHasAnyParsedDef = true;
    }
    for (const [fId, defSet] of defSymbolsByFileId.entries()) {
      const hasEffective = [...matchedSymbolTokensExact].some((tok) => {
        if (!defSet.has(tok)) return false;
        if (symbolBestStrength.get(tok) === 'parsed') {
          return Boolean(parsedDefSymbolsByFileId.get(fId)?.has(tok));
        }
        return true; // solo fenced symbol (no parsed definer anywhere in repo)
      });
      fileHasEffectiveDefMap.set(fId, hasEffective);
      if (hasEffective) repoHasAnyQueriedDef = true;
    }
  }

  const isNodeEffectiveDefMap = new Map<string, boolean>();
  const isNodeParsedDefMap = new Map<string, boolean>();
  const isNodeShadowedFencedMap = new Map<string, boolean>();
  const exactDefMatchesMap = new Map<string, number>();
  for (const node of nodes) {
    const defNames = extractNodeSymbolNames(node);
    const matchedNames = intent === 'symbol'
      ? defNames.filter((dn) => matchedSymbolTokensExact.has(dn))
      : [];
    const strength: 'parsed' | 'fenced' = node.defStrength === 'fenced' ? 'fenced' : 'parsed';
    const isParsedDef = matchedNames.length > 0 && strength === 'parsed';
    const unshadowedFenced =
      matchedNames.length > 0 &&
      strength === 'fenced' &&
      matchedNames.some((dn) => symbolBestStrength.get(dn) !== 'parsed');
    const isShadowedFenced = matchedNames.length > 0 && strength === 'fenced' && !unshadowedFenced;
    const isEffective = isParsedDef || unshadowedFenced;
    const effectiveExactCount = isParsedDef
      ? matchedNames.length
      : matchedNames.filter((dn) => symbolBestStrength.get(dn) !== 'parsed').length;

    exactDefMatchesMap.set(node.id, effectiveExactCount);
    isNodeParsedDefMap.set(node.id, isParsedDef);
    isNodeShadowedFencedMap.set(node.id, isShadowedFenced);
    isNodeEffectiveDefMap.set(node.id, isEffective);
  }

  // Precompute ±40-line local windows for >200-line plain-text config files & compact windows for Markdown/doc/mention-only files
  const configWindowByNodeId = new Map<string, ConfigWindowSlice>();
  for (const node of nodes) {
    const isFileDefiner = Boolean(fileHasEffectiveDefMap.get(node.fileId));
    const isMentionOnly = intent === 'symbol' && repoHasAnyQueriedDef && !isFileDefiner;
    const isHtmlOrDoc = DOC_EXT_RE.test(node.filePath) || /\.(html?|xhtml)$/i.test(node.filePath);
    if (node.kind === 'module') {
      if (node.lineCount > 200 && PLAIN_TEXT_CONFIG_EXT_RE.test(node.filePath)) {
        const win = slicePlainTextConfigWindow(node.fullCode, queryTerms);
        if (win) configWindowByNodeId.set(node.id, win);
      } else if (isHtmlOrDoc && node.lineCount > 45) {
        const win = isMentionOnly
          ? sliceDocWindow(node.fullCode, queryTerms, 12, 280, 1)
          : sliceDocWindow(node.fullCode, queryTerms, 16, intent === 'text' ? 900 : 480, 2);
        configWindowByNodeId.set(node.id, win);
      }
    } else if (isMentionOnly && isHtmlOrDoc && node.name.startsWith('<') && node.lineCount > 45) {
      const win = sliceDocWindow(node.fullCode, queryTerms, 12, 280, 1);
      configWindowByNodeId.set(node.id, win);
    }
  }

  const getEffectiveRawTokens = (node: AstSymbolNode) =>
    configWindowByNodeId.get(node.id)?.tokens ?? node.rawTokens;
  const getEffectiveSkelTokens = (node: AstSymbolNode) =>
    DOC_EXT_RE.test(node.filePath) || Boolean(configWindowByNodeId.get(node.id) && intent === 'symbol' && repoHasAnyQueriedDef && !fileHasEffectiveDefMap.get(node.fileId))
      ? Math.min(node.skeletonTokens, configWindowByNodeId.get(node.id)?.tokens ?? node.skeletonTokens)
      : node.skeletonTokens;

  // 1. Score all nodes with TF-IDF scarcity weighting + file-role & definition-vs-mention weighting
  const baseScores = new Map<string, number>();
  const matchedTermsById = new Map<string, number>();
  for (const node of nodes) {
    baseScores.set(node.id, scoreNodeRelevance(node, queryTerms, nodes, roleIntents, intent));
    matchedTermsById.set(node.id, countNodeMatchedTerms(node, queryTerms));
  }

  const hasAnyDefinerMatch =
    intent === 'symbol' && nodes.some((n) => isNodeEffectiveDefMap.get(n.id) && (baseScores.get(n.id) ?? 0) > 0);
  const scores = new Map<string, number>();
  const definerFileIds = new Set<string>();
  for (const node of nodes) {
    let sc = baseScores.get(node.id) ?? 0;
    if (sc > 0 && intent === 'symbol') {
      const isEffDef = Boolean(isNodeEffectiveDefMap.get(node.id));
      const isShadowedFenced = Boolean(isNodeShadowedFencedMap.get(node.id));
      const exactCnt = exactDefMatchesMap.get(node.id) ?? 0;
      const isFileDef = Boolean(fileHasEffectiveDefMap.get(node.fileId));
      const role = classifyFileRole(node.filePath);
      if (isEffDef) {
        // Restore doc discount for solo fenced definitions (when no parsed definition exists in repo)
        if (node.defStrength === 'fenced' && role === 'doc' && !roleIntents.wantsDocs && !repoHasAnyParsedDef) {
          sc = sc / 0.12;
        }
        const strengthMul = node.defStrength === 'fenced' ? 1.5 : 2.0;
        sc *= strengthMul + 0.25 * Math.min(2, Math.max(0, exactCnt - 1));
        definerFileIds.add(node.fileId);
      } else if (isShadowedFenced) {
        // Shadowed fenced doc symbol: no definition boost; gentle mention damping
        sc *= hasAnyDefinerMatch ? 0.405 : 0.9;
      } else if (isFileDef) {
        sc *= 1.15;
      } else if (hasAnyDefinerMatch) {
        sc *= node.kind === 'module' || node.name.startsWith('<') ? 0.22 : 0.45;
      }
    }
    scores.set(node.id, Number(sc.toFixed(2)));
  }
  const hasDefinerFiles = intent === 'symbol' && definerFileIds.size > 0;

  const hasSourceMatches = nodes.some(
    (n) => classifyFileRole(n.filePath) === 'source' && (scores.get(n.id) ?? 0) > 0,
  );
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const isChildMethodOf = (child: AstSymbolNode, parent: AstSymbolNode): boolean =>
    child.fileId === parent.fileId &&
    child.kind === 'method' &&
    (child.name.startsWith(`${parent.name}.`) ||
      (child.startLine > parent.startLine && child.endLine <= parent.endLine));

  // 2. Determine focal nodes (pinned takes precedence, else symbol definers / core source TF-IDF matches)
  let focalIds: string[] = [...validPinnedIds];
  const promotedParentClassIds = new Set<string>();

  if (focalIds.length === 0 && queryTerms.length > 0) {
    const rankedAll = [...nodes]
      .map((n) => ({
        node: n,
        id: n.id,
        score: scores.get(n.id) ?? 0,
        role: classifyFileRole(n.filePath),
        isDef: Boolean(isNodeEffectiveDefMap.get(n.id)),
      }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score);

    const eligibleRanked = hasDefinerFiles
      ? rankedAll.filter((r) => definerFileIds.has(r.node.fileId) && (!hasSourceMatches || r.role === 'source' || r.isDef))
      : hasSourceMatches
        ? rankedAll.filter((r) => r.role === 'source')
        : rankedAll;

    const definerPool = hasDefinerFiles ? eligibleRanked.filter((r) => r.isDef) : [];
    const focalPool = definerPool.length > 0 ? definerPool : eligibleRanked;

    if (focalPool.length > 0) {
      const topScore = focalPool[0].score;
      const candidateFocalIds = definerPool.length > 0
        ? focalPool.slice(0, 6).map((r) => r.id)
        : focalPool
            .filter((r, idx) => (idx < 3 && r.score >= topScore * 0.3) || r.score >= topScore * 0.55)
            .slice(0, 5)
            .map((r) => r.id);

      // Deduplicate parent class vs child methods:
      // If a large class (>35 lines) has strongly matched child method(s), expand the target method(s)
      // as <focal> and keep the enclosing class as a structural <skeleton>.
      const chosenSet = new Set<string>();
      for (const id of candidateFocalIds) {
        const node = nodeById.get(id)!;
        if (node.kind === 'class' && node.lineCount > 35) {
          const childMethods = nodes.filter((c) => isChildMethodOf(c, node));
          const matchingChildren = childMethods
            .filter((c) => {
              const cs = scores.get(c.id) ?? 0;
              const shortM = c.name.split('.').pop()!.toLowerCase();
              const explicitMethodHit = queryTerms.some((t) => shortM === t || shortM.includes(t));
              return explicitMethodHit || cs >= (scores.get(id) ?? 0) * 0.55;
            })
            .sort((a, b) => (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0));

          if (matchingChildren.length > 0) {
            promotedParentClassIds.add(id);
            for (const cm of matchingChildren.slice(0, 4)) {
              chosenSet.add(cm.id);
            }
            continue;
          }
        }
        chosenSet.add(id);
      }

      // Remove child methods whose parent class remained focal (prevent duplicate code)
      const finalFocal: string[] = [];
      for (const id of chosenSet) {
        const node = nodeById.get(id)!;
        if (node.kind === 'method') {
          const hasFullParent = [...chosenSet].some((pid) => {
            const p = nodeById.get(pid);
            return Boolean(p && p.kind === 'class' && isChildMethodOf(node, p));
          });
          if (hasFullParent) continue;
        }
        finalFocal.push(id);
      }
      focalIds = finalFocal;
    }
  }

  const focalSet = new Set(focalIds);

  // 3. Build undirected adjacency list for BFS (both callers & callees matter for safe code edits)
  const adj = new Map<string, Set<string>>();
  for (const n of nodes) adj.set(n.id, new Set());
  for (const edge of edges) {
    adj.get(edge.sourceNodeId)?.add(edge.targetNodeId);
    adj.get(edge.targetNodeId)?.add(edge.sourceNodeId);
  }

  // BFS from focal nodes
  const hopMap = new Map<string, number>();
  const queue: Array<{ id: string; hop: number }> = [];
  for (const fId of focalIds) {
    hopMap.set(fId, 0);
    queue.push({ id: fId, hop: 0 });
  }

  let head = 0;
  while (head < queue.length) {
    const curr = queue[head++];
    if (curr.hop >= maxHops) continue;
    const neighbors = adj.get(curr.id);
    if (!neighbors) continue;
    for (const nb of neighbors) {
      if (!hopMap.has(nb)) {
        hopMap.set(nb, curr.hop + 1);
        queue.push({ id: nb, hop: curr.hop + 1 });
      }
    }
  }

  // 4. Two-Pass Priority Ordering (Focal Targets FIRST, then 1-hop/direct core, then capped peripheral hop >= 2)
  const plansMap = new Map<string, ComputedNodePlan>();
  const packetOverheadTokens = 95;
  let remainingBudget = Math.max(0, budgetTokens - packetOverheadTokens);
  const docBudgetCap = intent === 'text' && !roleIntents.wantsTests
    ? Math.floor(budgetTokens * 0.7)
    : hasSourceMatches
      ? Math.min(2048, Math.floor(budgetTokens * 0.12))
      : Math.min(6144, Math.floor(budgetTokens * 0.5));
  const testBudgetCap = hasSourceMatches
    ? Math.min(3072, Math.floor(budgetTokens * 0.2))
    : Math.floor(budgetTokens * 0.65);
  const peripheralBudgetCap =
    budgetTokens <= 16384 ? Math.floor(budgetTokens * 0.25) : Math.floor(budgetTokens * 0.3);
  let docBudgetUsed = 0;
  let testBudgetUsed = 0;
  let peripheralBudgetUsed = 0;

  const fileByIdPre = new Map(activeFiles.map((f) => [f.id, f]));
  const fileHeaderTokenCache = new Map<string, number>();
  for (const f of activeFiles) {
    if (PLAIN_TEXT_CONFIG_EXT_RE.test(f.path) || DOC_EXT_RE.test(f.path)) continue;
    const hdr = extractFileHeader(f.content);
    if (hdr) fileHeaderTokenCache.set(f.id, estimateTokens(hdr.header) + 12);
  }

  const focalFileIds = new Set(focalIds.map((fid) => nodeById.get(fid)?.fileId).filter(Boolean) as string[]);
  const directCoreFileIds = new Set<string>(focalFileIds);
  for (const pid of promotedParentClassIds) {
    const fId = nodeById.get(pid)?.fileId;
    if (fId) directCoreFileIds.add(fId);
  }
  const minDirectTerms = Math.min(2, Math.max(1, queryTerms.length));
  for (const n of nodes) {
    if (classifyFileRole(n.filePath) !== 'source') continue;
    const hop = hopMap.get(n.id);
    const mt = matchedTermsById.get(n.id) ?? 0;
    const isDirectCallable =
      hop === 1 && (n.kind === 'function' || n.kind === 'method' || n.kind === 'class');
    if ((queryTerms.length >= 2 && mt >= minDirectTerms && (!hasDefinerFiles || definerFileIds.has(n.fileId))) || isDirectCallable) {
      directCoreFileIds.add(n.fileId);
    }
  }

  const isPeripheralNode = (n: AstSymbolNode): boolean => {
    if (focalSet.has(n.id) || promotedParentClassIds.has(n.id)) return false;
    if (focalFileIds.has(n.fileId)) return false;
    if (hasDefinerFiles && !definerFileIds.has(n.fileId) && hopMap.get(n.id) === undefined) return true;
    const hop = hopMap.get(n.id);
    const mt = matchedTermsById.get(n.id) ?? 0;
    if (hop !== undefined && hop >= 2) return true;
    if (!directCoreFileIds.has(n.fileId)) return true;
    if (
      (n.kind === 'interface' || n.kind === 'type' || n.kind === 'const') &&
      mt <= 1 &&
      hop === undefined
    ) {
      return true;
    }
    return false;
  };

  const roleRank = (role: FileRole) => {
    if (intent === 'text') return role === 'test' ? 2 : 0;
    return role === 'source' ? 0 : role === 'test' ? 1 : 2;
  };
  const prioritySorted = [...nodes].sort((a, b) => {
    const ovA = overrides[a.id] ?? 'auto';
    const ovB = overrides[b.id] ?? 'auto';
    if (ovA === 'full' && ovB !== 'full') return -1;
    if (ovB === 'full' && ovA !== 'full') return 1;

    const focA = focalSet.has(a.id) ? 0 : 1;
    const focB = focalSet.has(b.id) ? 0 : 1;
    if (focA !== focB) return focA - focB;

    const parA = promotedParentClassIds.has(a.id) ? 0 : 1;
    const parB = promotedParentClassIds.has(b.id) ? 0 : 1;
    if (parA !== parB) return parA - parB;

    if (hasDefinerFiles) {
      const defA = isNodeEffectiveDefMap.get(a.id) ? 0 : definerFileIds.has(a.fileId) ? 1 : 2;
      const defB = isNodeEffectiveDefMap.get(b.id) ? 0 : definerFileIds.has(b.fileId) ? 1 : 2;
      if (defA !== defB) return defA - defB;
    }

    const rrA = roleRank(classifyFileRole(a.filePath));
    const rrB = roleRank(classifyFileRole(b.filePath));
    if (rrA !== rrB) return rrA - rrB;

    const perA = isPeripheralNode(a) ? 1 : 0;
    const perB = isPeripheralNode(b) ? 1 : 0;
    if (perA !== perB) return perA - perB;

    const mtA = matchedTermsById.get(a.id) ?? 0;
    const mtB = matchedTermsById.get(b.id) ?? 0;
    if (mtA !== mtB) return mtB - mtA;

    const hopA = hopMap.get(a.id) ?? (promotedParentClassIds.has(a.id) ? 1 : 99);
    const hopB = hopMap.get(b.id) ?? (promotedParentClassIds.has(b.id) ? 1 : 99);
    if (hopA !== hopB) return hopA - hopB;

    const sA = scores.get(a.id) ?? 0;
    const sB = scores.get(b.id) ?? 0;
    if (sA !== sB) return sB - sA;

    const typeA = a.kind === 'interface' || a.kind === 'type' ? 1 : 0;
    const typeB = b.kind === 'interface' || b.kind === 'type' ? 1 : 0;
    return typeB - typeA;
  });

  const headerChargedFileIds = new Set<string>();
  const getHeaderReserve = (node: AstSymbolNode): number => {
    if (headerChargedFileIds.has(node.fileId)) return 0;
    if (node.kind === 'module' && node.startLine === 1) return 0;
    return fileHeaderTokenCache.get(node.fileId) ?? 0;
  };

  const isCoveredByFullParent = (node: AstSymbolNode): boolean => {
    if (node.kind !== 'method') return false;
    return [...plansMap.values()].some(
      (p) => p.tier === 'full' && p.node.kind === 'class' && isChildMethodOf(node, p.node),
    );
  };

  for (const node of prioritySorted) {
    const override = overrides[node.id] ?? 'auto';
    const hop = hopMap.has(node.id) ? hopMap.get(node.id)! : null;
    const isFocal = focalSet.has(node.id);
    const relevanceScore = scores.get(node.id) ?? 0;
    const effRawTokens = getEffectiveRawTokens(node);
    const effSkelTokens = getEffectiveSkelTokens(node);
    const role = classifyFileRole(node.filePath);
    const peripheral = isPeripheralNode(node);

    let tier: NodeTier = 'excluded';
    let reason = eng.reasonDefaultExcluded;

    if (override === 'exclude') {
      tier = 'excluded';
      reason = eng.reasonManualExclude;
    } else if (override === 'full') {
      tier = 'full';
      const hdrCost = getHeaderReserve(node);
      remainingBudget = Math.max(0, remainingBudget - effRawTokens - Math.min(remainingBudget, hdrCost));
      if (hdrCost > 0) headerChargedFileIds.add(node.fileId);
      reason = eng.reasonManualFull;
    } else if (override === 'skeleton') {
      tier = 'skeleton';
      const hdrCost = getHeaderReserve(node);
      remainingBudget = Math.max(0, remainingBudget - effSkelTokens - Math.min(remainingBudget, hdrCost));
      if (hdrCost > 0) headerChargedFileIds.add(node.fileId);
      reason = eng.reasonManualSkeleton;
    } else if (!isCoveredByFullParent(node)) {
      const canConsumeRoleBudget = (cost: number) => {
        if (role === 'doc') return docBudgetUsed + cost <= docBudgetCap;
        if (role === 'test') return testBudgetUsed + cost <= testBudgetCap;
        return true;
      };
      const recordRoleBudget = (cost: number) => {
        if (role === 'doc') docBudgetUsed += cost;
        else if (role === 'test') testBudgetUsed += cost;
      };
      const hdrCost = getHeaderReserve(node);
      const canConsumePeripheral = (cost: number) =>
        !peripheral || peripheralBudgetUsed + cost + hdrCost <= peripheralBudgetCap;
      const recordPeripheral = (cost: number) => {
        if (peripheral) peripheralBudgetUsed += cost + hdrCost;
      };

      if (isFocal) {
        if (effRawTokens <= remainingBudget || remainingBudget === budgetTokens - packetOverheadTokens) {
          tier = 'full';
          remainingBudget = Math.max(0, remainingBudget - effRawTokens);
          if (hdrCost > 0 && hdrCost <= remainingBudget) {
            remainingBudget -= hdrCost;
            headerChargedFileIds.add(node.fileId);
          }
          recordRoleBudget(effRawTokens);
          reason = eng.reasonFocalFull;
        } else if (effSkelTokens <= remainingBudget) {
          tier = 'skeleton';
          remainingBudget = Math.max(0, remainingBudget - effSkelTokens);
          if (hdrCost > 0 && hdrCost <= remainingBudget) {
            remainingBudget -= hdrCost;
            headerChargedFileIds.add(node.fileId);
          }
          recordRoleBudget(effSkelTokens);
          reason = eng.reasonFocalSkeleton;
        } else {
          tier = 'map';
          remainingBudget = Math.max(0, remainingBudget - node.mapTokens);
          recordRoleBudget(node.mapTokens);
          reason = eng.reasonFocalMap;
        }
      } else if (promotedParentClassIds.has(node.id) && effSkelTokens <= remainingBudget) {
        tier = 'skeleton';
        remainingBudget -= effSkelTokens;
        if (hdrCost > 0 && hdrCost <= remainingBudget) {
          remainingBudget -= hdrCost;
          headerChargedFileIds.add(node.fileId);
        }
        reason = eng.reasonHopSkeleton(1);
      } else if (hop !== null && hop <= maxHops) {
        const totalSkelCost = effSkelTokens + hdrCost;
        if (totalSkelCost <= remainingBudget && canConsumeRoleBudget(effSkelTokens) && canConsumePeripheral(effSkelTokens)) {
          tier = 'skeleton';
          remainingBudget -= totalSkelCost;
          if (hdrCost > 0) headerChargedFileIds.add(node.fileId);
          recordRoleBudget(effSkelTokens);
          recordPeripheral(effSkelTokens);
          reason = eng.reasonHopSkeleton(hop);
        } else if (
          !peripheral &&
          node.mapTokens <= remainingBudget &&
          canConsumeRoleBudget(node.mapTokens)
        ) {
          tier = 'map';
          remainingBudget = Math.max(0, remainingBudget - node.mapTokens);
          recordRoleBudget(node.mapTokens);
          reason = eng.reasonHopMap(hop);
        }
      } else if (
        (node.kind === 'interface' ||
          node.kind === 'type' ||
          (node.kind === 'const' &&
            (node.exported || /^[A-Z][A-Z0-9_]+$/.test(node.name)) &&
            node.lineCount <= 25)) &&
        focalIds.some((fid) => nodeById.get(fid)?.fileId === node.fileId) &&
        effSkelTokens + hdrCost <= remainingBudget &&
        canConsumePeripheral(effSkelTokens)
      ) {
        tier = 'skeleton';
        remainingBudget -= effSkelTokens + hdrCost;
        if (hdrCost > 0) headerChargedFileIds.add(node.fileId);
        recordPeripheral(effSkelTokens);
        reason = eng.reasonSameFileType;
      }
      // On-demand blanking: leave remaining budget unused instead of stuffing unrelated symbols
    }

    const injectedTokens =
      tier === 'full'
        ? effRawTokens
        : tier === 'skeleton'
          ? effSkelTokens
          : tier === 'map'
            ? node.mapTokens
            : 0;

    plansMap.set(node.id, {
      node,
      tier,
      override,
      hopDistance: hop,
      relevanceScore,
      isFocal,
      injectedTokens,
      reason,
    });
  }

  // Preserve original file/line order for initial pass
  const baseNodePlans = nodes.map((n) => plansMap.get(n.id)!);

  // 5. High-Complexity Cluster Detection + Proactive Discovery MCP `expand_skeleton_cluster` Flow
  const { clusters, complexityByNodeId } = detectHighComplexityClusters(
    workspace,
    baseNodePlans,
    focalIds,
    locale,
  );
  const remainingBudgetForExpansion = remainingBudget;

  const filteredClusters = hasDefinerFiles
    ? clusters.filter((c) => {
        const cNode = nodeById.get(c.hubNodeId);
        return Boolean(cNode && definerFileIds.has(cNode.fileId));
      })
    : clusters;

  let expandedIds: string[] = [];
  let updatedClusters = clusters;
  let toolCallRecord: McpToolInvocationRecord | null = null;

  if (proactiveExpandedIds !== undefined) {
    const validSet = new Set(proactiveExpandedIds);
    expandedIds = clusters.filter((c) => validSet.has(c.hubNodeId)).map((c) => c.hubNodeId);
    const expandedSet = new Set(expandedIds);
    updatedClusters = clusters.map((c) => ({
      ...c,
      resolvedByMcp: expandedSet.has(c.hubNodeId),
      currentTier: expandedSet.has(c.hubNodeId) ? ('full' as const) : c.currentTier,
    }));
    toolCallRecord =
      proactiveToolCall ??
      (clusters.length > 0 && !autoExpandClusters
        ? invokeSkeletonExpansionMcpTool({
            clusters,
            remainingBudget,
            autoExpandEnabled: false,
            triggerMode: 'proactive-discovery',
            locale,
          }).toolCallRecord
        : null);
  } else {
    const expansionResult = invokeSkeletonExpansionMcpTool({
      clusters: filteredClusters,
      remainingBudget,
      autoExpandEnabled: autoExpandClusters,
      triggerMode: 'proactive-discovery',
      locale,
    });
    expandedIds = expansionResult.expandedNodeIds;
    updatedClusters = expansionResult.updatedClusters;
    toolCallRecord = expansionResult.toolCallRecord;
  }

  const autoExpandedSet = new Set(expandedIds);

  for (const id of autoExpandedSet) {
    const plan = plansMap.get(id);
    if (!plan) continue;
    plan.tier = 'full';
    plan.injectedTokens = getEffectiveRawTokens(plan.node);
    plan.autoExpanded = true;
    plan.reason = eng.reasonAutoExpanded;
  }

  const nodePlans = nodes.map((n) => {
    const plan = plansMap.get(n.id)!;
    return {
      ...plan,
      complexityScore: complexityByNodeId.get(n.id) ?? 0,
    };
  });

  const countsByTier: Record<NodeTier, number> = {
    full: 0,
    skeleton: 0,
    map: 0,
    excluded: 0,
  };
  for (const p of nodePlans) {
    countsByTier[p.tier]++;
  }

  const fullBlocks = nodePlans.filter((p) => p.tier === 'full');
  const skeletonBlocks = nodePlans.filter((p) => p.tier === 'skeleton');
  const mapBlocks = nodePlans.filter((p) => p.tier === 'map');

  // State B: Non-empty query with 0 matches (and no manual overrides) -> warn agent & return repository file tree
  if (trimmedQuery !== '' && fullBlocks.length === 0 && skeletonBlocks.length === 0 && mapBlocks.length === 0) {
    const treeLines = buildRepositoryFileTree(activeFiles, 1800);
    const packetSections: string[] = [
      `<context_slice mode="file_tree_zero_matches" version="${APP_VERSION.replace(/^v/, '')}"${excludedAttr} intent="${intent}" query="${escapeXmlAttr(query)}">`,
      `  <note>WARNING: 0 matches found for query "${escapeXmlText(query)}". Do NOT guess code from this file tree alone—pick valid file paths or symbol names from the tree below and call context_slice again.</note>`,
      '  <repository_file_tree>',
      ...treeLines,
      '  </repository_file_tree>',
      '</context_slice>',
    ];
    const assembledPacket = packetSections.join('\n');
    const totalInjectedTokens = estimateTokens(assembledPacket);
    return {
      nodePlans,
      focalNodeIds: [],
      totalInjectedTokens,
      budgetTokens,
      budgetUtilizationPercent:
        budgetTokens > 0 ? Math.min(999, Number(((totalInjectedTokens / budgetTokens) * 100).toFixed(1))) : 0,
      overBudget: totalInjectedTokens > budgetTokens,
      countsByTier: { full: 0, skeleton: 0, map: 0, excluded: nodes.length },
      metrics: {
        rawRepoTokens: totalRawTokens,
        slicedCodeTokens: totalInjectedTokens,
        codeReductionPercent:
          totalRawTokens > 0
            ? Math.max(0, Number((((totalRawTokens - totalInjectedTokens) / totalRawTokens) * 100).toFixed(1)))
            : 0,
        traditionalSkillAndMcpTax: 4850,
        traditionalMultiTurnReadBloat: Math.round(totalRawTokens * 1.15),
        traditionalTotalTokens: 4850 + Math.round(totalRawTokens * 1.15),
        thinMcpSchemaTax: 185,
        thinMcpTotalTokens: 185 + totalInjectedTokens,
        zeroTaxSchemaOverhead: 0,
        zeroMcpRuleTax: 42,
        zeroTaxTotalTokens: totalInjectedTokens,
        netSavingsVsTraditionalPercent: 0,
      },
      assembledPacket,
      detectedClusters: [],
      autoExpandedNodeIds: [],
      autoExpansionToolCall: null,
      remainingBudgetForExpansion: budgetTokens,
    };
  }

  // Group output cleanly per file with <file path="..." total_lines="..." shown_lines="...">
  const fileById = new Map(activeFiles.map((f) => [f.id, f]));
  const fullStart1EndLine = new Map<string, number>();
  const coveredRangesByFile = new Map<string, Array<[number, number]>>();
  const addCoveredRange = (fileId: string, start: number, end: number) => {
    const arr = coveredRangesByFile.get(fileId) ?? [];
    arr.push([start, end]);
    coveredRangesByFile.set(fileId, arr);
  };

  for (const p of fullBlocks) {
    const win = configWindowByNodeId.get(p.node.id);
    if (win) {
      for (const [s, e] of win.ranges) {
        addCoveredRange(p.node.fileId, s, e);
        if (s === 1) {
          fullStart1EndLine.set(p.node.fileId, Math.max(fullStart1EndLine.get(p.node.fileId) ?? 0, e));
        }
      }
    } else {
      addCoveredRange(p.node.fileId, p.node.startLine, p.node.endLine);
      if (p.node.startLine === 1) {
        fullStart1EndLine.set(
          p.node.fileId,
          Math.max(fullStart1EndLine.get(p.node.fileId) ?? 0, p.node.endLine),
        );
      }
    }
  }
  for (const p of skeletonBlocks) {
    if (p.node.skeletonCode === p.node.fullCode) {
      addCoveredRange(p.node.fileId, p.node.startLine, p.node.endLine);
    }
  }

  const seenFileIds: string[] = [];
  const seenFileSet = new Set<string>();
  for (const p of [...fullBlocks, ...skeletonBlocks]) {
    if (!seenFileSet.has(p.node.fileId)) {
      seenFileSet.add(p.node.fileId);
      seenFileIds.push(p.node.fileId);
    }
  }

  // Scheme D: Bounded Top-20 Candidate 5-Gram Shingling Near-Duplicate Folding (Jaccard >= 0.7)
  const stubDemotedByFileId = new Map<string, string>();
  if (seenFileIds.length >= 2) {
    const topCandidateIds = seenFileIds.slice(0, 20);
    const maxScoreByFileId = new Map<string, number>();
    for (const fId of topCandidateIds) {
      let mx = 0;
      for (const p of [...fullBlocks, ...skeletonBlocks]) {
        if (p.node.fileId === fId && p.relevanceScore > mx) mx = p.relevanceScore;
      }
      maxScoreByFileId.set(fId, mx);
    }
    const shingleOrder = [...topCandidateIds].sort((a, b) => {
      const defA = definerFileIds.has(a) ? 0 : 1;
      const defB = definerFileIds.has(b) ? 0 : 1;
      if (defA !== defB) return defA - defB;
      return (maxScoreByFileId.get(b) ?? 0) - (maxScoreByFileId.get(a) ?? 0);
    });
    const keptShingles: Array<{ path: string; sig: Set<number> }> = [];
    for (const fId of shingleOrder) {
      const f = fileById.get(fId);
      if (!f) continue;
      const sig = compute5GramShingles(f.content);
      if (sig.size === 0) continue;
      const isProtected = definerFileIds.has(fId) || fullBlocks.some((p) => p.node.fileId === fId && (overrides[p.node.id] === 'full' || validPinnedIds.includes(p.node.id)));
      if (!isProtected) {
        let dupWinner: string | null = null;
        for (const kept of keptShingles) {
          if (jaccardSimilarity(sig, kept.sig) >= 0.7) {
            dupWinner = kept.path;
            break;
          }
        }
        if (dupWinner) {
          stubDemotedByFileId.set(fId, dupWinner);
          continue;
        }
      }
      keptShingles.push({ path: f.path, sig });
    }
  }

  const headerByFile = new Map<string, { endLine: number; header: string }>();
  for (const fileId of seenFileIds) {
    if (stubDemotedByFileId.has(fileId)) continue;
    const file = fileById.get(fileId);
    if (!file || PLAIN_TEXT_CONFIG_EXT_RE.test(file.path) || DOC_EXT_RE.test(file.path)) continue;
    // Prevent duplicate header when a module skeleton starting at line 1 is already emitted
    const hasStart1ModuleSkel = skeletonBlocks.some(
      (p) => p.node.fileId === fileId && p.node.kind === 'module' && p.node.startLine === 1,
    );
    if (hasStart1ModuleSkel) continue;
    const hdr = extractFileHeader(file.content);
    if (!hdr) continue;
    const coveredEnd = fullStart1EndLine.get(fileId) ?? 0;
    if (coveredEnd >= hdr.endLine) continue;
    headerByFile.set(fileId, hdr);
  }

  const footerByFile = new Map<string, { startLine: number; endLine: number; footer: string; chunks: FileFooterChunk[] }>();
  for (const fileId of seenFileIds) {
    if (stubDemotedByFileId.has(fileId)) continue;
    const file = fileById.get(fileId);
    if (!file || PLAIN_TEXT_CONFIG_EXT_RE.test(file.path) || DOC_EXT_RE.test(file.path)) continue;
    if (!directCoreFileIds.has(fileId)) continue;
    const hasUnfullNode = nodePlans.some((p) => p.node.fileId === fileId && p.tier !== 'full');
    const ranges = coveredRangesByFile.get(fileId) ?? [];
    const wholeFileCovered = ranges.some(([s, e]) => s <= 1 && e >= file.lineCount);
    if (!hasUnfullNode && wholeFileCovered) continue;

    const ftr = extractFileFooter(file.content);
    if (!ftr) continue;
    const hdrEnd = headerByFile.get(fileId)?.endLine ?? 0;
    const uncoveredChunks = ftr.chunks.filter(
      (c) =>
        c.startLine > hdrEnd &&
        !ranges.some(([s, e]) => c.startLine >= s && c.endLine <= e),
    );
    if (uncoveredChunks.length > 0) {
      footerByFile.set(fileId, {
        startLine: uncoveredChunks[0].startLine,
        endLine: uncoveredChunks[uncoveredChunks.length - 1].endLine,
        footer: uncoveredChunks.map((c) => c.text).join('\n'),
        chunks: uncoveredChunks,
      });
    }
  }

  const packetSections: string[] = [];
  packetSections.push(
    `<context_slice mode="progressive-structural-slice" version="${APP_VERSION.replace(/^v/, '')}"${excludedAttr} budget="${budgetTokens}" intent="${intent}">`,
  );

  for (const fileId of seenFileIds) {
    const file = fileById.get(fileId);
    if (!file) continue;
    if (stubDemotedByFileId.has(fileId)) {
      const winner = stubDemotedByFileId.get(fileId)!;
      const stubLine = Math.max(1, file.lineCount);
      packetSections.push(`  <file path="${escapeXmlAttr(file.path)}" total_lines="${file.lineCount}" shown_lines="1-1">`);
      packetSections.push(`    <stub path="${escapeXmlAttr(file.path)}" note="${escapeXmlAttr(`near-duplicate of ${winner}`)}" lines="1-${stubLine}"/>`);
      packetSections.push('  </file>');
      continue;
    }

    const rawFileFulls = fullBlocks.filter((p) => p.node.fileId === fileId);
    const rawFileSkels0 = skeletonBlocks.filter((p) => p.node.fileId === fileId);
    // Prevent duplicate lines in .md/doc files when both fenced symbol nodes and whole-file module exist
    const hasNonModuleFull = rawFileFulls.some((p) => p.node.kind !== 'module');
    const hasNonModuleAny = hasNonModuleFull || rawFileSkels0.some((p) => p.node.kind !== 'module');
    const hasModuleFull = rawFileFulls.some((p) => p.node.kind === 'module');
    const fileFulls = intent === 'symbol' && hasNonModuleFull
      ? rawFileFulls.filter((p) => p.node.kind !== 'module')
      : intent === 'text' && hasModuleFull
        ? rawFileFulls.filter((p) => p.node.kind === 'module')
        : rawFileFulls;
    const rawFileSkels = (intent === 'symbol' && hasNonModuleAny)
      ? rawFileSkels0.filter((p) => p.node.kind !== 'module')
      : (intent === 'text' && hasModuleFull)
        ? rawFileSkels0.filter((p) => p.node.kind === 'module')
        : rawFileSkels0;
    const fullClasses = fileFulls.filter((p) => p.node.kind === 'class').map((p) => p.node);
    const structuralClasses = [...fileFulls, ...rawFileSkels]
      .filter((p) => p.node.kind === 'class' && (p.tier === 'full' || file.language === 'python' || !p.node.skeletonCode.includes('lines folded */ }')))
      .map((p) => p.node);
    const fileSkels = rawFileSkels.filter(
      (p) =>
        !(
          p.node.kind === 'method' &&
          (fullClasses.some((cls) => isChildMethodOf(p.node, cls)) ||
            structuralClasses.some((cls) => isChildMethodOf(p.node, cls)))
        ),
    );
    const hdr = headerByFile.get(fileId);
    const ftr = footerByFile.get(fileId);

    const shownRanges: Array<[number, number]> = [];
    if (hdr) shownRanges.push([1, hdr.endLine]);
    for (const p of fileFulls) {
      const win = configWindowByNodeId.get(p.node.id);
      if (win) shownRanges.push(...win.ranges);
      else shownRanges.push([p.node.startLine, p.node.endLine]);
    }
    for (const p of fileSkels) {
      const win = configWindowByNodeId.get(p.node.id);
      if (win) shownRanges.push(...win.ranges);
      else shownRanges.push([p.node.startLine, p.node.endLine]);
    }
    if (ftr) {
      for (const c of ftr.chunks) shownRanges.push([c.startLine, c.endLine]);
    }

    const shownLinesAttr = formatShownLines(shownRanges);
    packetSections.push(
      `  <file path="${escapeXmlAttr(file.path)}" total_lines="${file.lineCount}" shown_lines="${shownLinesAttr}">`,
    );

    if (hdr) {
      packetSections.push(`    <file_header lines="1-${hdr.endLine}">`);
      packetSections.push(hdr.header);
      packetSections.push('    </file_header>');
    }

    const combinedBlocks = [
      ...fileSkels.map((p) => ({ kind: 'skeleton' as const, plan: p })),
      ...fileFulls.map((p) => ({ kind: 'full' as const, plan: p })),
    ].sort((a, b) => a.plan.node.startLine - b.plan.node.startLine);

    for (const entry of combinedBlocks) {
      const p = entry.plan;
      const win = configWindowByNodeId.get(p.node.id);
      const scoreAttr = ` score="${p.relevanceScore.toFixed(1)}"`;
      const defStrengthAttr = isStructuralDefNode(p.node)
        ? ` def_strength="${p.node.defStrength === 'fenced' ? 'fenced' : 'parsed'}"`
        : '';
      if (entry.kind === 'skeleton') {
        let skelBody = win ? win.windowedCode : p.node.skeletonCode;
        if (!win && p.node.kind === 'class' && file.language === 'python') {
          const expandedChildRanges = fileFulls
            .filter(
              (fp) =>
                fp.node.kind === 'method' &&
                fp.node.name.startsWith(`${p.node.name}.`),
            )
            .map((fp) => ({
              name: fp.node.name,
              startLine: fp.node.startLine,
              endLine: fp.node.endLine,
            }));
          if (expandedChildRanges.length > 0) {
            skelBody = buildPythonClassSkeleton(p.node.fullCode, p.node.startLine, expandedChildRanges);
          }
        }
        const skelLinesAttr = win ? formatShownLines(win.ranges) : `${p.node.startLine}-${p.node.endLine}`;
        packetSections.push(
          `    <skeleton symbol="${escapeXmlAttr(p.node.name)}" lines="${skelLinesAttr}"${defStrengthAttr} note="${escapeXmlAttr(p.reason)}"${scoreAttr}>`,
        );
        packetSections.push(skelBody);
        packetSections.push('    </skeleton>');
      } else {
        const tag = p.autoExpanded ? ' autoExpanded="true"' : '';
        const linesAttr = win ? formatShownLines(win.ranges) : `${p.node.startLine}-${p.node.endLine}`;
        packetSections.push(
          `    <focal symbol="${escapeXmlAttr(p.node.name)}" lines="${linesAttr}"${tag}${defStrengthAttr}${scoreAttr}>`,
        );
        packetSections.push(win ? win.windowedCode : p.node.fullCode);
        packetSections.push('    </focal>');
      }
    }

    if (ftr) {
      packetSections.push(`    <file_footer lines="${ftr.startLine}-${ftr.endLine}">`);
      packetSections.push(ftr.footer);
      packetSections.push('    </file_footer>');
    }

    packetSections.push('  </file>');
  }

  if (mapBlocks.length > 0) {
    packetSections.push('  <repo_symbol_map>');
    for (const p of mapBlocks) {
      const fTotal = fileById.get(p.node.fileId)?.lineCount ?? p.node.endLine;
      packetSections.push(
        `    <file path="${escapeXmlAttr(p.node.filePath)}" total_lines="${fTotal}" shown_lines="${p.node.startLine}-${p.node.endLine}">`,
      );
      packetSections.push(`      ${p.node.kind} ${p.node.name}`);
      packetSections.push('    </file>');
    }
    packetSections.push('  </repo_symbol_map>');
  }

  packetSections.push('</context_slice>');
  const assembledPacket = packetSections.join('\n');
  const totalInjectedTokens = estimateTokens(assembledPacket);

  const codeReductionPercent =
    totalRawTokens > 0
      ? Math.max(0, Number((((totalRawTokens - totalInjectedTokens) / totalRawTokens) * 100).toFixed(1)))
      : 0;

  // Protocol & Skill Context Tax Benchmark (per-turn overhead + raw read bloat)
  const traditionalSkillAndMcpTax = 4850;
  const traditionalMultiTurnReadBloat = Math.round(totalRawTokens * 1.15);
  const traditionalTotalTokens = traditionalSkillAndMcpTax + traditionalMultiTurnReadBloat;

  const thinMcpSchemaTax = 185;
  const thinMcpTotalTokens = thinMcpSchemaTax + totalInjectedTokens;

  const zeroTaxSchemaOverhead = 0;
  const zeroMcpRuleTax = 42;
  const zeroTaxTotalTokens = totalInjectedTokens;

  const netSavingsVsTraditionalPercent =
    traditionalTotalTokens > 0
      ? Math.max(
          0,
          Number((((traditionalTotalTokens - zeroTaxTotalTokens) / traditionalTotalTokens) * 100).toFixed(1)),
        )
      : 0;

  const metrics: ProtocolComparisonMetrics = {
    rawRepoTokens: totalRawTokens,
    slicedCodeTokens: totalInjectedTokens,
    codeReductionPercent,
    traditionalSkillAndMcpTax,
    traditionalMultiTurnReadBloat,
    traditionalTotalTokens,
    thinMcpSchemaTax,
    thinMcpTotalTokens,
    zeroTaxSchemaOverhead,
    zeroMcpRuleTax,
    zeroTaxTotalTokens,
    netSavingsVsTraditionalPercent,
  };

  return {
    nodePlans,
    focalNodeIds: focalIds,
    totalInjectedTokens,
    budgetTokens,
    budgetUtilizationPercent:
      budgetTokens > 0 ? Math.min(999, Number(((totalInjectedTokens / budgetTokens) * 100).toFixed(1))) : 0,
    overBudget: totalInjectedTokens > budgetTokens,
    countsByTier,
    metrics,
    assembledPacket,
    detectedClusters: updatedClusters,
    autoExpandedNodeIds: expandedIds,
    autoExpansionToolCall: toolCallRecord,
    remainingBudgetForExpansion,
  };
}
