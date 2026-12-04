import { APP_VERSION } from '../version';
import { TREE_SITTER_JS_B64, TREE_SITTER_WASM_B64 } from './treeSitterBundle';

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

const EXTRACT_FILE_HEADER_SOURCE = String.raw`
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
`;

const EXTRACT_FOOTER_AND_CONST_SOURCE = String.raw`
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
`;

const SHARED_FALLBACK_EXTRACTOR_SOURCE = String.raw`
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
`;

const SHARED_SLICER_HELPERS_SOURCE = String.raw`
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
  'one', 'two', 'first', 'last', 'next', 'new', 'old', 'good', 'bad', 'right'
]);
const ZH_CONVERSATIONAL_STOPWORDS_RE = /為什麼|为什么|怎麼樣|怎么样|怎麼|怎么|如何|請幫我|请帮我|幫我|帮我|請問|请问|修改|更改|調整|调整|一下|什麼|什么|這個|这个|那個|那个|哪裡|哪里|處理|邏輯|功能|程式|負責|相關|流程|應該|可能|需要|想要|請|幫|看|找|做|用|有|沒有|可以|會|要|想|讓|把|被|給|跟|與|及|或|但|所以|因為|如果|雖然|然后|就|也|都|還|已經|還沒|問題|錯誤|[的了嗎呢啊吧著着過把被給跟與及做這那]|ですか|ますか|について|どのように|どうして|なぜ|ください|お願い|해주세요|하세요|입니다|습니다|어떻게|무엇/gu;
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
  // Minimal stemming: add conservative suffix-stripped variants for English tokens
  for (const tok of [...terms]) {
    if (!/^[a-z][a-z0-9_]*$/.test(tok)) continue;
    for (const v of minimalStemVariants(tok)) {
      if (!EN_CONVERSATIONAL_STOPWORDS.has(v) && !SYNTAX_NOISE_WORDS.has(v)) terms.add(v);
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
 * Minimal, dictionary-free English stemmer variants for a single lowercased token.
 */
function minimalStemVariants(tok) {
  const t = String(tok || '').toLowerCase();
  if (t.length < 4 || !/^[a-z][a-z0-9_]*$/.test(t)) return [];
  const out = new Set();
  const strip = (suffix, minStem = 3) => (t.endsWith(suffix) && t.length - suffix.length >= minStem) ? t.slice(0, t.length - suffix.length) : null;
  const add = (s) => { if (s && s.length >= 3) out.add(s); };
  if (t.endsWith('ies') && t.length - 3 >= 3) add(t.slice(0, -3) + 'y');
  add(strip('es')); add(strip('s')); add(strip('ing')); add(strip('ed'));
  add(strip('tion')); add(strip('sion')); add(strip('ment')); add(strip('ness'));
  add(strip('able')); add(strip('ible')); add(strip('er')); add(strip('or')); add(strip('ly'));
  return Array.from(out).filter((v) => v !== t);
}

/**
 * Split a relative path into identifier tokens (camelCase/snake/kebab/dots/slash).
 */
function splitPathTokens(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/');
  const toks = new Set();
  for (const seg of norm.split('/')) {
    if (!seg) continue;
    const base = seg.replace(/\.[^.]+$/, '');
    for (const w of splitIdentifierWords(base)) toks.add(w);
    for (const w of splitIdentifierWords(seg)) toks.add(w);
  }
  return Array.from(toks);
}

/**
 * Heuristic: is this path a demo/test/fixture/sample file?
 */
function queryWantsTestsOrDemo(rawQuery) {
  const q = String(rawQuery || '').toLowerCase();
  return /\b(tests?|specs?|pytest|unittest|jest|vitest|demo|example|fixture|sample|benchmark)\b/.test(q) ||
    /测試|测试|範例|示例|測試資料/.test(q);
}

function isDemoOrFixturePath(relPath) {
  const p = String(relPath || '').replace(/\\/g, '/').toLowerCase();
  if (/^(public|demo|examples?|fixtures?|samples?|testdata|tests?|__tests__|spec)\//.test(p)) return true;
  if (/(^|\/)(benchmark|demo|sample|fixture|mock)[-_.]/.test(p)) return true;
  if (/\.(test|spec)\.[a-z0-9]+$/.test(p)) return true;
  return false;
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
    const pathTokens = new Set(splitPathTokens(rec.relPath));
    const wantsTests = /\b(tests?|specs?)\b/i.test((queryTokens || []).join(' '));
    for (const tok of queryTokens) {
      if (pathTokens.has(tok)) score += 6;
      else if (pathLower.includes(tok)) score += 3;
      if (contentLower.includes(tok)) score += 1;
    }
    // Demo/fixture down-weight unless query wants tests/demo
    if (score > 0 && isDemoOrFixturePath(rec.relPath) && !wantsTests) {
      score *= 0.25;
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
    const pathTokens = new Set(splitPathTokens(rec.relPath));
    let hit = queryTokens.some((tok) => pathLower.includes(tok) || pathTokens.has(tok));
    if (!hit) {
      const contentLower = String(rec.content || '').toLowerCase();
      hit = queryTokens.some((tok) => contentLower.includes(tok));
    }
    if (hit) matched.push(rec);
  }
  if (matched.length === 0) {
    return { candidates: records, fallbackToAll: true, queryTokens };
  }
  const wantsTests = queryWantsTestsOrDemo(trimmed);
  if (!wantsTests) {
    const nonDemo = matched.filter((r) => !isDemoOrFixturePath(r.relPath));
    if (nonDemo.length >= 3 && nonDemo.length < matched.length) {
      return { candidates: nonDemo, fallbackToAll: false, queryTokens };
    }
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

  // Diagnostic feedback: suggested keywords auto-extracted from top-scored files/symbols
  let suggestedKeywordsNote = '';
  if (!isFocalComplete) {
    const suggested = new Set();
    const top = (scored || []).filter((b) => b && b.score > 0).sort((a, b) => b.score - a.score).slice(0, 20);
    for (const b of top) {
      for (const w of splitIdentifierWords(b.filePath || '')) suggested.add(w);
      for (const w of splitIdentifierWords(b.name || '')) suggested.add(w);
    }
    for (const fe of (fileEntries || []).slice(0, 40)) {
      const rel = (fe && (fe.relPath || fe.path)) || '';
      for (const w of splitIdentifierWords(rel)) suggested.add(w);
    }
    const GENERIC_PATH_TOKENS = new Set(['src', 'engine', 'scripts', 'tests', 'test', 'components', 'packages', 'lib', 'utils', 'common', 'shared', 'index', 'main', 'app']);
    const filtered = [...suggested]
      .filter((w) => !EN_CONVERSATIONAL_STOPWORDS.has(w) && !SYNTAX_NOISE_WORDS.has(w) && !GENERIC_PATH_TOKENS.has(w) && w.length >= 3 && !/^v\d/.test(w))
      .slice(0, 10);
    if (filtered.length > 0) {
      suggestedKeywordsNote = 'Suggested keywords (auto-extracted): ' + filtered.join(', ') + '. Retry the query with these terms if results are incomplete.';
    }
  }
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
    if (!isFocalComplete && suggestedKeywordsNote) {
      out.push('  <note>' + escapeXmlText(suggestedKeywordsNote) + '</note>');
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
`;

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
  description: 'PRIMARY code-reading tool (${APP_VERSION}) with Tree-sitter WASM / State-Machine structural parsing, True Call Graph, Definition-First Intent Weighting, Outline-First Large-File Maps, Near-Duplicate Stub Folding, and Dual-State File Tree. When focal_complete="true" and needed symbols are already shown in <focal>, answer directly without unnecessary expand_skeleton_cluster calls.',
  annotations: { readOnlyHint: true },
  _meta: { 'anthropic/maxResultSizeChars': 200000 },
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Task or symbol keywords (Universal Unicode across CJK/Kana/Hangul/Thai + all space-delimited scripts). MANDATORY FOR AI AGENT CALLERS: ContextSlice performs exact AST symbol, file path, and comment matching without internal semantic expansion. When handling natural language queries, the calling AI Agent (e.g. Claude) must first analyze semantic intent and extract relevant code identifiers. FOR NON-ENGLISH QUERIES: Translate the prompt into English first, then extract programming keywords (function names, class/type names, variable names, API endpoints, technical terms). RECOMMENDED QUERY FORMAT: Use a hybrid "Language + Intent + Keywords" format (e.g. "TypeScript user login auth verifyToken JwtStrategy" or "Python data export csv generate_report ExportService") combining native terms (for matching localized comments/docstrings) with English code identifiers (for matching AST symbols). ADAPTIVE RETRY: If search results are sub-optimal (e.g. focal_complete != "true", key symbols missing, or empty matches), the Agent MUST autonomously retry with alternative keyword variations, related symbol names, synonyms, or broader technical terms. When focal_complete != \"true\", the response includes a <note>Suggested keywords (auto-extracted): ...</note> listing candidate terms derived from top-scored files/symbols; use these as retry seeds. CANDIDATE EXTRACTION HINTS: derive terms from (1) file basenames and directory names, (2) exported symbol names, (3) identifiers in import statements, (4) domain nouns in comments/docstrings. Prefer 3-8 precise terms over long sentences. Empty query behavior: when omitted or empty ("") on a directory, returns a file-tree overview; when empty on a single file, returns an outline-first symbol map. Pass explicit terms for focused code retrieval.', default: '' },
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
      hint = 'Missing projectPath and query. Pass an absolute path and keywords (or query="" for a file tree). Do not retry the identical call; fix parameters first.';
    } else if (missingList.includes('projectPath')) {
      hint = 'Missing projectPath. Pass an absolute path to the project directory or file. Do not retry the identical call; fix parameters first.';
    } else {
      hint = 'Missing query. Pass search keywords, or query="" for a file-tree overview. Do not retry the identical call; fix parameters first.';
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

