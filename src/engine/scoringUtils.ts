import { tokenizeCJK2gram, UNSEGMENTED_SCRIPT_RE } from './cjkTokenizer';

export const ENGLISH_CONVERSATIONAL_STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am',
  'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'as', 'into', 'about',
  'how', 'why', 'what', 'when', 'where', 'who', 'which', 'whom', 'whose',
  'can', 'could', 'would', 'should', 'will', 'shall', 'may', 'might', 'must',
  'do', 'does', 'did', 'done', 'doing', 'have', 'has', 'had', 'having',
  'please', 'pls', 'help', 'me', 'my', 'we', 'our', 'you', 'your', 'they', 'their',
  'it', 'its', 'this', 'that', 'these', 'those', 'there', 'here',
  'and', 'or', 'but', 'so', 'than', 'too', 'very', 'just', 'only', 'also',
  'fix', 'modify', 'want', 'need', 'tell',
  'work', 'works', 'working', 'worked',
  'make', 'makes', 'making', 'made',
  'get', 'gets', 'getting', 'got',
  'set', 'sets', 'setting',
  'use', 'uses', 'using', 'used',
  'find', 'finds', 'finding', 'found',
  'show', 'shows', 'showing', 'shown',
  'know', 'knows', 'knowing', 'knew',
  'think', 'thinks', 'thinking', 'thought',
  'like', 'likes', 'liking', 'liked',
  'go', 'goes', 'going', 'went', 'gone',
  'come', 'comes', 'coming', 'came',
  'take', 'takes', 'taking', 'took', 'taken',
  'give', 'gives', 'giving', 'gave', 'given',
  'see', 'sees', 'seeing', 'saw', 'seen',
  'look', 'looks', 'looking', 'looked',
  'seem', 'seems', 'seeming', 'seemed',
  'try', 'tries', 'trying', 'tried',
  'help', 'helps', 'helping', 'helped',
  'please', 'thanks', 'thank', 'ok', 'okay',
  'yes', 'no', 'not', 'just', 'only', 'also', 'really', 'actually', 'basically',
  'simply', 'maybe', 'perhaps', 'probably', 'definitely', 'certainly',
  'wrong', 'problem', 'issue', 'error', 'bug', 'question',
  'some', 'any', 'all', 'most', 'more', 'less', 'much', 'many', 'few',
  'one', 'two', 'first', 'last', 'next', 'new', 'old', 'good', 'bad', 'right',
]);

export const SYNTAX_NOISE_WORDS = new Set([
  'class', 'def', 'function', 'func', 'fn', 'struct', 'interface', 'type', 'enum',
  'const', 'let', 'var', 'async', 'await', 'import', 'export', 'return',
  'public', 'private', 'protected', 'static',
]);

export const ZH_CONVERSATIONAL_STOPWORDS_RE =
  /為什麼|为什么|怎麼樣|怎么样|怎麼|怎么|如何|請幫我|请帮我|幫我|帮我|請問|请问|修改|更改|調整|调整|一下|什麼|什么|這個|这个|那個|那个|哪裡|哪里|處理|邏輯|功能|程式|負責|相關|流程|應該|可能|需要|想要|請|幫|看|找|做|用|有|沒有|可以|會|要|想|讓|把|被|給|跟|與|及|或|但|所以|因為|如果|雖然|然后|就|也|都|還|已經|還沒|問題|錯誤|bug|一下下|等等|[的了嗎呢啊吧著着過把被給跟與及做這那]|ですか|ますか|について|どのように|どうして|なぜ|ください|お願い|해주세요|하세요|입니다|습니다|어떻게|무엇/gu;

export const RESOURCE_FILE_TOKENS = new Set([
  'asset', 'assets',
  'catalog', 'catalogs',
  'icon', 'icons',
  'locale', 'locales',
  'i18n', 'l10n',
  'fixture', 'fixtures',
  'mock', 'mocks', '__mocks__',
  'translation', 'translations',
]);

const RESOURCE_QUERY_RE =
  /\b(assets?|catalogs?|icons?|locales?|i18n|l10n|fixtures?|mocks?|translations?)\b|圖示|图标|語系|语系|本地化|翻譯|翻译|假資料|假数据|資源|资源/i;

