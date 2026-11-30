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
]);

export const SYNTAX_NOISE_WORDS = new Set([
  'class', 'def', 'function', 'func', 'fn', 'struct', 'interface', 'type', 'enum',
  'const', 'let', 'var', 'async', 'await', 'import', 'export', 'return',
  'public', 'private', 'protected', 'static',
]);

export const ZH_CONVERSATIONAL_STOPWORDS_RE =
  /為什麼|为什么|怎麼樣|怎么样|怎麼|怎么|如何|請幫我|请帮我|幫我|帮我|請問|请问|修改|更改|調整|调整|一下|什麼|什么|這個|这个|那個|那个|哪裡|哪里|處理|邏輯|功能|程式|負責|相關|流程|[的了嗎呢啊吧著着過把被給跟與及做這那]|ですか|ますか|について|どのように|どうして|なぜ|ください|お願い|해주세요|하세요|입니다|습니다|어떻게|무엇/gu;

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
    let hit = queryTokens.some((tok) => pathLower.includes(tok));
    if (!hit) {
      const contentLower = file.content.toLowerCase();
      hit = queryTokens.some((tok) => contentLower.includes(tok));
    }
    if (hit) matched.push(file);
  }

  if (matched.length === 0) {
    return { candidates: files, fallbackToAll: true, queryTokens };
  }
  return { candidates: matched, fallbackToAll: false, queryTokens };
}
