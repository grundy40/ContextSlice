#!/usr/bin/env node
/**
 * ctxslice-mcp.mjs — Global Multi-Language MCP Server v0.6.0
 * Features: Embedded Base64 Tree-sitter WASM + Lazy Cache (~/.contextslice/parsers),
 *           State-Machine Brace Matcher Fallback, True Call Graph (BFS), TF-IDF, subPath Sandbox, mtime Cache
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { createRequire } from 'node:module';

if (process.argv.includes('--version') || process.argv.includes('-v')) {
  process.stdout.write('ctxslice-mcp v0.6.0\n');
  process.exit(0);
}

const DEFAULT_MCP_BUDGET = 8000;
const MAX_INLINE_CHARS = 38000;


const PLAIN_TEXT_CONFIG_EXT_RE = /\.(json|jsonc|json5|yaml|yml|toml|ini|cfg|conf|xml|properties|txt)$/i;
const PURE_DATA_EXT_RE = /\.(json|jsonc|json5|csv|tsv|yaml|yml|toml|xml|ini|cfg|conf|properties|lock|ndjson|jsonl)$/i;
const LOCKFILE_NAME_RE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|Gemfile\.lock|composer\.lock|go\.sum|Podfile\.lock|packages\.lock\.json|flake\.lock)$/i;
const HTML_EXT_RE = /\.(html?|xhtml)$/i;
function isPureDataOrLockFile(filePath) {
  const norm = String(filePath || '').replace(/\\/g, '/');
  return PURE_DATA_EXT_RE.test(norm) || LOCKFILE_NAME_RE.test(norm);
}
export function isLargeDataFile(filePath, sizeBytes) {
  const norm = String(filePath || '').toLowerCase();
  if (sizeBytes > 200 * 1024) return true;
  if (/\.(po|pot|mo|po\.[a-z]{2})$/i.test(norm)) return true;
  return false;
}

function doesQueryNameDataFile(query, filePath) {
  const q = String(query || '').trim().toLowerCase();
  if (!q || !isPureDataOrLockFile(filePath)) return false;
  const norm = String(filePath || '').replace(/\\/g, '/').toLowerCase();
  const fileBase = norm.split('/').pop() || norm;
  const fileStem = fileBase.replace(/\.[^.]+$/, '');
  const tokens = q.match(/[\p{L}\p{M}\p{N}_.-]+/gu) || [];
  return tokens.some((tok) => tok === fileBase || (fileStem.length >= 3 && (tok === fileStem || fileBase.includes(tok))));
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
  'fix', 'modify', 'want', 'need', 'tell'
]);
const ZH_CONVERSATIONAL_STOPWORDS_RE = /為什麼|为什么|怎麼樣|怎么样|怎麼|怎么|如何|請幫我|请帮我|幫我|帮我|請問|请问|修改|更改|調整|调整|一下|什麼|什么|這個|这个|那個|那个|哪裡|哪里|[的了嗎呢啊吧著着過把被給跟與及]|ですか|ますか|について|どのように|どうして|なぜ|ください|お願い|해주세요|하세요|입니다|습니다|어떻게|무엇/gu;
const UNSEGMENTED_SCRIPT_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u309f\u30a0-\u30ff\uff66-\uff9f\uac00-\ud7af\u1100-\u11ff\u3130-\u318f\u0e00-\u0e7f]/u;
const SCRIPT_SEGMENT_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]+|[\u3040-\u309f]+|[\u30a0-\u30ff\uff66-\uff9f]+|[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]+|[\u0e00-\u0e7f]+|[\p{L}\p{M}\p{N}_]+/gu;
function containsCJK(s) { return UNSEGMENTED_SCRIPT_RE.test(String(s || '')); }
function tokenizeCJK2gram(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const segments = raw.match(SCRIPT_SEGMENT_RE) || [];
  const results = [];
  const seen = new Set();
  const addToken = (tok) => {
    if (tok && !seen.has(tok)) {
      seen.add(tok);
      results.push(tok);
    }
  };
  for (const seg of segments) {
    if (!UNSEGMENTED_SCRIPT_RE.test(seg)) {
      if (seg.length >= 2) addToken(seg.toLowerCase());
      continue;
    }
    if (seg.length >= 2) {
      if (seg.length > 2) addToken(seg);
      for (let i = 0; i <= seg.length - 2; i++) {
        addToken(seg.slice(i, i + 2));
      }
    }
  }
  return results.length > 0 ? results : [raw.toLowerCase()];
}
function bilingualLookup(term) { return [term]; }
const RESOURCE_FILE_TOKENS = new Set([
  'asset', 'assets',
  'catalog', 'catalogs',
  'icon', 'icons',
  'locale', 'locales',
  'i18n', 'l10n',
  'fixture', 'fixtures',
  'mock', 'mocks', '__mocks__',
  'translation', 'translations'
]);
const RESOURCE_QUERY_RE = /\b(assets?|catalogs?|icons?|locales?|i18n|l10n|fixtures?|mocks?|translations?)\b|圖示|图标|語系|语系|本地化|翻譯|翻译|假資料|假数据|資源|资源/i;

function splitIdentifierWords(ident) {
  return String(ident || '')
    .replace(/([0-9\p{Ll}])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2')
    .replace(/[_\-./:]+/gu, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !EN_CONVERSATIONAL_STOPWORDS.has(w));
}

function expandQueryTerms(query) {
  const trimmed = String(query || '').trim();
  if (!trimmed) return [];
  const terms = new Set();
  const wordParts = trimmed.match(/[\p{L}\p{M}\p{N}_]+(?:[.-][\p{L}\p{M}\p{N}_]+)*/gu) || [];
  for (const p of wordParts) {
    if (UNSEGMENTED_SCRIPT_RE.test(p)) continue;
    const pLower = p.toLowerCase();
    if (pLower.length >= 2 && !EN_CONVERSATIONAL_STOPWORDS.has(pLower)) {
      terms.add(pLower);
      if (/^v\d/.test(pLower) && pLower.length >= 3) terms.add(pLower.slice(1));
    }
    for (const sub of splitIdentifierWords(p)) {
      if (!UNSEGMENTED_SCRIPT_RE.test(sub)) terms.add(sub);
    }
  }
  if (containsCJK(trimmed)) {
    const cleanedCjk = trimmed.replace(ZH_CONVERSATIONAL_STOPWORDS_RE, ' ');
    if (containsCJK(cleanedCjk)) {
      for (const tok of tokenizeCJK2gram(cleanedCjk)) {
        terms.add(tok);
      }
    }
  }
  const collected = [...terms].filter(Boolean);
  const nonSyntax = collected.filter((t) => !SYNTAX_NOISE_WORDS.has(t));
  return nonSyntax.length > 0 ? nonSyntax : collected;
}

function computeSaturatedTf(count) {
  if (count <= 0) return 0;
  if (count <= 3) return count;
  const extra = count - 3;
  return 3 + 2 * (extra / (extra + 4));
}

function countOccurrences(haystackLower, needleLower) {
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

function extractCodeAndStringChannels(code, isPlainOrDoc, filePath) {
  if (!code) return { codeOnlyLower: '', stringOnlyLower: '', commentOnlyLower: '' };
  if (isPlainOrDoc) return { codeOnlyLower: String(code).toLowerCase(), stringOnlyLower: '', commentOnlyLower: '' };
  const lowerPath = String(filePath || '').toLowerCase();
  const isHashCommentLang = /\.(py|pyw|rb|sh|bash|zsh|r|pl|pm|tf|hcl)$/i.test(lowerPath);
  const isSql = /\.sql$/i.test(lowerPath);
  const len = code.length;
  const codeChars = [];
  const strChunks = [];
  const commentChunks = [];
  let i = 0;
  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      const nl = code.indexOf('\n', i + 2);
      const end = nl === -1 ? len : nl;
      commentChunks.push(code.slice(i + 2, end));
      codeChars.push(' ');
      i = end;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      const closeIdx = end === -1 ? len : end;
      commentChunks.push(code.slice(i + 2, closeIdx));
      codeChars.push(' ');
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (isSql && ch === '-' && next === '-') {
      const nl = code.indexOf('\n', i + 2);
      const end = nl === -1 ? len : nl;
      commentChunks.push(code.slice(i + 2, end));
      codeChars.push(' ');
      i = end;
      continue;
    }
    if (ch === '#' && isHashCommentLang) {
      const nl = code.indexOf('\n', i + 1);
      const end = nl === -1 ? len : nl;
      commentChunks.push(code.slice(i + 1, end));
      codeChars.push(' ');
      i = end;
      continue;
    }
    if ((ch === '"' || ch === "'") && next === ch && code[i + 2] === ch) {
      const triple = ch + ch + ch;
      const closeIdx = code.indexOf(triple, i + 3);
      const end = closeIdx === -1 ? len : closeIdx;
      strChunks.push(code.slice(i + 3, end));
      codeChars.push(' ');
      i = closeIdx === -1 ? len : closeIdx + 3;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '\x60') {
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        if (code[j] === '\\') { j += 2; continue; }
        if (code[j] === quote) break;
        if (quote !== '\x60' && code[j] === '\n') break;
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
    commentOnlyLower: commentChunks.join(' ').toLowerCase()
  };
}

function doesQueryWantResourceFiles(rawQuery) {
  const q = String(rawQuery || '').trim();
  if (!q) return false;
  if (RESOURCE_QUERY_RE.test(q)) return true;
  return splitIdentifierWords(q).some((w) => RESOURCE_FILE_TOKENS.has(w));
}

function isResourceOrCatalogFile(filePath) {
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

/**
 * Lightweight file scoring for two-stage ranking.
 * Higher score = higher priority for AST parsing.
 */
function scoreFilesByLightText(files, queryTokens) {
  if (!files || files.length === 0 || !queryTokens || queryTokens.length === 0) {
    return files.map((f) => ({ rec: f, score: 0 }));
  }
  const scored = files.map((rec) => {
    let score = 0;
    const pathLower = String(rec.relPath || '').toLowerCase();
    const contentLower = String(rec.content || '').toLowerCase();
    for (const tok of queryTokens) {
      if (pathLower.includes(tok)) score += 3;
      if (contentLower.includes(tok)) score += 1;
    }
    return { rec, score };
  });
  scored.sort((a, b) => b.score - a.score || a.rec.relPath.localeCompare(b.rec.relPath));
  return scored;
}

function prefilterRecordsByQuery(records, rawQuery) {
  const trimmed = String(rawQuery || '').trim();
  if (!trimmed || records.length === 0) {
    return { candidates: records, fallbackToAll: false, queryTokens: [] };
  }
  let queryTokens = expandQueryTerms(trimmed);
  if (queryTokens.length === 0) queryTokens = [trimmed.toLowerCase()];
  const matched = [];
  for (const rec of records) {
    const pathLower = String(rec.relPath || '').toLowerCase();
    let hit = queryTokens.some((tok) => pathLower.includes(tok));
    if (!hit) {
      const contentLower = String(rec.content || '').toLowerCase();
      hit = queryTokens.some((tok) => contentLower.includes(tok));
    }
    if (hit) matched.push(rec);
  }
  if (matched.length === 0) {
    return { candidates: records, fallbackToAll: true, queryTokens };
  }
  return { candidates: matched, fallbackToAll: false, queryTokens };
}

function resolveDirectNeighborRelPaths(relPath, content, knownRelPathSet) {
  const neighbors = new Set();
  if (!content) return neighbors;
  const normFrom = String(relPath || '').replace(/\\/g, '/');
  const fromDirParts = normFrom.split('/').slice(0, -1);
  const tryRelative = (spec) => {
    const parts = spec.split('/');
    const stack = [...fromDirParts];
    for (const part of parts) {
      if (!part || part === '.') continue;
      if (part === '..') stack.pop();
      else stack.push(part);
    }
    const base = stack.join('/');
    const cands = [
      base,
      base + '.ts', base + '.tsx', base + '.js', base + '.jsx', base + '.mjs', base + '.cjs',
      base + '/index.ts', base + '/index.tsx', base + '/index.js',
      base + '.h', base + '.hpp', base + '.c', base + '.cpp', base + '.py', base + '.php'
    ];
    for (const c of cands) {
      if (knownRelPathSet.has(c)) neighbors.add(c);
    }
  };
  let m;
  const tsImpRe = /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]|require\(\s*['"](\.[^'"]+)['"]\s*\)/g;
  while ((m = tsImpRe.exec(content)) !== null) {
    const spec = m[1] || m[2];
    if (spec) tryRelative(spec);
  }
  const cIncRe = /^\s*#include\s+"([^"]+)"/gm;
  while ((m = cIncRe.exec(content)) !== null) {
    const spec = m[1];
    tryRelative(spec.startsWith('.') ? spec : './' + spec);
    for (const kr of knownRelPathSet) {
      if (kr === spec || kr.endsWith('/' + spec)) neighbors.add(kr);
    }
  }
  const pyFromRe = /^from\s+\.*([A-Za-z0-9_.]+)\s+import\s+/gm;
  while ((m = pyFromRe.exec(content)) !== null) {
    const modPath = m[1].replace(/\./g, '/');
    for (const kr of knownRelPathSet) {
      if (kr.endsWith(modPath + '.py') || kr.endsWith(modPath + '/__init__.py')) neighbors.add(kr);
    }
  }
  const phpReqRe = /(?:require|require_once|include|include_once)\s*(?:\(\s*)?['"]([^'"]+\.php)['"]/g;
  while ((m = phpReqRe.exec(content)) !== null) {
    const spec = m[1];
    tryRelative(spec.startsWith('.') ? spec : './' + spec);
  }
  if (/\.go$/i.test(normFrom)) {
    const goDir = fromDirParts.join('/');
    for (const kr of knownRelPathSet) {
      if (kr !== normFrom && /\.go$/i.test(kr) && kr.split('/').slice(0, -1).join('/') === goDir) {
        neighbors.add(kr);
      }
    }
  }
  return neighbors;
}

function estimateTokens(str) {
  if (!str) return 0;
  const text = String(str);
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

function escapeXmlAttr(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXmlText(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function mergeLineRanges(ranges) {
  if (!ranges || ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const r of sorted) {
    const s = Math.max(1, r[0]);
    const e = Math.max(s, r[1]);
    if (merged.length === 0) {
      merged.push([s, e]);
    } else {
      const prev = merged[merged.length - 1];
      if (s <= prev[1] + 1) prev[1] = Math.max(prev[1], e);
      else merged.push([s, e]);
    }
  }
  return merged;
}

function formatShownLines(ranges) {
  const merged = mergeLineRanges(ranges);
  if (merged.length === 0) return 'none';
  if (merged.length > 15) {
    return merged[0][0] + '-' + merged[merged.length - 1][1] + ' (sampled, ' + merged.length + ' ranges)';
  }
  return merged.map((r) => (r[0] === r[1] ? String(r[0]) : r[0] + '-' + r[1])).join(', ');
}

function formatOutlineSignature(block) {
  const raw = String((block && (block.full || block.skeleton)) || '');
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let declIdx = 0;
  while (declIdx < lines.length) {
    const t = lines[declIdx].trim();
    if (!t || t.startsWith('#') || t.startsWith('//') || t.startsWith('/*') || t.startsWith('*') || t.startsWith('@')) {
      declIdx++;
      continue;
    }
    break;
  }
  if (declIdx >= lines.length) declIdx = 0;

  let sigParts = [];
  let parenDepth = 0;
  let bracketDepth = 0;
  const maxDeclScan = Math.min(lines.length, declIdx + 6);
  for (let i = declIdx; i < maxDeclScan; i++) {
    const line = lines[i];
    const cleaned = line.replace(/\s+#\s*\.\.\..*$/, '').replace(/\s+\/\/\s*\.\.\..*$/, '').trim();
    if (!cleaned) break;
    sigParts.push(cleaned);
    for (let k = 0; k < cleaned.length; k++) {
      const ch = cleaned[k];
      if (ch === '(') parenDepth++;
      else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
      else if (ch === '[') bracketDepth++;
      else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    }
    if (parenDepth <= 0 && bracketDepth <= 0 && (cleaned.endsWith(':') || cleaned.includes('{') || cleaned.includes('=>') || cleaned.endsWith(';'))) {
      break;
    }
  }

  let sig = sigParts.join(' ').replace(/\s+/g, ' ').trim();
  const braceIdx = sig.indexOf('{');
  if (braceIdx > 0 && !sig.startsWith('<')) {
    sig = sig.slice(0, braceIdx).trimEnd() + ' { ... }';
  }
  if (!sig) sig = String(block.kind || 'symbol') + ' ' + String(block.name || '');
  if (sig.length > 160) sig = sig.slice(0, 157) + '...';
  return sig;
}

function finalizeContextSliceUsed(xmlText) {
  if (!xmlText) return xmlText;
  const normalized = xmlText.replace(' used="__USED__"', ' used="0"').replace(/__USED_VAL__/g, '0');
  const tk1 = estimateTokens(normalized);
  const pass1 = xmlText.replace(' used="__USED__"', ' used="' + tk1 + '"').replace(/__USED_VAL__/g, String(tk1));
  const tk2 = estimateTokens(pass1);
  if (tk2 === tk1) return pass1;
  return xmlText.replace(' used="__USED__"', ' used="' + tk2 + '"').replace(/__USED_VAL__/g, String(tk2));
}

function clampSingleLineLength(line, maxChars = 280) {
  if (!line || line.length <= maxChars) return line;
  return line.slice(0, maxChars) + ' ... [truncated ' + (line.length - maxChars) + ' chars]';
}

function sliceDataFileWindow(content, queryTerms, radius = 4, maxTokens = 320, maxWindows = 3) {
  const text = String(content || '');
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const totalLines = Math.max(1, lines.length);
  const rawTk = estimateTokens(text);

  if (totalLines <= 100 && rawTk <= Math.max(maxTokens, 500)) {
    return {
      windowedCode: text,
      ranges: [[1, totalLines]],
      tokens: rawTk,
      isFolded: false
    };
  }

  const effMaxTokens = Math.max(80, maxTokens);
  const effRadius = Math.max(1, Math.min(5, radius));
  const matchedLines = [];
  if (queryTerms && queryTerms.length > 0) {
    for (let i = 0; i < lines.length; i++) {
      const lower = lines[i].toLowerCase();
      if (queryTerms.some((t) => lower.includes(t))) {
        matchedLines.push(i + 1);
        if (matchedLines.length >= maxWindows * 3) break;
      }
    }
  }

  const pickedCenters = [];
  for (const ln of matchedLines) {
    if (pickedCenters.some((c) => Math.abs(c - ln) <= effRadius * 2)) continue;
    pickedCenters.push(ln);
    if (pickedCenters.length >= maxWindows) break;
  }

  const rawRanges = pickedCenters.length > 0
    ? pickedCenters.map((ln) => [Math.max(1, ln - effRadius), Math.min(totalLines, ln + effRadius)])
    : [[1, Math.min(totalLines, 12)]];

  const merged = mergeLineRanges(rawRanges);
  const parts = [];
  const usedRanges = [];
  let accTokens = 0;
  const contentBudget = Math.max(50, effMaxTokens - 32);

  for (let idx = 0; idx < merged.length; idx++) {
    const s = merged[idx][0];
    const e = merged[idx][1];
    const sliceLines = [];
    let endWritten = s - 1;
    for (let ln = s; ln <= e; ln++) {
      const candidate = clampSingleLineLength(lines[ln - 1] || '', 280);
      const tk = estimateTokens(candidate);
      if (accTokens + tk > contentBudget && sliceLines.length > 0) break;
      sliceLines.push(candidate);
      accTokens += tk;
      endWritten = ln;
    }
    if (sliceLines.length === 0) break;
    if (idx > 0 && usedRanges.length > 0) {
      const prevEnd = usedRanges[usedRanges.length - 1][1];
      if (s > prevEnd + 1) parts.push('// ... lines ' + (prevEnd + 1) + '-' + (s - 1) + ' omitted ...');
    }
    parts.push(sliceLines.join('\n'));
    usedRanges.push([s, endWritten]);
    if (accTokens >= contentBudget) break;
  }

  if (usedRanges.length === 0 && lines.length > 0) {
    parts.push(clampSingleLineLength(lines[0], Math.max(80, Math.min(240, effMaxTokens * 2))));
    usedRanges.push([1, 1]);
  }
  const lastShown = usedRanges.length > 0 ? usedRanges[usedRanges.length - 1][1] : 0;
  if (lastShown < totalLines) {
    parts.push('// ... ' + (totalLines - lastShown) + ' more data lines omitted (pure data file capped) ...');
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
    isFolded: lastShown < totalLines || (usedRanges.length > 0 && usedRanges[0][0] > 1)
  };
}

function sliceFocalWindow(fullCode, startLine, queryTerms, maxTokens) {
  const text = String(fullCode || '');
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const fullEndLine = startLine + Math.max(0, lines.length - 1);
  const rawTk = estimateTokens(text);

  if (rawTk <= maxTokens || lines.length <= 4) {
    return {
      windowedCode: text,
      ranges: [[startLine, fullEndLine]],
      tokens: rawTk,
      isFolded: false
    };
  }

  const effMaxTokens = Math.max(60, maxTokens);
  const headerBudget = Math.max(40, Math.min(Math.floor(effMaxTokens * 0.28), 320));
  const maxHeaderLines = Math.min(lines.length, 18);
  let headerEndRel = 0;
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
      if (lt.includes('{') || lt.endsWith(':') || lt.endsWith(')')) break;
    }
    if (seenDeclLine && i >= 6) break;
  }

  const scoredBody = [];
  const declHintRe = /^\s*(?:public|private|protected|internal|override|suspend|open|inline|async|export|def|func|fn|fun|function|class|struct)\b/;
  for (let i = headerEndRel + 1; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    const lower = raw.toLowerCase();
    let sc = 0;
    for (const term of queryTerms || []) {
      if (lower.includes(term)) sc += 3;
    }
    if (sc > 0 && declHintRe.test(raw)) sc += 2;
    if (sc > 0) scoredBody.push({ relIdx: i, score: sc });
  }

  scoredBody.sort((a, b) => b.score - a.score || a.relIdx - b.relIdx);
  const radius = effMaxTokens >= 1800 ? 10 : effMaxTokens >= 800 ? 6 : 3;
  const maxHitCenters = effMaxTokens >= 1800 ? 6 : effMaxTokens >= 800 ? 4 : 2;
  const pickedCenters = [];
  for (const cand of scoredBody) {
    if (pickedCenters.some((c) => Math.abs(c - cand.relIdx) < radius * 2 + 2)) continue;
    pickedCenters.push(cand.relIdx);
    if (pickedCenters.length >= maxHitCenters) break;
  }

  const rawRanges = [[startLine, startLine + headerEndRel]];
  if (pickedCenters.length > 0) {
    for (const c of pickedCenters) {
      rawRanges.push([
        startLine + Math.max(headerEndRel + 1, c - radius),
        startLine + Math.min(lines.length - 1, c + radius)
      ]);
    }
  } else if (headerEndRel + 1 < lines.length) {
    const fallbackEnd = Math.min(lines.length - 1, headerEndRel + Math.max(4, radius * 2));
    rawRanges.push([startLine + headerEndRel + 1, startLine + fallbackEnd]);
  }

  const merged = mergeLineRanges(rawRanges);
  const bodyTokenLimit = Math.max(40, effMaxTokens - 42);
  const parts = [];
  const usedRanges = [];
  let accTokens = 0;

  for (let idx = 0; idx < merged.length; idx++) {
    const s = merged[idx][0];
    const e = merged[idx][1];
    const sliceLines = [];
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
        parts.push('// ... lines ' + (prevEnd + 1) + '-' + (s - 1) + ' omitted (folded to fit budget) ...');
      }
    }
    parts.push(sliceLines.join('\n'));
    usedRanges.push([s, endWritten]);
    if (accTokens >= bodyTokenLimit) break;
  }

  const lastWritten = usedRanges.length > 0 ? usedRanges[usedRanges.length - 1][1] : startLine + headerEndRel;
  if (lastWritten < fullEndLine) {
    parts.push('// ... lines ' + (lastWritten + 1) + '-' + fullEndLine + ' omitted (folded to fit budget) ...');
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
    isFolded: true
  };
}

function computeRecommendedBudget(requiredTokens) {
  if (requiredTokens <= 0) return 1000;
  const buffered = Math.ceil(requiredTokens * 1.05);
  if (buffered >= 4000) return Math.ceil(buffered / 1000) * 1000;
  return Math.ceil(buffered / 500) * 500;
}

function formatBudgetNotice(usedTokenDisplay, budget, requiredTokens, recommendedBudget) {
  return '[Budget Notice] Focal content exceeds current budget (used: ' + usedTokenDisplay + ' / ' + budget + ', full focal context requires ~' + requiredTokens + ' tokens). Excess sections are folded. Re-run with budget >= ' + recommendedBudget + ' if full implementation details are required.';
}

function slicePlainTextConfigWindow(content, queryTerms) {
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n');
  if (lines.length <= 200) return null;

  const matchedLines = [];
  if (queryTerms && queryTerms.length > 0) {
    for (let i = 0; i < lines.length; i++) {
      const lower = lines[i].toLowerCase();
      if (queryTerms.some((t) => lower.includes(t))) {
        matchedLines.push(i + 1);
      }
    }
  }

  const rawRanges = matchedLines.length > 0
    ? matchedLines.map((ln) => [Math.max(1, ln - 40), Math.min(lines.length, ln + 40)])
    : [[1, Math.min(lines.length, 81)]];

  const merged = mergeLineRanges(rawRanges);
  const parts = [];
  for (let idx = 0; idx < merged.length; idx++) {
    const s = merged[idx][0];
    const e = merged[idx][1];
    if (idx > 0) {
      const prevEnd = merged[idx - 1][1];
      parts.push('// ... lines ' + (prevEnd + 1) + '-' + (s - 1) + ' omitted ...');
    }
    parts.push(lines.slice(s - 1, e).join('\n'));
  }

  const windowedCode = parts.join('\n');
  return {
    windowedCode,
    ranges: merged,
    tokens: estimateTokens(windowedCode)
  };
}

function buildRepositoryFileTree(fileEntries, maxTokens = 1800) {
  const sorted = [...fileEntries].sort((a, b) => a.relPath.localeCompare(b.relPath));
  const out = [];
  let usedTokens = 0;
  let omittedCount = 0;
  for (const f of sorted) {
    const line = '    ' + f.relPath + ' (' + f.lineCount + ' lines)';
    const tk = estimateTokens(line);
    if (usedTokens + tk > maxTokens && out.length > 0) {
      omittedCount++;
      continue;
    }
    usedTokens += tk;
    out.push(line);
  }
  if (omittedCount > 0) {
    out.push('    ... (' + omittedCount + ' more files omitted to keep overview within ~1.8K tokens)');
  }
  return out;
}
const DOC_EXT_RE = /\.(md|mdx|markdown|rst|adoc|asciidoc)$/i;
const DOC_PATH_RE = /(^|\/)(docs?|documentation|wiki|guides?)\/|(^|\/)(README|CHANGELOG|HISTORY|CONTRIBUTING|CHANGES|RELEASES|MIGRATION|UPGRADING|AUTHORS|NOTICE|LICENSE)([^/]*)$/i;
const TEST_PATH_RE = /(^|\/)(tests?|__tests__|spec|specs|testing|fixtures?|benchmarks?|examples?|samples?)\/|(\.|_)(test|spec)\.[^/]+$|(^|\/)test_[^/]+\.[^/]+$/i;
const SYNTAX_NOISE_WORDS = new Set([
  'class', 'def', 'function', 'func', 'fn', 'struct', 'interface', 'type', 'enum',
  'const', 'let', 'var', 'async', 'await', 'import', 'export', 'return',
  'public', 'private', 'protected', 'static'
]);

function classifyFileRole(filePath) {
  const norm = String(filePath || '').replace(/\\/g, '/');
  if (DOC_EXT_RE.test(norm) || DOC_PATH_RE.test(norm)) return 'doc';
  if (TEST_PATH_RE.test(norm)) return 'test';
  if (isPureDataOrLockFile(norm)) return 'data';
  return 'source';
}

function getQueryRoleIntents(query) {
  const q = String(query || '').toLowerCase();
  return {
    wantsDocs: /\b(readme|changelog|docs|documentation|markdown|guide)\b|\.md\b|文件|說明|说明|文档|ドキュメント|文書|문서/.test(q),
    wantsTests: /\b(tests?|specs?|pytest|unittest|jest|vitest)\b|測試|测试|テスト|테스트/.test(q)
  };
}

function sliceDocWindow(content, queryTerms, radius = 16, maxTokens = 480, maxWindows = 2) {
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n');
  if (lines.length <= 45) {
    return {
      windowedCode: content,
      ranges: [[1, Math.max(1, lines.length)]],
      tokens: estimateTokens(content)
    };
  }
  const matchedLines = [];
  if (queryTerms && queryTerms.length > 0) {
    for (let i = 0; i < lines.length; i++) {
      const lower = lines[i].toLowerCase();
      if (queryTerms.some((t) => lower.includes(t))) {
        matchedLines.push(i + 1);
        if (matchedLines.length >= Math.max(3, maxWindows)) break;
      }
    }
  }
  const rawRanges = matchedLines.length > 0
    ? matchedLines.slice(0, Math.max(1, maxWindows)).map((ln) => [Math.max(1, ln - radius), Math.min(lines.length, ln + radius)])
    : [[1, Math.min(lines.length, 24)]];
  const merged = mergeLineRanges(rawRanges);
  const parts = [];
  const usedRanges = [];
  let accTokens = 0;
  for (let idx = 0; idx < merged.length; idx++) {
    const s = merged[idx][0];
    const e = merged[idx][1];
    const sliceLines = [];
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
      if (s > prevEnd + 1) parts.push('<!-- ... lines ' + (prevEnd + 1) + '-' + (s - 1) + ' omitted ... -->');
    }
    parts.push(sliceLines.join('\n'));
    usedRanges.push([s, endWritten]);
    if (accTokens >= maxTokens) break;
  }
  if (usedRanges.length > 0 && usedRanges[usedRanges.length - 1][1] < lines.length) {
    parts.push('<!-- ... ' + (lines.length - usedRanges[usedRanges.length - 1][1]) + ' remaining doc lines omitted ... -->');
  }
  const windowedCode = parts.join('\n');
  return {
    windowedCode,
    ranges: usedRanges.length > 0 ? usedRanges : [[1, Math.min(lines.length, 20)]],
    tokens: estimateTokens(windowedCode)
  };
}

function dedentHtmlInnerLines(rawLines) {
  let minDeclIndent = Infinity;
  let minAllIndent = Infinity;
  const declLikeRe = /^\s*(?:export\b|import\b|async\b|function\b|class\b|const\b|let\b|var\b|interface\b|type\b|enum\b|\/\/|\/\*)/;
  for (let i = 0; i < rawLines.length; i++) {
    const l = rawLines[i];
    if (!l.trim()) continue;
    const indent = (l.match(/^[ \t]*/) || [''])[0].length;
    if (indent < minAllIndent) minAllIndent = indent;
    if (declLikeRe.test(l) && indent < minDeclIndent) minDeclIndent = indent;
  }
  const minIndent = Number.isFinite(minDeclIndent) ? minDeclIndent : minAllIndent;
  if (!Number.isFinite(minIndent) || minIndent <= 0) return rawLines.join('\n');
  return rawLines.map((l) => {
    const ws = (l.match(/^[ \t]*/) || [''])[0].length;
    return l.slice(Math.min(ws, minIndent));
  }).join('\n');
}

function findHtmlTagCloseIdx(lines, startIdx, tag) {
  if (tag === 'script' || tag === 'style') {
    const closeRawRe = new RegExp('</' + tag + '\\s*>', 'i');
    const firstLine = lines[startIdx] || '';
    const gtIdx = firstLine.indexOf('>');
    if (gtIdx !== -1 && closeRawRe.test(firstLine.slice(gtIdx + 1))) {
      return startIdx;
    }
    for (let i = startIdx + 1; i < lines.length; i++) {
      if (closeRawRe.test(lines[i])) return i;
    }
    return lines.length - 1;
  }

  const openTagRe = new RegExp('<' + tag + '(?:\\s|>)', 'gi');
  const closeTagRe = new RegExp('</' + tag + '\\s*>', 'gi');
  const selfCloseRe = new RegExp('<' + tag + '\\b[^>]*/>', 'gi');
  let depth = 0;
  let inRawTag = null;
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    if (inRawTag) {
      if (new RegExp('</' + inRawTag + '\\s*>', 'i').test(line)) {
        inRawTag = null;
      }
      continue;
    }
    const rawOpen = line.match(/<(script|style)(?:\s|>)/i);
    if (rawOpen && i > startIdx) {
      const rTag = rawOpen[1].toLowerCase();
      if (!new RegExp('</' + rTag + '\\s*>', 'i').test(line)) {
        inRawTag = rTag;
      }
      continue;
    }
    const opens = (line.match(openTagRe) || []).length - (line.match(selfCloseRe) || []).length;
    const closes = (line.match(closeTagRe) || []).length;
    depth += opens - closes;
    if (depth <= 0 && i >= startIdx) {
      return i;
    }
  }
  return lines.length - 1;
}

function buildHtmlSectionSkeleton(lines, startIdx, endIdx, tag) {
  const full = lines.slice(startIdx, endIdx + 1).join('\n');
  const lineCount = endIdx - startIdx + 1;
  if (lineCount <= 10) return full;
  const openLine = lines[startIdx];
  const previewLine = lines[startIdx + 1] !== undefined ? lines[startIdx + 1] : '';
  const closeLine = lines[endIdx] || ('</' + tag + '>');
  const folded = Math.max(1, lineCount - 3);
  const comment = tag === 'style'
    ? '  /* ... ' + folded + ' lines folded */'
    : '  <!-- ... ' + folded + ' lines folded -->';
  return openLine + (previewLine ? '\n' + previewLine : '') + '\n' + comment + '\n' + closeLine;
}

function extractHtmlBlocks(code, fileName, extractJsBlocksFn) {
  const lines = String(code || '').replace(/\r\n/g, '\n').split('\n');
  if (lines.length === 0) return [];
  const blocks = [];
  const rawTagRanges = [];
  const isInRanges = (ranges, ln) => ranges.some((r) => ln >= r[0] && ln <= r[1]);

  // Pass 1: Extract <style> and inline <script> blocks (and nested JS symbols inside <script>)
  const rawOpenRe = /^([ \t]*)<(script|style)(?:\s+([^>]*))?>/i;
  for (let i = 0; i < lines.length; i++) {
    const startLine = i + 1;
    if (isInRanges(rawTagRanges, startLine)) continue;
    const m = lines[i].match(rawOpenRe);
    if (!m) continue;
    const tag = m[2].toLowerCase();
    const attrs = m[3] || '';
    if (tag === 'script' && /\bsrc\s*=/i.test(attrs)) continue;

    const endIdx = findHtmlTagCloseIdx(lines, i, tag);
    const endLine = endIdx + 1;
    const lineCount = endLine - startLine + 1;
    if (lineCount < 2) continue;

    rawTagRanges.push([startLine, endLine]);

    if (tag === 'style') {
      const full = lines.slice(i, endLine).join('\n');
      blocks.push({
        name: '<style>',
        kind: 'type',
        exported: true,
        startLine,
        endLine,
        full,
        skeleton: buildHtmlSectionSkeleton(lines, i, endIdx, 'style')
      });
      i = endIdx;
      continue;
    }

    // Inline <script>: extract JS symbols and shift line numbers back to HTML lines
    const innerStartIdx = i + 1;
    const innerEndIdx = endIdx; // exclusive in lines.slice (endIdx is closing </script> line)
    let parsedInner = false;
    if (innerEndIdx > innerStartIdx && typeof extractJsBlocksFn === 'function') {
      const innerRawLines = lines.slice(innerStartIdx, innerEndIdx);
      const dedented = dedentHtmlInnerLines(innerRawLines);
      if (dedented.trim()) {
        const jsBlocks = extractJsBlocksFn(dedented) || [];
        const realJs = jsBlocks.filter((b) => b.kind !== 'module');
        if (realJs.length > 0) {
          parsedInner = true;
          const coveredInner = [];
          for (const jb of realJs) {
            const realStart = jb.startLine + innerStartIdx;
            const realEnd = Math.min(endLine - 1, jb.endLine + innerStartIdx);
            const realFull = lines.slice(realStart - 1, realEnd).join('\n');
            const realLinesCount = Math.max(1, realEnd - realStart + 1);
            let realSkel = jb.skeleton;
            if (realLinesCount <= 4) {
              realSkel = realFull;
            }
            coveredInner.push([realStart, realEnd]);
            blocks.push({
              ...jb,
              startLine: realStart,
              endLine: realEnd,
              full: realFull,
              skeleton: realSkel,
              defStrength: 'parsed',
              parserMode: 'html-script-slicer'
            });
          }

          // Preserve substantial top-level script chunks outside functions (e.g. DOM bindings/init)
          let chunkStart = -1;
          let nonEmptyCount = 0;
          const flushTopChunk = (endLn) => {
            if (chunkStart !== -1 && nonEmptyCount >= 6) {
              let cStart = chunkStart;
              let cEnd = endLn;
              while (cStart <= cEnd && !lines[cStart - 1].trim()) cStart++;
              while (cEnd >= cStart && !lines[cEnd - 1].trim()) cEnd--;
              if (cEnd - cStart + 1 >= 5) {
                const cFull = lines.slice(cStart - 1, cEnd).join('\n');
                const cCount = cEnd - cStart + 1;
                const cSkel = cCount > 10
                  ? lines[cStart - 1] + '\n' + (lines[cStart] || '') + '\n  /* ... ' + (cCount - 3) + ' script lines folded */\n' + lines[cEnd - 1]
                  : cFull;
                blocks.push({
                  name: '<script#top@' + cStart + '>',
                  kind: 'const',
                  exported: false,
                  startLine: cStart,
                  endLine: cEnd,
                  full: cFull,
                  skeleton: cSkel,
                  defStrength: 'parsed',
                  parserMode: 'html-script-slicer'
                });
              }
            }
            chunkStart = -1;
            nonEmptyCount = 0;
          };
          for (let ln = innerStartIdx + 1; ln <= endLine - 1; ln++) {
            if (isInRanges(coveredInner, ln)) {
              flushTopChunk(ln - 1);
            } else {
              if (chunkStart === -1) chunkStart = ln;
              if (lines[ln - 1] && lines[ln - 1].trim()) nonEmptyCount++;
            }
          }
          flushTopChunk(endLine - 1);
        }
      }
    }

    if (!parsedInner) {
      const full = lines.slice(i, endLine).join('\n');
      blocks.push({
        name: '<script>',
        kind: 'module',
        exported: true,
        startLine,
        endLine,
        full,
        skeleton: buildHtmlSectionSkeleton(lines, i, endIdx, 'script'),
        parserMode: 'html-script-slicer'
      });
    }
    i = endIdx;
  }

  // Pass 2: Extract HTML structural landmark sections without overlapping <script>/<style>
  const landmarkRanges = [];
  const landmarkRe = /^([ \t]*)<(head|header|nav|main|section|article|form|template|footer|div)(?:\s+([^>]*))?>/i;
  for (let i = 0; i < lines.length; i++) {
    const startLine = i + 1;
    if (isInRanges(rawTagRanges, startLine) || isInRanges(landmarkRanges, startLine)) continue;
    const m = lines[i].match(landmarkRe);
    if (!m) continue;

    const tag = m[2].toLowerCase();
    const attrs = m[3] || '';
    const idMatch = attrs.match(/\bid=["']([^"']+)["']/i);
    const classMatch = attrs.match(/\bclass=["']([^"'\s]+)/i);
    if (tag === 'div' && !idMatch) continue;

    let endIdx = findHtmlTagCloseIdx(lines, i, tag);
    let endLine = endIdx + 1;
    if (endLine - startLine + 1 < 2) continue;

    // Avoid enclosing child <script> or <style> inside outer container blocks (<head>, <main>, <div#app>)
    const overlapsRaw = rawTagRanges.filter((r) => r[0] > startLine && r[0] <= endLine);
    if (overlapsRaw.length > 0) {
      const firstRawStart = Math.min(...overlapsRaw.map((r) => r[0]));
      if (firstRawStart - startLine >= 3) {
        endLine = firstRawStart - 1;
        endIdx = endLine - 1;
      } else {
        continue;
      }
    }

    if (tag === 'main' || tag === 'div') {
      const hasChildSection = lines
        .slice(i + 1, Math.max(i + 1, endLine - 1))
        .some((l) => /^\s*<(section|article|form|template)(?:\s|>)/i.test(l));
      if (hasChildSection) continue;
    }

    landmarkRanges.push([startLine, endLine]);
    const suffix = idMatch ? '#' + idMatch[1] : (classMatch ? '.' + classMatch[1] : '');
    const name = '<' + tag + suffix + '>';
    const full = lines.slice(i, endLine).join('\n');
    blocks.push({
      name,
      kind: tag === 'template' ? 'class' : 'type',
      exported: true,
      startLine,
      endLine,
      full,
      skeleton: buildHtmlSectionSkeleton(lines, i, endIdx, tag)
    });
    i = endIdx;
  }

  // Pass 3: Extract embedded code blocks from multi-line <pre> / <pre><code> doc blocks as defStrength='fenced'
  const preOpenRe = /^([ \t]*)<pre(?:\s+([^>]*))?>/i;
  for (let i = 0; i < lines.length; i++) {
    const startLine = i + 1;
    if (isInRanges(rawTagRanges, startLine)) continue;
    const pm = lines[i].match(preOpenRe);
    if (!pm) continue;
    const endIdx = findHtmlTagCloseIdx(lines, i, 'pre');
    const endLine = endIdx + 1;
    if (endLine - startLine + 1 < 2) continue;

    const blockText = lines.slice(i, endLine).join('\n');
    const langMatch = blockText.match(/\bclass=["'][^"']*\b(?:language|lang)-([A-Za-z0-9_+.-]+)/i);
    const mappedExt = mapFenceTagToExt(langMatch ? langMatch[1] : '', blockText);
    if (!mappedExt) {
      i = endIdx;
      continue;
    }

    const rawInnerLines = lines.slice(i, endLine).map((ln, idx) => {
      let s = ln;
      if (idx === 0) s = s.replace(/^.*<pre[^>]*>(?:\s*<code[^>]*>)?/i, '');
      if (idx === endLine - startLine) s = s.replace(/(?:<\/code>\s*)?<\/pre>.*$/i, '');
      return s
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
    });
    const dedentedInner = dedentHtmlInnerLines(rawInnerLines);
    if (dedentedInner.trim() && typeof extractJsBlocksFn === 'function') {
      const innerBlocks = (extractJsBlocksFn(dedentedInner, mappedExt) || []).filter((b) => b.kind !== 'module');
      for (const jb of innerBlocks) {
        const realStart = i + jb.startLine;
        const realEnd = Math.min(endLine, i + jb.endLine);
        const realFull = lines.slice(realStart - 1, realEnd).join('\n');
        const realLinesCount = Math.max(1, realEnd - realStart + 1);
        blocks.push({
          ...jb,
          startLine: realStart,
          endLine: realEnd,
          full: realFull,
          skeleton: realLinesCount <= 4 ? realFull : jb.skeleton,
          defStrength: 'fenced',
          parserMode: 'html-code-fenced'
        });
      }
    }
    i = endIdx;
  }

  blocks.sort((a, b) => a.startLine - b.startLine);
  return blocks;
}

const SKIP_FENCE_TAGS = new Set([
  'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'xml', 'properties',
  'text', 'txt', 'plain', 'plaintext', 'markdown', 'md', 'mdx', 'diff', 'patch', 'console',
  'terminal', 'mermaid', 'csv', 'tsv', 'env', 'http', 'graphql', 'gql', 'css', 'scss', 'less', 'html'
]);

function mapFenceTagToExt(rawTag, innerCode) {
  const tag = String(rawTag || '').trim().toLowerCase();
  if (tag && SKIP_FENCE_TAGS.has(tag)) return null;
  if (tag === 'ts' || tag === 'typescript' || tag === 'mts' || tag === 'cts') return '.ts';
  if (tag === 'tsx') return '.tsx';
  if (tag === 'js' || tag === 'javascript' || tag === 'mjs' || tag === 'cjs') return '.js';
  if (tag === 'jsx') return '.jsx';
  if (tag === 'py' || tag === 'python' || tag === 'python3' || tag === 'pyw') return '.py';
  if (tag === 'go' || tag === 'golang') return '.go';
  if (tag === 'rs' || tag === 'rust') return '.rs';
  if (tag === 'java') return '.java';
  if (tag === 'kt' || tag === 'kts' || tag === 'kotlin') return '.kt';
  if (tag === 'cs' || tag === 'csharp' || tag === 'c#') return '.cs';
  if (tag === 'cpp' || tag === 'c++' || tag === 'cc' || tag === 'cxx' || tag === 'hpp') return '.cpp';
  if (tag === 'c' || tag === 'h') return '.c';
  if (tag === 'bash' || tag === 'sh' || tag === 'shell' || tag === 'zsh') return '.sh';
  if (tag) return '.' + tag;

  // Untagged fence: infer conservatively
  const inner = String(innerCode || '');
  if (/^\s*(?:async\s+)?def\s+[A-Za-z_][A-Za-z0-9_]*\s*\(/m.test(inner)) return '.py';
  if (/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+[A-Za-z_]/m.test(inner)) return '.rs';
  if (/^\s*func\s+(?:\([^)]+\)\s+)?[A-Za-z_]/m.test(inner)) return '.go';
  return '.ts';
}

function extractMarkdownFencedBlocks(code, fileName, parseCodeFn) {
  const normalized = String(code || '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const fencedBlocks = [];
  const openRe = /^[ \t]{0,3}(\x60{3,}|~{3,})([A-Za-z0-9_+.-]*)/;

  let i = 0;
  while (i < lines.length) {
    const om = lines[i].match(openRe);
    if (!om) {
      i++;
      continue;
    }
    const fenceChar = om[1][0];
    const fenceLen = om[1].length;
    const rawTag = om[2] || '';
    const closeRe = new RegExp('^[ \\t]{0,3}' + fenceChar + '{' + fenceLen + ',}\\s*$');
    let closeIdx = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (closeRe.test(lines[j])) {
        closeIdx = j;
        break;
      }
    }
    if (closeIdx === -1) {
      i++;
      continue;
    }

    const innerStartIdx = i + 1;
    const innerRawLines = lines.slice(innerStartIdx, closeIdx);
    const dedentedInner = dedentHtmlInnerLines(innerRawLines);
    const mappedExt = mapFenceTagToExt(rawTag, dedentedInner);
    if (mappedExt && dedentedInner.trim() && typeof parseCodeFn === 'function') {
      const innerBlocks = (parseCodeFn(dedentedInner, mappedExt, 'fenced' + mappedExt) || []).filter((b) => b.kind !== 'module');
      for (const ib of innerBlocks) {
        const realStart = innerStartIdx + ib.startLine;
        const realEnd = Math.min(closeIdx, innerStartIdx + ib.endLine);
        const realFull = lines.slice(realStart - 1, realEnd).join('\n');
        const realLinesCount = Math.max(1, realEnd - realStart + 1);
        fencedBlocks.push({
          ...ib,
          startLine: realStart,
          endLine: realEnd,
          full: realFull,
          skeleton: realLinesCount <= 4 ? realFull : ib.skeleton,
          defStrength: 'fenced',
          parserMode: 'markdown-fenced'
        });
      }
    }
    i = closeIdx + 1;
  }

  const baseName = String(fileName || 'doc.md').split('/').pop() || 'doc.md';
  const modSkeleton = lines.length > 25
    ? lines.slice(0, 20).join('\n') + '\n/* ... ' + (lines.length - 20) + ' lines folded ... */'
    : normalized;
  const moduleBlock = {
    name: baseName,
    kind: 'module',
    exported: true,
    startLine: 1,
    endLine: Math.max(1, lines.length),
    full: normalized,
    skeleton: modSkeleton,
    parserMode: 'markdown-doc'
  };

  return [...fencedBlocks, moduleBlock].sort((a, b) => a.startLine - b.startLine);
}

function sliceSingleFileWindow(content, maxTokens, lineOffset = 0) {
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n');
  if (lines.length === 0) return { windowedCode: '', ranges: [[lineOffset + 1, lineOffset + 1]], tokens: 0 };
  const headBudget = Math.max(120, Math.floor(maxTokens * 0.7));
  const tailBudget = Math.max(60, maxTokens - headBudget - 15);
  const headLines = [];
  let headTk = 0;
  let headEnd = 0;
  for (let i = 0; i < lines.length; i++) {
    const tk = estimateTokens(lines[i]);
    if (headTk + tk > headBudget && headLines.length > 0) break;
    headLines.push(lines[i]);
    headTk += tk;
    headEnd = i + 1;
  }
  const tailLinesRev = [];
  let tailTk = 0;
  let tailStart = lines.length + 1;
  for (let i = lines.length - 1; i >= headEnd; i--) {
    const tk = estimateTokens(lines[i]);
    if (tailTk + tk > tailBudget && tailLinesRev.length > 0) break;
    tailLinesRev.push(lines[i]);
    tailTk += tk;
    tailStart = i + 1;
  }
  const tailLines = tailLinesRev.reverse();
  const parts = [];
  const ranges = [];
  if (headLines.length > 0) {
    parts.push(headLines.join('\n'));
    ranges.push([lineOffset + 1, lineOffset + headEnd]);
  }
  if (tailLines.length > 0 && tailStart > headEnd + 1) {
    parts.push('// ... lines ' + (lineOffset + headEnd + 1) + '-' + (lineOffset + tailStart - 1) + ' omitted to fit budget ...');
    parts.push(tailLines.join('\n'));
    ranges.push([lineOffset + tailStart, lineOffset + lines.length]);
  } else if (tailLines.length > 0) {
    parts.push(tailLines.join('\n'));
    ranges.push([lineOffset + tailStart, lineOffset + lines.length]);
  }
  const windowedCode = parts.join('\n');
  return {
    windowedCode,
    ranges: mergeLineRanges(ranges),
    tokens: estimateTokens(windowedCode)
  };
}

function sliceHtmlSectionWindow(sectionContent, sectionStartLine, queryTerms, radius = 30, maxTokens = 1800) {
  const lines = String(sectionContent || '').replace(/\r\n/g, '\n').split('\n');
  if (lines.length <= 120) return null;

  const matchedRel = [];
  if (queryTerms && queryTerms.length > 0) {
    for (let i = 0; i < lines.length; i++) {
      const lower = lines[i].toLowerCase();
      if (queryTerms.some((t) => lower.includes(t))) {
        matchedRel.push(i + 1);
        if (matchedRel.length >= 4) break;
      }
    }
  }

  const rawAbsRanges = matchedRel.length > 0
    ? matchedRel.map((relLn) => [
        sectionStartLine + Math.max(0, relLn - 1 - radius),
        sectionStartLine + Math.min(lines.length - 1, relLn - 1 + radius)
      ])
    : [[sectionStartLine, sectionStartLine + Math.min(lines.length - 1, 59)]];

  const merged = mergeLineRanges(rawAbsRanges);
  const parts = [];
  const usedRanges = [];
  let accTokens = 0;
  for (let idx = 0; idx < merged.length; idx++) {
    const s = merged[idx][0];
    const e = merged[idx][1];
    const sliceLines = [];
    let endWritten = s - 1;
    for (let absLn = s; absLn <= e; absLn++) {
      const candidate = lines[absLn - sectionStartLine];
      if (candidate === undefined) break;
      const tk = estimateTokens(candidate);
      if (accTokens + tk > maxTokens && sliceLines.length > 0) break;
      sliceLines.push(candidate);
      accTokens += tk;
      endWritten = absLn;
    }
    if (sliceLines.length === 0) break;
    if (idx > 0 && usedRanges.length > 0) {
      const prevEnd = usedRanges[usedRanges.length - 1][1];
      if (s > prevEnd + 1) parts.push('<!-- ... lines ' + (prevEnd + 1) + '-' + (s - 1) + ' omitted ... -->');
    }
    parts.push(sliceLines.join('\n'));
    usedRanges.push([s, endWritten]);
    if (accTokens >= maxTokens) break;
  }
  const sectionEndLine = sectionStartLine + lines.length - 1;
  if (usedRanges.length > 0 && usedRanges[usedRanges.length - 1][1] < sectionEndLine) {
    parts.push('<!-- ... lines ' + (usedRanges[usedRanges.length - 1][1] + 1) + '-' + sectionEndLine + ' omitted ... -->');
  }
  const windowedCode = parts.join('\n');
  return {
    windowedCode,
    ranges: usedRanges.length > 0 ? usedRanges : [[sectionStartLine, Math.min(sectionEndLine, sectionStartLine + 40)]],
    tokens: estimateTokens(windowedCode)
  };
}

function findPythonSignatureEndIdx(lines, startIdx) {
  let paren = 0, bracket = 0, brace = 0;
  const maxScan = Math.min(lines.length - 1, startIdx + 25);
  for (let j = startIdx; j <= maxScan; j++) {
    const raw = lines[j];
    let k = 0;
    while (k < raw.length) {
      const ch = raw[k];
      if (ch === '#') break;
      if (ch === '"' || ch === "'") {
        const quote = ch;
        k++;
        while (k < raw.length) {
          if (raw[k] === '\\') { k += 2; continue; }
          if (raw[k] === quote) { k++; break; }
          k++;
        }
        continue;
      }
      if (ch === '(') paren++;
      else if (ch === ')') paren = Math.max(0, paren - 1);
      else if (ch === '[') bracket++;
      else if (ch === ']') bracket = Math.max(0, bracket - 1);
      else if (ch === '{') brace++;
      else if (ch === '}') brace = Math.max(0, brace - 1);
      k++;
    }
    const noComment = raw.replace(/#.*$/, '').trimEnd();
    if (paren <= 0 && bracket <= 0 && brace <= 0 && noComment.endsWith(':')) return j;
  }
  return startIdx;
}

function findPythonBlockEndIdx(lines, sigEndIdx, baseIndent) {
  let end = sigEndIdx;
  let inTriple = null;
  for (let j = sigEndIdx + 1; j < lines.length; j++) {
    const raw = lines[j];
    const trimmed = raw.trim();
    if (inTriple) {
      end = j;
      if ((raw.split(inTriple).length - 1) % 2 === 1) inTriple = null;
      continue;
    }
    if (trimmed === '') { end = j; continue; }
    const indent = (raw.match(/^\s*/) || [''])[0].length;
    if (indent <= baseIndent) break;
    end = j;
    const tm = trimmed.match(/^("""|''')/);
    if (tm && (trimmed.split(tm[1]).length - 1) % 2 === 1) inTriple = tm[1];
  }
  while (end > sigEndIdx && lines[end].trim() === '') end--;
  return end;
}

function extractLeadingDoc(lines, startLineOneBased) {
  const declText = lines[startLineOneBased - 1] || '';
  const declIndent = (declText.match(/^[ \t]*/) || [''])[0].length;

  let idx = startLineOneBased - 2;
  let blankCount = 0;
  while (idx >= 0 && lines[idx].trim() === '' && blankCount < 1) {
    blankCount++;
    idx--;
  }
  if (idx < 0 || lines[idx].trim() === '') return { doc: '', docStartLine: startLineOneBased };

  const lineIndent = (line) => (line.match(/^[ \t]*/) || [''])[0].length;
  const isLineDocComment = (line) => {
    const t = line.trim();
    return t.startsWith('//') || t.startsWith('#') || t.startsWith('--');
  };

  if (lineIndent(lines[idx]) > declIndent) {
    return { doc: '', docStartLine: startLineOneBased };
  }

  const collected = [];
  if (lines[idx].trim().endsWith('*/')) {
    while (idx >= 0) {
      collected.unshift(lines[idx]);
      if (lines[idx].trim().startsWith('/*')) {
        if (lineIndent(lines[idx]) > declIndent) return { doc: '', docStartLine: startLineOneBased };
        return { doc: collected.join('\n'), docStartLine: idx + 1 };
      }
      idx--;
    }
  } else if (lines[idx].trim() === '=end') {
    while (idx >= 0) {
      collected.unshift(lines[idx]);
      if (lines[idx].trim() === '=begin') {
        if (lineIndent(lines[idx]) > declIndent) return { doc: '', docStartLine: startLineOneBased };
        return { doc: collected.join('\n'), docStartLine: idx + 1 };
      }
      idx--;
    }
  } else if (isLineDocComment(lines[idx])) {
    while (idx >= 0 && isLineDocComment(lines[idx]) && lineIndent(lines[idx]) <= declIndent) {
      collected.unshift(lines[idx]);
      idx--;
    }
    return { doc: collected.join('\n'), docStartLine: idx + 2 };
  }
  return { doc: '', docStartLine: startLineOneBased };
}

function extractPythonBodyDocstring(lines, sigEndIdx, endIdx) {
  let idx = sigEndIdx + 1;
  while (idx <= endIdx && lines[idx].trim() === '') {
    idx++;
  }
  if (idx > endIdx) return '';
  const trimmed = lines[idx].trim();
  const openMatch = trimmed.match(/^(?:[rRuU])?("""|''')/);
  if (!openMatch) return '';
  const quote = openMatch[1];
  const openEndPos = trimmed.indexOf(quote) + 3;
  if (trimmed.slice(openEndPos).includes(quote)) {
    return lines[idx];
  }
  const docLines = [lines[idx]];
  for (let j = idx + 1; j <= endIdx; j++) {
    docLines.push(lines[j]);
    if (lines[j].includes(quote)) break;
  }
  return docLines.join('\n');
}

function buildPythonClassSkeleton(fullClassCode, classStartLine = 1, expandedMethodRanges = []) {
  const lines = String(fullClassCode || '').split('\n');
  if (lines.length <= 4) return fullClassCode;
  let classDefRel = 0;
  while (classDefRel < lines.length) {
    const lt = lines[classDefRel].trimStart();
    if (!lt || lt.startsWith('#') || lt.startsWith('@')) {
      classDefRel++;
      continue;
    }
    break;
  }
  if (classDefRel >= lines.length) return fullClassCode;

  const classIndent = (lines[classDefRel].match(/^\s*/) || [''])[0].length;
  const classSigEndRel = findPythonSignatureEndIdx(lines, classDefRel);
  const out = [];
  for (let i = 0; i <= classSigEndRel; i++) out.push(lines[i]);

  let bodyIdx = classSigEndRel + 1;
  while (bodyIdx < lines.length && lines[bodyIdx].trim() === '') bodyIdx++;
  if (bodyIdx < lines.length) {
    const t = lines[bodyIdx].trim();
    if (t.startsWith('"""') || t.startsWith("'''")) {
      const q = t.slice(0, 3);
      if (t.length > 3 && t.slice(3).includes(q)) {
        out.push(lines[bodyIdx]);
        bodyIdx++;
      } else {
        let docEnd = bodyIdx;
        for (let j = bodyIdx + 1; j < lines.length; j++) {
          if (lines[j].includes(q)) { docEnd = j; break; }
        }
        if (docEnd - bodyIdx <= 4) {
          for (let j = bodyIdx; j <= docEnd; j++) out.push(lines[j]);
        } else {
          out.push(lines[bodyIdx]);
          out.push(lines[bodyIdx + 1]);
          const indentStr = (lines[bodyIdx].match(/^\s*/) || ['    '])[0];
          out.push(indentStr + '... (' + (docEnd - bodyIdx - 1) + ' docstring lines folded)');
          out.push(lines[docEnd]);
        }
        bodyIdx = docEnd + 1;
      }
    }
  }

  let methodIndent = null;
  let memberCount = 0;
  for (let i = bodyIdx; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = (raw.match(/^\s*/) || [''])[0].length;
    if (indent <= classIndent) continue;

    if (trimmed.startsWith('@') && (methodIndent === null || indent === methodIndent)) {
      let k = i + 1;
      while (k < lines.length && lines[k].trimStart().startsWith('@')) k++;
      if (k < lines.length && /^(?:async\s+)?def\s+/.test(lines[k].trim())) {
        if (methodIndent === null) methodIndent = indent;
        for (let d = i; d < k; d++) out.push(lines[d]);
        i = k - 1;
        continue;
      }
    }

    const dm = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
    if (dm && (methodIndent === null || indent === methodIndent)) {
      methodIndent = indent;
      memberCount++;
      const mSigEnd = findPythonSignatureEndIdx(lines, i);
      const mEnd = findPythonBlockEndIdx(lines, mSigEnd, indent);
      const absStart = classStartLine + i;
      const absEnd = classStartLine + mEnd;
      const hit = expandedMethodRanges.find((r) => r.startLine <= absEnd && r.endLine >= absStart);
      for (let s = i; s <= mSigEnd; s++) {
        if (s === mSigEnd) {
          const folded = Math.max(1, mEnd - mSigEnd);
          const note = hit
            ? ' # [expanded in <focal symbol="' + hit.name + '"> below]'
            : ' # ... ' + folded + ' lines folded';
          out.push(lines[s] + note);
        } else {
          out.push(lines[s]);
        }
      }
      i = mEnd;
      continue;
    }

    if (methodIndent === null || indent <= methodIndent) {
      if (/^[A-Za-z_][A-Za-z0-9_]*\s*(?::[^=]+)?(?:=.*)?$/.test(trimmed)) {
        out.push(raw);
        memberCount++;
      }
    }
  }

  if (memberCount === 0) {
    return lines.length > 4
      ? lines.slice(0, classSigEndRel + 1).join('\n') + '\n    # ... ' + (lines.length - classSigEndRel - 1) + ' lines folded'
      : fullClassCode;
  }
  return out.join('\n');
}

function extractPythonBlocks(lines, lineIdx, minDocStartLine = 1) {
  const line = lines[lineIdx];
  const m = line.match(/^(async\s+def|def|class)\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
  if (!m) return null;

  const kind = m[1] === 'class' ? 'class' : 'function';
  const name = m[2];
  let decIdx = lineIdx;
  while (decIdx > 0 && /^@[A-Za-z_]/.test(lines[decIdx - 1])) decIdx--;
  const decStartLine = decIdx + 1;
  const leading = extractLeadingDoc(lines, decStartLine);
  const startLine = leading.docStartLine >= minDocStartLine ? leading.docStartLine : decStartLine;
  const effectiveLeadingDoc = startLine === leading.docStartLine ? leading.doc : '';
  const sigEndIdx = findPythonSignatureEndIdx(lines, lineIdx);
  const endIdx = findPythonBlockEndIdx(lines, sigEndIdx, 0);
  const endLine = endIdx + 1;
  const bodyDoc = extractPythonBodyDocstring(lines, sigEndIdx, endIdx);
  const docComment = [effectiveLeadingDoc, bodyDoc].filter(Boolean).join('\n');
  const full = lines.slice(startLine - 1, endIdx + 1).join('\n');
  const results = [];

  if (kind === 'class') {
    results.push({
      name,
      kind: 'class',
      exported: !name.startsWith('_'),
      startLine,
      endLine,
      full,
      skeleton: buildPythonClassSkeleton(full, startLine),
      docComment
    });
    let methodIndent = null;
    let lastMethodEndLine = sigEndIdx + 1;
    for (let mIdx = sigEndIdx + 1; mIdx <= endIdx; mIdx++) {
      const mLine = lines[mIdx];
      const mTrimmed = mLine.trim();
      if (!mTrimmed || mTrimmed.startsWith('#')) continue;
      const indent = (mLine.match(/^\s*/) || [''])[0].length;
      if (indent <= 0) continue;
      const dm = mTrimmed.match(/^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (!dm) continue;
      if (methodIndent === null) methodIndent = indent;
      if (indent !== methodIndent) continue;
      const methodName = dm[1];
      let mDecIdx = mIdx;
      while (
        mDecIdx > sigEndIdx + 1 &&
        lines[mDecIdx - 1].trimStart().startsWith('@') &&
        (lines[mDecIdx - 1].match(/^\s*/) || [''])[0].length === indent
      ) {
        mDecIdx--;
      }
      const mDecStartLine = mDecIdx + 1;
      const mLeading = extractLeadingDoc(lines, mDecStartLine);
      const mStartLine = mLeading.docStartLine > lastMethodEndLine ? mLeading.docStartLine : mDecStartLine;
      const mEffectiveLeadingDoc = mStartLine === mLeading.docStartLine ? mLeading.doc : '';
      const mSigEnd = findPythonSignatureEndIdx(lines, mIdx);
      const mEnd = findPythonBlockEndIdx(lines, mSigEnd, indent);
      const mEndLine = mEnd + 1;
      const mBodyDoc = extractPythonBodyDocstring(lines, mSigEnd, mEnd);
      const mDocComment = [mEffectiveLeadingDoc, mBodyDoc].filter(Boolean).join('\n');
      const mFull = lines.slice(mStartLine - 1, mEnd + 1).join('\n');
      const mFolded = Math.max(1, mEnd - mSigEnd);
      const indentStr = (mLine.match(/^\s*/) || ['    '])[0];
      const mSigLines = lines.slice(mStartLine - 1, mSigEnd + 1).join('\n');
      const mSkel = mEnd - mSigEnd > 2 ? mSigLines + '\n' + indentStr + '    # ... ' + mFolded + ' lines folded' : mFull;
      results.push({
        name: name + '.' + methodName,
        kind: 'method',
        exported: !name.startsWith('_') && !methodName.startsWith('_'),
        startLine: mStartLine,
        endLine: mEndLine,
        full: mFull,
        skeleton: mSkel,
        docComment: mDocComment
      });
      lastMethodEndLine = mEndLine;
      mIdx = mEnd;
    }
  } else {
    const sigLines = lines.slice(startLine - 1, sigEndIdx + 1).join('\n');
    const skeleton = endIdx - sigEndIdx > 2 ? sigLines + '\n    # ... ' + (endIdx - sigEndIdx) + ' lines folded' : full;
    results.push({
      name,
      kind: 'function',
      exported: !name.startsWith('_'),
      startLine,
      endLine,
      full,
      skeleton,
      docComment
    });
  }
  return { blocks: results, endIdx };
}

function extractTsClassMembers(lines, classStartIdx, classEndIdx, exported, maskFn, findBraceEndFn, findStmtEndFn, className = '') {
  const members = [];
  const classSlice = lines.slice(classStartIdx, classEndIdx + 1).join('\n');
  const maskedClassLines = maskFn(classSlice).split('\n');
  let depth = 0;
  let opened = false;
  let relIdx = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let angleDepth = 0;

  while (relIdx < maskedClassLines.length) {
    const absIdx = classStartIdx + relIdx;
    const rawLine = lines[absIdx] || '';
    const trimmed = rawLine.trim();
    const mLine = maskedClassLines[relIdx] || '';

    if (depth === 1 && trimmed && !trimmed.startsWith('//') && !trimmed.startsWith('/*') && !trimmed.startsWith('*') && absIdx < classEndIdx) {
      // 1) Standard class method: 'async text(...) { ... }', '#newResponse(...) { ... }'
      const methodMatch = rawLine.match(/^\s{1,8}(?:(?:public|private|protected|async|static|override|abstract|get|set)\s+)*([A-Za-z_$#][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*\(/);
      if (methodMatch && !['if', 'for', 'while', 'switch', 'catch', 'constructor'].includes(methodMatch[1])) {
        const rawMethodName = methodMatch[1].replace(/^#/, '');
        const mName = className ? (className + '.' + rawMethodName) : rawMethodName;
        let braceRelLine = relIdx;
        while (braceRelLine < maskedClassLines.length && braceRelLine - relIdx < 8 && !maskedClassLines[braceRelLine].includes('{')) {
          braceRelLine++;
        }
        if (braceRelLine < maskedClassLines.length && maskedClassLines[braceRelLine].includes('{')) {
          const mEnd = Math.min(classEndIdx - 1, findBraceEndFn(lines, absIdx));
          if (mEnd >= absIdx + 1 && mEnd < classEndIdx) {
            const mFull = lines.slice(absIdx, mEnd + 1).join('\n');
            const sigIdx = mFull.indexOf('{');
            const mSkel = (sigIdx === -1 || mEnd - absIdx < 3)
              ? mFull
              : mFull.slice(0, sigIdx).trim() + ' { /* ... ' + (mEnd - absIdx - 1) + ' lines folded */ }';
            members.push({
              name: mName,
              kind: 'method',
              exported,
              startLine: absIdx + 1,
              endLine: mEnd + 1,
              full: mFull,
              skeleton: mSkel
            });
            // Advance depth tracking past method lines cleanly
            for (let k = relIdx; k <= mEnd - classStartIdx && k < maskedClassLines.length; k++) {
              for (const ch of maskedClassLines[k]) {
                if (ch === '{') { depth++; opened = true; }
                else if (ch === '}') depth--;
              }
            }
            relIdx = (mEnd - classStartIdx) + 1;
            continue;
          }
        }
      }

      // 2) Class field arrow function / function expression with type annotation: 'text: TextRespond = (...) => { ... }', 'execute = async (context) => { ... }'
      // v0.5.6: Added support for modern TS/JS arrow property method extraction (hono Context.text, etc.)
      // Uses a single unified check: has '=>' and '=' before it with 'name =' or 'name: Type =' pattern
      const arrowFieldMatch = rawLine.match(/^\s{1,8}(?:(?:public|private|protected|readonly|static|override|abstract|declare|async)\s+)*([A-Za-z_$#][A-Za-z0-9_$]*)\s*(?::\s*[^=]+)?=\s*(?:(?:async\s+)\()?/);
      if (arrowFieldMatch && !['if', 'for', 'while', 'switch', 'catch', 'return'].includes(arrowFieldMatch[1])) {
        const rawFieldName = arrowFieldMatch[1].replace(/^#/, '');
        const fName = className ? (className + '.' + rawFieldName) : rawFieldName;
        // Check if this contains an arrow function by looking for '=>' in nearby masked lines
        let bodyBraceLineAbs = -1;
        for (let scan = absIdx; scan <= Math.min(classEndIdx - 1, absIdx + 20); scan++) {
          const mScan = maskedClassLines[scan - classStartIdx] || '';
          const sTrim = mScan.trim();
          if (sTrim.includes('=>')) {
            const arrowPos = mScan.indexOf('=>');
            const afterArrow = mScan.slice(arrowPos + 2);
            const braceInAfter = afterArrow.indexOf('{');
            if (braceInAfter !== -1 && afterArrow.slice(0, braceInAfter).trim() === '') {
              bodyBraceLineAbs = scan;
              break;
            }
            const nextTrim = (maskedClassLines[scan - classStartIdx + 1] || '').trim();
            if (afterArrow.trim() === '' && nextTrim.startsWith('{')) {
              bodyBraceLineAbs = scan + 1;
              break;
            }
            break;
          }
        }
        if (bodyBraceLineAbs !== -1 && bodyBraceLineAbs < classEndIdx) {
          const mEnd = Math.min(classEndIdx - 1, findBraceEndFn(lines, bodyBraceLineAbs));
          if (mEnd >= bodyBraceLineAbs && mEnd < classEndIdx) {
            const actualStartLine = absIdx + 1;
            const leading = extractLeadingDoc(lines, absIdx + 1);
            const docComment = actualStartLine === leading.docStartLine ? leading.doc : '';
            const mFull = lines.slice(actualStartLine - 1, mEnd + 1).join('\n');
            const sigIdx = mFull.indexOf('=>');
            const skeleton = sigIdx !== -1 && mEnd - absIdx >= 3
              ? mFull.slice(0, sigIdx + 2).trim() + ' { /* ... ' + (mEnd - bodyBraceLineAbs - 1) + ' lines folded */ }'
              : mFull;
            members.push({
              name: fName,
              kind: 'method',
              exported,
              startLine: actualStartLine,
              endLine: mEnd + 1,
              full: mFull,
              skeleton: skeleton,
              docComment
            });
            // Advance depth tracking past arrow field method lines cleanly
            for (let k = relIdx; k <= mEnd - classStartIdx && k < maskedClassLines.length; k++) {
              for (const ch of maskedClassLines[k]) {
                if (ch === '{') { depth++; opened = true; }
                else if (ch === '}') depth--;
              }
            }
            relIdx = (mEnd - classStartIdx) + 1;
            continue;
          }
        }
      }
    }

    for (let ci = 0; ci < mLine.length; ci++) {
      const ch = mLine[ci];
      if (!opened) {
        const next = mLine[ci + 1];
        const prev = mLine[ci - 1];
        if (ch === '(') { parenDepth++; continue; }
        if (ch === ')') { parenDepth = Math.max(0, parenDepth - 1); continue; }
        if (ch === '[') { bracketDepth++; continue; }
        if (ch === ']') { bracketDepth = Math.max(0, bracketDepth - 1); continue; }
        if (ch === '<' && next !== '<' && next !== '=' && next !== '-') { angleDepth++; continue; }
        if (ch === '>' && prev !== '=' && prev !== '-' && prev !== '>' && next !== '>' && next !== '=') { angleDepth = Math.max(0, angleDepth - 1); continue; }
        if (parenDepth > 0 || bracketDepth > 0 || angleDepth > 0) continue;
      }
      if (ch === '{') { depth++; opened = true; }
      else if (ch === '}') depth--;
    }
    if (opened && depth <= 0) break;
    relIdx++;
  }
  return members;
}

function normalizeExcludeList(excludeInput) {
  if (!excludeInput) return [];
  const rawArr = Array.isArray(excludeInput)
    ? excludeInput
    : String(excludeInput).split(',');
  const out = [];
  const seen = new Set();
  for (const item of rawArr) {
    const cleaned = String(item || '').trim().replace(/\\/g, '/');
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

function escapeSingleQuotedXmlAttr(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/'/g, '&apos;');
}

function formatExcludedAttr(excludeList) {
  if (!excludeList || excludeList.length === 0) return '';
  return " excluded='" + escapeSingleQuotedXmlAttr(JSON.stringify(excludeList)) + "'";
}

function compileExcludeMatchers(excludeInput) {
  const list = normalizeExcludeList(excludeInput);
  const matchers = [];
  for (const rawPat of list) {
    let pat = rawPat.replace(/^\.\/+/, '').replace(/^\/+/, '');
    if (!pat) continue;
    const trailingSlash = pat.endsWith('/');
    if (trailingSlash) pat = pat + '**';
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
        regexStr += ch.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&');
      }
    }
    const finalRe = hasSlash
      ? new RegExp('^' + regexStr + '$', 'i')
      : hasGlob
        ? new RegExp('(?:^|/)' + regexStr + '$', 'i')
        : new RegExp('(?:^|/)' + regexStr + '(?:/.*)?$', 'i');
    matchers.push(finalRe);
  }
  return matchers;
}

function isExcludedByGlobs(relPath, matchers) {
  if (!matchers || matchers.length === 0) return false;
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
  if (!norm) return false;
  return matchers.some((re) => re.test(norm));
}

function isStructuralDefBlock(b) {
  if (!b || !b.name) return false;
  if (b.kind === 'module') return false;
  if (String(b.name).startsWith('<')) return false;
  return true;
}

function extractBlockSymbolNames(b) {
  if (!isStructuralDefBlock(b)) return [];
  const raw = String(b.name || '').trim();
  if (!raw) return [];
  const out = [];
  if (b.kind === 'const' && raw.includes(',')) {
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

function buildSymbolRegistry(blocks, controlWords) {
  const symbolTableExact = new Set();
  const symbolBestStrength = new Map();
  const symbolDefsByName = new Map();
  const defSymbolsByFile = new Map();
  const parsedDefSymbolsByFile = new Map();

  for (const b of blocks || []) {
    if (!isStructuralDefBlock(b)) continue;
    const names = extractBlockSymbolNames(b);
    if (names.length === 0) continue;
    const strength = b.defStrength === 'fenced' ? 'fenced' : 'parsed';

    let fileSet = defSymbolsByFile.get(b.filePath);
    if (!fileSet) {
      fileSet = new Set();
      defSymbolsByFile.set(b.filePath, fileSet);
    }
    let parsedSet = parsedDefSymbolsByFile.get(b.filePath);
    if (strength === 'parsed' && !parsedSet) {
      parsedSet = new Set();
      parsedDefSymbolsByFile.set(b.filePath, parsedSet);
    }

    for (const n of names) {
      if (!n || controlWords.has(n)) continue;
      symbolTableExact.add(n);
      fileSet.add(n);
      if (strength === 'parsed' && parsedSet) {
        parsedSet.add(n);
        symbolBestStrength.set(n, 'parsed');
      } else if (!symbolBestStrength.has(n)) {
        symbolBestStrength.set(n, 'fenced');
      }
      if (!symbolDefsByName.has(n)) symbolDefsByName.set(n, []);
      symbolDefsByName.get(n).push({
        filePath: b.filePath,
        startLine: b.startLine,
        endLine: b.endLine,
        strength,
        name: n
      });
    }
  }
  return { symbolTableExact, symbolBestStrength, symbolDefsByName, defSymbolsByFile, parsedDefSymbolsByFile };
}

function detectQueryIntent(rawQuery, symbolTableExact, controlWords) {
  const matchedSymbolTokensExact = new Set();
  const matchedSymbolTokensLower = new Set();
  const rawTokens = String(rawQuery || '').match(/[\p{L}_$][\p{L}\p{M}\p{N}_$.]*(?:\(\))?/gu) || [];
  for (const rawTok of rawTokens) {
    const cleanTok = rawTok.replace(/\(\)$/, '').replace(/^\.+|\.+$/g, '');
    if (cleanTok.length < 2) continue;
    if (!/^[\p{L}_$][\p{L}\p{M}\p{N}_$.]*$/u.test(cleanTok)) continue;
    const lower = cleanTok.toLowerCase();
    if (EN_CONVERSATIONAL_STOPWORDS.has(lower) || SYNTAX_NOISE_WORDS.has(lower) || controlWords.has(lower)) continue;

    // Shape match is necessary, NOT sufficient: token MUST exact-match the parser's extracted symbol table.
    let matchedExact = null;
    if (symbolTableExact.has(cleanTok)) {
      matchedExact = cleanTok;
    } else if (cleanTok.includes('.')) {
      const leaf = cleanTok.split('.').pop();
      if (
        leaf &&
        leaf.length >= 2 &&
        !EN_CONVERSATIONAL_STOPWORDS.has(leaf.toLowerCase()) &&
        !SYNTAX_NOISE_WORDS.has(leaf.toLowerCase()) &&
        !controlWords.has(leaf.toLowerCase()) &&
        symbolTableExact.has(leaf)
      ) {
        matchedExact = leaf;
      }
    }

    if (matchedExact) {
      matchedSymbolTokensExact.add(matchedExact);
      matchedSymbolTokensLower.add(matchedExact.toLowerCase());
      if (cleanTok !== matchedExact) {
        matchedSymbolTokensExact.add(cleanTok);
        matchedSymbolTokensLower.add(lower);
      }
    }
  }

  return {
    intent: matchedSymbolTokensExact.size > 0 ? 'symbol' : 'text',
    matchedSymbolTokensExact,
    matchedSymbolTokensLower
  };
}

function hashShingle5Gram(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function compute5GramShingles(text) {
  const tokens = String(text || '').toLowerCase().match(/[\p{L}\p{M}\p{N}_]+/gu) || [];
  const set = new Set();
  if (tokens.length === 0) return set;
  if (tokens.length < 5) {
    set.add(hashShingle5Gram(tokens.join(' ')));
    return set;
  }
  const limit = Math.min(tokens.length, 4000);
  for (let i = 0; i <= limit - 5; i++) {
    set.add(hashShingle5Gram(tokens[i] + ' ' + tokens[i + 1] + ' ' + tokens[i + 2] + ' ' + tokens[i + 3] + ' ' + tokens[i + 4]));
  }
  return set;
}

function jaccardSimilarity(setA, setB) {
  if (!setA || !setB || setA.size === 0 || setB.size === 0) return 0;
  const small = setA.size <= setB.size ? setA : setB;
  const large = setA.size <= setB.size ? setB : setA;
  let inter = 0;
  for (const v of small) {
    if (large.has(v)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function assembleContextSliceXml(opts) {
  const {
    blocks,
    fileEntries,
    fileLineCounts,
    fileHeaders,
    fileFooters,
    rawQuery,
    terms,
    budget,
    maxHops,
    autoExpand,
    rootAttr,
    version,
    subPathTag,
    includeParserAttr,
    isSingleFile = false,
    rawContentByFile = null,
    readFileByRel = null,
    excludeList = [],
    maxInlineChars = 0,
    controlWords,
    maskFn
  } = opts;

  const excludedAttr = formatExcludedAttr(excludeList);

  if (!String(rawQuery || '').trim()) {
    if (!isSingleFile) {
      const treeLines = buildRepositoryFileTree(fileEntries, maxInlineChars > 0 ? Math.min(1800, Math.floor((maxInlineChars - 600) / 4)) : 1800);
      return [
        '<context_slice mode="file_tree_empty_query" root="' + escapeXmlAttr(rootAttr) + '" version="' + version + '"' + (subPathTag || '') + excludedAttr + ' total_files="' + fileEntries.length + '">',
        '  <note>Empty query received. Returning repository file tree overview; call context_slice again with specific symbol or file keywords to retrieve code.</note>',
        '  <repository_file_tree>',
        ...treeLines,
        '  </repository_file_tree>',
        '</context_slice>'
      ].join('\n');
    }

    // Direct Single-File Slice Within Budget & Inline Limit (Empty Query on a Single-File Target)
    const fp = (fileEntries[0] && fileEntries[0].relPath) || (blocks[0] && blocks[0].filePath) || '';
    const totalLines = fileLineCounts.get(fp) || (rawContentByFile && rawContentByFile.get(fp) ? rawContentByFile.get(fp).replace(/\r\n/g, '\n').split('\n').length : 0);
    const rawContent = rawContentByFile ? rawContentByFile.get(fp) : null;
    const rawFileTk = rawContent !== null && rawContent !== undefined
      ? estimateTokens(rawContent)
      : blocks.reduce((acc, b) => acc + (b.rawTk !== undefined ? b.rawTk : estimateTokens(b.full)), 0);

    const isDataSingle = isPureDataOrLockFile(fp);
    const fitsBudget = rawContent !== null && rawContent !== undefined && rawFileTk <= budget && !(isDataSingle && (totalLines > 100 || rawFileTk > 500));
    const fitsInline = !maxInlineChars || (rawContent !== null && rawContent !== undefined && rawContent.length <= maxInlineChars - 350);

    if (fitsBudget && fitsInline) {
      const fileLabel = fp.split('/').pop() || fp || 'file';
      const parserAttr = includeParserAttr && blocks[0] && blocks[0].parserMode ? ' parser="' + escapeXmlAttr(blocks[0].parserMode) + '"' : '';
      return finalizeContextSliceUsed([
        '<context_slice mode="single-file-slice" root="' + escapeXmlAttr(rootAttr) + '" version="' + version + '"' + (subPathTag || '') + excludedAttr + ' budget="' + budget + '" used="__USED__" intent="text">',
        '  <file path="' + escapeXmlAttr(fp) + '" total_lines="' + totalLines + '" shown_lines="' + (totalLines > 0 ? '1-' + totalLines : '1') + '">',
        '    <focal symbol="' + escapeXmlAttr(fileLabel) + '" lines="1-' + Math.max(1, totalLines) + '"' + parserAttr + '>',
        rawContent,
        '    </focal>',
        '  </file>',
        '</context_slice>'
      ].join('\n'));
    }

    if (isDataSingle && (totalLines > 100 || rawFileTk > 500)) {
      const srcText = rawContent || (blocks[0] && blocks[0].full) || '';
      const winData = sliceDataFileWindow(srcText, [], 4, Math.min(320, Math.max(80, budget - 80)), 3);
      const shownStr = formatShownLines(winData.ranges);
      const fileLabel = fp.split('/').pop() || fp || 'file';
      return finalizeContextSliceUsed([
        '<context_slice mode="single-file-slice" root="' + escapeXmlAttr(rootAttr) + '" version="' + version + '"' + (subPathTag || '') + excludedAttr + ' budget="' + budget + '" used="__USED__" intent="text">',
        '  <note>Pure data file exceeds 100 lines (' + totalLines + ' lines, ' + rawFileTk + ' tokens); capped to a compact preview window within budget.</note>',
        '  <file path="' + escapeXmlAttr(fp) + '" total_lines="' + totalLines + '" shown_lines="' + shownStr + '">',
        '    <focal symbol="' + escapeXmlAttr(fileLabel) + '" lines="' + shownStr + '">',
        winData.windowedCode,
        '    </focal>',
        '  </file>',
        '</context_slice>'
      ].join('\n'));
    }

    // Oversized single file with empty query: Outline-First Mode (0 full implementations, 1-line signatures + Coverage summary)
    const sfBlocks = blocks.map((b) => {
      const rTk = b.rawTk !== undefined ? b.rawTk : estimateTokens(b.full);
      const sTk = b.skelTk !== undefined ? b.skelTk : estimateTokens(b.skeleton);
      return { ...b, rawTk: rTk, skelTk: sTk };
    });

    const structuralBlocks = sfBlocks
      .filter((b) => b.kind !== 'module')
      .slice()
      .sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);

    if (structuralBlocks.length === 0 && (rawContent || (sfBlocks[0] && sfBlocks[0].full))) {
      const srcText = rawContent || sfBlocks[0].full;
      const effWinTokens = maxInlineChars > 0
        ? Math.min(Math.max(200, budget - 80), Math.floor((maxInlineChars - 700) / 3.5))
        : Math.max(200, budget - 80);
      const win = sliceSingleFileWindow(srcText, effWinTokens);
      const shownStr = formatShownLines(win.ranges);
      const fileLabel = fp.split('/').pop() || fp || 'file';
      const coverageNote = 'Coverage: 0 full, 0 outlined, 0 omitted (windowed text slice within budget).';
      return finalizeContextSliceUsed([
        '<context_slice mode="single-file-slice" root="' + escapeXmlAttr(rootAttr) + '" version="' + version + '"' + (subPathTag || '') + excludedAttr + ' budget="' + budget + '" used="__USED__" intent="text">',
        '  <note>File exceeds ' + budget + ' token budget (' + rawFileTk + ' tokens total); returning windowed structural slice within budget. ' + coverageNote + '</note>',
        '  <file path="' + escapeXmlAttr(fp) + '" total_lines="' + totalLines + '" shown_lines="' + shownStr + '">',
        '    <focal symbol="' + escapeXmlAttr(fileLabel) + '" lines="' + shownStr + '">',
        win.windowedCode,
        '    </focal>',
        '  </file>',
        '</context_slice>'
      ].join('\n'));
    }

    const skipHdrSf = PLAIN_TEXT_CONFIG_EXT_RE.test(fp) || DOC_EXT_RE.test(fp) || HTML_EXT_RE.test(fp) || isPureDataOrLockFile(fp);
    const hdrSf = !skipHdrSf ? fileHeaders.get(fp) : null;
    let showHdrSf = false;
    let hdrCost = 0;
    if (hdrSf && hdrSf.header) {
      hdrCost = estimateTokens(hdrSf.header) + 12;
      const maxHdrTokens = Math.min(450, Math.floor(budget * 0.12));
      const fitsHdrChars = !maxInlineChars || (hdrSf.header.length + 900 <= maxInlineChars);
      if (hdrCost <= maxHdrTokens && hdrSf.header.length <= 2000 && fitsHdrChars) {
        showHdrSf = true;
      }
    }

    const envelopeTokens = 140 + (showHdrSf ? hdrCost : 0);
    const envelopeChars = 750 + (showHdrSf ? hdrSf.header.length + 60 : 0);
    let usedTokens = envelopeTokens;
    let usedChars = envelopeChars;

    const outlinedEntries = [];
    for (const b of structuralBlocks) {
      const sig = formatOutlineSignature(b);
      const defStrengthAttr = isStructuralDefBlock(b)
        ? ' def_strength="' + (b.defStrength === 'fenced' ? 'fenced' : 'parsed') + '"'
        : '';
      const xmlBlock = '    <skeleton symbol="' + escapeXmlAttr(b.name) + '" lines="' + b.startLine + '-' + b.endLine + '"' + defStrengthAttr + '>' + sig + '</skeleton>';
      const entryTk = estimateTokens(xmlBlock);
      const entryChars = xmlBlock.length + 1;
      if (usedTokens + entryTk > budget) break;
      if (maxInlineChars > 0 && usedChars + entryChars > maxInlineChars) break;
      usedTokens += entryTk;
      usedChars += entryChars;
      outlinedEntries.push({ item: b, xmlBlock });
    }

    const buildOutlinePacket = (count) => {
      const kept = outlinedEntries.slice(0, count);
      const totalSymbols = structuralBlocks.length;
      const outlinedCount = kept.length;
      const omittedCount = Math.max(0, totalSymbols - outlinedCount);
      const lastOutlined = outlinedCount > 0 ? kept[outlinedCount - 1].item : null;
      const firstOmitted = omittedCount > 0 ? structuralBlocks[outlinedCount] : null;
      const omittedStart = firstOmitted
        ? firstOmitted.startLine
        : (lastOutlined ? Math.min(totalLines, lastOutlined.endLine + 1) : 1);
      const omittedEnd = Math.max(omittedStart, totalLines);
      const omittedRangePart = omittedCount > 0
        ? '; lines ' + omittedStart + '-' + omittedEnd + ' omitted'
        : '';
      const coverageSummary = 'Coverage: 0 full, ' + outlinedCount + ' outlined, ' + omittedCount + ' omitted (total ' + totalSymbols + ' symbols' + omittedRangePart + ')';

      const shownRangesSf = [];
      if (showHdrSf) shownRangesSf.push([1, hdrSf.endLine]);
      for (const ent of kept) {
        shownRangesSf.push([ent.item.startLine, ent.item.endLine]);
      }

      const outSf = [
        '<context_slice mode="single-file-slice" root="' + escapeXmlAttr(rootAttr) + '" version="' + version + '"' + (subPathTag || '') + excludedAttr + ' budget="' + budget + '" used="__USED__" intent="text">',
        '  <note>File exceeds ' + budget + ' token budget (' + rawFileTk + ' tokens total); returning outline-first signatures within budget. ' + coverageSummary + '. Call expand_skeleton_cluster or query specific symbols to read full implementations.</note>',
        '  <file path="' + escapeXmlAttr(fp) + '" total_lines="' + totalLines + '" shown_lines="' + formatShownLines(shownRangesSf) + '">'
      ];
      if (showHdrSf) {
        outSf.push('    <file_header lines="1-' + hdrSf.endLine + '">');
        outSf.push(hdrSf.header);
        outSf.push('    </file_header>');
      }
      for (const ent of kept) {
        outSf.push(ent.xmlBlock);
      }
      outSf.push('  </file>');
      outSf.push('</context_slice>');
      const packet = finalizeContextSliceUsed(outSf.join('\n'));
      const tkMatch = packet.match(/ used="(\d+)"/);
      return { packet, tk: tkMatch ? Number(tkMatch[1]) : 0 };
    };

    let keepCount = outlinedEntries.length;
    let built = buildOutlinePacket(keepCount);
    while (keepCount > 0 && ((maxInlineChars > 0 && built.packet.length > maxInlineChars) || built.tk > budget)) {
      const overChars = maxInlineChars > 0 && built.packet.length > maxInlineChars
        ? Math.ceil((built.packet.length - maxInlineChars) / 110)
        : 0;
      const overTk = built.tk > budget ? Math.ceil((built.tk - budget) / 45) : 0;
      keepCount = Math.max(0, keepCount - Math.max(1, overChars, overTk));
      built = buildOutlinePacket(keepCount);
    }
    return built.packet;
  }

  const roleIntents = getQueryRoleIntents(rawQuery);
  const { symbolTableExact, symbolBestStrength, defSymbolsByFile, parsedDefSymbolsByFile } = buildSymbolRegistry(blocks, controlWords);
  const { intent, matchedSymbolTokensExact } = detectQueryIntent(rawQuery, symbolTableExact, controlWords);

  const fileHasDefinerMap = new Map();
  let repoHasAnyParsedDef = false;
  let repoHasAnyQueriedDef = false;
  if (intent === 'symbol') {
    for (const parsedSet of parsedDefSymbolsByFile.values()) {
      if ([...matchedSymbolTokensExact].some((tok) => parsedSet.has(tok))) {
        repoHasAnyParsedDef = true;
        break;
      }
    }
    for (const [fp, defSet] of defSymbolsByFile.entries()) {
      const hasEffective = [...matchedSymbolTokensExact].some((tok) => {
        if (!defSet.has(tok)) return false;
        if (symbolBestStrength.get(tok) === 'parsed') {
          const pSet = parsedDefSymbolsByFile.get(fp);
          return Boolean(pSet && pSet.has(tok));
        }
        return true; // solo fenced symbol (no parsed definer anywhere in repo)
      });
      fileHasDefinerMap.set(fp, hasEffective);
      if (hasEffective) repoHasAnyQueriedDef = true;
    }
  }

  const configWindowByKey = new Map();
  const preparedBlocks = blocks.map((b) => {
    const rel = b.filePath;
    const key = rel + ':' + b.startLine;
    const lineCount = Math.max(1, b.endLine - b.startLine + 1);
    const isDataOrLock = isPureDataOrLockFile(rel);
    const isConfigFile = PLAIN_TEXT_CONFIG_EXT_RE.test(rel);
    const isDocExt = DOC_EXT_RE.test(rel);
    const isHtmlExt = HTML_EXT_RE.test(rel);
    const isHtmlSection = isHtmlExt && String(b.name || '').startsWith('<');
    const origRawTk = b.rawTk !== undefined ? b.rawTk : estimateTokens(b.full);
    const defNames = extractBlockSymbolNames(b);
    const matchedDefNames = intent === 'symbol'
      ? defNames.filter((dn) => matchedSymbolTokensExact.has(dn))
      : [];
    const strength = b.defStrength === 'fenced' ? 'fenced' : 'parsed';
    const isParsedDefiner = matchedDefNames.length > 0 && strength === 'parsed';
    const unshadowedFenced =
      matchedDefNames.length > 0 &&
      strength === 'fenced' &&
      matchedDefNames.some((dn) => symbolBestStrength.get(dn) !== 'parsed');
    const isShadowedFenced = matchedDefNames.length > 0 && strength === 'fenced' && !unshadowedFenced;
    const isEffectiveDefiner = isParsedDefiner || unshadowedFenced;
    const exactDefMatches = isParsedDefiner
      ? matchedDefNames.length
      : matchedDefNames.filter((dn) => symbolBestStrength.get(dn) !== 'parsed').length;
    const isBlockDefiner = isEffectiveDefiner;
    const isFileDefiner = Boolean(fileHasDefinerMap.get(rel));
    const isMentionOnlyBlock = intent === 'symbol' && repoHasAnyQueriedDef && !isFileDefiner;

    let win = null;
    if (isDataOrLock && (lineCount > 100 || origRawTk > 500)) {
      // Strictly forbid full expansion of pure data/config/lock files >100 lines across all phases
      win = sliceDataFileWindow(b.full, terms, 4, 320, 3);
    } else if (b.kind === 'module') {
      if (isConfigFile && lineCount > 200) {
        win = slicePlainTextConfigWindow(b.full, terms);
      } else if (isDocExt && lineCount > 45) {
        win = isMentionOnlyBlock
          ? sliceDocWindow(b.full, terms, 12, 280, 1)
          : sliceDocWindow(b.full, terms, 16, intent === 'text' ? 900 : 480, 2);
      } else if ((isHtmlSection || isHtmlExt) && lineCount > 45) {
        win = isMentionOnlyBlock
          ? sliceDocWindow(b.full, terms, 12, 280, 1)
          : lineCount > 120
            ? sliceHtmlSectionWindow(b.full, b.startLine, terms, 30, Math.min(2400, Math.max(400, Math.floor(budget * 0.4))))
            : null;
      }
    } else if (isHtmlSection && (lineCount > 120 || (isMentionOnlyBlock && lineCount > 45))) {
      win = isMentionOnlyBlock
        ? sliceDocWindow(b.full, terms, 12, 280, 1)
        : sliceHtmlSectionWindow(b.full, b.startLine, terms, 30, Math.min(2400, Math.max(400, Math.floor(budget * 0.4))));
    }
    if (win) configWindowByKey.set(key, win);
    const rawTk = win ? win.tokens : origRawTk;
    const skelTk = isDataOrLock && win
      ? Math.min(b.skelTk !== undefined ? b.skelTk : estimateTokens(b.skeleton), win.tokens)
      : (isDocExt || isMentionOnlyBlock) && win
        ? Math.min(b.skelTk !== undefined ? b.skelTk : estimateTokens(b.skeleton), win.tokens)
        : isDocExt
          ? Math.min(b.skelTk !== undefined ? b.skelTk : estimateTokens(b.skeleton), 480)
          : (b.skelTk !== undefined ? b.skelTk : estimateTokens(b.skeleton));
    return {
      ...b,
      filePath: rel,
      lineCount,
      isDataOrLock,
      origRawTk,
      role: classifyFileRole(rel),
      isDocExt,
      exactDefMatches,
      isBlockDefiner,
      isEffectiveDefiner,
      isShadowedFenced,
      isFileDefiner,
      rawTk,
      skelTk
    };
  });

  // v0.5.4: Pre-cache lowercased block properties to eliminate O(N²) to O(N) redundancy
  // Each block's .toLowerCase() is now computed once, avoiding repeated calls in termDF loop
  const preparedBlockCache = preparedBlocks.map((b) => ({
    b,
    nameLower: b.name.toLowerCase(),
    shortLower: b.name.toLowerCase().includes('.') ? b.name.toLowerCase().split('.').pop() : b.name.toLowerCase(),
    relLower: b.filePath.toLowerCase(),
    fileBaseName: b.filePath.toLowerCase().split('/').pop() || b.filePath.toLowerCase(),
    fileStem: (b.filePath.toLowerCase().split('/').pop() || b.filePath.toLowerCase()).replace(/\.[^.]+$/, ''),
    docLower: String(b.docComment || '').toLowerCase(),
    fullLower: b.full.toLowerCase()
  }));

  const totalBlocks = Math.max(1, preparedBlocks.length);
  const termDF = {};
  for (const t of terms) {
    let df = 0;
    for (const pb of preparedBlockCache) {
      if (
        pb.nameLower.includes(t) ||
        pb.relLower.includes(t) ||
        (pb.b.docComment && pb.docLower.includes(t)) ||
        pb.fullLower.includes(t)
      ) {
        df++;
      }
    }
    termDF[t] = Math.max(1, df);
  }

  const wantsResourceFiles = doesQueryWantResourceFiles(rawQuery);
  const baseScored = preparedBlockCache.map((pb) => {
    const b = pb.b;
    const nameLower = pb.nameLower;
    const shortLower = pb.shortLower;
    const nameWords = splitIdentifierWords(b.name);
    const relLower = pb.relLower;
    const fileBaseName = pb.fileBaseName;
    const fileStem = pb.fileStem;
    const fileNameWords = splitIdentifierWords(fileStem);
    const docLower = pb.docLower;
    const isPlainOrDoc = PLAIN_TEXT_CONFIG_EXT_RE.test(b.filePath) || DOC_EXT_RE.test(b.filePath) || HTML_EXT_RE.test(b.filePath) || b.isDataOrLock;
    const channels = extractCodeAndStringChannels(b.full, isPlainOrDoc, b.filePath);
    let score = 0;
    let asciiMatchedTerms = 0;
    let cjkMatchedTerms = 0;
    let cjkTermScoreAccum = 0;

    for (const t of terms) {
      const df = termDF[t] || 1;
      const idf = Math.log(1 + (totalBlocks / df));
      const scarcity = (df / totalBlocks > 0.3) ? 0.35 : (df / totalBlocks > 0.15) ? 0.7 : 1.25;
      const isCjkTerm = containsCJK(t);
      let termScore = 0;
      let hit = false;

      if (b.kind !== 'module') {
        if (nameLower === t || shortLower === t) { termScore += 64; hit = true; }
        else if (nameWords.includes(t)) { termScore += 42; hit = true; }
        else if (nameLower.includes(t)) { termScore += 26; hit = true; }
      }

      if (fileStem === t) { termScore += 40; hit = true; }
      else if (fileNameWords.includes(t) || fileBaseName.includes(t)) { termScore += 26; hit = true; }
      else if (relLower.includes(t)) { termScore += 8; hit = true; }

      if ((docLower && docLower.includes(t)) || (channels.commentOnlyLower && channels.commentOnlyLower.includes(t))) {
        termScore += isCjkTerm ? (cjkMatchedTerms === 0 ? 12 : 4) : 8;
        hit = true;
      }

      const codeOcc = countOccurrences(channels.codeOnlyLower, t);
      if (codeOcc > 0) {
        const satTf = computeSaturatedTf(codeOcc);
        const bodyAdd = isCjkTerm && cjkMatchedTerms > 0 ? Math.min(5, satTf * 1.1) : satTf * 2.5;
        termScore += bodyAdd;
        hit = true;
      }

      if (channels.stringOnlyLower) {
        const strOcc = countOccurrences(channels.stringOnlyLower, t);
        if (strOcc > 0) {
          termScore += computeSaturatedTf(strOcc) * 0.45;
          hit = true;
        }
      }

      if (hit) {
        if (isCjkTerm) cjkMatchedTerms++;
        else asciiMatchedTerms++;
      }
      const contrib = termScore * idf * scarcity;
      if (isCjkTerm) {
        const cap = 48;
        const delta = Math.max(0, Math.min(contrib, cap - cjkTermScoreAccum));
        score += delta;
        cjkTermScoreAccum += delta;
      } else {
        score += contrib;
      }
    }

    const matchedTerms = asciiMatchedTerms + Math.min(2, cjkMatchedTerms);
    if (matchedTerms >= 2) {
      score *= 1 + 0.35 * (matchedTerms - 1);
    }
    if (score > 0 && (b.kind === 'function' || b.kind === 'method')) score *= 1.18;
    else if (score > 0 && (b.kind === 'class' || b.kind === 'interface' || b.kind === 'type' || b.kind === 'struct')) score *= 1.08;

    let effectiveRole = b.role;
    if (wantsResourceFiles && effectiveRole === 'test' && /(^|\/)fixtures?\//i.test(b.filePath) && !/(\.|_)(test|spec)\.[^/]+$|(^|\/)(tests?|__tests__|specs?)\//i.test(b.filePath)) {
      effectiveRole = 'source';
    }
    const queryNamesThisDataFile = effectiveRole === 'data' && doesQueryNameDataFile(rawQuery, b.filePath);

    if (score > 0) {
      if (intent === 'symbol') {
        if (effectiveRole === 'doc' && !roleIntents.wantsDocs && !b.isEffectiveDefiner) score *= 0.12;
        else if (effectiveRole === 'test' && !roleIntents.wantsTests && !b.isEffectiveDefiner) score *= 0.22;
        else if (effectiveRole === 'data' && !queryNamesThisDataFile) score *= 0.05;
        else if (effectiveRole === 'source') score *= 1.25;
      } else {
        // Natural language / prose queries keep doc ranking intact while downweighting unnamed pure data files
        if (effectiveRole === 'test' && !roleIntents.wantsTests) score *= 0.35;
        else if (effectiveRole === 'data' && !queryNamesThisDataFile) score *= 0.06;
        else if (effectiveRole === 'doc') score *= 1.1;
        else if (effectiveRole === 'source') score *= 1.15;
      }

      if (!wantsResourceFiles && isResourceOrCatalogFile(b.filePath)) {
        score *= 0.4;
      }
    }

    return { ...b, role: effectiveRole, score, matchedTerms };
  });

  const hasDefinerMatches = intent === 'symbol' && baseScored.some((b) => b.isEffectiveDefiner && b.score > 0);
  const scored = baseScored.map((b) => {
    let score = b.score;
    if (score > 0 && intent === 'symbol') {
      if (b.isEffectiveDefiner) {
        if (b.defStrength === 'fenced' && b.role === 'doc' && !roleIntents.wantsDocs && repoHasAnyParsedDef) {
          score *= 1.0;
        }
        const strengthMul = b.defStrength === 'fenced' ? 1.5 : 2.0;
        score *= (strengthMul + 0.25 * Math.min(2, Math.max(0, b.exactDefMatches - 1)));
      } else if (b.isShadowedFenced) {
        // Shadowed fenced doc symbol: no definition boost; gentle mention damping
        score *= hasDefinerMatches ? 0.405 : 0.9;
      } else if (b.isFileDefiner) {
        score *= 1.15;
      } else if (hasDefinerMatches) {
        score *= (b.kind === 'module' || String(b.name || '').startsWith('<')) ? 0.22 : 0.45;
      }
    }
    return { ...b, score: Number(score.toFixed(2)) };
  }).sort((a, b) => b.score - a.score);

  const definerFiles = new Set();
  if (hasDefinerMatches) {
    for (const b of scored) {
      if (b.isEffectiveDefiner && b.score > 0) definerFiles.add(b.filePath);
    }
  }
  const hasDefinerFiles = intent === 'symbol' && definerFiles.size > 0;

  // Build Call Graph with shortName + common dunder guard + parent/method loop avoidance
  const symbolMap = new Map();
  const constSymbolNames = new Set();
  for (let i = 0; i < scored.length; i++) {
    const b = scored[i];
    if (b.name && b.kind !== 'module' && b.role !== 'doc' && b.role !== 'data' && b.defStrength !== 'fenced' && !controlWords.has(b.name)) {
      const rawShort = b.name.includes('.') ? b.name.split('.').pop() : b.name;
      const names = (b.kind === 'const' && rawShort.includes(','))
        ? rawShort.split(',').map((s) => s.trim()).filter(Boolean)
        : [rawShort];
      for (const sn of names) {
        if (!sn || /^__.*__$/.test(sn)) continue;
        if (!symbolMap.has(sn)) symbolMap.set(sn, []);
        symbolMap.get(sn).push(i);
        if (b.kind === 'const') constSymbolNames.add(sn);
      }
    }
  }

  const isChildMethodOf = (child, parent) =>
    child.filePath === parent.filePath &&
    child.kind === 'method' &&
    (child.name.startsWith(parent.name + '.') ||
      (child.startLine > parent.startLine && child.endLine <= parent.endLine));

  // v0.5.5: O(1) Hash lookup optimization for call graph construction
  // Pre-extract tokens from masked content for constant-time symbol lookup
  const callAdj = Array.from({ length: scored.length }, () => new Set());
  const callOutAdj = Array.from({ length: scored.length }, () => new Set());
  for (let i = 0; i < scored.length; i++) {
    const caller = scored[i];
    // v0.5.5: Only call maskFn when we have actual content to analyze
    if (!caller.full) continue;
    const maskedCaller = maskFn(caller.full);
    // v0.5.5: Single-pass identifier extraction for O(1) lookup
    const callerTokens = new Set(maskedCaller.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) || []);
    const callerShort = caller.name.includes('.') ? caller.name.split('.').pop() : caller.name;
    const callerNameSet = new Set([caller.name, callerShort]);

    for (const tok of callerTokens) {
      // v0.5.5: Skip same-name references (avoid self-references)
      if (callerNameSet.has(tok)) continue;
      // v0.5.5: O(1) Map lookup instead of string scanning + array iteration
      const targets = symbolMap.get(tok);
      if (!targets) continue;
      // Check for symbol conflict (must match exactly or be a const/boundary reference)
      const esc = tok.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&');
      const isConstRef = constSymbolNames.has(tok) && tok.length >= 3;
      const re = isConstRef ? new RegExp('\\b' + esc + '\\b', 'm') : new RegExp('\\b' + esc + '\\s*\\(', 'm');
      if (!re.test(maskedCaller)) continue;

      for (const t of targets) {
        const target = scored[t];
        if (isChildMethodOf(target, caller) || isChildMethodOf(caller, target)) continue;
        callOutAdj[i].add(t);
        callAdj[i].add(t);
        callAdj[t].add(i);
      }
    }
  }

  // Focal selection: strictly prefer symbol definers (under intent="symbol") & source/non-data matches + class/method smart deduplication
  const hasSourceMatches = scored.some((b) => b.role === 'source' && b.score > 0);
  const hasNonDataMatches = scored.some((b) => b.role !== 'data' && b.score > 0);
  const eligibleIndices = [];
  for (let i = 0; i < scored.length; i++) {
    if (scored[i].score <= 0) continue;
    if (hasDefinerFiles && !definerFiles.has(scored[i].filePath)) continue;
    if (hasSourceMatches && scored[i].role !== 'source' && !scored[i].isEffectiveDefiner) continue;
    if (hasNonDataMatches && scored[i].role === 'data' && !doesQueryNameDataFile(rawQuery, scored[i].filePath)) continue;
    eligibleIndices.push(i);
  }
  const eligibleDefinerIndices = hasDefinerFiles
    ? eligibleIndices.filter((i) => scored[i].isEffectiveDefiner)
    : [];
  const focalPool = eligibleDefinerIndices.length > 0 ? eligibleDefinerIndices : eligibleIndices;

  const focalSet = new Set();
  const promotedParentClassSet = new Set();
  if (focalPool.length > 0) {
    const topScore = scored[focalPool[0]].score;
    const candidateIdx = eligibleDefinerIndices.length > 0
      ? focalPool.slice(0, 6)
      : focalPool
          .filter((idx, rank) => (rank < 3 && scored[idx].score >= topScore * 0.3) || scored[idx].score >= topScore * 0.55)
          .slice(0, 5);
    const candidateChosen = new Set();
    for (const idx of candidateIdx) {
      const b = scored[idx];
      if (b.kind === 'class' && b.lineCount > 35) {
        const childIndices = [];
        for (let ci = 0; ci < scored.length; ci++) {
          const c = scored[ci];
          if (isChildMethodOf(c, b)) {
            const cShort = c.name.split('.').pop().toLowerCase();
            const explicitHit = terms.some((t) => cShort === t || cShort.includes(t));
            if (explicitHit || c.score >= b.score * 0.55) {
              childIndices.push(ci);
            }
          }
        }
        if (childIndices.length > 0) {
          promotedParentClassSet.add(idx);
          for (const ci of childIndices.slice(0, 4)) candidateChosen.add(ci);
          continue;
        }
      }
      candidateChosen.add(idx);
    }
    for (const idx of candidateChosen) {
      const b = scored[idx];
      if (b.kind === 'method') {
        const hasFullParent = [...candidateChosen].some((pIdx) => {
          const p = scored[pIdx];
          return Boolean(p && p.kind === 'class' && isChildMethodOf(b, p));
        });
        if (hasFullParent) continue;
      }
      focalSet.add(idx);
    }
  }

  // v0.5.4: Same-name overload inclusion - find all same-name variants and include them all
  // When a symbol (e.g., Builder.connectTimeout) is focal, include ALL overloaded variants
  // from the same file with the same name (Kotlin/Java multi-overload support)
  for (const fid of [...focalSet]) {
    const fb = scored[fid];
    const fp = fb.filePath;
    const fn = fb.name;
    // Find all other same-name symbols in the same file
    for (let i = 0; i < scored.length; i++) {
      if (i === fid) continue;
      const s = scored[i];
      if (s.filePath === fp && s.name === fn && s.score > 0 && s.role === 'source') {
        focalSet.add(i);
      }
    }
  }

  // BFS from final focalSet
  const hopDistances = new Map();
  const focalFiles = new Set();
  const bfsQ = [...focalSet];
  for (const fi of bfsQ) {
    hopDistances.set(fi, 0);
    focalFiles.add(scored[fi].filePath);
  }
  let qHead = 0;
  while (qHead < bfsQ.length) {
    const curr = bfsQ[qHead++];
    const curHop = hopDistances.get(curr) ?? 0;
    if (curHop >= maxHops) continue;
    for (const nbr of callAdj[curr]) {
      if (!hopDistances.has(nbr)) {
        hopDistances.set(nbr, curHop + 1);
        bfsQ.push(nbr);
      }
    }
  }

  // Directed downstream callee BFS (max 2+ hops) for accurate dependency coverage
  const calleeHopDistances = new Map();
  const calleeMaxHops = Math.max(2, maxHops);
  const calleeQ = [...focalSet];
  for (const fi of calleeQ) calleeHopDistances.set(fi, 0);
  let cqHead = 0;
  while (cqHead < calleeQ.length) {
    const curr = calleeQ[cqHead++];
    const curHop = calleeHopDistances.get(curr) ?? 0;
    if (curHop >= calleeMaxHops) continue;
    for (const nbr of callOutAdj[curr]) {
      if (!calleeHopDistances.has(nbr)) {
        calleeHopDistances.set(nbr, curHop + 1);
        calleeQ.push(nbr);
      }
    }
  }

  const fileHeaderTokenCache = new Map();
  for (const [fp, hdr] of fileHeaders.entries()) {
    if (PLAIN_TEXT_CONFIG_EXT_RE.test(fp) || DOC_EXT_RE.test(fp) || HTML_EXT_RE.test(fp) || isPureDataOrLockFile(fp)) continue;
    if (hdr && hdr.header) fileHeaderTokenCache.set(fp, estimateTokens(hdr.header) + 12);
  }

  const directCoreFiles = new Set(focalFiles);
  for (const pid of promotedParentClassSet) directCoreFiles.add(scored[pid].filePath);
  const minDirectTerms = Math.min(2, Math.max(1, terms.length));
  for (let i = 0; i < scored.length; i++) {
    const b = scored[i];
    if (b.role !== 'source') continue;
    const h = hopDistances.get(i);
    const isDirectCallable = h === 1 && (b.kind === 'function' || b.kind === 'method' || b.kind === 'class');
    if ((terms.length >= 2 && b.matchedTerms >= minDirectTerms && (!hasDefinerFiles || definerFiles.has(b.filePath))) || isDirectCallable) {
      directCoreFiles.add(b.filePath);
    }
  }

  const isPeripheralIdx = (idx) => {
    if (focalSet.has(idx) || promotedParentClassSet.has(idx)) return false;
    const b = scored[idx];
    if (focalFiles.has(b.filePath)) return false;
    if (hasDefinerFiles && !definerFiles.has(b.filePath) && hopDistances.get(idx) === undefined) return true;
    const h = hopDistances.get(idx);
    if (h !== undefined && h >= 2) return true;
    if (!directCoreFiles.has(b.filePath)) return true;
    if ((b.kind === 'interface' || b.kind === 'type' || b.kind === 'const') && b.matchedTerms <= 1 && h === undefined) {
      return true;
    }
    return false;
  };

  // Two-pass allocation ordering: ALL focal targets first, then promoted parent classes, definer rank -> role -> non-peripheral -> matchedTerms -> hop -> score
  const roleRank = (r) => {
    if (intent === 'text') return r === 'data' ? 3 : r === 'test' ? 2 : 0;
    return r === 'source' ? 0 : r === 'test' ? 1 : r === 'doc' ? 2 : 3;
  };
  const allocOrder = Array.from({ length: scored.length }, (_, i) => i).sort((a, b) => {
    const focA = focalSet.has(a) ? 0 : 1;
    const focB = focalSet.has(b) ? 0 : 1;
    if (focA !== focB) return focA - focB;
    const parA = promotedParentClassSet.has(a) ? 0 : 1;
    const parB = promotedParentClassSet.has(b) ? 0 : 1;
    if (parA !== parB) return parA - parB;
    if (hasDefinerFiles) {
      const defA = scored[a].isBlockDefiner ? 0 : definerFiles.has(scored[a].filePath) ? 1 : 2;
      const defB = scored[b].isBlockDefiner ? 0 : definerFiles.has(scored[b].filePath) ? 1 : 2;
      if (defA !== defB) return defA - defB;
    }
    const rrA = roleRank(scored[a].role);
    const rrB = roleRank(scored[b].role);
    if (rrA !== rrB) return rrA - rrB;
    const perA = isPeripheralIdx(a) ? 1 : 0;
    const perB = isPeripheralIdx(b) ? 1 : 0;
    if (perA !== perB) return perA - perB;
    if (scored[a].matchedTerms !== scored[b].matchedTerms) return scored[b].matchedTerms - scored[a].matchedTerms;
    const hopA = hopDistances.get(a) ?? 99;
    const hopB = hopDistances.get(b) ?? 99;
    if (hopA !== hopB) return hopA - hopB;
    return scored[b].score - scored[a].score;
  });

  const safeBudget = budget > 0 ? Math.max(0, Math.floor(budget * 0.98)) : 0;
  const packetOverhead = 110;
  const coverageReserve = safeBudget >= 2000 ? Math.min(180, Math.floor(safeBudget * 0.03)) : 0;
  const FILE_WRAPPER_RESERVE = 28;
  const BLOCK_WRAPPER_RESERVE = 28;
  let remaining = Math.max(0, safeBudget - packetOverhead - coverageReserve);
  let docBudgetUsed = 0;
  let testBudgetUsed = 0;
  let peripheralBudgetUsed = 0;
  let nonFocalBudgetUsed = 0;
  let autoExpandTokensUsed = 0;
  const docBudgetCap = (intent === 'text' && !roleIntents.wantsTests)
    ? Math.floor(safeBudget * 0.7)
    : hasSourceMatches
      ? Math.min(2048, Math.floor(safeBudget * 0.12))
      : Math.min(6144, Math.floor(safeBudget * 0.5));
  const testBudgetCap = hasSourceMatches ? Math.min(3072, Math.floor(safeBudget * 0.2)) : Math.floor(safeBudget * 0.65);
  const peripheralBudgetCap = Math.min(safeBudget <= 16384 ? Math.floor(safeBudget * 0.22) : Math.floor(safeBudget * 0.25), 3200);
  const nonFocalBudgetCap = Math.max(3200, Math.min(Math.floor(safeBudget * 0.45), 7500));
  const nonFocalAutoExpandCap = Math.max(1200, Math.min(Math.floor(safeBudget * 0.28), 3500));
  const dirBudgetUsed = {};
  const maxDirBudget = safeBudget * 0.72;
  let topFocalScore = 0;
  for (const fi of focalSet) {
    if (scored[fi] && scored[fi].score > topFocalScore) topFocalScore = scored[fi].score;
  }

  const includedIds = new Set();
  const includedFiles = [];
  const includedFilesSet = new Set();
  const openedFiles = new Set();
  const headerChargedFiles = new Set();
  const fullStart1EndLine = new Map();
  const coveredRangesByFile = new Map();
  const partialFiles = new Set();
  const selectedByFile = new Map();
  const fullParentClassesByFile = new Map();
  const skelCandidates = [];
  const candidateItems = [];

  const getHeaderReserve = (item) => {
    if (headerChargedFiles.has(item.filePath)) return 0;
    if (item.kind === 'module' && item.startLine === 1) return 0;
    return fileHeaderTokenCache.get(item.filePath) || 0;
  };
  const getFileOpenReserve = (fp) => (openedFiles.has(fp) ? 0 : FILE_WRAPPER_RESERVE);
  const addCoveredRange = (fp, s, e) => {
    if (!coveredRangesByFile.has(fp)) coveredRangesByFile.set(fp, []);
    coveredRangesByFile.get(fp).push([s, e]);
  };
  const addSelectedBlock = (fp, entry) => {
    if (!includedFilesSet.has(fp)) {
      includedFilesSet.add(fp);
      includedFiles.push(fp);
    }
    if (!selectedByFile.has(fp)) selectedByFile.set(fp, []);
    selectedByFile.get(fp).push(entry);
  };
  const canUseRoleBudget = (role, cost) => {
    if (role === 'doc') return docBudgetUsed + cost <= docBudgetCap;
    if (role === 'test') return testBudgetUsed + cost <= testBudgetCap;
    return true;
  };
  const addRoleBudget = (role, cost) => {
    if (role === 'doc') docBudgetUsed += cost;
    else if (role === 'test') testBudgetUsed += cost;
  };

  let focalFolded = false;
  let focalRequiredTokens = 0;

  for (const idx of allocOrder) {
    const item = scored[idx];
    if (item.kind === 'method') {
      const fullClasses = fullParentClassesByFile.get(item.filePath);
      if (fullClasses && fullClasses.some((cls) => isChildMethodOf(item, cls))) continue;
    }

    const topDir = item.filePath.split('/')[0] || 'root';
    const curDir = dirBudgetUsed[topDir] || 0;
    const hop = hopDistances.get(idx);
    const isFocal = focalSet.has(idx);
    const isPromotedParent = promotedParentClassSet.has(idx);
    const peripheral = isPeripheralIdx(idx);
    const key = item.filePath + ':' + item.startLine;
    const win = configWindowByKey.get(key);
    const hdrCost = getHeaderReserve(item);
    const openCost = getFileOpenReserve(item.filePath);
    const allowFocalDoc = intent === 'text' || !hasSourceMatches || item.isEffectiveDefiner;

    if (item.isDocExt && item.kind === 'module' && intent === 'symbol' && (selectedByFile.get(item.filePath) || []).some((e) => e.item.kind !== 'module')) {
      continue;
    }

    if (isFocal && (item.role !== 'doc' || allowFocalDoc)) {
      const isUnnamedData = item.role === 'data' && !doesQueryNameDataFile(rawQuery, item.filePath);
      const isCappedData = item.isDataOrLock && (item.lineCount > 100 || item.origRawTk > 500);
      const shouldTrackNotice = !isCappedData && !isUnnamedData;
      const fullBlockCost = item.rawTk + BLOCK_WRAPPER_RESERVE + openCost;
      if (shouldTrackNotice) {
        focalRequiredTokens += item.rawTk + BLOCK_WRAPPER_RESERVE + openCost + hdrCost;
      }

      if (fullBlockCost <= remaining) {
        remaining = Math.max(0, remaining - fullBlockCost);
        openedFiles.add(item.filePath);
        if (hdrCost > 0 && hdrCost <= remaining) {
          remaining -= hdrCost;
          headerChargedFiles.add(item.filePath);
        }
        dirBudgetUsed[topDir] = curDir + item.rawTk;
        addRoleBudget(item.role, item.rawTk);
        includedIds.add(key);
        if (item.kind === 'class') {
          if (!fullParentClassesByFile.has(item.filePath)) fullParentClassesByFile.set(item.filePath, []);
          fullParentClassesByFile.get(item.filePath).push(item);
        }
        if (win) {
          for (const r of win.ranges) {
            addCoveredRange(item.filePath, r[0], r[1]);
            if (r[0] === 1) fullStart1EndLine.set(item.filePath, Math.max(fullStart1EndLine.get(item.filePath) || 0, r[1]));
          }
        } else {
          addCoveredRange(item.filePath, item.startLine, item.endLine);
          if (item.startLine === 1) fullStart1EndLine.set(item.filePath, Math.max(fullStart1EndLine.get(item.filePath) || 0, item.endLine));
        }
        addSelectedBlock(item.filePath, { tier: 'full', item, win, autoExpanded: false, cost: item.rawTk, isFocal: true });
      } else {
        if (shouldTrackNotice) focalFolded = true;
        const availForFold = remaining - openCost - BLOCK_WRAPPER_RESERVE;
        let handledFocal = false;
        if (!isCappedData && !win && availForFold >= 60) {
          const folded = sliceFocalWindow(item.full, item.startLine, terms, availForFold);
          const foldedCost = folded.tokens + openCost + BLOCK_WRAPPER_RESERVE;
          if (foldedCost <= remaining) {
            remaining = Math.max(0, remaining - foldedCost);
            openedFiles.add(item.filePath);
            if (hdrCost > 0 && hdrCost <= remaining) {
              remaining -= hdrCost;
              headerChargedFiles.add(item.filePath);
            }
            dirBudgetUsed[topDir] = curDir + folded.tokens;
            addRoleBudget(item.role, folded.tokens);
            includedIds.add(key);
            for (const r of folded.ranges) {
              addCoveredRange(item.filePath, r[0], r[1]);
              if (r[0] === 1) fullStart1EndLine.set(item.filePath, Math.max(fullStart1EndLine.get(item.filePath) || 0, r[1]));
            }
            addSelectedBlock(item.filePath, { tier: 'full', item, win: folded, autoExpanded: false, cost: folded.tokens, isFocal: true });
            handledFocal = true;
          }
        }
        if (!handledFocal) {
          const skelCost = item.skelTk + BLOCK_WRAPPER_RESERVE + openCost;
          if (skelCost <= remaining) {
            remaining = Math.max(0, remaining - skelCost);
            openedFiles.add(item.filePath);
            if (hdrCost > 0 && hdrCost <= remaining) {
              remaining -= hdrCost;
              headerChargedFiles.add(item.filePath);
            }
            dirBudgetUsed[topDir] = curDir + item.skelTk;
            addRoleBudget(item.role, item.skelTk);
            includedIds.add(key);
            partialFiles.add(item.filePath);
            addSelectedBlock(item.filePath, { tier: 'skeleton', item, win, hop: 0, cost: item.skelTk, isFocal: true });
          } else {
            partialFiles.add(item.filePath);
            candidateItems.push(item);
          }
        }
      }
    } else if (isPromotedParent && item.skelTk + BLOCK_WRAPPER_RESERVE + openCost <= remaining) {
      remaining -= item.skelTk + BLOCK_WRAPPER_RESERVE + openCost;
      openedFiles.add(item.filePath);
      if (hdrCost > 0 && hdrCost <= remaining) {
        remaining -= hdrCost;
        headerChargedFiles.add(item.filePath);
      }
      dirBudgetUsed[topDir] = curDir + item.skelTk;
      includedIds.add(key);
      partialFiles.add(item.filePath);
      addSelectedBlock(item.filePath, { tier: 'skeleton', item, win, hop: 1, cost: item.skelTk, isFocal: false });
    } else {
      const totalSkelCost = item.skelTk + BLOCK_WRAPPER_RESERVE + openCost + hdrCost;
      const fitsPeripheral = !peripheral || (peripheralBudgetUsed + totalSkelCost <= peripheralBudgetCap);
      const isFocalCompleteNow = focalSet.size > 0 && !focalFolded;
      const fitsNonFocalCap = !isFocalCompleteNow || (nonFocalBudgetUsed + totalSkelCost <= nonFocalBudgetCap);
      if (
        fitsPeripheral &&
        fitsNonFocalCap &&
        totalSkelCost <= remaining &&
        (curDir + item.skelTk <= maxDirBudget || item.role === 'source') &&
        canUseRoleBudget(item.role, item.skelTk)
      ) {
        const sameFileConst = item.kind === 'const' && (item.exported || /^[A-Z][A-Z0-9_]+$/.test(item.name)) && item.lineCount <= 25 && focalFiles.has(item.filePath);
        const hasStrongScore = focalSet.size === 0
          ? item.score > 0
          : intent === 'symbol'
            ? ((focalFiles.has(item.filePath) && item.score > 0) || (item.role === 'source' && item.matchedTerms >= minDirectTerms && item.score >= Math.max(12, topFocalScore * 0.25)))
            : item.score >= Math.max(6, topFocalScore * 0.2);
        const linked = (hop !== undefined && hop <= maxHops) || hasStrongScore || sameFileConst;
        if (linked) {
          remaining -= totalSkelCost;
          nonFocalBudgetUsed += totalSkelCost;
          openedFiles.add(item.filePath);
          if (hdrCost > 0) headerChargedFiles.add(item.filePath);
          if (peripheral) peripheralBudgetUsed += totalSkelCost;
          dirBudgetUsed[topDir] = curDir + totalSkelCost;
          addRoleBudget(item.role, item.skelTk);
          includedIds.add(key);
          partialFiles.add(item.filePath);
          if (item.skeleton === item.full && !win) addCoveredRange(item.filePath, item.startLine, item.endLine);
          if (autoExpand && item.role === 'source' && !item.isDataOrLock && !isPromotedParent && !peripheral && (!hasDefinerFiles || definerFiles.has(item.filePath))) {
            skelCandidates.push({ idx, item, win, hop: hop ?? null, key, hdrCost });
          } else {
            addSelectedBlock(item.filePath, { tier: 'skeleton', item, win, hop: hop ?? null, cost: item.skelTk, isFocal: false });
          }
        } else {
          partialFiles.add(item.filePath);
          candidateItems.push(item);
        }
      } else {
        partialFiles.add(item.filePath);
        candidateItems.push(item);
      }
    }
  }

  const autoExpandedNames = [];
  if (autoExpand && skelCandidates.length > 0) {
    for (const cand of skelCandidates) {
      const it = cand.item;
      const delta = Math.max(0, it.rawTk - it.skelTk);
      const isComplexCluster = (cand.hop === 1 || it.matchedTerms >= minDirectTerms || (focalSet.size > 0 ? it.score >= topFocalScore * 0.35 : it.score > 0)) && (it.lineCount >= 16 || delta >= 45);
      const canExpandClass = it.kind !== 'class' || (!it.filePath.endsWith('.py') && it.lineCount <= 80);
      const fitsNonFocalExpand = (focalSet.size === 0 || focalFolded || nonFocalBudgetUsed + delta <= nonFocalBudgetCap) && (autoExpandTokensUsed + delta <= nonFocalAutoExpandCap);
      if (!it.isDataOrLock && canExpandClass && isComplexCluster && autoExpandedNames.length < 4 && delta <= remaining && fitsNonFocalExpand) {
        remaining -= delta;
        nonFocalBudgetUsed += delta;
        autoExpandTokensUsed += delta;
        autoExpandedNames.push(it.name);
        if (cand.win) {
          for (const r of cand.win.ranges) {
            addCoveredRange(it.filePath, r[0], r[1]);
            if (r[0] === 1) fullStart1EndLine.set(it.filePath, Math.max(fullStart1EndLine.get(it.filePath) || 0, r[1]));
          }
        } else {
          addCoveredRange(it.filePath, it.startLine, it.endLine);
          if (it.startLine === 1) fullStart1EndLine.set(it.filePath, Math.max(fullStart1EndLine.get(it.filePath) || 0, it.endLine));
        }
        addSelectedBlock(it.filePath, { tier: 'full', item: it, win: cand.win, autoExpanded: true, cost: it.rawTk, isFocal: false });
      } else {
        addSelectedBlock(it.filePath, { tier: 'skeleton', item: it, win: cand.win, hop: cand.hop, cost: it.skelTk, isFocal: false });
      }
    }
  }

  if (includedFiles.length === 0) {
    const treeLines = buildRepositoryFileTree(fileEntries, 1800);
    const outZero = [
      '<context_slice mode="file_tree_zero_matches" root="' + escapeXmlAttr(rootAttr) + '" version="' + version + '"' + (subPathTag || '') + excludedAttr + ' intent="' + intent + '" query="' + escapeXmlAttr(rawQuery) + '">',
      '  <note>WARNING: 0 matches found for query "' + escapeXmlText(rawQuery) + '". Do NOT guess code from this file tree alone—pick valid file paths or symbol names from the tree below and call context_slice again.</note>',
      '  <repository_file_tree>',
      ...treeLines,
      '  </repository_file_tree>'
    ];
    if (isSingleFile && blocks.length > 0) {
      outZero.push('  <file_symbol_outline>');
      const sortedSym = blocks.slice().sort((a, b) => a.startLine - b.startLine).slice(0, 45);
      for (const sb of sortedSym) {
        outZero.push('    line ' + sb.startLine + '-' + sb.endLine + ': ' + sb.kind + ' ' + sb.name);
      }
      outZero.push('  </file_symbol_outline>');
    }
    outZero.push('</context_slice>');
    return outZero.join('\n');
  }

  // Scheme D: Bounded Top-20 Candidate 5-Gram Shingling Near-Duplicate Folding (Jaccard >= 0.7)
  // Never stubs a file holding a primary query symbol definition.
  const stubDemotedByFile = new Map();
  if (!isSingleFile && includedFiles.length >= 2) {
    const topCandidates = includedFiles.slice(0, 20);
    const getFileTextForShingle = (fp) => {
      if (rawContentByFile && rawContentByFile.has(fp)) return rawContentByFile.get(fp);
      if (typeof readFileByRel === 'function') {
        const txt = readFileByRel(fp);
        if (typeof txt === 'string') return txt;
      }
      return (selectedByFile.get(fp) || []).map((e) => e.item.full || '').join('\n');
    };
    const maxScoreByFile = new Map();
    for (const fp of topCandidates) {
      const ents = selectedByFile.get(fp) || [];
      let mx = 0;
      for (const e of ents) if (e.item.score > mx) mx = e.item.score;
      maxScoreByFile.set(fp, mx);
    }
    const shingleRankOrder = topCandidates.slice().sort((a, b) => {
      const defA = definerFiles.has(a) ? 0 : 1;
      const defB = definerFiles.has(b) ? 0 : 1;
      if (defA !== defB) return defA - defB;
      return (maxScoreByFile.get(b) || 0) - (maxScoreByFile.get(a) || 0);
    });
    const keptShingles = [];
    for (const fp of shingleRankOrder) {
      const txt = getFileTextForShingle(fp);
      const sig = compute5GramShingles(txt);
      if (sig.size === 0) continue;
      const isProtected = definerFiles.has(fp);
      if (!isProtected) {
        let dupWinner = null;
        for (const kept of keptShingles) {
          if (jaccardSimilarity(sig, kept.sig) >= 0.7) {
            dupWinner = kept.fp;
            break;
          }
        }
        if (dupWinner) {
          stubDemotedByFile.set(fp, dupWinner);
          const ents = selectedByFile.get(fp) || [];
          let reclaimed = 0;
          for (const e of ents) reclaimed += (e.cost || 0);
          remaining = Math.min(budget, remaining + reclaimed);
          if (headerChargedFiles.has(fp)) {
            remaining = Math.min(budget, remaining + (fileHeaderTokenCache.get(fp) || 0));
            headerChargedFiles.delete(fp);
          }
          continue;
        }
      }
      keptShingles.push({ fp, sig });
    }
  }

  const headerByFile = new Map();
  const headerEndByFile = new Map();
  for (const fp of includedFiles) {
    if (stubDemotedByFile.has(fp)) continue;
    if (!headerChargedFiles.has(fp)) continue;
    if (PLAIN_TEXT_CONFIG_EXT_RE.test(fp) || DOC_EXT_RE.test(fp) || HTML_EXT_RE.test(fp) || isPureDataOrLockFile(fp)) continue;
    const entries = selectedByFile.get(fp) || [];
    const hasStart1ModuleSkel = entries.some((e) => e.tier === 'skeleton' && e.item.kind === 'module' && e.item.startLine === 1);
    if (hasStart1ModuleSkel) continue;
    const hdr = fileHeaders.get(fp);
    if (!hdr) continue;
    if ((fullStart1EndLine.get(fp) || 0) >= hdr.endLine) continue;
    headerEndByFile.set(fp, hdr.endLine);
    headerByFile.set(fp, hdr);
  }

  const footerByFile = new Map();
  for (const fp of includedFiles) {
    if (stubDemotedByFile.has(fp)) continue;
    if (PLAIN_TEXT_CONFIG_EXT_RE.test(fp) || DOC_EXT_RE.test(fp) || HTML_EXT_RE.test(fp) || isPureDataOrLockFile(fp)) continue;
    if (!directCoreFiles.has(fp)) continue;
    const ftr = fileFooters.get(fp);
    if (!ftr) continue;
    const ranges = coveredRangesByFile.get(fp) || [];
    const totalLines = fileLineCounts.get(fp) || 0;
    const wholeFileCovered = ranges.some((r) => r[0] <= 1 && r[1] >= totalLines);
    if (!partialFiles.has(fp) && wholeFileCovered) continue;
    const hdrEnd = headerEndByFile.get(fp) || 0;
    const uncovered = ftr.chunks.filter((c) => c.startLine > hdrEnd && !ranges.some((r) => c.startLine >= r[0] && c.endLine <= r[1]));
    if (uncovered.length > 0) {
      const ftrText = uncovered.map((c) => c.text).join('\n');
      const ftrCost = estimateTokens(ftrText) + 14;
      if (ftrCost <= remaining) {
        remaining -= ftrCost;
        footerByFile.set(fp, {
          startLine: uncovered[0].startLine,
          endLine: uncovered[uncovered.length - 1].endLine,
          text: ftrText,
          chunks: uncovered
        });
      }
    }
  }

  const renderFiles = [];
  for (const fp of includedFiles) {
    const totalLines = fileLineCounts.get(fp) || 0;
    if (stubDemotedByFile.has(fp)) {
      renderFiles.push({ fp, totalLines, stubWinner: stubDemotedByFile.get(fp), blocks: [] });
      continue;
    }
    const rawEntries0 = (selectedByFile.get(fp) || []).slice().sort((a, b) => a.item.startLine - b.item.startLine);
    const hasNonModuleFull = rawEntries0.some((e) => e.tier === 'full' && e.item.kind !== 'module');
    const hasNonModuleAny = hasNonModuleFull || rawEntries0.some((e) => e.tier !== 'full' && e.item.kind !== 'module');
    const hasModuleFull = rawEntries0.some((e) => e.tier === 'full' && e.item.kind === 'module');
    const rawEntries = (intent === 'symbol' && hasNonModuleAny)
      ? rawEntries0.filter((e) => e.item.kind !== 'module')
      : (intent === 'text' && hasModuleFull)
        ? rawEntries0.filter((e) => e.item.kind === 'module')
        : rawEntries0;
    const fullClasses = rawEntries.filter((e) => e.tier === 'full' && e.item.kind === 'class').map((e) => e.item);
    const structuralPyClasses = /\.pyw?$/i.test(fp)
      ? rawEntries.filter((e) => e.item.kind === 'class').map((e) => e.item)
      : [];
    const entries = rawEntries.filter(
      (e) =>
        !(
          e.tier === 'skeleton' &&
          e.item.kind === 'method' &&
          (fullClasses.some((cls) => isChildMethodOf(e.item, cls)) ||
            structuralPyClasses.some((cls) => isChildMethodOf(e.item, cls)))
        )
    );
    const fullEntries = entries.filter((e) => e.tier === 'full');
    const hdr = headerByFile.get(fp);
    const ftr = footerByFile.get(fp);
    const blkList = [];

    for (const ent of entries) {
      const it = ent.item;
      const scoreAttr = ' score="' + Number(it.score || 0).toFixed(1) + '"';
      const defStrengthAttr = isStructuralDefBlock(it)
        ? ' def_strength="' + (it.defStrength === 'fenced' ? 'fenced' : 'parsed') + '"'
        : '';
      if (ent.tier === 'full') {
        const contentText = ent.win ? ent.win.windowedCode : it.full;
        const itemRanges = ent.win ? ent.win.ranges : [[it.startLine, it.endLine]];
        const linesAttr = ent.win ? formatShownLines(ent.win.ranges) : (it.startLine + '-' + it.endLine);
        const parserAttr = includeParserAttr && it.parserMode ? ' parser="' + escapeXmlAttr(it.parserMode) + '"' : '';
        const autoAttr = ent.autoExpanded ? ' autoExpanded="true"' : '';
        blkList.push({
          tier: 'full',
          isFocal: Boolean(ent.isFocal),
          item: it,
          body: contentText,
          ranges: itemRanges,
          linesAttr,
          parserAttr,
          autoAttr,
          hopAttr: '',
          defStrengthAttr,
          scoreAttr
        });
      } else {
        let skelBody = ent.win ? ent.win.windowedCode : it.skeleton;
        if (!ent.win && it.kind === 'class' && /\.pyw?$/i.test(fp)) {
          const expandedChildRanges = fullEntries
            .filter((fe) => isChildMethodOf(fe.item, it))
            .map((fe) => ({ name: fe.item.name, startLine: fe.item.startLine, endLine: fe.item.endLine }));
          if (expandedChildRanges.length > 0) {
            skelBody = buildPythonClassSkeleton(it.full, it.startLine, expandedChildRanges);
          }
        }
        const hopAttr = (ent.hop !== null && ent.hop !== undefined) ? ' hop="' + ent.hop + '"' : '';
        const itemRanges = ent.win ? ent.win.ranges : [[it.startLine, it.endLine]];
        const linesAttr = ent.win ? formatShownLines(ent.win.ranges) : (it.startLine + '-' + it.endLine);
        blkList.push({
          tier: 'skeleton',
          isFocal: Boolean(ent.isFocal),
          item: it,
          body: skelBody,
          ranges: itemRanges,
          linesAttr,
          parserAttr: '',
          autoAttr: '',
          hopAttr,
          defStrengthAttr,
          scoreAttr
        });
      }
    }
    renderFiles.push({ fp, totalLines, hdr, ftr, blocks: blkList });
  }

  const isFocalComplete = focalSet.size > 0 && !focalFolded;
  const focalCompleteAttr = isFocalComplete ? ' focal_complete="true"' : '';
  let keptOmitted = candidateItems
    .filter((it) =>
      it.score >= Math.max(10, topFocalScore * 0.28) &&
      (intent !== 'symbol' || it.role === 'source') &&
      !includedIds.has(it.filePath + ':' + it.startLine) &&
      !stubDemotedByFile.has(it.filePath)
    )
    .slice(0, isFocalComplete ? 2 : 3);
  let coverageLimit = focalFolded
    ? (budget > 0 && budget <= 4500 ? 6 : 8)
    : (budget > 0 && budget <= 4500 ? 4 : 6);
  const buildDependencyCoverage = (limit) => {
    if (limit <= 0) return [];
    const renderedFullKeys = new Set();
    const renderedSkelKeys = new Set();
    for (const rf of renderFiles) {
      if (rf.stubWinner) continue;
      for (const blk of rf.blocks) {
        const k = blk.item.filePath + ':' + blk.item.startLine;
        if (blk.tier === 'full') renderedFullKeys.add(k);
        else renderedSkelKeys.add(k);
      }
    }
    const candidates = [];
    const seenKeys = new Set();
    for (let i = 0; i < scored.length; i++) {
      const b = scored[i];
      if (!isStructuralDefBlock(b)) continue;
      if (b.role === 'doc' || b.role === 'data') continue;
      if (stubDemotedByFile.has(b.filePath)) continue;
      const k = b.filePath + ':' + b.startLine;
      if (renderedFullKeys.has(k) || seenKeys.has(k)) continue;
      const hop = hopDistances.get(i);
      const calleeHop = calleeHopDistances.get(i);
      const isSkel = renderedSkelKeys.has(k);
      if (hop === undefined && calleeHop === undefined && !isSkel && b.score <= 0) continue;
      const isGiantClass = b.kind === 'class' && b.lineCount > 50;
      const inFocalFile = focalFiles.has(b.filePath);
      if (isFocalComplete) {
        // Prune same-file internal methods/functions: they are already part of the file outline.
        // Listing them in [FOLDED] triggers over-exploration traps in small models.
        if (inFocalFile) continue;
        // For external symbols, only retain direct callees or core interface/type declarations
        if (calleeHop !== 1 && hop !== 1) continue;
        if (b.kind !== 'interface' && b.kind !== 'type' && b.kind !== 'class') continue;
        if (b.lineCount < 6) continue;
      }
      seenKeys.add(k);
      const tierPri =
        (calleeHop === 1 && inFocalFile) ? 0 :
        (calleeHop === 2 && inFocalFile) ? 1 :
        calleeHop === 1 ? 2 :
        calleeHop === 2 ? 3 :
        (inFocalFile && hop === 1) ? 4 :
        hop === 1 ? 5 :
        (inFocalFile && hop === 2) ? 6 :
        (inFocalFile && isSkel) ? 7 :
        hop === 2 ? 8 :
        inFocalFile ? 9 :
        isSkel ? 10 : 11;
      const kindPri = (b.kind === 'function' || b.kind === 'method' || b.kind === 'const') ? 0 : 1;
      candidates.push({ b, isGiantClass, tierPri, inFocalFile, kindPri });
    }
    candidates.sort((a, b) =>
      (a.isGiantClass === b.isGiantClass ? 0 : a.isGiantClass ? 1 : -1) ||
      (a.tierPri - b.tierPri) ||
      (a.inFocalFile === b.inFocalFile ? 0 : a.inFocalFile ? -1 : 1) ||
      (a.kindPri - b.kindPri) ||
      (b.b.score - a.b.score) ||
      (a.b.startLine - b.b.startLine)
    );
    return candidates.slice(0, limit).map((c) => c.b);
  };
  const expandAttr = autoExpandedNames.length > 0 ? ' autoExpanded="' + escapeXmlAttr(autoExpandedNames.join(',')) + '"' : '';
  const recommendedBudget = focalRequiredTokens > budget ? computeRecommendedBudget(focalRequiredTokens) : budget;

  const renderPacket = (withNotice) => {
    const out = [
      '<context_slice mode="progressive-structural-slice" root="' + escapeXmlAttr(rootAttr) + '" version="' + version + '"' + (subPathTag || '') + excludedAttr + ' budget="' + budget + '" used="__USED__"' + focalCompleteAttr + expandAttr + ' intent="' + intent + '">'
    ];
    if (withNotice) {
      const notice = formatBudgetNotice('__USED_VAL__', budget, focalRequiredTokens, recommendedBudget);
      out.push('  <note>' + escapeXmlText(notice) + '</note>');
    } else if (isFocalComplete) {
      out.push('  <note>Target implementation is fully captured in the slice (focal_complete="true"). Necessary interfaces, constants, and enclosing definitions are present. Do NOT expand folded symbols unless an unresolved external type reference prevents code completion.</note>');
    }
    for (const rf of renderFiles) {
      if (rf.stubWinner) {
        const stubLine = Math.max(1, rf.totalLines);
        out.push('  <file path="' + escapeXmlAttr(rf.fp) + '" total_lines="' + rf.totalLines + '" shown_lines="1-1">');
        out.push('    <stub path="' + escapeXmlAttr(rf.fp) + '" note="' + escapeXmlAttr('near-duplicate of ' + rf.stubWinner) + '" lines="1-' + stubLine + '"/>');
        out.push('  </file>');
        continue;
      }
      if (!rf.hdr && !rf.ftr && rf.blocks.length === 0) continue;
      const shownRanges = [];
      if (rf.hdr) shownRanges.push([1, rf.hdr.endLine]);
      for (const blk of rf.blocks) shownRanges.push(...blk.ranges);
      if (rf.ftr) {
        for (const c of rf.ftr.chunks) shownRanges.push([c.startLine, c.endLine]);
      }
      out.push('  <file path="' + escapeXmlAttr(rf.fp) + '" total_lines="' + rf.totalLines + '" shown_lines="' + formatShownLines(shownRanges) + '">');
      if (rf.hdr) {
        out.push('    <file_header lines="1-' + rf.hdr.endLine + '">');
        out.push(rf.hdr.header);
        out.push('    </file_header>');
      }
      for (const blk of rf.blocks) {
        if (blk.tier === 'full') {
          out.push('    <focal symbol="' + escapeXmlAttr(blk.item.name) + '" lines="' + blk.linesAttr + '"' + blk.parserAttr + blk.defStrengthAttr + blk.autoAttr + blk.scoreAttr + '>');
          out.push(blk.body);
          out.push('    </focal>');
        } else {
          out.push('    <skeleton symbol="' + escapeXmlAttr(blk.item.name) + '" lines="' + blk.linesAttr + '"' + blk.hopAttr + blk.defStrengthAttr + blk.scoreAttr + '>');
          out.push(blk.body);
          out.push('    </skeleton>');
        }
      }
      if (rf.ftr) {
        out.push('    <file_footer lines="' + rf.ftr.startLine + '-' + rf.ftr.endLine + '">');
        out.push(rf.ftr.text);
        out.push('    </file_footer>');
      }
      out.push('  </file>');
    }
    if (keptOmitted.length > 0) {
      out.push('  <omitted_top_matches>');
      for (const o of keptOmitted) {
        out.push('    <!-- Omitted: ' + o.filePath + ':' + o.startLine + ' (' + o.name + ', score: ' + o.score.toFixed(1) + ') — consider expanding -->');
      }
      out.push('  </omitted_top_matches>');
    }
    const coverageItems = buildDependencyCoverage(coverageLimit);
    if (coverageItems.length > 0) {
      out.push('  <dependency_coverage>');
      for (const ci of coverageItems) {
        out.push('    [FOLDED]: ' + escapeXmlText(ci.name) + ' (' + escapeXmlText(ci.filePath) + ':' + ci.startLine + ')');
      }
      out.push('  </dependency_coverage>');
    }
    out.push('</context_slice>');
    return out.join('\n');
  };

  let showBudgetNotice = focalFolded && budget > 0 && focalRequiredTokens > budget;
  let draftXml = renderPacket(showBudgetNotice);
  let draftTk = estimateTokens(draftXml.replace(' used="__USED__"', ' used="99999"').replace(/__USED_VAL__/g, '99999'));

  const exceedsLimits = () =>
    (budget > 0 && draftTk > budget) ||
    (maxInlineChars > 0 && draftXml.length > maxInlineChars);

  if (exceedsLimits()) {
    let guard = 0;
    while (exceedsLimits() && guard < 120) {
      guard++;
      let trimmed = false;
      if (keptOmitted.length > 0) {
        keptOmitted = [];
        trimmed = true;
      }
      if (!trimmed) {
        for (let fi = renderFiles.length - 1; fi >= 0 && !trimmed; fi--) {
          if (renderFiles[fi].ftr) {
            renderFiles[fi].ftr = null;
            trimmed = true;
          }
        }
      }
      if (!trimmed) {
        for (let fi = renderFiles.length - 1; fi >= 0 && !trimmed; fi--) {
          if (renderFiles[fi].hdr && !renderFiles[fi].blocks.some((b) => b.isFocal)) {
            renderFiles[fi].hdr = null;
            trimmed = true;
          }
        }
      }
      if (!trimmed) {
        for (let fi = renderFiles.length - 1; fi >= 0 && !trimmed; fi--) {
          const idx = renderFiles[fi].blocks.findIndex((b) => b.tier === 'skeleton' && !b.isFocal);
          if (idx !== -1) {
            renderFiles[fi].blocks.splice(idx, 1);
            trimmed = true;
          }
        }
      }
      if (!trimmed) {
        for (let fi = renderFiles.length - 1; fi >= 0 && !trimmed; fi--) {
          const idx = renderFiles[fi].blocks.findIndex((b) => !b.isFocal);
          if (idx !== -1) {
            renderFiles[fi].blocks.splice(idx, 1);
            trimmed = true;
          }
        }
      }
      if (!trimmed) {
        for (let fi = renderFiles.length - 1; fi >= 0 && !trimmed; fi--) {
          if (renderFiles[fi].hdr) {
            renderFiles[fi].hdr = null;
            trimmed = true;
          }
        }
      }
      if (!trimmed && coverageLimit > 6) {
        coverageLimit = 6;
        trimmed = true;
      }
      if (!trimmed) {
        for (let fi = renderFiles.length - 1; fi >= 0 && !trimmed; fi--) {
          const blks = renderFiles[fi].blocks;
          if (blks.length > 1) {
            const removed = blks.pop();
            if (removed && removed.isFocal && !removed.item.isDataOrLock) focalFolded = true;
            trimmed = true;
          }
        }
      }
      if (!trimmed && coverageLimit > 3) {
        coverageLimit = 3;
        trimmed = true;
      }
      if (!trimmed) {
        let largestFi = -1;
        let largestBi = -1;
        let largestTk = 0;
        for (let fi = 0; fi < renderFiles.length; fi++) {
          for (let bi = 0; bi < renderFiles[fi].blocks.length; bi++) {
            const bTk = estimateTokens(renderFiles[fi].blocks[bi].body);
            if (bTk > largestTk) {
              largestTk = bTk;
              largestFi = fi;
              largestBi = bi;
            }
          }
        }
        if (largestFi !== -1 && largestTk > 48) {
          const blk = renderFiles[largestFi].blocks[largestBi];
          const overTk = budget > 0 && draftTk > budget ? (draftTk - budget) : 0;
          const overCharTk = maxInlineChars > 0 && draftXml.length > maxInlineChars ? Math.ceil((draftXml.length - maxInlineChars) / 3.2) : 0;
          const targetTk = Math.max(48, largestTk - Math.max(overTk, overCharTk) - 48);
          if (targetTk < largestTk) {
            const folded = sliceFocalWindow(blk.body, (blk.ranges[0] && blk.ranges[0][0]) || blk.item.startLine, terms, targetTk);
            if (folded.tokens < largestTk) {
              blk.body = folded.windowedCode;
              blk.ranges = folded.ranges;
              blk.linesAttr = formatShownLines(folded.ranges);
              if (blk.isFocal && !blk.item.isDataOrLock) {
                focalFolded = true;
                if (focalRequiredTokens === 0) focalRequiredTokens = blk.item.origRawTk + 38;
              }
              trimmed = true;
            }
          }
        }
      }
      if (!trimmed && renderFiles.length > 1) {
        const droppedFile = renderFiles.pop();
        if (droppedFile && droppedFile.blocks.some((b) => b.isFocal && !b.item.isDataOrLock)) {
          focalFolded = true;
          if (focalRequiredTokens === 0) {
            focalRequiredTokens = droppedFile.blocks.reduce((acc, b) => acc + (b.item.origRawTk || b.item.rawTk) + 38, 0);
          }
        }
        trimmed = true;
      }
      if (!trimmed && coverageLimit > 0) {
        coverageLimit = 0;
        trimmed = true;
      }
      if (!trimmed) break;
      showBudgetNotice = focalFolded && budget > 0 && focalRequiredTokens > budget;
      draftXml = renderPacket(showBudgetNotice);
      draftTk = estimateTokens(draftXml.replace(' used="__USED__"', ' used="99999"').replace(/__USED_VAL__/g, '99999'));
    }
  }

  return finalizeContextSliceUsed(draftXml);
}


const TOOL_DEF = {
  name: 'get_context_slice',
  description: 'PRIMARY code-reading tool (v0.6.0) with Tree-sitter WASM / State-Machine structural parsing, True Call Graph, Definition-First Intent Weighting, Outline-First Large-File Maps, Near-Duplicate Stub Folding, and Dual-State File Tree. When focal_complete="true" and needed symbols are already shown in <focal>, answer directly without unnecessary expand_skeleton_cluster calls.',
  annotations: { readOnlyHint: true },
  _meta: { 'anthropic/maxResultSizeChars': 200000 },
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Task or symbol keywords (Universal Unicode across CJK/Kana/Hangul/Thai + all space-delimited scripts). MANDATORY FOR AI AGENT CALLERS: ContextSlice performs exact AST symbol, file path, and comment matching without internal semantic expansion. When handling natural language queries, the calling AI Agent (e.g. Claude) must first analyze semantic intent and extract relevant code identifiers. FOR NON-ENGLISH QUERIES: Translate the prompt into English first, then extract programming keywords (function names, class/type names, variable names, API endpoints, technical terms). RECOMMENDED QUERY FORMAT: Use a hybrid "Language + Intent + Keywords" format (e.g. "TypeScript user login auth verifyToken JwtStrategy" or "Python data export csv generate_report ExportService") combining native terms (for matching localized comments/docstrings) with English code identifiers (for matching AST symbols). ADAPTIVE RETRY: If search results are sub-optimal (e.g. focal_complete != "true", key symbols missing, or empty matches), the Agent MUST autonomously retry with alternative keyword variations, related symbol names, synonyms, or broader technical terms. Empty query behavior: when omitted or empty ("") on a directory, returns a file-tree overview; when empty on a single file, returns an outline-first symbol map. Pass explicit terms for focused code retrieval.', default: '' },
      projectPath: { type: 'string', description: 'Required. Absolute path to target project directory or single file. Absent/null projectPath returns a <parameter_error> (does not fall back to server cwd).' },
      subPath: { type: 'string', description: 'Optional sub-directory or single file path relative to projectPath (e.g. src/auth or index.html)' },
      budget: { type: 'number', description: 'Max token budget (default 8000, capped by 38000 inline chars)' },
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
      budget: { type: 'number', description: 'Max token budget for expanded code (default 8000, capped by 38000 inline chars)' },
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

const BINARY_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|ico|icns|tiff?|svg|mp4|mov|avi|mkv|webm|wmv|flv|mp3|wav|ogg|flac|aac|m4a|wma|zip|rar|7z|tar|gz|bz2|xz|tgz|iso|dmg|exe|dll|so|dylib|bin|o|a|obj|lib|wasm|class|jar|war|pyc|pyo|ttf|otf|woff2?|eot|pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|db|sqlite3?|mdb|psd|ai|sketch|fig|xd|blend|fbx|glb|gltf)$/i;
const NOISE_FILE_RE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|Gemfile\.lock|composer\.lock|go\.sum|Podfile\.lock|packages\.lock\.json|\.env(\..*)?|\.pem|\.key|credentials\.json|service-account.*\.json|secrets\.json)$|\.min\.(js|mjs|cjs|css)$|\.map$/i;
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
const TREE_SITTER_JS_B64 = 'dmFyIE1vZHVsZT12b2lkIDAhPT1Nb2R1bGU/TW9kdWxlOnt9LFRyZWVTaXR0ZXI9ZnVuY3Rpb24oKXt2YXIgaW5pdFByb21pc2UsZG9jdW1lbnQ9Im9iamVjdCI9PXR5cGVvZiB3aW5kb3c/e2N1cnJlbnRTY3JpcHQ6d2luZG93LmRvY3VtZW50LmN1cnJlbnRTY3JpcHR9Om51bGw7Y2xhc3MgUGFyc2Vye2NvbnN0cnVjdG9yKCl7dGhpcy5pbml0aWFsaXplKCl9aW5pdGlhbGl6ZSgpe3Rocm93IG5ldyBFcnJvcigiY2Fubm90IGNvbnN0cnVjdCBhIFBhcnNlciBiZWZvcmUgY2FsbGluZyBgaW5pdCgpYCIpfXN0YXRpYyBpbml0KG1vZHVsZU9wdGlvbnMpe3JldHVybiBpbml0UHJvbWlzZXx8KE1vZHVsZT1PYmplY3QuYXNzaWduKHt9LE1vZHVsZSxtb2R1bGVPcHRpb25zKSxpbml0UHJvbWlzZT1uZXcgUHJvbWlzZSgocmVzb2x2ZUluaXRQcm9taXNlPT57dmFyIG1vZHVsZU92ZXJyaWRlcz1PYmplY3QuYXNzaWduKHt9LE1vZHVsZSksYXJndW1lbnRzXz1bXSx0aGlzUHJvZ3JhbT0iLi90aGlzLnByb2dyYW0iLHF1aXRfPShlLHQpPT57dGhyb3cgdH0sRU5WSVJPTk1FTlRfSVNfV0VCPSJvYmplY3QiPT10eXBlb2Ygd2luZG93LEVOVklST05NRU5UX0lTX1dPUktFUj0iZnVuY3Rpb24iPT10eXBlb2YgaW1wb3J0U2NyaXB0cyxFTlZJUk9OTUVOVF9JU19OT0RFPSJvYmplY3QiPT10eXBlb2YgcHJvY2VzcyYmIm9iamVjdCI9PXR5cGVvZiBwcm9jZXNzLnZlcnNpb25zJiYic3RyaW5nIj09dHlwZW9mIHByb2Nlc3MudmVyc2lvbnMubm9kZSxzY3JpcHREaXJlY3Rvcnk9IiIscmVhZF8scmVhZEFzeW5jLHJlYWRCaW5hcnk7ZnVuY3Rpb24gbG9jYXRlRmlsZShlKXtyZXR1cm4gTW9kdWxlLmxvY2F0ZUZpbGU/TW9kdWxlLmxvY2F0ZUZpbGUoZSxzY3JpcHREaXJlY3RvcnkpOnNjcmlwdERpcmVjdG9yeStlfWlmKEVOVklST05NRU5UX0lTX05PREUpe3ZhciBmcz1yZXF1aXJlKCJmcyIpLG5vZGVQYXRoPXJlcXVpcmUoInBhdGgiKTtzY3JpcHREaXJlY3Rvcnk9RU5WSVJPTk1FTlRfSVNfV09SS0VSP25vZGVQYXRoLmRpcm5hbWUoc2NyaXB0RGlyZWN0b3J5KSsiLyI6X19kaXJuYW1lKyIvIixyZWFkXz0oZSx0KT0+KGU9aXNGaWxlVVJJKGUpP25ldyBVUkwoZSk6bm9kZVBhdGgubm9ybWFsaXplKGUpLGZzLnJlYWRGaWxlU3luYyhlLHQ/dm9pZCAwOiJ1dGY4IikpLHJlYWRCaW5hcnk9ZT0+e3ZhciB0PXJlYWRfKGUsITApO3JldHVybiB0LmJ1ZmZlcnx8KHQ9bmV3IFVpbnQ4QXJyYXkodCkpLHR9LHJlYWRBc3luYz0oZSx0LF8scz0hMCk9PntlPWlzRmlsZVVSSShlKT9uZXcgVVJMKGUpOm5vZGVQYXRoLm5vcm1hbGl6ZShlKSxmcy5yZWFkRmlsZShlLHM/dm9pZCAwOiJ1dGY4IiwoKGUscik9PntlP18oZSk6dChzP3IuYnVmZmVyOnIpfSkpfSwhTW9kdWxlLnRoaXNQcm9ncmFtJiZwcm9jZXNzLmFyZ3YubGVuZ3RoPjEmJih0aGlzUHJvZ3JhbT1wcm9jZXNzLmFyZ3ZbMV0ucmVwbGFjZSgvXFwvZywiLyIpKSxhcmd1bWVudHNfPXByb2Nlc3MuYXJndi5zbGljZSgyKSwidW5kZWZpbmVkIiE9dHlwZW9mIG1vZHVsZSYmKG1vZHVsZS5leHBvcnRzPU1vZHVsZSkscXVpdF89KGUsdCk9Pnt0aHJvdyBwcm9jZXNzLmV4aXRDb2RlPWUsdH19ZWxzZShFTlZJUk9OTUVOVF9JU19XRUJ8fEVOVklST05NRU5UX0lTX1dPUktFUikmJihFTlZJUk9OTUVOVF9JU19XT1JLRVI/c2NyaXB0RGlyZWN0b3J5PXNlbGYubG9jYXRpb24uaHJlZjp2b2lkIDAhPT1kb2N1bWVudCYmZG9jdW1lbnQuY3VycmVudFNjcmlwdCYmKHNjcmlwdERpcmVjdG9yeT1kb2N1bWVudC5jdXJyZW50U2NyaXB0LnNyYyksc2NyaXB0RGlyZWN0b3J5PXNjcmlwdERpcmVjdG9yeS5zdGFydHNXaXRoKCJibG9iOiIpPyIiOnNjcmlwdERpcmVjdG9yeS5zdWJzdHIoMCxzY3JpcHREaXJlY3RvcnkucmVwbGFjZSgvWz8jXS4qLywiIikubGFzdEluZGV4T2YoIi8iKSsxKSxyZWFkXz1lPT57dmFyIHQ9bmV3IFhNTEh0dHBSZXF1ZXN0O3JldHVybiB0Lm9wZW4oIkdFVCIsZSwhMSksdC5zZW5kKG51bGwpLHQucmVzcG9uc2VUZXh0fSxFTlZJUk9OTUVOVF9JU19XT1JLRVImJihyZWFkQmluYXJ5PWU9Pnt2YXIgdD1uZXcgWE1MSHR0cFJlcXVlc3Q7cmV0dXJuIHQub3BlbigiR0VUIixlLCExKSx0LnJlc3BvbnNlVHlwZT0iYXJyYXlidWZmZXIiLHQuc2VuZChudWxsKSxuZXcgVWludDhBcnJheSh0LnJlc3BvbnNlKX0pLHJlYWRBc3luYz0oZSx0LF8pPT57dmFyIHM9bmV3IFhNTEh0dHBSZXF1ZXN0O3Mub3BlbigiR0VUIixlLCEwKSxzLnJlc3BvbnNlVHlwZT0iYXJyYXlidWZmZXIiLHMub25sb2FkPSgpPT57MjAwPT1zLnN0YXR1c3x8MD09cy5zdGF0dXMmJnMucmVzcG9uc2U/dChzLnJlc3BvbnNlKTpfKCl9LHMub25lcnJvcj1fLHMuc2VuZChudWxsKX0pO3ZhciBvdXQ9TW9kdWxlLnByaW50fHxjb25zb2xlLmxvZy5iaW5kKGNvbnNvbGUpLGVycj1Nb2R1bGUucHJpbnRFcnJ8fGNvbnNvbGUuZXJyb3IuYmluZChjb25zb2xlKTtPYmplY3QuYXNzaWduKE1vZHVsZSxtb2R1bGVPdmVycmlkZXMpLG1vZHVsZU92ZXJyaWRlcz1udWxsLE1vZHVsZS5hcmd1bWVudHMmJihhcmd1bWVudHNfPU1vZHVsZS5hcmd1bWVudHMpLE1vZHVsZS50aGlzUHJvZ3JhbSYmKHRoaXNQcm9ncmFtPU1vZHVsZS50aGlzUHJvZ3JhbSksTW9kdWxlLnF1aXQmJihxdWl0Xz1Nb2R1bGUucXVpdCk7dmFyIGR5bmFtaWNMaWJyYXJpZXM9TW9kdWxlLmR5bmFtaWNMaWJyYXJpZXN8fFtdLHdhc21CaW5hcnksd2FzbU1lbW9yeTtNb2R1bGUud2FzbUJpbmFyeSYmKHdhc21CaW5hcnk9TW9kdWxlLndhc21CaW5hcnkpLCJvYmplY3QiIT10eXBlb2YgV2ViQXNzZW1ibHkmJmFib3J0KCJubyBuYXRpdmUgd2FzbSBzdXBwb3J0IGRldGVjdGVkIik7dmFyIEFCT1JUPSExLEVYSVRTVEFUVVMsSEVBUDgsSEVBUFU4LEhFQVAxNixIRUFQVTE2LEhFQVAzMixIRUFQVTMyLEhFQVBGMzIsSEVBUEY2NDtmdW5jdGlvbiB1cGRhdGVNZW1vcnlWaWV3cygpe3ZhciBlPXdhc21NZW1vcnkuYnVmZmVyO01vZHVsZS5IRUFQOD1IRUFQOD1uZXcgSW50OEFycmF5KGUpLE1vZHVsZS5IRUFQMTY9SEVBUDE2PW5ldyBJbnQxNkFycmF5KGUpLE1vZHVsZS5IRUFQVTg9SEVBUFU4PW5ldyBVaW50OEFycmF5KGUpLE1vZHVsZS5IRUFQVTE2PUhFQVBVMTY9bmV3IFVpbnQxNkFycmF5KGUpLE1vZHVsZS5IRUFQMzI9SEVBUDMyPW5ldyBJbnQzMkFycmF5KGUpLE1vZHVsZS5IRUFQVTMyPUhFQVBVMzI9bmV3IFVpbnQzMkFycmF5KGUpLE1vZHVsZS5IRUFQRjMyPUhFQVBGMzI9bmV3IEZsb2F0MzJBcnJheShlKSxNb2R1bGUuSEVBUEY2ND1IRUFQRjY0PW5ldyBGbG9hdDY0QXJyYXkoZSl9dmFyIElOSVRJQUxfTUVNT1JZPU1vZHVsZS5JTklUSUFMX01FTU9SWXx8MzM1NTQ0MzI7d2FzbU1lbW9yeT1Nb2R1bGUud2FzbU1lbW9yeT9Nb2R1bGUud2FzbU1lbW9yeTpuZXcgV2ViQXNzZW1ibHkuTWVtb3J5KHtpbml0aWFsOklOSVRJQUxfTUVNT1JZLzY1NTM2LG1heGltdW06MzI3Njh9KSx1cGRhdGVNZW1vcnlWaWV3cygpLElOSVRJQUxfTUVNT1JZPXdhc21NZW1vcnkuYnVmZmVyLmJ5dGVMZW5ndGg7dmFyIF9fQVRQUkVSVU5fXz1bXSxfX0FUSU5JVF9fPVtdLF9fQVRNQUlOX189W10sX19BVFBPU1RSVU5fXz1bXSxfX1JFTE9DX0ZVTkNTX189W10scnVudGltZUluaXRpYWxpemVkPSExO2Z1bmN0aW9uIHByZVJ1bigpe2lmKE1vZHVsZS5wcmVSdW4pZm9yKCJmdW5jdGlvbiI9PXR5cGVvZiBNb2R1bGUucHJlUnVuJiYoTW9kdWxlLnByZVJ1bj1bTW9kdWxlLnByZVJ1bl0pO01vZHVsZS5wcmVSdW4ubGVuZ3RoOylhZGRPblByZVJ1bihNb2R1bGUucHJlUnVuLnNoaWZ0KCkpO2NhbGxSdW50aW1lQ2FsbGJhY2tzKF9fQVRQUkVSVU5fXyl9ZnVuY3Rpb24gaW5pdFJ1bnRpbWUoKXtydW50aW1lSW5pdGlhbGl6ZWQ9ITAsY2FsbFJ1bnRpbWVDYWxsYmFja3MoX19SRUxPQ19GVU5DU19fKSxjYWxsUnVudGltZUNhbGxiYWNrcyhfX0FUSU5JVF9fKX1mdW5jdGlvbiBwcmVNYWluKCl7Y2FsbFJ1bnRpbWVDYWxsYmFja3MoX19BVE1BSU5fXyl9ZnVuY3Rpb24gcG9zdFJ1bigpe2lmKE1vZHVsZS5wb3N0UnVuKWZvcigiZnVuY3Rpb24iPT10eXBlb2YgTW9kdWxlLnBvc3RSdW4mJihNb2R1bGUucG9zdFJ1bj1bTW9kdWxlLnBvc3RSdW5dKTtNb2R1bGUucG9zdFJ1bi5sZW5ndGg7KWFkZE9uUG9zdFJ1bihNb2R1bGUucG9zdFJ1bi5zaGlmdCgpKTtjYWxsUnVudGltZUNhbGxiYWNrcyhfX0FUUE9TVFJVTl9fKX1mdW5jdGlvbiBhZGRPblByZVJ1bihlKXtfX0FUUFJFUlVOX18udW5zaGlmdChlKX1mdW5jdGlvbiBhZGRPbkluaXQoZSl7X19BVElOSVRfXy51bnNoaWZ0KGUpfWZ1bmN0aW9uIGFkZE9uUG9zdFJ1bihlKXtfX0FUUE9TVFJVTl9fLnVuc2hpZnQoZSl9dmFyIHJ1bkRlcGVuZGVuY2llcz0wLHJ1bkRlcGVuZGVuY3lXYXRjaGVyPW51bGwsZGVwZW5kZW5jaWVzRnVsZmlsbGVkPW51bGw7ZnVuY3Rpb24gZ2V0VW5pcXVlUnVuRGVwZW5kZW5jeShlKXtyZXR1cm4gZX1mdW5jdGlvbiBhZGRSdW5EZXBlbmRlbmN5KGUpe3J1bkRlcGVuZGVuY2llcysrLE1vZHVsZS5tb25pdG9yUnVuRGVwZW5kZW5jaWVzPy4ocnVuRGVwZW5kZW5jaWVzKX1mdW5jdGlvbiByZW1vdmVSdW5EZXBlbmRlbmN5KGUpe2lmKHJ1bkRlcGVuZGVuY2llcy0tLE1vZHVsZS5tb25pdG9yUnVuRGVwZW5kZW5jaWVzPy4ocnVuRGVwZW5kZW5jaWVzKSwwPT1ydW5EZXBlbmRlbmNpZXMmJihudWxsIT09cnVuRGVwZW5kZW5jeVdhdGNoZXImJihjbGVhckludGVydmFsKHJ1bkRlcGVuZGVuY3lXYXRjaGVyKSxydW5EZXBlbmRlbmN5V2F0Y2hlcj1udWxsKSxkZXBlbmRlbmNpZXNGdWxmaWxsZWQpKXt2YXIgdD1kZXBlbmRlbmNpZXNGdWxmaWxsZWQ7ZGVwZW5kZW5jaWVzRnVsZmlsbGVkPW51bGwsdCgpfX1mdW5jdGlvbiBhYm9ydChlKXt0aHJvdyBNb2R1bGUub25BYm9ydD8uKGUpLGVycihlPSJBYm9ydGVkKCIrZSsiKSIpLEFCT1JUPSEwLEVYSVRTVEFUVVM9MSxlKz0iLiBCdWlsZCB3aXRoIC1zQVNTRVJUSU9OUyBmb3IgbW9yZSBpbmZvLiIsbmV3IFdlYkFzc2VtYmx5LlJ1bnRpbWVFcnJvcihlKX12YXIgZGF0YVVSSVByZWZpeD0iZGF0YTphcHBsaWNhdGlvbi9vY3RldC1zdHJlYW07YmFzZTY0LCIsaXNEYXRhVVJJPWU9PmUuc3RhcnRzV2l0aChkYXRhVVJJUHJlZml4KSxpc0ZpbGVVUkk9ZT0+ZS5zdGFydHNXaXRoKCJmaWxlOi8vIiksd2FzbUJpbmFyeUZpbGU7ZnVuY3Rpb24gZ2V0QmluYXJ5U3luYyhlKXtpZihlPT13YXNtQmluYXJ5RmlsZSYmd2FzbUJpbmFyeSlyZXR1cm4gbmV3IFVpbnQ4QXJyYXkod2FzbUJpbmFyeSk7aWYocmVhZEJpbmFyeSlyZXR1cm4gcmVhZEJpbmFyeShlKTt0aHJvdyJib3RoIGFzeW5jIGFuZCBzeW5jIGZldGNoaW5nIG9mIHRoZSB3YXNtIGZhaWxlZCJ9ZnVuY3Rpb24gZ2V0QmluYXJ5UHJvbWlzZShlKXtpZighd2FzbUJpbmFyeSYmKEVOVklST05NRU5UX0lTX1dFQnx8RU5WSVJPTk1FTlRfSVNfV09SS0VSKSl7aWYoImZ1bmN0aW9uIj09dHlwZW9mIGZldGNoJiYhaXNGaWxlVVJJKGUpKXJldHVybiBmZXRjaChlLHtjcmVkZW50aWFsczoic2FtZS1vcmlnaW4ifSkudGhlbigodD0+e2lmKCF0Lm9rKXRocm93YGZhaWxlZCB0byBsb2FkIHdhc20gYmluYXJ5IGZpbGUgYXQgJyR7ZX0nYDtyZXR1cm4gdC5hcnJheUJ1ZmZlcigpfSkpLmNhdGNoKCgoKT0+Z2V0QmluYXJ5U3luYyhlKSkpO2lmKHJlYWRBc3luYylyZXR1cm4gbmV3IFByb21pc2UoKCh0LF8pPT57cmVhZEFzeW5jKGUsKGU9PnQobmV3IFVpbnQ4QXJyYXkoZSkpKSxfKX0pKX1yZXR1cm4gUHJvbWlzZS5yZXNvbHZlKCkudGhlbigoKCk9PmdldEJpbmFyeVN5bmMoZSkpKX1mdW5jdGlvbiBpbnN0YW50aWF0ZUFycmF5QnVmZmVyKGUsdCxfKXtyZXR1cm4gZ2V0QmluYXJ5UHJvbWlzZShlKS50aGVuKChlPT5XZWJBc3NlbWJseS5pbnN0YW50aWF0ZShlLHQpKSkudGhlbihfLChlPT57ZXJyKGBmYWlsZWQgdG8gYXN5bmNocm9ub3VzbHkgcHJlcGFyZSB3YXNtOiAke2V9YCksYWJvcnQoZSl9KSl9ZnVuY3Rpb24gaW5zdGFudGlhdGVBc3luYyhlLHQsXyxzKXtyZXR1cm4gZXx8ImZ1bmN0aW9uIiE9dHlwZW9mIFdlYkFzc2VtYmx5Lmluc3RhbnRpYXRlU3RyZWFtaW5nfHxpc0RhdGFVUkkodCl8fGlzRmlsZVVSSSh0KXx8RU5WSVJPTk1FTlRfSVNfTk9ERXx8ImZ1bmN0aW9uIiE9dHlwZW9mIGZldGNoP2luc3RhbnRpYXRlQXJyYXlCdWZmZXIodCxfLHMpOmZldGNoKHQse2NyZWRlbnRpYWxzOiJzYW1lLW9yaWdpbiJ9KS50aGVuKChlPT5XZWJBc3NlbWJseS5pbnN0YW50aWF0ZVN0cmVhbWluZyhlLF8pLnRoZW4ocywoZnVuY3Rpb24oZSl7cmV0dXJuIGVycihgd2FzbSBzdHJlYW1pbmcgY29tcGlsZSBmYWlsZWQ6ICR7ZX1gKSxlcnIoImZhbGxpbmcgYmFjayB0byBBcnJheUJ1ZmZlciBpbnN0YW50aWF0aW9uIiksaW5zdGFudGlhdGVBcnJheUJ1ZmZlcih0LF8scyl9KSkpKX1mdW5jdGlvbiBjcmVhdGVXYXNtKCl7dmFyIGU9e2Vudjp3YXNtSW1wb3J0cyx3YXNpX3NuYXBzaG90X3ByZXZpZXcxOndhc21JbXBvcnRzLCJHT1QubWVtIjpuZXcgUHJveHkod2FzbUltcG9ydHMsR09USGFuZGxlciksIkdPVC5mdW5jIjpuZXcgUHJveHkod2FzbUltcG9ydHMsR09USGFuZGxlcil9O2Z1bmN0aW9uIHQoZSx0KXt3YXNtRXhwb3J0cz1lLmV4cG9ydHMsd2FzbUV4cG9ydHM9cmVsb2NhdGVFeHBvcnRzKHdhc21FeHBvcnRzLDEwMjQpO3ZhciBfPWdldER5bGlua01ldGFkYXRhKHQpO3JldHVybiBfLm5lZWRlZER5bmxpYnMmJihkeW5hbWljTGlicmFyaWVzPV8ubmVlZGVkRHlubGlicy5jb25jYXQoZHluYW1pY0xpYnJhcmllcykpLG1lcmdlTGliU3ltYm9scyh3YXNtRXhwb3J0cywibWFpbiIpLExEU08uaW5pdCgpLGxvYWREeWxpYnMoKSxhZGRPbkluaXQod2FzbUV4cG9ydHMuX193YXNtX2NhbGxfY3RvcnMpLF9fUkVMT0NfRlVOQ1NfXy5wdXNoKHdhc21FeHBvcnRzLl9fd2FzbV9hcHBseV9kYXRhX3JlbG9jcykscmVtb3ZlUnVuRGVwZW5kZW5jeSgid2FzbS1pbnN0YW50aWF0ZSIpLHdhc21FeHBvcnRzfWlmKGFkZFJ1bkRlcGVuZGVuY3koIndhc20taW5zdGFudGlhdGUiKSxNb2R1bGUuaW5zdGFudGlhdGVXYXNtKXRyeXtyZXR1cm4gTW9kdWxlLmluc3RhbnRpYXRlV2FzbShlLHQpfWNhdGNoKGUpe3JldHVybiBlcnIoYE1vZHVsZS5pbnN0YW50aWF0ZVdhc20gY2FsbGJhY2sgZmFpbGVkIHdpdGggZXJyb3I6ICR7ZX1gKSwhMX1yZXR1cm4gaW5zdGFudGlhdGVBc3luYyh3YXNtQmluYXJ5LHdhc21CaW5hcnlGaWxlLGUsKGZ1bmN0aW9uKGUpe3QoZS5pbnN0YW5jZSxlLm1vZHVsZSl9KSkse319d2FzbUJpbmFyeUZpbGU9InRyZWUtc2l0dGVyLndhc20iLGlzRGF0YVVSSSh3YXNtQmluYXJ5RmlsZSl8fCh3YXNtQmluYXJ5RmlsZT1sb2NhdGVGaWxlKHdhc21CaW5hcnlGaWxlKSk7dmFyIEFTTV9DT05TVFM9e307ZnVuY3Rpb24gRXhpdFN0YXR1cyhlKXt0aGlzLm5hbWU9IkV4aXRTdGF0dXMiLHRoaXMubWVzc2FnZT1gUHJvZ3JhbSB0ZXJtaW5hdGVkIHdpdGggZXhpdCgke2V9KWAsdGhpcy5zdGF0dXM9ZX12YXIgR09UPXt9LGN1cnJlbnRNb2R1bGVXZWFrU3ltYm9scz1uZXcgU2V0KFtdKSxHT1RIYW5kbGVyPXtnZXQoZSx0KXt2YXIgXz1HT1RbdF07cmV0dXJuIF98fChfPUdPVFt0XT1uZXcgV2ViQXNzZW1ibHkuR2xvYmFsKHt2YWx1ZToiaTMyIixtdXRhYmxlOiEwfSkpLGN1cnJlbnRNb2R1bGVXZWFrU3ltYm9scy5oYXModCl8fChfLnJlcXVpcmVkPSEwKSxffX0sY2FsbFJ1bnRpbWVDYWxsYmFja3M9ZT0+e2Zvcig7ZS5sZW5ndGg+MDspZS5zaGlmdCgpKE1vZHVsZSl9LFVURjhEZWNvZGVyPSJ1bmRlZmluZWQiIT10eXBlb2YgVGV4dERlY29kZXI/bmV3IFRleHREZWNvZGVyKCJ1dGY4Iik6dm9pZCAwLFVURjhBcnJheVRvU3RyaW5nPShlLHQsXyk9Pntmb3IodmFyIHM9dCtfLHI9dDtlW3JdJiYhKHI+PXMpOykrK3I7aWYoci10PjE2JiZlLmJ1ZmZlciYmVVRGOERlY29kZXIpcmV0dXJuIFVURjhEZWNvZGVyLmRlY29kZShlLnN1YmFycmF5KHQscikpO2Zvcih2YXIgYT0iIjt0PHI7KXt2YXIgbz1lW3QrK107aWYoMTI4Jm8pe3ZhciBuPTYzJmVbdCsrXTtpZigxOTIhPSgyMjQmbykpe3ZhciBsPTYzJmVbdCsrXTtpZigobz0yMjQ9PSgyNDAmbyk/KDE1Jm8pPDwxMnxuPDw2fGw6KDcmbyk8PDE4fG48PDEyfGw8PDZ8NjMmZVt0KytdKTw2NTUzNilhKz1TdHJpbmcuZnJvbUNoYXJDb2RlKG8pO2Vsc2V7dmFyIGQ9by02NTUzNjthKz1TdHJpbmcuZnJvbUNoYXJDb2RlKDU1Mjk2fGQ+PjEwLDU2MzIwfDEwMjMmZCl9fWVsc2UgYSs9U3RyaW5nLmZyb21DaGFyQ29kZSgoMzEmbyk8PDZ8bil9ZWxzZSBhKz1TdHJpbmcuZnJvbUNoYXJDb2RlKG8pfXJldHVybiBhfSxnZXREeWxpbmtNZXRhZGF0YT1lPT57dmFyIHQ9MCxfPTA7ZnVuY3Rpb24gcygpe2Zvcih2YXIgXz0wLHM9MTs7KXt2YXIgcj1lW3QrK107aWYoXys9KDEyNyZyKSpzLHMqPTEyOCwhKDEyOCZyKSlicmVha31yZXR1cm4gX31mdW5jdGlvbiByKCl7dmFyIF89cygpO3JldHVybiBVVEY4QXJyYXlUb1N0cmluZyhlLCh0Kz1fKS1fLF8pfWZ1bmN0aW9uIGEoZSx0KXtpZihlKXRocm93IG5ldyBFcnJvcih0KX12YXIgbz0iZHlsaW5rLjAiO2lmKGUgaW5zdGFuY2VvZiBXZWJBc3NlbWJseS5Nb2R1bGUpe3ZhciBuPVdlYkFzc2VtYmx5Lk1vZHVsZS5jdXN0b21TZWN0aW9ucyhlLG8pOzA9PT1uLmxlbmd0aCYmKG89ImR5bGluayIsbj1XZWJBc3NlbWJseS5Nb2R1bGUuY3VzdG9tU2VjdGlvbnMoZSxvKSksYSgwPT09bi5sZW5ndGgsIm5lZWQgZHlsaW5rIHNlY3Rpb24iKSxfPShlPW5ldyBVaW50OEFycmF5KG5bMF0pKS5sZW5ndGh9ZWxzZXthKCEoMTgzNjI3ODAxNj09bmV3IFVpbnQzMkFycmF5KG5ldyBVaW50OEFycmF5KGUuc3ViYXJyYXkoMCwyNCkpLmJ1ZmZlcilbMF0pLCJuZWVkIHRvIHNlZSB3YXNtIG1hZ2ljIG51bWJlciIpLGEoMCE9PWVbOF0sIm5lZWQgdGhlIGR5bGluayBzZWN0aW9uIHRvIGJlIGZpcnN0IiksdD05O3ZhciBsPXMoKTtfPXQrbCxvPXIoKX12YXIgZD17bmVlZGVkRHlubGliczpbXSx0bHNFeHBvcnRzOm5ldyBTZXQsd2Vha0ltcG9ydHM6bmV3IFNldH07aWYoImR5bGluayI9PW8pe2QubWVtb3J5U2l6ZT1zKCksZC5tZW1vcnlBbGlnbj1zKCksZC50YWJsZVNpemU9cygpLGQudGFibGVBbGlnbj1zKCk7Zm9yKHZhciB1PXMoKSxtPTA7bTx1OysrbSl7dmFyIGM9cigpO2QubmVlZGVkRHlubGlicy5wdXNoKGMpfX1lbHNle2EoImR5bGluay4wIiE9PW8pO2Zvcig7dDxfOyl7dmFyIHc9ZVt0KytdLHA9cygpO2lmKDE9PT13KWQubWVtb3J5U2l6ZT1zKCksZC5tZW1vcnlBbGlnbj1zKCksZC50YWJsZVNpemU9cygpLGQudGFibGVBbGlnbj1zKCk7ZWxzZSBpZigyPT09dylmb3IodT1zKCksbT0wO208dTsrK20pYz1yKCksZC5uZWVkZWREeW5saWJzLnB1c2goYyk7ZWxzZSBpZigzPT09dylmb3IodmFyIGg9cygpO2gtLTspe3ZhciBnPXIoKTsyNTYmcygpJiZkLnRsc0V4cG9ydHMuYWRkKGcpfWVsc2UgaWYoND09PXcpZm9yKGg9cygpO2gtLTspe3IoKSxnPXIoKTsxPT0oMyZzKCkpJiZkLndlYWtJbXBvcnRzLmFkZChnKX1lbHNlIHQrPXB9fXJldHVybiBkfTtmdW5jdGlvbiBnZXRWYWx1ZShlLHQ9Imk4Iil7c3dpdGNoKHQuZW5kc1dpdGgoIioiKSYmKHQ9IioiKSx0KXtjYXNlImkxIjpjYXNlImk4IjpyZXR1cm4gSEVBUDhbZV07Y2FzZSJpMTYiOnJldHVybiBIRUFQMTZbZT4+MV07Y2FzZSJpMzIiOnJldHVybiBIRUFQMzJbZT4+Ml07Y2FzZSJpNjQiOmFib3J0KCJ0byBkbyBnZXRWYWx1ZShpNjQpIHVzZSBXQVNNX0JJR0lOVCIpO2Nhc2UiZmxvYXQiOnJldHVybiBIRUFQRjMyW2U+PjJdO2Nhc2UiZG91YmxlIjpyZXR1cm4gSEVBUEY2NFtlPj4zXTtjYXNlIioiOnJldHVybiBIRUFQVTMyW2U+PjJdO2RlZmF1bHQ6YWJvcnQoYGludmFsaWQgdHlwZSBmb3IgZ2V0VmFsdWU6ICR7dH1gKX19dmFyIG5ld0RTTz0oZSx0LF8pPT57dmFyIHM9e3JlZmNvdW50OjEvMCxuYW1lOmUsZXhwb3J0czpfLGdsb2JhbDohMH07cmV0dXJuIExEU08ubG9hZGVkTGlic0J5TmFtZVtlXT1zLG51bGwhPXQmJihMRFNPLmxvYWRlZExpYnNCeUhhbmRsZVt0XT1zKSxzfSxMRFNPPXtsb2FkZWRMaWJzQnlOYW1lOnt9LGxvYWRlZExpYnNCeUhhbmRsZTp7fSxpbml0KCl7bmV3RFNPKCJfX21haW5fXyIsMCx3YXNtSW1wb3J0cyl9fSxfX19oZWFwX2Jhc2U9NzgwOTYsemVyb01lbW9yeT0oZSx0KT0+KEhFQVBVOC5maWxsKDAsZSxlK3QpLGUpLGFsaWduTWVtb3J5PShlLHQpPT5NYXRoLmNlaWwoZS90KSp0LGdldE1lbW9yeT1lPT57aWYocnVudGltZUluaXRpYWxpemVkKXJldHVybiB6ZXJvTWVtb3J5KF9tYWxsb2MoZSksZSk7dmFyIHQ9X19faGVhcF9iYXNlLF89dCthbGlnbk1lbW9yeShlLDE2KTtyZXR1cm4gX19faGVhcF9iYXNlPV8sR09ULl9faGVhcF9iYXNlLnZhbHVlPV8sdH0saXNJbnRlcm5hbFN5bT1lPT5bIl9fY3BwX2V4Y2VwdGlvbiIsIl9fY19sb25nam1wIiwiX193YXNtX2FwcGx5X2RhdGFfcmVsb2NzIiwiX19kc29faGFuZGxlIiwiX190bHNfc2l6ZSIsIl9fdGxzX2FsaWduIiwiX19zZXRfc3RhY2tfbGltaXRzIiwiX2Vtc2NyaXB0ZW5fdGxzX2luaXQiLCJfX3dhc21faW5pdF90bHMiLCJfX3dhc21fY2FsbF9jdG9ycyIsIl9fc3RhcnRfZW1fYXNtIiwiX19zdG9wX2VtX2FzbSIsIl9fc3RhcnRfZW1fanMiLCJfX3N0b3BfZW1fanMiXS5pbmNsdWRlcyhlKXx8ZS5zdGFydHNXaXRoKCJfX2VtX2pzX18iKSx1bGViMTI4RW5jb2RlPShlLHQpPT57ZTwxMjg/dC5wdXNoKGUpOnQucHVzaChlJTEyOHwxMjgsZT4+Nyl9LHNpZ1RvV2FzbVR5cGVzPWU9Pntmb3IodmFyIHQ9e2k6ImkzMiIsajoiaTY0IixmOiJmMzIiLGQ6ImY2NCIsZToiZXh0ZXJucmVmIixwOiJpMzIifSxfPXtwYXJhbWV0ZXJzOltdLHJlc3VsdHM6InYiPT1lWzBdP1tdOlt0W2VbMF1dXX0scz0xO3M8ZS5sZW5ndGg7KytzKV8ucGFyYW1ldGVycy5wdXNoKHRbZVtzXV0pO3JldHVybiBffSxnZW5lcmF0ZUZ1bmNUeXBlPShlLHQpPT57dmFyIF89ZS5zbGljZSgwLDEpLHM9ZS5zbGljZSgxKSxyPXtpOjEyNyxwOjEyNyxqOjEyNixmOjEyNSxkOjEyNCxlOjExMX07dC5wdXNoKDk2KSx1bGViMTI4RW5jb2RlKHMubGVuZ3RoLHQpO2Zvcih2YXIgYT0wO2E8cy5sZW5ndGg7KythKXQucHVzaChyW3NbYV1dKTsidiI9PV8/dC5wdXNoKDApOnQucHVzaCgxLHJbX10pfSxjb252ZXJ0SnNGdW5jdGlvblRvV2FzbT0oZSx0KT0+e2lmKCJmdW5jdGlvbiI9PXR5cGVvZiBXZWJBc3NlbWJseS5GdW5jdGlvbilyZXR1cm4gbmV3IFdlYkFzc2VtYmx5LkZ1bmN0aW9uKHNpZ1RvV2FzbVR5cGVzKHQpLGUpO3ZhciBfPVsxXTtnZW5lcmF0ZUZ1bmNUeXBlKHQsXyk7dmFyIHM9WzAsOTcsMTE1LDEwOSwxLDAsMCwwLDFdO3VsZWIxMjhFbmNvZGUoXy5sZW5ndGgscykscy5wdXNoKC4uLl8pLHMucHVzaCgyLDcsMSwxLDEwMSwxLDEwMiwwLDAsNyw1LDEsMSwxMDIsMCwwKTt2YXIgcj1uZXcgV2ViQXNzZW1ibHkuTW9kdWxlKG5ldyBVaW50OEFycmF5KHMpKTtyZXR1cm4gbmV3IFdlYkFzc2VtYmx5Lkluc3RhbmNlKHIse2U6e2Y6ZX19KS5leHBvcnRzLmZ9LHdhc21UYWJsZU1pcnJvcj1bXSx3YXNtVGFibGU9bmV3IFdlYkFzc2VtYmx5LlRhYmxlKHtpbml0aWFsOjI3LGVsZW1lbnQ6ImFueWZ1bmMifSksZ2V0V2FzbVRhYmxlRW50cnk9ZT0+e3ZhciB0PXdhc21UYWJsZU1pcnJvcltlXTtyZXR1cm4gdHx8KGU+PXdhc21UYWJsZU1pcnJvci5sZW5ndGgmJih3YXNtVGFibGVNaXJyb3IubGVuZ3RoPWUrMSksd2FzbVRhYmxlTWlycm9yW2VdPXQ9d2FzbVRhYmxlLmdldChlKSksdH0sdXBkYXRlVGFibGVNYXA9KGUsdCk9PntpZihmdW5jdGlvbnNJblRhYmxlTWFwKWZvcih2YXIgXz1lO188ZSt0O18rKyl7dmFyIHM9Z2V0V2FzbVRhYmxlRW50cnkoXyk7cyYmZnVuY3Rpb25zSW5UYWJsZU1hcC5zZXQocyxfKX19LGZ1bmN0aW9uc0luVGFibGVNYXAsZ2V0RnVuY3Rpb25BZGRyZXNzPWU9PihmdW5jdGlvbnNJblRhYmxlTWFwfHwoZnVuY3Rpb25zSW5UYWJsZU1hcD1uZXcgV2Vha01hcCx1cGRhdGVUYWJsZU1hcCgwLHdhc21UYWJsZS5sZW5ndGgpKSxmdW5jdGlvbnNJblRhYmxlTWFwLmdldChlKXx8MCksZnJlZVRhYmxlSW5kZXhlcz1bXSxnZXRFbXB0eVRhYmxlU2xvdD0oKT0+e2lmKGZyZWVUYWJsZUluZGV4ZXMubGVuZ3RoKXJldHVybiBmcmVlVGFibGVJbmRleGVzLnBvcCgpO3RyeXt3YXNtVGFibGUuZ3JvdygxKX1jYXRjaChlKXtpZighKGUgaW5zdGFuY2VvZiBSYW5nZUVycm9yKSl0aHJvdyBlO3Rocm93IlVuYWJsZSB0byBncm93IHdhc20gdGFibGUuIFNldCBBTExPV19UQUJMRV9HUk9XVEguIn1yZXR1cm4gd2FzbVRhYmxlLmxlbmd0aC0xfSxzZXRXYXNtVGFibGVFbnRyeT0oZSx0KT0+e3dhc21UYWJsZS5zZXQoZSx0KSx3YXNtVGFibGVNaXJyb3JbZV09d2FzbVRhYmxlLmdldChlKX0sYWRkRnVuY3Rpb249KGUsdCk9Pnt2YXIgXz1nZXRGdW5jdGlvbkFkZHJlc3MoZSk7aWYoXylyZXR1cm4gXzt2YXIgcz1nZXRFbXB0eVRhYmxlU2xvdCgpO3RyeXtzZXRXYXNtVGFibGVFbnRyeShzLGUpfWNhdGNoKF8pe2lmKCEoXyBpbnN0YW5jZW9mIFR5cGVFcnJvcikpdGhyb3cgXzt2YXIgcj1jb252ZXJ0SnNGdW5jdGlvblRvV2FzbShlLHQpO3NldFdhc21UYWJsZUVudHJ5KHMscil9cmV0dXJuIGZ1bmN0aW9uc0luVGFibGVNYXAuc2V0KGUscyksc30sdXBkYXRlR09UPShlLHQpPT57Zm9yKHZhciBfIGluIGUpaWYoIWlzSW50ZXJuYWxTeW0oXykpe3ZhciBzPWVbX107Xy5zdGFydHNXaXRoKCJvcmlnJCIpJiYoXz1fLnNwbGl0KCIkIilbMV0sdD0hMCksR09UW19dfHw9bmV3IFdlYkFzc2VtYmx5Lkdsb2JhbCh7dmFsdWU6ImkzMiIsbXV0YWJsZTohMH0pLCh0fHwwPT1HT1RbX10udmFsdWUpJiYoImZ1bmN0aW9uIj09dHlwZW9mIHM/R09UW19dLnZhbHVlPWFkZEZ1bmN0aW9uKHMpOiJudW1iZXIiPT10eXBlb2Ygcz9HT1RbX10udmFsdWU9czplcnIoYHVuaGFuZGxlZCBleHBvcnQgdHlwZSBmb3IgJyR7X30nOiAke3R5cGVvZiBzfWApKX19LHJlbG9jYXRlRXhwb3J0cz0oZSx0LF8pPT57dmFyIHM9e307Zm9yKHZhciByIGluIGUpe3ZhciBhPWVbcl07Im9iamVjdCI9PXR5cGVvZiBhJiYoYT1hLnZhbHVlKSwibnVtYmVyIj09dHlwZW9mIGEmJihhKz10KSxzW3JdPWF9cmV0dXJuIHVwZGF0ZUdPVChzLF8pLHN9LGlzU3ltYm9sRGVmaW5lZD1lPT57dmFyIHQ9d2FzbUltcG9ydHNbZV07cmV0dXJuISghdHx8dC5zdHViKX0sZHluQ2FsbExlZ2FjeT0oZSx0LF8pPT4oMCxNb2R1bGVbImR5bkNhbGxfIitlXSkodCwuLi5fKSxkeW5DYWxsPShlLHQsXz1bXSk9PmUuaW5jbHVkZXMoImoiKT9keW5DYWxsTGVnYWN5KGUsdCxfKTpnZXRXYXNtVGFibGVFbnRyeSh0KSguLi5fKSxjcmVhdGVJbnZva2VGdW5jdGlvbj1lPT5mdW5jdGlvbigpe3ZhciB0PXN0YWNrU2F2ZSgpO3RyeXtyZXR1cm4gZHluQ2FsbChlLGFyZ3VtZW50c1swXSxBcnJheS5wcm90b3R5cGUuc2xpY2UuY2FsbChhcmd1bWVudHMsMSkpfWNhdGNoKGUpe2lmKHN0YWNrUmVzdG9yZSh0KSxlIT09ZSswKXRocm93IGU7X3NldFRocmV3KDEsMCl9fSxyZXNvbHZlR2xvYmFsU3ltYm9sPShlLHQ9ITEpPT57dmFyIF87cmV0dXJuIHQmJiJvcmlnJCIrZSBpbiB3YXNtSW1wb3J0cyYmKGU9Im9yaWckIitlKSxpc1N5bWJvbERlZmluZWQoZSk/Xz13YXNtSW1wb3J0c1tlXTplLnN0YXJ0c1dpdGgoImludm9rZV8iKSYmKF89d2FzbUltcG9ydHNbZV09Y3JlYXRlSW52b2tlRnVuY3Rpb24oZS5zcGxpdCgiXyIpWzFdKSkse3N5bTpfLG5hbWU6ZX19LFVURjhUb1N0cmluZz0oZSx0KT0+ZT9VVEY4QXJyYXlUb1N0cmluZyhIRUFQVTgsZSx0KToiIixsb2FkV2ViQXNzZW1ibHlNb2R1bGU9KGJpbmFyeSxmbGFncyxsaWJOYW1lLGxvY2FsU2NvcGUsaGFuZGxlKT0+e3ZhciBtZXRhZGF0YT1nZXREeWxpbmtNZXRhZGF0YShiaW5hcnkpO2Z1bmN0aW9uIGxvYWRNb2R1bGUoKXt2YXIgZmlyc3RMb2FkPSFoYW5kbGV8fCFIRUFQOFtoYW5kbGUrOF07aWYoZmlyc3RMb2FkKXt2YXIgbWVtQWxpZ249TWF0aC5wb3coMixtZXRhZGF0YS5tZW1vcnlBbGlnbiksbWVtb3J5QmFzZT1tZXRhZGF0YS5tZW1vcnlTaXplP2FsaWduTWVtb3J5KGdldE1lbW9yeShtZXRhZGF0YS5tZW1vcnlTaXplK21lbUFsaWduKSxtZW1BbGlnbik6MCx0YWJsZUJhc2U9bWV0YWRhdGEudGFibGVTaXplP3dhc21UYWJsZS5sZW5ndGg6MDtoYW5kbGUmJihIRUFQOFtoYW5kbGUrOF09MSxIRUFQVTMyW2hhbmRsZSsxMj4+Ml09bWVtb3J5QmFzZSxIRUFQMzJbaGFuZGxlKzE2Pj4yXT1tZXRhZGF0YS5tZW1vcnlTaXplLEhFQVBVMzJbaGFuZGxlKzIwPj4yXT10YWJsZUJhc2UsSEVBUDMyW2hhbmRsZSsyND4+Ml09bWV0YWRhdGEudGFibGVTaXplKX1lbHNlIG1lbW9yeUJhc2U9SEVBUFUzMltoYW5kbGUrMTI+PjJdLHRhYmxlQmFzZT1IRUFQVTMyW2hhbmRsZSsyMD4+Ml07dmFyIHRhYmxlR3Jvd3RoTmVlZGVkPXRhYmxlQmFzZSttZXRhZGF0YS50YWJsZVNpemUtd2FzbVRhYmxlLmxlbmd0aCxtb2R1bGVFeHBvcnRzO2Z1bmN0aW9uIHJlc29sdmVTeW1ib2woZSl7dmFyIHQ9cmVzb2x2ZUdsb2JhbFN5bWJvbChlKS5zeW07cmV0dXJuIXQmJmxvY2FsU2NvcGUmJih0PWxvY2FsU2NvcGVbZV0pLHR8fCh0PW1vZHVsZUV4cG9ydHNbZV0pLHR9dGFibGVHcm93dGhOZWVkZWQ+MCYmd2FzbVRhYmxlLmdyb3codGFibGVHcm93dGhOZWVkZWQpO3ZhciBwcm94eUhhbmRsZXI9e2dldChlLHQpe3N3aXRjaCh0KXtjYXNlIl9fbWVtb3J5X2Jhc2UiOnJldHVybiBtZW1vcnlCYXNlO2Nhc2UiX190YWJsZV9iYXNlIjpyZXR1cm4gdGFibGVCYXNlfWlmKHQgaW4gd2FzbUltcG9ydHMmJiF3YXNtSW1wb3J0c1t0XS5zdHViKXJldHVybiB3YXNtSW1wb3J0c1t0XTt2YXIgXzt0IGluIGV8fChlW3RdPSguLi5lKT0+KF98fD1yZXNvbHZlU3ltYm9sKHQpLF8oLi4uZSkpKTtyZXR1cm4gZVt0XX19LHByb3h5PW5ldyBQcm94eSh7fSxwcm94eUhhbmRsZXIpLGluZm89eyJHT1QubWVtIjpuZXcgUHJveHkoe30sR09USGFuZGxlciksIkdPVC5mdW5jIjpuZXcgUHJveHkoe30sR09USGFuZGxlciksZW52OnByb3h5LHdhc2lfc25hcHNob3RfcHJldmlldzE6cHJveHl9O2Z1bmN0aW9uIHBvc3RJbnN0YW50aWF0aW9uKG1vZHVsZSxpbnN0YW5jZSl7ZnVuY3Rpb24gYWRkRW1Bc20oYWRkcixib2R5KXtmb3IodmFyIGFyZ3M9W10sYXJpdHk9MDthcml0eTwxNiYmLTEhPWJvZHkuaW5kZXhPZigiJCIrYXJpdHkpO2FyaXR5KyspYXJncy5wdXNoKCIkIithcml0eSk7YXJncz1hcmdzLmpvaW4oIiwiKTt2YXIgZnVuYz1gKCR7YXJnc30pID0+IHsgJHtib2R5fSB9O2A7QVNNX0NPTlNUU1tzdGFydF09ZXZhbChmdW5jKX1pZih1cGRhdGVUYWJsZU1hcCh0YWJsZUJhc2UsbWV0YWRhdGEudGFibGVTaXplKSxtb2R1bGVFeHBvcnRzPXJlbG9jYXRlRXhwb3J0cyhpbnN0YW5jZS5leHBvcnRzLG1lbW9yeUJhc2UpLGZsYWdzLmFsbG93VW5kZWZpbmVkfHxyZXBvcnRVbmRlZmluZWRTeW1ib2xzKCksIl9fc3RhcnRfZW1fYXNtImluIG1vZHVsZUV4cG9ydHMpZm9yKHZhciBzdGFydD1tb2R1bGVFeHBvcnRzLl9fc3RhcnRfZW1fYXNtLHN0b3A9bW9kdWxlRXhwb3J0cy5fX3N0b3BfZW1fYXNtO3N0YXJ0PHN0b3A7KXt2YXIganNTdHJpbmc9VVRGOFRvU3RyaW5nKHN0YXJ0KTthZGRFbUFzbShzdGFydCxqc1N0cmluZyksc3RhcnQ9SEVBUFU4LmluZGV4T2YoMCxzdGFydCkrMX1mdW5jdGlvbiBhZGRFbUpzKG5hbWUsY1NpZyxib2R5KXt2YXIganNBcmdzPVtdO2lmKGNTaWc9Y1NpZy5zbGljZSgxLC0xKSwidm9pZCIhPWNTaWcpZm9yKHZhciBpIGluIGNTaWc9Y1NpZy5zcGxpdCgiLCIpLGNTaWcpe3ZhciBqc0FyZz1jU2lnW2ldLnNwbGl0KCIgIikucG9wKCk7anNBcmdzLnB1c2goanNBcmcucmVwbGFjZSgiKiIsIiIpKX12YXIgZnVuYz1gKCR7anNBcmdzfSkgPT4gJHtib2R5fTtgO21vZHVsZUV4cG9ydHNbbmFtZV09ZXZhbChmdW5jKX1mb3IodmFyIG5hbWUgaW4gbW9kdWxlRXhwb3J0cylpZihuYW1lLnN0YXJ0c1dpdGgoIl9fZW1fanNfXyIpKXt2YXIgc3RhcnQ9bW9kdWxlRXhwb3J0c1tuYW1lXSxqc1N0cmluZz1VVEY4VG9TdHJpbmcoc3RhcnQpLHBhcnRzPWpzU3RyaW5nLnNwbGl0KCI8Ojo+Iik7YWRkRW1KcyhuYW1lLnJlcGxhY2UoIl9fZW1fanNfXyIsIiIpLHBhcnRzWzBdLHBhcnRzWzFdKSxkZWxldGUgbW9kdWxlRXhwb3J0c1tuYW1lXX12YXIgYXBwbHlSZWxvY3M9bW9kdWxlRXhwb3J0cy5fX3dhc21fYXBwbHlfZGF0YV9yZWxvY3M7YXBwbHlSZWxvY3MmJihydW50aW1lSW5pdGlhbGl6ZWQ/YXBwbHlSZWxvY3MoKTpfX1JFTE9DX0ZVTkNTX18ucHVzaChhcHBseVJlbG9jcykpO3ZhciBpbml0PW1vZHVsZUV4cG9ydHMuX193YXNtX2NhbGxfY3RvcnM7cmV0dXJuIGluaXQmJihydW50aW1lSW5pdGlhbGl6ZWQ/aW5pdCgpOl9fQVRJTklUX18ucHVzaChpbml0KSksbW9kdWxlRXhwb3J0c31pZihmbGFncy5sb2FkQXN5bmMpe2lmKGJpbmFyeSBpbnN0YW5jZW9mIFdlYkFzc2VtYmx5Lk1vZHVsZSl7dmFyIGluc3RhbmNlPW5ldyBXZWJBc3NlbWJseS5JbnN0YW5jZShiaW5hcnksaW5mbyk7cmV0dXJuIFByb21pc2UucmVzb2x2ZShwb3N0SW5zdGFudGlhdGlvbihiaW5hcnksaW5zdGFuY2UpKX1yZXR1cm4gV2ViQXNzZW1ibHkuaW5zdGFudGlhdGUoYmluYXJ5LGluZm8pLnRoZW4oKGU9PnBvc3RJbnN0YW50aWF0aW9uKGUubW9kdWxlLGUuaW5zdGFuY2UpKSl9dmFyIG1vZHVsZT1iaW5hcnkgaW5zdGFuY2VvZiBXZWJBc3NlbWJseS5Nb2R1bGU/YmluYXJ5Om5ldyBXZWJBc3NlbWJseS5Nb2R1bGUoYmluYXJ5KSxpbnN0YW5jZT1uZXcgV2ViQXNzZW1ibHkuSW5zdGFuY2UobW9kdWxlLGluZm8pO3JldHVybiBwb3N0SW5zdGFudGlhdGlvbihtb2R1bGUsaW5zdGFuY2UpfXJldHVybiBjdXJyZW50TW9kdWxlV2Vha1N5bWJvbHM9bWV0YWRhdGEud2Vha0ltcG9ydHMsZmxhZ3MubG9hZEFzeW5jP21ldGFkYXRhLm5lZWRlZER5bmxpYnMucmVkdWNlKCgoZSx0KT0+ZS50aGVuKCgoKT0+bG9hZER5bmFtaWNMaWJyYXJ5KHQsZmxhZ3MpKSkpLFByb21pc2UucmVzb2x2ZSgpKS50aGVuKGxvYWRNb2R1bGUpOihtZXRhZGF0YS5uZWVkZWREeW5saWJzLmZvckVhY2goKGU9PmxvYWREeW5hbWljTGlicmFyeShlLGZsYWdzLGxvY2FsU2NvcGUpKSksbG9hZE1vZHVsZSgpKX0sbWVyZ2VMaWJTeW1ib2xzPShlLHQpPT57Zm9yKHZhcltfLHNdb2YgT2JqZWN0LmVudHJpZXMoZSkpe2NvbnN0IGU9ZT0+e2lzU3ltYm9sRGVmaW5lZChlKXx8KHdhc21JbXBvcnRzW2VdPXMpfTtlKF8pO2NvbnN0IHQ9Il9fbWFpbl9hcmdjX2FyZ3YiOyJtYWluIj09XyYmZSh0KSxfPT10JiZlKCJtYWluIiksXy5zdGFydHNXaXRoKCJkeW5DYWxsXyIpJiYhTW9kdWxlLmhhc093blByb3BlcnR5KF8pJiYoTW9kdWxlW19dPXMpfX0sYXN5bmNMb2FkPShlLHQsXyxzKT0+e3ZhciByPXM/IiI6Z2V0VW5pcXVlUnVuRGVwZW5kZW5jeShgYWwgJHtlfWApO3JlYWRBc3luYyhlLChlPT57dChuZXcgVWludDhBcnJheShlKSksciYmcmVtb3ZlUnVuRGVwZW5kZW5jeShyKX0pLCh0PT57aWYoIV8pdGhyb3dgTG9hZGluZyBkYXRhIGZpbGUgIiR7ZX0iIGZhaWxlZC5gO18oKX0pKSxyJiZhZGRSdW5EZXBlbmRlbmN5KHIpfTtmdW5jdGlvbiBsb2FkRHluYW1pY0xpYnJhcnkoZSx0PXtnbG9iYWw6ITAsbm9kZWxldGU6ITB9LF8scyl7dmFyIHI9TERTTy5sb2FkZWRMaWJzQnlOYW1lW2VdO2lmKHIpcmV0dXJuIHQuZ2xvYmFsP3IuZ2xvYmFsfHwoci5nbG9iYWw9ITAsbWVyZ2VMaWJTeW1ib2xzKHIuZXhwb3J0cyxlKSk6XyYmT2JqZWN0LmFzc2lnbihfLHIuZXhwb3J0cyksdC5ub2RlbGV0ZSYmci5yZWZjb3VudCE9PTEvMCYmKHIucmVmY291bnQ9MS8wKSxyLnJlZmNvdW50KysscyYmKExEU08ubG9hZGVkTGlic0J5SGFuZGxlW3NdPXIpLCF0LmxvYWRBc3luY3x8UHJvbWlzZS5yZXNvbHZlKCEwKTtmdW5jdGlvbiBhKCl7aWYocyl7dmFyIF89SEVBUFUzMltzKzI4Pj4yXSxyPUhFQVBVMzJbcyszMj4+Ml07aWYoXyYmcil7dmFyIGE9SEVBUDguc2xpY2UoXyxfK3IpO3JldHVybiB0LmxvYWRBc3luYz9Qcm9taXNlLnJlc29sdmUoYSk6YX19dmFyIG89bG9jYXRlRmlsZShlKTtpZih0LmxvYWRBc3luYylyZXR1cm4gbmV3IFByb21pc2UoKGZ1bmN0aW9uKGUsdCl7YXN5bmNMb2FkKG8sZSx0KX0pKTtpZighcmVhZEJpbmFyeSl0aHJvdyBuZXcgRXJyb3IoYCR7b306IGZpbGUgbm90IGZvdW5kLCBhbmQgc3luY2hyb25vdXMgbG9hZGluZyBvZiBleHRlcm5hbCBmaWxlcyBpcyBub3QgYXZhaWxhYmxlYCk7cmV0dXJuIHJlYWRCaW5hcnkobyl9ZnVuY3Rpb24gbygpe3JldHVybiB0LmxvYWRBc3luYz9hKCkudGhlbigocj0+bG9hZFdlYkFzc2VtYmx5TW9kdWxlKHIsdCxlLF8scykpKTpsb2FkV2ViQXNzZW1ibHlNb2R1bGUoYSgpLHQsZSxfLHMpfWZ1bmN0aW9uIG4odCl7ci5nbG9iYWw/bWVyZ2VMaWJTeW1ib2xzKHQsZSk6XyYmT2JqZWN0LmFzc2lnbihfLHQpLHIuZXhwb3J0cz10fXJldHVybihyPW5ld0RTTyhlLHMsImxvYWRpbmciKSkucmVmY291bnQ9dC5ub2RlbGV0ZT8xLzA6MSxyLmdsb2JhbD10Lmdsb2JhbCx0LmxvYWRBc3luYz9vKCkudGhlbigoZT0+KG4oZSksITApKSk6KG4obygpKSwhMCl9dmFyIHJlcG9ydFVuZGVmaW5lZFN5bWJvbHM9KCk9Pntmb3IodmFyW2UsdF1vZiBPYmplY3QuZW50cmllcyhHT1QpKWlmKDA9PXQudmFsdWUpe3ZhciBfPXJlc29sdmVHbG9iYWxTeW1ib2woZSwhMCkuc3ltO2lmKCFfJiYhdC5yZXF1aXJlZCljb250aW51ZTtpZigiZnVuY3Rpb24iPT10eXBlb2YgXyl0LnZhbHVlPWFkZEZ1bmN0aW9uKF8sXy5zaWcpO2Vsc2V7aWYoIm51bWJlciIhPXR5cGVvZiBfKXRocm93IG5ldyBFcnJvcihgYmFkIGV4cG9ydCB0eXBlIGZvciAnJHtlfSc6ICR7dHlwZW9mIF99YCk7dC52YWx1ZT1ffX19LGxvYWREeWxpYnM9KCk9PntkeW5hbWljTGlicmFyaWVzLmxlbmd0aD8oYWRkUnVuRGVwZW5kZW5jeSgibG9hZER5bGlicyIpLGR5bmFtaWNMaWJyYXJpZXMucmVkdWNlKCgoZSx0KT0+ZS50aGVuKCgoKT0+bG9hZER5bmFtaWNMaWJyYXJ5KHQse2xvYWRBc3luYzohMCxnbG9iYWw6ITAsbm9kZWxldGU6ITAsYWxsb3dVbmRlZmluZWQ6ITB9KSkpKSxQcm9taXNlLnJlc29sdmUoKSkudGhlbigoKCk9PntyZXBvcnRVbmRlZmluZWRTeW1ib2xzKCkscmVtb3ZlUnVuRGVwZW5kZW5jeSgibG9hZER5bGlicyIpfSkpKTpyZXBvcnRVbmRlZmluZWRTeW1ib2xzKCl9LG5vRXhpdFJ1bnRpbWU9TW9kdWxlLm5vRXhpdFJ1bnRpbWV8fCEwO2Z1bmN0aW9uIHNldFZhbHVlKGUsdCxfPSJpOCIpe3N3aXRjaChfLmVuZHNXaXRoKCIqIikmJihfPSIqIiksXyl7Y2FzZSJpMSI6Y2FzZSJpOCI6SEVBUDhbZV09dDticmVhaztjYXNlImkxNiI6SEVBUDE2W2U+PjFdPXQ7YnJlYWs7Y2FzZSJpMzIiOkhFQVAzMltlPj4yXT10O2JyZWFrO2Nhc2UiaTY0IjphYm9ydCgidG8gZG8gc2V0VmFsdWUoaTY0KSB1c2UgV0FTTV9CSUdJTlQiKTtjYXNlImZsb2F0IjpIRUFQRjMyW2U+PjJdPXQ7YnJlYWs7Y2FzZSJkb3VibGUiOkhFQVBGNjRbZT4+M109dDticmVhaztjYXNlIioiOkhFQVBVMzJbZT4+Ml09dDticmVhaztkZWZhdWx0OmFib3J0KGBpbnZhbGlkIHR5cGUgZm9yIHNldFZhbHVlOiAke199YCl9fXZhciBfX19tZW1vcnlfYmFzZT1uZXcgV2ViQXNzZW1ibHkuR2xvYmFsKHt2YWx1ZToiaTMyIixtdXRhYmxlOiExfSwxMDI0KSxfX19zdGFja19wb2ludGVyPW5ldyBXZWJBc3NlbWJseS5HbG9iYWwoe3ZhbHVlOiJpMzIiLG11dGFibGU6ITB9LDc4MDk2KSxfX190YWJsZV9iYXNlPW5ldyBXZWJBc3NlbWJseS5HbG9iYWwoe3ZhbHVlOiJpMzIiLG11dGFibGU6ITF9LDEpLG5vd0lzTW9ub3RvbmljPTEsX19lbXNjcmlwdGVuX2dldF9ub3dfaXNfbW9ub3RvbmljPSgpPT5ub3dJc01vbm90b25pYztfX2Vtc2NyaXB0ZW5fZ2V0X25vd19pc19tb25vdG9uaWMuc2lnPSJpIjt2YXIgX2Fib3J0PSgpPT57YWJvcnQoIiIpfTtfYWJvcnQuc2lnPSJ2Ijt2YXIgX2Vtc2NyaXB0ZW5fZGF0ZV9ub3c9KCk9PkRhdGUubm93KCksX2Vtc2NyaXB0ZW5fZ2V0X25vdztfZW1zY3JpcHRlbl9kYXRlX25vdy5zaWc9ImQiLF9lbXNjcmlwdGVuX2dldF9ub3c9KCk9PnBlcmZvcm1hbmNlLm5vdygpLF9lbXNjcmlwdGVuX2dldF9ub3cuc2lnPSJkIjt2YXIgX2Vtc2NyaXB0ZW5fbWVtY3B5X2pzPShlLHQsXyk9PkhFQVBVOC5jb3B5V2l0aGluKGUsdCx0K18pO19lbXNjcmlwdGVuX21lbWNweV9qcy5zaWc9InZwcHAiO3ZhciBnZXRIZWFwTWF4PSgpPT4yMTQ3NDgzNjQ4LGdyb3dNZW1vcnk9ZT0+e3ZhciB0PShlLXdhc21NZW1vcnkuYnVmZmVyLmJ5dGVMZW5ndGgrNjU1MzUpLzY1NTM2O3RyeXtyZXR1cm4gd2FzbU1lbW9yeS5ncm93KHQpLHVwZGF0ZU1lbW9yeVZpZXdzKCksMX1jYXRjaChlKXt9fSxfZW1zY3JpcHRlbl9yZXNpemVfaGVhcD1lPT57dmFyIHQ9SEVBUFU4Lmxlbmd0aDtlPj4+PTA7dmFyIF89Z2V0SGVhcE1heCgpO2lmKGU+XylyZXR1cm4hMTtmb3IodmFyIHMscixhPTE7YTw9NDthKj0yKXt2YXIgbz10KigxKy4yL2EpO289TWF0aC5taW4obyxlKzEwMDY2MzI5Nik7dmFyIG49TWF0aC5taW4oXywocz1NYXRoLm1heChlLG8pKSsoKHI9NjU1MzYpLXMlciklcik7aWYoZ3Jvd01lbW9yeShuKSlyZXR1cm4hMH1yZXR1cm4hMX07X2Vtc2NyaXB0ZW5fcmVzaXplX2hlYXAuc2lnPSJpcCI7dmFyIF9mZF9jbG9zZT1lPT41MjtfZmRfY2xvc2Uuc2lnPSJpaSI7dmFyIGNvbnZlcnRJMzJQYWlyVG9JNTNDaGVja2VkPShlLHQpPT50KzIwOTcxNTI+Pj4wPDQxOTQzMDUtISFlPyhlPj4+MCkrNDI5NDk2NzI5Nip0Ok5hTjtmdW5jdGlvbiBfZmRfc2VlayhlLHQsXyxzLHIpe2NvbnZlcnRJMzJQYWlyVG9JNTNDaGVja2VkKHQsXyk7cmV0dXJuIDcwfV9mZF9zZWVrLnNpZz0iaWlpaWlwIjt2YXIgcHJpbnRDaGFyQnVmZmVycz1bbnVsbCxbXSxbXV0scHJpbnRDaGFyPShlLHQpPT57dmFyIF89cHJpbnRDaGFyQnVmZmVyc1tlXTswPT09dHx8MTA9PT10PygoMT09PWU/b3V0OmVycikoVVRGOEFycmF5VG9TdHJpbmcoXywwKSksXy5sZW5ndGg9MCk6Xy5wdXNoKHQpfSxTWVNDQUxMUz17dmFyYXJnczp2b2lkIDAsZ2V0KCl7dmFyIGU9SEVBUDMyWytTWVNDQUxMUy52YXJhcmdzPj4yXTtyZXR1cm4gU1lTQ0FMTFMudmFyYXJncys9NCxlfSxnZXRwOigpPT5TWVNDQUxMUy5nZXQoKSxnZXRTdHI6ZT0+VVRGOFRvU3RyaW5nKGUpfSxfZmRfd3JpdGU9KGUsdCxfLHMpPT57Zm9yKHZhciByPTAsYT0wO2E8XzthKyspe3ZhciBvPUhFQVBVMzJbdD4+Ml0sbj1IRUFQVTMyW3QrND4+Ml07dCs9ODtmb3IodmFyIGw9MDtsPG47bCsrKXByaW50Q2hhcihlLEhFQVBVOFtvK2xdKTtyKz1ufXJldHVybiBIRUFQVTMyW3M+PjJdPXIsMH07ZnVuY3Rpb24gX3RyZWVfc2l0dGVyX2xvZ19jYWxsYmFjayhlLHQpe2lmKGN1cnJlbnRMb2dDYWxsYmFjayl7Y29uc3QgXz1VVEY4VG9TdHJpbmcodCk7Y3VycmVudExvZ0NhbGxiYWNrKF8sMCE9PWUpfX1mdW5jdGlvbiBfdHJlZV9zaXR0ZXJfcGFyc2VfY2FsbGJhY2soZSx0LF8scyxyKXtjb25zdCBhPWN1cnJlbnRQYXJzZUNhbGxiYWNrKHQse3JvdzpfLGNvbHVtbjpzfSk7InN0cmluZyI9PXR5cGVvZiBhPyhzZXRWYWx1ZShyLGEubGVuZ3RoLCJpMzIiKSxzdHJpbmdUb1VURjE2KGEsZSwxMDI0MCkpOnNldFZhbHVlKHIsMCwiaTMyIil9X2ZkX3dyaXRlLnNpZz0iaWlwcHAiO3ZhciBydW50aW1lS2VlcGFsaXZlQ291bnRlcj0wLGtlZXBSdW50aW1lQWxpdmU9KCk9Pm5vRXhpdFJ1bnRpbWV8fHJ1bnRpbWVLZWVwYWxpdmVDb3VudGVyPjAsX3Byb2NfZXhpdD1lPT57RVhJVFNUQVRVUz1lLGtlZXBSdW50aW1lQWxpdmUoKXx8KE1vZHVsZS5vbkV4aXQ/LihlKSxBQk9SVD0hMCkscXVpdF8oZSxuZXcgRXhpdFN0YXR1cyhlKSl9O19wcm9jX2V4aXQuc2lnPSJ2aSI7dmFyIGV4aXRKUz0oZSx0KT0+e0VYSVRTVEFUVVM9ZSxfcHJvY19leGl0KGUpfSxoYW5kbGVFeGNlcHRpb249ZT0+e2lmKGUgaW5zdGFuY2VvZiBFeGl0U3RhdHVzfHwidW53aW5kIj09ZSlyZXR1cm4gRVhJVFNUQVRVUztxdWl0XygxLGUpfSxsZW5ndGhCeXRlc1VURjg9ZT0+e2Zvcih2YXIgdD0wLF89MDtfPGUubGVuZ3RoOysrXyl7dmFyIHM9ZS5jaGFyQ29kZUF0KF8pO3M8PTEyNz90Kys6czw9MjA0Nz90Kz0yOnM+PTU1Mjk2JiZzPD01NzM0Mz8odCs9NCwrK18pOnQrPTN9cmV0dXJuIHR9LHN0cmluZ1RvVVRGOEFycmF5PShlLHQsXyxzKT0+e2lmKCEocz4wKSlyZXR1cm4gMDtmb3IodmFyIHI9XyxhPV8rcy0xLG89MDtvPGUubGVuZ3RoOysrbyl7dmFyIG49ZS5jaGFyQ29kZUF0KG8pO2lmKG4+PTU1Mjk2JiZuPD01NzM0MyluPTY1NTM2KygoMTAyMyZuKTw8MTApfDEwMjMmZS5jaGFyQ29kZUF0KCsrbyk7aWYobjw9MTI3KXtpZihfPj1hKWJyZWFrO3RbXysrXT1ufWVsc2UgaWYobjw9MjA0Nyl7aWYoXysxPj1hKWJyZWFrO3RbXysrXT0xOTJ8bj4+Nix0W18rK109MTI4fDYzJm59ZWxzZSBpZihuPD02NTUzNSl7aWYoXysyPj1hKWJyZWFrO3RbXysrXT0yMjR8bj4+MTIsdFtfKytdPTEyOHxuPj42JjYzLHRbXysrXT0xMjh8NjMmbn1lbHNle2lmKF8rMz49YSlicmVhazt0W18rK109MjQwfG4+PjE4LHRbXysrXT0xMjh8bj4+MTImNjMsdFtfKytdPTEyOHxuPj42JjYzLHRbXysrXT0xMjh8NjMmbn19cmV0dXJuIHRbX109MCxfLXJ9LHN0cmluZ1RvVVRGOD0oZSx0LF8pPT5zdHJpbmdUb1VURjhBcnJheShlLEhFQVBVOCx0LF8pLHN0cmluZ1RvVVRGOE9uU3RhY2s9ZT0+e3ZhciB0PWxlbmd0aEJ5dGVzVVRGOChlKSsxLF89c3RhY2tBbGxvYyh0KTtyZXR1cm4gc3RyaW5nVG9VVEY4KGUsXyx0KSxffSxzdHJpbmdUb1VURjE2PShlLHQsXyk9PntpZihfPz89MjE0NzQ4MzY0NyxfPDIpcmV0dXJuIDA7Zm9yKHZhciBzPXQscj0oXy09Mik8MiplLmxlbmd0aD9fLzI6ZS5sZW5ndGgsYT0wO2E8cjsrK2Epe3ZhciBvPWUuY2hhckNvZGVBdChhKTtIRUFQMTZbdD4+MV09byx0Kz0yfXJldHVybiBIRUFQMTZbdD4+MV09MCx0LXN9LEFzY2lpVG9TdHJpbmc9ZT0+e2Zvcih2YXIgdD0iIjs7KXt2YXIgXz1IRUFQVThbZSsrXTtpZighXylyZXR1cm4gdDt0Kz1TdHJpbmcuZnJvbUNoYXJDb2RlKF8pfX0sd2FzbUltcG9ydHM9e19faGVhcF9iYXNlOl9fX2hlYXBfYmFzZSxfX2luZGlyZWN0X2Z1bmN0aW9uX3RhYmxlOndhc21UYWJsZSxfX21lbW9yeV9iYXNlOl9fX21lbW9yeV9iYXNlLF9fc3RhY2tfcG9pbnRlcjpfX19zdGFja19wb2ludGVyLF9fdGFibGVfYmFzZTpfX190YWJsZV9iYXNlLF9lbXNjcmlwdGVuX2dldF9ub3dfaXNfbW9ub3RvbmljOl9fZW1zY3JpcHRlbl9nZXRfbm93X2lzX21vbm90b25pYyxhYm9ydDpfYWJvcnQsZW1zY3JpcHRlbl9nZXRfbm93Ol9lbXNjcmlwdGVuX2dldF9ub3csZW1zY3JpcHRlbl9tZW1jcHlfanM6X2Vtc2NyaXB0ZW5fbWVtY3B5X2pzLGVtc2NyaXB0ZW5fcmVzaXplX2hlYXA6X2Vtc2NyaXB0ZW5fcmVzaXplX2hlYXAsZmRfY2xvc2U6X2ZkX2Nsb3NlLGZkX3NlZWs6X2ZkX3NlZWssZmRfd3JpdGU6X2ZkX3dyaXRlLG1lbW9yeTp3YXNtTWVtb3J5LHRyZWVfc2l0dGVyX2xvZ19jYWxsYmFjazpfdHJlZV9zaXR0ZXJfbG9nX2NhbGxiYWNrLHRyZWVfc2l0dGVyX3BhcnNlX2NhbGxiYWNrOl90cmVlX3NpdHRlcl9wYXJzZV9jYWxsYmFja30sd2FzbUV4cG9ydHM9Y3JlYXRlV2FzbSgpLF9fX3dhc21fY2FsbF9jdG9ycz0oKT0+KF9fX3dhc21fY2FsbF9jdG9ycz13YXNtRXhwb3J0cy5fX3dhc21fY2FsbF9jdG9ycykoKSxfX193YXNtX2FwcGx5X2RhdGFfcmVsb2NzPSgpPT4oX19fd2FzbV9hcHBseV9kYXRhX3JlbG9jcz13YXNtRXhwb3J0cy5fX3dhc21fYXBwbHlfZGF0YV9yZWxvY3MpKCksX21hbGxvYz1Nb2R1bGUuX21hbGxvYz1lPT4oX21hbGxvYz1Nb2R1bGUuX21hbGxvYz13YXNtRXhwb3J0cy5tYWxsb2MpKGUpLF9jYWxsb2M9TW9kdWxlLl9jYWxsb2M9KGUsdCk9PihfY2FsbG9jPU1vZHVsZS5fY2FsbG9jPXdhc21FeHBvcnRzLmNhbGxvYykoZSx0KSxfcmVhbGxvYz1Nb2R1bGUuX3JlYWxsb2M9KGUsdCk9PihfcmVhbGxvYz1Nb2R1bGUuX3JlYWxsb2M9d2FzbUV4cG9ydHMucmVhbGxvYykoZSx0KSxfZnJlZT1Nb2R1bGUuX2ZyZWU9ZT0+KF9mcmVlPU1vZHVsZS5fZnJlZT13YXNtRXhwb3J0cy5mcmVlKShlKSxfdHNfbGFuZ3VhZ2Vfc3ltYm9sX2NvdW50PU1vZHVsZS5fdHNfbGFuZ3VhZ2Vfc3ltYm9sX2NvdW50PWU9PihfdHNfbGFuZ3VhZ2Vfc3ltYm9sX2NvdW50PU1vZHVsZS5fdHNfbGFuZ3VhZ2Vfc3ltYm9sX2NvdW50PXdhc21FeHBvcnRzLnRzX2xhbmd1YWdlX3N5bWJvbF9jb3VudCkoZSksX3RzX2xhbmd1YWdlX3N0YXRlX2NvdW50PU1vZHVsZS5fdHNfbGFuZ3VhZ2Vfc3RhdGVfY291bnQ9ZT0+KF90c19sYW5ndWFnZV9zdGF0ZV9jb3VudD1Nb2R1bGUuX3RzX2xhbmd1YWdlX3N0YXRlX2NvdW50PXdhc21FeHBvcnRzLnRzX2xhbmd1YWdlX3N0YXRlX2NvdW50KShlKSxfdHNfbGFuZ3VhZ2VfdmVyc2lvbj1Nb2R1bGUuX3RzX2xhbmd1YWdlX3ZlcnNpb249ZT0+KF90c19sYW5ndWFnZV92ZXJzaW9uPU1vZHVsZS5fdHNfbGFuZ3VhZ2VfdmVyc2lvbj13YXNtRXhwb3J0cy50c19sYW5ndWFnZV92ZXJzaW9uKShlKSxfdHNfbGFuZ3VhZ2VfZmllbGRfY291bnQ9TW9kdWxlLl90c19sYW5ndWFnZV9maWVsZF9jb3VudD1lPT4oX3RzX2xhbmd1YWdlX2ZpZWxkX2NvdW50PU1vZHVsZS5fdHNfbGFuZ3VhZ2VfZmllbGRfY291bnQ9d2FzbUV4cG9ydHMudHNfbGFuZ3VhZ2VfZmllbGRfY291bnQpKGUpLF90c19sYW5ndWFnZV9uZXh0X3N0YXRlPU1vZHVsZS5fdHNfbGFuZ3VhZ2VfbmV4dF9zdGF0ZT0oZSx0LF8pPT4oX3RzX2xhbmd1YWdlX25leHRfc3RhdGU9TW9kdWxlLl90c19sYW5ndWFnZV9uZXh0X3N0YXRlPXdhc21FeHBvcnRzLnRzX2xhbmd1YWdlX25leHRfc3RhdGUpKGUsdCxfKSxfdHNfbGFuZ3VhZ2Vfc3ltYm9sX25hbWU9TW9kdWxlLl90c19sYW5ndWFnZV9zeW1ib2xfbmFtZT0oZSx0KT0+KF90c19sYW5ndWFnZV9zeW1ib2xfbmFtZT1Nb2R1bGUuX3RzX2xhbmd1YWdlX3N5bWJvbF9uYW1lPXdhc21FeHBvcnRzLnRzX2xhbmd1YWdlX3N5bWJvbF9uYW1lKShlLHQpLF90c19sYW5ndWFnZV9zeW1ib2xfZm9yX25hbWU9TW9kdWxlLl90c19sYW5ndWFnZV9zeW1ib2xfZm9yX25hbWU9KGUsdCxfLHMpPT4oX3RzX2xhbmd1YWdlX3N5bWJvbF9mb3JfbmFtZT1Nb2R1bGUuX3RzX2xhbmd1YWdlX3N5bWJvbF9mb3JfbmFtZT13YXNtRXhwb3J0cy50c19sYW5ndWFnZV9zeW1ib2xfZm9yX25hbWUpKGUsdCxfLHMpLF9zdHJuY21wPU1vZHVsZS5fc3RybmNtcD0oZSx0LF8pPT4oX3N0cm5jbXA9TW9kdWxlLl9zdHJuY21wPXdhc21FeHBvcnRzLnN0cm5jbXApKGUsdCxfKSxfdHNfbGFuZ3VhZ2Vfc3ltYm9sX3R5cGU9TW9kdWxlLl90c19sYW5ndWFnZV9zeW1ib2xfdHlwZT0oZSx0KT0+KF90c19sYW5ndWFnZV9zeW1ib2xfdHlwZT1Nb2R1bGUuX3RzX2xhbmd1YWdlX3N5bWJvbF90eXBlPXdhc21FeHBvcnRzLnRzX2xhbmd1YWdlX3N5bWJvbF90eXBlKShlLHQpLF90c19sYW5ndWFnZV9maWVsZF9uYW1lX2Zvcl9pZD1Nb2R1bGUuX3RzX2xhbmd1YWdlX2ZpZWxkX25hbWVfZm9yX2lkPShlLHQpPT4oX3RzX2xhbmd1YWdlX2ZpZWxkX25hbWVfZm9yX2lkPU1vZHVsZS5fdHNfbGFuZ3VhZ2VfZmllbGRfbmFtZV9mb3JfaWQ9d2FzbUV4cG9ydHMudHNfbGFuZ3VhZ2VfZmllbGRfbmFtZV9mb3JfaWQpKGUsdCksX3RzX2xvb2thaGVhZF9pdGVyYXRvcl9uZXc9TW9kdWxlLl90c19sb29rYWhlYWRfaXRlcmF0b3JfbmV3PShlLHQpPT4oX3RzX2xvb2thaGVhZF9pdGVyYXRvcl9uZXc9TW9kdWxlLl90c19sb29rYWhlYWRfaXRlcmF0b3JfbmV3PXdhc21FeHBvcnRzLnRzX2xvb2thaGVhZF9pdGVyYXRvcl9uZXcpKGUsdCksX3RzX2xvb2thaGVhZF9pdGVyYXRvcl9kZWxldGU9TW9kdWxlLl90c19sb29rYWhlYWRfaXRlcmF0b3JfZGVsZXRlPWU9PihfdHNfbG9va2FoZWFkX2l0ZXJhdG9yX2RlbGV0ZT1Nb2R1bGUuX3RzX2xvb2thaGVhZF9pdGVyYXRvcl9kZWxldGU9d2FzbUV4cG9ydHMudHNfbG9va2FoZWFkX2l0ZXJhdG9yX2RlbGV0ZSkoZSksX3RzX2xvb2thaGVhZF9pdGVyYXRvcl9yZXNldF9zdGF0ZT1Nb2R1bGUuX3RzX2xvb2thaGVhZF9pdGVyYXRvcl9yZXNldF9zdGF0ZT0oZSx0KT0+KF90c19sb29rYWhlYWRfaXRlcmF0b3JfcmVzZXRfc3RhdGU9TW9kdWxlLl90c19sb29rYWhlYWRfaXRlcmF0b3JfcmVzZXRfc3RhdGU9d2FzbUV4cG9ydHMudHNfbG9va2FoZWFkX2l0ZXJhdG9yX3Jlc2V0X3N0YXRlKShlLHQpLF90c19sb29rYWhlYWRfaXRlcmF0b3JfcmVzZXQ9TW9kdWxlLl90c19sb29rYWhlYWRfaXRlcmF0b3JfcmVzZXQ9KGUsdCxfKT0+KF90c19sb29rYWhlYWRfaXRlcmF0b3JfcmVzZXQ9TW9kdWxlLl90c19sb29rYWhlYWRfaXRlcmF0b3JfcmVzZXQ9d2FzbUV4cG9ydHMudHNfbG9va2FoZWFkX2l0ZXJhdG9yX3Jlc2V0KShlLHQsXyksX3RzX2xvb2thaGVhZF9pdGVyYXRvcl9uZXh0PU1vZHVsZS5fdHNfbG9va2FoZWFkX2l0ZXJhdG9yX25leHQ9ZT0+KF90c19sb29rYWhlYWRfaXRlcmF0b3JfbmV4dD1Nb2R1bGUuX3RzX2xvb2thaGVhZF9pdGVyYXRvcl9uZXh0PXdhc21FeHBvcnRzLnRzX2xvb2thaGVhZF9pdGVyYXRvcl9uZXh0KShlKSxfdHNfbG9va2FoZWFkX2l0ZXJhdG9yX2N1cnJlbnRfc3ltYm9sPU1vZHVsZS5fdHNfbG9va2FoZWFkX2l0ZXJhdG9yX2N1cnJlbnRfc3ltYm9sPWU9PihfdHNfbG9va2FoZWFkX2l0ZXJhdG9yX2N1cnJlbnRfc3ltYm9sPU1vZHVsZS5fdHNfbG9va2FoZWFkX2l0ZXJhdG9yX2N1cnJlbnRfc3ltYm9sPXdhc21FeHBvcnRzLnRzX2xvb2thaGVhZF9pdGVyYXRvcl9jdXJyZW50X3N5bWJvbCkoZSksX21lbXNldD1Nb2R1bGUuX21lbXNldD0oZSx0LF8pPT4oX21lbXNldD1Nb2R1bGUuX21lbXNldD13YXNtRXhwb3J0cy5tZW1zZXQpKGUsdCxfKSxfbWVtY3B5PU1vZHVsZS5fbWVtY3B5PShlLHQsXyk9PihfbWVtY3B5PU1vZHVsZS5fbWVtY3B5PXdhc21FeHBvcnRzLm1lbWNweSkoZSx0LF8pLF90c19wYXJzZXJfZGVsZXRlPU1vZHVsZS5fdHNfcGFyc2VyX2RlbGV0ZT1lPT4oX3RzX3BhcnNlcl9kZWxldGU9TW9kdWxlLl90c19wYXJzZXJfZGVsZXRlPXdhc21FeHBvcnRzLnRzX3BhcnNlcl9kZWxldGUpKGUpLF90c19wYXJzZXJfcmVzZXQ9TW9kdWxlLl90c19wYXJzZXJfcmVzZXQ9ZT0+KF90c19wYXJzZXJfcmVzZXQ9TW9kdWxlLl90c19wYXJzZXJfcmVzZXQ9d2FzbUV4cG9ydHMudHNfcGFyc2VyX3Jlc2V0KShlKSxfdHNfcGFyc2VyX3NldF9sYW5ndWFnZT1Nb2R1bGUuX3RzX3BhcnNlcl9zZXRfbGFuZ3VhZ2U9KGUsdCk9PihfdHNfcGFyc2VyX3NldF9sYW5ndWFnZT1Nb2R1bGUuX3RzX3BhcnNlcl9zZXRfbGFuZ3VhZ2U9d2FzbUV4cG9ydHMudHNfcGFyc2VyX3NldF9sYW5ndWFnZSkoZSx0KSxfdHNfcGFyc2VyX3RpbWVvdXRfbWljcm9zPU1vZHVsZS5fdHNfcGFyc2VyX3RpbWVvdXRfbWljcm9zPWU9PihfdHNfcGFyc2VyX3RpbWVvdXRfbWljcm9zPU1vZHVsZS5fdHNfcGFyc2VyX3RpbWVvdXRfbWljcm9zPXdhc21FeHBvcnRzLnRzX3BhcnNlcl90aW1lb3V0X21pY3JvcykoZSksX3RzX3BhcnNlcl9zZXRfdGltZW91dF9taWNyb3M9TW9kdWxlLl90c19wYXJzZXJfc2V0X3RpbWVvdXRfbWljcm9zPShlLHQsXyk9PihfdHNfcGFyc2VyX3NldF90aW1lb3V0X21pY3Jvcz1Nb2R1bGUuX3RzX3BhcnNlcl9zZXRfdGltZW91dF9taWNyb3M9d2FzbUV4cG9ydHMudHNfcGFyc2VyX3NldF90aW1lb3V0X21pY3JvcykoZSx0LF8pLF90c19wYXJzZXJfc2V0X2luY2x1ZGVkX3Jhbmdlcz1Nb2R1bGUuX3RzX3BhcnNlcl9zZXRfaW5jbHVkZWRfcmFuZ2VzPShlLHQsXyk9PihfdHNfcGFyc2VyX3NldF9pbmNsdWRlZF9yYW5nZXM9TW9kdWxlLl90c19wYXJzZXJfc2V0X2luY2x1ZGVkX3Jhbmdlcz13YXNtRXhwb3J0cy50c19wYXJzZXJfc2V0X2luY2x1ZGVkX3JhbmdlcykoZSx0LF8pLF9tZW1tb3ZlPU1vZHVsZS5fbWVtbW92ZT0oZSx0LF8pPT4oX21lbW1vdmU9TW9kdWxlLl9tZW1tb3ZlPXdhc21FeHBvcnRzLm1lbW1vdmUpKGUsdCxfKSxfbWVtY21wPU1vZHVsZS5fbWVtY21wPShlLHQsXyk9PihfbWVtY21wPU1vZHVsZS5fbWVtY21wPXdhc21FeHBvcnRzLm1lbWNtcCkoZSx0LF8pLF90c19xdWVyeV9uZXc9TW9kdWxlLl90c19xdWVyeV9uZXc9KGUsdCxfLHMscik9PihfdHNfcXVlcnlfbmV3PU1vZHVsZS5fdHNfcXVlcnlfbmV3PXdhc21FeHBvcnRzLnRzX3F1ZXJ5X25ldykoZSx0LF8scyxyKSxfdHNfcXVlcnlfZGVsZXRlPU1vZHVsZS5fdHNfcXVlcnlfZGVsZXRlPWU9PihfdHNfcXVlcnlfZGVsZXRlPU1vZHVsZS5fdHNfcXVlcnlfZGVsZXRlPXdhc21FeHBvcnRzLnRzX3F1ZXJ5X2RlbGV0ZSkoZSksX2lzd3NwYWNlPU1vZHVsZS5faXN3c3BhY2U9ZT0+KF9pc3dzcGFjZT1Nb2R1bGUuX2lzd3NwYWNlPXdhc21FeHBvcnRzLmlzd3NwYWNlKShlKSxfaXN3YWxudW09TW9kdWxlLl9pc3dhbG51bT1lPT4oX2lzd2FsbnVtPU1vZHVsZS5faXN3YWxudW09d2FzbUV4cG9ydHMuaXN3YWxudW0pKGUpLF90c19xdWVyeV9wYXR0ZXJuX2NvdW50PU1vZHVsZS5fdHNfcXVlcnlfcGF0dGVybl9jb3VudD1lPT4oX3RzX3F1ZXJ5X3BhdHRlcm5fY291bnQ9TW9kdWxlLl90c19xdWVyeV9wYXR0ZXJuX2NvdW50PXdhc21FeHBvcnRzLnRzX3F1ZXJ5X3BhdHRlcm5fY291bnQpKGUpLF90c19xdWVyeV9jYXB0dXJlX2NvdW50PU1vZHVsZS5fdHNfcXVlcnlfY2FwdHVyZV9jb3VudD1lPT4oX3RzX3F1ZXJ5X2NhcHR1cmVfY291bnQ9TW9kdWxlLl90c19xdWVyeV9jYXB0dXJlX2NvdW50PXdhc21FeHBvcnRzLnRzX3F1ZXJ5X2NhcHR1cmVfY291bnQpKGUpLF90c19xdWVyeV9zdHJpbmdfY291bnQ9TW9kdWxlLl90c19xdWVyeV9zdHJpbmdfY291bnQ9ZT0+KF90c19xdWVyeV9zdHJpbmdfY291bnQ9TW9kdWxlLl90c19xdWVyeV9zdHJpbmdfY291bnQ9d2FzbUV4cG9ydHMudHNfcXVlcnlfc3RyaW5nX2NvdW50KShlKSxfdHNfcXVlcnlfY2FwdHVyZV9uYW1lX2Zvcl9pZD1Nb2R1bGUuX3RzX3F1ZXJ5X2NhcHR1cmVfbmFtZV9mb3JfaWQ9KGUsdCxfKT0+KF90c19xdWVyeV9jYXB0dXJlX25hbWVfZm9yX2lkPU1vZHVsZS5fdHNfcXVlcnlfY2FwdHVyZV9uYW1lX2Zvcl9pZD13YXNtRXhwb3J0cy50c19xdWVyeV9jYXB0dXJlX25hbWVfZm9yX2lkKShlLHQsXyksX3RzX3F1ZXJ5X3N0cmluZ192YWx1ZV9mb3JfaWQ9TW9kdWxlLl90c19xdWVyeV9zdHJpbmdfdmFsdWVfZm9yX2lkPShlLHQsXyk9PihfdHNfcXVlcnlfc3RyaW5nX3ZhbHVlX2Zvcl9pZD1Nb2R1bGUuX3RzX3F1ZXJ5X3N0cmluZ192YWx1ZV9mb3JfaWQ9d2FzbUV4cG9ydHMudHNfcXVlcnlfc3RyaW5nX3ZhbHVlX2Zvcl9pZCkoZSx0LF8pLF90c19xdWVyeV9wcmVkaWNhdGVzX2Zvcl9wYXR0ZXJuPU1vZHVsZS5fdHNfcXVlcnlfcHJlZGljYXRlc19mb3JfcGF0dGVybj0oZSx0LF8pPT4oX3RzX3F1ZXJ5X3ByZWRpY2F0ZXNfZm9yX3BhdHRlcm49TW9kdWxlLl90c19xdWVyeV9wcmVkaWNhdGVzX2Zvcl9wYXR0ZXJuPXdhc21FeHBvcnRzLnRzX3F1ZXJ5X3ByZWRpY2F0ZXNfZm9yX3BhdHRlcm4pKGUsdCxfKSxfdHNfcXVlcnlfZGlzYWJsZV9jYXB0dXJlPU1vZHVsZS5fdHNfcXVlcnlfZGlzYWJsZV9jYXB0dXJlPShlLHQsXyk9PihfdHNfcXVlcnlfZGlzYWJsZV9jYXB0dXJlPU1vZHVsZS5fdHNfcXVlcnlfZGlzYWJsZV9jYXB0dXJlPXdhc21FeHBvcnRzLnRzX3F1ZXJ5X2Rpc2FibGVfY2FwdHVyZSkoZSx0LF8pLF90c190cmVlX2NvcHk9TW9kdWxlLl90c190cmVlX2NvcHk9ZT0+KF90c190cmVlX2NvcHk9TW9kdWxlLl90c190cmVlX2NvcHk9d2FzbUV4cG9ydHMudHNfdHJlZV9jb3B5KShlKSxfdHNfdHJlZV9kZWxldGU9TW9kdWxlLl90c190cmVlX2RlbGV0ZT1lPT4oX3RzX3RyZWVfZGVsZXRlPU1vZHVsZS5fdHNfdHJlZV9kZWxldGU9d2FzbUV4cG9ydHMudHNfdHJlZV9kZWxldGUpKGUpLF90c19pbml0PU1vZHVsZS5fdHNfaW5pdD0oKT0+KF90c19pbml0PU1vZHVsZS5fdHNfaW5pdD13YXNtRXhwb3J0cy50c19pbml0KSgpLF90c19wYXJzZXJfbmV3X3dhc209TW9kdWxlLl90c19wYXJzZXJfbmV3X3dhc209KCk9PihfdHNfcGFyc2VyX25ld193YXNtPU1vZHVsZS5fdHNfcGFyc2VyX25ld193YXNtPXdhc21FeHBvcnRzLnRzX3BhcnNlcl9uZXdfd2FzbSkoKSxfdHNfcGFyc2VyX2VuYWJsZV9sb2dnZXJfd2FzbT1Nb2R1bGUuX3RzX3BhcnNlcl9lbmFibGVfbG9nZ2VyX3dhc209KGUsdCk9PihfdHNfcGFyc2VyX2VuYWJsZV9sb2dnZXJfd2FzbT1Nb2R1bGUuX3RzX3BhcnNlcl9lbmFibGVfbG9nZ2VyX3dhc209d2FzbUV4cG9ydHMudHNfcGFyc2VyX2VuYWJsZV9sb2dnZXJfd2FzbSkoZSx0KSxfdHNfcGFyc2VyX3BhcnNlX3dhc209TW9kdWxlLl90c19wYXJzZXJfcGFyc2Vfd2FzbT0oZSx0LF8scyxyKT0+KF90c19wYXJzZXJfcGFyc2Vfd2FzbT1Nb2R1bGUuX3RzX3BhcnNlcl9wYXJzZV93YXNtPXdhc21FeHBvcnRzLnRzX3BhcnNlcl9wYXJzZV93YXNtKShlLHQsXyxzLHIpLF90c19wYXJzZXJfaW5jbHVkZWRfcmFuZ2VzX3dhc209TW9kdWxlLl90c19wYXJzZXJfaW5jbHVkZWRfcmFuZ2VzX3dhc209ZT0+KF90c19wYXJzZXJfaW5jbHVkZWRfcmFuZ2VzX3dhc209TW9kdWxlLl90c19wYXJzZXJfaW5jbHVkZWRfcmFuZ2VzX3dhc209d2FzbUV4cG9ydHMudHNfcGFyc2VyX2luY2x1ZGVkX3Jhbmdlc193YXNtKShlKSxfdHNfbGFuZ3VhZ2VfdHlwZV9pc19uYW1lZF93YXNtPU1vZHVsZS5fdHNfbGFuZ3VhZ2VfdHlwZV9pc19uYW1lZF93YXNtPShlLHQpPT4oX3RzX2xhbmd1YWdlX3R5cGVfaXNfbmFtZWRfd2FzbT1Nb2R1bGUuX3RzX2xhbmd1YWdlX3R5cGVfaXNfbmFtZWRfd2FzbT13YXNtRXhwb3J0cy50c19sYW5ndWFnZV90eXBlX2lzX25hbWVkX3dhc20pKGUsdCksX3RzX2xhbmd1YWdlX3R5cGVfaXNfdmlzaWJsZV93YXNtPU1vZHVsZS5fdHNfbGFuZ3VhZ2VfdHlwZV9pc192aXNpYmxlX3dhc209KGUsdCk9PihfdHNfbGFuZ3VhZ2VfdHlwZV9pc192aXNpYmxlX3dhc209TW9kdWxlLl90c19sYW5ndWFnZV90eXBlX2lzX3Zpc2libGVfd2FzbT13YXNtRXhwb3J0cy50c19sYW5ndWFnZV90eXBlX2lzX3Zpc2libGVfd2FzbSkoZSx0KSxfdHNfdHJlZV9yb290X25vZGVfd2FzbT1Nb2R1bGUuX3RzX3RyZWVfcm9vdF9ub2RlX3dhc209ZT0+KF90c190cmVlX3Jvb3Rfbm9kZV93YXNtPU1vZHVsZS5fdHNfdHJlZV9yb290X25vZGVfd2FzbT13YXNtRXhwb3J0cy50c190cmVlX3Jvb3Rfbm9kZV93YXNtKShlKSxfdHNfdHJlZV9yb290X25vZGVfd2l0aF9vZmZzZXRfd2FzbT1Nb2R1bGUuX3RzX3RyZWVfcm9vdF9ub2RlX3dpdGhfb2Zmc2V0X3dhc209ZT0+KF90c190cmVlX3Jvb3Rfbm9kZV93aXRoX29mZnNldF93YXNtPU1vZHVsZS5fdHNfdHJlZV9yb290X25vZGVfd2l0aF9vZmZzZXRfd2FzbT13YXNtRXhwb3J0cy50c190cmVlX3Jvb3Rfbm9kZV93aXRoX29mZnNldF93YXNtKShlKSxfdHNfdHJlZV9lZGl0X3dhc209TW9kdWxlLl90c190cmVlX2VkaXRfd2FzbT1lPT4oX3RzX3RyZWVfZWRpdF93YXNtPU1vZHVsZS5fdHNfdHJlZV9lZGl0X3dhc209d2FzbUV4cG9ydHMudHNfdHJlZV9lZGl0X3dhc20pKGUpLF90c190cmVlX2luY2x1ZGVkX3Jhbmdlc193YXNtPU1vZHVsZS5fdHNfdHJlZV9pbmNsdWRlZF9yYW5nZXNfd2FzbT1lPT4oX3RzX3RyZWVfaW5jbHVkZWRfcmFuZ2VzX3dhc209TW9kdWxlLl90c190cmVlX2luY2x1ZGVkX3Jhbmdlc193YXNtPXdhc21FeHBvcnRzLnRzX3RyZWVfaW5jbHVkZWRfcmFuZ2VzX3dhc20pKGUpLF90c190cmVlX2dldF9jaGFuZ2VkX3Jhbmdlc193YXNtPU1vZHVsZS5fdHNfdHJlZV9nZXRfY2hhbmdlZF9yYW5nZXNfd2FzbT0oZSx0KT0+KF90c190cmVlX2dldF9jaGFuZ2VkX3Jhbmdlc193YXNtPU1vZHVsZS5fdHNfdHJlZV9nZXRfY2hhbmdlZF9yYW5nZXNfd2FzbT13YXNtRXhwb3J0cy50c190cmVlX2dldF9jaGFuZ2VkX3Jhbmdlc193YXNtKShlLHQpLF90c190cmVlX2N1cnNvcl9uZXdfd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX25ld193YXNtPWU9PihfdHNfdHJlZV9jdXJzb3JfbmV3X3dhc209TW9kdWxlLl90c190cmVlX2N1cnNvcl9uZXdfd2FzbT13YXNtRXhwb3J0cy50c190cmVlX2N1cnNvcl9uZXdfd2FzbSkoZSksX3RzX3RyZWVfY3Vyc29yX2RlbGV0ZV93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfZGVsZXRlX3dhc209ZT0+KF90c190cmVlX2N1cnNvcl9kZWxldGVfd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX2RlbGV0ZV93YXNtPXdhc21FeHBvcnRzLnRzX3RyZWVfY3Vyc29yX2RlbGV0ZV93YXNtKShlKSxfdHNfdHJlZV9jdXJzb3JfcmVzZXRfd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX3Jlc2V0X3dhc209ZT0+KF90c190cmVlX2N1cnNvcl9yZXNldF93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfcmVzZXRfd2FzbT13YXNtRXhwb3J0cy50c190cmVlX2N1cnNvcl9yZXNldF93YXNtKShlKSxfdHNfdHJlZV9jdXJzb3JfcmVzZXRfdG9fd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX3Jlc2V0X3RvX3dhc209KGUsdCk9PihfdHNfdHJlZV9jdXJzb3JfcmVzZXRfdG9fd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX3Jlc2V0X3RvX3dhc209d2FzbUV4cG9ydHMudHNfdHJlZV9jdXJzb3JfcmVzZXRfdG9fd2FzbSkoZSx0KSxfdHNfdHJlZV9jdXJzb3JfZ290b19maXJzdF9jaGlsZF93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfZ290b19maXJzdF9jaGlsZF93YXNtPWU9PihfdHNfdHJlZV9jdXJzb3JfZ290b19maXJzdF9jaGlsZF93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfZ290b19maXJzdF9jaGlsZF93YXNtPXdhc21FeHBvcnRzLnRzX3RyZWVfY3Vyc29yX2dvdG9fZmlyc3RfY2hpbGRfd2FzbSkoZSksX3RzX3RyZWVfY3Vyc29yX2dvdG9fbGFzdF9jaGlsZF93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfZ290b19sYXN0X2NoaWxkX3dhc209ZT0+KF90c190cmVlX2N1cnNvcl9nb3RvX2xhc3RfY2hpbGRfd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX2dvdG9fbGFzdF9jaGlsZF93YXNtPXdhc21FeHBvcnRzLnRzX3RyZWVfY3Vyc29yX2dvdG9fbGFzdF9jaGlsZF93YXNtKShlKSxfdHNfdHJlZV9jdXJzb3JfZ290b19maXJzdF9jaGlsZF9mb3JfaW5kZXhfd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX2dvdG9fZmlyc3RfY2hpbGRfZm9yX2luZGV4X3dhc209ZT0+KF90c190cmVlX2N1cnNvcl9nb3RvX2ZpcnN0X2NoaWxkX2Zvcl9pbmRleF93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfZ290b19maXJzdF9jaGlsZF9mb3JfaW5kZXhfd2FzbT13YXNtRXhwb3J0cy50c190cmVlX2N1cnNvcl9nb3RvX2ZpcnN0X2NoaWxkX2Zvcl9pbmRleF93YXNtKShlKSxfdHNfdHJlZV9jdXJzb3JfZ290b19maXJzdF9jaGlsZF9mb3JfcG9zaXRpb25fd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX2dvdG9fZmlyc3RfY2hpbGRfZm9yX3Bvc2l0aW9uX3dhc209ZT0+KF90c190cmVlX2N1cnNvcl9nb3RvX2ZpcnN0X2NoaWxkX2Zvcl9wb3NpdGlvbl93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfZ290b19maXJzdF9jaGlsZF9mb3JfcG9zaXRpb25fd2FzbT13YXNtRXhwb3J0cy50c190cmVlX2N1cnNvcl9nb3RvX2ZpcnN0X2NoaWxkX2Zvcl9wb3NpdGlvbl93YXNtKShlKSxfdHNfdHJlZV9jdXJzb3JfZ290b19uZXh0X3NpYmxpbmdfd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX2dvdG9fbmV4dF9zaWJsaW5nX3dhc209ZT0+KF90c190cmVlX2N1cnNvcl9nb3RvX25leHRfc2libGluZ193YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfZ290b19uZXh0X3NpYmxpbmdfd2FzbT13YXNtRXhwb3J0cy50c190cmVlX2N1cnNvcl9nb3RvX25leHRfc2libGluZ193YXNtKShlKSxfdHNfdHJlZV9jdXJzb3JfZ290b19wcmV2aW91c19zaWJsaW5nX3dhc209TW9kdWxlLl90c190cmVlX2N1cnNvcl9nb3RvX3ByZXZpb3VzX3NpYmxpbmdfd2FzbT1lPT4oX3RzX3RyZWVfY3Vyc29yX2dvdG9fcHJldmlvdXNfc2libGluZ193YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfZ290b19wcmV2aW91c19zaWJsaW5nX3dhc209d2FzbUV4cG9ydHMudHNfdHJlZV9jdXJzb3JfZ290b19wcmV2aW91c19zaWJsaW5nX3dhc20pKGUpLF90c190cmVlX2N1cnNvcl9nb3RvX2Rlc2NlbmRhbnRfd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX2dvdG9fZGVzY2VuZGFudF93YXNtPShlLHQpPT4oX3RzX3RyZWVfY3Vyc29yX2dvdG9fZGVzY2VuZGFudF93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfZ290b19kZXNjZW5kYW50X3dhc209d2FzbUV4cG9ydHMudHNfdHJlZV9jdXJzb3JfZ290b19kZXNjZW5kYW50X3dhc20pKGUsdCksX3RzX3RyZWVfY3Vyc29yX2dvdG9fcGFyZW50X3dhc209TW9kdWxlLl90c190cmVlX2N1cnNvcl9nb3RvX3BhcmVudF93YXNtPWU9PihfdHNfdHJlZV9jdXJzb3JfZ290b19wYXJlbnRfd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX2dvdG9fcGFyZW50X3dhc209d2FzbUV4cG9ydHMudHNfdHJlZV9jdXJzb3JfZ290b19wYXJlbnRfd2FzbSkoZSksX3RzX3RyZWVfY3Vyc29yX2N1cnJlbnRfbm9kZV90eXBlX2lkX3dhc209TW9kdWxlLl90c190cmVlX2N1cnNvcl9jdXJyZW50X25vZGVfdHlwZV9pZF93YXNtPWU9PihfdHNfdHJlZV9jdXJzb3JfY3VycmVudF9ub2RlX3R5cGVfaWRfd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX2N1cnJlbnRfbm9kZV90eXBlX2lkX3dhc209d2FzbUV4cG9ydHMudHNfdHJlZV9jdXJzb3JfY3VycmVudF9ub2RlX3R5cGVfaWRfd2FzbSkoZSksX3RzX3RyZWVfY3Vyc29yX2N1cnJlbnRfbm9kZV9zdGF0ZV9pZF93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfY3VycmVudF9ub2RlX3N0YXRlX2lkX3dhc209ZT0+KF90c190cmVlX2N1cnNvcl9jdXJyZW50X25vZGVfc3RhdGVfaWRfd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX2N1cnJlbnRfbm9kZV9zdGF0ZV9pZF93YXNtPXdhc21FeHBvcnRzLnRzX3RyZWVfY3Vyc29yX2N1cnJlbnRfbm9kZV9zdGF0ZV9pZF93YXNtKShlKSxfdHNfdHJlZV9jdXJzb3JfY3VycmVudF9ub2RlX2lzX25hbWVkX3dhc209TW9kdWxlLl90c190cmVlX2N1cnNvcl9jdXJyZW50X25vZGVfaXNfbmFtZWRfd2FzbT1lPT4oX3RzX3RyZWVfY3Vyc29yX2N1cnJlbnRfbm9kZV9pc19uYW1lZF93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfY3VycmVudF9ub2RlX2lzX25hbWVkX3dhc209d2FzbUV4cG9ydHMudHNfdHJlZV9jdXJzb3JfY3VycmVudF9ub2RlX2lzX25hbWVkX3dhc20pKGUpLF90c190cmVlX2N1cnNvcl9jdXJyZW50X25vZGVfaXNfbWlzc2luZ193YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfY3VycmVudF9ub2RlX2lzX21pc3Npbmdfd2FzbT1lPT4oX3RzX3RyZWVfY3Vyc29yX2N1cnJlbnRfbm9kZV9pc19taXNzaW5nX3dhc209TW9kdWxlLl90c190cmVlX2N1cnNvcl9jdXJyZW50X25vZGVfaXNfbWlzc2luZ193YXNtPXdhc21FeHBvcnRzLnRzX3RyZWVfY3Vyc29yX2N1cnJlbnRfbm9kZV9pc19taXNzaW5nX3dhc20pKGUpLF90c190cmVlX2N1cnNvcl9jdXJyZW50X25vZGVfaWRfd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX2N1cnJlbnRfbm9kZV9pZF93YXNtPWU9PihfdHNfdHJlZV9jdXJzb3JfY3VycmVudF9ub2RlX2lkX3dhc209TW9kdWxlLl90c190cmVlX2N1cnNvcl9jdXJyZW50X25vZGVfaWRfd2FzbT13YXNtRXhwb3J0cy50c190cmVlX2N1cnNvcl9jdXJyZW50X25vZGVfaWRfd2FzbSkoZSksX3RzX3RyZWVfY3Vyc29yX3N0YXJ0X3Bvc2l0aW9uX3dhc209TW9kdWxlLl90c190cmVlX2N1cnNvcl9zdGFydF9wb3NpdGlvbl93YXNtPWU9PihfdHNfdHJlZV9jdXJzb3Jfc3RhcnRfcG9zaXRpb25fd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX3N0YXJ0X3Bvc2l0aW9uX3dhc209d2FzbUV4cG9ydHMudHNfdHJlZV9jdXJzb3Jfc3RhcnRfcG9zaXRpb25fd2FzbSkoZSksX3RzX3RyZWVfY3Vyc29yX2VuZF9wb3NpdGlvbl93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfZW5kX3Bvc2l0aW9uX3dhc209ZT0+KF90c190cmVlX2N1cnNvcl9lbmRfcG9zaXRpb25fd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX2VuZF9wb3NpdGlvbl93YXNtPXdhc21FeHBvcnRzLnRzX3RyZWVfY3Vyc29yX2VuZF9wb3NpdGlvbl93YXNtKShlKSxfdHNfdHJlZV9jdXJzb3Jfc3RhcnRfaW5kZXhfd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX3N0YXJ0X2luZGV4X3dhc209ZT0+KF90c190cmVlX2N1cnNvcl9zdGFydF9pbmRleF93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3Jfc3RhcnRfaW5kZXhfd2FzbT13YXNtRXhwb3J0cy50c190cmVlX2N1cnNvcl9zdGFydF9pbmRleF93YXNtKShlKSxfdHNfdHJlZV9jdXJzb3JfZW5kX2luZGV4X3dhc209TW9kdWxlLl90c190cmVlX2N1cnNvcl9lbmRfaW5kZXhfd2FzbT1lPT4oX3RzX3RyZWVfY3Vyc29yX2VuZF9pbmRleF93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfZW5kX2luZGV4X3dhc209d2FzbUV4cG9ydHMudHNfdHJlZV9jdXJzb3JfZW5kX2luZGV4X3dhc20pKGUpLF90c190cmVlX2N1cnNvcl9jdXJyZW50X2ZpZWxkX2lkX3dhc209TW9kdWxlLl90c190cmVlX2N1cnNvcl9jdXJyZW50X2ZpZWxkX2lkX3dhc209ZT0+KF90c190cmVlX2N1cnNvcl9jdXJyZW50X2ZpZWxkX2lkX3dhc209TW9kdWxlLl90c190cmVlX2N1cnNvcl9jdXJyZW50X2ZpZWxkX2lkX3dhc209d2FzbUV4cG9ydHMudHNfdHJlZV9jdXJzb3JfY3VycmVudF9maWVsZF9pZF93YXNtKShlKSxfdHNfdHJlZV9jdXJzb3JfY3VycmVudF9kZXB0aF93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfY3VycmVudF9kZXB0aF93YXNtPWU9PihfdHNfdHJlZV9jdXJzb3JfY3VycmVudF9kZXB0aF93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfY3VycmVudF9kZXB0aF93YXNtPXdhc21FeHBvcnRzLnRzX3RyZWVfY3Vyc29yX2N1cnJlbnRfZGVwdGhfd2FzbSkoZSksX3RzX3RyZWVfY3Vyc29yX2N1cnJlbnRfZGVzY2VuZGFudF9pbmRleF93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfY3VycmVudF9kZXNjZW5kYW50X2luZGV4X3dhc209ZT0+KF90c190cmVlX2N1cnNvcl9jdXJyZW50X2Rlc2NlbmRhbnRfaW5kZXhfd2FzbT1Nb2R1bGUuX3RzX3RyZWVfY3Vyc29yX2N1cnJlbnRfZGVzY2VuZGFudF9pbmRleF93YXNtPXdhc21FeHBvcnRzLnRzX3RyZWVfY3Vyc29yX2N1cnJlbnRfZGVzY2VuZGFudF9pbmRleF93YXNtKShlKSxfdHNfdHJlZV9jdXJzb3JfY3VycmVudF9ub2RlX3dhc209TW9kdWxlLl90c190cmVlX2N1cnNvcl9jdXJyZW50X25vZGVfd2FzbT1lPT4oX3RzX3RyZWVfY3Vyc29yX2N1cnJlbnRfbm9kZV93YXNtPU1vZHVsZS5fdHNfdHJlZV9jdXJzb3JfY3VycmVudF9ub2RlX3dhc209d2FzbUV4cG9ydHMudHNfdHJlZV9jdXJzb3JfY3VycmVudF9ub2RlX3dhc20pKGUpLF90c19ub2RlX3N5bWJvbF93YXNtPU1vZHVsZS5fdHNfbm9kZV9zeW1ib2xfd2FzbT1lPT4oX3RzX25vZGVfc3ltYm9sX3dhc209TW9kdWxlLl90c19ub2RlX3N5bWJvbF93YXNtPXdhc21FeHBvcnRzLnRzX25vZGVfc3ltYm9sX3dhc20pKGUpLF90c19ub2RlX2ZpZWxkX25hbWVfZm9yX2NoaWxkX3dhc209TW9kdWxlLl90c19ub2RlX2ZpZWxkX25hbWVfZm9yX2NoaWxkX3dhc209KGUsdCk9PihfdHNfbm9kZV9maWVsZF9uYW1lX2Zvcl9jaGlsZF93YXNtPU1vZHVsZS5fdHNfbm9kZV9maWVsZF9uYW1lX2Zvcl9jaGlsZF93YXNtPXdhc21FeHBvcnRzLnRzX25vZGVfZmllbGRfbmFtZV9mb3JfY2hpbGRfd2FzbSkoZSx0KSxfdHNfbm9kZV9jaGlsZHJlbl9ieV9maWVsZF9pZF93YXNtPU1vZHVsZS5fdHNfbm9kZV9jaGlsZHJlbl9ieV9maWVsZF9pZF93YXNtPShlLHQpPT4oX3RzX25vZGVfY2hpbGRyZW5fYnlfZmllbGRfaWRfd2FzbT1Nb2R1bGUuX3RzX25vZGVfY2hpbGRyZW5fYnlfZmllbGRfaWRfd2FzbT13YXNtRXhwb3J0cy50c19ub2RlX2NoaWxkcmVuX2J5X2ZpZWxkX2lkX3dhc20pKGUsdCksX3RzX25vZGVfZmlyc3RfY2hpbGRfZm9yX2J5dGVfd2FzbT1Nb2R1bGUuX3RzX25vZGVfZmlyc3RfY2hpbGRfZm9yX2J5dGVfd2FzbT1lPT4oX3RzX25vZGVfZmlyc3RfY2hpbGRfZm9yX2J5dGVfd2FzbT1Nb2R1bGUuX3RzX25vZGVfZmlyc3RfY2hpbGRfZm9yX2J5dGVfd2FzbT13YXNtRXhwb3J0cy50c19ub2RlX2ZpcnN0X2NoaWxkX2Zvcl9ieXRlX3dhc20pKGUpLF90c19ub2RlX2ZpcnN0X25hbWVkX2NoaWxkX2Zvcl9ieXRlX3dhc209TW9kdWxlLl90c19ub2RlX2ZpcnN0X25hbWVkX2NoaWxkX2Zvcl9ieXRlX3dhc209ZT0+KF90c19ub2RlX2ZpcnN0X25hbWVkX2NoaWxkX2Zvcl9ieXRlX3dhc209TW9kdWxlLl90c19ub2RlX2ZpcnN0X25hbWVkX2NoaWxkX2Zvcl9ieXRlX3dhc209d2FzbUV4cG9ydHMudHNfbm9kZV9maXJzdF9uYW1lZF9jaGlsZF9mb3JfYnl0ZV93YXNtKShlKSxfdHNfbm9kZV9ncmFtbWFyX3N5bWJvbF93YXNtPU1vZHVsZS5fdHNfbm9kZV9ncmFtbWFyX3N5bWJvbF93YXNtPWU9PihfdHNfbm9kZV9ncmFtbWFyX3N5bWJvbF93YXNtPU1vZHVsZS5fdHNfbm9kZV9ncmFtbWFyX3N5bWJvbF93YXNtPXdhc21FeHBvcnRzLnRzX25vZGVfZ3JhbW1hcl9zeW1ib2xfd2FzbSkoZSksX3RzX25vZGVfY2hpbGRfY291bnRfd2FzbT1Nb2R1bGUuX3RzX25vZGVfY2hpbGRfY291bnRfd2FzbT1lPT4oX3RzX25vZGVfY2hpbGRfY291bnRfd2FzbT1Nb2R1bGUuX3RzX25vZGVfY2hpbGRfY291bnRfd2FzbT13YXNtRXhwb3J0cy50c19ub2RlX2NoaWxkX2NvdW50X3dhc20pKGUpLF90c19ub2RlX25hbWVkX2NoaWxkX2NvdW50X3dhc209TW9kdWxlLl90c19ub2RlX25hbWVkX2NoaWxkX2NvdW50X3dhc209ZT0+KF90c19ub2RlX25hbWVkX2NoaWxkX2NvdW50X3dhc209TW9kdWxlLl90c19ub2RlX25hbWVkX2NoaWxkX2NvdW50X3dhc209d2FzbUV4cG9ydHMudHNfbm9kZV9uYW1lZF9jaGlsZF9jb3VudF93YXNtKShlKSxfdHNfbm9kZV9jaGlsZF93YXNtPU1vZHVsZS5fdHNfbm9kZV9jaGlsZF93YXNtPShlLHQpPT4oX3RzX25vZGVfY2hpbGRfd2FzbT1Nb2R1bGUuX3RzX25vZGVfY2hpbGRfd2FzbT13YXNtRXhwb3J0cy50c19ub2RlX2NoaWxkX3dhc20pKGUsdCksX3RzX25vZGVfbmFtZWRfY2hpbGRfd2FzbT1Nb2R1bGUuX3RzX25vZGVfbmFtZWRfY2hpbGRfd2FzbT0oZSx0KT0+KF90c19ub2RlX25hbWVkX2NoaWxkX3dhc209TW9kdWxlLl90c19ub2RlX25hbWVkX2NoaWxkX3dhc209d2FzbUV4cG9ydHMudHNfbm9kZV9uYW1lZF9jaGlsZF93YXNtKShlLHQpLF90c19ub2RlX2NoaWxkX2J5X2ZpZWxkX2lkX3dhc209TW9kdWxlLl90c19ub2RlX2NoaWxkX2J5X2ZpZWxkX2lkX3dhc209KGUsdCk9PihfdHNfbm9kZV9jaGlsZF9ieV9maWVsZF9pZF93YXNtPU1vZHVsZS5fdHNfbm9kZV9jaGlsZF9ieV9maWVsZF9pZF93YXNtPXdhc21FeHBvcnRzLnRzX25vZGVfY2hpbGRfYnlfZmllbGRfaWRfd2FzbSkoZSx0KSxfdHNfbm9kZV9uZXh0X3NpYmxpbmdfd2FzbT1Nb2R1bGUuX3RzX25vZGVfbmV4dF9zaWJsaW5nX3dhc209ZT0+KF90c19ub2RlX25leHRfc2libGluZ193YXNtPU1vZHVsZS5fdHNfbm9kZV9uZXh0X3NpYmxpbmdfd2FzbT13YXNtRXhwb3J0cy50c19ub2RlX25leHRfc2libGluZ193YXNtKShlKSxfdHNfbm9kZV9wcmV2X3NpYmxpbmdfd2FzbT1Nb2R1bGUuX3RzX25vZGVfcHJldl9zaWJsaW5nX3dhc209ZT0+KF90c19ub2RlX3ByZXZfc2libGluZ193YXNtPU1vZHVsZS5fdHNfbm9kZV9wcmV2X3NpYmxpbmdfd2FzbT13YXNtRXhwb3J0cy50c19ub2RlX3ByZXZfc2libGluZ193YXNtKShlKSxfdHNfbm9kZV9uZXh0X25hbWVkX3NpYmxpbmdfd2FzbT1Nb2R1bGUuX3RzX25vZGVfbmV4dF9uYW1lZF9zaWJsaW5nX3dhc209ZT0+KF90c19ub2RlX25leHRfbmFtZWRfc2libGluZ193YXNtPU1vZHVsZS5fdHNfbm9kZV9uZXh0X25hbWVkX3NpYmxpbmdfd2FzbT13YXNtRXhwb3J0cy50c19ub2RlX25leHRfbmFtZWRfc2libGluZ193YXNtKShlKSxfdHNfbm9kZV9wcmV2X25hbWVkX3NpYmxpbmdfd2FzbT1Nb2R1bGUuX3RzX25vZGVfcHJldl9uYW1lZF9zaWJsaW5nX3dhc209ZT0+KF90c19ub2RlX3ByZXZfbmFtZWRfc2libGluZ193YXNtPU1vZHVsZS5fdHNfbm9kZV9wcmV2X25hbWVkX3NpYmxpbmdfd2FzbT13YXNtRXhwb3J0cy50c19ub2RlX3ByZXZfbmFtZWRfc2libGluZ193YXNtKShlKSxfdHNfbm9kZV9kZXNjZW5kYW50X2NvdW50X3dhc209TW9kdWxlLl90c19ub2RlX2Rlc2NlbmRhbnRfY291bnRfd2FzbT1lPT4oX3RzX25vZGVfZGVzY2VuZGFudF9jb3VudF93YXNtPU1vZHVsZS5fdHNfbm9kZV9kZXNjZW5kYW50X2NvdW50X3dhc209d2FzbUV4cG9ydHMudHNfbm9kZV9kZXNjZW5kYW50X2NvdW50X3dhc20pKGUpLF90c19ub2RlX3BhcmVudF93YXNtPU1vZHVsZS5fdHNfbm9kZV9wYXJlbnRfd2FzbT1lPT4oX3RzX25vZGVfcGFyZW50X3dhc209TW9kdWxlLl90c19ub2RlX3BhcmVudF93YXNtPXdhc21FeHBvcnRzLnRzX25vZGVfcGFyZW50X3dhc20pKGUpLF90c19ub2RlX2Rlc2NlbmRhbnRfZm9yX2luZGV4X3dhc209TW9kdWxlLl90c19ub2RlX2Rlc2NlbmRhbnRfZm9yX2luZGV4X3dhc209ZT0+KF90c19ub2RlX2Rlc2NlbmRhbnRfZm9yX2luZGV4X3dhc209TW9kdWxlLl90c19ub2RlX2Rlc2NlbmRhbnRfZm9yX2luZGV4X3dhc209d2FzbUV4cG9ydHMudHNfbm9kZV9kZXNjZW5kYW50X2Zvcl9pbmRleF93YXNtKShlKSxfdHNfbm9kZV9uYW1lZF9kZXNjZW5kYW50X2Zvcl9pbmRleF93YXNtPU1vZHVsZS5fdHNfbm9kZV9uYW1lZF9kZXNjZW5kYW50X2Zvcl9pbmRleF93YXNtPWU9PihfdHNfbm9kZV9uYW1lZF9kZXNjZW5kYW50X2Zvcl9pbmRleF93YXNtPU1vZHVsZS5fdHNfbm9kZV9uYW1lZF9kZXNjZW5kYW50X2Zvcl9pbmRleF93YXNtPXdhc21FeHBvcnRzLnRzX25vZGVfbmFtZWRfZGVzY2VuZGFudF9mb3JfaW5kZXhfd2FzbSkoZSksX3RzX25vZGVfZGVzY2VuZGFudF9mb3JfcG9zaXRpb25fd2FzbT1Nb2R1bGUuX3RzX25vZGVfZGVzY2VuZGFudF9mb3JfcG9zaXRpb25fd2FzbT1lPT4oX3RzX25vZGVfZGVzY2VuZGFudF9mb3JfcG9zaXRpb25fd2FzbT1Nb2R1bGUuX3RzX25vZGVfZGVzY2VuZGFudF9mb3JfcG9zaXRpb25fd2FzbT13YXNtRXhwb3J0cy50c19ub2RlX2Rlc2NlbmRhbnRfZm9yX3Bvc2l0aW9uX3dhc20pKGUpLF90c19ub2RlX25hbWVkX2Rlc2NlbmRhbnRfZm9yX3Bvc2l0aW9uX3dhc209TW9kdWxlLl90c19ub2RlX25hbWVkX2Rlc2NlbmRhbnRfZm9yX3Bvc2l0aW9uX3dhc209ZT0+KF90c19ub2RlX25hbWVkX2Rlc2NlbmRhbnRfZm9yX3Bvc2l0aW9uX3dhc209TW9kdWxlLl90c19ub2RlX25hbWVkX2Rlc2NlbmRhbnRfZm9yX3Bvc2l0aW9uX3dhc209d2FzbUV4cG9ydHMudHNfbm9kZV9uYW1lZF9kZXNjZW5kYW50X2Zvcl9wb3NpdGlvbl93YXNtKShlKSxfdHNfbm9kZV9zdGFydF9wb2ludF93YXNtPU1vZHVsZS5fdHNfbm9kZV9zdGFydF9wb2ludF93YXNtPWU9PihfdHNfbm9kZV9zdGFydF9wb2ludF93YXNtPU1vZHVsZS5fdHNfbm9kZV9zdGFydF9wb2ludF93YXNtPXdhc21FeHBvcnRzLnRzX25vZGVfc3RhcnRfcG9pbnRfd2FzbSkoZSksX3RzX25vZGVfZW5kX3BvaW50X3dhc209TW9kdWxlLl90c19ub2RlX2VuZF9wb2ludF93YXNtPWU9PihfdHNfbm9kZV9lbmRfcG9pbnRfd2FzbT1Nb2R1bGUuX3RzX25vZGVfZW5kX3BvaW50X3dhc209d2FzbUV4cG9ydHMudHNfbm9kZV9lbmRfcG9pbnRfd2FzbSkoZSksX3RzX25vZGVfc3RhcnRfaW5kZXhfd2FzbT1Nb2R1bGUuX3RzX25vZGVfc3RhcnRfaW5kZXhfd2FzbT1lPT4oX3RzX25vZGVfc3RhcnRfaW5kZXhfd2FzbT1Nb2R1bGUuX3RzX25vZGVfc3RhcnRfaW5kZXhfd2FzbT13YXNtRXhwb3J0cy50c19ub2RlX3N0YXJ0X2luZGV4X3dhc20pKGUpLF90c19ub2RlX2VuZF9pbmRleF93YXNtPU1vZHVsZS5fdHNfbm9kZV9lbmRfaW5kZXhfd2FzbT1lPT4oX3RzX25vZGVfZW5kX2luZGV4X3dhc209TW9kdWxlLl90c19ub2RlX2VuZF9pbmRleF93YXNtPXdhc21FeHBvcnRzLnRzX25vZGVfZW5kX2luZGV4X3dhc20pKGUpLF90c19ub2RlX3RvX3N0cmluZ193YXNtPU1vZHVsZS5fdHNfbm9kZV90b19zdHJpbmdfd2FzbT1lPT4oX3RzX25vZGVfdG9fc3RyaW5nX3dhc209TW9kdWxlLl90c19ub2RlX3RvX3N0cmluZ193YXNtPXdhc21FeHBvcnRzLnRzX25vZGVfdG9fc3RyaW5nX3dhc20pKGUpLF90c19ub2RlX2NoaWxkcmVuX3dhc209TW9kdWxlLl90c19ub2RlX2NoaWxkcmVuX3dhc209ZT0+KF90c19ub2RlX2NoaWxkcmVuX3dhc209TW9kdWxlLl90c19ub2RlX2NoaWxkcmVuX3dhc209d2FzbUV4cG9ydHMudHNfbm9kZV9jaGlsZHJlbl93YXNtKShlKSxfdHNfbm9kZV9uYW1lZF9jaGlsZHJlbl93YXNtPU1vZHVsZS5fdHNfbm9kZV9uYW1lZF9jaGlsZHJlbl93YXNtPWU9PihfdHNfbm9kZV9uYW1lZF9jaGlsZHJlbl93YXNtPU1vZHVsZS5fdHNfbm9kZV9uYW1lZF9jaGlsZHJlbl93YXNtPXdhc21FeHBvcnRzLnRzX25vZGVfbmFtZWRfY2hpbGRyZW5fd2FzbSkoZSksX3RzX25vZGVfZGVzY2VuZGFudHNfb2ZfdHlwZV93YXNtPU1vZHVsZS5fdHNfbm9kZV9kZXNjZW5kYW50c19vZl90eXBlX3dhc209KGUsdCxfLHMscixhLG8pPT4oX3RzX25vZGVfZGVzY2VuZGFudHNfb2ZfdHlwZV93YXNtPU1vZHVsZS5fdHNfbm9kZV9kZXNjZW5kYW50c19vZl90eXBlX3dhc209d2FzbUV4cG9ydHMudHNfbm9kZV9kZXNjZW5kYW50c19vZl90eXBlX3dhc20pKGUsdCxfLHMscixhLG8pLF90c19ub2RlX2lzX25hbWVkX3dhc209TW9kdWxlLl90c19ub2RlX2lzX25hbWVkX3dhc209ZT0+KF90c19ub2RlX2lzX25hbWVkX3dhc209TW9kdWxlLl90c19ub2RlX2lzX25hbWVkX3dhc209d2FzbUV4cG9ydHMudHNfbm9kZV9pc19uYW1lZF93YXNtKShlKSxfdHNfbm9kZV9oYXNfY2hhbmdlc193YXNtPU1vZHVsZS5fdHNfbm9kZV9oYXNfY2hhbmdlc193YXNtPWU9PihfdHNfbm9kZV9oYXNfY2hhbmdlc193YXNtPU1vZHVsZS5fdHNfbm9kZV9oYXNfY2hhbmdlc193YXNtPXdhc21FeHBvcnRzLnRzX25vZGVfaGFzX2NoYW5nZXNfd2FzbSkoZSksX3RzX25vZGVfaGFzX2Vycm9yX3dhc209TW9kdWxlLl90c19ub2RlX2hhc19lcnJvcl93YXNtPWU9PihfdHNfbm9kZV9oYXNfZXJyb3Jfd2FzbT1Nb2R1bGUuX3RzX25vZGVfaGFzX2Vycm9yX3dhc209d2FzbUV4cG9ydHMudHNfbm9kZV9oYXNfZXJyb3Jfd2FzbSkoZSksX3RzX25vZGVfaXNfZXJyb3Jfd2FzbT1Nb2R1bGUuX3RzX25vZGVfaXNfZXJyb3Jfd2FzbT1lPT4oX3RzX25vZGVfaXNfZXJyb3Jfd2FzbT1Nb2R1bGUuX3RzX25vZGVfaXNfZXJyb3Jfd2FzbT13YXNtRXhwb3J0cy50c19ub2RlX2lzX2Vycm9yX3dhc20pKGUpLF90c19ub2RlX2lzX21pc3Npbmdfd2FzbT1Nb2R1bGUuX3RzX25vZGVfaXNfbWlzc2luZ193YXNtPWU9PihfdHNfbm9kZV9pc19taXNzaW5nX3dhc209TW9kdWxlLl90c19ub2RlX2lzX21pc3Npbmdfd2FzbT13YXNtRXhwb3J0cy50c19ub2RlX2lzX21pc3Npbmdfd2FzbSkoZSksX3RzX25vZGVfaXNfZXh0cmFfd2FzbT1Nb2R1bGUuX3RzX25vZGVfaXNfZXh0cmFfd2FzbT1lPT4oX3RzX25vZGVfaXNfZXh0cmFfd2FzbT1Nb2R1bGUuX3RzX25vZGVfaXNfZXh0cmFfd2FzbT13YXNtRXhwb3J0cy50c19ub2RlX2lzX2V4dHJhX3dhc20pKGUpLF90c19ub2RlX3BhcnNlX3N0YXRlX3dhc209TW9kdWxlLl90c19ub2RlX3BhcnNlX3N0YXRlX3dhc209ZT0+KF90c19ub2RlX3BhcnNlX3N0YXRlX3dhc209TW9kdWxlLl90c19ub2RlX3BhcnNlX3N0YXRlX3dhc209d2FzbUV4cG9ydHMudHNfbm9kZV9wYXJzZV9zdGF0ZV93YXNtKShlKSxfdHNfbm9kZV9uZXh0X3BhcnNlX3N0YXRlX3dhc209TW9kdWxlLl90c19ub2RlX25leHRfcGFyc2Vfc3RhdGVfd2FzbT1lPT4oX3RzX25vZGVfbmV4dF9wYXJzZV9zdGF0ZV93YXNtPU1vZHVsZS5fdHNfbm9kZV9uZXh0X3BhcnNlX3N0YXRlX3dhc209d2FzbUV4cG9ydHMudHNfbm9kZV9uZXh0X3BhcnNlX3N0YXRlX3dhc20pKGUpLF90c19xdWVyeV9tYXRjaGVzX3dhc209TW9kdWxlLl90c19xdWVyeV9tYXRjaGVzX3dhc209KGUsdCxfLHMscixhLG8sbixsLGQpPT4oX3RzX3F1ZXJ5X21hdGNoZXNfd2FzbT1Nb2R1bGUuX3RzX3F1ZXJ5X21hdGNoZXNfd2FzbT13YXNtRXhwb3J0cy50c19xdWVyeV9tYXRjaGVzX3dhc20pKGUsdCxfLHMscixhLG8sbixsLGQpLF90c19xdWVyeV9jYXB0dXJlc193YXNtPU1vZHVsZS5fdHNfcXVlcnlfY2FwdHVyZXNfd2FzbT0oZSx0LF8scyxyLGEsbyxuLGwsZCk9PihfdHNfcXVlcnlfY2FwdHVyZXNfd2FzbT1Nb2R1bGUuX3RzX3F1ZXJ5X2NhcHR1cmVzX3dhc209d2FzbUV4cG9ydHMudHNfcXVlcnlfY2FwdHVyZXNfd2FzbSkoZSx0LF8scyxyLGEsbyxuLGwsZCksX2lzd2FscGhhPU1vZHVsZS5faXN3YWxwaGE9ZT0+KF9pc3dhbHBoYT1Nb2R1bGUuX2lzd2FscGhhPXdhc21FeHBvcnRzLmlzd2FscGhhKShlKSxfaXN3Ymxhbms9TW9kdWxlLl9pc3dibGFuaz1lPT4oX2lzd2JsYW5rPU1vZHVsZS5faXN3Ymxhbms9d2FzbUV4cG9ydHMuaXN3YmxhbmspKGUpLF9pc3dkaWdpdD1Nb2R1bGUuX2lzd2RpZ2l0PWU9PihfaXN3ZGlnaXQ9TW9kdWxlLl9pc3dkaWdpdD13YXNtRXhwb3J0cy5pc3dkaWdpdCkoZSksX2lzd2xvd2VyPU1vZHVsZS5faXN3bG93ZXI9ZT0+KF9pc3dsb3dlcj1Nb2R1bGUuX2lzd2xvd2VyPXdhc21FeHBvcnRzLmlzd2xvd2VyKShlKSxfaXN3dXBwZXI9TW9kdWxlLl9pc3d1cHBlcj1lPT4oX2lzd3VwcGVyPU1vZHVsZS5faXN3dXBwZXI9d2FzbUV4cG9ydHMuaXN3dXBwZXIpKGUpLF9pc3d4ZGlnaXQ9TW9kdWxlLl9pc3d4ZGlnaXQ9ZT0+KF9pc3d4ZGlnaXQ9TW9kdWxlLl9pc3d4ZGlnaXQ9d2FzbUV4cG9ydHMuaXN3eGRpZ2l0KShlKSxfbWVtY2hyPU1vZHVsZS5fbWVtY2hyPShlLHQsXyk9PihfbWVtY2hyPU1vZHVsZS5fbWVtY2hyPXdhc21FeHBvcnRzLm1lbWNocikoZSx0LF8pLF9zdHJsZW49TW9kdWxlLl9zdHJsZW49ZT0+KF9zdHJsZW49TW9kdWxlLl9zdHJsZW49d2FzbUV4cG9ydHMuc3RybGVuKShlKSxfc3RyY21wPU1vZHVsZS5fc3RyY21wPShlLHQpPT4oX3N0cmNtcD1Nb2R1bGUuX3N0cmNtcD13YXNtRXhwb3J0cy5zdHJjbXApKGUsdCksX3N0cm5jYXQ9TW9kdWxlLl9zdHJuY2F0PShlLHQsXyk9Pihfc3RybmNhdD1Nb2R1bGUuX3N0cm5jYXQ9d2FzbUV4cG9ydHMuc3RybmNhdCkoZSx0LF8pLF9zdHJuY3B5PU1vZHVsZS5fc3RybmNweT0oZSx0LF8pPT4oX3N0cm5jcHk9TW9kdWxlLl9zdHJuY3B5PXdhc21FeHBvcnRzLnN0cm5jcHkpKGUsdCxfKSxfdG93bG93ZXI9TW9kdWxlLl90b3dsb3dlcj1lPT4oX3Rvd2xvd2VyPU1vZHVsZS5fdG93bG93ZXI9d2FzbUV4cG9ydHMudG93bG93ZXIpKGUpLF90b3d1cHBlcj1Nb2R1bGUuX3Rvd3VwcGVyPWU9PihfdG93dXBwZXI9TW9kdWxlLl90b3d1cHBlcj13YXNtRXhwb3J0cy50b3d1cHBlcikoZSksX3NldFRocmV3PShlLHQpPT4oX3NldFRocmV3PXdhc21FeHBvcnRzLnNldFRocmV3KShlLHQpLHN0YWNrU2F2ZT0oKT0+KHN0YWNrU2F2ZT13YXNtRXhwb3J0cy5zdGFja1NhdmUpKCksc3RhY2tSZXN0b3JlPWU9PihzdGFja1Jlc3RvcmU9d2FzbUV4cG9ydHMuc3RhY2tSZXN0b3JlKShlKSxzdGFja0FsbG9jPWU9PihzdGFja0FsbG9jPXdhc21FeHBvcnRzLnN0YWNrQWxsb2MpKGUpLGR5bkNhbGxfamlqaT1Nb2R1bGUuZHluQ2FsbF9qaWppPShlLHQsXyxzLHIpPT4oZHluQ2FsbF9qaWppPU1vZHVsZS5keW5DYWxsX2ppamk9d2FzbUV4cG9ydHMuZHluQ2FsbF9qaWppKShlLHQsXyxzLHIpLF9vcmlnJHRzX3BhcnNlcl90aW1lb3V0X21pY3Jvcz1Nb2R1bGUuX29yaWckdHNfcGFyc2VyX3RpbWVvdXRfbWljcm9zPWU9Pihfb3JpZyR0c19wYXJzZXJfdGltZW91dF9taWNyb3M9TW9kdWxlLl9vcmlnJHRzX3BhcnNlcl90aW1lb3V0X21pY3Jvcz13YXNtRXhwb3J0cy5vcmlnJHRzX3BhcnNlcl90aW1lb3V0X21pY3JvcykoZSksX29yaWckdHNfcGFyc2VyX3NldF90aW1lb3V0X21pY3Jvcz1Nb2R1bGUuX29yaWckdHNfcGFyc2VyX3NldF90aW1lb3V0X21pY3Jvcz0oZSx0KT0+KF9vcmlnJHRzX3BhcnNlcl9zZXRfdGltZW91dF9taWNyb3M9TW9kdWxlLl9vcmlnJHRzX3BhcnNlcl9zZXRfdGltZW91dF9taWNyb3M9d2FzbUV4cG9ydHMub3JpZyR0c19wYXJzZXJfc2V0X3RpbWVvdXRfbWljcm9zKShlLHQpLGNhbGxlZFJ1bjtmdW5jdGlvbiBjYWxsTWFpbihlPVtdKXt2YXIgdD1yZXNvbHZlR2xvYmFsU3ltYm9sKCJtYWluIikuc3ltO2lmKHQpe2UudW5zaGlmdCh0aGlzUHJvZ3JhbSk7dmFyIF89ZS5sZW5ndGgscz1zdGFja0FsbG9jKDQqKF8rMSkpLHI9cztlLmZvckVhY2goKGU9PntIRUFQVTMyW3I+PjJdPXN0cmluZ1RvVVRGOE9uU3RhY2soZSkscis9NH0pKSxIRUFQVTMyW3I+PjJdPTA7dHJ5e3ZhciBhPXQoXyxzKTtyZXR1cm4gZXhpdEpTKGEsITApLGF9Y2F0Y2goZSl7cmV0dXJuIGhhbmRsZUV4Y2VwdGlvbihlKX19fWZ1bmN0aW9uIHJ1bihlPWFyZ3VtZW50c18pe2Z1bmN0aW9uIHQoKXtjYWxsZWRSdW58fChjYWxsZWRSdW49ITAsTW9kdWxlLmNhbGxlZFJ1bj0hMCxBQk9SVHx8KGluaXRSdW50aW1lKCkscHJlTWFpbigpLE1vZHVsZS5vblJ1bnRpbWVJbml0aWFsaXplZCYmTW9kdWxlLm9uUnVudGltZUluaXRpYWxpemVkKCksc2hvdWxkUnVuTm93JiZjYWxsTWFpbihlKSxwb3N0UnVuKCkpKX1ydW5EZXBlbmRlbmNpZXM+MHx8KHByZVJ1bigpLHJ1bkRlcGVuZGVuY2llcz4wfHwoTW9kdWxlLnNldFN0YXR1cz8oTW9kdWxlLnNldFN0YXR1cygiUnVubmluZy4uLiIpLHNldFRpbWVvdXQoKGZ1bmN0aW9uKCl7c2V0VGltZW91dCgoZnVuY3Rpb24oKXtNb2R1bGUuc2V0U3RhdHVzKCIiKX0pLDEpLHQoKX0pLDEpKTp0KCkpKX1pZihNb2R1bGUuQXNjaWlUb1N0cmluZz1Bc2NpaVRvU3RyaW5nLE1vZHVsZS5zdHJpbmdUb1VURjE2PXN0cmluZ1RvVVRGMTYsZGVwZW5kZW5jaWVzRnVsZmlsbGVkPWZ1bmN0aW9uIGUoKXtjYWxsZWRSdW58fHJ1bigpLGNhbGxlZFJ1bnx8KGRlcGVuZGVuY2llc0Z1bGZpbGxlZD1lKX0sTW9kdWxlLnByZUluaXQpZm9yKCJmdW5jdGlvbiI9PXR5cGVvZiBNb2R1bGUucHJlSW5pdCYmKE1vZHVsZS5wcmVJbml0PVtNb2R1bGUucHJlSW5pdF0pO01vZHVsZS5wcmVJbml0Lmxlbmd0aD4wOylNb2R1bGUucHJlSW5pdC5wb3AoKSgpO3ZhciBzaG91bGRSdW5Ob3c9ITA7TW9kdWxlLm5vSW5pdGlhbFJ1biYmKHNob3VsZFJ1bk5vdz0hMSkscnVuKCk7Y29uc3QgQz1Nb2R1bGUsSU5URVJOQUw9e30sU0laRV9PRl9JTlQ9NCxTSVpFX09GX0NVUlNPUj00KlNJWkVfT0ZfSU5ULFNJWkVfT0ZfTk9ERT01KlNJWkVfT0ZfSU5ULFNJWkVfT0ZfUE9JTlQ9MipTSVpFX09GX0lOVCxTSVpFX09GX1JBTkdFPTIqU0laRV9PRl9JTlQrMipTSVpFX09GX1BPSU5ULFpFUk9fUE9JTlQ9e3JvdzowLGNvbHVtbjowfSxRVUVSWV9XT1JEX1JFR0VYPS9bXHctLl0qL2csUFJFRElDQVRFX1NURVBfVFlQRV9DQVBUVVJFPTEsUFJFRElDQVRFX1NURVBfVFlQRV9TVFJJTkc9MixMQU5HVUFHRV9GVU5DVElPTl9SRUdFWD0vXl8/dHJlZV9zaXR0ZXJfXHcrLztsZXQgVkVSU0lPTixNSU5fQ09NUEFUSUJMRV9WRVJTSU9OLFRSQU5TRkVSX0JVRkZFUixjdXJyZW50UGFyc2VDYWxsYmFjayxjdXJyZW50TG9nQ2FsbGJhY2s7Y2xhc3MgUGFyc2VySW1wbHtzdGF0aWMgaW5pdCgpe1RSQU5TRkVSX0JVRkZFUj1DLl90c19pbml0KCksVkVSU0lPTj1nZXRWYWx1ZShUUkFOU0ZFUl9CVUZGRVIsImkzMiIpLE1JTl9DT01QQVRJQkxFX1ZFUlNJT049Z2V0VmFsdWUoVFJBTlNGRVJfQlVGRkVSK1NJWkVfT0ZfSU5ULCJpMzIiKX1pbml0aWFsaXplKCl7Qy5fdHNfcGFyc2VyX25ld193YXNtKCksdGhpc1swXT1nZXRWYWx1ZShUUkFOU0ZFUl9CVUZGRVIsImkzMiIpLHRoaXNbMV09Z2V0VmFsdWUoVFJBTlNGRVJfQlVGRkVSK1NJWkVfT0ZfSU5ULCJpMzIiKX1kZWxldGUoKXtDLl90c19wYXJzZXJfZGVsZXRlKHRoaXNbMF0pLEMuX2ZyZWUodGhpc1sxXSksdGhpc1swXT0wLHRoaXNbMV09MH1zZXRMYW5ndWFnZShlKXtsZXQgdDtpZihlKXtpZihlLmNvbnN0cnVjdG9yIT09TGFuZ3VhZ2UpdGhyb3cgbmV3IEVycm9yKCJBcmd1bWVudCBtdXN0IGJlIGEgTGFuZ3VhZ2UiKTt7dD1lWzBdO2NvbnN0IF89Qy5fdHNfbGFuZ3VhZ2VfdmVyc2lvbih0KTtpZihfPE1JTl9DT01QQVRJQkxFX1ZFUlNJT058fFZFUlNJT048Xyl0aHJvdyBuZXcgRXJyb3IoYEluY29tcGF0aWJsZSBsYW5ndWFnZSB2ZXJzaW9uICR7X30uIENvbXBhdGliaWxpdHkgcmFuZ2UgJHtNSU5fQ09NUEFUSUJMRV9WRVJTSU9OfSB0aHJvdWdoICR7VkVSU0lPTn0uYCl9fWVsc2UgdD0wLGU9bnVsbDtyZXR1cm4gdGhpcy5sYW5ndWFnZT1lLEMuX3RzX3BhcnNlcl9zZXRfbGFuZ3VhZ2UodGhpc1swXSx0KSx0aGlzfWdldExhbmd1YWdlKCl7cmV0dXJuIHRoaXMubGFuZ3VhZ2V9cGFyc2UoZSx0LF8pe2lmKCJzdHJpbmciPT10eXBlb2YgZSljdXJyZW50UGFyc2VDYWxsYmFjaz0odCxfKT0+ZS5zbGljZSh0KTtlbHNle2lmKCJmdW5jdGlvbiIhPXR5cGVvZiBlKXRocm93IG5ldyBFcnJvcigiQXJndW1lbnQgbXVzdCBiZSBhIHN0cmluZyBvciBhIGZ1bmN0aW9uIik7Y3VycmVudFBhcnNlQ2FsbGJhY2s9ZX10aGlzLmxvZ0NhbGxiYWNrPyhjdXJyZW50TG9nQ2FsbGJhY2s9dGhpcy5sb2dDYWxsYmFjayxDLl90c19wYXJzZXJfZW5hYmxlX2xvZ2dlcl93YXNtKHRoaXNbMF0sMSkpOihjdXJyZW50TG9nQ2FsbGJhY2s9bnVsbCxDLl90c19wYXJzZXJfZW5hYmxlX2xvZ2dlcl93YXNtKHRoaXNbMF0sMCkpO2xldCBzPTAscj0wO2lmKF8/LmluY2x1ZGVkUmFuZ2VzKXtzPV8uaW5jbHVkZWRSYW5nZXMubGVuZ3RoLHI9Qy5fY2FsbG9jKHMsU0laRV9PRl9SQU5HRSk7bGV0IGU9cjtmb3IobGV0IHQ9MDt0PHM7dCsrKW1hcnNoYWxSYW5nZShlLF8uaW5jbHVkZWRSYW5nZXNbdF0pLGUrPVNJWkVfT0ZfUkFOR0V9Y29uc3QgYT1DLl90c19wYXJzZXJfcGFyc2Vfd2FzbSh0aGlzWzBdLHRoaXNbMV0sdD90WzBdOjAscixzKTtpZighYSl0aHJvdyBjdXJyZW50UGFyc2VDYWxsYmFjaz1udWxsLGN1cnJlbnRMb2dDYWxsYmFjaz1udWxsLG5ldyBFcnJvcigiUGFyc2luZyBmYWlsZWQiKTtjb25zdCBvPW5ldyBUcmVlKElOVEVSTkFMLGEsdGhpcy5sYW5ndWFnZSxjdXJyZW50UGFyc2VDYWxsYmFjayk7cmV0dXJuIGN1cnJlbnRQYXJzZUNhbGxiYWNrPW51bGwsY3VycmVudExvZ0NhbGxiYWNrPW51bGwsb31yZXNldCgpe0MuX3RzX3BhcnNlcl9yZXNldCh0aGlzWzBdKX1nZXRJbmNsdWRlZFJhbmdlcygpe0MuX3RzX3BhcnNlcl9pbmNsdWRlZF9yYW5nZXNfd2FzbSh0aGlzWzBdKTtjb25zdCBlPWdldFZhbHVlKFRSQU5TRkVSX0JVRkZFUiwiaTMyIiksdD1nZXRWYWx1ZShUUkFOU0ZFUl9CVUZGRVIrU0laRV9PRl9JTlQsImkzMiIpLF89bmV3IEFycmF5KGUpO2lmKGU+MCl7bGV0IHM9dDtmb3IobGV0IHQ9MDt0PGU7dCsrKV9bdF09dW5tYXJzaGFsUmFuZ2Uocykscys9U0laRV9PRl9SQU5HRTtDLl9mcmVlKHQpfXJldHVybiBffWdldFRpbWVvdXRNaWNyb3MoKXtyZXR1cm4gQy5fdHNfcGFyc2VyX3RpbWVvdXRfbWljcm9zKHRoaXNbMF0pfXNldFRpbWVvdXRNaWNyb3MoZSl7Qy5fdHNfcGFyc2VyX3NldF90aW1lb3V0X21pY3Jvcyh0aGlzWzBdLGUpfXNldExvZ2dlcihlKXtpZihlKXtpZigiZnVuY3Rpb24iIT10eXBlb2YgZSl0aHJvdyBuZXcgRXJyb3IoIkxvZ2dlciBjYWxsYmFjayBtdXN0IGJlIGEgZnVuY3Rpb24iKX1lbHNlIGU9bnVsbDtyZXR1cm4gdGhpcy5sb2dDYWxsYmFjaz1lLHRoaXN9Z2V0TG9nZ2VyKCl7cmV0dXJuIHRoaXMubG9nQ2FsbGJhY2t9fWNsYXNzIFRyZWV7Y29uc3RydWN0b3IoZSx0LF8scyl7YXNzZXJ0SW50ZXJuYWwoZSksdGhpc1swXT10LHRoaXMubGFuZ3VhZ2U9Xyx0aGlzLnRleHRDYWxsYmFjaz1zfWNvcHkoKXtjb25zdCBlPUMuX3RzX3RyZWVfY29weSh0aGlzWzBdKTtyZXR1cm4gbmV3IFRyZWUoSU5URVJOQUwsZSx0aGlzLmxhbmd1YWdlLHRoaXMudGV4dENhbGxiYWNrKX1kZWxldGUoKXtDLl90c190cmVlX2RlbGV0ZSh0aGlzWzBdKSx0aGlzWzBdPTB9ZWRpdChlKXttYXJzaGFsRWRpdChlKSxDLl90c190cmVlX2VkaXRfd2FzbSh0aGlzWzBdKX1nZXQgcm9vdE5vZGUoKXtyZXR1cm4gQy5fdHNfdHJlZV9yb290X25vZGVfd2FzbSh0aGlzWzBdKSx1bm1hcnNoYWxOb2RlKHRoaXMpfXJvb3ROb2RlV2l0aE9mZnNldChlLHQpe2NvbnN0IF89VFJBTlNGRVJfQlVGRkVSK1NJWkVfT0ZfTk9ERTtyZXR1cm4gc2V0VmFsdWUoXyxlLCJpMzIiKSxtYXJzaGFsUG9pbnQoXytTSVpFX09GX0lOVCx0KSxDLl90c190cmVlX3Jvb3Rfbm9kZV93aXRoX29mZnNldF93YXNtKHRoaXNbMF0pLHVubWFyc2hhbE5vZGUodGhpcyl9Z2V0TGFuZ3VhZ2UoKXtyZXR1cm4gdGhpcy5sYW5ndWFnZX13YWxrKCl7cmV0dXJuIHRoaXMucm9vdE5vZGUud2FsaygpfWdldENoYW5nZWRSYW5nZXMoZSl7aWYoZS5jb25zdHJ1Y3RvciE9PVRyZWUpdGhyb3cgbmV3IFR5cGVFcnJvcigiQXJndW1lbnQgbXVzdCBiZSBhIFRyZWUiKTtDLl90c190cmVlX2dldF9jaGFuZ2VkX3Jhbmdlc193YXNtKHRoaXNbMF0sZVswXSk7Y29uc3QgdD1nZXRWYWx1ZShUUkFOU0ZFUl9CVUZGRVIsImkzMiIpLF89Z2V0VmFsdWUoVFJBTlNGRVJfQlVGRkVSK1NJWkVfT0ZfSU5ULCJpMzIiKSxzPW5ldyBBcnJheSh0KTtpZih0PjApe2xldCBlPV87Zm9yKGxldCBfPTA7Xzx0O18rKylzW19dPXVubWFyc2hhbFJhbmdlKGUpLGUrPVNJWkVfT0ZfUkFOR0U7Qy5fZnJlZShfKX1yZXR1cm4gc31nZXRJbmNsdWRlZFJhbmdlcygpe0MuX3RzX3RyZWVfaW5jbHVkZWRfcmFuZ2VzX3dhc20odGhpc1swXSk7Y29uc3QgZT1nZXRWYWx1ZShUUkFOU0ZFUl9CVUZGRVIsImkzMiIpLHQ9Z2V0VmFsdWUoVFJBTlNGRVJfQlVGRkVSK1NJWkVfT0ZfSU5ULCJpMzIiKSxfPW5ldyBBcnJheShlKTtpZihlPjApe2xldCBzPXQ7Zm9yKGxldCB0PTA7dDxlO3QrKylfW3RdPXVubWFyc2hhbFJhbmdlKHMpLHMrPVNJWkVfT0ZfUkFOR0U7Qy5fZnJlZSh0KX1yZXR1cm4gX319Y2xhc3MgTm9kZXtjb25zdHJ1Y3RvcihlLHQpe2Fzc2VydEludGVybmFsKGUpLHRoaXMudHJlZT10fWdldCB0eXBlSWQoKXtyZXR1cm4gbWFyc2hhbE5vZGUodGhpcyksQy5fdHNfbm9kZV9zeW1ib2xfd2FzbSh0aGlzLnRyZWVbMF0pfWdldCBncmFtbWFySWQoKXtyZXR1cm4gbWFyc2hhbE5vZGUodGhpcyksQy5fdHNfbm9kZV9ncmFtbWFyX3N5bWJvbF93YXNtKHRoaXMudHJlZVswXSl9Z2V0IHR5cGUoKXtyZXR1cm4gdGhpcy50cmVlLmxhbmd1YWdlLnR5cGVzW3RoaXMudHlwZUlkXXx8IkVSUk9SIn1nZXQgZ3JhbW1hclR5cGUoKXtyZXR1cm4gdGhpcy50cmVlLmxhbmd1YWdlLnR5cGVzW3RoaXMuZ3JhbW1hcklkXXx8IkVSUk9SIn1nZXQgZW5kUG9zaXRpb24oKXtyZXR1cm4gbWFyc2hhbE5vZGUodGhpcyksQy5fdHNfbm9kZV9lbmRfcG9pbnRfd2FzbSh0aGlzLnRyZWVbMF0pLHVubWFyc2hhbFBvaW50KFRSQU5TRkVSX0JVRkZFUil9Z2V0IGVuZEluZGV4KCl7cmV0dXJuIG1hcnNoYWxOb2RlKHRoaXMpLEMuX3RzX25vZGVfZW5kX2luZGV4X3dhc20odGhpcy50cmVlWzBdKX1nZXQgdGV4dCgpe3JldHVybiBnZXRUZXh0KHRoaXMudHJlZSx0aGlzLnN0YXJ0SW5kZXgsdGhpcy5lbmRJbmRleCl9Z2V0IHBhcnNlU3RhdGUoKXtyZXR1cm4gbWFyc2hhbE5vZGUodGhpcyksQy5fdHNfbm9kZV9wYXJzZV9zdGF0ZV93YXNtKHRoaXMudHJlZVswXSl9Z2V0IG5leHRQYXJzZVN0YXRlKCl7cmV0dXJuIG1hcnNoYWxOb2RlKHRoaXMpLEMuX3RzX25vZGVfbmV4dF9wYXJzZV9zdGF0ZV93YXNtKHRoaXMudHJlZVswXSl9Z2V0IGlzTmFtZWQoKXtyZXR1cm4gbWFyc2hhbE5vZGUodGhpcyksMT09PUMuX3RzX25vZGVfaXNfbmFtZWRfd2FzbSh0aGlzLnRyZWVbMF0pfWdldCBoYXNFcnJvcigpe3JldHVybiBtYXJzaGFsTm9kZSh0aGlzKSwxPT09Qy5fdHNfbm9kZV9oYXNfZXJyb3Jfd2FzbSh0aGlzLnRyZWVbMF0pfWdldCBoYXNDaGFuZ2VzKCl7cmV0dXJuIG1hcnNoYWxOb2RlKHRoaXMpLDE9PT1DLl90c19ub2RlX2hhc19jaGFuZ2VzX3dhc20odGhpcy50cmVlWzBdKX1nZXQgaXNFcnJvcigpe3JldHVybiBtYXJzaGFsTm9kZSh0aGlzKSwxPT09Qy5fdHNfbm9kZV9pc19lcnJvcl93YXNtKHRoaXMudHJlZVswXSl9Z2V0IGlzTWlzc2luZygpe3JldHVybiBtYXJzaGFsTm9kZSh0aGlzKSwxPT09Qy5fdHNfbm9kZV9pc19taXNzaW5nX3dhc20odGhpcy50cmVlWzBdKX1nZXQgaXNFeHRyYSgpe3JldHVybiBtYXJzaGFsTm9kZSh0aGlzKSwxPT09Qy5fdHNfbm9kZV9pc19leHRyYV93YXNtKHRoaXMudHJlZVswXSl9ZXF1YWxzKGUpe3JldHVybiB0aGlzLmlkPT09ZS5pZH1jaGlsZChlKXtyZXR1cm4gbWFyc2hhbE5vZGUodGhpcyksQy5fdHNfbm9kZV9jaGlsZF93YXNtKHRoaXMudHJlZVswXSxlKSx1bm1hcnNoYWxOb2RlKHRoaXMudHJlZSl9bmFtZWRDaGlsZChlKXtyZXR1cm4gbWFyc2hhbE5vZGUodGhpcyksQy5fdHNfbm9kZV9uYW1lZF9jaGlsZF93YXNtKHRoaXMudHJlZVswXSxlKSx1bm1hcnNoYWxOb2RlKHRoaXMudHJlZSl9Y2hpbGRGb3JGaWVsZElkKGUpe3JldHVybiBtYXJzaGFsTm9kZSh0aGlzKSxDLl90c19ub2RlX2NoaWxkX2J5X2ZpZWxkX2lkX3dhc20odGhpcy50cmVlWzBdLGUpLHVubWFyc2hhbE5vZGUodGhpcy50cmVlKX1jaGlsZEZvckZpZWxkTmFtZShlKXtjb25zdCB0PXRoaXMudHJlZS5sYW5ndWFnZS5maWVsZHMuaW5kZXhPZihlKTtyZXR1cm4tMSE9PXQ/dGhpcy5jaGlsZEZvckZpZWxkSWQodCk6bnVsbH1maWVsZE5hbWVGb3JDaGlsZChlKXttYXJzaGFsTm9kZSh0aGlzKTtjb25zdCB0PUMuX3RzX25vZGVfZmllbGRfbmFtZV9mb3JfY2hpbGRfd2FzbSh0aGlzLnRyZWVbMF0sZSk7aWYoIXQpcmV0dXJuIG51bGw7cmV0dXJuIEFzY2lpVG9TdHJpbmcodCl9Y2hpbGRyZW5Gb3JGaWVsZE5hbWUoZSl7Y29uc3QgdD10aGlzLnRyZWUubGFuZ3VhZ2UuZmllbGRzLmluZGV4T2YoZSk7cmV0dXJuLTEhPT10JiYwIT09dD90aGlzLmNoaWxkcmVuRm9yRmllbGRJZCh0KTpbXX1jaGlsZHJlbkZvckZpZWxkSWQoZSl7bWFyc2hhbE5vZGUodGhpcyksQy5fdHNfbm9kZV9jaGlsZHJlbl9ieV9maWVsZF9pZF93YXNtKHRoaXMudHJlZVswXSxlKTtjb25zdCB0PWdldFZhbHVlKFRSQU5TRkVSX0JVRkZFUiwiaTMyIiksXz1nZXRWYWx1ZShUUkFOU0ZFUl9CVUZGRVIrU0laRV9PRl9JTlQsImkzMiIpLHM9bmV3IEFycmF5KHQpO2lmKHQ+MCl7bGV0IGU9Xztmb3IobGV0IF89MDtfPHQ7XysrKXNbX109dW5tYXJzaGFsTm9kZSh0aGlzLnRyZWUsZSksZSs9U0laRV9PRl9OT0RFO0MuX2ZyZWUoXyl9cmV0dXJuIHN9Zmlyc3RDaGlsZEZvckluZGV4KGUpe21hcnNoYWxOb2RlKHRoaXMpO3JldHVybiBzZXRWYWx1ZShUUkFOU0ZFUl9CVUZGRVIrU0laRV9PRl9OT0RFLGUsImkzMiIpLEMuX3RzX25vZGVfZmlyc3RfY2hpbGRfZm9yX2J5dGVfd2FzbSh0aGlzLnRyZWVbMF0pLHVubWFyc2hhbE5vZGUodGhpcy50cmVlKX1maXJzdE5hbWVkQ2hpbGRGb3JJbmRleChlKXttYXJzaGFsTm9kZSh0aGlzKTtyZXR1cm4gc2V0VmFsdWUoVFJBTlNGRVJfQlVGRkVSK1NJWkVfT0ZfTk9ERSxlLCJpMzIiKSxDLl90c19ub2RlX2ZpcnN0X25hbWVkX2NoaWxkX2Zvcl9ieXRlX3dhc20odGhpcy50cmVlWzBdKSx1bm1hcnNoYWxOb2RlKHRoaXMudHJlZSl9Z2V0IGNoaWxkQ291bnQoKXtyZXR1cm4gbWFyc2hhbE5vZGUodGhpcyksQy5fdHNfbm9kZV9jaGlsZF9jb3VudF93YXNtKHRoaXMudHJlZVswXSl9Z2V0IG5hbWVkQ2hpbGRDb3VudCgpe3JldHVybiBtYXJzaGFsTm9kZSh0aGlzKSxDLl90c19ub2RlX25hbWVkX2NoaWxkX2NvdW50X3dhc20odGhpcy50cmVlWzBdKX1nZXQgZmlyc3RDaGlsZCgpe3JldHVybiB0aGlzLmNoaWxkKDApfWdldCBmaXJzdE5hbWVkQ2hpbGQoKXtyZXR1cm4gdGhpcy5uYW1lZENoaWxkKDApfWdldCBsYXN0Q2hpbGQoKXtyZXR1cm4gdGhpcy5jaGlsZCh0aGlzLmNoaWxkQ291bnQtMSl9Z2V0IGxhc3ROYW1lZENoaWxkKCl7cmV0dXJuIHRoaXMubmFtZWRDaGlsZCh0aGlzLm5hbWVkQ2hpbGRDb3VudC0xKX1nZXQgY2hpbGRyZW4oKXtpZighdGhpcy5fY2hpbGRyZW4pe21hcnNoYWxOb2RlKHRoaXMpLEMuX3RzX25vZGVfY2hpbGRyZW5fd2FzbSh0aGlzLnRyZWVbMF0pO2NvbnN0IGU9Z2V0VmFsdWUoVFJBTlNGRVJfQlVGRkVSLCJpMzIiKSx0PWdldFZhbHVlKFRSQU5TRkVSX0JVRkZFUitTSVpFX09GX0lOVCwiaTMyIik7aWYodGhpcy5fY2hpbGRyZW49bmV3IEFycmF5KGUpLGU+MCl7bGV0IF89dDtmb3IobGV0IHQ9MDt0PGU7dCsrKXRoaXMuX2NoaWxkcmVuW3RdPXVubWFyc2hhbE5vZGUodGhpcy50cmVlLF8pLF8rPVNJWkVfT0ZfTk9ERTtDLl9mcmVlKHQpfX1yZXR1cm4gdGhpcy5fY2hpbGRyZW59Z2V0IG5hbWVkQ2hpbGRyZW4oKXtpZighdGhpcy5fbmFtZWRDaGlsZHJlbil7bWFyc2hhbE5vZGUodGhpcyksQy5fdHNfbm9kZV9uYW1lZF9jaGlsZHJlbl93YXNtKHRoaXMudHJlZVswXSk7Y29uc3QgZT1nZXRWYWx1ZShUUkFOU0ZFUl9CVUZGRVIsImkzMiIpLHQ9Z2V0VmFsdWUoVFJBTlNGRVJfQlVGRkVSK1NJWkVfT0ZfSU5ULCJpMzIiKTtpZih0aGlzLl9uYW1lZENoaWxkcmVuPW5ldyBBcnJheShlKSxlPjApe2xldCBfPXQ7Zm9yKGxldCB0PTA7dDxlO3QrKyl0aGlzLl9uYW1lZENoaWxkcmVuW3RdPXVubWFyc2hhbE5vZGUodGhpcy50cmVlLF8pLF8rPVNJWkVfT0ZfTk9ERTtDLl9mcmVlKHQpfX1yZXR1cm4gdGhpcy5fbmFtZWRDaGlsZHJlbn1kZXNjZW5kYW50c09mVHlwZShlLHQsXyl7QXJyYXkuaXNBcnJheShlKXx8KGU9W2VdKSx0fHwodD1aRVJPX1BPSU5UKSxffHwoXz1aRVJPX1BPSU5UKTtjb25zdCBzPVtdLHI9dGhpcy50cmVlLmxhbmd1YWdlLnR5cGVzO2ZvcihsZXQgdD0wLF89ci5sZW5ndGg7dDxfO3QrKyllLmluY2x1ZGVzKHJbdF0pJiZzLnB1c2godCk7Y29uc3QgYT1DLl9tYWxsb2MoU0laRV9PRl9JTlQqcy5sZW5ndGgpO2ZvcihsZXQgZT0wLHQ9cy5sZW5ndGg7ZTx0O2UrKylzZXRWYWx1ZShhK2UqU0laRV9PRl9JTlQsc1tlXSwiaTMyIik7bWFyc2hhbE5vZGUodGhpcyksQy5fdHNfbm9kZV9kZXNjZW5kYW50c19vZl90eXBlX3dhc20odGhpcy50cmVlWzBdLGEscy5sZW5ndGgsdC5yb3csdC5jb2x1bW4sXy5yb3csXy5jb2x1bW4pO2NvbnN0IG89Z2V0VmFsdWUoVFJBTlNGRVJfQlVGRkVSLCJpMzIiKSxuPWdldFZhbHVlKFRSQU5TRkVSX0JVRkZFUitTSVpFX09GX0lOVCwiaTMyIiksbD1uZXcgQXJyYXkobyk7aWYobz4wKXtsZXQgZT1uO2ZvcihsZXQgdD0wO3Q8bzt0KyspbFt0XT11bm1hcnNoYWxOb2RlKHRoaXMudHJlZSxlKSxlKz1TSVpFX09GX05PREV9cmV0dXJuIEMuX2ZyZWUobiksQy5fZnJlZShhKSxsfWdldCBuZXh0U2libGluZygpe3JldHVybiBtYXJzaGFsTm9kZSh0aGlzKSxDLl90c19ub2RlX25leHRfc2libGluZ193YXNtKHRoaXMudHJlZVswXSksdW5tYXJzaGFsTm9kZSh0aGlzLnRyZWUpfWdldCBwcmV2aW91c1NpYmxpbmcoKXtyZXR1cm4gbWFyc2hhbE5vZGUodGhpcyksQy5fdHNfbm9kZV9wcmV2X3NpYmxpbmdfd2FzbSh0aGlzLnRyZWVbMF0pLHVubWFyc2hhbE5vZGUodGhpcy50cmVlKX1nZXQgbmV4dE5hbWVkU2libGluZygpe3JldHVybiBtYXJzaGFsTm9kZSh0aGlzKSxDLl90c19ub2RlX25leHRfbmFtZWRfc2libGluZ193YXNtKHRoaXMudHJlZVswXSksdW5tYXJzaGFsTm9kZSh0aGlzLnRyZWUpfWdldCBwcmV2aW91c05hbWVkU2libGluZygpe3JldHVybiBtYXJzaGFsTm9kZSh0aGlzKSxDLl90c19ub2RlX3ByZXZfbmFtZWRfc2libGluZ193YXNtKHRoaXMudHJlZVswXSksdW5tYXJzaGFsTm9kZSh0aGlzLnRyZWUpfWdldCBkZXNjZW5kYW50Q291bnQoKXtyZXR1cm4gbWFyc2hhbE5vZGUodGhpcyksQy5fdHNfbm9kZV9kZXNjZW5kYW50X2NvdW50X3dhc20odGhpcy50cmVlWzBdKX1nZXQgcGFyZW50KCl7cmV0dXJuIG1hcnNoYWxOb2RlKHRoaXMpLEMuX3RzX25vZGVfcGFyZW50X3dhc20odGhpcy50cmVlWzBdKSx1bm1hcnNoYWxOb2RlKHRoaXMudHJlZSl9ZGVzY2VuZGFudEZvckluZGV4KGUsdD1lKXtpZigibnVtYmVyIiE9dHlwZW9mIGV8fCJudW1iZXIiIT10eXBlb2YgdCl0aHJvdyBuZXcgRXJyb3IoIkFyZ3VtZW50cyBtdXN0IGJlIG51bWJlcnMiKTttYXJzaGFsTm9kZSh0aGlzKTtjb25zdCBfPVRSQU5TRkVSX0JVRkZFUitTSVpFX09GX05PREU7cmV0dXJuIHNldFZhbHVlKF8sZSwiaTMyIiksc2V0VmFsdWUoXytTSVpFX09GX0lOVCx0LCJpMzIiKSxDLl90c19ub2RlX2Rlc2NlbmRhbnRfZm9yX2luZGV4X3dhc20odGhpcy50cmVlWzBdKSx1bm1hcnNoYWxOb2RlKHRoaXMudHJlZSl9bmFtZWREZXNjZW5kYW50Rm9ySW5kZXgoZSx0PWUpe2lmKCJudW1iZXIiIT10eXBlb2YgZXx8Im51bWJlciIhPXR5cGVvZiB0KXRocm93IG5ldyBFcnJvcigiQXJndW1lbnRzIG11c3QgYmUgbnVtYmVycyIpO21hcnNoYWxOb2RlKHRoaXMpO2NvbnN0IF89VFJBTlNGRVJfQlVGRkVSK1NJWkVfT0ZfTk9ERTtyZXR1cm4gc2V0VmFsdWUoXyxlLCJpMzIiKSxzZXRWYWx1ZShfK1NJWkVfT0ZfSU5ULHQsImkzMiIpLEMuX3RzX25vZGVfbmFtZWRfZGVzY2VuZGFudF9mb3JfaW5kZXhfd2FzbSh0aGlzLnRyZWVbMF0pLHVubWFyc2hhbE5vZGUodGhpcy50cmVlKX1kZXNjZW5kYW50Rm9yUG9zaXRpb24oZSx0PWUpe2lmKCFpc1BvaW50KGUpfHwhaXNQb2ludCh0KSl0aHJvdyBuZXcgRXJyb3IoIkFyZ3VtZW50cyBtdXN0IGJlIHtyb3csIGNvbHVtbn0gb2JqZWN0cyIpO21hcnNoYWxOb2RlKHRoaXMpO2NvbnN0IF89VFJBTlNGRVJfQlVGRkVSK1NJWkVfT0ZfTk9ERTtyZXR1cm4gbWFyc2hhbFBvaW50KF8sZSksbWFyc2hhbFBvaW50KF8rU0laRV9PRl9QT0lOVCx0KSxDLl90c19ub2RlX2Rlc2NlbmRhbnRfZm9yX3Bvc2l0aW9uX3dhc20odGhpcy50cmVlWzBdKSx1bm1hcnNoYWxOb2RlKHRoaXMudHJlZSl9bmFtZWREZXNjZW5kYW50Rm9yUG9zaXRpb24oZSx0PWUpe2lmKCFpc1BvaW50KGUpfHwhaXNQb2ludCh0KSl0aHJvdyBuZXcgRXJyb3IoIkFyZ3VtZW50cyBtdXN0IGJlIHtyb3csIGNvbHVtbn0gb2JqZWN0cyIpO21hcnNoYWxOb2RlKHRoaXMpO2NvbnN0IF89VFJBTlNGRVJfQlVGRkVSK1NJWkVfT0ZfTk9ERTtyZXR1cm4gbWFyc2hhbFBvaW50KF8sZSksbWFyc2hhbFBvaW50KF8rU0laRV9PRl9QT0lOVCx0KSxDLl90c19ub2RlX25hbWVkX2Rlc2NlbmRhbnRfZm9yX3Bvc2l0aW9uX3dhc20odGhpcy50cmVlWzBdKSx1bm1hcnNoYWxOb2RlKHRoaXMudHJlZSl9d2Fsaygpe3JldHVybiBtYXJzaGFsTm9kZSh0aGlzKSxDLl90c190cmVlX2N1cnNvcl9uZXdfd2FzbSh0aGlzLnRyZWVbMF0pLG5ldyBUcmVlQ3Vyc29yKElOVEVSTkFMLHRoaXMudHJlZSl9dG9TdHJpbmcoKXttYXJzaGFsTm9kZSh0aGlzKTtjb25zdCBlPUMuX3RzX25vZGVfdG9fc3RyaW5nX3dhc20odGhpcy50cmVlWzBdKSx0PUFzY2lpVG9TdHJpbmcoZSk7cmV0dXJuIEMuX2ZyZWUoZSksdH19Y2xhc3MgVHJlZUN1cnNvcntjb25zdHJ1Y3RvcihlLHQpe2Fzc2VydEludGVybmFsKGUpLHRoaXMudHJlZT10LHVubWFyc2hhbFRyZWVDdXJzb3IodGhpcyl9ZGVsZXRlKCl7bWFyc2hhbFRyZWVDdXJzb3IodGhpcyksQy5fdHNfdHJlZV9jdXJzb3JfZGVsZXRlX3dhc20odGhpcy50cmVlWzBdKSx0aGlzWzBdPXRoaXNbMV09dGhpc1syXT0wfXJlc2V0KGUpe21hcnNoYWxOb2RlKGUpLG1hcnNoYWxUcmVlQ3Vyc29yKHRoaXMsVFJBTlNGRVJfQlVGRkVSK1NJWkVfT0ZfTk9ERSksQy5fdHNfdHJlZV9jdXJzb3JfcmVzZXRfd2FzbSh0aGlzLnRyZWVbMF0pLHVubWFyc2hhbFRyZWVDdXJzb3IodGhpcyl9cmVzZXRUbyhlKXttYXJzaGFsVHJlZUN1cnNvcih0aGlzLFRSQU5TRkVSX0JVRkZFUiksbWFyc2hhbFRyZWVDdXJzb3IoZSxUUkFOU0ZFUl9CVUZGRVIrU0laRV9PRl9DVVJTT1IpLEMuX3RzX3RyZWVfY3Vyc29yX3Jlc2V0X3RvX3dhc20odGhpcy50cmVlWzBdLGUudHJlZVswXSksdW5tYXJzaGFsVHJlZUN1cnNvcih0aGlzKX1nZXQgbm9kZVR5cGUoKXtyZXR1cm4gdGhpcy50cmVlLmxhbmd1YWdlLnR5cGVzW3RoaXMubm9kZVR5cGVJZF18fCJFUlJPUiJ9Z2V0IG5vZGVUeXBlSWQoKXtyZXR1cm4gbWFyc2hhbFRyZWVDdXJzb3IodGhpcyksQy5fdHNfdHJlZV9jdXJzb3JfY3VycmVudF9ub2RlX3R5cGVfaWRfd2FzbSh0aGlzLnRyZWVbMF0pfWdldCBub2RlU3RhdGVJZCgpe3JldHVybiBtYXJzaGFsVHJlZUN1cnNvcih0aGlzKSxDLl90c190cmVlX2N1cnNvcl9jdXJyZW50X25vZGVfc3RhdGVfaWRfd2FzbSh0aGlzLnRyZWVbMF0pfWdldCBub2RlSWQoKXtyZXR1cm4gbWFyc2hhbFRyZWVDdXJzb3IodGhpcyksQy5fdHNfdHJlZV9jdXJzb3JfY3VycmVudF9ub2RlX2lkX3dhc20odGhpcy50cmVlWzBdKX1nZXQgbm9kZUlzTmFtZWQoKXtyZXR1cm4gbWFyc2hhbFRyZWVDdXJzb3IodGhpcyksMT09PUMuX3RzX3RyZWVfY3Vyc29yX2N1cnJlbnRfbm9kZV9pc19uYW1lZF93YXNtKHRoaXMudHJlZVswXSl9Z2V0IG5vZGVJc01pc3NpbmcoKXtyZXR1cm4gbWFyc2hhbFRyZWVDdXJzb3IodGhpcyksMT09PUMuX3RzX3RyZWVfY3Vyc29yX2N1cnJlbnRfbm9kZV9pc19taXNzaW5nX3dhc20odGhpcy50cmVlWzBdKX1nZXQgbm9kZVRleHQoKXttYXJzaGFsVHJlZUN1cnNvcih0aGlzKTtjb25zdCBlPUMuX3RzX3RyZWVfY3Vyc29yX3N0YXJ0X2luZGV4X3dhc20odGhpcy50cmVlWzBdKSx0PUMuX3RzX3RyZWVfY3Vyc29yX2VuZF9pbmRleF93YXNtKHRoaXMudHJlZVswXSk7cmV0dXJuIGdldFRleHQodGhpcy50cmVlLGUsdCl9Z2V0IHN0YXJ0UG9zaXRpb24oKXtyZXR1cm4gbWFyc2hhbFRyZWVDdXJzb3IodGhpcyksQy5fdHNfdHJlZV9jdXJzb3Jfc3RhcnRfcG9zaXRpb25fd2FzbSh0aGlzLnRyZWVbMF0pLHVubWFyc2hhbFBvaW50KFRSQU5TRkVSX0JVRkZFUil9Z2V0IGVuZFBvc2l0aW9uKCl7cmV0dXJuIG1hcnNoYWxUcmVlQ3Vyc29yKHRoaXMpLEMuX3RzX3RyZWVfY3Vyc29yX2VuZF9wb3NpdGlvbl93YXNtKHRoaXMudHJlZVswXSksdW5tYXJzaGFsUG9pbnQoVFJBTlNGRVJfQlVGRkVSKX1nZXQgc3RhcnRJbmRleCgpe3JldHVybiBtYXJzaGFsVHJlZUN1cnNvcih0aGlzKSxDLl90c190cmVlX2N1cnNvcl9zdGFydF9pbmRleF93YXNtKHRoaXMudHJlZVswXSl9Z2V0IGVuZEluZGV4KCl7cmV0dXJuIG1hcnNoYWxUcmVlQ3Vyc29yKHRoaXMpLEMuX3RzX3RyZWVfY3Vyc29yX2VuZF9pbmRleF93YXNtKHRoaXMudHJlZVswXSl9Z2V0IGN1cnJlbnROb2RlKCl7cmV0dXJuIG1hcnNoYWxUcmVlQ3Vyc29yKHRoaXMpLEMuX3RzX3RyZWVfY3Vyc29yX2N1cnJlbnRfbm9kZV93YXNtKHRoaXMudHJlZVswXSksdW5tYXJzaGFsTm9kZSh0aGlzLnRyZWUpfWdldCBjdXJyZW50RmllbGRJZCgpe3JldHVybiBtYXJzaGFsVHJlZUN1cnNvcih0aGlzKSxDLl90c190cmVlX2N1cnNvcl9jdXJyZW50X2ZpZWxkX2lkX3dhc20odGhpcy50cmVlWzBdKX1nZXQgY3VycmVudEZpZWxkTmFtZSgpe3JldHVybiB0aGlzLnRyZWUubGFuZ3VhZ2UuZmllbGRzW3RoaXMuY3VycmVudEZpZWxkSWRdfWdldCBjdXJyZW50RGVwdGgoKXtyZXR1cm4gbWFyc2hhbFRyZWVDdXJzb3IodGhpcyksQy5fdHNfdHJlZV9jdXJzb3JfY3VycmVudF9kZXB0aF93YXNtKHRoaXMudHJlZVswXSl9Z2V0IGN1cnJlbnREZXNjZW5kYW50SW5kZXgoKXtyZXR1cm4gbWFyc2hhbFRyZWVDdXJzb3IodGhpcyksQy5fdHNfdHJlZV9jdXJzb3JfY3VycmVudF9kZXNjZW5kYW50X2luZGV4X3dhc20odGhpcy50cmVlWzBdKX1nb3RvRmlyc3RDaGlsZCgpe21hcnNoYWxUcmVlQ3Vyc29yKHRoaXMpO2NvbnN0IGU9Qy5fdHNfdHJlZV9jdXJzb3JfZ290b19maXJzdF9jaGlsZF93YXNtKHRoaXMudHJlZVswXSk7cmV0dXJuIHVubWFyc2hhbFRyZWVDdXJzb3IodGhpcyksMT09PWV9Z290b0xhc3RDaGlsZCgpe21hcnNoYWxUcmVlQ3Vyc29yKHRoaXMpO2NvbnN0IGU9Qy5fdHNfdHJlZV9jdXJzb3JfZ290b19sYXN0X2NoaWxkX3dhc20odGhpcy50cmVlWzBdKTtyZXR1cm4gdW5tYXJzaGFsVHJlZUN1cnNvcih0aGlzKSwxPT09ZX1nb3RvRmlyc3RDaGlsZEZvckluZGV4KGUpe21hcnNoYWxUcmVlQ3Vyc29yKHRoaXMpLHNldFZhbHVlKFRSQU5TRkVSX0JVRkZFUitTSVpFX09GX0NVUlNPUixlLCJpMzIiKTtjb25zdCB0PUMuX3RzX3RyZWVfY3Vyc29yX2dvdG9fZmlyc3RfY2hpbGRfZm9yX2luZGV4X3dhc20odGhpcy50cmVlWzBdKTtyZXR1cm4gdW5tYXJzaGFsVHJlZUN1cnNvcih0aGlzKSwxPT09dH1nb3RvRmlyc3RDaGlsZEZvclBvc2l0aW9uKGUpe21hcnNoYWxUcmVlQ3Vyc29yKHRoaXMpLG1hcnNoYWxQb2ludChUUkFOU0ZFUl9CVUZGRVIrU0laRV9PRl9DVVJTT1IsZSk7Y29uc3QgdD1DLl90c190cmVlX2N1cnNvcl9nb3RvX2ZpcnN0X2NoaWxkX2Zvcl9wb3NpdGlvbl93YXNtKHRoaXMudHJlZVswXSk7cmV0dXJuIHVubWFyc2hhbFRyZWVDdXJzb3IodGhpcyksMT09PXR9Z290b05leHRTaWJsaW5nKCl7bWFyc2hhbFRyZWVDdXJzb3IodGhpcyk7Y29uc3QgZT1DLl90c190cmVlX2N1cnNvcl9nb3RvX25leHRfc2libGluZ193YXNtKHRoaXMudHJlZVswXSk7cmV0dXJuIHVubWFyc2hhbFRyZWVDdXJzb3IodGhpcyksMT09PWV9Z290b1ByZXZpb3VzU2libGluZygpe21hcnNoYWxUcmVlQ3Vyc29yKHRoaXMpO2NvbnN0IGU9Qy5fdHNfdHJlZV9jdXJzb3JfZ290b19wcmV2aW91c19zaWJsaW5nX3dhc20odGhpcy50cmVlWzBdKTtyZXR1cm4gdW5tYXJzaGFsVHJlZUN1cnNvcih0aGlzKSwxPT09ZX1nb3RvRGVzY2VuZGFudChlKXttYXJzaGFsVHJlZUN1cnNvcih0aGlzKSxDLl90c190cmVlX2N1cnNvcl9nb3RvX2Rlc2NlbmRhbnRfd2FzbSh0aGlzLnRyZWVbMF0sZSksdW5tYXJzaGFsVHJlZUN1cnNvcih0aGlzKX1nb3RvUGFyZW50KCl7bWFyc2hhbFRyZWVDdXJzb3IodGhpcyk7Y29uc3QgZT1DLl90c190cmVlX2N1cnNvcl9nb3RvX3BhcmVudF93YXNtKHRoaXMudHJlZVswXSk7cmV0dXJuIHVubWFyc2hhbFRyZWVDdXJzb3IodGhpcyksMT09PWV9fWNsYXNzIExhbmd1YWdle2NvbnN0cnVjdG9yKGUsdCl7YXNzZXJ0SW50ZXJuYWwoZSksdGhpc1swXT10LHRoaXMudHlwZXM9bmV3IEFycmF5KEMuX3RzX2xhbmd1YWdlX3N5bWJvbF9jb3VudCh0aGlzWzBdKSk7Zm9yKGxldCBlPTAsdD10aGlzLnR5cGVzLmxlbmd0aDtlPHQ7ZSsrKUMuX3RzX2xhbmd1YWdlX3N5bWJvbF90eXBlKHRoaXNbMF0sZSk8MiYmKHRoaXMudHlwZXNbZV09VVRGOFRvU3RyaW5nKEMuX3RzX2xhbmd1YWdlX3N5bWJvbF9uYW1lKHRoaXNbMF0sZSkpKTt0aGlzLmZpZWxkcz1uZXcgQXJyYXkoQy5fdHNfbGFuZ3VhZ2VfZmllbGRfY291bnQodGhpc1swXSkrMSk7Zm9yKGxldCBlPTAsdD10aGlzLmZpZWxkcy5sZW5ndGg7ZTx0O2UrKyl7Y29uc3QgdD1DLl90c19sYW5ndWFnZV9maWVsZF9uYW1lX2Zvcl9pZCh0aGlzWzBdLGUpO3RoaXMuZmllbGRzW2VdPTAhPT10P1VURjhUb1N0cmluZyh0KTpudWxsfX1nZXQgdmVyc2lvbigpe3JldHVybiBDLl90c19sYW5ndWFnZV92ZXJzaW9uKHRoaXNbMF0pfWdldCBmaWVsZENvdW50KCl7cmV0dXJuIHRoaXMuZmllbGRzLmxlbmd0aC0xfWdldCBzdGF0ZUNvdW50KCl7cmV0dXJuIEMuX3RzX2xhbmd1YWdlX3N0YXRlX2NvdW50KHRoaXNbMF0pfWZpZWxkSWRGb3JOYW1lKGUpe2NvbnN0IHQ9dGhpcy5maWVsZHMuaW5kZXhPZihlKTtyZXR1cm4tMSE9PXQ/dDpudWxsfWZpZWxkTmFtZUZvcklkKGUpe3JldHVybiB0aGlzLmZpZWxkc1tlXXx8bnVsbH1pZEZvck5vZGVUeXBlKGUsdCl7Y29uc3QgXz1sZW5ndGhCeXRlc1VURjgoZSkscz1DLl9tYWxsb2MoXysxKTtzdHJpbmdUb1VURjgoZSxzLF8rMSk7Y29uc3Qgcj1DLl90c19sYW5ndWFnZV9zeW1ib2xfZm9yX25hbWUodGhpc1swXSxzLF8sdCk7cmV0dXJuIEMuX2ZyZWUocykscnx8bnVsbH1nZXQgbm9kZVR5cGVDb3VudCgpe3JldHVybiBDLl90c19sYW5ndWFnZV9zeW1ib2xfY291bnQodGhpc1swXSl9bm9kZVR5cGVGb3JJZChlKXtjb25zdCB0PUMuX3RzX2xhbmd1YWdlX3N5bWJvbF9uYW1lKHRoaXNbMF0sZSk7cmV0dXJuIHQ/VVRGOFRvU3RyaW5nKHQpOm51bGx9bm9kZVR5cGVJc05hbWVkKGUpe3JldHVybiEhQy5fdHNfbGFuZ3VhZ2VfdHlwZV9pc19uYW1lZF93YXNtKHRoaXNbMF0sZSl9bm9kZVR5cGVJc1Zpc2libGUoZSl7cmV0dXJuISFDLl90c19sYW5ndWFnZV90eXBlX2lzX3Zpc2libGVfd2FzbSh0aGlzWzBdLGUpfW5leHRTdGF0ZShlLHQpe3JldHVybiBDLl90c19sYW5ndWFnZV9uZXh0X3N0YXRlKHRoaXNbMF0sZSx0KX1sb29rYWhlYWRJdGVyYXRvcihlKXtjb25zdCB0PUMuX3RzX2xvb2thaGVhZF9pdGVyYXRvcl9uZXcodGhpc1swXSxlKTtyZXR1cm4gdD9uZXcgTG9va2FoZWFkSXRlcmFibGUoSU5URVJOQUwsdCx0aGlzKTpudWxsfXF1ZXJ5KGUpe2NvbnN0IHQ9bGVuZ3RoQnl0ZXNVVEY4KGUpLF89Qy5fbWFsbG9jKHQrMSk7c3RyaW5nVG9VVEY4KGUsXyx0KzEpO2NvbnN0IHM9Qy5fdHNfcXVlcnlfbmV3KHRoaXNbMF0sXyx0LFRSQU5TRkVSX0JVRkZFUixUUkFOU0ZFUl9CVUZGRVIrU0laRV9PRl9JTlQpO2lmKCFzKXtjb25zdCB0PWdldFZhbHVlKFRSQU5TRkVSX0JVRkZFUitTSVpFX09GX0lOVCwiaTMyIikscz1nZXRWYWx1ZShUUkFOU0ZFUl9CVUZGRVIsImkzMiIpLHI9VVRGOFRvU3RyaW5nKF8scykubGVuZ3RoLGE9ZS5zdWJzdHIociwxMDApLnNwbGl0KCJcbiIpWzBdO2xldCBvLG49YS5tYXRjaChRVUVSWV9XT1JEX1JFR0VYKVswXTtzd2l0Y2godCl7Y2FzZSAyOm89bmV3IFJhbmdlRXJyb3IoYEJhZCBub2RlIG5hbWUgJyR7bn0nYCk7YnJlYWs7Y2FzZSAzOm89bmV3IFJhbmdlRXJyb3IoYEJhZCBmaWVsZCBuYW1lICcke259J2ApO2JyZWFrO2Nhc2UgNDpvPW5ldyBSYW5nZUVycm9yKGBCYWQgY2FwdHVyZSBuYW1lIEAke259YCk7YnJlYWs7Y2FzZSA1Om89bmV3IFR5cGVFcnJvcihgQmFkIHBhdHRlcm4gc3RydWN0dXJlIGF0IG9mZnNldCAke3J9OiAnJHthfScuLi5gKSxuPSIiO2JyZWFrO2RlZmF1bHQ6bz1uZXcgU3ludGF4RXJyb3IoYEJhZCBzeW50YXggYXQgb2Zmc2V0ICR7cn06ICcke2F9Jy4uLmApLG49IiJ9dGhyb3cgby5pbmRleD1yLG8ubGVuZ3RoPW4ubGVuZ3RoLEMuX2ZyZWUoXyksb31jb25zdCByPUMuX3RzX3F1ZXJ5X3N0cmluZ19jb3VudChzKSxhPUMuX3RzX3F1ZXJ5X2NhcHR1cmVfY291bnQocyksbz1DLl90c19xdWVyeV9wYXR0ZXJuX2NvdW50KHMpLG49bmV3IEFycmF5KGEpLGw9bmV3IEFycmF5KHIpO2ZvcihsZXQgZT0wO2U8YTtlKyspe2NvbnN0IHQ9Qy5fdHNfcXVlcnlfY2FwdHVyZV9uYW1lX2Zvcl9pZChzLGUsVFJBTlNGRVJfQlVGRkVSKSxfPWdldFZhbHVlKFRSQU5TRkVSX0JVRkZFUiwiaTMyIik7bltlXT1VVEY4VG9TdHJpbmcodCxfKX1mb3IobGV0IGU9MDtlPHI7ZSsrKXtjb25zdCB0PUMuX3RzX3F1ZXJ5X3N0cmluZ192YWx1ZV9mb3JfaWQocyxlLFRSQU5TRkVSX0JVRkZFUiksXz1nZXRWYWx1ZShUUkFOU0ZFUl9CVUZGRVIsImkzMiIpO2xbZV09VVRGOFRvU3RyaW5nKHQsXyl9Y29uc3QgZD1uZXcgQXJyYXkobyksdT1uZXcgQXJyYXkobyksbT1uZXcgQXJyYXkobyksYz1uZXcgQXJyYXkobyksdz1uZXcgQXJyYXkobyk7Zm9yKGxldCBlPTA7ZTxvO2UrKyl7Y29uc3QgdD1DLl90c19xdWVyeV9wcmVkaWNhdGVzX2Zvcl9wYXR0ZXJuKHMsZSxUUkFOU0ZFUl9CVUZGRVIpLF89Z2V0VmFsdWUoVFJBTlNGRVJfQlVGRkVSLCJpMzIiKTtjW2VdPVtdLHdbZV09W107Y29uc3Qgcj1bXTtsZXQgYT10O2ZvcihsZXQgdD0wO3Q8Xzt0Kyspe2NvbnN0IHQ9Z2V0VmFsdWUoYSwiaTMyIik7YSs9U0laRV9PRl9JTlQ7Y29uc3QgXz1nZXRWYWx1ZShhLCJpMzIiKTtpZihhKz1TSVpFX09GX0lOVCx0PT09UFJFRElDQVRFX1NURVBfVFlQRV9DQVBUVVJFKXIucHVzaCh7dHlwZToiY2FwdHVyZSIsbmFtZTpuW19dfSk7ZWxzZSBpZih0PT09UFJFRElDQVRFX1NURVBfVFlQRV9TVFJJTkcpci5wdXNoKHt0eXBlOiJzdHJpbmciLHZhbHVlOmxbX119KTtlbHNlIGlmKHIubGVuZ3RoPjApe2lmKCJzdHJpbmciIT09clswXS50eXBlKXRocm93IG5ldyBFcnJvcigiUHJlZGljYXRlcyBtdXN0IGJlZ2luIHdpdGggYSBsaXRlcmFsIHZhbHVlIik7Y29uc3QgdD1yWzBdLnZhbHVlO2xldCBfLHM9ITAsYT0hMDtzd2l0Y2godCl7Y2FzZSJhbnktbm90LWVxPyI6Y2FzZSJub3QtZXE/IjpzPSExO2Nhc2UiYW55LWVxPyI6Y2FzZSJlcT8iOmlmKDMhPT1yLmxlbmd0aCl0aHJvdyBuZXcgRXJyb3IoYFdyb25nIG51bWJlciBvZiBhcmd1bWVudHMgdG8gXGAjJHt0fVxgIHByZWRpY2F0ZS4gRXhwZWN0ZWQgMiwgZ290ICR7ci5sZW5ndGgtMX1gKTtpZigiY2FwdHVyZSIhPT1yWzFdLnR5cGUpdGhyb3cgbmV3IEVycm9yKGBGaXJzdCBhcmd1bWVudCBvZiBcYCMke3R9XGAgcHJlZGljYXRlIG11c3QgYmUgYSBjYXB0dXJlLiBHb3QgIiR7clsxXS52YWx1ZX0iYCk7aWYoYT0hdC5zdGFydHNXaXRoKCJhbnktIiksImNhcHR1cmUiPT09clsyXS50eXBlKXtjb25zdCB0PXJbMV0ubmFtZSxfPXJbMl0ubmFtZTt3W2VdLnB1c2goKGU9Pntjb25zdCByPVtdLG89W107Zm9yKGNvbnN0IHMgb2YgZSlzLm5hbWU9PT10JiZyLnB1c2gocy5ub2RlKSxzLm5hbWU9PT1fJiZvLnB1c2gocy5ub2RlKTtjb25zdCBuPShlLHQsXyk9Pl8/ZS50ZXh0PT09dC50ZXh0OmUudGV4dCE9PXQudGV4dDtyZXR1cm4gYT9yLmV2ZXJ5KChlPT5vLnNvbWUoKHQ9Pm4oZSx0LHMpKSkpKTpyLnNvbWUoKGU9Pm8uc29tZSgodD0+bihlLHQscykpKSkpfSkpfWVsc2V7Xz1yWzFdLm5hbWU7Y29uc3QgdD1yWzJdLnZhbHVlLG89ZT0+ZS50ZXh0PT09dCxuPWU9PmUudGV4dCE9PXQ7d1tlXS5wdXNoKChlPT57Y29uc3QgdD1bXTtmb3IoY29uc3QgcyBvZiBlKXMubmFtZT09PV8mJnQucHVzaChzLm5vZGUpO2NvbnN0IHI9cz9vOm47cmV0dXJuIGE/dC5ldmVyeShyKTp0LnNvbWUocil9KSl9YnJlYWs7Y2FzZSJhbnktbm90LW1hdGNoPyI6Y2FzZSJub3QtbWF0Y2g/IjpzPSExO2Nhc2UiYW55LW1hdGNoPyI6Y2FzZSJtYXRjaD8iOmlmKDMhPT1yLmxlbmd0aCl0aHJvdyBuZXcgRXJyb3IoYFdyb25nIG51bWJlciBvZiBhcmd1bWVudHMgdG8gXGAjJHt0fVxgIHByZWRpY2F0ZS4gRXhwZWN0ZWQgMiwgZ290ICR7ci5sZW5ndGgtMX0uYCk7aWYoImNhcHR1cmUiIT09clsxXS50eXBlKXRocm93IG5ldyBFcnJvcihgRmlyc3QgYXJndW1lbnQgb2YgXGAjJHt0fVxgIHByZWRpY2F0ZSBtdXN0IGJlIGEgY2FwdHVyZS4gR290ICIke3JbMV0udmFsdWV9Ii5gKTtpZigic3RyaW5nIiE9PXJbMl0udHlwZSl0aHJvdyBuZXcgRXJyb3IoYFNlY29uZCBhcmd1bWVudCBvZiBcYCMke3R9XGAgcHJlZGljYXRlIG11c3QgYmUgYSBzdHJpbmcuIEdvdCBAJHtyWzJdLnZhbHVlfS5gKTtfPXJbMV0ubmFtZTtjb25zdCBvPW5ldyBSZWdFeHAoclsyXS52YWx1ZSk7YT0hdC5zdGFydHNXaXRoKCJhbnktIiksd1tlXS5wdXNoKChlPT57Y29uc3QgdD1bXTtmb3IoY29uc3QgcyBvZiBlKXMubmFtZT09PV8mJnQucHVzaChzLm5vZGUudGV4dCk7Y29uc3Qgcj0oZSx0KT0+dD9vLnRlc3QoZSk6IW8udGVzdChlKTtyZXR1cm4gMD09PXQubGVuZ3RoPyFzOmE/dC5ldmVyeSgoZT0+cihlLHMpKSk6dC5zb21lKChlPT5yKGUscykpKX0pKTticmVhaztjYXNlInNldCEiOmlmKHIubGVuZ3RoPDJ8fHIubGVuZ3RoPjMpdGhyb3cgbmV3IEVycm9yKGBXcm9uZyBudW1iZXIgb2YgYXJndW1lbnRzIHRvIFxgI3NldCFcYCBwcmVkaWNhdGUuIEV4cGVjdGVkIDEgb3IgMi4gR290ICR7ci5sZW5ndGgtMX0uYCk7aWYoci5zb21lKChlPT4ic3RyaW5nIiE9PWUudHlwZSkpKXRocm93IG5ldyBFcnJvcignQXJndW1lbnRzIHRvIGAjc2V0IWAgcHJlZGljYXRlIG11c3QgYmUgYSBzdHJpbmdzLiIuJyk7ZFtlXXx8KGRbZV09e30pLGRbZV1bclsxXS52YWx1ZV09clsyXT9yWzJdLnZhbHVlOm51bGw7YnJlYWs7Y2FzZSJpcz8iOmNhc2UiaXMtbm90PyI6aWYoci5sZW5ndGg8Mnx8ci5sZW5ndGg+Myl0aHJvdyBuZXcgRXJyb3IoYFdyb25nIG51bWJlciBvZiBhcmd1bWVudHMgdG8gXGAjJHt0fVxgIHByZWRpY2F0ZS4gRXhwZWN0ZWQgMSBvciAyLiBHb3QgJHtyLmxlbmd0aC0xfS5gKTtpZihyLnNvbWUoKGU9PiJzdHJpbmciIT09ZS50eXBlKSkpdGhyb3cgbmV3IEVycm9yKGBBcmd1bWVudHMgdG8gXGAjJHt0fVxgIHByZWRpY2F0ZSBtdXN0IGJlIGEgc3RyaW5ncy4iLmApO2NvbnN0IG49ImlzPyI9PT10P3U6bTtuW2VdfHwobltlXT17fSksbltlXVtyWzFdLnZhbHVlXT1yWzJdP3JbMl0udmFsdWU6bnVsbDticmVhaztjYXNlIm5vdC1hbnktb2Y/IjpzPSExO2Nhc2UiYW55LW9mPyI6aWYoci5sZW5ndGg8Mil0aHJvdyBuZXcgRXJyb3IoYFdyb25nIG51bWJlciBvZiBhcmd1bWVudHMgdG8gXGAjJHt0fVxgIHByZWRpY2F0ZS4gRXhwZWN0ZWQgYXQgbGVhc3QgMS4gR290ICR7ci5sZW5ndGgtMX0uYCk7aWYoImNhcHR1cmUiIT09clsxXS50eXBlKXRocm93IG5ldyBFcnJvcihgRmlyc3QgYXJndW1lbnQgb2YgXGAjJHt0fVxgIHByZWRpY2F0ZSBtdXN0IGJlIGEgY2FwdHVyZS4gR290ICIke3JbMV0udmFsdWV9Ii5gKTtmb3IobGV0IGU9MjtlPHIubGVuZ3RoO2UrKylpZigic3RyaW5nIiE9PXJbZV0udHlwZSl0aHJvdyBuZXcgRXJyb3IoYEFyZ3VtZW50cyB0byBcYCMke3R9XGAgcHJlZGljYXRlIG11c3QgYmUgYSBzdHJpbmdzLiIuYCk7Xz1yWzFdLm5hbWU7Y29uc3QgbD1yLnNsaWNlKDIpLm1hcCgoZT0+ZS52YWx1ZSkpO3dbZV0ucHVzaCgoZT0+e2NvbnN0IHQ9W107Zm9yKGNvbnN0IHMgb2YgZSlzLm5hbWU9PT1fJiZ0LnB1c2gocy5ub2RlLnRleHQpO3JldHVybiAwPT09dC5sZW5ndGg/IXM6dC5ldmVyeSgoZT0+bC5pbmNsdWRlcyhlKSkpPT09c30pKTticmVhaztkZWZhdWx0OmNbZV0ucHVzaCh7b3BlcmF0b3I6dCxvcGVyYW5kczpyLnNsaWNlKDEpfSl9ci5sZW5ndGg9MH19T2JqZWN0LmZyZWV6ZShkW2VdKSxPYmplY3QuZnJlZXplKHVbZV0pLE9iamVjdC5mcmVlemUobVtlXSl9cmV0dXJuIEMuX2ZyZWUoXyksbmV3IFF1ZXJ5KElOVEVSTkFMLHMsbix3LGMsT2JqZWN0LmZyZWV6ZShkKSxPYmplY3QuZnJlZXplKHUpLE9iamVjdC5mcmVlemUobSkpfXN0YXRpYyBsb2FkKGUpe2xldCB0O2lmKGUgaW5zdGFuY2VvZiBVaW50OEFycmF5KXQ9UHJvbWlzZS5yZXNvbHZlKGUpO2Vsc2V7Y29uc3QgXz1lO2lmKCJ1bmRlZmluZWQiIT10eXBlb2YgcHJvY2VzcyYmcHJvY2Vzcy52ZXJzaW9ucyYmcHJvY2Vzcy52ZXJzaW9ucy5ub2RlKXtjb25zdCBlPXJlcXVpcmUoImZzIik7dD1Qcm9taXNlLnJlc29sdmUoZS5yZWFkRmlsZVN5bmMoXykpfWVsc2UgdD1mZXRjaChfKS50aGVuKChlPT5lLmFycmF5QnVmZmVyKCkudGhlbigodD0+e2lmKGUub2spcmV0dXJuIG5ldyBVaW50OEFycmF5KHQpO3tjb25zdCBfPW5ldyBUZXh0RGVjb2RlcigidXRmLTgiKS5kZWNvZGUodCk7dGhyb3cgbmV3IEVycm9yKGBMYW5ndWFnZS5sb2FkIGZhaWxlZCB3aXRoIHN0YXR1cyAke2Uuc3RhdHVzfS5cblxuJHtffWApfX0pKSkpfXJldHVybiB0LnRoZW4oKGU9PmxvYWRXZWJBc3NlbWJseU1vZHVsZShlLHtsb2FkQXN5bmM6ITB9KSkpLnRoZW4oKGU9Pntjb25zdCB0PU9iamVjdC5rZXlzKGUpLF89dC5maW5kKChlPT5MQU5HVUFHRV9GVU5DVElPTl9SRUdFWC50ZXN0KGUpJiYhZS5pbmNsdWRlcygiZXh0ZXJuYWxfc2Nhbm5lcl8iKSkpO198fGNvbnNvbGUubG9nKGBDb3VsZG4ndCBmaW5kIGxhbmd1YWdlIGZ1bmN0aW9uIGluIFdBU00gZmlsZS4gU3ltYm9sczpcbiR7SlNPTi5zdHJpbmdpZnkodCxudWxsLDIpfWApO2NvbnN0IHM9ZVtfXSgpO3JldHVybiBuZXcgTGFuZ3VhZ2UoSU5URVJOQUwscyl9KSl9fWNsYXNzIExvb2thaGVhZEl0ZXJhYmxle2NvbnN0cnVjdG9yKGUsdCxfKXthc3NlcnRJbnRlcm5hbChlKSx0aGlzWzBdPXQsdGhpcy5sYW5ndWFnZT1ffWdldCBjdXJyZW50VHlwZUlkKCl7cmV0dXJuIEMuX3RzX2xvb2thaGVhZF9pdGVyYXRvcl9jdXJyZW50X3N5bWJvbCh0aGlzWzBdKX1nZXQgY3VycmVudFR5cGUoKXtyZXR1cm4gdGhpcy5sYW5ndWFnZS50eXBlc1t0aGlzLmN1cnJlbnRUeXBlSWRdfHwiRVJST1IifWRlbGV0ZSgpe0MuX3RzX2xvb2thaGVhZF9pdGVyYXRvcl9kZWxldGUodGhpc1swXSksdGhpc1swXT0wfXJlc2V0U3RhdGUoZSl7cmV0dXJuIEMuX3RzX2xvb2thaGVhZF9pdGVyYXRvcl9yZXNldF9zdGF0ZSh0aGlzWzBdLGUpfXJlc2V0KGUsdCl7cmV0dXJuISFDLl90c19sb29rYWhlYWRfaXRlcmF0b3JfcmVzZXQodGhpc1swXSxlWzBdLHQpJiYodGhpcy5sYW5ndWFnZT1lLCEwKX1bU3ltYm9sLml0ZXJhdG9yXSgpe2NvbnN0IGU9dGhpcztyZXR1cm57bmV4dDooKT0+Qy5fdHNfbG9va2FoZWFkX2l0ZXJhdG9yX25leHQoZVswXSk/e2RvbmU6ITEsdmFsdWU6ZS5jdXJyZW50VHlwZX06e2RvbmU6ITAsdmFsdWU6IiJ9fX19Y2xhc3MgUXVlcnl7Y29uc3RydWN0b3IoZSx0LF8scyxyLGEsbyxuKXthc3NlcnRJbnRlcm5hbChlKSx0aGlzWzBdPXQsdGhpcy5jYXB0dXJlTmFtZXM9Xyx0aGlzLnRleHRQcmVkaWNhdGVzPXMsdGhpcy5wcmVkaWNhdGVzPXIsdGhpcy5zZXRQcm9wZXJ0aWVzPWEsdGhpcy5hc3NlcnRlZFByb3BlcnRpZXM9byx0aGlzLnJlZnV0ZWRQcm9wZXJ0aWVzPW4sdGhpcy5leGNlZWRlZE1hdGNoTGltaXQ9ITF9ZGVsZXRlKCl7Qy5fdHNfcXVlcnlfZGVsZXRlKHRoaXNbMF0pLHRoaXNbMF09MH1tYXRjaGVzKGUse3N0YXJ0UG9zaXRpb246dD1aRVJPX1BPSU5ULGVuZFBvc2l0aW9uOl89WkVST19QT0lOVCxzdGFydEluZGV4OnM9MCxlbmRJbmRleDpyPTAsbWF0Y2hMaW1pdDphPTQyOTQ5NjcyOTUsbWF4U3RhcnREZXB0aDpvPTQyOTQ5NjcyOTV9PXt9KXtpZigibnVtYmVyIiE9dHlwZW9mIGEpdGhyb3cgbmV3IEVycm9yKCJBcmd1bWVudHMgbXVzdCBiZSBudW1iZXJzIik7bWFyc2hhbE5vZGUoZSksQy5fdHNfcXVlcnlfbWF0Y2hlc193YXNtKHRoaXNbMF0sZS50cmVlWzBdLHQucm93LHQuY29sdW1uLF8ucm93LF8uY29sdW1uLHMscixhLG8pO2NvbnN0IG49Z2V0VmFsdWUoVFJBTlNGRVJfQlVGRkVSLCJpMzIiKSxsPWdldFZhbHVlKFRSQU5TRkVSX0JVRkZFUitTSVpFX09GX0lOVCwiaTMyIiksZD1nZXRWYWx1ZShUUkFOU0ZFUl9CVUZGRVIrMipTSVpFX09GX0lOVCwiaTMyIiksdT1uZXcgQXJyYXkobik7dGhpcy5leGNlZWRlZE1hdGNoTGltaXQ9Qm9vbGVhbihkKTtsZXQgbT0wLGM9bDtmb3IobGV0IHQ9MDt0PG47dCsrKXtjb25zdCB0PWdldFZhbHVlKGMsImkzMiIpO2MrPVNJWkVfT0ZfSU5UO2NvbnN0IF89Z2V0VmFsdWUoYywiaTMyIik7Yys9U0laRV9PRl9JTlQ7Y29uc3Qgcz1uZXcgQXJyYXkoXyk7aWYoYz11bm1hcnNoYWxDYXB0dXJlcyh0aGlzLGUudHJlZSxjLHMpLHRoaXMudGV4dFByZWRpY2F0ZXNbdF0uZXZlcnkoKGU9PmUocykpKSl7dVttXT17cGF0dGVybjp0LGNhcHR1cmVzOnN9O2NvbnN0IGU9dGhpcy5zZXRQcm9wZXJ0aWVzW3RdO2UmJih1W21dLnNldFByb3BlcnRpZXM9ZSk7Y29uc3QgXz10aGlzLmFzc2VydGVkUHJvcGVydGllc1t0XTtfJiYodVttXS5hc3NlcnRlZFByb3BlcnRpZXM9Xyk7Y29uc3Qgcj10aGlzLnJlZnV0ZWRQcm9wZXJ0aWVzW3RdO3ImJih1W21dLnJlZnV0ZWRQcm9wZXJ0aWVzPXIpLG0rK319cmV0dXJuIHUubGVuZ3RoPW0sQy5fZnJlZShsKSx1fWNhcHR1cmVzKGUse3N0YXJ0UG9zaXRpb246dD1aRVJPX1BPSU5ULGVuZFBvc2l0aW9uOl89WkVST19QT0lOVCxzdGFydEluZGV4OnM9MCxlbmRJbmRleDpyPTAsbWF0Y2hMaW1pdDphPTQyOTQ5NjcyOTUsbWF4U3RhcnREZXB0aDpvPTQyOTQ5NjcyOTV9PXt9KXtpZigibnVtYmVyIiE9dHlwZW9mIGEpdGhyb3cgbmV3IEVycm9yKCJBcmd1bWVudHMgbXVzdCBiZSBudW1iZXJzIik7bWFyc2hhbE5vZGUoZSksQy5fdHNfcXVlcnlfY2FwdHVyZXNfd2FzbSh0aGlzWzBdLGUudHJlZVswXSx0LnJvdyx0LmNvbHVtbixfLnJvdyxfLmNvbHVtbixzLHIsYSxvKTtjb25zdCBuPWdldFZhbHVlKFRSQU5TRkVSX0JVRkZFUiwiaTMyIiksbD1nZXRWYWx1ZShUUkFOU0ZFUl9CVUZGRVIrU0laRV9PRl9JTlQsImkzMiIpLGQ9Z2V0VmFsdWUoVFJBTlNGRVJfQlVGRkVSKzIqU0laRV9PRl9JTlQsImkzMiIpLHU9W107dGhpcy5leGNlZWRlZE1hdGNoTGltaXQ9Qm9vbGVhbihkKTtjb25zdCBtPVtdO2xldCBjPWw7Zm9yKGxldCB0PTA7dDxuO3QrKyl7Y29uc3QgdD1nZXRWYWx1ZShjLCJpMzIiKTtjKz1TSVpFX09GX0lOVDtjb25zdCBfPWdldFZhbHVlKGMsImkzMiIpO2MrPVNJWkVfT0ZfSU5UO2NvbnN0IHM9Z2V0VmFsdWUoYywiaTMyIik7aWYoYys9U0laRV9PRl9JTlQsbS5sZW5ndGg9XyxjPXVubWFyc2hhbENhcHR1cmVzKHRoaXMsZS50cmVlLGMsbSksdGhpcy50ZXh0UHJlZGljYXRlc1t0XS5ldmVyeSgoZT0+ZShtKSkpKXtjb25zdCBlPW1bc10sXz10aGlzLnNldFByb3BlcnRpZXNbdF07XyYmKGUuc2V0UHJvcGVydGllcz1fKTtjb25zdCByPXRoaXMuYXNzZXJ0ZWRQcm9wZXJ0aWVzW3RdO3ImJihlLmFzc2VydGVkUHJvcGVydGllcz1yKTtjb25zdCBhPXRoaXMucmVmdXRlZFByb3BlcnRpZXNbdF07YSYmKGUucmVmdXRlZFByb3BlcnRpZXM9YSksdS5wdXNoKGUpfX1yZXR1cm4gQy5fZnJlZShsKSx1fXByZWRpY2F0ZXNGb3JQYXR0ZXJuKGUpe3JldHVybiB0aGlzLnByZWRpY2F0ZXNbZV19ZGlzYWJsZUNhcHR1cmUoZSl7Y29uc3QgdD1sZW5ndGhCeXRlc1VURjgoZSksXz1DLl9tYWxsb2ModCsxKTtzdHJpbmdUb1VURjgoZSxfLHQrMSksQy5fdHNfcXVlcnlfZGlzYWJsZV9jYXB0dXJlKHRoaXNbMF0sXyx0KSxDLl9mcmVlKF8pfWRpZEV4Y2VlZE1hdGNoTGltaXQoKXtyZXR1cm4gdGhpcy5leGNlZWRlZE1hdGNoTGltaXR9fWZ1bmN0aW9uIGdldFRleHQoZSx0LF8pe2NvbnN0IHM9Xy10O2xldCByPWUudGV4dENhbGxiYWNrKHQsbnVsbCxfKTtmb3IodCs9ci5sZW5ndGg7dDxfOyl7Y29uc3Qgcz1lLnRleHRDYWxsYmFjayh0LG51bGwsXyk7aWYoIShzJiZzLmxlbmd0aD4wKSlicmVhazt0Kz1zLmxlbmd0aCxyKz1zfXJldHVybiB0Pl8mJihyPXIuc2xpY2UoMCxzKSkscn1mdW5jdGlvbiB1bm1hcnNoYWxDYXB0dXJlcyhlLHQsXyxzKXtmb3IobGV0IHI9MCxhPXMubGVuZ3RoO3I8YTtyKyspe2NvbnN0IGE9Z2V0VmFsdWUoXywiaTMyIiksbz11bm1hcnNoYWxOb2RlKHQsXys9U0laRV9PRl9JTlQpO18rPVNJWkVfT0ZfTk9ERSxzW3JdPXtuYW1lOmUuY2FwdHVyZU5hbWVzW2FdLG5vZGU6b319cmV0dXJuIF99ZnVuY3Rpb24gYXNzZXJ0SW50ZXJuYWwoZSl7aWYoZSE9PUlOVEVSTkFMKXRocm93IG5ldyBFcnJvcigiSWxsZWdhbCBjb25zdHJ1Y3RvciIpfWZ1bmN0aW9uIGlzUG9pbnQoZSl7cmV0dXJuIGUmJiJudW1iZXIiPT10eXBlb2YgZS5yb3cmJiJudW1iZXIiPT10eXBlb2YgZS5jb2x1bW59ZnVuY3Rpb24gbWFyc2hhbE5vZGUoZSl7bGV0IHQ9VFJBTlNGRVJfQlVGRkVSO3NldFZhbHVlKHQsZS5pZCwiaTMyIiksdCs9U0laRV9PRl9JTlQsc2V0VmFsdWUodCxlLnN0YXJ0SW5kZXgsImkzMiIpLHQrPVNJWkVfT0ZfSU5ULHNldFZhbHVlKHQsZS5zdGFydFBvc2l0aW9uLnJvdywiaTMyIiksdCs9U0laRV9PRl9JTlQsc2V0VmFsdWUodCxlLnN0YXJ0UG9zaXRpb24uY29sdW1uLCJpMzIiKSx0Kz1TSVpFX09GX0lOVCxzZXRWYWx1ZSh0LGVbMF0sImkzMiIpfWZ1bmN0aW9uIHVubWFyc2hhbE5vZGUoZSx0PVRSQU5TRkVSX0JVRkZFUil7Y29uc3QgXz1nZXRWYWx1ZSh0LCJpMzIiKTtpZigwPT09XylyZXR1cm4gbnVsbDtjb25zdCBzPWdldFZhbHVlKHQrPVNJWkVfT0ZfSU5ULCJpMzIiKSxyPWdldFZhbHVlKHQrPVNJWkVfT0ZfSU5ULCJpMzIiKSxhPWdldFZhbHVlKHQrPVNJWkVfT0ZfSU5ULCJpMzIiKSxvPWdldFZhbHVlKHQrPVNJWkVfT0ZfSU5ULCJpMzIiKSxuPW5ldyBOb2RlKElOVEVSTkFMLGUpO3JldHVybiBuLmlkPV8sbi5zdGFydEluZGV4PXMsbi5zdGFydFBvc2l0aW9uPXtyb3c6cixjb2x1bW46YX0sblswXT1vLG59ZnVuY3Rpb24gbWFyc2hhbFRyZWVDdXJzb3IoZSx0PVRSQU5TRkVSX0JVRkZFUil7c2V0VmFsdWUodCswKlNJWkVfT0ZfSU5ULGVbMF0sImkzMiIpLHNldFZhbHVlKHQrMSpTSVpFX09GX0lOVCxlWzFdLCJpMzIiKSxzZXRWYWx1ZSh0KzIqU0laRV9PRl9JTlQsZVsyXSwiaTMyIiksc2V0VmFsdWUodCszKlNJWkVfT0ZfSU5ULGVbM10sImkzMiIpfWZ1bmN0aW9uIHVubWFyc2hhbFRyZWVDdXJzb3IoZSl7ZVswXT1nZXRWYWx1ZShUUkFOU0ZFUl9CVUZGRVIrMCpTSVpFX09GX0lOVCwiaTMyIiksZVsxXT1nZXRWYWx1ZShUUkFOU0ZFUl9CVUZGRVIrMSpTSVpFX09GX0lOVCwiaTMyIiksZVsyXT1nZXRWYWx1ZShUUkFOU0ZFUl9CVUZGRVIrMipTSVpFX09GX0lOVCwiaTMyIiksZVszXT1nZXRWYWx1ZShUUkFOU0ZFUl9CVUZGRVIrMypTSVpFX09GX0lOVCwiaTMyIil9ZnVuY3Rpb24gbWFyc2hhbFBvaW50KGUsdCl7c2V0VmFsdWUoZSx0LnJvdywiaTMyIiksc2V0VmFsdWUoZStTSVpFX09GX0lOVCx0LmNvbHVtbiwiaTMyIil9ZnVuY3Rpb24gdW5tYXJzaGFsUG9pbnQoZSl7cmV0dXJue3JvdzpnZXRWYWx1ZShlLCJpMzIiKT4+PjAsY29sdW1uOmdldFZhbHVlKGUrU0laRV9PRl9JTlQsImkzMiIpPj4+MH19ZnVuY3Rpb24gbWFyc2hhbFJhbmdlKGUsdCl7bWFyc2hhbFBvaW50KGUsdC5zdGFydFBvc2l0aW9uKSxtYXJzaGFsUG9pbnQoZSs9U0laRV9PRl9QT0lOVCx0LmVuZFBvc2l0aW9uKSxzZXRWYWx1ZShlKz1TSVpFX09GX1BPSU5ULHQuc3RhcnRJbmRleCwiaTMyIiksc2V0VmFsdWUoZSs9U0laRV9PRl9JTlQsdC5lbmRJbmRleCwiaTMyIiksZSs9U0laRV9PRl9JTlR9ZnVuY3Rpb24gdW5tYXJzaGFsUmFuZ2UoZSl7Y29uc3QgdD17fTtyZXR1cm4gdC5zdGFydFBvc2l0aW9uPXVubWFyc2hhbFBvaW50KGUpLGUrPVNJWkVfT0ZfUE9JTlQsdC5lbmRQb3NpdGlvbj11bm1hcnNoYWxQb2ludChlKSxlKz1TSVpFX09GX1BPSU5ULHQuc3RhcnRJbmRleD1nZXRWYWx1ZShlLCJpMzIiKT4+PjAsZSs9U0laRV9PRl9JTlQsdC5lbmRJbmRleD1nZXRWYWx1ZShlLCJpMzIiKT4+PjAsdH1mdW5jdGlvbiBtYXJzaGFsRWRpdChlKXtsZXQgdD1UUkFOU0ZFUl9CVUZGRVI7bWFyc2hhbFBvaW50KHQsZS5zdGFydFBvc2l0aW9uKSx0Kz1TSVpFX09GX1BPSU5ULG1hcnNoYWxQb2ludCh0LGUub2xkRW5kUG9zaXRpb24pLHQrPVNJWkVfT0ZfUE9JTlQsbWFyc2hhbFBvaW50KHQsZS5uZXdFbmRQb3NpdGlvbiksdCs9U0laRV9PRl9QT0lOVCxzZXRWYWx1ZSh0LGUuc3RhcnRJbmRleCwiaTMyIiksdCs9U0laRV9PRl9JTlQsc2V0VmFsdWUodCxlLm9sZEVuZEluZGV4LCJpMzIiKSx0Kz1TSVpFX09GX0lOVCxzZXRWYWx1ZSh0LGUubmV3RW5kSW5kZXgsImkzMiIpLHQrPVNJWkVfT0ZfSU5UfWZvcihjb25zdCBlIG9mIE9iamVjdC5nZXRPd25Qcm9wZXJ0eU5hbWVzKFBhcnNlckltcGwucHJvdG90eXBlKSlPYmplY3QuZGVmaW5lUHJvcGVydHkoUGFyc2VyLnByb3RvdHlwZSxlLHt2YWx1ZTpQYXJzZXJJbXBsLnByb3RvdHlwZVtlXSxlbnVtZXJhYmxlOiExLHdyaXRhYmxlOiExfSk7UGFyc2VyLkxhbmd1YWdlPUxhbmd1YWdlLE1vZHVsZS5vblJ1bnRpbWVJbml0aWFsaXplZD0oKT0+e1BhcnNlckltcGwuaW5pdCgpLHJlc29sdmVJbml0UHJvbWlzZSgpfX0pKSl9fXJldHVybiBQYXJzZXJ9KCk7Im9iamVjdCI9PXR5cGVvZiBleHBvcnRzJiYobW9kdWxlLmV4cG9ydHM9VHJlZVNpdHRlcik7Cg==';
const TREE_SITTER_WASM_B64 = 'AGFzbQEAAAAAEAhkeWxpbmsuMAEFkFoEGgABswEZYAF/AX9gAn9/AX9gAX8AYAN/f38AYAN/f38Bf2ACf38AYAR/f39/AX9gBX9/f39/AGAFf39/f38Bf2AAAGAEf39/fwBgAAF/YAh/f39/f39/fwF/YAd/f39/f39/AGAGf3x/f39/AX9gA39+fwF+YAp/f39/f39/f39/AGAGf39/f39/AGACfn8Bf2AHf39/f39/fwF/YAJ8fwF8YAR/f39/AX5gAAF8YAJ/fgBgAX8BfgK1AxADZW52BWFib3J0AAkWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQhmZF93cml0ZQAGFndhc2lfc25hcHNob3RfcHJldmlldzEHZmRfc2VlawAIA2VudhZlbXNjcmlwdGVuX3Jlc2l6ZV9oZWFwAAADZW52EmVtc2NyaXB0ZW5fZ2V0X25vdwAWA2VudiBfZW1zY3JpcHRlbl9nZXRfbm93X2lzX21vbm90b25pYwALA2VudhRlbXNjcmlwdGVuX21lbWNweV9qcwADFndhc2lfc25hcHNob3RfcHJldmlldzEIZmRfY2xvc2UAAANlbnYadHJlZV9zaXR0ZXJfcGFyc2VfY2FsbGJhY2sABwNlbnYYdHJlZV9zaXR0ZXJfbG9nX2NhbGxiYWNrAAUDZW52D19fc3RhY2tfcG9pbnRlcgN/AQNlbnYNX19tZW1vcnlfYmFzZQN/AANlbnYMX190YWJsZV9iYXNlA38AB0dPVC5tZW0LX19oZWFwX2Jhc2UDfwEDZW52Bm1lbW9yeQIBgASAgAIDZW52GV9faW5kaXJlY3RfZnVuY3Rpb25fdGFibGUBcAAaA4YChAIFBgUEBAUEAAIDBwUFBQQABQIRAwAEAQgHAwMDAAASBQMCAgEGAAAEAQwBAgQEBQYDCgcEAgEDCgAABQIFAAEDAQAIBQEBAwsBAgIDAgwDAQQHDQcKAwMBAAAFAQEKABMUBAAAAAQFAgQEBAQAFQAFBQQKAwQEBAAAAAAIARcYAQIBAQQEAAUCAAAIAwAFAQAEAAQAAAAAAgsAAAAABAUOAAQBBA8AEBAAAAIJAAAAAAAADQICAAEAAAICAgICAgIAAgICAgUFBQAAAAECAgUBAAIAAAAAAAICAAAAAAAABQAAAAAAAAUCAgIFAgICAgEBAgYIAwUJCwIAAAQBAAEBAQAJCQY+CX8BQQALfwFB2NIAC38BQdDSAAt/AUHc0gALfwFB1NIAC38BQfDTAAt/AUGA1AALfwFBiNoAC38BQYzaAAsH/R2NARFfX3dhc21fY2FsbF9jdG9ycwCNAhhfX3dhc21fYXBwbHlfZGF0YV9yZWxvY3MAjAIGbWFsbG9jACYGY2FsbG9jAC0HcmVhbGxvYwBlBGZyZWUANRh0c19sYW5ndWFnZV9zeW1ib2xfY291bnQAgQEXdHNfbGFuZ3VhZ2Vfc3RhdGVfY291bnQAiwITdHNfbGFuZ3VhZ2VfdmVyc2lvbgCHAhd0c19sYW5ndWFnZV9maWVsZF9jb3VudACEAhZ0c19sYW5ndWFnZV9uZXh0X3N0YXRlADYXdHNfbGFuZ3VhZ2Vfc3ltYm9sX25hbWUAIBt0c19sYW5ndWFnZV9zeW1ib2xfZm9yX25hbWUALgdzdHJuY21wAB8XdHNfbGFuZ3VhZ2Vfc3ltYm9sX3R5cGUASB10c19sYW5ndWFnZV9maWVsZF9uYW1lX2Zvcl9pZADVARl0c19sb29rYWhlYWRfaXRlcmF0b3JfbmV3AMABHHRzX2xvb2thaGVhZF9pdGVyYXRvcl9kZWxldGUAtAEhdHNfbG9va2FoZWFkX2l0ZXJhdG9yX3Jlc2V0X3N0YXRlAKwBG3RzX2xvb2thaGVhZF9pdGVyYXRvcl9yZXNldACrARp0c19sb29rYWhlYWRfaXRlcmF0b3JfbmV4dACqASR0c19sb29rYWhlYWRfaXRlcmF0b3JfY3VycmVudF9zeW1ib2wApgEGbWVtc2V0ABAGbWVtY3B5AA0QdHNfcGFyc2VyX2RlbGV0ZQCKAQ90c19wYXJzZXJfcmVzZXQALBZ0c19wYXJzZXJfc2V0X2xhbmd1YWdlAIkBGHRzX3BhcnNlcl90aW1lb3V0X21pY3JvcwCWARx0c19wYXJzZXJfc2V0X3RpbWVvdXRfbWljcm9zAJUBHXRzX3BhcnNlcl9zZXRfaW5jbHVkZWRfcmFuZ2VzAD0HbWVtbW92ZQAOBm1lbWNtcAAYDHRzX3F1ZXJ5X25ldwCFAQ90c19xdWVyeV9kZWxldGUAVAhpc3dzcGFjZQBtCGlzd2FsbnVtABkWdHNfcXVlcnlfcGF0dGVybl9jb3VudACEARZ0c19xdWVyeV9jYXB0dXJlX2NvdW50AIMBFXRzX3F1ZXJ5X3N0cmluZ19jb3VudACCARx0c19xdWVyeV9jYXB0dXJlX25hbWVfZm9yX2lkAIABHHRzX3F1ZXJ5X3N0cmluZ192YWx1ZV9mb3JfaWQAfx90c19xdWVyeV9wcmVkaWNhdGVzX2Zvcl9wYXR0ZXJuAH4YdHNfcXVlcnlfZGlzYWJsZV9jYXB0dXJlAH0MdHNfdHJlZV9jb3B5AIMCDnRzX3RyZWVfZGVsZXRlAIICB3RzX2luaXQAgQISdHNfcGFyc2VyX25ld193YXNtAIACHHRzX3BhcnNlcl9lbmFibGVfbG9nZ2VyX3dhc20A/wEUdHNfcGFyc2VyX3BhcnNlX3dhc20A/QEedHNfcGFyc2VyX2luY2x1ZGVkX3Jhbmdlc193YXNtAPsBHnRzX2xhbmd1YWdlX3R5cGVfaXNfbmFtZWRfd2FzbQD6ASB0c19sYW5ndWFnZV90eXBlX2lzX3Zpc2libGVfd2FzbQD5ARZ0c190cmVlX3Jvb3Rfbm9kZV93YXNtAPgBInRzX3RyZWVfcm9vdF9ub2RlX3dpdGhfb2Zmc2V0X3dhc20A9wERdHNfdHJlZV9lZGl0X3dhc20A9gEcdHNfdHJlZV9pbmNsdWRlZF9yYW5nZXNfd2FzbQD1AR90c190cmVlX2dldF9jaGFuZ2VkX3Jhbmdlc193YXNtAPQBF3RzX3RyZWVfY3Vyc29yX25ld193YXNtAPMBGnRzX3RyZWVfY3Vyc29yX2RlbGV0ZV93YXNtAPIBGXRzX3RyZWVfY3Vyc29yX3Jlc2V0X3dhc20A8QEcdHNfdHJlZV9jdXJzb3JfcmVzZXRfdG9fd2FzbQDwASR0c190cmVlX2N1cnNvcl9nb3RvX2ZpcnN0X2NoaWxkX3dhc20A7wEjdHNfdHJlZV9jdXJzb3JfZ290b19sYXN0X2NoaWxkX3dhc20A7gEudHNfdHJlZV9jdXJzb3JfZ290b19maXJzdF9jaGlsZF9mb3JfaW5kZXhfd2FzbQDtATF0c190cmVlX2N1cnNvcl9nb3RvX2ZpcnN0X2NoaWxkX2Zvcl9wb3NpdGlvbl93YXNtAOwBJXRzX3RyZWVfY3Vyc29yX2dvdG9fbmV4dF9zaWJsaW5nX3dhc20A6wEpdHNfdHJlZV9jdXJzb3JfZ290b19wcmV2aW91c19zaWJsaW5nX3dhc20A6gEjdHNfdHJlZV9jdXJzb3JfZ290b19kZXNjZW5kYW50X3dhc20A6QEfdHNfdHJlZV9jdXJzb3JfZ290b19wYXJlbnRfd2FzbQDoASh0c190cmVlX2N1cnNvcl9jdXJyZW50X25vZGVfdHlwZV9pZF93YXNtAOcBKXRzX3RyZWVfY3Vyc29yX2N1cnJlbnRfbm9kZV9zdGF0ZV9pZF93YXNtAOYBKXRzX3RyZWVfY3Vyc29yX2N1cnJlbnRfbm9kZV9pc19uYW1lZF93YXNtAOUBK3RzX3RyZWVfY3Vyc29yX2N1cnJlbnRfbm9kZV9pc19taXNzaW5nX3dhc20A5AEjdHNfdHJlZV9jdXJzb3JfY3VycmVudF9ub2RlX2lkX3dhc20A4wEidHNfdHJlZV9jdXJzb3Jfc3RhcnRfcG9zaXRpb25fd2FzbQDiASB0c190cmVlX2N1cnNvcl9lbmRfcG9zaXRpb25fd2FzbQDhAR90c190cmVlX2N1cnNvcl9zdGFydF9pbmRleF93YXNtAOABHXRzX3RyZWVfY3Vyc29yX2VuZF9pbmRleF93YXNtAN8BJHRzX3RyZWVfY3Vyc29yX2N1cnJlbnRfZmllbGRfaWRfd2FzbQDeASF0c190cmVlX2N1cnNvcl9jdXJyZW50X2RlcHRoX3dhc20A3QEsdHNfdHJlZV9jdXJzb3JfY3VycmVudF9kZXNjZW5kYW50X2luZGV4X3dhc20A3AEgdHNfdHJlZV9jdXJzb3JfY3VycmVudF9ub2RlX3dhc20A2wETdHNfbm9kZV9zeW1ib2xfd2FzbQDaASF0c19ub2RlX2ZpZWxkX25hbWVfZm9yX2NoaWxkX3dhc20A2QEhdHNfbm9kZV9jaGlsZHJlbl9ieV9maWVsZF9pZF93YXNtANgBIXRzX25vZGVfZmlyc3RfY2hpbGRfZm9yX2J5dGVfd2FzbQDXASd0c19ub2RlX2ZpcnN0X25hbWVkX2NoaWxkX2Zvcl9ieXRlX3dhc20A1gEbdHNfbm9kZV9ncmFtbWFyX3N5bWJvbF93YXNtANQBGHRzX25vZGVfY2hpbGRfY291bnRfd2FzbQDTAR50c19ub2RlX25hbWVkX2NoaWxkX2NvdW50X3dhc20A0gESdHNfbm9kZV9jaGlsZF93YXNtANEBGHRzX25vZGVfbmFtZWRfY2hpbGRfd2FzbQDQAR50c19ub2RlX2NoaWxkX2J5X2ZpZWxkX2lkX3dhc20AzwEZdHNfbm9kZV9uZXh0X3NpYmxpbmdfd2FzbQDOARl0c19ub2RlX3ByZXZfc2libGluZ193YXNtAM0BH3RzX25vZGVfbmV4dF9uYW1lZF9zaWJsaW5nX3dhc20AzAEfdHNfbm9kZV9wcmV2X25hbWVkX3NpYmxpbmdfd2FzbQDLAR10c19ub2RlX2Rlc2NlbmRhbnRfY291bnRfd2FzbQDKARN0c19ub2RlX3BhcmVudF93YXNtAMkBIXRzX25vZGVfZGVzY2VuZGFudF9mb3JfaW5kZXhfd2FzbQDIASd0c19ub2RlX25hbWVkX2Rlc2NlbmRhbnRfZm9yX2luZGV4X3dhc20AxwEkdHNfbm9kZV9kZXNjZW5kYW50X2Zvcl9wb3NpdGlvbl93YXNtAMYBKnRzX25vZGVfbmFtZWRfZGVzY2VuZGFudF9mb3JfcG9zaXRpb25fd2FzbQDFARh0c19ub2RlX3N0YXJ0X3BvaW50X3dhc20AxAEWdHNfbm9kZV9lbmRfcG9pbnRfd2FzbQDDARh0c19ub2RlX3N0YXJ0X2luZGV4X3dhc20AwgEWdHNfbm9kZV9lbmRfaW5kZXhfd2FzbQDBARZ0c19ub2RlX3RvX3N0cmluZ193YXNtAL8BFXRzX25vZGVfY2hpbGRyZW5fd2FzbQC+ARt0c19ub2RlX25hbWVkX2NoaWxkcmVuX3dhc20AvQEgdHNfbm9kZV9kZXNjZW5kYW50c19vZl90eXBlX3dhc20AvAEVdHNfbm9kZV9pc19uYW1lZF93YXNtALsBGHRzX25vZGVfaGFzX2NoYW5nZXNfd2FzbQC6ARZ0c19ub2RlX2hhc19lcnJvcl93YXNtALkBFXRzX25vZGVfaXNfZXJyb3Jfd2FzbQC4ARd0c19ub2RlX2lzX21pc3Npbmdfd2FzbQC3ARV0c19ub2RlX2lzX2V4dHJhX3dhc20AtgEYdHNfbm9kZV9wYXJzZV9zdGF0ZV93YXNtALMBHXRzX25vZGVfbmV4dF9wYXJzZV9zdGF0ZV93YXNtALIBFXRzX3F1ZXJ5X21hdGNoZXNfd2FzbQCxARZ0c19xdWVyeV9jYXB0dXJlc193YXNtALABCGlzd2FscGhhAG4IaXN3YmxhbmsAnQEIaXN3ZGlnaXQAowEIaXN3bG93ZXIAnwEIaXN3dXBwZXIAmwEJaXN3eGRpZ2l0AJkBBm1lbWNocgBrBnN0cmxlbgBsBnN0cmNtcACYAQdzdHJuY2F0AJwBB3N0cm5jcHkAmgEIdG93bG93ZXIApQEIdG93dXBwZXIApAEIc2V0VGhyZXcAlwEJc3RhY2tTYXZlAKIBDHN0YWNrUmVzdG9yZQChAQpzdGFja0FsbG9jAKABDGR5bkNhbGxfamlqaQCUAR1vcmlnJHRzX3BhcnNlcl90aW1lb3V0X21pY3JvcwCIASFvcmlnJHRzX3BhcnNlcl9zZXRfdGltZW91dF9taWNyb3MAhwEIArUBCTgBACMCCxqOAY0BngGTAZIBkQGQAYYBigKIAokChgI3hQKPAYwBiwE1/gH8Aa8BrQGuAakBqAGnAQquwQqEAsAFAgZ/AX4CQCABLQAAQQFxDQAgAEEANgIQIAEoAgAiAiACKAIAIgJBAWs2AgAgAkEBRgRAIAAoAgwhAiAAIAAoAhAiA0EBaiIEIAAoAhQiBUsEf0EIIAVBAXQiAyAEIAMgBEsbIgMgA0EITRsiBEEDdCEDAn8gAgRAIAIgAyMFKAIAEQEADAELIAMjBigCABEAAAshAiAAIAQ2AhQgACACNgIMIAAoAhAiA0EBagUgBAs2AhAgAiADQQN0aiABKQIANwIACyAAKAIQIgFFDQADQCAAIAFBAWsiATYCEAJAIAAoAgwgAUEDdGooAgAiBCgCJCICBEBBACEBQQAgBCACQQN0ayAEQQFxGyEDA0ACQCADIAFBA3RqKQIAIginIgJBAXENACACIAIoAgAiAkEBazYCACACQQFHDQAgACgCDCECIAAgACgCECIGQQFqIgUgACgCFCIHSwR/QQggB0EBdCIGIAUgBSAGSRsiBSAFQQhNGyIGQQN0IQUCfyACBEAgAiAFIwUoAgARAQAMAQsgBSMGKAIAEQAACyECIAAgBjYCFCAAIAI2AgwgACgCECIGQQFqBSAFCzYCECACIAZBA3RqIAg3AgALIAFBAWoiASAEKAIkSQ0ACyADIwcoAgARAgAMAQsCQCAELQAsQcAAcUUNACAEKAJIQRlJDQAgBCgCMCMHKAIAEQIACwJAIAAoAggiAkUNACAAKAIEIgVBAWoiAUEgSw0AIAAoAgAhAyAAIAEgAksEf0EIIAJBAXQiAiABIAEgAkkbIgEgAUEITRsiAkEDdCEBAn8gAwRAIAMgASMFKAIAEQEADAELIAEjBigCABEAAAshAyAAIAI2AgggACADNgIAIAAoAgQiBUEBagUgAQs2AgQgAyAFQQN0aiAENgIADAELIAQjBygCABECAAsgACgCECIBDQALCwuDBAEGfyMAQRBrIgckACAHIAM2AgwjAEGgAWsiBCQAIAQgACAEQZ4BaiABGyIGNgKUAUF/IQUgBCABQQFrIgBBACAAIAFNGzYCmAEgBEEAQZABEBAiAEF/NgJMIAAjAkEZajYCJCAAQX82AlAgACAAQZ8BajYCLCAAIABBlAFqNgJUAkAgAUEASARAIwFByNQAakE9NgIADAELIAZBADoAAEEAIQQjAEHQAWsiASQAIAEgAzYCzAEgAUGgAWoiA0EAQSgQEBogASABKALMATYCyAECQEEAIAIgAUHIAWogAUHQAGogAyMCIgNBF2oiBSADQRhqIgMQaUEASARAQX8hAgwBCyAAKAJMQQBIIQkgACAAKAIAIghBX3E2AgACfwJAAkAgACgCMEUEQCAAQdAANgIwIABBADYCHCAAQgA3AxAgACgCLCEEIAAgATYCLAwBCyAAKAIQDQELQX8gABBHDQEaCyAAIAIgAUHIAWogAUHQAGogAUGgAWogBSADEGkLIQIgBARAIABBAEEAIAAoAiQRBAAaIABBADYCMCAAIAQ2AiwgAEEANgIcIAAoAhQhAyAAQgA3AxAgAkF/IAMbIQILIAAgACgCACIDIAhBIHFyNgIAQX8gAiADQSBxGyECIAkNAAsgAUHQAWokACACIQULIABBoAFqJAAgB0EQaiQAIAUL0AEBA38CQCABKAJMIgJBAE4EQCACRQ0BIwFBiNUAaigCGCACQf////8DcUcNAQsCQCAAQf8BcSIDIAEoAlBGDQAgASgCFCICIAEoAhBGDQAgASACQQFqNgIUIAIgADoAAA8LIAEgAxBwDwsgAUHMAGoiAiACKAIAIgNB/////wMgAxs2AgACQAJAIABB/wFxIgQgASgCUEYNACABKAIUIgMgASgCEEYNACABIANBAWo2AhQgAyAAOgAADAELIAEgBBBwCyACKAIAGiACQQA2AgALgAQBA38gAkGABE8EQCAAIAEgAhAGIAAPCyAAIAJqIQMCQCAAIAFzQQNxRQRAAkAgAEEDcUUEQCAAIQIMAQsgAkUEQCAAIQIMAQsgACECA0AgAiABLQAAOgAAIAFBAWohASACQQFqIgJBA3FFDQEgAiADSQ0ACwsCQCADQXxxIgRBwABJDQAgAiAEQUBqIgVLDQADQCACIAEoAgA2AgAgAiABKAIENgIEIAIgASgCCDYCCCACIAEoAgw2AgwgAiABKAIQNgIQIAIgASgCFDYCFCACIAEoAhg2AhggAiABKAIcNgIcIAIgASgCIDYCICACIAEoAiQ2AiQgAiABKAIoNgIoIAIgASgCLDYCLCACIAEoAjA2AjAgAiABKAI0NgI0IAIgASgCODYCOCACIAEoAjw2AjwgAUFAayEBIAJBQGsiAiAFTQ0ACwsgAiAETw0BA0AgAiABKAIANgIAIAFBBGohASACQQRqIgIgBEkNAAsMAQsgA0EESQRAIAAhAgwBCyAAIANBBGsiBEsEQCAAIQIMAQsgACECA0AgAiABLQAAOgAAIAIgAS0AAToAASACIAEtAAI6AAIgAiABLQADOgADIAFBBGohASACQQRqIgIgBE0NAAsLIAIgA0kEQANAIAIgAS0AADoAACABQQFqIQEgAkEBaiICIANHDQALCyAAC+gCAQJ/AkAgACABRg0AIAEgACACaiIEa0EAIAJBAXRrTQRAIAAgASACEA0PCyAAIAFzQQNxIQMCQAJAIAAgAUkEQCADBEAgACEDDAMLIABBA3FFBEAgACEDDAILIAAhAwNAIAJFDQQgAyABLQAAOgAAIAFBAWohASACQQFrIQIgA0EBaiIDQQNxDQALDAELAkAgAw0AIARBA3EEQANAIAJFDQUgACACQQFrIgJqIgMgASACai0AADoAACADQQNxDQALCyACQQNNDQADQCAAIAJBBGsiAmogASACaigCADYCACACQQNLDQALCyACRQ0CA0AgACACQQFrIgJqIAEgAmotAAA6AAAgAg0ACwwCCyACQQNNDQADQCADIAEoAgA2AgAgAUEEaiEBIANBBGohAyACQQRrIgJBA0sNAAsLIAJFDQADQCADIAEtAAA6AAAgA0EBaiEDIAFBAWohASACQQFrIgINAAsLIAALCAAgACAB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AAwBCyADIwYoAgARAAALIQIgACADNgKMASAAIAI2AoQBIAAoAogBIgRBAWoFIAMLNgKIASACIARqQQ06AAAMBQsgACgChAEhAiAAIARBAWoiAyAAKAKMASIFSwR/QQggBUEBdCIEIAMgAyAESRsiAyADQQhNGyEDAn8gAgRAIAIgAyMFKAIAEQEADAELIAMjBigCABEAAAshAiAAIAM2AowBIAAgAjYChAEgACgCiAEiBEEBagUgAws2AogBIAIgBGpBCToAAAwECyACQTBGDQILIAAoAoQBIQIgASgCACEGAkAgBCABLQAQIgNqIgUgACgCjAFNDQACfyACBEAgAiAFIwUoAgARAQAMAQsgBSMGKAIAEQAACyECIAAgBTYCjAEgACACNgKEASAAKAKIASIHIARNDQAgAiAFaiACIARqIAcgBGsQDhoLAkAgA0UNACACIARqIQIgBgRAIAIgBiADEA0aDAELIAJBACADEBAaCyAAIAAoAogBIANqNgKIAQwCCwJAAkACfwJAIAJB3ABHBEAgAkEKRg0EQQAgAkEiRw0HGiAAKAKEASECIAEoAgAiCCADayIGIAAoAogBIgRqIgUgACgCjAFNDQMgAkUNASACIAUjBSgCABEBAAwCCyAAKAKEASECAkAgASgCACIHIANrIgYgACgCiAEiBGoiBSAAKAKMAU0NAAJ/IAIEQCACIAUjBSgCABEBAAwBCyAFIwYoAgARAAALIQIgACAFNgKMASAAIAI2AoQBIAAoAogBIgkgBE0NACACIAVqIAIgBGogCSAEaxAOGgsCQCADIAdGDQAgAiAEaiECIAMEQCACIAMgBhANGgwBCyACQQAgBhAQGgsgACAAKAKIASAGajYCiAEgASgCAEEBaiEDQQEMBgsgBSMGKAIAEQAACyECIAAgBTYCjAEgACACNgKEASAAKAKIASIHIARNDQAgAiAFaiACIARqIAcgBGsQDhoLAkAgAyAIRg0AIAIgBGohAiADBEAgAiADIAYQDRoMAQsgAkEAIAYQEBoLIAAgACgCiAEgBmo2AogBQQAMBgsMAwsgACgChAEhAiAAIARBAWoiAyAAKAKMASIFSwR/QQggBUEBdCIEIAMgAyAESRsiAyADQQhNGyEDAn8gAgRAIAIgAyMFKAIAEQEADAELIAMjBigCABEAAAshAiAAIAM2AowBIAAgAjYChAEgACgCiAEiBEEBagUgAws2AogBIAIgBGpBADoAAAsgASgCACABLQAQaiEDQQALIQQgARARDQELCyABQQA6ABAgASAINgIAQQELIQIgARARGgsgAgtuAQN/IAAoAgRBAWoiASAAKAIIIgJLBEBBCCACQQF0IgIgASABIAJJGyIBIAFBCE0bIgJBFGwhAQJ/IAAoAgAiAwRAIAMgASMFKAIAEQEADAELIAEjBigCABEAAAshASAAIAI2AgggACABNgIACwulBAEEfyAABEAgACgCPCIBBEAgASMHKAIAEQIAIABBADYCRCAAQgA3AjwLIAAoAkgiAQRAIAEjBygCABECACAAQQA2AlAgAEIANwJICyAAKAJUIgEEQCABIwcoAgARAgAgAEEANgJcIABCADcCVAsgACgCYCIBBEAgASMHKAIAEQIAIABBADYCaCAAQgA3AmALIAAoAmwiAQRAIAEjBygCABECACAAQQA2AnQgAEIANwJsCyAAKAKEASIBBEAgASMHKAIAEQIAIABBADYCjAEgAEIANwKEAQsgACgCeCIBBEAgASMHKAIAEQIAIABBADYCgAEgAEIANwJ4CyAAKAKQASIBBEAgASMHKAIAEQIAIABBADYCmAEgAEIANwKQAQsgACgCACIBBEAgASMHKAIAEQIAIABBADYCCCAAQgA3AgALIAAoAgwiAQRAIAEjBygCABECACAAQQA2AhQgAEIANwIMCyAAKAIYIgEEQCABIwcoAgARAgAgAEEANgIgIABCADcCGAsgACgCJCIBBEAgASMHKAIAEQIAIABBADYCLCAAQgA3AiQLIAAoAjQiAgRAQQAhAQNAIAAoAjAgAUEMbGoiAygCACIEBEAgBCMHKAIAEQIAIANBADYCCCADQgA3AgAgACgCNCECCyABQQFqIgEgAkkNAAsLIAAoAjAiAQRAIAEjBygCABECACAAQQA2AjggAEIANwIwCyAAIwcoAgARAgALC54aASl/IwBB0ABrIgckACACQQA2AkAgAkEANgI0IAJBGGohGCACQSRqIR0gAkEMaiEQAkADQAJAIAIoAgRFBEAgAigCHEUNAyAhIAIoAjQiIU8NAyAHIAIoAgg2AhAgByACKQIANwMIIAIgGCgCCDYCCCACIBgpAgA3AgAgGCAHKAIQNgIIIBggBykDCDcCACAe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KAIAIgdBAXENAiAHKAIkRQ0CIAEhCCAkIQQgIyEGICIhCiAbIQkgISEMICAhCyAHICpqKAIARQ0DQQAhCwsgFCEIIBUhBCANIQYgDyEKIAUhCSAOIQwMAgsgG0UEQCANIQYgFSEEIBYhASAUIQgMBwsgDSEGIBUhBCAkIR0gIyETICIhJiAbIRIgISERIBQhCCAgISUMBgsgASEIICQhBCAjIQYgIiEKIBshCSAhIQwgICELCyAaICtqIQ0gH0EBaiIfICdHDQALCyALQQFxBEAgACAMNgIUIAAgCTYCECAAIAo2AgwgACAGNgIIIAAgBDYCBCAAIAg2AgAMBgsgCUUNACAMIQ4gCSEFIBYhAQwCCyAlQQFxRQRAQQAhASARIQ4gEiEFIBMhBiAdIQRBACEdQQAhE0EAISZBACESQQAhESAWIQhBACElDAILIAAgETYCFCAAIBI2AhAgACAmNgIMIAAgEzYCCCAAIB02AgQgACAWNgIADAQLIBAhBSAWIQELIAUNAAsLIABCADcCACAAQgA3AhAgAEIANwIICyADQcABaiQAC/gMAiJ/An4jAEGQAWsiAyQAIAEoAhApAgAiJachHyAlQgGDpwR/ICVCOIinBSAfKAIQCyEIIAEoAhAhBgJ/IAEoAhQiBSgAACIJQQFxBEAgBS0ABUEPcSEHIAUtAAYhBCAFLQAEDAELIAkoAgghByAJKAIEIQQgCSgCDAshCiABKAIAISAgAyAFNgKMASADIAU2AogBIANBADYChAEgAyAKNgKAASADIAc2AnwgAyAENgJ4AkACQCAFIAZGDQAgAyADKQKAATcDUCADIAMpAogBNwNYIAMgAykCeDcDSCADIAFBCGopAgA3AzggA0FAayABQRBqKQIANwMAIAMgASkCADcDMCADQeAAaiADQcgAaiADQTBqECUgAygCcARAA0AgAyADKQJwIiU3A4gBIAMgAykCaCImNwOAASADICY3AyAgAyAlNwMoIAMgAykCYCIlNwN4IAMgJTcDGCADIAEpAgg3AwggAyABKQIQNwMQIAMgASkCADcDACADQeAAaiADQRhqIAMQJSADKAJwDQALCyADKAKIASIERQ0AIAggIGohISADKAJ4IQcgAygCfCEKIAMoAoABIQggAygCjAEhEUEwQTQgAhshIwNAIBEhDwJAAkACQAJAAkAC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IAdBAnRqKAIAIgAEQCADIAdBA3RqIAAgAiAGEGdBASEOIAdBAWoiB0EKRw0BDAsLC0EBIQ4gB0EKTw0JA0AgBCAHQQJ0aigCAA0BIAdBAWoiB0EKRw0ACwwJC0EcIQoMBgsgESEMIAEhCwsgCyAKIA1rIhEgCyARShsiASAQQf////8Hc0oNA0E9IQogDyABIBBqIhMgDyATShsiByAYSg0EIABBICAHIBMgDBAUIAAgCSAQEBMgAEEwIAcgEyAMQYCABHMQFCAAQTAgASARQQAQFCAAIA0gERATIABBICAHIBMgDEGAwABzEBQgCCgCTCEBDAELCwtBACEODAMLQT0hCgsjAUHI1ABqIAo2AgALQX8hDgsgCEHQAGokACAOC34CAX8BfiAAvSIDQjSIp0H/D3EiAkH/D0cEfCACRQRAIAEgAEQAAAAAAAAAAGEEf0EABSAARAAAAAAAAPBDoiABEGohACABKAIAQUBqCzYCACAADwsgASACQf4HazYCACADQv////////+HgH+DQoCAgICAgIDwP4S/BSAACwvhAQECfyACQQBHIQMCQAJAAkAgAEEDcUUNACACRQ0AIAFB/wFxIQQDQCAALQAAIARGDQIgAkEBayICQQBHIQMgAEEBaiIAQQNxRQ0BIAINAAsLIANFDQECQCABQf8BcSIDIAAtAABGDQAgAkEESQ0AIANBgYKECGwhAwNAIAAoAgAgA3MiBEF/cyAEQYGChAhrcUGAgYKEeHENAiAAQQRqIQAgAkEEayICQQNLDQALCyACRQ0BCyABQf8BcSEBA0AgASAALQAARgRAIAAPCyAAQQFqIQAgAkEBayICDQALC0EAC3oBA38CQAJAIAAiAUEDcUUNACABLQAARQRAQQAPCwNAIAFBAWoiAUEDcUUNASABLQAADQALDAELA0AgASICQQRqIQEgAigCACIDQX9zIANBgYKECGtxQYCBgoR4cUUNAAsDQCACIgFBAWohAiABLQAADQALCyABIABrC2gBA38gAEUEQEEADwsCfyMBQcAqaiEBIAAEQANAIAEiAigCACIDBEAgAUEEaiEBIAAgA0cNAQsLIAJBACADGwwBCyABIQIDQCACIgBBBGohAiAAKAIADQALIAEgACABa0F8cWoLQQBHC0IBAX8gAEH//wdNBEAjAUGADGoiASAAQQN2QR9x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BEAgAkF8cSELQQAhCANAIAEgAEECdGoiAygCACMHIgYoAgARAgAgAygCBCAGKAIAEQIAIAMoAgggBigCABECACADKAIMIAYoAgARAgAgAEEEaiEAIAhBBGoiCCALRw0ACwsgAkEDcSICRQ0BA0AgASAAQQJ0aigCACMHKAIAEQIAIABBAWohACAHQQFqIgcgAkcNAAsMAQsgAUUNAQsgASMHKAIAEQIAIAVBADYCLAsgBSgCOCEBAkACQCAFKAI8IgIEQEEAIQdBACEAIAJBBE8EQCACQXxxIQtBACEIA0AgASAAQQJ0aiIDKAIAIwciBigCABECACADKAIEIAYoAgARAgAgAygCCCAGKAIAEQIAIAMoAgwgBigCABECACAAQQRqIQAgCEEEaiIIIAtHDQALCyACQQNxIgJFDQEDQCABIABBAnRqKAIAIwcoAgARAgAgAEEBaiEAIAdBAWoiByACRw0ACwwBCyABRQ0BCyABIwcoAgARAgAgBUEANgI4CyAFKAJEIQECQAJAIAUoAkgiAgRAQQAhB0EAIQAgAkEETwRAIAJBfHEhC0EAIQgDQCABIABBAnRqIgMoAgAjByIGKAIAEQIAIAMoAgQgBigCABECACADKAIIIAYoAgARAgAgAygCDCAGKAIAEQIAIABBBGohACAIQQRqIgggC0cNAAsLIAJBA3EiAkUNAQNAIAEgAEECdGooAgAjBygCABECACAAQQFqIQAgB0EBaiIHIAJHDQALDAELIAFFDQELIAEjBygCABECAAsgBSgCUCIABEAgACMHKAIAEQIACyAFKAJcIgAEQCAAIwcoAgARAgALIBIEQCASIwcoAgARAgALIBYEQCAWIwcoAgARAgALIBUEQCAVIwcoAgARAgALIAoEQCAKIwcoAgARAgALIBsjBygCABECACAQRQRAIARBBTYCAAwBCyAJKAKEASIARQ0BIAAjBygCABECACAJQQA2AowBIAlCADcChAEMAQsgCRBUQQAhHgsgBUGAAWokACAeC6sCAQh/QQEhAiABKAIQIgYgACgCBE0EfyABKAIAIgQvAQAhCCAAKAIAIgMoAgQiBSECAkADQAJAIAJFDQAgAygCACACQQFrIgJBFGxqIgcoAgwiCSAGSQ0AIAYgCUcNASAHLwEQIAhHDQEMAgsLIAVBAWoiAiADKAIIIgdLBEBBCCAHQQF0IgQgAiACIARJGyICIAJBCE0bIgRBFGwhAgJ/IAMoAgAiBQRAIAUgAiMFKAIAEQEADAELIAIjBigCABEAAAshAiADIAQ2AgggAyACNgIAIAEoAgAhBCAAKAIAIgMoAgQiBUEBaiECCyADIAI2AgQgBCgCDCEBIAMoAgAgBUEUbGoiACAEKQIENwIAIAAgCDsBECAAIAY2AgwgACABNgIIC0EABUEBCwsKACAAIAE3A5AKCwgAIAApA5AKCzMBAX8gABAsIABBADYCkAkCQCABBEAgASgCAEEPa0F+SQ0BCyAAIAE2ApAJQQEhAgsgAgvuBwEJfyMAQSBrIgQkACAABEAgABAsIABBADYCkAkgACgC9AghASMAQRBrIgYkACABKAIMIgIEQCACIwcoAgARAgAgAUEANgIUIAFCADcCDAsgASgCGCICBEAgAiMHKAIAEQIAIAFBADYCICABQgA3AhgLIAEoAjAgAUEkaiIIIAEoAjQQHSABKAIEIgMEQANAIAEoAgAgBUEFdGoiAigCAARAIAEoAjQhByACKAIMBEAgBiACKQIMNwMIIAcgBkEIahAKCyACKAIUBEAgBiACKQIUNwMAIAcgBhAKCyACKAIEIgMEQCADKAIAIgkEfyAJIwcoAgARAgAgA0EANgIIIANCADcCACACKAIEBSADCyMHKAIAEQIACyACKAIAIAggBxAdIAEoAgQhAwsgBUEBaiIFIANJDQALC0EAIQMgAUEANgIEAkAgASgCJCIFRQ0AIAEoAigEQANAIAEoAiQgA0ECdGooAgAjBygCABECACADQQFqIgMgASgCKEkNAAsgCCgCACIFRQ0BCyAFIwcoAgARAgAgAUEANgIsIAFCADcCJAsgASgCACICBEAgAiMHKAIAEQIAIAFBADYCCCABQgA3AgALIAEjBygCABECACAGQRBqJAAgACgCmAkiAQRAIAEjBygCABECACAAQQA2AqAJIABCADcCmAkLIAAoAqwKIgEEQCABIwcoAgARAgAgAEEANgK0CiAAQgA3AqwKCyAAKAKkCgRAIAQgAEGkCmopAgA3AxggAEH4CGogBEEYahAKIABBADYCpAoLIAAoAkAjBygCABECACAAKALQCQRAIAQgAEHQCWopAgA3AxAgAEH4CGogBEEQahAKCyAAKALYCQRAIAQgAEHYCWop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IQEgAEEBaiEAIAIgA0YNAAsLIAMgAmsLFwAgAEEwa0EKSSAAQSByQeEAa0EGSXIL/gEBAn8CQAJAAkACQCABIAAiA3NBA3ENACACQQBHIQQCQCABQQNxRQ0AIAJFDQADQCADIAEtAAAiBDoAACAERQ0FIANBAWohAyACQQFrIgJBAEchBCABQQFqIgFBA3FFDQEgAg0ACwsgBEUNAiABLQAARQ0DIAJBBEkNAANAIAEoAgAiBEF/cyAEQYGChAhrcUGAgYKEeHENAiADIAQ2AgAgA0EEaiEDIAFBBGohASACQQRrIgJBA0sNAAsLIAJFDQELA0AgAyABLQAAIgQ6AAAgBEUNAiADQQFqIQMgAUEBaiEBIAJBAWsiAg0ACwtBACECCyADQQAgAhAQGiAACwsAIABBABA0IABHC0kBAn8gABBsIABqIQMCQCACRQ0AA0AgAS0AACIERQ0BIAMgBDoAACADQQFqIQMgAUEBaiEBIAJBAWsiAg0ACwsgA0EAOgAAIAALDQAgAEEgRiAAQQlGcgsNACAAKAJgIAAoAlxGCwsAIABBARA0IABHCxAAIwAgAGtBcHEiACQAIAALBgAgACQACwQAIwALCgAgAEEwa0EKSQsIACAAQQEQNAsIACAAQQAQNAsHACAALwEcC6gBAQV/IAAoAlQiAygCACEFIAMoAgQiBCAAKAIUIAAoAhwiB2siBiAEIAZJGyIGBEAgBSAHIAYQDRogAyADKAIAIAZqIgU2AgAgAyADKAIEIAZrIgQ2AgQLIAQgAiACIARLGyIEBEAgBSABIAQQDRogAyADKAIAIARqIgU2AgAgAyADKAIEIARrNgIECyAFQQA6AAAgACAAKAIsIgE2AhwgACABNgIUIAILigUCBn4CfyABIAEoAgBBB2pBeHEiAUEQajYCACAAIQkgASkDACEDIAEpAwghBSMAQSBrIgAkAAJAIAVC////////////AIMiBEKAgICAgIDAgDx9IARCgICAgICAwP/DAH1UBEAgBUIEhiADQjyIhCEEIANC//////////8PgyIDQoGAgICAgICACFoEQCAEQoGAgICAgICAwAB8IQIMAgsgBEKAgICAgICAgEB9IQIgA0KAgICAgICAgAhSDQEgAiAEQgGDfCECDAELIANQIARCgICAgICAwP//AFQgBEKAgICAgIDA//8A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AGogBjYCAEF/BUEAC0UNAAsLIAVBf0cNAQsgACAAKAIsIgE2AhwgACABNgIUIAAgASAAKAIwajYCECACDAELIABBADYCHCAAQgA3AxAgACAAKAIAQSByNgIAQQAgB0ECRg0AGiACIAQoAgRrCyEKIANBIGokACAKC1kBAn8gACgCPCEEIwBBEGsiACQAIAQgAacgAUIgiKcgAkH/AXEgAEEIahACIgIEfyMBQcjUAGogAjYCAEF/BUEACyECIAApAwghASAAQRBqJABCfyABIAIbCwkAIAAoAjwQBwvcBQEEfyMAQeAAayIKJAAjAUHE1ABqIgwoAgAiC0UEQCAMEFEiCzYCAAsgCyAINgJIIAojCiILKAIANgJYIAogCygCDEEBdDYCUCAKIAsoAgg2AkwgCiABNgJcIAogCygCEDYCVCAKIAsoAgRBAXQ2AkggCiADQQF0NgJEIAogAjYCQCAKIAVBAXQ2AjwgCiAENgI4IwFBxNQAaiIDKAIAIQEgCiAKKQJANwMgIAogCikCODcDGCAKKAIYIAooAhxyRQRAIApCfzcCGAsgASAKKQIgNwJgIAEgCikCGDcCaCADKAIAIgEgBjYCWCABIAdBfyAHGzYCXCADKAIAIAg2AkggAygCACAJNgJUIAogCikCUDcDCCAKIAopAlg3AxAgCiAKKQJINwMAIAMoAgAgACAKEFBBACECQQAhACADKAIAIApBLGogCkEoahB7BEBBACEJQQAhBEEAIQsDQAJAIAtBA2oiBiAKLwEyQQZsaiIBIARNDQBBCCAEQQF0IgMgASABIANJGyIBIAFBCE0bIgRBAnQhASACBEAgAiABIwUoAgARAQAhAgwBCyABIwYoAgARAAAhAgtBACEHIAIgC0ECdGpBACAKLwEyQRhsQQxqEBAaIAovATAhAyACIAlBAnRqIgEgCi8BMiIFNgIEIAEgAzYCACABIAooAig2AgggCUEDaiEJIAUEQANAIAIgCUECdGoiASAKKAI0IAdBHGxqIgMoAhg2AgAgAygAACEIIAMoAAghCyADKAAQIQwgAygABCENIAEgAygADDYCFCABIA02AgwgASAMNgIEIAEgC0EBdjYCECABIAhBAXY2AgggCUEGaiEJIAdBAWoiByAFRw0ACwsgAEEBaiEAIAYgBUEGbGohCyMBQcTUAGooAgAgCkEsaiAKQShqEHsNAAsLIwoiASMBQcTUAGooAgAtAHc2AgggASACNgIEIAEgADYCACAKQeAAaiQAC80FAQR/IwBB4ABrIgokACMBQcTUAGoiDCgCACILRQRAIAwQUSILNgIACyALIAhBfyAIGzYCSCAKIwoiCygCADYCWCAKIAsoAgxBAXQ2AlAgCiALKAIINgJMIAogATYCXCAKIAsoAhA2AlQgCiALKAIEQQF0NgJIIAogA0EBdDYCRCAKIAI2AkAgCiAFQQF0NgI8IAogBDYCOCMBQcTUAGoiAygCACEBIAogCikCQDcDICAKIAopAjg3AxggCigCGCAKKAIcckUEQCAKQn83AhgLIAEgCikCIDcCYCABIAopAhg3AmggAygCACIBIAY2AlggASAHQX8gBxs2AlwgAygCACAINgJIIAMoAgAgCTYCVCAKIAopAlA3AwggCiAKKQJYNwMQIAogCikCSDcDACADKAIAIAAgChBQQQAhAkEAIQAgAygCACAKQSxqEE8EQEEAIQlBACEEQQAhCwNAAkAgC0ECaiIGIAovATJBBmxqIgEgBE0NAEEIIARBAXQiAyABIAEgA0kbIgEgAUEITRsiBEECdCEBIAIEQCACIAEjBSgCABEBACECDAELIAEjBigCABEAACECC0EAIQcgAiALQQJ0akEAIAovATJBGGxBCGoQEBogCi8BMCEBIAIgCUECdGoiAyAKLwEyIgU2AgQgAyABNgIAIAlBAmohCSAFBEADQCACIAlBAnRqIgEgCigCNCAHQRxsaiIDKAIYNgIAIAMoAAAhCCADKAAIIQsgAygAECEMIAMoAAQhDSABIAMoAAw2AhQgASANNgIMIAEgDDYCBCABIAtBAXY2AhAgASAIQQF2NgIIIAlBBmohCSAHQQFqIgcgBUcNAAsLIABBAWohACAGIAVBBmxqIQsjAUHE1ABqKAIAIApBLGoQTw0ACwsjCiIBIwFBxNQAaigCAC0AdzYCCCABIAI2AgQgASAANgIAIApB4ABqJAAL3gEBBH8jAEEwayIBJAAgASMKIgIoAgA2AiggASACKAIMQQF0NgIgIAEgADYCLCABIAEpAig3AxAgASACKAIQNgIkIAEgASkCIDcDCCABIAIoAgg2AhwgASACKAIEQQF0NgIYIAEgASkCGDcDACABKAIUKAIIIQMCfwJ/IAEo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NgIsIAEgASkCKDcDECABIAIoAhA2AiQgASABKQIgNwMIIAEgAigCCDYCHCABIAIoAgRBAXQ2AhggASABKQIYNwMAIAEQYyEDIAFBMGokACADQQF2C38BA38jAEEwayIBJAAgASMKIgIoAgA2AiggASACKAIMQQF0NgIgIAEgADYCLCABIAEpAig3AxAgASACKAIQNgIkIAEgASkCIDcDCCABIAIoAgg2AhwgASACKAIEQQF0NgIYIAEgASkCGDcDACABKAIAIQMgAUEwaiQAIANBAXYLlgEBAn8jAEFAaiIBJAAgASMKIgIoAgA2AjggASACKAIMQQF0NgIwIAEgADYCPCABIAEpAjg3AxggASACKAIQNgI0IAEgASkCMDcDECABIAIoAgg2AiwgASACKAIEQQF0NgIoIAEgASkCKDcDCCABQSBqIAFBCGoQRCACIAEoAiA2AgAgAiABKAIkQQF2NgIEIAFBQGskAAueAQECfyMAQUBqIgEkACABIwoiAigCADYCOCABIAIoAgxBAXQ2AjAgASAANgI8IAEgASkCODcDGCABIAIoAhA2AjQgASABKQIwNwMQIAEgAigCCDYCLCABIAIoAgRBAXQ2AiggASABKQIoNwMIIAEgASgCDDYCICABIAEoAhA2AiQgAiABKAIgNgIAIAIgASgCJEEBdjYCBCABQUBrJAAL1wIBBn8jAEHwAGsiASQAIAEjCiICKAIANgJoIAEgAigCDEEBdDYCYCABIAA2AmwgASACKAIINgJcIAEgAigCEDYCZCABIAIoAgRBAXQ2AlggASACKAIYQQF0NgJUIAEgAigCFDYCUCACKAIgIQAgAigCHCEDIAEgASkCaDcDKCABIAEpAmA3AyAgASADNgJIIAEgASkCWDcDGCABIABBAXQ2AkwgASABKQJQNwMQIAEgASkCSDcDCCMAQSBrIgAkACABKAIMIQMgASgCCCEEIAEoAhQhBSABKAIQIQYgACABKQIoNwMYIAAgASkCIDcDECAAIAEpAhg3AwggAUEwaiAAQQhqIAYgBSAEIANBABBcIABBIGokACACIAEoAjw2AhAgAiABKAI0NgIIIAIgASgCQDYCACACIAEoAjhBAXY2AgwgAiABKAIwQQF2NgIEIAFB8ABqJAAL1wIBBn8jAEHwAGsiASQAIAEjCiICKAIANgJoIAEgAigCDEEBdDYCYCABIAA2AmwgASACKAIINgJcIAEgAigCEDYCZCABIAIoAgRBAXQ2AlggASACKAIYQQF0NgJUIAEgAigCFDYCUCACKAIgIQAgAigCHCEDIAEgASkCaDcDKCABIAEpAmA3AyAgASADNgJIIAEgASkCWDcDGCABIABBAXQ2AkwgASABKQJQNwMQIAEgASkCSDcDCCMAQSBrIgAkACABKAIMIQMgASgCCCEEIAEoAhQhBSABKAIQIQYgACABKQIoNwMYIAAgASkCIDcDECAAIAEpAhg3AwggAUEwaiAAQQhqIAYgBSAEIANBARBcIABBIGokACACIAEoAjw2AhAgAiABKAI0NgIIIAIgASgCQDYCACACIAEoAjhBAXY2AgwgAiABKAIwQQF2NgIEIAFB8ABqJAALhgIBBH8jAEHQAGsiASQAIAEjCiICKAIANgJIIAFBQGsiAyACKAIMQQF0NgIAIAEgADYCTCABIAEpAkg3AxggASACKAIQNgJEIAEgAykCADcDECABIAIoAgg2AjwgASACKAIEQQF0NgI4IAEgASkCODcDCCACKAIUQQF0IQMgAigCGEEBdCEEIwBBIGsiACQAIAAgASkCGDcDGCAAIAEpAhA3AxAgACABKQIINwMIIAFBIGogAEEIaiADIARBABBdIABBIGokACACIAEoAiw2AhAgAiABKAIkNgIIIAIgASgCMDYCACACIAEoAihBAXY2AgwgAiABKAIgQQF2NgIEIAFB0ABqJAALhgIBBH8jAEHQAGsiASQAIAEjCiICKAIANgJIIAFBQGsiAyACKAIMQQF0NgIAIAEgADYCTCABIAEpAkg3AxggASACKAIQNgJEIAEgAykCADcDECABIAIoAgg2AjwgASACKAIEQQF0NgI4IAEgASkCODcDCCACKAIUQQF0IQMgAigCGEEBdCEEIwBBIGsiACQAIAAgASkCGDcDGCAAIAEpAhA3AxAgACABKQIINwMIIAFBIGogAEEIaiADIARBARBdIABBIGokACACIAEoAiw2AhAgAiABKAIkNgIIIAIgASgCMDYCACACIAEoAihBAXY2AgwgAiABKAIgQQF2NgIEIAFB0ABqJAALyQQCBn8CfiMAQdAAayIBJAAgASMKIgIoAgA2AkggAUFAayIDIAIoAgxBAXQ2AgAgASAANgJMIAEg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NgIIIAMgAigCMDYCACADIAIoAihBAXY2AgwgAyACKAIgQQF2NgIEIAJB0ABqJAAL8AEBA38jAEHQAGsiAiQAIAIjCiIDKAIANgJIIAJBQGsiBCADKAIMQQF0NgIAIAIgADYCTCACIAIpAkg3AxggAiADKAIQNgJEIAIgBCkCADcDECACIAMoAgg2AjwgAiADKAIEQQF0NgI4IAIgAikCODcDCCMAQSBrIgAkACAAIAIpAhg3AxggACACKQIQNwMQIAAgAikCCDcDCCACQSBqIABBCGogAUEAEEEgAEEgaiQAIAMgAigCLDYCECADIAIoAiQ2AgggAyACKAIwNgIAIAMgAigCKEEBdjYCDCADIAIoAiBBAXY2AgQgAkHQAGokAAvwAQEDfyMAQdAAayICJAAgAiMKIgMoAgA2AkggAkFAayIEIAMoAgxBAXQ2AgAgAiAANgJMIAIgAikCSDcDGCACIAMoAhA2AkQgAiAEKQIANwMQIAIgAygCCDYCPCACIAMoAgRBAXQ2AjggAiACKQI4NwMIIwBBIGsiACQAIAAgAikCGDcDGCAAIAIpAhA3AxAgACACKQIINwMIIAJBIGogAEEIaiABQQEQQSAAQSBqJAAgAyACKAIsNgIQIAMgAigCJDYCCCADIAIoAjA2AgAgAyACKAIoQQF2NgIMIAMgAigCIEEBdjYCBCACQdAAaiQAC5oBAQJ/IwBBMGsiASQAIAEjCiICKAIANgIoIAEgAigCDEEBdDYCICABIAA2AiwgASABKQIoNwMQIAEgAigCEDYCJCABIAEpAiA3AwggASACKAIINgIcIAEgAigCBEEBdDYCGCABIAEpAhg3AwBBACEAAkAgASgCECgCACICQQFxDQAgAigCJEUNACACKAI0IQALIAFBMGokACAAC5oBAQJ/IwBBMGsiASQAIAEjCiICKAIANgIoIAEgAigCDEEBdDYCICABIAA2AiwgASABKQIoNwMQIAEgAigCEDYCJCABIAEpAiA3AwggASACKAIINgIcIAEgAigCBEEBdDYCGCABIAEpAhg3AwBBACEAAkAgASgCECgCACICQQFxDQAgAigCJEUNACACKAIwIQALIAFBMGokACAAC6ABAQN/IwBBMGsiASQAIAEjCiICKAIANgIoIAEgAigCDEEBdDYCICABIAA2AiwgASABKQIoNwMQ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ACkDADcCECABIAApAwg3AhggAUEMahB2IQIgAUEgaiQAIAILawECfyMAQdAAayIBJAAgASAANgI8IAEjCiIAKQMANwJAIAEgACkDCDcCSCABQSRqIAFBPGoQFSABIAEpAjQ3AxggASABKQIsNwMQIAEgASkCJDcDCCABQQhqEGMhAiABQdAAaiQAIAJBAXYLaQECfyMAQdAAayIBJAAgASAANgI8IAEjCiIAKQMANwJAIAEgACkDCDcCSCABQSRqIAFBPGoQFSABIAEpAjQ3AxggASABKQIsNwMQIAEgASkCJDcDCCABKAIIIQIgAUHQAGokACACQQF2C30BAX8jAEHQAGsiASQAIAEgADYCPCABIwoiACkDADcCQCABIAApAwg3AkggAUEkaiABQTxqEBUgASABKQI0NwMQIAEgASkCLDcDCCABIAEpAiQ3AwAgAUEcaiABEEQgACABKAIcNgIAIAAgASgCIEEBdjYCBCABQdAAaiQAC4gBAQF/IwBB0ABrIgEkACABIAA2AjwgASMKIgApAwA3AkAgASAAKQMINwJIIAFBJGogAUE8ahAVIAEgASkCNDcDECABIAEpAiw3AwggASABKQIkNwMAIAEgASgCBDYCHCABIAEoAgg2AiAgACABKAIcNgIAIAAgASgCIEEBdjYCBCABQdAAaiQAC0YBAn8jAEEwayIBJAAgASAANgIcIAEjCiIAKQMANwIgIAEgACkDCDcCKCABQQRqIAFBHGoQFSABKAIUIQIgAUEwaiQAIAILiQEBAn8jAEHQAGsiASQAIAEgADYCPCABIwoiACkDADcCQCABIAApAwg3AkggAUEkaiABQTxqEBUgASABKQI0NwMYIAEgASkCLDcDECABIAEpAiQ3AwgCfyABKAIYKAIAIgBBAXEEQCAAQQV2QQFxDAELIAAvASxBCXZBAXELIQIgAUHQAGokACACC2gBAn8jAEHQAGsiASQAIAEgADYCPCABIwoiACkDADcCQCABIAApAwg3AkggAUEkaiABQTxqEBUgASABKQI0NwMYIAEgASkCLDcDECABIAEpAiQ3AwggAUEIahBCIQIgAUHQAGokACACC2gBAn8jAEHQAGsiASQAIAEgADYCPCABIwoiACkDADcCQCABIAApAwg3AkggAUEkaiABQTxqEBUgASABKQI0NwMYIAEgASkCLDcDECABIAEpAiQ3AwggAUEIahBiIQIgAUHQAGokACACC2gBAn8jAEHQAGsiASQAIAEgADYCPCABIwoiACkDADcCQCABIAApAwg3AkggAUEkaiABQTxqEBUgASABKQI0NwMYIAEgASkCLDcDECABIAEpAiQ3AwggAUEIahBDIQIgAUHQAGokACACC1ABA38jAEEgayIBJAAgASAANgIMIAEjCiIAKQMANwIQIAEgACkDCDcCGCABQQxqEDAhAyAAIAEpAhA3AwAgACABKQIYNwMIIAFBIGokACADC5EJAhh/AX4jAEEgayICJAAgAiAANgIMIAIjCiISKQMANwIQIAIgEikDCDcCGCABIRAgAigCFCEAIAIoAhAhBgNAIAYgAEEBayIBQRxsaiIMKAIAKAAAIgdBAXEhCCAMKAIYIQNBASENAn8CQAJAIAFFDQACfyAIRQRAIAcvASwiBUEBcQ0DIAVBAnZBAXEMAQtBACAHQQJxDQMaIAdBA3ZBAXELIRlBACENIBkNACAMQRxrKAIAKAIALwFCIglFDQAgAigCDCgCCCIFKAJUIAUvASQgCWxBAXRqIAwoAhRBAXRqLwEAQQBHIQ0LQQAgCA0BGgtBACAHKAIkRQ0AGiAHKAI4CyEFAkACQCADIBBLDQAgAyANaiAFaiAQTQ0AA0AgAigCECIOIAIoAhQiEUEcbGoiBkEcaygCACgAACIDQQFxDQIgAygCJEUNAiACKAIMKAIIIQkgAy8BQiIABH8gCSgCVCAJLwEkIABsQQF0agVBAAshFCAGQQRrKAIAIQACQAJAIBFBAWsiBUUNACADLwEsIgFBAXENACABQQRxDQEgDiAFQRxsaiIFQRxrKAIAKAIALwFCIgFFDQEgACAJKAJUIAkvASQgAWxBAXRqIAUoAhRBAXRqLwEAQQBHaiEADAELIABBAWohAAsgACAQSw0CIAMgAygCJCIVQQN0ayEWIAZBGGsoAgAhBCAGQRRrKAIAIQMgBkEQaygCACEKQQAhCEEAIQEDQCAAIQcgASEGIAohCSADIQUgBCEMIAgiDSAVRg0DAn8gFiAIQQN0aiIXKAAAIgRBAXEiAwRAIARBAXZBAXEhCyAEQQN2QQFxDAELIAQvASwiAEEBcSELIABBAnZBAXELBH8gBgUgFARAIBQgBkEBdGovAQAgC3JBAEchCwsgBkEBagshAQJ/An8CQCADRQRAIAQoAiQNAUEADAILIAUhAyAXLQAHIgQhCiAJIQggByALagwCCyAEKAI4CyEPQQAgCSAEKAIUIgAbIQggACAFaiEDIAQoAhghCiAEKAIQIQQgByALaiAPagshACAIIApqIQogBCAMaiEEIBUgDUEBaiIISwRAAn8gFiAIQQN0aikCACIaQgGDpwRAIBpCIIinQf8BcSEYIBpCKIinQQ9xIRMgGkIwiKdB/wFxDAELIBqnIg8oAgwhGCAPKAIIIRMgDygCBAshD0EAIAogExsgGGohCiAEIA9qIQQgAyATaiEDCyAAIBBNDQALIAIgEUEBaiIBIAIoAhgiAEsEf0EIIABBAXQiACABIAAgAUsbIgAgAEEITRsiAEEcbCEBAn8gDgRAIA4gASMFKAIAEQEADAELIAEjBigCABEAAAshDiACIAA2AhggAiAONgIQIAIoAhQiEUEBagUgAQs2AhQgDiARQRxsaiIAIAc2AhggACAGNgIUIAAgDTYCECAAIAk2AgwgACAFNgIIIAAgDDYCBCAAIBc2AgAgC0UNACAHIBBHDQALDAELIABBAkkNACACIAE2AhQgASEADAELCyASIAIpAhA3AwAgEiACKQIYNwMIIAJBIGokAAv3BAIOfwF+IwBBIGsiBiQAIAYgADYCDCAGIwoiCSkDADcCECAGIAkpAwg3AhhBASELAkAgBkEMaiIKIwJBDWoQSiINRQ0AIAooAgQgCigCCEEcbGoiAEEYayICKAIADQAgAEEQaygCAEUNACAAQQxrKAIAIQcgAEE4aygCACIBLQAAQQFxRQRAIAEoAgAiASABKAIkQQN0ayEDCyAAQTBrKQIAIQ8gAEE0aygCACEBIAIgBwR/An8gAygAACICQQFxBEAgASADLQAHIgJqIQggD0IgiKchBCAPpwwBC0EAIA9CIIinIAIoAhQiBRshBCACKAIQIAFqIQggAigCGCECIAUgD6dqC60gAiAEaq1CIIaEIQ9BASECIAdBAUcEQANAAkAgAyACQQN0aiIEKAAAIgFBAXEEQCAELQAHIgEgBC0ABmohDCAELQAFQQ9xIQUgBC0ABCEEDAELQQAgASgCDCABKAIUIgUbIQQgASgCECABKAIEaiEMIAUgASgCCGohBSABKAIYIQELIAUgD6dqrSABIARqQQAgD0IgiKcgBRtqrUIghoQhDyAIIAxqIQggAkEBaiICIAdHDQALCwJ/IAMgB0EDdGoiAigAACIDQQFxBEAgAi0ABUEPcSEBIAItAAQhBSACLQAGDAELIAMoAgwhBSADKAIIIQEgAygCBAshDiABIA+naq1BACAPQiCIpyABGyAFaq1CIIaEIQ8gDiAIagUgAQs2AgAgAEEUayAPNwIACwJAAkACQCANQQFrDgIAAgELA0AgChB4QQFGDQALDAELQQAhCwsgCSAGKQIQNwMAIAkgBikCGDcDCCAGQSBqJAAgCwtQAQN/IwBBIGsiASQAIAEgADYCDCABIwoiACkDADcCECABIAApAwg3AhggAUEMahAeIQMgACABKQIQNwMAIAAgASkCGDcDCCABQSBqJAAgAwuLAQICfwJ+IwBBMGsiASQAIAEgADYCHCABIwoiACgCADYCICABIAApAgQ3AiQgASAAKAIMIgI2AiwgASAAKAIQQQF0NgIYIAEgAjYCFCABIAEpAhQ3AwggAUEcakEAIAEoAgggASgCDBB3IQQgACABKQIgNwMAIAAgASkCKDcDCCABQTBqJAAgBEIAUgtqAgJ/An4jAEEgayIBJAAgASAANgIMIAEjCiIAKAIANgIQIAEgACkCBDcCFCABIAAoAgwiAjYCHCABQQxqIAJBAXRBAEEAEHchBCAAIAEpAhA3AwAgACABKQIYNwMIIAFBIGokACAEQgBSC2MBBH8jAEEgayIBJAAgASAANgIMIAEjCiIAKQMANwIQIAEgACkDCDcCGCABQQxqIQIDQCACEHgiA0EBRg0ACyADQQJGIQQgACABKQIQNwMAIAAgASkCGDcDCCABQSBqJAAgBAtQAQN/IwBBIGsiASQAIAEgADYCDCABIwoiACkDADcCECABIAApAwg3AhggAUEMahAvIQMgACABKQIQNwMAIAAgASkCGDcDCCABQSBqJAAgAwuqAgEEfyMAQTBrIgIkACACIAA2AhwgAiMKIgQpAwA3AiAgAiAEKQMINwIoIAIgBCkDEDcCDCACIAQpAxg3AhQgAiABNgIIIAIgAigCCDYCHCACLwEYIQAgAkEANgIkIAIgADsBLCACKAIgIQAgAigCDCEFAkACQCACKAIQIgEgAigCKEsEQCABQRxsIQMCfyAABEAgACADIwUoAgARAQAMAQsgAyMGKAIAEQAACyEAIAIgATYCKCACIAA2AiAgAigCJCIDRQ0BIAAgAUEcbGogACADQRxsEA4aDAELIAFFDQELIAFBHGwhAyAFBEAgACAFIAMQDRoMAQsgAEEAIAMQEBoLIAIgAigCJCABajYCJCAEIAIpAiA3AwAgBCACKQIoNwMIIAJBMGokAAvZAQIIfwF+IwBB0ABrIgEkACABIwoiAigCADYCSCABQUBrIgMgAigCDEEBdDYCACABIAA2AkwgAigCICEEIAIpAxghCSACKAIUIQUgAigCBCEGIAIoAgghByACKAIQIQggASABKQJINwMYIAEgCDYCRCABIAMpAgA3AxAgASAHNgI8IAEgBkEBdDYCOCABIAU2AiggASAJNwIsIAEgBDYCNCABIAA2AiQgASABKQI4NwMIIAFBJGogAUEIahApIAIgASkCKDcDACACIAEpAjA3AwggAUHQAGokAAtTAQF/IwBBIGsiASQAIAEgADYCDCABIwoiACkDADcCECABIAApAwg3AhggASgCECIABEAgACMHKAIAEQIAIAFBADYCGCABQgA3AhALIAFBIGokAAuaAQEDfyMAQdAAayIBJAAgASMKIgIoAgA2AkggAUFAayIDIAIoAgxBAXQ2AgAgASAANgJMIAEgASkCSDcDGCABIAIoAhA2AkQgASADKQIANwMQIAEgAigCCDYCPCABIAIoAgRBAXQ2AjggASABKQI4NwMIIAFBJGogAUEIahB5IAIgASkCKDcDACACIAEpAjA3AwggAUHQAGokAAvLLQIffwN+IwBBEGsiFiQAIwBBQGoiByQAIAdBADYCPCAHQgA3AiQgB0IANwIcAn8gACgAACICQQFxBEAgAC0ABCEMIAAtAAYhDSAALQAFQQ9xDAELIAIoAgwhDCACKAIEIQ0gAigCCAshCCAHQQA7ATwgByAANgIsIAdB4AEjBigCABEAACICNgIwIAdCgYCAgIABNwI0IAJBADYCGCACQgA3AhAgAiAMNgIMIAIgCDYCCCACIA02AgQgAiAANgIAAn8gASgAACICQQFxBEAgAS0ABCEMIAEtAAYhDSABLQAFQQ9xDAELIAIoAgwhDCACKAIEIQ0gAigCCAshAiAHQQA7ASggByABNgIYIAcoAhwhCCAHKAIkRQRAAn8gCARAIAhB4AEjBSgCABEBAAwBC0Hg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bCEAIAsEQCALIAAjBSgCABEBACELDAELIAAjBigCABEAACELCyALIAxBGGxqIgAgAjYCFCAAIAg2AhAgACAhNwIIIAAgIjcCAAsgDSAHKAIMIgAgACANSRshCANAAkAgCCANIgBGBEAgCCEADAELIABBAWohDSAHKAIIIABBGGxqKAIUIAJNDQELCyAEKAIoIgoEQCACIQggISEiIAEhDCAAIQ0gBCgCCCIPDQELCwJ/IBIoAAAiCEEBcQRAIBItAAVBD3EhAyASLQAEIQIgEi0AByIAIBItAAZqDAELQQAgCCgCDCAIKAIUIgAbIQIgACAIKAIIaiEDIAgoAhghACAIKAIQIAgoAgRqCyEIIAOtIAAgAmqtQiCGhCEhAn8gEygAACICQQFxBEAgEy0AByIAIBMtAAZqIQMgEy0ABCENIBMtAAVBD3EMAQtBACACKAIMIAIoAhQiDBshDSACKAIQIAIoAgRqIQMgAigCGCEAIAwgAigCCGoLrSAAIA1qrUIghoQhIgJAIAMgCEsEQAJAIAFFDQAgCyABQRhsaiIAQQRrIgIoAgAgCEkNACACIAM2AgAgAEEQayAiNwIAIAEhAAwCCwJAIAFBAWoiACARTQ0AQQggEUEBdCICIAAgACACSRsiAiACQQhNG0EYbCECIAsEQCALIAIjBSgCABEBACELDAELIAIjBigCABEAACELCyALIAFBGGxqIgEgAzYCFCABIAg2AhAgASAiNwIIIAEgITcCAAwBCyADIAhPBEAgASEADAELAkAgAUUNACALIAFBGGxqIgBBBGsiAigCACADSQ0AIAIgCDYCACAAQRBrICE3AgAgASEADAELAkAgAUEBaiIAIBFNDQBBCCARQQF0IgIgACAAIAJJGyICIAJBCE0bQRhsIQIgCwRAIAsgAiMFKAIAEQEAIQsMAQsgAiMGKAIAEQAAIQsLIAsgAUEYbGoiASAINgIUIAEgAzYCECABICE3AgggASAiNwIACyAHIAQpAyA3AiwgByAEKAIwNgI8IAcgBCkDKDcCNCAHIAQoAhA2AiggByAEKQMINwIgIAcgBCkDADcCGCAHIAs2AgQgBEHQAGokACAWIAA2AgwgBygCCCIABEAgACMHKAIAEQIACyAHKAIwIgAEQCAAIwcoAgARAgALIAcoAhwiAARAIAAjBygCABECAAsgBygCBCEgIAdBQGskACAgIQEgFigCDARAA0AgASAVQRhsaiIAIAAoAhBBAXY2AhAgACAAKAIUQQF2NgIUIAAgACgCBEEBdjYCBCAAIAAoAgxBAXY2AgwgFUEBaiIVIBYoAgwiAEkNAAsgACEVCyMKIgAgATYCBCAAIBU2AgAgFkEQaiQAC6kBAQN/IwBBEGsiAiQAIAIgACgCECIDNgIMIANBGCMIKAIAEQEAIAAoAgwgACgCEEEYbBANIQMgAigCDARAA0AgAyABQRhsaiIAIAAoAhBBAXY2AhAgACAAKAIUQQF2NgIUIAAgACgCBEEBdjYCBCAAIAAoAgxBAXY2AgwgAUEBaiIBIAIoAgwiAEkNAAsgACEBCyMKIgAgAzYCBCAAIAE2AgAgAkEQaiQAC6cbAiJ/Bn4jAEEwayIFJAAgBSMKIgIoAhhBAXQ2AgwgBSACKAIcQQF0NgIQIAUgAigCIEEBdDYCFCAFIAI1AgAgAjUCBEIhhoQ3AhggBSACNQIIIAI1AgxCIYaENwIgIAUgAjUCECACNQIUQiGGhDcCKCMAQTBrIhEkACAAIh0oAhAEQANAAkAgHSgCDCADQRhsaiIAKAIUIgIgBSgCECIETwRAIAJBf0YNASAAIAUoAhQgAiAEa2oiBDYCFCAAIAAoAgxBACAFKAIkIAAoAggiAiAFKAIgIgZLIgoba0EAIAUoAiwgChtqrUIghiAFKAIoIAIgBmsiBkEAIAIgBk8baq2ENwIIIAQgBSgCFE8NASAAQn83AgggAEF/NgIUDAELIAIgBSgCDCIETQ0AIAAgBDYCFCAAIAUpAhg3AggLAkAgACgCECICIAUoAhAiBE8EQCAAIAUoAhQgAiAEa2oiBDYCECAAIAAoAgRBACAFKAIkIAAoAgAiAiAFKAIgIgZLIgoba0EAIAUoAiwgChtqrUIghiAFKAIoIAIgBmsiBkEAIAIgBk8baq2ENwIAIAQgBSgCFE8NASAAQn83AgAgAEF/NgIQDAELIAIgBSgCDCIETQ0AIAAgBDYCECAAIAUpAhg3AgALIANBAWoiAyAdKAIQSQ0ACwsgEUIANwMoIBFCADcDICARQgA3AxggESAdKQIANwMIIBFBGGohHkEAIQQjAEEwayITJABBwAIjBigCABEAACEJIAUoAgwhACAFKQIYISUgBSgCECECIAUpAiAhJiAFKAIUIQMgCSAFKQIoNwIgIAkgAzYCHCAJICY3AhQgCSACNgIQIAkgJTcCCCAJIAA2AgQgCSARQQhqNgIAQQEhAkEIIRkDQAJ+IAkgAkEBayIVQShsIh9qIgAoAgAiFygAACIDQQFxIgoEQCAXLQAHIgetQiCGISQgFy0ABiEOQQAhICAXLQAFIgxBD3GtIBcxAARCIIaEDAELIAMtAC1BAXEhICADKAIEIQ4gFy0ABSEMIAMpAhQhJCADKAIQIQcgAykCCAshIyAHIA5qIQYCQCAAKAIEIgggBiAKBH8gDEHwAXFBBHYFIAMoAhwLIhpqIgNLBEAgFSECDAELIAApAiAhJiAAKAIcIQsgACgCGCEbIAAoAhQhFCAAKQIIISgCQCAAKAIQIg8gCEcNACAIIAtHDQAgAyAIRw0AIBUhAgwBCyAjQiCIpyEKICOnIQACQCAOIA9PBEAgJqcgACAUayIDQQAgACADTxtqrSAKQQAgGyAAIBRLIgAba0EAICZCIIinIAAbaq1CIIaEISMgCyAPayAOaiEODAELICSnIQMgJEIgiKchFgJAIAggDkkEQCAPIA5rIgYgB08EQEIAISRBACEHDAILIApBACAAIBRPGyAba0EAIAMgFCAAayIAQQAgACAUTRsiAE0bIBZqrUIghiADIABrIgBBACAAIANNG62EISQgByAGayEHDAELIAYgCEYgCCAPRnFFIAYgCE1xDQFBACEcICanIgcgAGsiAUEAIAEgB00bIQFCACEnIAYgD0sEQCAGIA9rIRxBACAKIAMbIBZqIBtBACAjICR8pyIDIBRNG2utQiCGIAMgFGsiBkEAIAMgBk8brYQhJwtCACAmICNCgICAgHCDQgAgACAHTxt9QoCAgIBwgyAnpyIAGyAnfEKAgICAcIMgACABaq2EISQgCyAOayAcaiEHDAELIAshDiAmISMLIBMgFykAACIlNwMQICVCOIinIQMgJUIwiKchBiAlQiiIpyEWICVCIIinIQoCQCAlpyIMQQFxBEAgDCEADAELIAwiACgCAEEBRg0AIAAoAiRBA3RBzABqIgMjBigCABEAACAAIAAoAiRBA3RrIAMQDSIGIAAoAiQiGEEDdGohAEEAIQECQCAYBEADQCAGIAFBA3RqKAAAIgNBAXFFBEAgAyADKAIAQQFqNgIAIAwoAiQhGAsgAUEBaiIBIBhJDQAMAgsACyAMLQAsQcAAcUUNACAMKAIwIQEgEyAMKQJENwMoIBMgDCkCPDcDICATIAwpAjQ3AxggDCgCSCIDQRlPBEAgAyMGKAIAEQAAIgEgDCgCMCAMKAJIEA0aCyAAIAE2AjAgACATKQMYNwI0IAAgEykDIDcCPCAAIBMpAyg3AkQLIABBATYCACATIBMpAxA3AwggHiATQQhqEAogECEDIA0hBiASIRYgBCEKCwJAIABBAXEEQAJAIBpBD0sNACAOQf4BSw0AICNC8P///w+DQgBSDQAgI0IgiKciBEH+AUsNACAkQv////8Pg0IAUg0AICRCIIinQf4BSw0AICOnIBZBcHFyIRYgACEBIAchAyAOIQYgBCEKDAILAn8gHigCBCIEBEAgHiAEQQFrIgQ2AgQgHigCACAEQQN0aigCAAwBC0HMACMGKAIAEQAACyIBQgA3AiAgASAaNgIcIAEgJDcCFCABIAc2AhAgASAjNwIIIAEgDjYCBCABQQE2AgAgASAAQRB2OwEqIAEgAEGA/gNxQQh2OwEoIAEgAS8BLEGA8QNxIABBBHQiBEGABHEgAEEBdkEHcXIgBEGACHFycjsBLAwBCyAAICQ3AhQgACAHNgIQIAAgIzcCCCAAIA42AgQgACEBCwJAIAFBAXEEQCABQRByIQEMAQsgASABLwEsQSByOwEsCyAXIAGtIAatQv8Bg0IwhiADrUI4hoQgFq1C/wGDQiiGhCAKrUL/AYNCIIaEhDcCAAJAIAFBAXENACABKAIkIgAiGkUNAAJ/IAEgAEEDdGsiDSgAACIAQQFxBEAgDS0ABSIAQQ9xrSANLQAHIgQgDS0ABGqtQiCGhCEjIA0tAAYgBGohASAAQQR2DAELIAAoAhhBACAAKAIMIAAoAhQiBBtqrUIghiAEIAAoAghqrYQhIyAAKAIQIAAoAgRqIQEgACgCHAshAAJAIAggACABaksEQCALIQQgFSECDAELICZCACALGyEnIChCACAIGyEkIBStIButQiCGhEIAIA8bISUCQAJAIAEgCEsNACABIAhGIAggD0ZxDQAgCyEEIAgiByELICQiJSEnDAELIAghBCAoISYgDyEHCwJAIAIgGU0NAEEIIBlBAXQiACACIAAgAksbIgAgAEEITRsiGUEobCEAIAkEQCAJIAAjBSgCABEBACEJDAELIAAjBigCABEAACEJCyAJIB9qIgAgJzcCICAAIAs2AhwgACAlNwIUIAAgBzYCECAAICQ3AgggACAINgIEIAAgDTYCAAtBASEMAkAgGkEBRg0AICinIQ4DQCAXKAIAIgcgBygCJEEDdGsgDEEDdGoiFS0ABSELAn8gFSgAACIAQQFxIg0EQCALQQ9xIRggFS0ABCEfIBUtAAciHCAVLQAGagwBC0EAIAAoAgwgACgCFCISGyEfIBIgACgCCGohGCAAKAIYIRwgACgCECAAKAIEagsiIiABaiESICNCIIinISEgI6chEAJAIAggDQR/IAtB8AFxQQR2BSAAKAIcCyASaksEQCACIQAMAQsCQCABIA9NBEAgASAPRw0BICJFDQELICBFDQMgBygCCCAQSQ0DC0IAISdBACELQQAhB0IAISQgASAISQRAIA4gEGsiAEEAIAAgDk0brSAoICNCgICAgHCDQgAgDiAQTRt9QoCAgIBwg4QhJCAIIAFrIQcLIAEgD0kEQCAUIBBrIgBBACAAIBRNG60gGyAhQQAgECAUTxtrrUIghoQhJyAPIAFrIQsLAn8gASAETwRAQgAhI0EADAELICYgI0KAgICAcINCACAmpyIAIBBNG31CgICAgHCDIAAgEGsiDUEAIAAgDU8brYQhIyAEIAFrCyENAn8gCCASSQRAICghJSAIDAELICghJSAIIAggEkYgCCAPRnENABogJiElIAciCyENICQiJyEjIAQLIQQCQCACQQFqIgAgGU0NAEEIIBlBAXQiASAAIAAgAUkbIgEgAUEITRsiGUEobCEBIAkEQCAJIAEjBSgCABEBACEJDAELIAEjBigCABEAACEJCyAJIAJBKGxqIgIgIzcCICACIA02AhwgAiAnNwIUIAIgCzYCECACICQ3AgggAiAHNgIEIAIgFTYCACAAIQIgJSEmCyAQIBhqrSAcIB9qQQAgISAYG2qtQiCGhCEjIBIhASAMQQFqIgwgGkcNAAsgAyEQIAYhDSAWIRIgCiEEIAAhAgwCCyADIRAgBiENIBYhEiAKIQQMAQsgAyEQIAYhDSAWIRIgCiEEIBUhAgsgAg0ACyAJBEAgCSMHKAIAEQIACyARIBEpAgg3AhAgE0EwaiQAIB0gESkDEDcCACARKAIYIgIEQAJAIBEoAhwiBEUNAEEAIQZBACEAIARBBE8EQCAEQXxxIQtBACEKA0AgAiAAQQN0aiIDKAIAIwciBygCABECACADKAIIIAcoAgARAgAgAygCECAHKAIAEQIAIAMoAhggBygCABECACAAQQRqIQAgCkEEaiIKIAtHDQALCyAEQQNxIgRFDQADQCACIABBA3RqKAIAIwcoAgARAgAgAEEBaiEAIAZBAWoiBiAERw0ACwsgAiMHKAIAEQIACyARKAIkIgAEQCAAIwcoAgARAgALIBFBMGokACAFQTBqJAALgAICB38BfiMAQTBrIgEkACMKIgIoAhQhByABIAIoAhxBAXQ2AiwgASACKAIYNgIoIAEgASkCKDcDCCAHQQF0IQYgASkCCCEIAn8gACgAACIDQQFxBEAgAC0ABUEPcSEEIAAtAAQhBSAALQAGDAELIAMoAgwhBSADKAIIIQQgAygCBAshAyABIAA2AiQgASAANgIgIAFBADYCHCABIAMgBmo2AhAgASAEIAinajYCFCABQQAgCEIgiKcgBBsgBWo2AhggAiABKAIcNgIQIAIgASgCFDYCCCACIAEoAiA2AgAgAiABKAIYQQF2NgIMIAIgASgCEEEBdjYCBCABQTBqJAALtQEBBH8jAEEgayIBJAACfyAAKAAAIgJBAXEEQCAALQAFQQ9xIQMgAC0ABCEEIAAtAAYMAQsgAigCDCEEIAIoAgghAyACKAIECyECIAEgADYCHCABIAA2AhggAUEANgIUIAEgBDYCECABIAM2AgwgASACNgIIIwoiACABKAIUNgIQIAAgASgCDDYCCCAAIAEoAhg2AgAgACABKAIQQQF2NgIMIAAgASgCCEEBdjYCBCABQSBqJAALCwAgACABEEhBAkkLCQAgACABEEhFC74CAQZ/IwBBEGsiAyQAIANBADYCDCADIAAoAlw2AgwgACgCQCEAIAMoAgwiAkEYbCIBECYgACABEA0hAQJAIAJFDQAgAkEBRwRAIAJBfnEhBQNAIAEgBEEYbGoiACAAKAIQQQF2NgIQIAAgACgCFEEBdjYCFCAAIAAoAgRBAXY2AgQgACAAKAIMQQF2NgIMIAEgBEEBckEYbGoiACAAKAIQQQF2NgIQIAAgACgCFEEBdjYCFCAAIAAoAgRBAXY2AgQgACAAKAIMQQF2NgIMIARBAmohBCAGQQJqIgYgBUcNAAsLIAJBAXFFDQAgASAEQRhsaiIAIAAoAhBBAXY2AhAgACAAKAIUQQF2NgIUIAAgACgCBEEBdjYCBCAAIAAoAgxBAXY2AgwLIwoiACABNgIEIAAgAjYCACADQRBqJAALNwAgACABQQF2IAIoAgAgAigCBEEBdiADEAggA0H+zwAgAygCAEEBdCIBIAFB/88ASxs2AgAgAAuSygECUH8CfiMAQSBrIiEkACAhQQE2AhwgISABNgIUICEjAkETajYCGAJAIAQEQCAEQQFHBEAgBEF+cSEBA0AgAyAIQRhsaiIUIBQoAhBBAXQ2AhAgFCAUKAIUQQF0NgIUIBQgFCgCBEEBdDYCBCAUIBQoAgxBAXQ2AgwgAyAIQQFyQRhsaiIUIBQoAhBBAXQ2AhAgFCAUKAIUQQF0NgIUIBQgFCgCBEEBdDYCBCAUIBQoAgxBAXQ2AgwgCEECaiEIIAZBAmoiBiABRw0ACwsgBEEBcQRAIAMgCEEYbGoiASABKAIQQQF0NgIQIAEgASgCFEEBdDYCFCABIAEoAgRBAXQ2AgQgASABKAIMQQF0NgIMCyAAIAMgBBA9GiADEDUMAQsgAEEAQQAQPRoLICEgISgCHDYCECAhICEpAhQ3AwggAiELQQAhASMAQaACayIKJAACQCAAIgUoApAJIghFDQAgISgCDEUNACAFICEpAgg3AkggBSAhKAIQNgJQQQAhACAFQQA2AkQgBUIANwJkIAUoAkAhBgJ/IAUoAlwiFARAIAUoAhwhBANAAkAgBiAAQRhsaiIDKAIUIgEgBE0NACABIAMoAhAiAk0NACACIARPBEAgBSADKQIANwIgIAUgAjYCHAsgBSAANgJgQQAMAwsgAEEBaiIAIBRHDQALCyAFIBQ2AmAgBiAUQRhsaiIBQQRrKAIAIQAgAUEQaykCACFVIAVBADYCRCAFIFU3AiAgBSAANgIcIAVCADcCZEEBCyEAIAVBADYCuAogBUEANgKwCiAFQQA2AgAgBSAANgJsIAVBrApqIT0CQAJAAkACQCAFKAL4CQ0AIAUoAvQIKAIAIgIoAgAiAC8BAEEBRw0AIAAoApwBIgEgAigCCCIASQRAIAIgATYCCAwCCyAAIAFGDQELAkAgBSgCWCICRQRAIAUoAvwJRQ0DIAUjASIAKQDLBzcAcSAFIAApANIHNwB4IAVB8QBqIQEMAQsgBSMBIgApAMsHNwBxIAUgACkA0gc3AHggBSgCVEEAIAVB8QBqIgEgAhEDACAFKAL8CUUNAgsDQAJAAkAgAS0AACIAQSJGDQAgAEHcAEYNACAADQEMBAtB3AAgBSgC/AkQDCABLQAAIQALIADAIAUoAvwJEAwgAUEBaiEBDAALAAsCQCAIKAJoRQ0AIAgoAnAiAEUNACAFIAARCwA2AvgJC0EAIQEgBS0AvAoNASALBEAgCygAACIAQQFxRQRAIAAgACgCAEEBajYCAAsgBSALKQIANwKkCiALKAIMIAsoAhAgBSgCQCAFKAJcID0QWyALKQIAIVVBACEAIAVBADYC8AkgBUEANgLoCSAFKALkCSEBIAUoAuwJRQRAAn8gAQRAIAFBgAEjBSgCABEBAAwBC0GAASMGKAIAEQAACyEBIAVBCDYC7AkgBSABNgLkCSAFKALoCSEACyAFIABBAWo2AugJIAEgAEEEdGoiAEIANwIIIAAgVTcCAAJAAkAgBSgC5AkiASAFKALoCSIQQQR0aiIAQRBrKAIAIgZBAXENACAGKAIkIgNFDQAgAEEEaygCACECIAUgEEEBaiIEIAUoAuwJIgBLBH8gAUEIIABBAXQiACAEIAAgBEsbIgAgAEEITRsiAEEEdCMFKAIAEQEAIQEgBSAANgLsCSAFIAE2AuQJIAYoAiQhAyAFKALoCSIQQQFqBSAECzYC6AkgBiADQQN0aykCACFVIAEgEEEEdGoiACACNgIMIABBADYCCCAAIFU3AgAMAQsgBUEANgLwCSAFQQA2AugJCwJAAkACQCAFKAJYIgBFBEAgBSgC/AlFDQIgBSMBIgApAO8CNwBxIAUgAC0A/wI6AIEBIAUgACkA9wI3AHkgBUHxAGohAQwBCyAFIwEiASkA7wI3AHEgBSABLQD/AjoAgQEgBSABKQD3AjcAeSAFKAJUQQAgBUHxAGoiASAAEQMAIAUoAvwJRQ0BCwNAAkACQCABLQAAIgBBIkYNACAAQdwARg0AIAANASAFQfwJaiEQIAUoAvwJIgFFDQQgBSgCkAkhACAKIAUpAKQKNwPAASAKQcABakEAIABBACABEDxBCiAFKAL8CRAMDAQLQdwAIAUoAvwJEAwgAS0AACEACyAAwCAFKAL8CRAMIAFBAWohAQwACwALIAVB/AlqIRALIAUoArAKRQ0BIAVB8QBqIQIDQCAFKAKsCiEAAkAgBSgCWEUEQCAQKAIARQ0BCyAKIAAgDEEYbGopAhA3A6ABIAJBgAgjAUHHAmogCkGgAWoQCxogBSgCWCIABEAgBSgCVEEAIAIgABEDAAsgAiEBIBAoAgBFDQADQAJAAkAgAS0AACIAQSJGDQAgAEHcAEYNACAADQEMAwtB3AAgECgCABAMIAEtAAAhAAsgAMAgECgCABAMIAFBAWohAQwACwALIAxBAWoiDCAFKAKwCkkNAAsMAQsgBUEANgLwCSAFQQA2AugJAkAgBSgCWCICRQRAIAUoAvwJRQ0CIAUjASIAKQDqBzcAcSAFIAAvAPIHOwB5IAVB8QBqIQEMAQsgBSMBIgApAOoHNwBxIAUgAC8A8gc7AHkgBSgCVEEAIAVB8QBqIgEgAhEDACAFKAL8CUUNAQsDQAJAAkAgAS0AACIAQSJGDQAgAEHcAEYNACAARQ0DDAELQdwAIAUoAvwJEAwgAS0AACEACyAAwCAFKAL8CRAMIAFBAWohAQwACwALIAVBADYCnApCACFVQQAhACAFKQOQCkIAUgRAIApBsAFqEHEgCikDsAEhViAKKAK4ASFAIAUgCigCvAE2AowKIEAgBSkDkAoiVSBVQsCEPYAiVULAhD1+fadB6AdsaiIAQYCU69wDayAAIABB/5Pr3ANKIgEbIQAgAa0gVSBWfHwhVQsgBSAANgKICiAFIFU3A4AKIAVBpAlqIT4gBUHkCWohPyAFQfgIaiEZIAVB8QBqIRQDQAJAIAUoAvQIIgAoAgQiDEUEQEEBISZBfyERDAELIAAoAgAhAUEAIRACQANAAkAgASAQQQV0IhhqKAIcDQADQAJAIAUoAlhFBEAgBSgC/AlFDQELIAEgGGooAgAiASkCCCFVIAEvAQAhASAKIAAoAgQ2AoQBIAogATYCiAEgCiBVNwKMASAKIBA2AoABIBRBgAgjAUGfAWogCkGAAWoQCxogBSgCWCIABEAgBSgCVEEAIBQgABEDAAsgFCEBIAUoAvwJRQ0AA0ACQAJAIAEtAAAiAEEiRg0AIABB3ABGDQAgAA0BDAMLQdwAIAUoAvwJEAwgAS0AACEACyAAwCAFKAL8CRAMIAFBAWohAQwACwALQQAhAEEAIS1BACE3QQAhHyMAQdADayIHJAAgEEEFdCINIAUoAvQIKAIAaiIBKAIMIRwgASgCECEqIAEoAgAiASgCBCErIAEvAQAhDyAHQQA2AugCIAdBADYC4AIgB0IANwPYAgJAAkACQCAMQQFHDQACQCAFKALoCSIGRQ0AIAVB5AlqIRogHEEBcUUgHEEAR3EhESAFQfEAaiECIBxBMGohEwNAIBooAgAgBkEEdGoiAUEQaygCACIDBEAgAUEMaygCACEAIAFBBGsoAgAhFSADQQFxIhYEfyAAQRB2Qf8BcSAAQRh2agUgAygCECADKAIEagshQSADQQh2IRIgFgR/IBJB/wFxBSADLwEoCyEBIBUgK0sEQCAHIAM2AoADIAUoAlhFBEAgBSgC/AlFDQQLIAUoApAJIQQjAUHdCWohBgJAAkACQCAWBH8gEkH/AXEFIAMvASgLQf//A3EiAUH+/wNrDgIAAgELIwFB3AlqIQYMAQtBACEGIAQoAgggBCgCBGogAU0NACAEKAI4IAFBAnRqKAIAIQYLIAcgBjYC8AEgAkGACCMBQaoGaiAHQfABahALGiAFKAJYIgEEQCAFKAJUQQAgAiABEQMACyAFKAL8CUUNAwNAAkACQCACLQAAIgZBIkYNACAGQdwARg0AIAYNAQwGC0HcACAFKAL8CRAPIAItAAAhBgsgBsAgBSgC/AkQDyACQQFqIQIMAAsACyBBIBVqQX8gAUH//wNxGyEOAkACQAJAIBUgK0kEQCAFKAJYRQRAIAUoAvwJRQ0CCyAFKAKQCSEAIwFB3QlqIQYCQAJAAkAgFgR/IBJB/wFxBSADLwEoC0H//wNxIgFB/v8Daw4CAAIBCyMBQdwJaiEGDAELQQAhBiAAKAIIIAAoAgRqIAFNDQAgACgCOCABQQJ0aigCACEGCyAHIAY2AoACIAJBgAgjAUGNBmogB0GAAmoQCxogBSgCWCIBBEAgBSgCVEEAIAIgAREDAAsgAiEBIAUoAvwJRQ0BA0ACQAJAIAEtAAAiBkEiRg0AIAZB3ABGDQAgBg0BDAQLQdwAIAUoAvwJEA8gAS0AACEGCyAGwCAFKAL8CRAPIAFBAWohAQwACwALIwFBvAtqIQgCQCAFKADwCSIBRQ0AIAFBAXENACABLQAsQcAAcUUNACAIIAFBMGogASgCJBshCAsgCCgCGCEEAkACQAJAAn8jAUG8C2oiASARRQ0AGiABIBwtACxBwABxRQ0AGiABIBMgHCgCJBsLIgkoAhgiAUEZTwRAIAEgBEcNAiAIKAIAIQggCSgCACEJDAELIAEgBEcNAQsgCCAJIAEQGEUNAQsgBSgCWEUEQCAFKAL8CUUNAwsgBSgCkAkhACMBQd0JaiEGAkACQAJAIBYEfyASQf8BcQUgAy8BKAtB//8DcSIBQf7/A2sOAgACAQsjAUHcCWohBgwBC0EAIQYgACgCCCAAKAIEaiABTQ0AIAAoAjggAUECdGooAgAhBgsgByAGNgLAAiACQYAIIwFBuwVqIAdBwAJqEAsaIAUoAlgiAQRAIAUoAlRBACACIAERAwALIAIhASAFKAL8CUUNAgNAAkACQCABLQAAIgZBIkYNACAGQdwARg0AIAYNAQwFC0HcACAFKAL8CRAPIAEtAAAhBgsgBsAgBSgC/AkQDyABQQFqIQEMAAsACwJAAkACfwJAAkACQAJAIBZFBEAgAy8BLCIBQSBxRQ0BIwFBgwNqDAULIANBEHFFDQEjAUGDA2oMBAsjAUGUB2ogAy8BKEH//wNGDQMaIAFBgARxRQ0BIwFBwAdqDAMLIANBIHFFDQEjAUHAB2oMAgsgAUEYcUUNACMBQYIIagwBCyAFKAKwCiIGIAUoArgKIghNDQEgBSgCrAohBANAIBUgBCAIQRhsaiIBKAIUTwRAIAYgCEEBaiIIRw0BDAMLCyABKAIQIA5PDQEjAUGNCGoLIQAgBSgCWEUEQCAFKAL8CUUNAgsgBSgCkAkhBCMBQd0JaiEGAkACQAJAIBYEfyASQf8BcQUgAy8BKAtB//8DcSIBQf7/A2sOAgACAQsjAUHcCWohBgwBC0EAIQYgBCgCCCAEKAIEaiABTQ0AIAQoAjggAUECdGooAgAhBgsgByAGNgKUAiAHIAA2ApACIAJBgAgjAUHJBmogB0GQAmoQCxogBSgCWCIABEAgBSgCVEEAIAIgABEDAAsgAiEBIAUoAvwJRQ0BA0ACQAJAIAEtAAAiBkEiRg0AIAZB3ABGDQAgBg0BDAQLQdwAIAUoAvwJEA8gAS0AACEGCyAGwCAFKAL8CRAPIAFBAWohAQwACwALIAcgADYChAMgByADNgKAAyAHAn8CQCAWBEAgEkH/AXEhDiAFKAKQCSEEDAELIAUoApAJIQQgA0HEAEEoIAMoAiQbai8BACIOQf7/A0kNACAHQQA6AOACIAdBADYC3AJBAAwBCwJAAkAgBCgCGCIBIA9NBEAgBCgCLCAEKAIwIA8gAWtBAnRqKAIAQQF0aiIBLwEAIhNFBEBBACEGDAMLIAFBAmohCUEAIR0DQCAJQQRqIQYgCS8BAiIRBH8gBiARQQF0aiFCQQAhCANAIAYvAQAgDkYNBCAGQQJqIQYgCEEBaiIIIBFHDQALIEIFIAYLIQlBACEGIB1BAWoiHSATRw0ACwwCCyAEKAIoIAQoAgQgD2xBAXRqIA5BAXRqIQkLIAkvAQAhBgsgByAEKAI0IAZBA3RqIgEtAAA2AtwCIAcgAS0AAToA4AIgAUEIags2AtgCIAcgBykCgAM3A7gCIAUoAlghAQJAIAQgDyAHQbgCaiAHQdgCahA5RQRAIAFFBEAgBSgC/AlFDQILIwFB3QlqIQYCQAJAAkAgFgR/IBJB/wFxBSADLwEoC0H//wNxIgFB/v8Daw4CAAIBCyMBQdwJaiEGDAELQQAhBiAEKAIIIAQoAgRqIAFNDQAgBCgCOCABQQJ0aigCACEGCyMBQd0JaiEBAkACQAJAIA5B/v8Daw4CAAIBCyMBQdwJaiEBDAELQQAhASAEKAIIIAQoAgRqIA5NDQAgBCgCOCAOQQJ0aigCACEBCyAHIAE2ArQCIAcgBjYCsAIgAkGACCMBQdAEaiAHQbACahALGiAFKAJYIgEEQCAFKAJUQQAgAiABEQMACyAFKAL8CUUNAQNAAkACQCACLQAAIgZBIkYNACAGQdwARg0AIAYNAQwEC0HcACAFKAL8CRAPIAItAAAhBgsgBsAgBSgC/AkQDyACQQFqIQIMAAsACwJAIAFFBEAgBSgC/AlFDQELIwFB3QlqIQYCQAJAAkAgFgR/IBJB/wFxBSADLwEoC0H//wNxIgFB/v8Daw4CAAIBCyMBQdwJaiEGDAELQQAhBiAEKAIIIAQoAgRqIAFNDQAgBCgCOCABQQJ0aigCACEGCyAHIAY2AqACIAJBgAgjAUH4BWogB0GgAmoQCxogBSgCWCIBBEAgBSgCVEEAIAIgAREDAAsgBSgC/AlFDQADQAJAAkAgAi0AACIGQSJGDQAgBkHcAEYNACAGDQEMAwtB3AAgBSgC/AkQDyACLQAAIQYLIAbAIAUoAvwJEA8gAkEBaiECDAALAAsgFgRAQQEhJwwKC0EBIScgAyADKAIAQQFqNgIAIAcgBygChAM2AuwCIAcgBygCgAMiAzYC6AIgAw0KDAgLAkAgBSgC5AkiAiAFKALoCSIBQQR0aiIDQRBrKAIAIgZBAXENAANAIAYoAiQiAEUNASADQQRrKAIAIQggAUEBaiIDIAUoAuwJIgRLBEAgAkEIIARBAXQiACADIAAgA0sbIgAgAEEITRsiAEEEdCMFKAIAEQEAIQIgBSAANgLsCSAFIAI2AuQJIAUoAugJIgFBAWohAyAGKAIkIQALIAUgAzYC6AkgBiAAQQN0aykCACFVIAIgAUEEdGoiASAINgIMIAFBADYCCCABIFU3AgAgBSgC5AkiAiAFKALoCSIBQQR0aiIDQRBrKAIAIgZBAXFFDQALCyAaECsMBgsCQCAFKALkCSIBIAUoAugJIgBBBHRqIgRBEGsoAgAiCUEBcQ0AIAkoAiQiDkUNACAEQQRrKAIAIQYgBSAAQQFqIgggBSgC7AkiBEsEfyABQQggBEEBdCIAIAggACAISxsiACAAQQhNGyIAQQR0IwUoAgARAQAhASAFIAA2AuwJIAUgATYC5AkgCSgCJCEOIAUoAugJIgBBAWoFIAgLNgLoCSAJIA5BA3RrKQIAIVUgASAAQQR0aiIBIAY2AgwgAUEANgIIIAEgVTcCAAwDCyAaECsgBSAQEFkaIAUoAvQIKAIAIA1qKAIALwEAIQ8MAgsgDiArTQ0AIAUoAuQJIgEgBSgC6AkiAEEEdGoiBEEQaygCACIJQQFxDQAgCSgCJCIORQ0AIARBBGsoAgAhBiAFIABBAWoiCCAFKALsCSIESwR/IAFBCCAEQQF0IgAgCCAAIAhLGyIAIABBCE0bIgBBBHQjBSgCABEBACEBIAUgADYC7AkgBSABNgLkCSAJKAIkIQ4gBSgC6AkiAEEBagUgCAs2AugJIAkgDkEDdGspAgAhVSABIABBBHRqIgEgBjYCDCABQQA2AgggASBVNwIADAELIBoQKwsgBSgC6AkiBg0BCwsgByADNgKAAwsgB0EANgLoAgsCQCAFKALQCSIDRQ0AAkAgBSgC4AkgK0cNACMBQbwLaiIAIQYCQCAFKADYCSIBRQ0AIAFBAXENACABLQAsQcAAcUUNACAAIAFBMGogASgCJBshBgsjAUG8C2oiACEBAkAgHEUNACAcQQFxDQAgHC0ALEHAAHFFDQAgACAcQTBqIBwoAiQbIQELIAYoAhghAAJAIAEoAhgiAkEZTwRAIAAgAkcNAiAGKAIAIQYgASgCACEBDAELIAAgAkcNAQtBACEnIAYgASACEBgEQEEAIQMMAwsgBUHQCWohESAFKAKQCSENAkACQAJAAkAgA0EBcSITBEAgA0GA/gNxQQh2IQIMAQsgAy8BKCICQf3/A0sNAQsCQAJAIA0oAhgiASAPTQRAIA0oAiwgDSgCMCAPIAFrQQJ0aigCAEEBdGoiAS8BACIORQRAQQAhBgwDCyABQQJqIQhBACEJA0AgCEEEaiEGIAgvAQIiAAR/IAYgAEEBdGohQ0EAIQEDQCAGLwEAIAJGDQQgBkECaiEGIAFBAWoiASAARw0ACyBDBSAGCyEIQQAhBiAJQQFqIgkgDkcNAAsMAgsgDSgCKCANKAIEIA9sQQF0aiACQQF0aiEICyAILwEAIQYLIAcgDSgCNCAGQQN0aiICLQAANgLcAiACLQABIQEgByACQQhqNgLYAiAHIAE6AOACIAcgESkCADcD6AEgDSAPIAdB6AFqIAdB2AJqEDlFDQMgE0UNAQwCCyAHQQA6AOACIAdCADcD2AIgByARKQIANwPgASANIA8gB0HgAWogB0HYAmoQOUUNAwsgAyADKAIAQQFqNgIAIBEoAgAhAwsgBSgC1AkhAAwCC0EAIQNBACEnDAELQQAhA0EAIScLIAcgADYC7AIgByADNgLoAgsgHEEBcUUgHEEAR3EhFiAFQeQJaiEuIAVB2AlqISQgBUHQCWohJiAFQfgIaiEiIAVB8QBqIQIgA0UhBiAQQQV0IS8gBUGICmohEgJAA0AgD0UhEwJAIAcCfwJAA0ACQCAGQQFxRQ0AAkACQCAFKAKQCSgCWCAPQQJ0aigBACIJQf//A3FB//8DRgRAAkACQCAFKAJYIgBFBEAgBSgC/AkNAQwECyACIwFBrQlqIgEpAAA3AAAgAiABKQAeNwAeIAIgASkAGDcAGCACIAEpABA3ABAgAiABKQAINwAIQQAhCCAFKAJUQQAgAiAAEQMAIAUoAvwJRQ0EDAELIAIjAUGtCWoiACkAADcAACACIAApAB43AB4gAiAAKQAYNwAYIAIgACkAEDcAECACIAApAAg3AAgLIAIhAQNAAkACQCABLQAAIgZBIkYNACAGQdwARg0AIAZFDQQMAQtB3AAgBSgC/AkQDyABLQAAIQYLIAbAIAUoAvwJEA8gAUEBaiEBDAALAAsgCUEQdiEdIAUoAvQIKAIAIC9qIgAoAgwhJSAAKAIAIgAoAgwhMCAAKAIIISggACgCBCIEIQAgBSgCHCAERwRAIAUgMDYCJCAFICg2AiAgBSAENgIcIAUoAkAhCEEAIQYCQAJ/IAUoAlwiDgRAA0ACQCAIIAZBGGxqIgMoAhQiACAETQ0AIAAgAygCECIBTQ0AIAEgBCIATwRAIAUgAykCADcCICAFIAE2AhwgASEACyAFIAY2AmAgBSgCREUEQEEAIQYMBQtBACAAIAUoAmQiAUkNAxpBACIGIAAgBSgCaCABak8NAxoMBAsgBkEBaiIGIA5HDQALCyAFIA42AmAgCCAOQRhsaiIBQQRrKAIAIQAgBSABQRBrKQIANwIgIAUgADYCHEEBCyEGIAVBADYCRCAFQgA3AmQLIAVBADYCACAFIAY2AmwLQQAhDiAlQQFxRSAlQQBHcSEVICVBMGohOEEAIQNBACE5QQAhKUEAITpBACE7QQAhLEEAISNBACEeQQAhMUEAITIgEyERAn8CQAJAAkACfwJAA0ACQCAFKAIkITwgBSgCICEgAkAgHUUNAAJAIAUoAlhFBEAgBSgC/AlFDQELIAcgPDYC2AEgByAgNgLUASAHIB02AtABIAJBgAgjAUHNAGogB0HQAWoQCxogBSgCWCIBBEAgBSgCVEEAIAIgAREDAAsgAiEBIAUoAvwJRQ0AA0ACQAJAIAEtAAAiBkEiRg0AIAZB3ABGDQAgBg0BDAMLQdwAIAUoAvwJEA8gAS0AACEGCyAGwCAFKAL8CRAPIAFBAWohAQwACwALIAUQRUEAIQggBSgC+AkCfyAlRQRAQQAhAUEADAELIDggJSgCSCIBQRlJDQAaIDgoAgALIAEgBSgCkAkoAoABEQMAIAUoAvgJIAUgBSgCkAkiASgCaCABKAIQIB1saiABKAJ4EQQAIQ0gBS0AvAoNCgJAIAUoAjQiBg0AIAUoAjxFDQACQCAFKAJgIgEgBSgCXEYNACABRQ0AIAUoAhwgBSgCQCABQRhsaiIBKAIQRw0AIAFBBGsoAgAhBiAFIAFBEGspAgA3AjggBSAGNgI0DAELIAUgBSkCHCJVNwI0IAUgBSgCJDYCPCBVpyEGCyAFKAIoIAZLBEAgBSAFKQI0NwIoIAUgBSgCPDYCMAsgBSgCHEEFQQEgBSgCAEF/RhtqIgEgDiABIA5LGyEOAkAgDUUNACAFKAL4CSACIAUoApAJKAJ8EQEAIR4gHgJ/IwFBvAtqIgEgFUUNABogASAlLQAsQcAAcUUNABogASA4ICUoAiQbCyIBKAIYRgRAIB5BGU8EfyABKAIABSABCyACIB4QGEUhCAsgCEUhMSAFKAI0IhcgAEsNBAJAIBFBAXFFBEAgBSgC9AgoAgAgL2oiDSgCACIGKAKYAUUNBgNAAkAgBi8BkAFFDQAgBigCFCIaRQ0AAn8gGkEBcSIBBEAgBi0AGyAGLwEYIAYtABpBEHRyQYCA/AdxQRB2agwBCyAaKAIQIBooAgRqCw0IIAYoApwBIA0oAghNDQACQCABRQRAIBotAC1BAnENAiAaKAIgDQIMAQsgGkEgcQ0BCyAGKAIQIgYNAQsLIAgNAQwECyAIRQ0DCwJAIAUoAlhFBEAgBSgC/AlFDQELIwFB3QlqIQYCQAJAAkAgBSgCkAkiCCgCbCAFLwEEQQF0ai8BACIBQf7/A2sOAgACAQsjAUHcCWohBgwBC0EAIQYgCCgCCCAIKAIEaiABTQ0AIAgoAjggAUECdGooAgAhBgsgByAGNgLAASACQYAIIwFBlQVqIAdBwAFqEAsaIAUoAlgiAQRAIAUoAlRBACACIAERAwALIAIhASAFKAL8CUUNAANAAkACQCABLQAAIgZBIkYNACAGQdwARg0AIAZFDQQMAQtB3AAgBSgC/AkQDyABLQAAIQYLIAbAIAUoAvwJEA8gAUEBaiEBDAALAAtBACExCyAAIAUoAhxGDQAgBSA8NgIkIAUgIDYCICAFIAA2AhwgBSgCQCEaQQAhBgJAAn8gBSgCXCIbBEADQAJAIBogBkEYbGoiDSgCFCIIIABNDQAgCCANKAIQIgFNDQAgACABTQRAIAUgDSkCADcCICAFIAE2AhwgASEACyAFIAY2AmAgBSgCREUEQEEAIQYMBQtBACAAIAUoAmQiAUkNAxpBACIGIAAgBSgCaCABak8NAxoMBAsgBkEBaiIGIBtHDQALCyAFIBs2AmAgGiAbQRhsaiIBQQRrKAIAIQAgBSABQRBrKQIANwIgIAUgADYCHEEBCyEGIAVBADYCRCAFQgA3AmQLIAVBADYCACAFIAY2AmwLAkAgBSgCWEUEQCAFKAL8CUUNAQsgByA8NgK4ASAHICA2ArQBIAcgCUH//wNxNgKwASACQYAIIwFB9gBqIAdBsAFqEAsaIAUoAlgiAARAIAUoAlRBACACIAARAwALIAIhASAFKAL8CUUNAANAAkACQCABLQAAIgZBIkYNACAGQdwARg0AIAYNAQwDC0HcACAFKAL8CRAPIAEtAAAhBgsgBsAgBSgC/AkQDyABQQFqIQEMAAsACyAFEEUgBSAJQf//A3EgBSgCkAkoAlwRAQAhBgJAIAUoAjQiFw0AIAUoAjxFDQACQCAFKAJgIgAgBSgCXEYNACAARQ0AIAUoAhwgBSgCQCAAQRhsaiIAKAIQRw0AIABBBGsoAgAhFyAFIABBEGspAgA3AjggBSAXNgI0DAELIAUgBSkCHCJVNwI0IAUgBSgCJDYCPCBVpyEXCyAFKAIoIBdLBEAgBSAFKQI0NwIoIAUgBSgCPDYCMAsgBSgCHCIAQQVBASAFKAIAQX9GG2oiASAOIAEgDksbIQ4CQAJAIAZFBEAgEUEBcUUEQCAFKAKQCSgCWCgBACIJQRB2IR0gACAERiFEQQEhESAEIQAgRA0FIAUgMDYCJCAFICg2AiAgBSAANgIcIAUoAkAhDUEAIQYCQAJ/IAUoAlwiGgRAA0ACQCANIAZBGGxqIggoAhQiACAETQ0AIAAgCCgCECIBTQ0AIAEgBCIATwRAIAUgCCkCADcCICAFIAE2AhwgASEACyAFIAY2AmAgBSgCREUEQEEAIQYMBQtBACAAIAUoAmQiAUkNAxpBACIGIAAgBSgCaCABak8NAxoMBAsgBkEBaiIGIBpHDQALCyAFIBo2AmAgDSAaQRhsaiIBQQRrKAIAIQAgBSABQRBrKQIANwIgIAUgADYCHEEBCyEGIAVBADYCRCAFQgA3AmQLIAVBADYCACAFIAY2AmwMBQsgMg0CAkAgBSgCWCIARQRAIAUoAvwJRQ0DIAIjASIAKQCdBzcAACACIAAoALUHNgAYIAIgACkArQc3ABAgAiAAKQClBzcACAwBCyACIwEiASkAnQc3AAAgAiABKAC1BzYAGCACIAEpAK0HNwAQIAIgASkApQc3AAggBSgCVEEAIAIgABEDACAFKAL8CUUNAgsgAiEBA0ACQAJAIAEtAAAiBkEiRg0AIAZB3ABGDQAgBg0BDAQLQdwAIAUoAvwJEA8gAS0AACEGCyAGwCAFKAL8CRAPIAFBAWohAQwACwALQQAhAUEAIDJFDQUaDAYLIAUoAhwhACAFKAIAISMgBSgCKCIDITogBSgCMCI5ITsgBSgCLCIpISwLIAAgA0YEQCAFIAUoAhgRAAAEQCAFQf//AzsBBCAAIQMMBgsgBUEAIAUoAggRBQAgBSgCHCEACyAFKAIkITsgBSgCICEsQQEhMiAAIQNBASERDAELC0EBITELQQEhASAyDQEgBS0AcAshGiAFLwEEIQggBSgAMCEGIAUoACwhESAHIAUoACgiACAEazYCgAMgByARIChrIgNBACADIBFNG60gBiAwQQAgESAoTRtrrUIghoQ3AoQDIAUoADwhBCAFKAA4IQkgByAXIABrNgLwAiAHIAkgEWsiA0EAIAMgCU0brSAEIAZBACAJIBFNG2utQiCGhDcC9AIgDiAXayEJIAUoApAJIQYgAUUNASAGKAJsIAhBAXRqLwEAIQhBACEODAILICwgKWsiAEEAIAAgLE0brSA7IDlBACApICxPG2utQiCGhCFWICkgKGsiAEEAIAAgKU0brSA5IDBBACAoIClPG2utQiCGhCFVIA4gA2shBiADIDprIQMgOiAEayEBAn8gBSgC/AgiAARAIAUgAEEBayIANgL8CCAFKAL4CCAAQQN0aigCAAwBC0HMACMGKAIAEQAACyEIIAcgATYCwAMgB0EBNgLEAyAHIFU3A/ACIAcgAzYCuAMgByBWNwPIAyAHIAY2ArQDIAdBADYCsAMgB0EANgKsAyAHQf//AzsBqAMgByAPOwGmAyAHQQM7AaQDIAdBADYBmgMgB0IANwGSAyAHQgA3AYoDIAdCADcBggMgCCAHKALEAzYCACAIIAcoAsADNgIEIAggBykD8AI3AgggCCAHKAK4AzYCECAIIAcpA8gDNwIUIAggBygCtAM2AhwgCCAHKAKwAzYCICAIIAcoAqwDNgIkIAggBy8BqAM7ASggCCAHLwGmAzsBKiAIIAcvAaQDIgA7ASwgCCAHLwGcAzsBSiAIIAcoAZgDNgFGIAggBykBkAM3AT4gCCAHKQGIAzcBNiAIIAcpAYADNwEuIAggIzYCMCAIIABBGHI7ASwgCCEOIAhBCHYMAgtBACEOIAhFDQAgCCAGLwFkRw0AIAUoAhwgAEcEQCAFIAA2AhwgBSAFKQAsNwIgIAUoAkAhDUEAIQYCQAJ/IAUoAlwiFQRAA0ACQCANIAZBGGxqIhEoAhQiBCAATQ0AIAQgESgCECIDTQ0AIAAgA00EQCAFIBEpAgA3AiAgBSADNgIcIAMhAAsgBSAGNgJgIAUoAkRFBEBBACEGDAULQQAgACAFKAJkIgNJDQMaQQAiBiAAIAUoAmggA2pPDQMaDAQLIAZBAWoiBiAVRw0ACwsgBSAVNgJgIA0gFUEYbGoiA0EEaygCACEAIAUgA0EQaykCADcCICAFIAA2AhxBAQshBiAFQQA2AkQgBUIANwJkCyAFQQA2AgAgBSAGNgJsCyAFEEUgBUEAIAUoApAJKAJgEQEARQRAIAUoApAJIQYMAQsgBSgCkAkhBkEBIQ4gBSgCNCAXRw0AIAUvAQQhGwJAIAYoAhgiACAPTQRAIAYoAiwgBigCMCAPIABrQQJ0aigCAEEBdGoiAC8BACIVRQ0CIABBAmohBEEAIREDQCAEQQRqIQMgBC8BAiIjBH8gAyAjQQF0aiFFQQAhAANAIAMvAQAgG0YNBCADQQJqIQMgAEEBaiIAICNHDQALIEUFIAMLIQQgEUEBaiIRIBVHDQALDAILIAYoAiggBigCBCAPbEEBdGogG0EBdGohBAsgGyAIIAQvAQAbIQgLIAcgBygCiAM2AqgBIAcgBygC+AI2ApgBIAcgBykCgAM3A6ABIAcgBykC8AI3A5ABQQAhFyMAQeAAayINJABBASERQQEhHQJAAkACQAJAIAhB//8DcSIIQf7/A2sOAgECAAsgBigCSCAIQQNsaiIALQABIR0gAC0AACERIAhFIRcgCEH/AUsNASABDQEgCUEPSw0BIAcoAqABIgRB/gFLDQEgBygCpAEiA0EPSw0BIAcoAqgBIgBB/gFLDQEgBygClAENASAHKAKYAUH+AUsNASAHIAQ6AM4DIAcgADoAzAMgByAPOwHKAyAHIAg6AMkDIAcgCUEEdCADcjoAzQMgB0EBQQkgCBtBwABBACAOG3IgEUEBdEECcSAHLQDIA0GAAXFyIB1BAnRycjoAyAMgByAHKAKQAToAzwMMAgtBACERQQAhHQsCfyAiKAIEIgAEQCAiIABBAWsiADYCBCAiKAIAIABBA3RqKAIADAELQcwAIwYoAgARAAALIQAgDUEBNgJcIA0gBygCqAE2AlggDSAHKQKgATcDUCANIAcoApgBNgJIIAcpApABIVUgDUIANwEYIA1CADcBICANQQA2ASggDSBVNwNAIA0gCTYCPCANQQA2AjggDUEANgI0IA0gCDsBMCANIA87AS4gDUIANwEQIA0gHUEBdEH+AXEgEUEBcUGAAkEAIBobQcAAQQAgARtyQYAIQQAgDhtyQQRBACAXG3JycjsBLCAAIA0oAlw2AgAgACANKAJYNgIMIAAgDSkDUDcCBCAAIA0oAkg2AhggACANKQNANwIQIAAgDSgCPDYCHCAAIA0oAjg2AiAgACANKAI0NgIkIAAgDS8BMDsBKCAAIA0vAS47ASogACANLwEsOwEsIAAgDS8BKjsBSiAAIA0oASY2AUYgACANKQEeNwE+IAAgDSkBFjcBNiAAIA0pAQ43AS4gByAANgLIAwsgDUHgAGokACAHLQDOA0EQdCEDIAcvAcwDIUYgBy0AzwMhNyAHKALIAyEIIAcpA8gDIlWnIQ4gAQRAIA4gHjYCSCAOQTBqIQQgHkEZTwRAIAQgHiMGKAIAEQAAIgQ2AgALIAQgAiAeEA0aIA4gDi8BLEH//gNxQYABQQAgMRtyOwEsCyBGIANyIS0gVUIIiKcLIQAgBSgCWEUEQCAFKAL8CUUNAgsgBSgCkAkhASMBQd0JaiEXAkACQAJAIA5BAXEEfyAAQf8BcQUgDi8BKAtB//8DcSIAQf7/A2sOAgACAQsjAUHcCWohFwwBCyABKAI4IABBAnRqKAIAIRcLIAIjAUHzCWoiACkAADcAACACIAApAA03AA0gAiAAKQAINwAIQQAhA0EUIQYCQCAXLQAAIgFFDQADQAJ/AkACQAJAAkACQAJAIAFB/wFxIgBBCWsOBQABAgMEBQsgAiAGakHc6AE7AAAgBkECagwFCyACIAZqQdzcATsAACAGQQJqDAQLIAIgBmpB3OwBOwAAIAZBAmoMAwsgAiAGakHczAE7AAAgBkECagwCCyACIAZqQdzkATsAACAGQQJqDAELIABB3ABGBEAgAiAGakHcuAE7AAAgBkECagwBCyACIAZqIAE6AAAgBkEBagshBiAXIANBAWoiA2otAAAiAUUNASAGQYAISA0ACwtBgAggBmshASACIAZqIUcgByAOQQFxBH8gLUGAgPwHcUEQdiA3agUgDigCECAOKAIEags2AoABIEcgASMBQYUCaiAHQYABahALGiAFKAJYIgAEQCAFKAJUQQAgAiAAEQMACyACIQEgBSgC/AlFDQEDQAJAAkAgAS0AACIGQSJGDQAgBkHcAEYNACAGRQ0EDAELQdwAIAUoAvwJEA8gAS0AACEGCyAGwCAFKAL8CRAPIAFBAWohAQwACwALQQAhCAsgByA3OgDvAiAHIAg2AugCIAcgLTsB7AIgByAtQRB2OgDuAiAFLQC8CgRAQQAhFwwHCwJAIAgEQCAHKALsAiEAIAhBAXFFBEAgCCAIKAIAQQFqNgIACyAWBEAgHCAcKAIAQQFqNgIACyAmKAIABEAgByAmKQIANwN4ICIgB0H4AGoQCgsgJCgCAARAIAcgJCkCADcDcCAiIAdB8ABqEAoLIAUgKzYC4AkgBSAANgLUCSAFIAg2AtAJIAUgKjYC3AkgBSAcNgLYCSAFKAKQCSERIActAOgCQQFxBEAgBy0A6QIhAwwCCyAHKALoAi8BKCIDQf7/A0kNASAHQQA6AOACIAdBADYC3AIgB0EANgLYAgwCCwJAAkAgBSgCkAkiCSgCGCIAIA9NBEAgCSgCLCAJKAIwIA8gAGtBAnRqKAIAQQF0aiIALwEAIgRFBEBBACEGDAMLIABBAmohAEEAIQgDQCAAQQRqIQYgAC8BAiIOBH8gBiAOQQF0aiFIQQAhAQNAIAYvAQBFDQQgBkECaiEGIAFBAWoiASAORw0ACyBIBSAGCyEAQQAhBiAIQQFqIgggBEcNAAsMAgsgCSgCKCAJKAIEIA9sQQF0aiEACyAALwEAIQYLIAcgCSgCNCAGQQN0aiIBLQAANgLcAiABLQABIQAgByABQQhqNgLYAiAHIAA6AOACDAELAkACQCARKAIYIgAgD00EQCARKAIsIBEoAjAgDyAAa0ECdGooAgBBAXRqIgAvAQAiBEUEQEEAIQYMAwsgAEECaiEIQQAhDgNAIAhBBGohBiAILwECIgkEfyAGIAlBAXRqIUlBACEBA0AgBi8BACADRg0EIAZBAmohBiABQQFqIgEgCUcNAAsgSQUgBgshCEEAIQYgDkEBaiIOIARHDQALDAILIBEoAiggESgCBCAPbEEBdGogA0EBdGohCAsgCC8BACEGCyAHIBEoAjQgBkEDdGoiAC0AADYC3AIgByAALQABOgDgAiAHIABBCGo2AtgCCyAFIAUoApwKQQFqIgBBACAAQeQARxsiADYCnAoCQCAADQACQCAFKAKgCiIABEAgACgCAA0BCyAFKQOAClANASAHQcgCahBxIAcpA8gCIlYgBSkDgAoiVVUNACBVIFZVDQEgBygC0AIgEigCAEwNAQtBACEXIAcoAugCRQ0GIAcgBykD6AI3A2ggIiAHQegAahAKDAYLAkAgBygC3AIiDUUNAEEAIQNBfyEJIAcoAugCIQQgBygC2AIhDgNAIA4gA0EDdGoiAS4BBCEVIAEvAQIhAAJAAkACQAJAAkACQAJAIAEtAAAOBAABAgMGCyAVQYACcQ0FIAUoAlghASAVQQFxIg4EQAJAIAFFBEAgDyEAIAUoAvwJRQ0OIAIjAUGhCWoiACkAADcAACACIAAoAAg2AAgMAQsgAiMBQaEJaiIAKQAANwAAIAIgACgACDYACCAFKAJUQQAgAiABEQMAIA8hACAFKAL8CUUNDQsDQAJAAkAgAi0AACIGQSJGDQAgBkHcAEYNACAGDQEgDyEADA8LQdwAIAUoAvwJEA8gAi0AACEGCyAGwCAFKAL8CRAPIAJBAWohAgwACwALIAFFBEAgBSgC/AlFDQwLIAcgADYCQCACQYAIIwFBjwJqIAdBQGsQCxogBSgCWCIBBEAgBSgCVEEAIAIgAREDAAsgBSgC/AlFDQsDQAJAAkAgAi0AACIGQSJGDQAgBkHcAEYNACAGRQ0ODAELQdwAIAUoAvwJEA8gAi0AACEGCyAGwCAFKAL8CRAPIAJBAWohAgwACwALIAEvAQYhCCABLQABIREgBSgCWEUEQCAFKAL8CUUNBAsjAUHdCWohBgJAAkACQCAAQf7/A2sOAgACAQsjAUHcCWohBgwBC0EAIQYgBSgCkAkiASgCCCABKAIEaiAATQ0AIAEoAjggAEECdGooAgAhBgsgByARNgJUIAcgBjYCUCACQYAIIwFBHWogB0HQAGoQCxogBSgCWCIBBEAgBSgCVEEAIAIgAREDAAsgAiEBIAUoAvwJRQ0DA0ACQAJAIAEtAAAiBkEiRg0AIAZB3ABGDQAgBg0BDAYLQdwAIAUoAvwJEA8gAS0AACEGCyAGwCAFKAL8CRAPIAFBAWohAQwACwALAkAgBSgCWCIBRQRAIAUoAvwJRQ0DIAIjASIAKADoAjYAACACIAAoAOsCNgADDAELIAIjASIAKADoAjYAACACIAAoAOsCNgADIAUoAlRBACACIAERAwAgBSgC/AlFDQILA0ACQAJAIAItAAAiBkEiRg0AIAZB3ABGDQAgBg0BDAQLQdwAIAUoAvwJEA8gAi0AACEGCyAGwCAFKAL8CRAPIAJBAWohAgwACwALQQEhFwJAIARBAXENACAEKAIkRQ0AIAUgB0HoAmpBACAuEDsLIAcgBykD6AI3A2AgBSAQIAdB4ABqEDogJ0UNCiAuECsMCgsgByAHKQPoAjcDWCAFIBAgB0HYAGoQWEEBIRcMCQsgCSAFIBAgACARIBUgCCANQQFHIARFEFciACAAQX9GGyEJCyADQQFqIgMgDUcNAAsgCUF/Rg0AIAUoAvQIIAkgEBAqIAUoAvwJIgAEQCAFKAL0CCAFKAKQCSAAECQjAUGVC2ogBSgC/AkQGgsgBSgC9AgoAgAgL2ooAgAvAQAhD0EBIQYgBygC6AIiAEUNBSAFKAKQCSETIABBAXEEQCAAQYD+A3FBCHYhAwwDCyAAQcQAQSggACgCJBtqLwEAIgNB/v8DSQ0CIAdBADoA4AIgB0EANgLcAkEADAMLIAcoAugCIg1FBEAgBSgC9AgoAgAgEEEFdGpBAjYCHEEBIRcMBgsgDUEIdiEJAkACfyANQQFxIgRFBEAgDS0ALUEEcUUNAiANLwEoDAELIA1BwABxRQ0BIAlB/wFxCyEAIAUoApAJIhUvAWQiESAAQf//A3FGDQAgEUH+/wNPBEAgB0EAOgDgAiAHQgA3A9gCDAELAkACQCAVKAIYIgAgD00EQCAVKAIsIBUoAjAgDyAAa0ECdGooAgBBAXRqIgAvAQAiA0UEQEEAIQYMAwsgAEECaiEOQQAhHQNAIA5BBGohBiAOLwECIggEfyAGIAhBAXRqIUpBACEBA0AgBi8BACARRg0EIAZBAmohBiABQQFqIgEgCEcNAAsgSgUgBgshDkEAIQYgHUEBaiIdIANHDQALDAILIBUoAiggFSgCBCAPbEEBdGogEUEBdGohDgsgDi8BACEGCyAHIBUoAjQgBkEDdGoiAy0AACIBNgLcAiADLQABIQAgByADQQhqNgLYAiAHIAA6AOACIAFFDQACQCAFKAJYRQRAIAUoAvwJRQ0BCyMBQd0JaiEGAkACQAJAIAQEfyAJQf8BcQUgDS8BKAtB//8DcSIAQf7/A2sOAgACAQsjAUHcCWohBgwBC0EAIQYgFSgCCCAVKAIEaiAATQ0AIBUoAjggAEECdGooAgAhBgsjAUHdCWohAQJAAkACQCARQf7/A2sOAgACAQsjAUHcCWohAQwBC0EAIQEgFSgCCCAVKAIEaiARTQ0AIBUoAjggEUECdGooAgAhAQsgByABNgIkIAcgBjYCICACQYAIIwFBjwNqIAdBIGoQCxogBSgCWCIABEAgBSgCVEEAIAIgABEDAAsgAiEBIAUoAvwJRQ0AA0ACQAJAIAEtAAAiBkEiRg0AIAZB3ABGDQAgBg0BDAMLQdwAIAUoAvwJEA8gAS0AACEGCyAGwCAFKAL8CRAPIAFBAWohAQwACwALIAcgBykD6AIiVTcD8AIgVUIgiKchAQJAIFWnIgRBAXEEQCAEIQAMAQsgBCIAKAIAQQFGDQAgACgCJEEDdEHMAGoiASMGKAIAEQAAIAAgACgCJEEDdGsgARANIgEgACgCJCIDQQN0aiEAQQAhBgJAIAMEQANAIAEgBkEDdGooAAAiCEEBcUUEQCAIIAgoAgBBAWo2AgAgBCgCJCEDCyAGQQFqIgYgA0kNAAwCCwALIAQtACxBwABxRQ0AIAQoAjAhBiAHIAQpAkQ3A5ADIAcgBCkCPDcDiAMgByAEKQI0NwOAAyAEKAJIIgFBGU8EQCABIwYoAgARAAAiBiAEKAIwIAQoAkgQDRoLIAAgBjYCMCAAIAcpA4ADNwI0IAAgBykDiAM3AjwgACAHKQOQAzcCRAsgAEEBNgIAIAcgBykD8AI3AxggIiAHQRhqEAogHyEBC0EBIQZBASEDAkACQAJAIAUoApAJIgQvAWQiCEH+/wNrDgIAAgELQQAhBkEAIQMMAQsgBCgCSCAIQQNsaiIDLQABIQYgAy0AACEDCwJAIABBAXEEQCAAQfkBcSAGQQJ0ciADQQF0akH/AXEgAEGAgHxxIAhBCHRBgP4DcXJyIQAMAQsgACAIOwEoIAAgAC8BLEH8/wNxIAMgBkEBdHJB/wFxcjsBLAsgByAArSABrUIghoQ3A+gCQQAhBiABIR8MAQsLIA9FBEAgByAHKQPoAjcDCCAFIBAgB0EIahA6QQEhFwwFCyAFIBAQWQRAIAUoAvQIKAIAIC9qKAIALwEAIQ8gByAHKQPoAjcDECAiIAdBEGoQCkEBIQYMBAsCQAJAIAUoAlgiAUUEQCAFKAL8CUUNAiACIwEiACkAhwc3AAAgAiAAKQCMBzcABQwBCyACIwEiACkAhwc3AAAgAiAAKQCMBzcABSAFKAJUQQAgAiABEQMAIAUoAvwJRQ0BCwNAAkACQCACLQAAIgZBIkYNACAGQdwARg0AIAYNAQwDC0HcACAFKAL8CRAPIAItAAAhBgsgBsAgBSgC/AkQDyACQQFqIQIMAAsACyAFKAL0CCgCACAQQQV0aiIAIAcpA+gCNwIUQQEhFyAAQQE2AhwgACAAKAIAKAKcATYCCAwECwJAAkAgEygCGCIAIA9NBEAgEygCLCATKAIwIA8gAGtBAnRqKAIAQQF0aiIALwEAIgRFBEBBACEGDAMLIABBAmohCEEAIQ4DQCAIQQRqIQYgCC8BAiIJBH8gBiAJQQF0aiFLQQAhAQNAIAYvAQAgA0YNBCAGQQJqIQYgAUEBaiIBIAlHDQALIEsFIAYLIQhBACEGIA5BAWoiDiAERw0ACwwCCyATKAIoIBMoAgQgD2xBAXRqIANBAXRqIQgLIAgvAQAhBgsgByATKAI0IAZBA3RqIgAtAAA2AtwCIAcgAC0AAToA4AIgAEEIags2AtgCQQAhBgwBCwsCQCAEQQFxDQAgBCgCJEUNACAFIAdB6AJqIA8gLhA7IAUoApAJIA8CfyAHLQDoAkEBcQRAIAcoAugCIQQgBy0A6QIMAQsgBygC6AIiBC8BKAtB//8DcRA2IQALQQAhFyAHKALsAiEIIARBAXFFBEAgBCgCJEEARyEXCyAHIAitQiCGIlYgBK2EIlU3A8gDAkACQAJAIARBAXFFBEAgDiAELQAsQQRxRXMgF3JFDQEgBCEDDAMLIA4gBEEIcUVzIBdyBEAgBCEDDAMLIAQhAwwBCyAHIFU3A/ACIAQoAgBBAUYEQCAEIQMMAQsgBCgCJEEDdEHMAGoiASMGKAIAEQAAIAQgBCgCJEEDdGsgARANIgEgBCgCJCICQQN0aiEDAkAgAgRAQQAhBgNAIAEgBkEDdGooAAAiD0EBcUUEQCAPIA8oAgBBAWo2AgAgBCgCJCECCyAGQQFqIgYgAkkNAAsMAQsgBC0ALEHAAHFFDQAgBCgCMCEGIAcgBCkCRDcDkAMgByAEKQI8NwOIAyAHIAQpAjQ3A4ADIAQoAkgiAUEZTwRAIAEjBigCABEAACIGIAQoAjAgBCgCSBANGgsgAyAGNgIwIAMgBykDgAM3AjQgAyAHKQOIAzcCPCADIAcpA5ADNwJECyADQQE2AgAgByAHKQPwAjcDOCAiIAdBOGoQCiADIQQLAkAgA0EBcQRAIANBd3EgDkEDdHIhAwwBCyAEIAQvASxB+/8DcSAOQQJ0cjsBLAsgByBWIAOthDcDyAMLIAUoAvQIIUwgByAHKQPIAzcDMCBMIBAgB0EwaiAXIABB//8DcRAiQQEhFwJAIANBAXEiAA0AIAMtACxBwABxRQ0AIAUoAvQIIQ8CQCAARQRAIAMoAiQiAARAA0AgAyAAQQN0ayEGIAAhBANAAkACQCAGIARBAWsiBEEDdGoiAigCACIBQQFxDQAgAS0ALEHAAHFFDQAgASgCJCEAIAIoAgQhCCABIQMMAQsgBA0BCwsgAA0ACwsgDygCACEEIANBAXENASADRQ0BIAMgAygCAEEBajYCAAwBCyAPKAIAIQRBACEDCyAEIBBBBXRqIgEoAgwEQCAPKAI0IU0gByABKQIMNwMoIE0gB0EoahAKCyABIAg2AhAgASADNgIMCyAnRQ0AIC4QKwsgB0HQA2okACAXRQ0DIAUoAvwJIgAEQCAFKAL0CCAFKAKQCSAAECQjAUGVC2ogBSgC/AkQGgsCQCAFKAL0CCIAKAIAIgEgGGoiAigCACgCBCIOIDNLDQAgDiAzRiAQQQBHcQ0AIAIoAhwNAgwBCwsgDiEzCyAQQQFqIhAgACgCBCIMSQ0AC0F/IREgDEUEQEEBISYMAgsgDEUhJkEAIQNBACEeA0ACQCAAKAIAIANBBXRqIgQoAhwiAUECRgRAIAAgAxAWIANBAWshAAwBCyAEKAIAIggoApgBIRACQCABQQFGIgZFBEAgCC8BAA0BIAgoAhQNAQsgEEH0A2ohEAsgCCgCnAEiASAEKAIIIgJJBEAgBCABNgIIIAEhAgsgCCgCoAEhH0EAIQAgBgR/QQAFIBAgESAQIBFJGyARIAgvAQAiBBshESAEQQBHCyENIANFDQAgEEHkAGogECAGGyEaIAEgAmtBAWohD0EAIRADQCAFKAL0CCISKAIAIhUgEEEFdCITaiIWKAIAIgEoApgBIQYCQCAWKAIcIglBAUYiCEUEQCAGIQwgAS8BAA0BIAEoAhQNAQsgBkH0A2ohDAsgASgCnAEiACAWKAIIIgRJBEAgFiAANgIIIAAhBAtBASELIAEoAqABIQICQAJAAkACQAJAAkACQAJAAkAgCUEBRg0AIA0gAS8BAEUiC3INACAMIBpJDQEMBQsgDEHkAGogDCAIGyEIAkACQCALIA1xQQFGBEAgCCAaSw0BDAULIAggGkkNASAIIBpNDQMgCCAaayAPbEHADE0NBAsgEigCNCEBIBYoAgwEQCAKIBYpAgw3A0ggASAKQcgAahAKCyAWKAIUBEAgCiAWKQIUNwNAIAEgCkFAaxAKCyAWKAIEIgIEQCACKAIAIgAEfyAAIwcoAgARAgAgAkEANgIIIAJCADcCACAWKAIEBSACCyMHKAIAEQIACyAWKAIAIBJBJGogARAdIBIoAgAgE2oiACAAQSBqIBIoAgQgEEF/c2pBBXQQDhogEiASKAIEQQFrNgIEIBBBAWshECADQQFrIQMMBAsgACAEa0EBaiAaIAhrbEHBDEkNBAsgFSADQQV0IgFqIgYoAgAEfyASKAI0IQIgBigCDARAIAogBikCDDcDeCACIApB+ABqEAoLIAYoAhQEQCAKIAYpAhQ3A3AgAiAKQfAAahAKCyAGKAIEIgQEQCAEKAIAIgAEfyAAIwcoAgARAgAgBEEANgIIIARCADcCACAGKAIEBSAECyMHKAIAEQIACyAGKAIAIBJBJGogAhAdIBIoAgAFIBULIAFqIgAgAEEgaiASKAIEIANBf3NqQQV0EA4aIBIgEigCBEEBazYCBAwFCyACIB9ODQILIBUgA0EFdGohDAJAIAkNACAMKAIcDQAgAS8BACILIAwoAgAiAi8BAEcNACABKAIEIAIoAgRHDQAgBiACKAKYAUcNACMBQbwLaiEIIAwoAAwhBAJAIBYoAAwiAEUNACAAQQFxDQAgAC0ALEHAAHFFDQAgCCAAQTBqIAAoAiQbIQgLIwFBvAtqIgAhCQJAIARFDQAgBEEBcQ0AIAQtACxBwABxRQ0AIAAgBEEwaiAEKAIkGyEJCyAIKAIYIQACQCAJKAIYIgRBGU8EQCAAIARHDQIgCCgCACEIIAkoAgAhCQwBCyAAIARHDQELIAggCSAEEBgNACACLwGQAQRAQQAhAQNAIBIoAjQhBiAWKAIAIU4gCiACIAFBBHRqIgApAhg3A1ggCiAAKQIQNwNQIE4gCkHQAGogBhAjIAFBAWoiASAMKAIAIgIvAZABSQ0ACyAWKAIAIgEvAQAhCwsgC0H//wNxDQMgFiABKAKcATYCCAwDCyAKIAwpAhg3A9gBIAogDEEQaiILKQIANwPQASAKIAwpAgg3A8gBIAogDCkCADcDwAEgDCAWKQIANwIAIAwgFikCCDcCCCALIBYpAhA3AgAgDCAWKQIYNwIYIBIoAgAgE2oiACAKKQPAATcCACAAIAopA8gBNwIIIAAgCikD0AE3AhAgACAKKQPYATcCGAtBASEeDAMLIAkNAiAVIANBBXRqIgwoAhwNAiABLwEAIgsgDCgCACICLwEARw0CIAEoAgQgAigCBEcNAiAGIAIoApgBRw0CIwFBvAtqIQggDCgADCEEAkAgFigADCIARQ0AIABBAXENACAALQAsQcAAcUUNACAIIABBMGogACgCJBshCAsjAUG8C2oiACEJAkAgBEUNACAEQQFxDQAgBC0ALEHAAHFFDQAgACAEQTBqIAQoAiQbIQkLIAgoAhghAAJAIAkoAhgiBEEZTwRAIAAgBEcNBCAIKAIAIQggCSgCACEJDAELIAAgBEcNAwsgCCAJIAQQGA0CIAIvAZABBEBBACEBA0AgEigCNCEGIBYoAgAhTyAKIAIgAUEEdGoiACkCGDcDaCAKIAApAhA3A2AgTyAKQeAAaiAGECMgAUEBaiIBIAwoAgAiAi8BkAFJDQALIBYoAgAiAS8BACELCyALQf//A3ENACAWIAEoApwBNgIICyASIAMQFgtBASEeIANBAWsiAyEQCyAQQQFqIhAgA0kNAAsgAyEACyAAQQFqIgMgBSgC9AgiACgCBCIXSQ0ACyAXQQZLBEADQCAAQQYQFiAFKAL0CCIAKAIEIhdBBksNAAtBASEeC0EAIQRBACEBIBcEQANAAkAgBEEFdCIkIAUoAvQIIgAoAgBqKAIcQQFHBEBBASEBDAELAkACQCABQQFxDQAgBSgCmApBBUsNACAFKAJYRQRAIAUoAvwJRQ0CCyAKIAQ2AjAgFEGACCMBQTtqIApBMGoQCxogBSgCWCIABEAgBSgCVEEAIBQgABEDAAsgFCEBIAUoAvwJRQ0BA0ACQAJAIAEtAAAiAEEiRg0AIABB3ABGDQAgAA0BDAQLQdwAIAUoAvwJEAwgAS0AACEACyAAwCAFKAL8CRAMIAFBAWohAQwACwALIAAgBBAWIBdBAWshFyAEQQFrIQQMAQsgBSgC9AgoAgAgJGoiASgCACIAKAKYASERAkAgASgCHEEBRwRAIAAvAQANASAAKAIUDQELIBFB9ANqIRELIAFBADYCHCABKQIUIVUgAUEANgIUIAogVTcD4AEgBSgC9AgoAgQhHyAFIARBABBaGiAEIAUoAvQIIgEoAgQiI0kEQCABKAIAICRqKAIAIgAoAgwhFiAAKAIIISogACgCBCEGIFVCCIinIRggVachCUEAIQwgBCEIA0AgBSgC9AghAAJAIAxBAXEEQEEBIQwMAQsgBSgCkAkiDCgCDCIBQf7/A3FFBEBBACEMDAELIAhBBXQiGiAAKAIAaigCAC8BACEbQQEhAAJAAkADQAJAIABB/f8DSw0AIAwoAhghEgJ/IAAgAUkEQAJAAkAgEiAbTQRAIAwoAiwgDCgCMCAbIBJrQQJ0aigCAEEBdGoiAS8BACITRQRAQQAhAQwDCyABQQJqIQJBACEPA0AgAkEEaiEBIAIvAQIiDQR/IAEgDUEBdGohUEEAIRADQCAAIAEvAQBGDQQgAUECaiEBIBBBAWoiECANRw0ACyBQBSABCyECQQAhASAPQQFqIg8gE0cNAAsMAgsgDCgCKCAMKAIEIBtsQQF0aiAAQQF0aiECCyACLwEAIQELIAwoAjQgAUEDdGoiAi0AACIBRQ0CIAIgAUEDdGoiAS0AAA0CIBsgAUEIaiIBQQZrLwEAIAFBBGstAABBAXEbDAELAkAgEiAbTQRAIAwoAiwgDCgCMCAbIBJrQQJ0aigCAEEBdGoiAS8BACITRQ0DIAFBAmohAkEAIQ8DQCACQQRqIQEgAi8BAiINBH8gASANQQF0aiFRQQAhEANAIAAgAS8BAEYNBCABQQJqIQEgEEEBaiIQIA1HDQALIFEFIAELIQIgD0EBaiIPIBNHDQALDAMLIAwoAiggDCgCBCAbbEEBdGogAEEBdGohAgsgAi8BAAsiFUH//wNxIgFFDQAgASAbRg0AAkAgCUEBcQRAIBhB/wFxIQMMAQsgCigC4AEiCUEIdiEYIAlBxABBKCAJKAIkG2ovAQAiA0H9/wNLDQELAkACQCABIBJPBEAgDCgCLCAMKAIwIAEgEmtBAnRqKAIAQQF0aiIBLwEAIg1FBEBBACEBDAMLIAFBAmohD0EAIQIDQCAPQQRqIQEgDy8BAiISBH8gASASQQF0aiFSQQAhEANAIAEvAQAgA0YNBCABQQJqIQEgEEEBaiIQIBJHDQALIFIFIAELIQ9BACEBIAJBAWoiAiANRw0ACwwCCyAMKAIoIAwoAgQgAWxBAXRqIANBAXRqIQ8LIA8vAQAhAQsgDCgCNCABQQN0aiIBLQAARQ0AIAEtAAhBAUcNAAJAIAUoAhwgBkYEQCAFKAJcIQMgBSgCYCEBIAYhDAwBCyAFIBY2AiQgBSAqNgIgIAUgBjYCHCAFKAJAIQxBACEBAkACfyAFKAJcIgMEQANAAkAgDCABQRhsaiIJKAIUIg8gBk0NACAPIAkoAhAiAk0NACACIAYiDE8EQCAFIAkpAgA3AiAgBSACNgIcIAIhDAsgBSABNgJgIAUoAkRFBEBBACEQDAULQQAgDCAFKAJkIgJJDQMaQQAiECAMIAUoAmggAmpPDQMaDAQLIAFBAWoiASADRw0ACwsgBSADNgJgIAwgA0EYbGoiAUEEaygCACEMIAUgAUEQaykCADcCICAFIAw2AhwgAyEBQQELIRAgBUEANgJEIAVCADcCZAsgBUEANgIAIAUgEDYCbAsCfwJAIAEgA0YNACABRQ0AIAwgBSgCQCABQRhsaiIBKAIQRw0AIAFBBGsoAgAhDyAFIAFBEGspAgAiVTcCOCAFIA82AjQgVUIgiKchAiBVpwwBCyAFIAUpAhw3AjQgBSAFKAIkNgI8IAUoADwhAiAFKAA0IQ8gBSgAOAshEgJ/IAooAuABIgFBAXEEQCAKLQDmASAKLQDnAWohGCAKLQDlAUEEdgwBCyABKAIQIAEoAgRqIRggASgCHAshUyAFKAL0CCIgKAIAIRAgICAgKAIEIglBAWoiAyAgKAIIIgFLBH9BCCABQQF0IgEgAyABIANLGyIBIAFBCE0bIgFBBXQhAwJ/IBAEQCAQIAMjBSgCABEBAAwBCyADIwYoAgARAAALIRAgICABNgIIICAgEDYCACAgKAIEIglBAWoFIAMLNgIEIBAgCUEFdGoiAyAQIBpqIgEpAgA3AgAgAyABKQIYNwIYIAMgASkCEDcCECADIAEpAgg3AgggICgCACAgKAIEIgNBBXRqIg1BIGsoAgAiAQRAIAEgASgClAFBAWo2ApQBCyAWQQAgEiAqTRshDCASICprIgkgEkshAQJAIA1BFGsoAgAiEkUNACASQQFxDQAgEiASKAIAQQFqNgIAICAoAgQhAwsgAiAMayEMQQAgCSABGyESIA8gBmshAiBTIBhqIQkgDUEca0EANgIAQQEhAUEBIRACQAJAAkACQCAAQf//A3FB/v8DayITDgIBAgALIAUoApAJKAJIIABBA2xqIgEtAAEhECABLQAAIQEgAEH/AUsNASACQf4BSw0BIBJBD0sNASAMQf4BSw0BIAlBD0sNASALQYABcSABQQF0QQJxciAQQQJ0ckEBckH/AXEgAEEIdHIhCyAJQQR0IBJyITQgAiE1IAwhNgwCC0EAIQFBACEQCyASrSAMrUIghoQhVQJ/IAUoAvwIIg8EQCAFIA9BAWsiDzYC/AggBSgC+AggD0EDdGooAgAMAQtBzAAjBigCABEAAAshCyAKIAI2ApgCIAogVTcDkAIgCkEANgKIAiAKQQA2AoQCIApBADYCgAIgCiAJNgL8ASAKQQA2AvgBIApBADYC9AEgCiAAOwHwASAKQQA7Ae4BIApBATYCnAIgCiABQQFxIBBBAXRyQf8BcTsB7AEgCkEANgHaASAKQgA3AdIBIApCADcBygEgCkIANwHCASALIAooApwCNgIAIAsgCigCmAI2AgQgCyAKKQOQAjcCCCALIAooAogCNgIQIAsgCigChAI2AhQgCyAKKAKAAjYCGCALIAooAvwBNgIcIAsgCigC+AE2AiAgCyAKKAL0ATYCJCALIAovAfABOwEoIAsgCi8B7gE7ASogCyAKLwHsATsBLCALIAovAdwBOwFKIAsgCigB2AE2AUYgCyAKKQHQATcBPiALIAopAcgBNwE2IAsgCikBwAE3AS4LIANBAWshEgJAIAtBAXEEQCALQSByIQsMAQsgCyALLwEsQYAEcjsBLAsgEkEFdCIMIAUoAvQIIgIoAgBqIg8oAgAhCQJ/IAIoAigiAQRAIAIgAUEBayIBNgIoIAIoAiQgAUECdGooAgAMAQtBpAEjBigCABEAAAsiGCAVOwEAIBhBAmpBAEGSARAQGiAYQgA3ApgBIBhBATYClAEgGEEANgKgAQJAIBgCfwJAIAkEQCAYIAutIDatQv8Bg0IghoQgNK1C/wGDQiiGIDWtQv8Bg0IwhoSENwIUIBggCTYCECAYQQE7AZABIBggCSkCBDcCBCAYIAkoAgw2AgwgGCAJKAKYASIBNgKYASAYIAkoAqABIgM2AqABIBggCSgCnAEiFTYCnAEgC0EBcSINDQFB4gQgCy0ALUECcQ0CGiALKAIgDAILIBhCADcCBCAYQQA2AgwMAgsgC0EadEEfdUHiBHELIAFqNgKYAQJ/IA0EQCA2Qf8BcSECIDVB/wFxIQlBACEQIDRBD3EMAQtBACALKAIMIAsoAhQiARshAiALKAIQIAsoAgRqIQkgCygCGCEQIAEgCygCCGoLIQEgGCAYKAAEIAlqNgIEIBggGCgACCABaq0gAiAQakEAIBgoAAwgARtqrUIghoQ3AggCQCANRQRAQQAhECAYIAsoAiQiAQR/IAsoAjgFQQALIBVqIAsvASxBAXFqIAsvAShB/v8DRmo2ApwBIAFFDQEgCygCPCEQDAELIBggFSALQQF2QQFxajYCnAFBACEQCyAYIAMgEGo2AqABCyAPIBg2AgAgBSASAn8gCi0A4AEiCUEBcQRAIAotAOEBIhgMAQsgCigC4AEiCUEIdiEYIAkoAiRFBEAgCS8BKAwBCyAJLwFEC0H//wNxEFoNAiAFKAKQCSEMCyAAQQFqIgAgDCgCDCIBQf//A3FJDQALQQAhDAwBCwJAIAUoAlgNACAFKAL8CQ0AQQEhDAwBCyMBQd0JaiEBAkACQAJAIBMOAgACAQsjAUHcCWohAQwBC0EAIQEgBSgCkAkiAigCCCACKAIEaiAATQ0AIAIoAjggAEECdGooAgAhAQsgCiAFKAL0CCgCACAMaigCAC8BADYCJCAKIAE2AiAgFEGACCMBQZ4CaiAKQSBqEAsaIAUoAlgiAARAIAUoAlRBACAUIAARAwALQQEhDCAUIQEgBSgC/AlFDQADQAJAAkAgAS0AACIAQSJGDQAgAEHcAEYNACAARQ0DDAELQdwAIAUoAvwJEAwgAS0AACEACyAAwCAFKAL8CRAMIAFBAWohAQwACwALIAUoAvQIIQALIAAoAgAgCEEFdGoiAigCACEDAn8gACgCKCIBBEAgACABQQFrIgE2AiggACgCJCABQQJ0aigCAAwBC0GkASMGKAIAEQAAC0EAQZQBEBAiAEIANwKYASAAQQE2ApQBIABBADYCoAECQCADBEAgAEEAOgAcIAAgAzYCECAAQQE7AZABIAAgAykCBDcCBCAAIAMoAgw2AgwgACADKAKYATYCmAEgACADKAKgATYCoAEgACADKAKcASIBNgKcAQwBCyAAQgA3AgRBACEBIABBADYCDAsgAiAANgIAIAIgATYCCCAfIAhBAWogBCAIRhsiCCAjSQ0ACyAFKAL0CCEBCwJAIB8gI08NACAfIQAgASgCACAkaigCHA0AA0ACQCAFKAL0CCIPKAIAIgEgJGoiEygCHA0AIAEgH0EFdGoiCSgCHA0AIBMoAgAiDC8BACIBIAkoAgAiAy8BAEcNACAMKAIEIAMoAgRHDQAgDCgCmAEgAygCmAFHDQAjAUG8C2ohCyAJKAAMIQYCQCATKAAMIgJFDQAgAkEBcQ0AIAItACxBwABxRQ0AIAsgAkEwaiACKAIkGyELCyMBQbwLaiEIAkAgBkUNACAGQQFxDQAgBi0ALEHAAHFFDQAgCCAGQTBqIAYoAiQbIQgLIAsoAhghAgJAIAgoAhgiBkEZTwRAIAIgBkcNAiALKAIAIQsgCCgCACEIDAELIAIgBkcNAQsgCyAIIAYQGA0AIAMvAZABBH9BACEMA0AgDygCNCEGIBMoAgAhVCAKIAMgDEEEdGoiASkCGDcDGCAKIAEpAhA3AxAgVCAKQRBqIAYQIyAMQQFqIgwgCSgCACIDLwGQAUkNAAsgEygCACIMLwEABSABC0H//wNxRQRAIBMgDCgCnAE2AggLIA8gHxAWCyAAQQFqIgAgI0cNAAsgBSgC9AghAQtBDCMGKAIAEQAAIQAgCkEQNgKUAiAKIAA2ApACIABBADYCCCAAQgA3AgAgCkHAAWogASAEIwJBB2ogCkGQAmpBfxAcIAEoAgAgJGoiACEBIAAoAgQiAgRAIAIoAgAiAAR/IAAjBygCABECACACQQA2AgggAkIANwIAIAEoAgQFIAILIwcoAgARAgALIAEgCigCkAI2AgQCQCAKLQDgAUEBcQ0AIAooAuABKAIkRQ0AIAUgCkHgAWpBACA/EDsLIAogCikD4AE3AwggBSAEIApBCGoQOiAFKAL8CSIABEAgBSgC9AggBSgCkAkgABAkIwFBlQtqIAUoAvwJEBoLQQEhAQsgBEEBaiIEIBdJDQALCyAeRQ0BAkAgBSgCWCIBRQRAIAUoAvwJRQ0DIBQjASIAKQD0BzcAACAUIAAtAPwHOgAIDAELIBQjASIAKQD0BzcAACAUIAAtAPwHOgAIIAUoAlRBACAUIAERAwAgBSgC/AlFDQILIBQhAQNAAkACQCABLQAAIgBBIkYNACAAQdwARg0AIAANASAFKAL8CSIARQ0EIAUoAvQIIAUoApAJIAAQJCMBQZULaiAFKAL8CRAaDAQLQdwAIAUoAvwJEAwgAS0AACEACyAAwCAFKAL8CRAMIAFBAWohAQwACwALQQAhASAFLQC8Cg0CDAMLAkACQCA+KAIAIgBFDQACfyAAQQFxRQRAQeIEIAAtAC1BAnENARogACgCIAwBCyAAQRp0QR91QeIEcQsgEU8NACAFKAL0CBA+DAELAkAgBSgCuAoiACAFKAKwCiICTw0AID0oAgAhAQNAIAEgAEEYbGooAhQgDksNASAFIABBAWoiADYCuAogACACRw0ACwsgJkUNAQsLIAUoApAJIQ4gCiA+KQIANwMAQQAhCCMAQTBrIhMkACAZQQA2AhACQCAKLQAAQQFxDQAgCigCACIAKAIkRQ0AIAAoAgBBAUcNACAZKAIMIQEgGSgCFEUEQAJ/IAEEQCABQcAAIwUoAgARAQAMAQtBwAAjBigCABEAAAshASAZQQg2AhQgGSABNgIMIBkoAhAhCAsgGSAIQQFqNgIQIAEgCEEDdGogCikCADcCACAZKAIQIgtFDQADQCAZIAtBAWsiCzYCEAJAIBkoAgwgC0EDdGopAgAiVqciAy8BQEUNACADQQhrKAIAIQEgAyADKAIkQQN0aygCACIAQQFxBH9BAAUgAC8BQAsgAUEBcQR/QQAFIAEvAUALayIBQQJIDQADQCALIQIgEyBWNwMoIAEiAEEBdiEBQQAhHyADLwEoIQwgAyELA0ACQCALKAIAQQFLDQAgCygCJCIEQQJJDQAgCyAEQQN0ayIGKQIAIlWnIghBAXENACAIKAIkIgRBAkkNACAIKAIAQQFLDQAgCC8BKCAMRw0AIAggBEEDdGsiBCgCACILQQFxDQAgCygCJEECSQ0AIAQoAgQhDyALKAIAQQFLDQAgCy8BKCAMRw0AIAYgC60gD61CIIaENwIAIAggCCgCJEEDdGsgC0EIayIEKQIANwIAIAQgVTcCACAZKAIMIQggGSAZKAIQIglBAWoiBiAZKAIUIgRLBH9BCCAEQQF0IgQgBiAEIAZLGyIEIARBCE0bIgRBA3QhBgJ/IAgEQCAIIAYjBSgCABEBAAwBCyAGIwYoAgARAAALIQggGSAENgIUIBkgCDYCDCAZKAIQIglBAWoFIAYLNgIQIAggCUEDdGogEykDKDcCACATIA82AiwgEyALNgIoIB9BAWoiHyABRw0BCwsgAiAZKAIQIgtJBEADQCAZIAtBAWsiBDYCECATIBkoAgwgBEEDdGopAgAiVTcDKCATIFWnIgQgBCgCJEEDdGspAgAiVTcDICATIFWnQQhrKQIAIlU3AxAgEyBVNwMYIBNBEGogDhAXIBMgEykDIDcDCCATQQhqIA4QFyATIBMpAyg3AwAgEyAOEBcgGSgCECILIAJLDQALCyAAQQNLDQALCyADKAIkIggEQEEAIQsDQAJAIAMgCEEDdGsgC0EDdGopAgAiVaciAEEBcQ0AIAAoAiRFDQAgACgCAEEBRw0AIBkoAgwhCCAZIBkoAhAiBEEBaiIBIBkoAhQiAEsEf0EIIABBAXQiACABIAAgAUsbIgAgAEEITRsiAEEDdCEBAn8gCARAIAggASMFKAIAEQEADAELIAEjBigCABEAAAshCCAZIAA2AhQgGSAINgIMIBkoAhAiBEEBagUgAQs2AhAgCCAEQQN0aiBVNwIAIAMoAiQhCAsgC0EBaiILIAhJDQALIBkoAhAhCwsgCw0ACwsgE0EwaiQAAkACQCAFKAJYIgFFBEAgBSgC/AlFDQIgFCMBQf0HaiIAKAAANgAAIBQgAC0ABDoABAwBCyAUIwFB/QdqIgAoAAA2AAAgFCAALQAEOgAEIAUoAlRBACAUIAERAwAgBSgC/AlFDQELA0ACQAJAIBQtAAAiAEEiRg0AIABB3ABGDQAgAA0BIAUoAvwJIgFFDQMgBSgCkAkhACAKIAUpAKQJNwPAASAKQcABakEAIABBACABEDxBCiAFKAL8CRAMDAMLQdwAIAUoAvwJEAwgFC0AACEACyAAwCAFKAL8CRAMIBRBAWohFAwACwALIAUoAkAhAiAFKAJcIQMgBSkApAkhVSAFKAKQCSEAQRQjBigCABEAACIBIAA2AgggASBVNwIAIAEgA0EYIwgoAgARAQAiADYCDCAAIAIgA0EYbBANGiABIAM2AhAgBUEANgKkCSAFECwMAQsgBRAsCyAKQaACaiQAICFBIGokACABCwsAIAFBAUYgAhAJCz4BAX8jAEEQayICJAAgAiAANgIIIAIjAkESakEAIAEbNgIMIAIgAikCCDcDACAAIAIpAgA3AlQgAkEQaiQAC+wIAgh/AX4jCiEGIwBBEGsiBSQAQQEhA0EBQcAKIwgoAgARAQAiACMCIgFBAmo2AhggACABQQNqNgIUIAAgAUEEajYCECAAIAFBBWo2AgwgACABQQZqNgIIIABCADcCACAAQRxqQQBB2AgQEBogAEEAQRgjBSgCABEBACIBNgJAIAEjAUGkC2oiAikCEDcCECABIAIpAgg3AgggASACKQIANwIAIABBATYCXAJAAn8CQCAAKAJAIgQoAhQiByAAKAIcIgFNDQAgByAEKAIQIgJNDQAgASACTQRAIAAgBCkCADcCICAAIAI2AhwgAiEBC0EAIQMgAEEANgJgIAAoAkRFDQIgACgCZCICIAFNBEAgASAAKAJoIAJqSQ0DCyAAQQA2AmggAEEANgJEIABB5ABqDAELIABBATYCYCAEKQIIIQggAEEANgJoIABBADYCRCAAIAg3AiAgACAHNgIcIABB5ABqC0EANgIACyAAQQA2AqAJIABBADYCACAAIAM2AmwgAEIANwOYCUHAACMGIgEoAgARAAAhAiAAQQQ2AqAJIAAgAjYCmAlBgAIgASgCABEAACEBIABCADcChAkgAEKAgICAgAQ3AvwIIAAgATYC+AggAEGMCWpBADYCACAAQfgIaiIEIQJBAUE4IwgoAgARAQAiAUIANwIAIAFCADcCKCABQgA3AiAgAUIANwIYIAFCADcCECABQgA3AghBgAEjBigCABEAACEDIAFBBDYCCCABIAM2AgAgASgCFEEDTQRAAn8gASgCDCIDBEAgA0HAACMFKAIAEQEADAELQcAAIwYoAgARAAALIQMgAUEENgIUIAEgAzYCDAsgASgCIEEDTQRAAn8gASgCGCIDBEAgA0HgACMFKAIAEQEADAELQeAAIwYoAgARAAALIQMgAUEENgIgIAEgAzYCGAsgASgCLEExTQRAAn8gASgCJCIDBEAgA0HIASMFKAIAEQEADAELQcgBIwYoAgARAAALIQMgAUEyNgIsIAEgAzYCJAsgASACNgI0An8gASgCKCICBEAgASACQQFrIgI2AiggASgCJCACQQJ0aigCAAwBC0GkASMGKAIAEQAACyICQQE7AQAgAkECakEAQZIBEBAaIAJCADcCBCACQQE2ApQBIAJBADYCDCACQgA3ApgBIAJBADYCoAEgASACNgIwIAEQPiAAQgA3AuQJIABBADYCpAkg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ZTolZCwgcm93OiV1LCBjb2w6JXUAcmVjb3Zlcl90b19wcmV2aW91cyBzdGF0ZToldSwgZGVwdGg6JXUALCBzaXplOiV1AHNoaWZ0IHN0YXRlOiV1AHJlY292ZXJfd2l0aF9taXNzaW5nIHN5bWJvbDolcywgc3RhdGU6JXUAZGlmZmVyZW50X2luY2x1ZGVkX3JhbmdlICV1IC0gJXUAYWNjZXB0AHBhcnNlX2FmdGVyX2VkaXQAXHQAaGFzX2NoYW5nZXMAc3dpdGNoIGZyb21fa2V5d29yZDolcywgdG9fd29yZF90b2tlbjolcwBzdGF0ZV9taXNtYXRjaCBzeW06JXMAc2VsZWN0X3NtYWxsZXJfZXJyb3Igc3ltYm9sOiVzLCBvdmVyX3N5bWJvbDolcwBzZWxlY3RfZWFybGllciBzeW1ib2w6JXMsIG92ZXJfc3ltYm9sOiVzAHNlbGVjdF9leGlzdGluZyBzeW1ib2w6JXMsIG92ZXJfc3ltYm9sOiVzAGNhbnRfcmV1c2Vfbm9kZSBzeW1ib2w6JXMsIGZpcnN0X2xlYWZfc3ltYm9sOiVzAHNraXBfdG9rZW4gc3ltYm9sOiVzAGlnbm9yZV9lbXB0eV9leHRlcm5hbF90b2tlbiBzeW1ib2w6JXMAcmV1c2FibGVfbm9kZV9oYXNfZGlmZmVyZW50X2V4dGVybmFsX3NjYW5uZXJfc3RhdGUgc3ltYm9sOiVzAHJldXNlX25vZGUgc3ltYm9sOiVzAHBhc3RfcmV1c2FibGVfbm9kZSBzeW1ib2w6JXMAYmVmb3JlX3JldXNhYmxlX25vZGUgc3ltYm9sOiVzAGNhbnRfcmV1c2Vfbm9kZV8lcyB0cmVlOiVzAGJyZWFrZG93bl90b3Bfb2Zfc3RhY2sgdHJlZTolcwAoJXMAZGV0ZWN0X2Vycm9yAGlzX2Vycm9yAHNraXBfdW5yZWNvZ25pemVkX2NoYXJhY3RlcgBuYW4AXG4AaXNfbWlzc2luZwByZXN1bWVfcGFyc2luZwByZWNvdmVyX2VvZgBpbmYAbmV3X3BhcnNlAGNvbmRlbnNlAGRvbmUAaXNfZnJhZ2lsZQBjb250YWluc19kaWZmZXJlbnRfaW5jbHVkZWRfcmFuZ2UAc2tpcCBjaGFyYWN0ZXI6JWQAY29uc3VtZSBjaGFyYWN0ZXI6JWQAc2VsZWN0X2hpZ2hlcl9wcmVjZWRlbmNlIHN5bWJvbDolcywgcHJlYzolZCwgb3Zlcl9zeW1ib2w6JXMsIG90aGVyX3ByZWM6JWQAc2hpZnRfZXh0cmEAbm9fbG9va2FoZWFkX2FmdGVyX25vbl90ZXJtaW5hbF9leHRyYQBfX1JPT1RfXwBfRVJST1IATkFOAElORgBJTlZBTElEAGxleGVkX2xvb2thaGVhZCBzeW06ACAwMDAwMDAwMDAwMDAQMDAALgAoJXMpAChudWxsKQAoTlVMTCkAKCIlcyIpACdcdCcAJ1xyJwAnXG4nAHNraXAgY2hhcmFjdGVyOiclYycAY29uc3VtZSBjaGFyYWN0ZXI6JyVjJwAnXDAnACIlcyIAKE1JU1NJTkcgAChVTkVYUEVDVEVEIAAlczogAAoKAAAAAAAAAAAAAQAAAAAAAAAAAAAA//////////8AAAAA/////wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB4PDw8AAAAAAAAAAAEAAAABAAAAAgAAAAEAAAACAAAAEhETFBUWFxgZGhscHR4fICERIiMkESUmJygpKissES0uLxAQMBAQEBAQEBAxMjMQNDUQEBERERERERERERERERERERERERERERERERE2ERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERERNxERERE4ETk6Ozw9PhERERERERERERERERERERERERERERERERERERERERERERERERERERERERE/EBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEUBBEUJDREVGR0hJShFLTE1OT1BREFJTVFVWV1hZWltcXRBeX2AQERERYWJjEBAQEBAQEBAQEBERERFkEBAQEBAQEBAQEBAQEBAQERFlEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQERFmZxAQaGkREREREREREREREREREREREREREREREWoREWsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEWxtEBAQEBAQEBAQbhAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQb3BxchAQEBAQEBAQc3R1EBAQEBB2dxAQEBB4EBB5EBAQEBAQEBAQEBAQEBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP//////////////////////////////////////////AAAAAAAAAAD+//8H/v//BwAAAAAABCAE//9/////f//////////////////////////////////D/wMAH1AAAAAAAAAAAAAAIAAAAAAA37xA1///+////////////7///////////////////////wP8///////////////////////////+////fwL//////wEAAAAA/7+2AP///4cHAAAA/wf//////////v/D////////////////7x/+4f+fAAD///////8A4P///////////////wMA//////8HMAT////8/x8AAP///wH/BwAAAAAAAP//3z8AAPD/+AP////////////v/9/h/8///v/vn/n///3F459ZgLDP/wMQ7of5///9bcOHGQJewP8/AO6/+////e3jvxsBAM//AB7un/n///3t458ZwLDP/wIA7Mc91hjH/8PHHYEAwP8AAO/f/f///f/j3x1gB8//AADv3/3///3v498dYEDP/wYA79/9/////+ffXfCAz/8A/Oz/f/z///svf4Bf/8D/DAD+/////3//Bz8g/wMAAAAA1vf//6///ztfIP/zAAAAAAEAAAD/AwAA//7///8f/v8D///+////HwAAAAAAAAAA////////f/n/A////////////z//////vyD///////f///////////89fz3//////z3/////PX89/3//////////Pf//////////BwAAAAD//wAA/////////////z8//v//////////////////////////////////////////////////////////n////v//B////////////8f/Af/fDwD//w8A//8PAP/fDQD////////P//8BgBD/AwAAAAD/A///////////////Af//////B///////////PwD///9//w//AcD/////Px8A//////8P////A/8DAAAAAP///w//////////f/7/HwD/A/8DgAAAAAAAAAAAAAAA////////7//vD/8DAAAAAP//////8////////7//AwD///////9/AP/j//////8//wH//////+cAAAAAAN5vBP///////////////////////////////wAAAACA/x8A//8/P/////8/P/+q////P////////99f3B/PD/8f3B8AAAAAAAAAAAAAAAAAAAKAAAD/HwAAAAAAAAAAAAAAAIT8Lz5Qvf/z4EMAAP//////AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAMD///////8DAAD//////3///////3//////////////////////H3gMAP////+/IP////////+AAAD//38Af39/f39/f3//////AAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADgAAAA/gM+H/7///////////9/4P7/////////////9+D///////7/////////////fwAA////BwAAAAAAAP///////////////////////////////z8AAAAAAAAAAAD///////////////////////////////////////8AAP//////////////////////HwAAAAAAAAAA//////8//x////8PAAD//////3/wj///////////////////AAAAAID//P////////////////n///////98AAAAAACA/7//////AAAA////////DwD//////////y8A/wMAAPzo//////8H/////wcA////H/////////f/AID/A////3////////9/AP8//wP//3/8/////////38FAAA4//88AH5+fgB/f///////9/8A////////////////////B/8D//////////////////////////8PAP//f/j//////w//////////////////P/////////////////8DAAAAAH8A+OD//X9f2/////////////////8DAAAA+P///////////////z8AAP///////////P///////wAAAAAA/w8AAAAAAAAAAAAAAAAAAN//////////////////////HwAA/wP+//8H/v//B8D/////////////f/z8/BwAAAAA/+///3///7f/P/8/AAAAAP///////////////////wcAAAAAAAAAAP///////x8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD///8f////////AQAAAAAA/////wDg////B///////B////z//////D/8+AAAAAAD/////////////////////////P/8D/////w//////D///////AP///////w8AAAAAAAAAAAAAAAAAAAAAAAAA////////fwD//z8A/wAAAAAAAAAAAAAAAAAAAAAAAAA//f////+/kf//PwD//38A////fwAAAAAAAAAA//83AP//PwD///8DAAAAAAAAAAD/////////wAAAAAAAAAAAb/Dv/v//PwAAAAAA////H////x8AAAAA//7//x8AAAD///////8/AP//PwD//wcA//8DAAAAAAAAAAAAAAAAAP///////////wEAAAAAAAD///////8HAP///////wcA//////8A/wMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD///8fgAD//z8AAAAAAAAAAAAAAAAAAAAAAAAA//9/AP//////////PwAAAMD/AAD8////////AQAA////Af8D////////x/9wAP////9HAP//////////HgD/FwAAAAD///v///+fQAAAAAAAAAAAf73/v/8B/////////wH/A++f+f///e3jnxmB4A8AAAAAAAAAAAAAAAAAAAAAAAAA//////////+7B/+DAAAAAP//////////swD/AwAAAAAAAAAAAAAAAAAAAAAAAAAA////////P38AAAA/AAAAAP////////9/EQD/AwAAAAD///////8/Af8DAAAAAAAA////5/8H/wMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/////////AQAAAAAAAAAAAAAAAP///////////wMAgAAAAAAAAAAAAAAAAAAAAAAAAAAA//z///////waAAAA////////538AAP///////////yAAAAAA/////////wH//f////9/fwEA/wMAAPz////8///+fwAAAAAAAAAAAH/7/////3+0ywD/A7/9////f3sB/wMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP//fwD/////////////////////////AwAAAAAAAAAAAAAAAP////////////////9/AAD///////////////////////////////8PAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD//////38AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP//////////fwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/////////wH///9//wMAAAAAAAAAAAAAAAD///8/AAD///////8AAA8A/wP4///g//8AAAAAAAAAAAAAAAAAAAAAAAAAAAAA//////////8AAAAAAAAAAAAAAAAAAAAA////////////h/////////+A//8AAAAAAAAAAAsAAAD/////////////////////////////////////////AP///////////////////////////////////////wcA////fwAAAAAAAAcA8AD/////////////////////////////////////////////////////////////////D/////////////////8H/x//Af9DAAAAAAAAAAAAAAAA/////////////9///////////99k3v/r7/////////+/59/f////e1/8/f//////////////////////////////////////////////////////P/////3///f////3///f////3///f////3/////9/////f//98////////9////52wcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP//////H4A//0MAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//////8P/wP///////////////////////////////8fAAAAAAAAAP//////////jwj/AwAAAAAAAAAAAAAAAAAAAAAAAAAA7////5b+9wqE6paqlvf3Xv/7/w/u+/8PAAAAAAAAAAAAAAAAAAD///8D////A////wMAAAAAAAAAAAAAAAAAACAAAAAJAAAACgAAAA0AAAALAAAADAAAAIUAAAAAIAAAASAAAAIgAAADIAAABCAAAAUgAAAGIAAACCAAAAkgAAAKIAAAKCAAACkgAABfIAAAADAAAAAAAAAAAAAAAAAAABkACgAZGRkAAAAABQAAAAAAAAkAAAAACwAAAAAAAAAAGQARChkZGQMKBwABAAkLGAAACQYLAAALAAYZAAAAGRkZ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AAAAAAAAALTEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAxskAAADbAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADeAAAAAOEAAAAAAAAA5AAAAAAAAAAAAAAA5wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADqAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADtAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4AAAAPAAAAEAAAABEAAAAFAAAAAAAAAAAAAAAUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVAAAAFgAAABgrAAAAAAAAAAAAAAAAAAACAAAAAAAAAAAAAAAAAAAA//////////8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABgKQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';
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

    const cacheFile = path.join(WASM_PARSER_DIR, `tree-sitter-${langName}.wasm`);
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

    const lines = code.split('\n');
    const seen = new Set();
    const blocks = [];

    for (const m of matches) {
      const bodyCap = m.captures.find((c) => c.name === 'body');
      const nameCap = m.captures.find((c) => c.name === 'name');
      if (!bodyCap || !nameCap) continue;
      const rawStartLine = bodyCap.node.startPosition.row + 1;
      const endLine = bodyCap.node.endPosition.row + 1;
      const rawName = String(nameCap.node.text || '').trim().replace(/^[*&s]+/, '');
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
              name = `${clsName}.${rawName}`;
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
              name = `${clsName}.${rawName}`;
              kind = 'method';
            }
            break;
          }
          p = p.parent;
        }
      }

      let decStartLine = rawStartLine;
      if (langName === 'python') {
        const declIndent = (lines[rawStartLine - 1].match(/^\s*/) || [''])[0].length;
        let decIdx = rawStartLine - 1;
        while (
          decIdx > 0 &&
          lines[decIdx - 1].trimStart().startsWith('@') &&
          (lines[decIdx - 1].match(/^\s*/) || [''])[0].length === declIndent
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
      const docComment = [leading.doc, bodyDoc].filter(Boolean).join('\n');

      const key = name + '@' + startLine + '-' + endLine;
      if (seen.has(key)) continue;
      seen.add(key);

      const full = lines.slice(startLine - 1, endLine).join('\n');
      let skeleton = full;
      if (langName === 'python' && kind === 'class') {
        skeleton = buildPythonClassSkeleton(full, startLine);
      } else if (endLine - rawStartLine >= 3) {
        if (langName === 'python') {
          const sigEndIdx = findPythonSignatureEndIdx(lines, rawStartLine - 1);
          const indentStr = (lines[rawStartLine - 1].match(/^\s*/) || [''])[0];
          const sigText = lines.slice(startLine - 1, sigEndIdx + 1).join('\n');
          const foldedLines = Math.max(1, endLine - (sigEndIdx + 1));
          skeleton = foldedLines > 2 ? `${sigText}\n${indentStr}    # ... ${foldedLines} lines folded` : full;
        } else {
          const declOffset = lines.slice(startLine - 1, rawStartLine - 1).join('\n').length;
          const sigIdx = full.indexOf('{', declOffset);
          if (sigIdx !== -1 && kind !== 'interface') {
            skeleton = full.slice(0, sigIdx).trim() + ` { /* ... ${endLine - rawStartLine - 1} lines folded */ }`;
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
            const qualifiedFieldName = enclosingClassName ? `${enclosingClassName}.${rawFieldName}` : rawFieldName;

            const rawStartLine = fieldNode.startPosition.row + 1;
            const endLine = fieldNode.endPosition.row + 1;
            const leading = extractLeadingDoc(lines, rawStartLine);
            const startLine = leading.docStartLine;
            const docComment = leading.doc;
            const key = qualifiedFieldName + '@' + startLine + '-' + endLine;
            if (seen.has(key)) continue;
            seen.add(key);

            const full = lines.slice(startLine - 1, endLine).join('\n');
            let skeleton = full;
            if (endLine - rawStartLine >= 3) {
              const fnBody = valNode.childForFieldName ? valNode.childForFieldName('body') : null;
              if (fnBody && fnBody.type === 'statement_block') {
                const bodyRow = fnBody.startPosition.row;
                const bodyCol = fnBody.startPosition.column;
                const preLines = lines.slice(startLine - 1, bodyRow + 1);
                if (preLines.length > 0) {
                  preLines[preLines.length - 1] = preLines[preLines.length - 1].slice(0, bodyCol);
                  const sigPrefix = preLines.join('\n').trim();
                  const foldedLines = Math.max(1, endLine - (bodyRow + 1) - 1);
                  skeleton = sigPrefix + ` { /* ... ${foldedLines} lines folded */ }`;
                }
              } else {
                const declOffset = lines.slice(startLine - 1, rawStartLine - 1).join('\n').length;
                const sigIdx = full.indexOf('{', declOffset);
                if (sigIdx !== -1) {
                  skeleton = full.slice(0, sigIdx).trim() + ` { /* ... ${endLine - rawStartLine - 1} lines folded */ }`;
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


function maskCommentsAndStrings(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/.*$/gm, (m) => ' '.repeat(m.length))
    .replace(/(?:^|[^\w$.\r\n])#(?![A-Za-z_$][A-Za-z0-9_$]*(?:\s*[:=;(]|\s+in\b)).*$/gm, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\x60(?:\\[\s\S]|[^\x60\\])*\x60/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/"(?:\\.|[^"\\\n])*"/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/'(?:\\.|[^'\\\n])*'/g, (m) => m.replace(/[^\n]/g, ' '));
}

const FIND_BRACE_END_MASK_CACHE = new WeakMap();

function findBraceEnd(lines, startIdx) {
  let maskedLines = FIND_BRACE_END_MASK_CACHE.get(lines);
  if (!maskedLines) {
    maskedLines = maskCommentsAndStrings(lines.join('\n')).split('\n');
    FIND_BRACE_END_MASK_CACHE.set(lines, maskedLines);
  }
  let depth = 0, opened = false, endIdx = startIdx;
  let parenDepth = 0, bracketDepth = 0, angleDepth = 0;
  for (let j = startIdx; j < maskedLines.length; j++) {
    const line = maskedLines[j];
    for (let k = 0; k < line.length; k++) {
      const ch = line[k];
      if (!opened) {
        const next = line[k + 1];
        const prev = line[k - 1];
        if (ch === '(') { parenDepth++; continue; }
        if (ch === ')') { parenDepth = Math.max(0, parenDepth - 1); continue; }
        if (ch === '[') { bracketDepth++; continue; }
        if (ch === ']') { bracketDepth = Math.max(0, bracketDepth - 1); continue; }
        if (ch === '<' && next !== '<' && next !== '=' && next !== '-') { angleDepth++; continue; }
        if (ch === '>' && prev !== '=' && prev !== '-' && prev !== '>' && next !== '>' && next !== '=') { angleDepth = Math.max(0, angleDepth - 1); continue; }
        if (parenDepth > 0 || bracketDepth > 0 || angleDepth > 0) continue;
      }
      if (ch === '{') { depth++; opened = true; }
      else if (ch === '}') depth--;
    }
    endIdx = j;
    if (opened && depth <= 0) break;
    if (!opened && parenDepth === 0 && bracketDepth === 0 && line.trim().endsWith(';')) break;
  }
  return endIdx;
}

function findKotlinExprEndLine(lines, startIdx) {
  let paren = 0, bracket = 0, brace = 0, seenEq = false;
  const maxScan = Math.min(lines.length - 1, startIdx + 40);
  for (let i = startIdx; i <= maxScan; i++) {
    const clean = lines[i]
      .replace(/(["'])(?:\\.|(?!\1).)*\1/g, '""')
      .replace(/\/\/.*$/, '');
    for (let k = 0; k < clean.length; k++) {
      const ch = clean[k];
      if (ch === '(') paren++;
      else if (ch === ')') paren = Math.max(0, paren - 1);
      else if (ch === '[') bracket++;
      else if (ch === ']') bracket = Math.max(0, bracket - 1);
      else if (ch === '{') brace++;
      else if (ch === '}') brace = Math.max(0, brace - 1);
      else if (ch === '=' && paren === 0 && bracket === 0 && brace === 0) seenEq = true;
    }
    const t = clean.trim();
    if (
      paren === 0 &&
      bracket === 0 &&
      brace === 0 &&
      seenEq &&
      t !== '' &&
      !t.endsWith('=') &&
      !t.endsWith(',') &&
      !t.endsWith('.') &&
      !t.endsWith('->') &&
      !t.endsWith('(')
    ) {
      return i;
    }
  }
  return maxScan;
}

function extractBlocks(code, ext, fileName) {
  const e = (ext || '').toLowerCase();
  const targetName = fileName || ('file' + e);
  const extOrName = e ? ('file' + e) : targetName;
  if (DOC_EXT_RE.test(extOrName)) {
    return extractMarkdownFencedBlocks(code, targetName, extractBlocks);
  }
  if (PLAIN_TEXT_CONFIG_EXT_RE.test(extOrName) || isPureDataOrLockFile(targetName)) {
    const cfgLines = code.split('\n');
    const name = path.basename(targetName);
    const skeleton = cfgLines.length > 25 ? cfgLines.slice(0, 20).join('\n') + '\n/* ... ' + (cfgLines.length - 20) + ' lines folded ... */' : code;
    return cfgLines.length > 0 ? [{ name, kind: 'module', startLine: 1, endLine: cfgLines.length, full: code, skeleton }] : [];
  }
  if (e === '.html' || e === '.htm' || e === '.xhtml') {
    const htmlBlocks = extractHtmlBlocks(code, fileName, (innerCode, innerExt) => extractBlocks(innerCode, innerExt || '.js', 'inline' + (innerExt || '.js')));
    if (htmlBlocks && htmlBlocks.length > 0) return htmlBlocks;
  }
  const lines = code.split('\n');
  const blocks = [];
  let prevTopEndLine = 0;
  const jvmTypeStack = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('--') || trimmed.startsWith('/*')) continue;

    let name = null;
    let kind = 'function';
    let m = null;

    if (e === '.py' || e === '.pyw') {
      const pyRes = extractPythonBlocks(lines, i, prevTopEndLine + 1);
      if (pyRes) {
        blocks.push(...pyRes.blocks);
        prevTopEndLine = Math.max(prevTopEndLine, pyRes.endIdx + 1);
        i = pyRes.endIdx;
        continue;
      }
    }

    if (e === '.rb') {
      const rbM = line.match(/^(\s*)(def|class|module)\s+([A-Za-z_][A-Za-z0-9_.:!?]*)/);
      if (rbM) {
        const baseIndent = rbM[1].length;
        const kw = rbM[2];
        const rbName = rbM[3];
        const rbKind = kw === 'def' ? 'function' : kw === 'class' ? 'class' : 'module';
        let endIdx = i;
        for (let j = i + 1; j < lines.length; j++) {
          const endM = lines[j].match(/^(\s*)end\b/);
          if (endM && endM[1].length <= baseIndent) {
            endIdx = j;
            break;
          }
          endIdx = j;
        }
        const leading = extractLeadingDoc(lines, i + 1);
        const minLine = rbKind === 'function' ? 1 : prevTopEndLine + 1;
        const actualStartLine = leading.docStartLine >= minLine ? leading.docStartLine : i + 1;
        const docComment = actualStartLine === leading.docStartLine ? leading.doc : '';
        const full = lines.slice(actualStartLine - 1, endIdx + 1).join('\n');
        const skeleton = (endIdx + 1) - actualStartLine + 1 > 4
          ? (docComment ? docComment + '\n' : '') + line + '\n' + rbM[1] + '  # ... ' + Math.max(1, endIdx - i - 1) + ' lines folded\n' + rbM[1] + 'end'
          : full;
        blocks.push({ name: rbName, kind: rbKind, exported: !rbName.startsWith('_'), startLine: actualStartLine, endLine: endIdx + 1, full, skeleton, docComment });
        if (rbKind === 'function') {
          if (baseIndent === 0) prevTopEndLine = Math.max(prevTopEndLine, endIdx + 1);
          i = endIdx;
        }
        continue;
      }
    }

    if (e === '.sql') {
      const sqlM = line.match(/^CREATE\s+(?:OR\s+REPLACE\s+)?(TABLE|VIEW|FUNCTION|PROCEDURE|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_."\x60]+)/i);
      if (sqlM) {
        const objType = sqlM[1].toUpperCase();
        const sqlName = sqlM[2].replace(/["\x60]/g, '');
        const sqlKind = objType === 'FUNCTION' || objType === 'PROCEDURE' ? 'function' : 'type';
        let endIdx = i;
        for (let j = i; j < lines.length; j++) {
          endIdx = j;
          if (lines[j].includes(';')) break;
        }
        const leading = extractLeadingDoc(lines, i + 1);
        const actualStartLine = leading.docStartLine > prevTopEndLine ? leading.docStartLine : i + 1;
        const docComment = actualStartLine === leading.docStartLine ? leading.doc : '';
        const full = lines.slice(actualStartLine - 1, endIdx + 1).join('\n');
        const skeleton = (endIdx + 1) - actualStartLine + 1 > 6
          ? (docComment ? docComment + '\n' : '') + line + '\n  -- ... ' + (endIdx - i) + ' lines folded'
          : full;
        blocks.push({ name: sqlName, kind: sqlKind, exported: true, startLine: actualStartLine, endLine: endIdx + 1, full, skeleton, docComment });
        prevTopEndLine = endIdx + 1;
        i = endIdx;
        continue;
      }
    }

    if (e === '.go') {
      m = line.match(/^func\s+(?:\([^)]+\)\s+)?([A-Za-z0-9_]+)/);
      if (m) {
        name = m[1];
        kind = 'function';
        const end = findBraceEnd(lines, i);
        const leading = extractLeadingDoc(lines, i + 1);
        const actualStartLine = leading.docStartLine > prevTopEndLine ? leading.docStartLine : i + 1;
        const docComment = actualStartLine === leading.docStartLine ? leading.doc : '';
        const full = lines.slice(actualStartLine - 1, end + 1).join('\n');
        const declOffset = lines.slice(actualStartLine - 1, i).join('\n').length;
        const sigIdx = full.indexOf('{', declOffset);
        const skeleton = (sigIdx === -1 || end - i < 3) ? full : full.slice(0, sigIdx).trim() + ' { /* ... ' + (end - i - 1) + ' lines folded */ }';
        blocks.push({ name, kind, startLine: actualStartLine, endLine: end + 1, full, skeleton, docComment });
        prevTopEndLine = Math.max(prevTopEndLine, end + 1);
        i = end;
        continue;
      }
    }

    if (e === '.rs') {
      m = line.match(/^(?:pub(?:\([^)]+\))?\s+)?(?:async\s+)?(fn|struct|enum|impl|trait)\s+([A-Za-z0-9_]+)/);
      if (m) {
        kind = m[1];
        name = m[2];
        const end = findBraceEnd(lines, i);
        const leading = extractLeadingDoc(lines, i + 1);
        const actualStartLine = leading.docStartLine > prevTopEndLine ? leading.docStartLine : i + 1;
        const docComment = actualStartLine === leading.docStartLine ? leading.doc : '';
        const full = lines.slice(actualStartLine - 1, end + 1).join('\n');
        const declOffset = lines.slice(actualStartLine - 1, i).join('\n').length;
        const sigIdx = full.indexOf('{', declOffset);
        const skeleton = (sigIdx === -1 || end - i < 3) ? full : full.slice(0, sigIdx).trim() + ' { /* ... ' + (end - i - 1) + ' lines folded */ }';
        blocks.push({ name, kind, startLine: actualStartLine, endLine: end + 1, full, skeleton, docComment });
        if (kind !== 'impl') {
          prevTopEndLine = Math.max(prevTopEndLine, end + 1);
          i = end;
        }
        continue;
      }
    }

    if (e === '.java' || e === '.kt' || e === '.kts' || e === '.cs') {
      while (jvmTypeStack.length > 0 && i > jvmTypeStack[jvmTypeStack.length - 1].endIdx) {
        jvmTypeStack.pop();
      }
      const isKt = e === '.kt' || e === '.kts';
      const modPrefix = '(?:(?:public|private|protected|internal|static|final|abstract|override|virtual|async|sealed|data|open|inner|value|inline|noinline|crossinline|operator|infix|tailrec|suspend|expect|actual|annotation|synchronized|native|default|external|transient|volatile)[ \\t]+)*';
      const typeRe = new RegExp('^([ \\t]*)' + modPrefix + '(class|interface|enum|record|struct|object)(?:[ \\t]+([A-Za-z_][A-Za-z0-9_]*))?');
      const ktFunRe = new RegExp('^([ \\t]*)' + modPrefix + 'fun[ \\t]+(?:<[^>]+>[ \\t]+)?(?:[A-Za-z_][A-Za-z0-9_.<>, ?]*\\.)?([A-Za-z_][A-Za-z0-9_]*)[ \\t]*\\(');
      const jvMethodRe = new RegExp('^([ \\t]*)' + modPrefix + '(?:<[^>]+>[ \\t]+)?[A-Za-z_][A-Za-z0-9_<>,\\[\\]?]*[ \\t]+([A-Za-z_][A-Za-z0-9_]*)[ \\t]*\\(');
      const jvmCtrlRe = /^(if|else|for|while|switch|when|catch|return|sizeof|typeof|do|try)$/;

      let rawName = '';
      let isTypeDecl = false;
      const tm = !trimmed.startsWith('return ') ? line.match(typeRe) : null;
      if (tm) {
        isTypeDecl = true;
        const kw = tm[2];
        kind = kw === 'interface' ? 'interface' : kw === 'class' ? 'class' : 'type';
        rawName = tm[3] || (kw === 'object' ? 'Companion' : '');
      } else if (isKt) {
        const km = line.match(ktFunRe);
        if (km) {
          kind = 'function';
          rawName = km[2];
        }
      } else {
        const jm = line.match(jvMethodRe);
        if (jm) {
          kind = 'method';
          rawName = jm[2];
        }
      }

      if (rawName && !jvmCtrlRe.test(rawName)) {
        // Verify declaration actually opens a body '{' or Kotlin single-expression '='
        let hasBrace = false;
        let hasKtExprEq = false;
        let endedWithSemi = false;
        let pDepth = 0;
        const sigText = lines.slice(i, Math.min(lines.length, i + 12)).join('\n');
        const sigClean = maskCommentsAndStrings(sigText);
        for (let pos = 0; pos < sigClean.length; pos++) {
          const ch = sigClean[pos];
          if (ch === '(') pDepth++;
          else if (ch === ')') pDepth = Math.max(0, pDepth - 1);
          else if (ch === '{' && pDepth === 0) { hasBrace = true; break; }
          else if (ch === ';' && pDepth === 0) { endedWithSemi = true; break; }
          else if (isKt && !isTypeDecl && ch === '=' && sigClean[pos + 1] !== '=' && pDepth === 0) {
            hasKtExprEq = true;
            break;
          }
        }
        if ((hasBrace || hasKtExprEq) && !endedWithSemi) {
          const end = hasBrace ? findBraceEnd(lines, i) : findKotlinExprEndLine(lines, i);
          const leading = extractLeadingDoc(lines, i + 1);
          const enclosing = jvmTypeStack.length > 0 ? jvmTypeStack[jvmTypeStack.length - 1] : null;
          if (isTypeDecl) {
            name = rawName;
            jvmTypeStack.push({ name: rawName, endIdx: end });
          } else if (enclosing && i <= enclosing.endIdx) {
            kind = 'method';
            name = enclosing.name + '.' + rawName;
          } else {
            name = rawName;
          }
          const actualStartLine = isTypeDecl
            ? (leading.docStartLine > prevTopEndLine ? leading.docStartLine : i + 1)
            : leading.docStartLine;
          const docComment = actualStartLine === leading.docStartLine ? leading.doc : '';
          const full = lines.slice(actualStartLine - 1, end + 1).join('\n');
          const declOffset = lines.slice(actualStartLine - 1, i).join('\n').length;
          const sigIdx = full.indexOf('{', declOffset);
          const skeleton = (kind === 'interface' || sigIdx === -1 || end - i < 3)
            ? full
            : full.slice(0, sigIdx).trim() + ' { /* ... ' + (end - i - 1) + ' lines folded */ }';
          blocks.push({ name, kind, startLine: actualStartLine, endLine: end + 1, full, skeleton, docComment });
          if (!isTypeDecl) i = end;
          continue;
        }
      }
    }

    if (e === '.c' || e === '.h' || e === '.cpp' || e === '.hpp' || e === '.cc' || e === '.cxx') {
      m = line.match(/^(?:class|struct|enum)\s+([A-Za-z0-9_]+)/);
      if (m) {
        kind = 'class'; name = m[1];
      } else {
        m = line.match(/^\s*(?:(?:inline|static|virtual|explicit|constexpr|friend|extern)\s+)*[A-Za-z_][\w:*&<>\[\]\s]*?(?:\s+[*&\s]*|[*&]+\s*)([*&\s]*[A-Za-z_~][A-Za-z0-9_:~]*(?:::[A-Za-z_~][A-Za-z0-9_]*)?)\s*\(/);
        if (m && !trimmed.startsWith('return ') && !trimmed.startsWith('typedef ') && !line.includes('return ') && !line.includes('typedef ')) {
          const cleanName = m[1].replace(/^[*&\s]+/, '');
          const shortCand = cleanName.includes('::') ? cleanName.split('::').pop() : cleanName;
          const openPos = line.indexOf('(');
          const hasAssignBeforeParen = openPos !== -1 && line.slice(0, openPos).includes('=');
          if (cleanName && !hasAssignBeforeParen && !['if', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'typeof', 'else', 'do', 'typedef'].includes(shortCand)) {
            let parenD = 0, closedParen = false, hasBodyOrSemi = false;
            const maxLook = Math.min(lines.length - 1, i + 10);
            for (let scan = i; scan <= maxLook; scan++) {
              const cleanScan = maskCommentsAndStrings(lines[scan]);
              for (let ci = (scan === i ? openPos : 0); ci < cleanScan.length; ci++) {
                const ch = cleanScan[ci];
                if (ch === '(') parenD++;
                else if (ch === ')') {
                  parenD--;
                  if (parenD === 0) closedParen = true;
                } else if (closedParen && (ch === '{' || ch === ';')) {
                  hasBodyOrSemi = true;
                  break;
                }
              }
              if (hasBodyOrSemi) break;
              if (closedParen && scan > i && cleanScan.trim() === '') break;
            }
            if (closedParen && (hasBodyOrSemi || (i + 1 < lines.length && lines[i + 1].trimStart().startsWith('{')))) {
              name = cleanName;
              kind = 'function';
            }
          }
        }
      }
      if (name) {
        const end = findBraceEnd(lines, i);
        const leading = extractLeadingDoc(lines, i + 1);
        const actualStartLine = leading.docStartLine > prevTopEndLine ? leading.docStartLine : i + 1;
        const docComment = actualStartLine === leading.docStartLine ? leading.doc : '';
        const full = lines.slice(actualStartLine - 1, end + 1).join('\n');
        const declOffset = lines.slice(actualStartLine - 1, i).join('\n').length;
        const sigIdx = full.indexOf('{', declOffset);
        const skeleton = (sigIdx === -1 || end - i < 3) ? full : full.slice(0, sigIdx).trim() + ' { /* ... ' + (end - i - 1) + ' lines folded */ }';
        blocks.push({ name, kind, startLine: actualStartLine, endLine: end + 1, full, skeleton, docComment });
        if (kind !== 'class' && kind !== 'struct') {
          prevTopEndLine = Math.max(prevTopEndLine, end + 1);
          i = end;
        }
        continue;
      }
    }

    m = line.match(/^(?:export\s+(?:default\s+)?)?(?:async\s+)?(function|class|interface|type|enum|const)\s+([A-Za-z0-9_$]+)/);
    if (!m) {
      m = line.match(/^(?:(?:public|protected|private|static|final|abstract)\s+)*(?:function|func)\s+([A-Za-z0-9_$]+)/);
      if (m) { name = m[1]; kind = 'function'; }
    } else {
      name = m[2]; kind = m[1];
    }

    if (name) {
      const isStmtOnly = kind === 'const' || (kind === 'type' && !line.includes('{'));
      const end = isStmtOnly ? findStatementEndLine(lines, i, 'ts') : findBraceEnd(lines, i);
      const leading = extractLeadingDoc(lines, i + 1);
      const actualStartLine = leading.docStartLine > prevTopEndLine ? leading.docStartLine : i + 1;
      const docComment = actualStartLine === leading.docStartLine ? leading.doc : '';
      const full = lines.slice(actualStartLine - 1, end + 1).join('\n');
      const declOffset = lines.slice(actualStartLine - 1, i).join('\n').length;
      const sigIdx = full.indexOf('{', declOffset);
      const isShortConst = kind === 'const' && (end - i + 1) <= 10 && !full.includes('=>');
      const skeleton = (kind === 'interface' || kind === 'type' || isShortConst || sigIdx === -1 || end - i < 4)
        ? full
        : full.slice(0, sigIdx).trim() + ' { /* ... ' + (end - i - 1) + ' lines folded */ }';
      const isExported = line.startsWith('export ');
      blocks.push({ name, kind, exported: isExported, startLine: actualStartLine, endLine: end + 1, full, skeleton, docComment });
      prevTopEndLine = Math.max(prevTopEndLine, end + 1);
      if (kind === 'class' && /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i.test(e)) {
        const classMembers = extractTsClassMembers(lines, i, end, isExported, maskCommentsAndStrings, findBraceEnd, findStatementEndLine, name);
        if (classMembers.length > 0) blocks.push(...classMembers);
        i = end;
      } else if (kind !== 'class' && kind !== 'module') {
        i = end;
      }
    }
  }

  const topConsts = extractTopLevelConstants(code, e, blocks);
  if (topConsts.length > 0) {
    blocks.push(...topConsts);
    blocks.sort((a, b) => a.startLine - b.startLine);
  }

  if (blocks.length === 0 && lines.length > 0) {
    const name = path.basename(fileName || ('file' + e));
    const full = code;
    const skeleton = lines.length > 25 ? lines.slice(0, 20).join('\n') + '\n/* ... ' + (lines.length - 20) + ' lines folded ... */' : full;
    blocks.push({ name, kind: 'module', startLine: 1, endLine: lines.length, full, skeleton });
  }
  for (const b of blocks) {
    if (b.kind !== 'module' && !String(b.name || '').startsWith('<') && !b.defStrength) {
      b.defStrength = 'parsed';
    }
  }
  return blocks;
}


function extractFileHeader(content, maxLines = 50, maxObjectLines = 60) {
  if (!content) return null;
  const lines = String(content).replace(/\r\n/g, '\n').split('\n');
  const limit = Math.min(lines.length, maxLines);
  const funcOrClassStartRe =
    /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?(?:function\*?\s+|class\s+)|^(?:async\s+)?def\s+|^func\s+|^(?:pub(?:\([^)]+\))?\s+)?(?:async\s+)?(?:fn|struct|impl|trait)\s+|^(?:public|private|protected|internal|static|final|abstract|async|override|\s)*(?:class|record)\s+/;
  const importOrTypeOrVarRe =
    /^(?:import\b|export\s+(?:type|interface|const|let|var|enum)\b|type\s+|interface\s+|const\s+|let\s+|var\s+|package\s+|using\s+|from\s+\S+\s+import\b|#include\b|#define\b)/;
  const stripLineNoise = (line) =>
    line.replace(/(['"\x60])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/.*$|#.*$/g, '');

  const countBlockSpan = (startIdx) => {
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
          if (opened && depth <= 0) return j - startIdx + 1;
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
      /^(?:[\w<>[\],*&:.]+\s+)+[A-Za-z_][A-Za-z0-9_]*\s*\([^;]*\)\s*(?:const|override|throws\s+[\w,\s]+)?\s*\{?$/.test(trimmed)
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
      if ((!isImport && span > maxObjectLines) || i + span > limit) break;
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
          (!nextT.startsWith('|') && !nextT.startsWith('&') && !nextT.startsWith('"') && !nextT.startsWith("'"))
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
  return { header: headerLines.join('\n'), endLine: headerLines.length };
}


function findStatementEndLine(lines, startIdx, mode) {
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let inBlockComment = false;
  let pyTripleQuote = null;
  const maxScan = Math.min(lines.length - 1, startIdx + 120);

  for (let j = startIdx; j <= maxScan; j++) {
    const raw = lines[j];
    const len = raw.length;
    let k = 0;
    while (k < len) {
      const ch = raw[k];
      const next = raw[k + 1];
      const next3 = mode === 'py' ? raw.slice(k, k + 3) : '';
      if (pyTripleQuote) {
        if (next3 === pyTripleQuote) { pyTripleQuote = null; k += 3; continue; }
        k++; continue;
      }
      if (inBlockComment) {
        if (ch === '*' && next === '/') { inBlockComment = false; k += 2; continue; }
        k++; continue;
      }
      if (mode === 'py' && ch === '#') break;
      if (mode !== 'py' && ch === '/' && next === '/') break;
      if (mode !== 'py' && ch === '/' && next === '*') { inBlockComment = true; k += 2; continue; }
      if (mode === 'py' && (next3 === '"""' || next3 === "'''")) { pyTripleQuote = next3; k += 3; continue; }
      if (ch === '"' || ch === "'" || (mode === 'ts' && ch === '\x60') || (mode === 'go' && ch === '\x60')) {
        const quote = ch;
        k++;
        while (k < len) {
          if (quote !== '\x60' && raw[k] === '\\') { k += 2; continue; }
          if (raw[k] === quote) { k++; break; }
          k++;
        }
        continue;
      }
      if (ch === '(') parenDepth++;
      else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
      else if (ch === '[') bracketDepth++;
      else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
      else if (ch === '{') braceDepth++;
      else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
      k++;
    }
    if (!inBlockComment && !pyTripleQuote && parenDepth <= 0 && bracketDepth <= 0 && braceDepth <= 0) {
      const trimmedEnd = raw.trimEnd();
      if (trimmedEnd.endsWith('\\')) continue;
      if (trimmedEnd.endsWith('=') && !trimmedEnd.endsWith('=>')) continue;
      return j;
    }
  }
  return maxScan;
}

function extractTopLevelConstants(code, ext, existingBlocks) {
  const e = (ext || '').toLowerCase();
  const lines = String(code || '').replace(/\r\n/g, '\n').split('\n');
  const covered = (existingBlocks || []).map((b) => [b.startLine, b.endLine]);
  const isCovered = (ln) => covered.some(([s, en]) => ln >= s && ln <= en);
  const out = [];

  if (e === '.py' || e === '.pyw') {
    for (let i = 0; i < lines.length; i++) {
      const ln = i + 1;
      if (isCovered(ln)) continue;
      const line = lines[i];
      const m = line.match(/^([A-Z][A-Z0-9_]+|__all__|__version__)\s*(?::\s*[^=\n]+)?=\s*(?!=)/);
      if (!m) continue;
      const leading = typeof extractLeadingDoc === 'function' ? extractLeadingDoc(lines, ln) : { doc: '', docStartLine: ln };
      const startLn = !isCovered(leading.docStartLine) ? leading.docStartLine : ln;
      const doc = startLn === leading.docStartLine ? leading.doc : '';
      const endIdx = findStatementEndLine(lines, i, 'py');
      const endLine = endIdx + 1;
      covered.push([startLn, endLine]);
      const full = lines.slice(startLn - 1, endLine).join('\n');
      const sigPrefix = doc ? doc + '\n' + line : line;
      const skeleton = endLine - ln + 1 <= 8 ? full : sigPrefix + '\n    # ... ' + (endLine - ln) + ' lines folded';
      out.push({ name: m[1], kind: 'const', exported: !m[1].startsWith('_') || m[1] === '__all__', startLine: startLn, endLine, full, skeleton, docComment: doc });
      i = endIdx;
    }
    return out;
  }

  if (e === '.go') {
    for (let i = 0; i < lines.length; i++) {
      const ln = i + 1;
      if (isCovered(ln)) continue;
      const line = lines[i];
      const gm = line.match(/^(const|var)\s*\(/);
      if (gm) {
        const endIdx = findStatementEndLine(lines, i, 'go');
        const endLine = endIdx + 1;
        covered.push([ln, endLine]);
        const names = [];
        for (let j = i + 1; j <= endIdx; j++) {
          const im = lines[j].match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\b/);
          if (im && im[1] !== '_' && im[1] !== 'iota') names.push(im[1]);
        }
        const name = names.length > 0 ? names.slice(0, 4).join(', ') : gm[1] + '_block';
        const full = lines.slice(i, endLine).join('\n');
        const lineCount = endLine - ln + 1;
        const skeleton = lineCount <= 12 ? full : line + '\n\t// ... ' + (lineCount - 2) + ' lines folded\n)';
        out.push({ name, kind: 'const', exported: names.some((n) => /^[A-Z]/.test(n)), startLine: ln, endLine, full, skeleton });
        i = endIdx;
        continue;
      }
      const sm = line.match(/^(const|var)\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
      if (sm) {
        const endIdx = findStatementEndLine(lines, i, 'go');
        const endLine = endIdx + 1;
        covered.push([ln, endLine]);
        const full = lines.slice(i, endLine).join('\n');
        const lineCount = endLine - ln + 1;
        const skeleton = lineCount <= 8 ? full : line + '\n\t// ... ' + (lineCount - 1) + ' lines folded';
        out.push({ name: sm[2], kind: 'const', exported: /^[A-Z]/.test(sm[2]), startLine: ln, endLine, full, skeleton });
        i = endIdx;
      }
    }
    return out;
  }

  if (e === '.rs') {
    for (let i = 0; i < lines.length; i++) {
      const ln = i + 1;
      if (isCovered(ln)) continue;
      const line = lines[i];
      const rm = line.match(/^(?:pub(?:\([^)]+\))?\s+)?(?:const|static)\s+([A-Z][A-Z0-9_]*)\b/);
      if (!rm) continue;
      const endIdx = findStatementEndLine(lines, i, 'rs');
      const endLine = endIdx + 1;
      covered.push([ln, endLine]);
      const full = lines.slice(i, endLine).join('\n');
      const lineCount = endLine - ln + 1;
      const skeleton = lineCount <= 8 ? full : line + '\n  /* ... ' + (lineCount - 1) + ' lines folded */';
      out.push({ name: rm[1], kind: 'const', exported: line.startsWith('pub'), startLine: ln, endLine, full, skeleton });
      i = endIdx;
    }
    return out;
  }

  if (['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'].includes(e)) {
    for (let i = 0; i < lines.length; i++) {
      const ln = i + 1;
      if (isCovered(ln)) continue;
      const line = lines[i];
      let name = null;
      let exported = false;
      const cm = line.match(/^(export\s+)?(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
      if (cm) {
        exported = Boolean(cm[1]);
        if (exported || /^[A-Z][A-Z0-9_]+$/.test(cm[2])) name = cm[2];
      } else {
        const tm = line.match(/^(?:export\s+(default)\s+(?!(?:async\s+)?(?:function|class|abstract\s+class|interface)\b)|(module\.exports)\s*=)/);
        if (tm) { name = tm[1] ? 'default' : 'module.exports'; exported = true; }
      }
      if (!name) continue;
      const endIdx = findStatementEndLine(lines, i, 'ts');
      const endLine = endIdx + 1;
      const full = lines.slice(i, endLine).join('\n');
      if (full.includes('=>') && !name.startsWith('default')) continue;
      covered.push([ln, endLine]);
      const lineCount = endLine - ln + 1;
      const skeleton = lineCount <= 10 ? full : line + '\n  /* ... ' + (lineCount - 1) + ' lines folded */';
      out.push({ name, kind: 'const', exported, startLine: ln, endLine, full, skeleton });
      i = endIdx;
    }
  }
  return out;
}

function extractFileFooter(content, tailLines = 20) {
  if (!content) return null;
  const lines = String(content).replace(/\r\n/g, '\n').split('\n');
  let lastNonEmpty = lines.length - 1;
  while (lastNonEmpty >= 0 && lines[lastNonEmpty].trim() === '') lastNonEmpty--;
  if (lastNonEmpty < 0) return null;
  const windowStart = Math.max(0, lastNonEmpty - tailLines + 1);
  const stripFooterNoise = (line) =>
    line.replace(/(['"\x60])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/.*$|#.*$/g, '');
  const findTailStmtEnd = (startIdx) => {
    let paren = 0, bracket = 0, brace = 0;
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
  const chunks = [];
  let i = windowStart;
  while (i <= lastNonEmpty) {
    const raw = lines[i];
    if (!raw || /^\s/.test(raw)) { i++; continue; }
    const trimmed = raw.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('/*') || !footerStartRe.test(raw)) {
      i++; continue;
    }
    const endIdx = findTailStmtEnd(i);
    chunks.push({ startLine: i + 1, endLine: endIdx + 1, text: lines.slice(i, endIdx + 1).join('\n') });
    i = endIdx + 1;
  }
  if (chunks.length === 0) return null;
  return {
    footer: chunks.map((c) => c.text).join('\n'),
    startLine: chunks[0].startLine,
    endLine: chunks[chunks.length - 1].endLine,
    chunks
  };
}


function collectFileOverview(root, scanRoot, excludeMatchers = []) {
  const files = [];
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    let st;
    try { st = fs.statSync(d); } catch { return; }
    if (st.isFile()) {
      if (isAcceptedFile(d.replace(/\\/g, '/'))) files.push(d);
      return;
    }
    if (!st.isDirectory()) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (IGNORE_DIRS.has(e.name)) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (isAcceptedFile(full.replace(/\\/g, '/'))) files.push(full);
    }
  };
  walk(scanRoot);
  const fileEntries = [];
  for (const f of files) {
    try {
      const relPath = path.relative(root, f).replace(/\\/g, '/');
      if (isExcludedByGlobs(relPath, excludeMatchers)) continue;
      const buf = fs.readFileSync(f);
      if (isBinaryBuffer(buf)) continue;
      const lineCount = buf.toString('utf8').replace(/\r\n/g, '\n').split('\n').length;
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
      if (isAcceptedFile(d.replace(/\\/g, '/'))) files.push(d);
      return;
    }
    if (!st.isDirectory()) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (IGNORE_DIRS.has(e.name)) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (isAcceptedFile(full.replace(/\\/g, '/'))) files.push(full);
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
    const rel = path.relative(root, f).replace(/\\/g, '/');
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
        fileLines = rawText.replace(/\r\n/g, '\n').split('\n').length;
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
    rankedScoredRecords.sort((a, b) => {
      const aPath = a.rec.relPath.toLowerCase(), bPath = b.rec.relPath.toLowerCase();
      const aContent = a.rec.content?.toLowerCase() || '', bContent = b.rec.content?.toLowerCase() || '';
      const aHasQuery = queryTokensForRanking.some(t => aPath.includes(t) || aContent.includes(t)) ? 1 : 0;
      const bHasQuery = queryTokensForRanking.some(t => bPath.includes(t) || bContent.includes(t)) ? 1 : 0;
      return bHasQuery - aHasQuery || aPath.localeCompare(bPath);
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
  if (!fs.existsSync(rawProject)) throw new Error(`projectPath not found: ${rawProject}`);
  let projStat;
  try {
    projStat = fs.statSync(rawProject);
  } catch {
    throw new Error(`Cannot stat projectPath: ${rawProject}`);
  }

  if (projStat.isFile()) {
    if (subPath && typeof subPath === 'string' && subPath.trim()) {
      const cleanSub = subPath.trim().replace(/\\/g, '/');
      if (cleanSub !== path.basename(rawProject) && cleanSub !== '.') {
        throw new Error(`subPath '${subPath}' cannot be used when projectPath is already a file: ${rawProject}`);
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
    throw new Error(`Security Error: subPath '${subPath}' escapes projectPath sandbox`);
  }
  if (!fs.existsSync(scanRoot)) {
    throw new Error(`subPath not found: ${scanRoot}`);
  }
  let scanStat;
  try {
    scanStat = fs.statSync(scanRoot);
  } catch {
    throw new Error(`Cannot stat subPath: ${scanRoot}`);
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
      const ftrText = uncoveredFooter.length > 0 ? uncoveredFooter.map((c) => c.text).join('\n') : '';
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
          sections.push(`  <file path="${escapeXmlAttr(rf.rel)}" total_lines="${rf.totalLines}" shown_lines="1-1">`);
          for (const db of rf.fileDemoted) {
            sections.push(`    <stub path="${escapeXmlAttr(rf.rel)}" symbol="${escapeXmlAttr(db.name)}" lines="${db.startLine}-${db.endLine}" def_strength="fenced" note="weak definition (fenced code in doc)"/>`);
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
        sections.push(`  <file path="${escapeXmlAttr(rf.rel)}" total_lines="${rf.totalLines}" shown_lines="${formatShownLines(shownRanges)}">`);
        if (rf.hdr) {
          sections.push(`    <file_header lines="1-${rf.hdr.endLine}">`);
          sections.push(rf.hdr.header);
          sections.push('    </file_header>');
        }
        for (const it of rf.items) {
          const defStrengthAttr = isStructuralDefBlock(it)
            ? ` def_strength="${it.defStrength === 'fenced' ? 'fenced' : 'parsed'}"`
            : '';
          const linesStr = it.ranges ? formatShownLines(it.ranges) : `${it.startLine}-${it.endLine}`;
          sections.push(`    <focal symbol="${escapeXmlAttr(it.name)}" lines="${linesStr}"${defStrengthAttr} source="expand_skeleton_cluster">`);
          sections.push(it.full);
          sections.push('    </focal>');
        }
        for (const db of rf.fileDemoted) {
          sections.push(`    <stub path="${escapeXmlAttr(rf.rel)}" symbol="${escapeXmlAttr(db.name)}" lines="${db.startLine}-${db.endLine}" def_strength="fenced" note="weak definition (fenced code in doc)"/>`);
        }
        if (rf.ftr) {
          sections.push(`    <file_footer lines="${rf.ftr.startLine}-${rf.ftr.endLine}">`);
          sections.push(rf.ftr.text);
          sections.push('    </file_footer>');
        }
        sections.push('  </file>');
      }
      if (curExpanded === 0) {
        sections.unshift(`  <note>No additional unexpanded matches found for [${escapeXmlText(wantedRaw.join(', '))}]. Do NOT repeat this expand_skeleton_cluster call; proceed with the symbols already provided.</note>`);
      } else if (includeExpansionNote && truncatedByBudget) {
        sections.push(`  <note>Partial expansion: returned ${curExpanded} highest-priority definitions within budget (${effectiveBudget} tk). Remaining lower-priority matches were omitted; do not repeat this expand call.</note>`);
      } else if (includeExpansionNote) {
        sections.push(`  <note>Expanded all ${curExpanded} matching definitions. Do not repeat expand_skeleton_cluster for these symbols.</note>`);
      }
      return `<skeleton_expansion version="0.6.0" root="${escapeXmlAttr(root)}" subPath="${escapeXmlAttr(subPath || '')}"${excludedAttr} expanded="${curExpanded}" used="0">\n${sections.join('\n')}\n</skeleton_expansion>`;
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
    return draftXml.replace(' used="0">', ` used="${finalUsed}">`);
  } catch (err) {
    return `Error: ${err.message}`;
  }
}

async function sliceProject(query, projectPath, budget = DEFAULT_MCP_BUDGET, autoExpand = true, subPath, exclude, timeout = 25000) {
  try {
    const effectiveBudget = (typeof budget === 'number' && Number.isFinite(budget) && budget > 0) ? budget : DEFAULT_MCP_BUDGET;
    const { root, scanRoot, isSingleFile } = resolveScanRoot(projectPath, subPath);
    const rawQuery = String(query ?? '');
    const subPathTag = subPath ? ` subPath="${escapeXmlAttr(subPath)}"` : '';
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
        maxHops: 2,
        autoExpand,
        rootAttr: root,
        version: '0.6.0',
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
        ? `Error: Target file excluded by exclude rules: ${scanRoot}`
        : `Error: Target file is binary, a secret (.env/.pem/.key), or a skipped lockfile/minified asset: ${scanRoot}`;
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
      maxHops: 2,
      autoExpand,
      rootAttr: root,
      version: '0.6.0',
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
    return `Error: ${err.message}`;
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
      hint = 'Missing projectPath and query. Pass an absolute path and keywords (or query="" for a file tree). Do not retry the identical call; fix parameters first.';
    } else if (missingList.includes('projectPath')) {
      hint = 'Missing projectPath. Pass an absolute path to the project directory or file. Do not retry the identical call; fix parameters first.';
    } else {
      hint = 'Missing query. Pass search keywords, or query="" for a file-tree overview. Do not retry the identical call; fix parameters first.';
    }
    exampleCall = '{"projectPath": "<absolute path>", "query": "<keywords or empty string>"}';
  }
  const body = '  <hint>' + hint + '</hint>\n  <example_call>' + exampleCall + '</example_call>';
  const draft = '<parameter_error tool="' + toolName + '" version="0.6.0" missing="' + missingStr + '" used="0">\n' + body + '\n</parameter_error>';
  const usedTk = estimateTokens(draft);
  return '<parameter_error tool="' + toolName + '" version="0.6.0" missing="' + missingStr + '" used="' + usedTk + '">\n' + body + '\n</parameter_error>';
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }
  const send = (result) => {
    if (req.id === undefined || req.id === null) return;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) + '\n');
  };
  if (req.method === 'initialize') {
    return send({
      protocolVersion: req.params?.protocolVersion || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'ctxslice-thin', version: '0.6.0' }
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