export type FileRole = 'source' | 'doc' | 'test' | 'data';

export const PURE_DATA_EXT_RE =
  /\.(json|jsonc|json5|csv|tsv|yaml|yml|toml|xml|ini|cfg|conf|properties|lock|ndjson|jsonl)$/i;

export const LOCKFILE_NAME_RE =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|Gemfile\.lock|composer\.lock|go\.sum|Podfile\.lock|packages\.lock\.json|uv\.lock|flake\.lock|mix\.lock)$/i;

export const DOC_FILE_EXT_RE = /\.(md|mdx|markdown|rst|adoc|asciidoc|txt)$/i;
export const DOC_FILE_PATH_RE =
  /(^|\/)(docs?|documentation|wiki|guides?)\/|(^|\/)(README|CHANGELOG|HISTORY|CONTRIBUTING|CHANGES|RELEASES|MIGRATION|UPGRADING|AUTHORS|NOTICE|LICENSE)([^/]*)$/i;
export const TEST_FILE_PATH_RE =
  /(^|\/)(tests?|__tests__|spec|specs|testing|fixtures?|benchmarks?|examples?|samples?)\/|(\.|_)(test|spec)\.[^/]+$|(^|\/)test_[^/]+\.[^/]+$/i;

// ============== File Size Thresholds ==============
export const FILE_SIZE_THRESHOLD_BYTES = 200 * 1024; // 200 KB
export const FILE_LINE_THRESHOLD = 2000;

// Translation file extensions that should be fast-path processed when large
export const TRANSLATION_EXT_RE = /\.(po|pot|mo|po\.[a-z]{2})$/i;

export function isLargeDataFile(filePath: string, sizeBytes: number): boolean {
  const norm = filePath.toLowerCase();
  // Check for large JSON, CSV, YAML, PO files, etc.
  if (sizeBytes > FILE_SIZE_THRESHOLD_BYTES) return true;
  // Also trigger for files with translation extensions regardless of size
  if (TRANSLATION_EXT_RE.test(norm)) return true;
  return false;
}

export function isPureDataOrLockFile(filePath: string): boolean {
  const norm = String(filePath || '').replace(/\\/g, '/');
  if (!norm) return false;
  return PURE_DATA_EXT_RE.test(norm) || LOCKFILE_NAME_RE.test(norm);
}

export function classifyFileRole(filePath: string): FileRole {
  const norm = String(filePath || '').replace(/\\/g, '/');
  if (isPureDataOrLockFile(norm)) return 'data';
  if (DOC_FILE_EXT_RE.test(norm) || DOC_FILE_PATH_RE.test(norm)) return 'doc';
  if (TEST_FILE_PATH_RE.test(norm)) return 'test';
  return 'source';
}

export function doesQueryNameDataFile(rawQuery: string, filePath: string): boolean {
  const q = String(rawQuery || '').trim().toLowerCase();
  const norm = String(filePath || '').replace(/\\/g, '/').toLowerCase();
  if (!q || !norm) return false;
  const baseName = norm.split('/').pop() ?? norm;
  const stem = baseName.replace(/\.[^.]+$/, '');
  if (baseName.length >= 4 && q.includes(baseName)) return true;
  if (stem.length >= 3 && q === stem) return true;
  const extMatch = baseName.match(/\.([a-z0-9]+)$/);
  const ext = extMatch ? extMatch[1] : '';
  if (ext && new RegExp(`\\b${ext}\\b`, 'i').test(q) && stem.length >= 3) {
    const stemWords = splitIdentifierWords(stem);
    if (stemWords.some((w) => w.length >= 3 && q.includes(w))) return true;
  }
  return false;
}

/**
 * Zero-dependency BPE-aligned token estimator mirroring tiktoken (cl100k_base heuristics).
 * Splits identifiers into subword chunks (~3.5-3.8 chars per token), handles CJK characters,
 * punctuation, and whitespace efficiently with zero external library dependencies.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let tokens = 0;
  const chunks = text.match(/[A-Za-z_][A-Za-z0-9_]*|[0-9]+|[^\sA-Za-z0-9_]|\s+/g);
  if (!chunks) return Math.ceil(text.length / 4);

  for (const chunk of chunks) {
    if (/^\s+$/.test(chunk)) {
      tokens += chunk.includes('\n') ? 1.0 : 0.35;
    } else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(chunk)) {
      if (chunk.length <= 4) {
        tokens += 1;
      } else {
        tokens += Math.ceil(chunk.length / 2.5);
      }
    } else if (/^[0-9]+$/.test(chunk)) {
      tokens += Math.max(1, Math.ceil(chunk.length / 2.5));
    } else {
      const codePoint = chunk.charCodeAt(0);
      if (codePoint >= 128) {
        tokens += 1.6;
      } else {
        tokens += 1.0;
      }
    }
  }
  return Math.max(1, Math.round(tokens));
}

export function mergeLineRanges(ranges: Array<[number, number]>): Array<[number, number]> {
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

export interface CompactWindowSlice {
  windowedCode: string;
  ranges: Array<[number, number]>;
  tokens: number;
  isFolded: boolean;
}

function clampSingleLineLength(line: string, maxChars = 280): string {
  if (line.length <= maxChars) return line;
  return `${line.slice(0, maxChars - 24)} ... [line truncated]`;
}

/**
 * Compact windowing for pure data / config / lock files (>100 lines or oversized single-line payloads).
 * Emits tiny +/-radius windows around the highest-scoring matched lines, strictly capped at `maxTokens`.
 */
export function sliceDataFileWindow(
  content: string,
  queryTerms: string[],
  radius = 4,
  maxTokens = 320,
  maxWindows = 3,
): CompactWindowSlice {
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n');
  const totalLines = lines.length;
  const effMaxTokens = Math.max(40, maxTokens);

  const scoredHits: Array<{ line: number; hits: number }> = [];
  if (queryTerms.length > 0) {
    for (let i = 0; i < lines.length; i++) {
      const lower = lines[i].toLowerCase();
      let hits = 0;
      for (const term of queryTerms) {
        if (lower.includes(term)) hits++;
      }
      if (hits > 0) scoredHits.push({ line: i + 1, hits });
    }
  }

  scoredHits.sort((a, b) => b.hits - a.hits || a.line - b.line);
  const pickedLines: number[] = [];
  const minGap = radius * 2 + 2;
  for (const h of scoredHits) {
    if (pickedLines.some((ln) => Math.abs(ln - h.line) < minGap)) continue;
    pickedLines.push(h.line);
    if (pickedLines.length >= maxWindows) break;
  }

  const rawRanges: Array<[number, number]> =
    pickedLines.length > 0
      ? pickedLines.map((ln) => [Math.max(1, ln - radius), Math.min(totalLines, ln + radius)])
      : [[1, Math.min(totalLines, Math.max(5, radius * 2 + 1))]];

  const merged = mergeLineRanges(rawRanges);
  const contentBudget = Math.max(24, effMaxTokens - 24);
  const parts: string[] = [];
  const usedRanges: Array<[number, number]> = [];
  let accTokens = 0;

  for (let idx = 0; idx < merged.length; idx++) {
    const [s, e] = merged[idx];
    const sliceLines: string[] = [];
    let endWritten = s - 1;
    for (let ln = s; ln <= e; ln++) {
      const rawLine = lines[ln - 1] ?? '';
      const candidate = clampSingleLineLength(rawLine, 280);
      const tk = estimateTokens(candidate);
      if (accTokens + tk > contentBudget && sliceLines.length > 0) break;
      sliceLines.push(candidate);
      accTokens += tk;
      endWritten = ln;
    }
    if (sliceLines.length === 0) break;
    if (idx > 0 && usedRanges.length > 0) {
      const prevEnd = usedRanges[usedRanges.length - 1][1];
      if (s > prevEnd + 1) {
        parts.push(`// ... lines ${prevEnd + 1}-${s - 1} omitted ...`);
      }
    }
    parts.push(sliceLines.join('\n'));
    usedRanges.push([s, endWritten]);
    if (accTokens >= contentBudget) break;
  }

  if (usedRanges.length === 0 && lines.length > 0) {
    const fallbackLine = clampSingleLineLength(lines[0], Math.max(80, Math.min(240, effMaxTokens * 2)));
    parts.push(fallbackLine);
    usedRanges.push([1, 1]);
  }

  const lastShown = usedRanges.length > 0 ? usedRanges[usedRanges.length - 1][1] : 0;
  if (lastShown < totalLines) {
    parts.push(`// ... ${totalLines - lastShown} more data lines omitted (pure data file capped) ...`);
  }

  let windowedCode = parts.join('\n');
  let tk = estimateTokens(windowedCode);
  if (tk > effMaxTokens) {
    const outLines = windowedCode.split('\n');
    while (outLines.length > 1 && estimateTokens(outLines.join('\n')) > effMaxTokens) {
      outLines.pop();
    }
    windowedCode = outLines.join('\n');
    tk = estimateTokens(windowedCode);
  }

  return {
    windowedCode,
    ranges: usedRanges.length > 0 ? usedRanges : [[1, 1]],
    tokens: tk,
    isFolded: lastShown < totalLines || (usedRanges.length > 0 && usedRanges[0][0] > 1),
  };
}

/**
 * Query-focused focal windowing & excess folding when even high-priority focal content
 * exceeds the available token budget. Always keeps signature/declaration lines plus the
 * deepest/highest-scoring query-hit windows, inserting clear fold markers.
 */
export function sliceFocalWindow(
  fullCode: string,
  startLine: number,
  queryTerms: string[],
  maxTokens: number,
): CompactWindowSlice {
  const text = String(fullCode || '');
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const fullEndLine = startLine + Math.max(0, lines.length - 1);
  const rawTk = estimateTokens(text);

  if (rawTk <= maxTokens || lines.length <= 4) {
    return {
      windowedCode: text,
      ranges: [[startLine, fullEndLine]],
      tokens: rawTk,
      isFolded: false,
    };
  }

  const effMaxTokens = Math.max(60, maxTokens);
  const headerBudget = Math.max(40, Math.min(Math.floor(effMaxTokens * 0.28), 320));
  const maxHeaderLines = Math.min(lines.length, 18);
  let headerEndRel = 0; // inclusive 0-based
  let headerTk = 0;
  let seenDeclLine = false;
  for (let i = 0; i < maxHeaderLines; i++) {
    const lt = lines[i].trim();
    const tk = estimateTokens(lines[i]);
    if (headerTk + tk > headerBudget && i > 0) break;
    headerTk += tk;
    headerEndRel = i;
    if (lt && !lt.startsWith('//') && !lt.startsWith('#') && !lt.startsWith('/*') && !lt.startsWith('*') && !lt.startsWith('@')) {
      seenDeclLine = true;
      if (lt.includes('{') || lt.endsWith(':') || lt.endsWith(')')) {
        break;
      }
    }
    if (seenDeclLine && i >= 6) break;
  }

  // Score body lines after headerEndRel for query hits + nested method/function signatures
  const scoredBody: Array<{ relIdx: number; score: number }> = [];
  const declHintRe = /^\s*(?:public|private|protected|internal|override|suspend|open|inline|async|export|def|func|fn|fun|function|class|struct)\b/;
  for (let i = headerEndRel + 1; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const lower = raw.toLowerCase();
    let sc = 0;
    for (const term of queryTerms) {
      if (lower.includes(term)) sc += 3;
    }
    if (sc > 0 && declHintRe.test(raw)) sc += 2;
    if (sc > 0) scoredBody.push({ relIdx: i, score: sc });
  }

  scoredBody.sort((a, b) => b.score - a.score || a.relIdx - b.relIdx);
  const radius = effMaxTokens >= 1800 ? 10 : effMaxTokens >= 800 ? 6 : 3;
  const maxHitCenters = effMaxTokens >= 1800 ? 6 : effMaxTokens >= 800 ? 4 : 2;
  const pickedCenters: number[] = [];
  for (const cand of scoredBody) {
    if (pickedCenters.some((c) => Math.abs(c - cand.relIdx) < radius * 2 + 2)) continue;
    pickedCenters.push(cand.relIdx);
    if (pickedCenters.length >= maxHitCenters) break;
  }

  const rawRanges: Array<[number, number]> = [[startLine, startLine + headerEndRel]];
  if (pickedCenters.length > 0) {
    for (const c of pickedCenters) {
      const s = startLine + Math.max(headerEndRel + 1, c - radius);
      const e = startLine + Math.min(lines.length - 1, c + radius);
      rawRanges.push([s, e]);
    }
  } else if (headerEndRel + 1 < lines.length) {
    const fallbackEnd = Math.min(lines.length - 1, headerEndRel + Math.max(4, radius * 2));
    rawRanges.push([startLine + headerEndRel + 1, startLine + fallbackEnd]);
  }

  const merged = mergeLineRanges(rawRanges);
  const reserveNoteTk = 42;
  const bodyTokenLimit = Math.max(40, effMaxTokens - reserveNoteTk);
  const parts: string[] = [];
  const usedRanges: Array<[number, number]> = [];
  let accTokens = 0;

  for (let idx = 0; idx < merged.length; idx++) {
    const [s, e] = merged[idx];
    const sliceLines: string[] = [];
    let endWritten = s - 1;
    for (let absLn = s; absLn <= e; absLn++) {
      const lineStr = lines[absLn - startLine];
      if (lineStr === undefined) break;
      const tk = estimateTokens(lineStr);
      if (accTokens + tk > bodyTokenLimit && (idx > 0 || sliceLines.length > 0)) break;
      sliceLines.push(lineStr);
      accTokens += tk;
      endWritten = absLn;
    }
    if (sliceLines.length === 0) continue;
    if (usedRanges.length > 0) {
      const prevEnd = usedRanges[usedRanges.length - 1][1];
      if (s > prevEnd + 1) {
        parts.push(`// ... lines ${prevEnd + 1}-${s - 1} omitted (folded to fit budget) ...`);
      }
    }
    parts.push(sliceLines.join('\n'));
    usedRanges.push([s, endWritten]);
    if (accTokens >= bodyTokenLimit) break;
  }

  const lastWritten = usedRanges.length > 0 ? usedRanges[usedRanges.length - 1][1] : startLine + headerEndRel;
  if (lastWritten < fullEndLine) {
    parts.push(`// ... lines ${lastWritten + 1}-${fullEndLine} omitted (folded to fit budget) ...`);
  }

  let windowedCode = parts.join('\n');
  let tk = estimateTokens(windowedCode);
  if (tk > effMaxTokens) {
    const outLines = windowedCode.split('\n');
    while (outLines.length > 1 && estimateTokens(outLines.join('\n')) > effMaxTokens) {
      outLines.pop();
    }
    windowedCode = outLines.join('\n');
    tk = estimateTokens(windowedCode);
  }

  return {
    windowedCode,
    ranges: usedRanges.length > 0 ? usedRanges : [[startLine, Math.min(fullEndLine, startLine + headerEndRel)]],
    tokens: tk,
    isFolded: true,
  };
}

export function computeRecommendedBudget(requiredTokens: number): number {
  if (requiredTokens <= 0) return 1000;
  const buffered = Math.ceil(requiredTokens * 1.05);
  if (buffered >= 4000) return Math.ceil(buffered / 1000) * 1000;
  return Math.ceil(buffered / 500) * 500;
}

export function formatBudgetNotice(
  usedTokenDisplay: string | number,
  budget: number,
  requiredTokens: number,
  recommendedBudget: number,
): string {
  return `[Budget Notice] Focal content exceeds current budget (used: ${usedTokenDisplay} / ${budget}, full focal context requires ~${requiredTokens} tokens). Excess sections are folded. Re-run with budget >= ${recommendedBudget} if full implementation details are required.`;
}

/**
 * Splits an identifier or file path segment on camelCase, PascalCase, snake_case,
 * kebab-case, dots, and slashes before lowercasing.
 */
export function splitIdentifierWords(ident: string): string[] {
  return ident
    .replace(/([0-9\p{Ll}])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2')
    .replace(/[_\-./:]+/gu, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !ENGLISH_CONVERSATIONAL_STOPWORDS.has(w));
}

/**
 * Extracts normalized lowercase query tokens (preserving camelCase & snake_case splitting
 * before lowercasing) plus Unicode/CJK 2-grams for unsegmented scripts.
 */
/**
 * Minimal, dictionary-free English stemmer: produces a small set of suffix-stripped
 * variants for a single (already lowercased) token. Returns [] for non-English or
 * too-short tokens. Designed to be conservative to avoid over-stemming.
 */
export function minimalStemVariants(token: string): string[] {
  const t = String(token || '').toLowerCase();
  if (t.length < 4 || !/^[a-z][a-z0-9_]*$/.test(t)) return [];
  const out = new Set<string>();
  const strip = (suffix: string, minStem = 3): string | null => {
    if (t.endsWith(suffix) && t.length - suffix.length >= minStem) {
      return t.slice(0, t.length - suffix.length);
    }
    return null;
  };
  const add = (s: string | null) => { if (s && s.length >= 3) out.add(s); };
  add(strip('ies') && (t.slice(0, -3) + 'y'));
  add(strip('es'));
  add(strip('s'));
  add(strip('ing'));
  add(strip('ed'));
  add(strip('tion'));
  add(strip('sion'));
  add(strip('ment'));
  add(strip('ness'));
  add(strip('able'));
  add(strip('ible'));
  add(strip('er'));
  add(strip('or'));
  // -ly -> base (e.g. quickly -> quick)
  add(strip('ly'));
  return Array.from(out).filter((v) => v !== t);
}

/**
 * Splits a relative path into its identifier tokens (camelCase/snake/kebab/dots/slash).
 */
export function splitPathTokens(relPath: string): string[] {
  const norm = String(relPath || '').replace(/\\/g, '/');
  const segments = norm.split('/');
  const toks = new Set<string>();
  for (const seg of segments) {
    if (!seg) continue;
    const base = seg.replace(/\.[^.]+$/, ''); // drop extension
    for (const w of splitIdentifierWords(base)) toks.add(w);
    for (const w of splitIdentifierWords(seg)) toks.add(w);
  }
  return Array.from(toks);
}

/**
 * Heuristic: is this path a demo/test/fixture/sample file?
 */
export function queryWantsTestsOrDemo(rawQuery: string): boolean {
  const q = String(rawQuery || '').toLowerCase();
  return /\b(tests?|specs?|pytest|unittest|jest|vitest|demo|example|fixture|sample|benchmark)\b/.test(q) ||
    /測試|测试|範例|示例|測試資料/.test(q);
}

export function isDemoOrFixturePath(relPath: string): boolean {
  const p = String(relPath || '').replace(/\\/g, '/').toLowerCase();
  if (/^(public|demo|examples?|fixtures?|samples?|testdata|tests?|__tests__|spec)\//.test(p)) return true;
  if (/(^|\/)(benchmark|demo|sample|fixture|mock)[-_.]/.test(p)) return true;
  if (/\.(test|spec)\.[a-z0-9]+$/.test(p)) return true;
  return false;
}

export function extractNormalizedQueryTokens(rawQuery: string): string[] {
  const trimmed = String(rawQuery || '').trim();
  if (!trimmed) return [];

  const tokens = new Set<string>();

  // Match words BEFORE lowercasing so camelCase boundaries are preserved
  const wordParts = trimmed.match(/[\p{L}\p{M}\p{N}_]+(?:[.-][\p{L}\p{M}\p{N}_]+)*/gu) ?? [];
  for (const part of wordParts) {
    if (UNSEGMENTED_SCRIPT_RE.test(part)) continue;
    const partLower = part.toLowerCase();
    if (partLower.length >= 2 && !ENGLISH_CONVERSATIONAL_STOPWORDS.has(partLower)) {
      tokens.add(partLower);
      if (/^v\d/.test(partLower) && partLower.length >= 3) {
        tokens.add(partLower.slice(1));
      }
    }
    for (const sub of splitIdentifierWords(part)) {
      if (!UNSEGMENTED_SCRIPT_RE.test(sub)) {
        tokens.add(sub);
      }
    }
  }

  if (UNSEGMENTED_SCRIPT_RE.test(trimmed)) {
    const cleaned = trimmed.replace(ZH_CONVERSATIONAL_STOPWORDS_RE, ' ');
    if (UNSEGMENTED_SCRIPT_RE.test(cleaned)) {
      for (const tok of tokenizeCJK2gram(cleaned)) {
        tokens.add(tok);
      }
    }
  }

  // Minimal stemming: add conservative suffix-stripped variants for English tokens
  for (const tok of Array.from(tokens)) {
    if (!/^[a-z][a-z0-9_]*$/.test(tok)) continue;
    for (const v of minimalStemVariants(tok)) {
      if (!ENGLISH_CONVERSATIONAL_STOPWORDS.has(v) && !SYNTAX_NOISE_WORDS.has(v)) {
        tokens.add(v);
      }
    }
  }

  const collected = Array.from(tokens);
  const nonSyntax = collected.filter((t) => !SYNTAX_NOISE_WORDS.has(t));
  return nonSyntax.length > 0 ? nonSyntax : collected;
}

/**
 * BM25-style TF saturation:
 * - First 3 occurrences score linearly (1, 2, 3)
 * - 4th+ occurrences decay sharply and asymptotically cap strictly below 5.0
 */
export function computeSaturatedTf(count: number): number {
  if (count <= 0) return 0;
  if (count <= 3) return count;
  const extra = count - 3;
  return 3 + 2 * (extra / (extra + 4));
}

export function countOccurrences(haystackLower: string, needleLower: string): number {
  if (!haystackLower || !needleLower) return 0;
  let count = 0;
  let pos = 0;
  const step = needleLower.length;
  while (true) {
    const idx = haystackLower.indexOf(needleLower, pos);
    if (idx === -1) break;
    count++;
    pos = idx + step;
  }
  return count;
}

/**
 * Separates source code into lowercased code-identifier text, string literal text,
 * and comment text in a single linear O(N) pass.
 * Plain-text config / doc / HTML files retain full text in `codeOnlyLower` so
 * JSON keys/values and prose are not penalized as string constants.
 */
export function extractCodeAndStringChannels(
  code: string,
  isPlainOrDoc: boolean,
  filePath = '',
): {
  codeOnlyLower: string;
  stringOnlyLower: string;
  commentOnlyLower: string;
} {
  if (!code) {
    return { codeOnlyLower: '', stringOnlyLower: '', commentOnlyLower: '' };
  }
  if (isPlainOrDoc) {
    return { codeOnlyLower: code.toLowerCase(), stringOnlyLower: '', commentOnlyLower: '' };
  }

  const lowerPath = filePath.toLowerCase();
  const isHashCommentLang = /\.(py|pyw|rb|sh|bash|zsh|r|pl|pm|tf|hcl)$/i.test(lowerPath);
  const isSql = /\.sql$/i.test(lowerPath);
  const len = code.length;
  const codeChars: string[] = [];
  const strChunks: string[] = [];
  const commentChunks: string[] = [];

  let i = 0;
  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];

    // Line comment //
    if (ch === '/' && next === '/') {
      const nl = code.indexOf('\n', i + 2);
      const end = nl === -1 ? len : nl;
      commentChunks.push(code.slice(i + 2, end));
      codeChars.push(' ');
      i = end;
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      const closeIdx = end === -1 ? len : end;
      commentChunks.push(code.slice(i + 2, closeIdx));
      codeChars.push(' ');
      i = end === -1 ? len : end + 2;
      continue;
    }

    // SQL -- comment
    if (isSql && ch === '-' && next === '-') {
      const nl = code.indexOf('\n', i + 2);
      const end = nl === -1 ? len : nl;
      commentChunks.push(code.slice(i + 2, end));
      codeChars.push(' ');
      i = end;
      continue;
    }

    // Hash comment (# ...) for Python/Ruby/Shell (or non-preprocessor # lines)
    if (ch === '#' && (isHashCommentLang || !/^#\s*(?:include|define|ifdef|ifndef|endif|if|else|elif|pragma|undef|error)\b/i.test(code.slice(i, i + 24)))) {
      if (isHashCommentLang) {
        const nl = code.indexOf('\n', i + 1);
        const end = nl === -1 ? len : nl;
        commentChunks.push(code.slice(i + 1, end));
        codeChars.push(' ');
        i = end;
        continue;
      }
    }

    // Python triple-quoted strings """...""" or '''...'''
    if ((ch === '"' || ch === "'") && next === ch && code[i + 2] === ch) {
      const triple = ch + ch + ch;
      const closeIdx = code.indexOf(triple, i + 3);
      const end = closeIdx === -1 ? len : closeIdx;
      strChunks.push(code.slice(i + 3, end));
      codeChars.push(' ');
      i = closeIdx === -1 ? len : closeIdx + 3;
      continue;
    }

    // Single / Double / Backtick string literals
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        if (code[j] === '\\') {
          j += 2;
          continue;
        }
        if (code[j] === quote) {
          break;
        }
        if (quote !== '`' && code[j] === '\n') {
          break;
        }
        j++;
      }
      strChunks.push(code.slice(i + 1, j));
      codeChars.push(' ');
      i = j < len && code[j] === quote ? j + 1 : j;
      continue;
    }

    codeChars.push(ch);
    i++;
  }

  return {
    codeOnlyLower: codeChars.join('').toLowerCase(),
    stringOnlyLower: strChunks.join(' ').toLowerCase(),
    commentOnlyLower: commentChunks.join(' ').toLowerCase(),
  };
}

export function doesQueryWantResourceFiles(rawQuery: string): boolean {
  const q = String(rawQuery || '').trim();
  if (!q) return false;
  if (RESOURCE_QUERY_RE.test(q)) return true;
  const words = splitIdentifierWords(q);
  return words.some((w) => RESOURCE_FILE_TOKENS.has(w));
}

export function isResourceOrCatalogFile(filePath: string): boolean {
  const norm = String(filePath || '').replace(/\\/g, '/');
  if (!norm) return false;
  const rawTokens = norm
    .replace(/([0-9\p{Ll}])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return rawTokens.some((tok) => RESOURCE_FILE_TOKENS.has(tok));
}

export function prefilterFilesByQuery<T extends { path: string; content: string }>(
  files: T[],
  query: string,
): { candidates: T[]; fallbackToAll: boolean; queryTokens: string[] } {
  const trimmed = String(query || '').trim();
  if (!trimmed || files.length === 0) {
    return { candidates: files, fallbackToAll: false, queryTokens: [] };
  }

  let queryTokens = extractNormalizedQueryTokens(trimmed);
  if (queryTokens.length === 0) {
    queryTokens = [trimmed.toLowerCase()];
  }

  const matched: T[] = [];
  for (const file of files) {
    const pathLower = file.path.toLowerCase();
    const pathTokens = new Set(splitPathTokens(file.path));
    let hit = queryTokens.some((tok) => pathLower.includes(tok) || pathTokens.has(tok));
    if (!hit) {
      const contentLower = file.content.toLowerCase();
      hit = queryTokens.some((tok) => contentLower.includes(tok));
    }
    if (hit) matched.push(file);
  }

  if (matched.length === 0) {
    return { candidates: files, fallbackToAll: true, queryTokens };
  }
  // Demo/fixture down-weight: drop demo files from candidates when enough non-demo matches exist
  const wantsTests = queryWantsTestsOrDemo(trimmed);
  if (!wantsTests) {
    const nonDemo = matched.filter((f) => !isDemoOrFixturePath(f.path));
    if (nonDemo.length >= 3 && nonDemo.length < matched.length) {
      return { candidates: nonDemo, fallbackToAll: false, queryTokens };
    }
  }
  return { candidates: matched, fallbackToAll: false, queryTokens };
}
